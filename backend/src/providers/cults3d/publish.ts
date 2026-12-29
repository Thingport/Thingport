// Publishing a model to Cults3D through its GraphQL API, with the user's nickname and API key, as imports read it, always
// free of charge. The API takes no file, only addresses it fetches them from, so the instance has to have a Public URL
// the internet can open: each file and picture gets a link that works while the run goes (services/publish/links.ts).
// The design is public once it's made; the run then waits until Cults3D has fetched everything, and the links end.
// Its examples: gist.github.com/sunny/07db54478ac030bd277c19cfe734648b. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { asRecord, asText, recordsOf } from "../../services/trendingModel";
import { descriptionText } from "../../services/publish/description";
import { pictureToPublish } from "../../services/publish/files";
import { linksFor, publicUrlForSites } from "../../services/publish/links";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOptions,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import { Cults3dApiError, Cults3dAuthError, type Cults3dCredentials, cults3dGraphql, cults3dNumericId } from "./api";
import { cults3dLicenseFrom } from "./license";
import { getUserCults3dCredentials, markCults3dApiRejected } from "./session";
import { parseCults3dModelUrl } from "./urls.generated";

/** How long it's looked for the files at once before the run gives way, how long it has to fetch them in all, how long
 *  the call that makes the design may take (it may fetch them first), and how long its lists are kept. */
export const cults3dTiming = {
  fetchWaitMs: 10_000,
  fetchWaits: 3,
  fetchLimitMs: 6 * 60 * 60_000,
  makeTimeoutMs: 5 * 60_000,
  listsMs: 24 * 60 * 60_000,
};

/** A GraphQL string, or a list of them: JSON's are written the same. */
const literal = (value: string | string[]) => JSON.stringify(value);
const categoryNode = (id: string) => Buffer.from(`Category/${id}`).toString("base64");

type State = {
  /** The account it started on, so a run that comes back to another makes nothing there. */
  account?: string;
  /** The user's designs by its title before it was made: after an answer that was lost, one more by it is it. */
  before?: string[];
  /** Set as the call that makes it goes: one whose answer was lost isn't sent again. */
  making?: boolean;
  /** Its page, and when it was made. */
  page?: string;
  madeAt?: number;
};

async function call(
  userId: string,
  credentials: Cults3dCredentials,
  query: string,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  try {
    return await cults3dGraphql(credentials, query, {}, timeoutMs);
  } catch (err) {
    if (err instanceof Cults3dAuthError) {
      await markCults3dApiRejected(userId);
      throw new PublishFailure("not-signed-in");
    }
    if (err instanceof Cults3dApiError && err.said && err.status < 500) {
      throw new PublishFailure("site-refused", err.said.slice(0, 500));
    }
    throw new PublishFailure("site-unreachable", null, true);
  }
}

type Design = { name: string; url: string; files: number; pictures: number };

/** The user's newest designs, with how many of each one's files and pictures Cults3D has. */
async function ownDesigns(run: PublishRun, credentials: Cults3dCredentials): Promise<Design[]> {
  const data = await call(
    run.userId,
    credentials,
    `{ myself { creationsBatch(limit: 100, offset: 0) { results {
      name(locale: EN) url(locale: EN) blueprints { fileUrl } illustrations { imageUrl }
    } } } }`,
  );
  const list = asRecord(asRecord(data.myself)?.creationsBatch)?.results;
  return recordsOf(list).flatMap((one) => {
    const url = asText(one.url);
    if (!url) return [];
    return [
      {
        name: asText(one.name) ?? "",
        url,
        files: recordsOf(one.blueprints).filter((file) => asText(file.fileUrl)).length,
        pictures: recordsOf(one.illustrations).filter((picture) => asText(picture.imageUrl)).length,
      },
    ];
  });
}

/** Its description there, plain text, as the site shows it. A remix has no field for its original, so it's credited at
 *  the end, unless it is already. */
