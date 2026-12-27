import { Prisma, type PrintSiteLink } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { raiseRevision } from "../modelFiles/lane";
import { isProviderId } from "../providers/index.generated";
import { PROVIDERS } from "../providers/registry";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { sleep } from "../utils/concurrency";
import { HttpError } from "../utils/fileUtils";
import { createLog } from "./auditLog";
import { authorIdByName, deleteAuthorIfOrphaned, upsertAuthorFromImport } from "./authorService";
import { afterLicenseChange, forgetLicenseTries, licenseData, readSourceLicense } from "./licenseService";
import { MERGED_SOURCE } from "./mergedSources";
import { FILES_SOURCE, filesPageOf, samePage, standsFor, type ModelPage } from "./modelPages";
import { readSourcePage } from "./modelLinkService";
import { assertNotToolModel } from "./printEditService";
import { isStudioProfileId } from "./printProfileService";
import { relocatePrint } from "./printService";
import { assertUrlProviderEnabled, isProviderEnabled } from "./providerSettingsService";
import { lockPrint, siteLinkAddedBy, type SiteLinkAddedBy } from "./siteLinkService";

// Making another of a model's pages its main source: the page and the source it had trade places, among its links.
// Nothing is fetched and no detail changes, so it works offline and switching back undoes it whole. Its files stay
// those of the page they came from (modelPages.ts). Its new source's author and licence are a request of their own.

const log = createLogger("main-source");

/** How long a switch waits for a site to say which id an import knows the page by, before keeping the link's. */
const KEPT_ID_WAIT_MS = 5_000;

type LinkBefore = { addedBy: SiteLinkAddedBy; createdAt: Date };

function linkBefore(value: Prisma.JsonValue | null): LinkBefore | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { addedBy, createdAt } = value as Record<string, unknown>;
  const at = new Date(typeof createdAt === "string" ? createdAt : Number.NaN);
  return Number.isNaN(at.getTime()) ? null : { addedBy: siteLinkAddedBy(String(addedBy)), createdAt: at };
}

/** The id an import would keep the link's page under, where its site can say. */
async function keptPageOf(link: PrintSiteLink): Promise<ModelPage> {
  const page = { provider: link.provider, externalId: link.externalId };
  // One a model was imported from is under that id already.
  if (!isProviderId(link.provider) || link.addedBy === FILES_SOURCE || link.addedBy === MERGED_SOURCE) return page;
  const { keptId } = PROVIDERS[link.provider];
  if (!keptId || !(await isProviderEnabled(link.provider))) return page;
  const late = sleep(KEPT_ID_WAIT_MS).then(() => link.externalId);
  const externalId = await Promise.race([keptId(link.externalId), late]).catch(() => link.externalId);
  return { ...page, externalId };
}

/** An uploaded model's files didn't come from the page it was linked to: when it was linked, or null for a model whose
 *  files did, as one a print profile was added to since. */
