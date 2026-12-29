// Publishing a model to MyMiniFactory through its upload API, as the user, signed in through their own app (account.ts).
// The object is made private, with a list of the files and pictures it will have, each is then sent to the id it gives
// them, and only a complete one is made public. MyMiniFactory's team checks a public one first, which the run waits for.
// Its documentation: github.com/MyMiniFactory/api-documentation. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { openAsBlob } from "node:fs";
import fs from "node:fs/promises";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { asRecord, asText, recordsOf } from "../../services/trendingModel";
import { descriptionText } from "../../services/publish/description";
import { pictureToPublish, withFileToPublish } from "../../services/publish/files";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import { isCloudflareChallenge } from "../../services/flaresolverr";
import { browserCredentialRequest } from "../credentialRequest";
import { hasMyminifactoryUser, myminifactoryUser, rejectMyminifactoryUserToken } from "./account";
import { isMyminifactoryObjectPublic, myminifactoryObjectUrl } from "./api";
import { getMyminifactoryApiKey } from "./apiKey";
import manifest from "./manifest.generated";
import { parseMyminifactoryObjectUrl } from "./urls.generated";

const API_BASE = `${manifest.site}/api/v2`;
const TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** The most it takes of one file. */
const FILE_MAX_BYTES = 100 * 1024 * 1024;
const PRIVATE = 0;
const PUBLIC = 2;

/** What each licence allows, as the picks its form has: credit asked for, changing it, selling it, and passing on what's
 *  made of it under the same terms. */
const PICKS: Record<string, { remix: boolean; commercial: boolean; share: boolean }> = {
  "CC-BY-4.0": { remix: true, commercial: true, share: false },
  "CC-BY-SA-4.0": { remix: true, commercial: true, share: true },
  "CC-BY-ND-4.0": { remix: false, commercial: true, share: false },
  "CC-BY-NC-4.0": { remix: true, commercial: false, share: false },
  "CC-BY-NC-SA-4.0": { remix: true, commercial: false, share: true },
  "CC-BY-NC-ND-4.0": { remix: false, commercial: false, share: false },
};

type State = {
  /** The account it started on, so a run that comes back to another sends nothing to an object that isn't its. */
  account?: string | null;
  objectId?: string;
  /** Its page, as MyMiniFactory gave it. */
  page?: string;
  /** Set as the call that makes the object goes: one cut short leaves it unknown whether MyMiniFactory made it. */
  making?: boolean;
  /** The id each file and picture is sent to, by its key ("picture:<id>", "plate:<id>", "file:<id>"). */
  uploads?: Record<string, string>;
  /** The keys of those that are up. */
  sent?: string[];
  /** It was asked to be public. */
  asked?: boolean;
};

