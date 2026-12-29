// Publishing a model to Cults3D through its GraphQL API, with the user's nickname and API key, as imports read it, always
// free of charge. Each file and picture goes to its storage with a form the API signs, then one call makes the design of
// them, public or secret. It has no drafts and no review: it's there once made, with all its files.
// Its examples (gist.github.com/sunny/07db54478ac030bd277c19cfe734648b) leave the uploads and "SECRET" out; its schema has
// them. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { openAsBlob } from "node:fs";
import path from "node:path";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { asRecord, asText, recordsOf } from "../../services/trendingModel";
import { descriptionText } from "../../services/publish/description";
import { pictureToPublish, withFileToPublish } from "../../services/publish/files";
import { sendToStorage } from "../../services/publish/storage";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOptions,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import {
  Cults3dApiError,
  Cults3dAuthError,
  type Cults3dCredentials,
  cults3dGraphql,
  cults3dNumericId,
  Cults3dRateLimitError,
} from "./api";
import { cults3dLicenseFrom } from "./license";
import { getUserCults3dCredentials, markCults3dApiRejected } from "./session";
import { parseCults3dModelUrl } from "./urls.generated";

/** How long the call that makes the design may take, and how long its lists are kept. */
const MAKE_TIMEOUT_MS = 2 * 60_000;
const LISTS_MS = 24 * 60 * 60_000;

/** A GraphQL string, or a list of them: JSON's are written the same. */
const literal = (value: string | string[]) => JSON.stringify(value);
const categoryNode = (id: string) => Buffer.from(`Category/${id}`).toString("base64");

type State = {
  /** The account it started on, so a run that comes back to another makes nothing there. */
  account?: string;
  /** Where each file and picture is in its storage, by its key ("picture:<id>", "plate:<id>", "file:<id>"). */
  uploads?: Record<string, string>;
  /** The user's designs by its title before it was made: after an answer that was lost, one more by it is it. */
  before?: string[];
  /** Set as the call that makes it goes: one whose answer was lost isn't sent again. */
  making?: boolean;
  /** Its page. */
  page?: string;
};

/** Over the API's rate limit: tried again later, and known to have done nothing. */
class RateLimited extends PublishFailure {
  constructor() {
    super("site-unreachable", null, true);
  }
}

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
    if (err instanceof Cults3dRateLimitError) throw new RateLimited();
    throw new PublishFailure("site-unreachable", null, true);
  }
}

/** The pages of the user's newest designs by this title. */
async function ownByTitle(run: PublishRun, credentials: Cults3dCredentials, title: string): Promise<string[]> {
  const data = await call(
    run.userId,
    credentials,
    `{ myself { creationsBatch(limit: 100, offset: 0) { results { name(locale: EN) url(locale: EN) } } } }`,
  );
  return recordsOf(asRecord(asRecord(data.myself)?.creationsBatch)?.results)
    .filter((one) => asText(one.name) === title)
    .flatMap((one) => asText(one.url) ?? []);
}

/** Puts one file in its storage, and gives where it is there, as the call that makes the design names it. */
async function upload(
  run: PublishRun,
  credentials: Cults3dCredentials,
  kind: "File" | "Image",
  file: { name: string; blob: Blob },
): Promise<string> {
  const answer = await call(
    run.userId,
    credentials,
    `mutation { create${kind}Uploader { uploader { url fields { name value } } errors } }`,
  );
  const uploader = asRecord(asRecord(answer[`create${kind}Uploader`])?.uploader);
  // The form leaves the name to the storage, to put where it says: put there here, so where it went is known.
  const fields = recordsOf(uploader?.fields).map(({ name, value }): [string, string] => [
    asText(name) ?? "",
    (typeof value === "string" ? value : "").replace("${filename}", () => file.name),
  ]);
  const key = fields.find(([name]) => name === "key")?.[1];
  if (!key) throw new PublishFailure("site-refused", "Cults3D gave no upload address");
  await sendToStorage(run, "Cults3D", { url: asText(uploader?.url) ?? "", fields }, file);
  return key;
}

/** Its description there, plain text, as the site shows it. A remix has no field for its original, so it's credited at
 *  the end, unless it is already. */
