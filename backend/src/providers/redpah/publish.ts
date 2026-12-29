// Publishing a model to Redpah through the API its own "Sell a File" form calls, as the user, with the sign-in imports
// use (session.ts), always free of charge. Each picture and file goes to its storage at an address the site signs, then
// one call makes the model of them. Redpah has no drafts: it's public once made, so nothing is there before that call.
// docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { openAsBlob } from "node:fs";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { asRecord, recordsOf } from "../../services/trendingModel";
import { descriptionHtml, paragraphHtml } from "../../services/publish/description";
import { pictureToPublish, withFileToPublish } from "../../services/publish/files";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOptions,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import { decodeHtmlEntities } from "../../utils/htmlEntities";
import { fetchPublic } from "../../utils/remoteRequest";
import { redpahRequest, type RedpahAuth } from "./api";
import { REDPAH_LICENSES } from "./license";
import { getUserRedpahAuth, getUserRedpahId, markRedpahSessionRejected } from "./session";
import { redpahModelUrl } from "./urls.generated";

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** Too many uploads in a row are turned away for a minute: how long each wait is, and how many a call gets. And how
 *  long its categories are kept. */
export const redpahTiming = { limitWaitMs: 60_000, limitWaits: 5, categoriesMs: 24 * 60 * 60_000 };
// S3, where its files are kept: by its shared name, its region's, or the bucket's own.
const STORAGE_HOST = /^(?:[a-z0-9-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/;

const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

/** What it says is wrong: each field's own errors, else its message. */
function refusalOf(json: unknown): string | null {
  const body = asRecord(json);
  const errors = asRecord(body?.errors);
  const lines = errors ? Object.values(errors).flatMap((value) => (Array.isArray(value) ? value.map(text) : [])) : [];
  return [...new Set(lines.filter(Boolean))].join("; ").slice(0, 500) || text(body?.message).slice(0, 500) || null;
}

/** One call as the user. A burst it turned away waits its minute out; a Stop meanwhile ends it. */
async function call(run: PublishRun, auth: RedpahAuth, path: string, body?: Record<string, unknown>): Promise<unknown> {
  for (let waits = 0; ; waits++) {
    let res: { status: number; json: unknown };
    try {
      res = await redpahRequest(path, auth, body);
    } catch {
      throw new PublishFailure("site-unreachable", null, true);
    }
    if (res.status === 401) {
      await markRedpahSessionRejected(run.userId, auth);
      throw new PublishFailure("not-signed-in");
    }
    if (res.status === 429 && waits < redpahTiming.limitWaits) {
      if (await run.wait(redpahTiming.limitWaitMs)) continue;
      throw new PublishFailure("cancelled");
    }
    if (res.status === 429 || res.status >= 500) throw new PublishFailure("site-unreachable", null, true);
    if (res.status < 200 || res.status >= 300) {
      throw new PublishFailure("site-refused", refusalOf(res.json) ?? `HTTP ${res.status}`);
    }
    return res.json;
  }
}

/** A file in its storage, as the call that makes the model names it. */
type Upload = { uuid: string; ext: string };

/** Puts one file in its storage at the address Redpah signs: a form to post it to, or an address to put it at. */
async function upload(
  run: PublishRun,
  auth: RedpahAuth,
  type: "product_file" | "image",
  file: { name: string; blob: Blob },
): Promise<Upload> {
  const signed = asRecord(
    await call(run, auth, "uploads/presign", { type, filename: file.name, size: file.blob.size }),
  );
  const form = asRecord(signed?.upload);
  const to = text(form?.url) || text(signed?.upload_url);
  const kept = { uuid: text(signed?.uuid), ext: text(signed?.ext) };
  if (!kept.uuid || !URL.canParse(to)) throw new PublishFailure("site-refused", "Redpah gave no upload address");
  const url = new URL(to);
  if (url.protocol !== "https:" || url.port || url.username || !STORAGE_HOST.test(url.hostname)) {
    throw new PublishFailure("site-refused", "Redpah gave storage Thingport won't send files to");
  }
  let body: FormData | Blob = file.blob;
  if (form) {
    body = new FormData();
    for (const [key, value] of Object.entries(asRecord(form.fields) ?? {})) body.append(key, text(value));
    // Last, as a storage form's policy has it.
    body.append("file", file.blob, file.name);
  }
  if (run.cancelled()) throw new PublishFailure("cancelled");
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const sent = await fetchPublic(url.href, {
    method: form ? "POST" : "PUT",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  await sent?.body?.cancel().catch(() => undefined);
  if (!sent?.ok) throw new PublishFailure("upload-failed", sent ? `HTTP ${sent.status}` : null, true);
  return kept;
}

/** Its description there. A remix has no field for its original, so it's credited at the end, unless it is already. */
function descriptionOf(input: PublishInput): string {
  const html = descriptionHtml(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  return original && !input.description.includes(original) ? `${html}${paragraphHtml(`Remix of ${original}`)}` : html;
}

/** The user's models there by this title, as their profile lists them, the newest first. */
async function ownByTitle(run: PublishRun, auth: RedpahAuth, account: string, title: string): Promise<string[]> {
  const list = asRecord(await call(run, auth, `profile/${account}/products`));
  return recordsOf(list?.data)
    .filter((model) => decodeHtmlEntities(text(model.name)).trim() === title)
    .map((model) => text(model.id))
    .filter(Boolean);
}

type State = {
  /** The account it started on: a file uploaded as one isn't another's to use. */
  account?: string;
  /** Each picture and file in its storage, by its key ("picture:<id>", "plate:<id>", "file:<id>"), once it's up. */
  uploads?: Record<string, Upload>;
  /** The user's models by its title before it was made. Set as the call that makes it goes: after an answer that was
   *  lost, one more by that title is it. */
  before?: string[];
  productId?: string;
};

async function publish(run: PublishRun): Promise<PublishOutcome> {
  const input = run.input;
  const state = run.state as State;
  const done = (id: string): PublishOutcome => ({ url: redpahModelUrl(id), externalId: id, draft: false });
  if (state.productId) return done(state.productId);
  const auth = await getUserRedpahAuth(run.userId);
  if (!auth) throw new PublishFailure("not-signed-in");
  const account = (await getUserRedpahId(run.userId)) ?? text(asRecord(await call(run, auth, "me"))?.id);
  if (!account) throw new PublishFailure("site-unreachable", null, true);
  if (state.account && state.account !== account) throw new PublishFailure("other-account");
  state.account = account;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      plates: { select: { id: true, filename: true } },
      files: { where: { storagePath: { not: PENDING_STORAGE_PATH } }, select: { id: true, filename: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = Object.entries(REDPAH_LICENSES).find(([, id]) => id === input.license)?.[0];
  if (!license) throw new PublishFailure("license-not-offered");

  // Its page there from now on, before the save, which ends a run stopped as the call went.
  const made = async (id: string) => {
    state.productId = id;
    await run.published(redpahModelUrl(id));
    await run.save({ state });
    return done(id);
  };
  if (state.before) {
    const known = new Set(state.before);
    const found = (await ownByTitle(run, auth, account, input.title)).find((id) => !known.has(id));
    if (found) return made(found);
  }

  const uploads = (state.uploads ??= {});
  const files: { key: string; name: string }[] = [];
  for (const f of input.files) {
    const key = `${f.kind}:${f.id}`;
    const row = (f.kind === "plate" ? print.plates : print.files).find((one) => one.id === f.id);
    if (!row) throw new PublishFailure("profile-gone");
    files.push({ key, name: row.filename });
    if (uploads[key]) continue;
    await run.save({ step: "uploading" });
    uploads[key] = await withFileToPublish({ printId: run.printId, ...f }, async (at) =>
      upload(run, auth, "product_file", { name: row.filename, blob: await openAsBlob(at) }),
    );
    await run.save({ state });
  }
  for (const [i, id] of input.pictures.entries()) {
    const key = `picture:${id}`;
    if (uploads[key]) continue;
    await run.save({ step: "uploading" });
    const { bytes, ext, type } = await pictureToPublish(run.printId, id);
    const blob = new Blob([new Uint8Array(bytes)], { type });
    uploads[key] = await upload(run, auth, "image", { name: `picture-${i + 1}.${ext}`, blob });
    await run.save({ state });
  }

  state.before = await ownByTitle(run, auth, account, input.title);
  await run.save({ state, step: "uploading" });
  const answer = await call(run, auth, "products", {
    name: input.title,
    category_id: Number(input.categoryId),
    license_id: Number(license),
    price: 0,
    description: descriptionOf(input),
    files: files.map(({ key, name }) => ({ ...uploads[key], original_filename: name })),
    images: input.pictures.map((id) => uploads[`picture:${id}`]),
  });
  const id = text(asRecord(asRecord(answer)?.data)?.id);
  if (!/^\d+$/.test(id)) throw new PublishFailure("site-refused", "Redpah made no model");
  return made(id);
}

let categories: { at: number; rows: PublishOptions["categories"] } | null = null;

/** Its ten categories, anyone's to read, as its form lists them (read again after a day). */
async function categoryRows(): Promise<PublishOptions["categories"]> {
  if (categories && Date.now() - categories.at < redpahTiming.categoriesMs) return categories.rows;
  const { status, json } = await redpahRequest("categories", null);
  const rows = recordsOf(asRecord(json)?.data).flatMap((category) => {
    const id = text(category.id);
    const name = text(category.name);
    return id && name ? [{ id, name, parentId: null }] : [];
  });
  if (status !== 200 || !rows.length) throw new Error(`Couldn't read Redpah's categories (HTTP ${status})`);
  categories = { at: Date.now(), rows };
  return rows;
}

export const redpahPublisher: ProviderPublisher = {
  options: async () => ({ categories: await categoryRows(), licenses: Object.values(REDPAH_LICENSES) }),
  signedIn: async (userId) => Boolean(await getUserRedpahAuth(userId)),
  publish,
};