function descriptionOf(input: PublishInput): string {
  const plain = descriptionText(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  return original && !input.description.includes(original) ? `${plain}\n\nRemix of ${original}`.trim() : plain;
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const { input } = run;
  const state = run.state as State;
  const credentials = await getUserCults3dCredentials(run.userId);
  if (!credentials) throw new PublishFailure("not-signed-in");
  if (state.account && state.account !== credentials.nick) throw new PublishFailure("other-account");
  state.account = credentials.nick;
  if (!state.page && state.making) {
    const known = new Set(state.before);
    const made = (await ownDesigns(run, credentials)).find((one) => one.name === input.title && !known.has(one.url));
    if (!made) throw new PublishFailure("made-unknown");
    await keepPage(run, state, made.url);
  }
  if (!state.page) await make(run, credentials, state);
  return fetched(run, credentials, state);
}

async function keepPage(run: PublishRun, state: State, url: string): Promise<void> {
  const page = parseCults3dModelUrl(url) ? url : null;
  if (!page) throw new PublishFailure("site-refused", "Cults3D gave no page for the design");
  delete state.making;
  state.page = page;
  state.madeAt = Date.now();
  // Before the save, which ends a run stopped as the call went: its page is the run's link even so.
  await run.published(page);
  await run.save({ state });
}

async function make(run: PublishRun, credentials: Cults3dCredentials, state: State): Promise<void> {
  const { input } = run;
  const publicUrl = await publicUrlForSites();
  if (!publicUrl) throw new PublishFailure("no-public-url");
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      plates: { select: { id: true, filename: true } },
      files: { where: { storagePath: { not: PENDING_STORAGE_PATH } }, select: { id: true, filename: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const lists = await listsOf(run.userId, credentials);
  const license = lists.licenses.find((one) => one.id === input.license)?.code;
  if (!license) throw new PublishFailure("license-not-offered");
  const category = lists.categories.find((one) => one.id === input.categoryId);
  if (!category) throw new PublishFailure("site-refused", "Cults3D doesn't have that category");

  const link = linksFor(run, publicUrl);
  const files = input.files.map((f) => {
    const row = (f.kind === "plate" ? print.plates : print.files).find((one) => one.id === f.id);
    if (!row) throw new PublishFailure("profile-gone");
    return link(f.kind, f.id, row.filename);
  });
  const pictures: string[] = [];
  for (const [i, id] of input.pictures.entries()) {
    pictures.push(link("picture", id, `picture-${i + 1}.${(await pictureToPublish(run.printId, id)).ext}`));
  }

  state.before = (await ownDesigns(run, credentials)).filter((one) => one.name === input.title).map((one) => one.url);
  state.making = true;
  await run.save({ state, step: "fetching" });
  let answer: Record<string, unknown> | null;
  try {
    const data = await call(
      run.userId,
      credentials,
      `mutation { createCreation(
        name: ${literal(input.title)}
        description: ${literal(descriptionOf(input))}
        imageUrls: ${literal(pictures)}
        fileUrls: ${literal(files)}
        locale: EN
        categoryId: ${literal(categoryNode(category.parentId ?? category.id))}
        subCategoryIds: ${literal(category.parentId ? [categoryNode(category.id)] : [])}
        downloadPrice: 0
        currency: EUR
        licenseCode: ${literal(license)}
        tagNames: ${literal(input.tags)}
        madeWithAi: ${input.aiGenerated === true}
      ) { creation { url(locale: EN) } errors } }`,
      cults3dTiming.makeTimeoutMs,
    );
    answer = asRecord(data.createCreation);
  } catch (err) {
    // Refused outright, nothing was made; where its answer was lost, the next try looks for it.
    if (err instanceof PublishFailure && !err.retry) {
      delete state.making;
      await run.save({ state });
    }
    throw err;
  }
  const url = asText(asRecord(answer?.creation)?.url);
  if (!url) {
    delete state.making;
    const errors = Array.isArray(answer?.errors) ? answer.errors.map(asText).filter(Boolean) : [];
    throw new PublishFailure("site-refused", errors.join("; ").slice(0, 500) || "Cults3D made no design");
  }
  await keepPage(run, state, url);
}

/** Whether Cults3D has all of its files and pictures. The run's end closes their links, so it isn't over before. */
async function fetched(
  run: PublishRun,
  credentials: Cults3dCredentials,
  state: State,
): Promise<PublishOutcome | "pending"> {
  const page = state.page!;
  const { input } = run;
  await run.save({ step: "fetching", status: "reviewing" });
  for (let waits = 0; ; waits++) {
    const own = (await ownDesigns(run, credentials)).find((one) => one.url === page);
    if (own && own.files >= input.files.length && own.pictures >= input.pictures.length) {
      return { url: page, externalId: null, draft: false };
    }
    const since = Date.now() - (state.madeAt ?? 0);
    if (since > cults3dTiming.fetchLimitMs) throw new PublishFailure("not-fetched");
    // Later rounds look once: a key has some 500 calls a day, for imports too.
    if (waits >= cults3dTiming.fetchWaits || since > cults3dTiming.fetchWaitMs * cults3dTiming.fetchWaits)
      return "pending";
    if (!(await run.wait(cults3dTiming.fetchWaitMs))) throw new PublishFailure("cancelled");
  }
}

type Lists = { categories: PublishOptions["categories"]; licenses: { id: string; code: string }[] };
let lists: { at: number; value: Lists } | null = null;

/** Its categories, and the licences a free design may have, as its API lists them (read again after a day). */
async function listsOf(userId: string, credentials: Cults3dCredentials): Promise<Lists> {
  if (lists && Date.now() - lists.at < cults3dTiming.listsMs) return lists.value;
  const data = await call(
    userId,
    credentials,
    `{ categories { id name(locale: EN) children { id name(locale: EN) } }
      licenses { code name(locale: EN) availableOnFreeDesigns } }`,
  );
  const rowOf = (one: Record<string, unknown>, parentId: string | null) => {
    const id = cults3dNumericId(one.id);
    const name = asText(one.name);
    return id && name ? [{ id: String(id), name, parentId }] : [];
  };
  const categories = recordsOf(data.categories).flatMap((one) =>
    rowOf(one, null).flatMap((row) => [row, ...recordsOf(one.children).flatMap((child) => rowOf(child, row.id))]),
  );
  const licenses = recordsOf(data.licenses).flatMap((one) => {
    const code = asText(one.code);
    const id = cults3dLicenseFrom(one)?.id;
    return code && id && one.availableOnFreeDesigns === true ? [{ id, code }] : [];
  });
  if (!categories.length || !licenses.length) throw new PublishFailure("site-unreachable", null, true);
  lists = { at: Date.now(), value: { categories, licenses } };
  return lists.value;
}

async function options(userId: string): Promise<PublishOptions> {
  const credentials = await getUserCults3dCredentials(userId);
  // Its API tells no one its lists without a key: the wizard then only says to sign in.
  if (!credentials) return { categories: [], licenses: [] };
  try {
    const { categories, licenses } = await listsOf(userId, credentials);
    return { categories, licenses: licenses.map((one) => one.id) };
  } catch (err) {
    // A key it turned down is one to give again, which the wizard says too.
    if (err instanceof PublishFailure && err.code === "not-signed-in") return { categories: [], licenses: [] };
    throw err;
  }
}

export const cults3dPublisher: ProviderPublisher = {
  options,
  signedIn: async (userId) => Boolean(await getUserCults3dCredentials(userId)),
  problems: async () => ((await publicUrlForSites()) ? [] : ["no-public-url"]),
  publish,
};