function descriptionOf(input: PublishInput): string {
  const plain = descriptionText(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  return original && !input.description.includes(original) ? `${plain}\n\nRemix of ${original}`.trim() : plain;
}

async function publish(run: PublishRun): Promise<PublishOutcome> {
  const { input } = run;
  const state = run.state as State;
  const done = (url: string): PublishOutcome => ({ url, externalId: null, draft: false });
  if (state.page) return done(state.page);
  const credentials = await getUserCults3dCredentials(run.userId);
  if (!credentials) throw new PublishFailure("not-signed-in");
  if (state.account && state.account !== credentials.nick) throw new PublishFailure("other-account");
  state.account = credentials.nick;
  if (state.making) {
    const known = new Set(state.before);
    const made = (await ownByTitle(run, credentials, input.title)).find((url) => !known.has(url));
    if (!made) throw new PublishFailure("made-unknown");
    return done(await keepPage(run, state, made));
  }
  return done(await make(run, credentials, state));
}

async function keepPage(run: PublishRun, state: State, url: string): Promise<string> {
  const page = parseCults3dModelUrl(url) ? url : null;
  if (!page) throw new PublishFailure("site-refused", "Cults3D gave no page for the design");
  delete state.making;
  state.page = page;
  // Before the save, which ends a run stopped as the call went: its page is the run's link even so.
  await run.published(page);
  await run.save({ state });
  return page;
}

async function make(run: PublishRun, credentials: Cults3dCredentials, state: State): Promise<string> {
  const { input } = run;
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

  const uploads = (state.uploads ??= {});
  const send = async (key: string, sending: () => Promise<string>) => {
    if (uploads[key]) return;
    await run.save({ step: "uploading" });
    uploads[key] = await sending();
    await run.save({ state });
  };
  for (const f of input.files) {
    const row = (f.kind === "plate" ? print.plates : print.files).find((one) => one.id === f.id);
    if (!row) throw new PublishFailure("profile-gone");
    await send(`${f.kind}:${f.id}`, () =>
      withFileToPublish({ printId: run.printId, ...f }, async (at) =>
        upload(run, credentials, "File", { name: path.basename(row.filename), blob: await openAsBlob(at) }),
      ),
    );
  }
  for (const [i, id] of input.pictures.entries()) {
    await send(`picture:${id}`, async () => {
      const { bytes, ext, type } = await pictureToPublish(run.printId, id);
      const blob = new Blob([new Uint8Array(bytes)], { type });
      return upload(run, credentials, "Image", { name: `picture-${i + 1}.${ext}`, blob });
    });
  }

  state.before = await ownByTitle(run, credentials, input.title);
  state.making = true;
  await run.save({ state, step: "uploading" });
  let answer: Record<string, unknown> | null;
  try {
    const data = await call(
      run.userId,
      credentials,
      `mutation { createCreation(
        name: ${literal(input.title)}
        description: ${literal(descriptionOf(input))}
        imageKeys: ${literal(input.pictures.map((id) => uploads[`picture:${id}`]))}
        fileKeys: ${literal(input.files.map((f) => uploads[`${f.kind}:${f.id}`]))}
        locale: EN
        categoryId: ${literal(categoryNode(category.parentId ?? category.id))}
        subCategoryIds: ${literal(category.parentId ? [categoryNode(category.id)] : [])}
        downloadPrice: 0
        currency: EUR
        licenseCode: ${literal(license)}
        tagNames: ${literal(input.tags)}
        madeWithAi: ${input.aiGenerated === true}
        visibility: ${input.visibility === "public" ? "PUBLIC" : "SECRET"}
      ) { creation { url(locale: EN) } errors } }`,
      MAKE_TIMEOUT_MS,
    );
    answer = asRecord(data.createCreation);
  } catch (err) {
    // Refused outright, nothing was made; where its answer was lost, the next try looks for it.
    if (err instanceof RateLimited || (err instanceof PublishFailure && !err.retry)) {
      delete state.making;
      await run.save({ state });
    }
    throw err;
  }
  const url = asText(asRecord(answer?.creation)?.url);
  if (!url) {
    delete state.making;
    await run.save({ state });
    const errors = Array.isArray(answer?.errors) ? answer.errors.map(asText).filter(Boolean) : [];
    throw new PublishFailure("site-refused", errors.join("; ").slice(0, 500) || "Cults3D made no design");
  }
  return keepPage(run, state, url);
}

type Lists = { categories: PublishOptions["categories"]; licenses: { id: string; code: string }[] };
let lists: { at: number; value: Lists } | null = null;

/** Its categories, and the licences a free design may have, as its API lists them (read again after a day). */
async function listsOf(userId: string, credentials: Cults3dCredentials): Promise<Lists> {
  if (lists && Date.now() - lists.at < LISTS_MS) return lists.value;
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
  publish,
};