/** One call as the user, its answer as JSON. */
async function call(
  run: PublishRun,
  token: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  sent?: { json: unknown } | { file: Blob; type: string },
): Promise<Record<string, unknown> | null> {
  const upload = sent && "file" in sent;
  let res: Response;
  let answer: Record<string, unknown> | null;
  try {
    res = await browserCredentialRequest("myminifactory-api", `${API_BASE}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(sent ? { "Content-Type": upload ? sent.type : "application/json" } : {}),
      },
      ...(sent ? { body: upload ? sent.file : JSON.stringify(sent.json) } : {}),
      timeoutMs: upload ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS,
    });
    answer = asRecord(await res.json().catch(() => null));
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (res.status === 401) {
    await rejectMyminifactoryUserToken(run.userId, token);
    throw new PublishFailure("not-signed-in");
  }
  if (res.status === 429 || res.status >= 500 || isCloudflareChallenge(res.headers)) {
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (!res.ok) {
    const said = asText(answer?.error_description) ?? asText(answer?.detail) ?? asText(answer?.message);
    throw new PublishFailure("site-refused", said?.slice(0, 500) ?? `HTTP ${res.status}`);
  }
  return answer;
}

/** Its description there, plain text. A remix has no field for its original, so it's credited at the end, unless it is
 *  already. */
function descriptionOf(input: PublishInput): string {
  const plain = descriptionText(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  return original && !input.description.includes(original) ? `${plain}\n\nRemix of ${original}`.trim() : plain;
}

type Item = {
  key: string;
  name: string;
  type: string;
  size: number;
  send: (at: (blob: Blob) => Promise<void>) => Promise<void>;
};

/** What goes with the object, sized, its files first. Refused before anything is made where one is too big. */
async function itemsOf(run: PublishRun): Promise<{ files: Item[]; pictures: Item[] }> {
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      plates: { select: { id: true, filename: true } },
      files: { where: { storagePath: { not: PENDING_STORAGE_PATH } }, select: { id: true, filename: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const files: Item[] = [];
  for (const f of run.input.files) {
    const row = (f.kind === "plate" ? print.plates : print.files).find((one) => one.id === f.id);
    if (!row) throw new PublishFailure("profile-gone");
    const source = { printId: run.printId, ...f };
    const size = await withFileToPublish(source, async (at) => (await fs.stat(at)).size);
    if (size > FILE_MAX_BYTES) {
      throw new PublishFailure("site-refused", `${row.filename}: MyMiniFactory takes files of up to 100 MB`);
    }
    const type = "application/octet-stream";
    files.push({
      key: `${f.kind}:${f.id}`,
      name: row.filename,
      type,
      size,
      send: (to) => withFileToPublish(source, async (at) => to(await openAsBlob(at, { type }))),
    });
  }
  const pictures: Item[] = [];
  for (const [i, id] of run.input.pictures.entries()) {
    const { bytes, ext, type } = await pictureToPublish(run.printId, id);
    pictures.push({
      key: `picture:${id}`,
      name: `picture-${i + 1}.${ext}`,
      type,
      size: bytes.length,
      send: async (to) => to(new Blob([new Uint8Array((await pictureToPublish(run.printId, id)).bytes)], { type })),
    });
  }
  return { files, pictures };
}

/** Makes the object, private until its files are up, and keeps the id each of those is sent to. */
async function make(run: PublishRun, token: string, state: State, items: { files: Item[]; pictures: Item[] }) {
  const { input } = run;
  const picks = PICKS[input.license];
  if (!picks) throw new PublishFailure("license-not-offered");
  const listed = (list: Item[]) => list.map(({ name, size }) => ({ filename: name, size }));
  state.making = true;
  await run.save({ state, step: "draft" });
  const made = await call(run, token, "POST", "/object", {
    json: {
      name: input.title,
      description: descriptionOf(input),
      visibility: PRIVATE,
      tags: input.tags.map((tag) => tag.replaceAll(",", " ")).join(","),
      licenses: [
        { type: "mention", value: true },
        { type: "remix", value: picks.remix },
        { type: "commercial-use", value: picks.commercial },
        { type: "share", value: picks.share },
        { type: "exclusivity", value: false },
        { type: "store", value: false },
      ],
      files: listed(items.files),
      images: listed(items.pictures),
    },
  }).catch((err: unknown) => {
    // Sent, but its answer lost: whether it's there is unknown, so it isn't sent again.
    throw err instanceof PublishFailure && err.retry ? new PublishFailure("made-unknown") : err;
  });
  delete state.making;
  const id = asText(made?.id);
  if (!id || !/^\d+$/.test(id)) throw new PublishFailure("site-refused", "MyMiniFactory made no object");
  state.objectId = id;
  const page = asText(made?.object_url);
  state.page = page && parseMyminifactoryObjectUrl(page)?.objectId === id ? page : myminifactoryObjectUrl(id);
  // Its answer lists them in the order they were asked for.
  const uploads: Record<string, string> = {};
  for (const [list, answered] of [
    [items.files, recordsOf(made?.files)],
    [items.pictures, recordsOf(made?.images)],
  ] as const) {
    for (const [i, item] of list.entries()) {
      const uploadId = asText(answered[i]?.upload_id);
      if (uploadId) uploads[item.key] = uploadId;
    }
  }
  state.uploads = uploads;
  // Before the save, which ends a run stopped as the call went: its object is the run's link even so.
  await run.drafted(state.page);
  await run.save({ state });
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const state = run.state as State;
  const user = await myminifactoryUser(run.userId).catch(() => {
    throw new PublishFailure("site-unreachable", null, true);
  });
  if (state.asked && state.objectId) return review(run, state, user?.token ?? null);
  if (!user) throw new PublishFailure("not-signed-in");
  if (state.account && user.account && state.account !== user.account) throw new PublishFailure("other-account");
  state.account ??= user.account;
  // Asked again, it could make a second: the user looks on MyMiniFactory instead.
  if (!state.objectId && state.making) throw new PublishFailure("made-unknown");

  const items = await itemsOf(run);
  if (!state.objectId) await make(run, user.token, state, items);
  const id = state.objectId!;
  const page = state.page ?? myminifactoryObjectUrl(id);
  await run.drafted(page);

  const sent = (state.sent ??= []);
  for (const [endpoint, list] of [
    ["file", items.files],
    ["image", items.pictures],
  ] as const) {
    for (const item of list) {
      if (sent.includes(item.key)) continue;
      const uploadId = state.uploads?.[item.key];
      if (!uploadId) throw new PublishFailure("site-refused", `MyMiniFactory made no place for ${item.name}`);
      await run.save({ step: "uploading" });
      // A long upload can outlast an hour's token: asked for each time, renewed where it's nearly out.
      const token = (await myminifactoryUser(run.userId).catch(() => null))?.token ?? user.token;
      await item.send(async (file) => {
        const path = `/${endpoint}?upload_id=${encodeURIComponent(uploadId)}`;
        await call(run, token, "POST", path, { file, type: item.type });
      });
      sent.push(item.key);
      await run.save({ state });
    }
  }

  const token = (await myminifactoryUser(run.userId).catch(() => null))?.token ?? user.token;
  const status = await call(run, token, "GET", `/objects/${id}/upload_status`);
  const failed = [...recordsOf(status?.files), ...recordsOf(status?.images)]
    .filter((one) => one.status === "failed")
    .map((one) => asText(one.upload_id));
  if (failed.length) {
    // Sent again to the same place on the next try, as its documentation says.
    state.sent = sent.filter((key) => !failed.includes(state.uploads?.[key] ?? ""));
    await run.save({ state });
    throw new PublishFailure("upload-failed", null, true);
  }
  if (run.input.visibility === "private") return { url: page, externalId: id, draft: false };

  await run.save({ step: "reviewing", status: "reviewing" });
  await call(run, token, "PATCH", `/objects/${id}`, { json: { visibility: PUBLIC } });
  state.asked = true;
  await run.save({ state });
  return review(run, state, token);
}

/** Whether it's out. The instance's API key sees only what anyone may; without one, its owner's view says when it was
 *  published. */
async function review(run: PublishRun, state: State, token: string | null): Promise<PublishOutcome | "pending"> {
  const id = state.objectId!;
  const page = state.page ?? myminifactoryObjectUrl(id);
  await run.drafted(page);
  const apiKey = await getMyminifactoryApiKey();
  let out = false;
  if (apiKey) {
    out = await isMyminifactoryObjectPublic(id, apiKey).catch(() => {
      throw new PublishFailure("site-unreachable", null, true);
    });
  } else {
    if (!token) throw new PublishFailure("not-signed-in");
    out = Boolean(asText((await call(run, token, "GET", `/objects/${id}`))?.published_at));
  }
  if (out) return { url: page, externalId: id, draft: false };
  await run.save({ step: "reviewing", status: "reviewing" });
  return "pending";
}

export const myminifactoryPublisher: ProviderPublisher = {
  options: async () => ({ categories: [], licenses: Object.keys(PICKS) }),
  signedIn: hasMyminifactoryUser,
  publish,
};