async function linkedAt(printId: string): Promise<Date | null> {
  const [linked, plates, file] = await Promise.all([
    prisma.log.findFirst({
      where: { action: "model_linked", targetId: printId },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    prisma.plate.findMany({ where: { printId, sourceInstanceId: { not: null } }, select: { sourceInstanceId: true } }),
    prisma.printFile.findFirst({ where: { printId, importedFrom: { not: null } }, select: { id: true } }),
  ]);
  // One saved from Studio is the person's own.
  const profiles = plates.filter((plate) => !isStudioProfileId(plate.sourceInstanceId!));
  return linked && !profiles.length && !file ? linked.createdAt : null;
}

export type MainSourceChange = {
  /** The ids of the links it took out: the page now its source. */
  removed: string[];
  /** The link its source before became, which switches back. */
  previousLinkId: string | null;
};

/** Makes the page of the user's model's link its main source. Refused for a model with no source, whose link is made
 *  one by linking it, and for a page another of the user's models stands for. */
export async function makeMainSource(userId: string, printId: string, linkId: string): Promise<MainSourceChange> {
  const found = await prisma.printSiteLink.findFirst({ where: { id: linkId, printId, print: { userId } } });
  if (!found) throw new HttpError(404, "Link not found");
  const page = await keptPageOf(found);
  const uploadedLinkedAt = await linkedAt(printId);

  let change: MainSourceChange & { name: string; from: string | null };
  try {
    change = await prisma.$transaction(async (tx) => {
      await lockPrint(tx, userId, printId);
      const print = await tx.print.findFirst({ where: { id: printId, userId } });
      const link = await tx.printSiteLink.findFirst({ where: { id: linkId, printId } });
      if (!print || !link) throw new HttpError(404, "Link not found");
      assertNotToolModel(print);
      const { sourceProvider, sourceExternalId } = print;
      const from = buildImportSourceUrl(sourceProvider, sourceExternalId);
      if (!sourceProvider || !sourceExternalId || !from) {
        throw new HttpError(409, "This model has no source to change", "NO_MAIN_SOURCE");
      }
      const before: ModelPage = { provider: sourceProvider, externalId: sourceExternalId };
      const other = await tx.print.findFirst({
        where: { userId, id: { not: printId }, ...standsFor([page]) },
        select: { name: true, title: true },
      });
      if (other) {
        throw new HttpError(409, `"${other.title || other.name}" was imported from this page`, "MAIN_SOURCE_TAKEN");
      }

      const gone = await tx.printSiteLink.findMany({
        where: { printId, provider: page.provider, externalId: { in: [page.externalId, link.externalId] } },
        select: { id: true },
      });
      const removed = gone.map((one) => one.id);
      await tx.printSiteLink.deleteMany({ where: { id: { in: removed } } });

      // Its source by the page's other id: only the link goes.
      if (samePage(before, page)) {
        await raiseRevision(tx, [printId]);
        return { removed, previousLinkId: null, name: print.name, from };
      }
      const files = filesPageOf(print)!;
      const asBefore: LinkBefore =
        linkBefore(print.mainSourceLink) ??
        (uploadedLinkedAt
          ? { addedBy: "owner", createdAt: uploadedLinkedAt }
          : // A copy of a model whose main source was changed: its files came from another page than this one.
            { addedBy: samePage(files, before) ? FILES_SOURCE : "owner", createdAt: print.createdAt });
      const previous = await tx.printSiteLink.upsert({
        where: { printId_provider_externalId: { printId, ...before } },
        create: { printId, ...before, url: from, ...asBefore },
        update: {},
      });
      const back = samePage(files, page);
      await tx.print.update({
        where: { id: printId },
        data: {
          sourceProvider: page.provider,
          sourceExternalId: page.externalId,
          filesProvider: back ? null : files.provider,
          filesExternalId: back ? null : files.externalId,
          mainSourceLink: back
            ? Prisma.DbNull
            : { addedBy: siteLinkAddedBy(link.addedBy), createdAt: link.createdAt.toISOString() },
          // What one source had nothing for, another may have.
          unfillableGaps: [],
        },
      });
      await raiseRevision(tx, [printId]);
      return { removed, previousLinkId: previous.id, name: print.name, from };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "Another model was imported from this page", "MAIN_SOURCE_TAKEN");
    }
    throw err;
  }
  forgetLicenseTries(printId);
  // LICENSE.txt names the source.
  await afterLicenseChange(printId);
  void createLog({
    userId,
    action: "main_source_changed",
    targetId: printId,
    details: { name: change.name, url: buildImportSourceUrl(page.provider, page.externalId), from: change.from },
  });
  return { removed: change.removed, previousLinkId: change.previousLinkId };
}

/** What a read of the main source gave the model. */
export type TakenDetails = { author: boolean; license: boolean };

/** Reads the model's main source for its author and licence, and gives them to the model in place of its own, a licence
 *  its owner picked included. What the page doesn't say stays as it is. */
export async function takeSourceCredit(userId: string, printId: string): Promise<TakenDetails> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new HttpError(404, "Print not found");
  assertNotToolModel(print);
  const { sourceProvider: provider, sourceExternalId: externalId } = print;
  const url = buildImportSourceUrl(provider, externalId);
  if (!isProviderId(provider) || !externalId || !url) throw new HttpError(409, "This model has no source to read");
  await assertUrlProviderEnabled(url);

  const meta = await readSourcePage(userId, { provider, externalId });
  const license =
    meta.license === undefined
      ? await readSourceLicense(userId, provider, externalId, print.notes).catch((error: unknown) => {
          log.warn("couldn't read a new main source's licence", { print: printId, provider, error });
          return undefined;
        })
      : meta.license;
  const author = await upsertAuthorFromImport(meta.author);
  const creator = meta.creator?.trim() || author?.name || author?.handle || null;
  const authorId = author?.id ?? (creator ? await authorIdByName(provider, creator) : null);
  const taken = { author: Boolean(creator || authorId), license: Boolean(license) };
  if (!taken.author && !taken.license) return taken;

  await prisma.$transaction(async (tx) => {
    // Only while that's still its main source: it may have been changed again while the page was read.
    const { count } = await tx.print.updateMany({
      where: { id: printId, userId, sourceProvider: provider, sourceExternalId: externalId },
      data: {
        ...(taken.author && { creator, authorId }),
        ...(license && licenseData(license, "provider", provider)),
      },
    });
    if (!count) throw new HttpError(409, "This model's main source was changed meanwhile");
    await raiseRevision(tx, [printId]);
  });
  // A read of the page it had may have failed before.
  if (taken.license) forgetLicenseTries(printId);
  const didNot = (step: string) => (error: unknown) => log.warn(`couldn't ${step}`, { print: printId, error });
  if (taken.author) {
    if (print.authorId && print.authorId !== authorId) {
      await deleteAuthorIfOrphaned(print.authorId).catch(didNot("clear the author it had"));
    }
    await relocatePrint({ id: printId }).catch(didNot("move its files where its new author puts them"));
  }
  await afterLicenseChange(printId);
  void createLog({
    userId,
    action: "model_edited",
    targetId: printId,
    details: { field: "author and licence", name: print.name },
  });
  return taken;
}
