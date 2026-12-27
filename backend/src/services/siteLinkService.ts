import { Prisma, type PrintSiteLink } from "@prisma/client";
import { prisma } from "../db";
import { raiseRevision } from "../modelFiles/lane";
import { modelUrl, parseModelUrl, type ProviderId } from "../providers/index.generated";
import { HttpError } from "../utils/fileUtils";
import { createLog } from "./auditLog";
import { assertNotToolModel } from "./printEditService";
import { MERGED_SOURCE } from "./mergedSources";

// A model's pages on other sites, beside the source it was imported from. A link is only recorded: nothing is fetched
// to add one, so it works offline, and the page's details stay there (linking a source is what brings those).

/** Links a model may have, past which another is refused. */
export const SITE_LINK_LIMIT = 30;

/** `PrintSiteLink.addedBy` of the page a model's files came from, once another is its main source
 *  (mainSourceService.ts); the link is dated by the model's import. */
export const FILES_SOURCE = "source";

/** Who added it: the model's owner, Thingport when it published the model there, a merge of duplicates, for the page a
 *  merged model was imported from, or a change of the model's main source, for the page its files came from. */
export type SiteLinkAddedBy = "owner" | "publish" | typeof MERGED_SOURCE | typeof FILES_SOURCE;

export function siteLinkAddedBy(value: string): SiteLinkAddedBy {
  return value === "publish" || value === MERGED_SOURCE || value === FILES_SOURCE ? value : "owner";
}

export type SiteLinkOut = {
  id: string;
  provider: string;
  url: string;
  added_by: SiteLinkAddedBy;
  created_at: string;
};

export function siteLinkOut(link: PrintSiteLink): SiteLinkOut {
  return {
    id: link.id,
    provider: link.provider,
    url: link.url,
    added_by: siteLinkAddedBy(link.addedBy),
    created_at: link.createdAt.toISOString(),
  };
}

/** The model a link is the page of, read from the link alone. Its id is as the link names it: a provider whose links
 *  can name a model by an alias asks its site for the kept one, which a link that works offline can't. */
export function siteModelOf(raw: string): { provider: ProviderId; externalId: string; url: string } {
  let value = raw.trim();
  if (!value) throw new HttpError(400, "A link is required");
  if (!value.includes("://")) value = `https://${value}`;
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new HttpError(400, "That isn't a link");
  }
  const model = protocol === "http:" || protocol === "https:" ? parseModelUrl(value) : null;
  if (!model) throw new HttpError(400, "That isn't a link to a model on a site Thingport knows", "NOT_A_MODEL_LINK");
  return {
    provider: model.provider,
    externalId: model.externalId,
    url: modelUrl(model.provider, model.externalId) ?? value,
  };
}

export async function siteLinksOf(printId: string, db: Prisma.TransactionClient = prisma): Promise<SiteLinkOut[]> {
  const links = await db.printSiteLink.findMany({
    where: { printId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return links.map(siteLinkOut);
}

/** Each model's sites, one per link in the order they were added, for a list's cards: one query for the page. */
export async function siteLinkProvidersOf(printIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!printIds.length) return out;
  const rows = await prisma.printSiteLink.findMany({
    where: { printId: { in: printIds } },
    select: { printId: true, provider: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  for (const row of rows) out.set(row.printId, [...(out.get(row.printId) ?? []), row.provider]);
  return out;
}

/** The user's model's row locked for the rest of the transaction, as a merge locks the models it joins: the links'
 *  count and what's added, removed or copied in by a merge are then decided one at a time. */
export const lockPrint = (tx: Prisma.TransactionClient, userId: string, printId: string) =>
  tx.$queryRaw`SELECT id FROM "Print" WHERE id = ${printId} AND "userId" = ${userId} FOR UPDATE`;

/** Adds the page at `rawUrl` to the user's model. A page it has already is answered as added: the link stands, as after
 *  an addition whose answer was lost, which a retry then shows. */
export async function addSiteLink(
  userId: string,
  printId: string,
  rawUrl: string,
  addedBy: SiteLinkAddedBy = "owner",
): Promise<SiteLinkOut> {
  const site = siteModelOf(rawUrl);
  let added: { link: PrintSiteLink; name: string; isNew: boolean };
  try {
    added = await prisma.$transaction(async (tx) => {
      await lockPrint(tx, userId, printId);
      const print = await tx.print.findFirst({
        where: { id: printId, userId },
        select: { id: true, name: true, title: true, toolId: true, sourceProvider: true, sourceExternalId: true },
      });
      if (!print) throw new HttpError(404, "Print not found");
      assertNotToolModel(print);
      if (print.sourceProvider === site.provider && print.sourceExternalId === site.externalId) {
        throw new HttpError(409, "That's the page this model was imported from", "SITE_LINK_IS_SOURCE");
      }
      const existing = await tx.printSiteLink.findUnique({
        where: { printId_provider_externalId: { printId, provider: site.provider, externalId: site.externalId } },
      });
      if (existing) return { link: existing, name: print.name, isNew: false };
      if ((await tx.printSiteLink.count({ where: { printId } })) >= SITE_LINK_LIMIT) {
        throw new HttpError(409, `A model can have up to ${SITE_LINK_LIMIT} links`, "SITE_LINK_LIMIT");
      }
      const link = await tx.printSiteLink.create({
        data: { printId, provider: site.provider, externalId: site.externalId, url: site.url, addedBy },
      });
      // A change to the model, which its page orders by revision.
      await raiseRevision(tx, [printId]);
      return { link, name: print.name, isNew: true };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "This model already has that link", "SITE_LINK_EXISTS");
    }
    throw err;
  }
  if (added.isNew) {
    void createLog({
      userId,
      action: "site_link_added",
      targetId: printId,
      details: { name: added.name, url: site.url },
    });
  }
  return siteLinkOut(added.link);
}

export async function removeSiteLink(userId: string, printId: string, linkId: string): Promise<void> {
  const link = await prisma.$transaction(async (tx) => {
    await lockPrint(tx, userId, printId);
    const found = await tx.printSiteLink.findFirst({
      where: { id: linkId, printId, print: { userId } },
      include: { print: { select: { name: true, title: true, toolId: true } } },
    });
    if (!found) throw new HttpError(404, "Link not found");
    assertNotToolModel(found.print);
    await tx.printSiteLink.delete({ where: { id: found.id } });
    await raiseRevision(tx, [printId]);
    return found;
  });
  void createLog({
    userId,
    action: "site_link_removed",
    targetId: printId,
    details: { name: link.print.name, url: link.url },
  });
}
