// Publishing a model to YouMagine through the forms its own upload pages send, as the user, with the sign-in imports use
// (session.ts). The design is made as a draft first, so everything after has one to belong to. Each picture and file
// goes to its storage at an address the site signs, then the draft's form is saved with all of them. Left there it's a
// draft to finish; asked to be published, its team reviews it, and the run waits until it's out.
// docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import * as cheerio from "cheerio";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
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
import { HttpError } from "../../utils/fileUtils";
import { fetchPublic } from "../../utils/remoteRequest";
import {
  signedInOn,
  YoumagineAuthError,
  youmagineModelFromPage,
  youmagineRequest,
  type YoumagineAnswer,
  type YoumagineSend,
  type YoumagineSession,
} from "./api";
import { YOUMAGINE_LICENSE_CODES } from "./license";
import manifest from "./manifest.generated";
import { getUserYoumagineSession, getYoumagineConnection, withYoumagineSession } from "./session";
import { YOUMAGINE_GENERAL_CATEGORIES } from "./siteCategories";
import { youmagineModelUrl } from "./urls.generated";

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
const TURBO = "text/vnd.turbo-stream.html, text/html, application/xhtml+xml";
// Its storage: the one its downloads come from.
const STORAGE_HOST = new URL(manifest.endpoints.files).hostname;
/** The licences its form offers: all it shows but its store's own, and BY-NC, which only older designs have. */
const LICENSES = Object.entries(YOUMAGINE_LICENSE_CODES).filter(([code]) => code !== "commercial" && code !== "ccbync");
/** The names of the files sent that its "Technical information" lists. */
const FILES_NAMED = 50;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const editUrlOf = (slug: string) => `${youmagineModelUrl(slug)}/edit`;

/** One call as the user, or as a visitor without a sign-in. Out of reach, too many at once or an error of its own is
 *  tried again later. */
async function call(
  target: string,
  session: YoumagineSession | null,
  how: { accept?: string; send?: YoumagineSend } = {},
): Promise<YoumagineAnswer> {
  let res: YoumagineAnswer;
  try {
    res = await youmagineRequest(target, session, how);
  } catch (err) {
    if (err instanceof YoumagineAuthError) throw err;
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (res.status === 429 || res.status >= 500) throw new PublishFailure("site-unreachable", null, true);
  return res;
}

/** One of its pages as the user, which has to be there. */
async function page(target: string, session: YoumagineSession): Promise<cheerio.CheerioAPI> {
  const res = await call(target, session);
  if (res.status !== 200) throw new PublishFailure("site-refused", `HTTP ${res.status}`);
  return cheerio.load(res.body);
}

/** The form on a page that's sent to `action`, where there is one. */
const formTo = ($: cheerio.CheerioAPI, action: string) =>
  $("form[action]")
    .filter((_, el) => {
      const to = $(el).attr("action") ?? "";
      return URL.canParse(to, manifest.site) && new URL(to, manifest.site).pathname === action;
    })
    .first();

/** The token a form is sent with: its own, else the page's. */
function tokenOf($: cheerio.CheerioAPI, action?: string): string {
  const own = action ? formTo($, action).find('input[name="authenticity_token"]').first().attr("value") : undefined;
  const token = own || $('meta[name="csrf-token"]').attr("content");
  if (!token) throw new PublishFailure("site-refused", "YouMagine's page has no form Thingport knows");
  return token;
}

/** What a design's page tells its owner of its status, beside buttons it has in every one: "This design is not
 *  published." for a draft, with "Pending review." after it while its team has it. */
const statusOn = ($: cheerio.CheerioAPI) =>
  $(".ym-design-control-bar").clone().find(".ym-design-controls").remove().end().text();

/** Why its form came back rather than being taken, in its own words; null for one that was taken. */
function refusalIn(res: YoumagineAnswer): string | null {
  if (res.status >= 300 && res.status < 400) return null;
  const $ = cheerio.load(res.body);
  if (res.status < 400 && !$(".field_with_errors").length) return null;
  const said = $(".error, .errors li, .invalid-feedback, .alert-danger, [class*='error-message'], [class*='__error']")
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return [...new Set(said)].join("; ").slice(0, 500) || `HTTP ${res.status}`;
}

type State = {
  /** The account it started on, so a run that comes back to another sends nothing to a design that isn't its. */
  account?: string | null;
  slug?: string;
  /** Set as the call that makes its draft goes: one cut short leaves it unknown whether YouMagine made it. */
  making?: boolean;
  /** Each picture's and file's id in its storage, by its key ("picture:<id>", "plate:<id>", "file:<id>"). */
  uploads?: Record<string, string>;
  /** Set as the draft's form goes with its files: sent again after a lost answer, it could hold them twice. */
  saving?: boolean;
  saved?: boolean;
  /** Its team was asked to publish it. */
  asked?: boolean;
};

/** Puts one file in its storage, at the address YouMagine signs for it: the id its form names the file by. */
async function upload(
  run: PublishRun,
  session: YoumagineSession,
  token: string,
  file: { name: string; type: string; blob: Blob; md5: string },
): Promise<string> {
  const res = await call("/rails/active_storage/direct_uploads", session, {
    accept: "application/json",
    send: {
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token, "X-Requested-With": "XMLHttpRequest" },
      body: JSON.stringify({
        blob: { filename: file.name, content_type: file.type, byte_size: file.blob.size, checksum: file.md5 },
      }),
    },
  });
  let answer: { signed_id?: unknown; direct_upload?: { url?: unknown; headers?: Record<string, unknown> } } | null;
  try {
    answer = JSON.parse(res.body);
  } catch {
    answer = null;
  }
  const id = text(answer?.signed_id);
  const to = text(answer?.direct_upload?.url);
  if (!id || !URL.canParse(to)) throw new PublishFailure("site-refused", `${file.name}: HTTP ${res.status}`);
  const url = new URL(to);
  if (url.protocol !== "https:" || url.port || url.username || url.hostname !== STORAGE_HOST) {
    throw new PublishFailure("site-refused", "YouMagine gave storage Thingport won't send files to");
  }
  if (run.cancelled()) throw new PublishFailure("cancelled");
  const headers = Object.entries(answer?.direct_upload?.headers ?? {}).map(([key, value]) => [key, text(value)]);
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const put = await fetchPublic(url.href, {
    method: "PUT",
    // Public, as its own page puts them: its downloads are links straight to the file.
    headers: { ...Object.fromEntries(headers), "x-amz-acl": "public-read" },
    body: file.blob,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  await put?.body?.cancel().catch(() => undefined);
  if (!put?.ok) throw new PublishFailure("upload-failed", put ? `HTTP ${put.status}` : null, true);
  return id;
}

/** Its description there. A remix has no field for its original, so it's credited at the end, unless it is already. */
function descriptionOf(input: PublishInput): string {
  const html = descriptionHtml(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  return original && !input.description.includes(original) ? `${html}${paragraphHtml(`Remix of ${original}`)}` : html;
}

/** Its category there and, where one of its types was picked, that and the group it's sent under. */
function categoryOf(id: string | null) {
  for (const category of YOUMAGINE_GENERAL_CATEGORIES) {
    if (String(category.id) === id) return { id: category.id, group: null, type: null };
    const type = category.types.find((one) => String(one.id) === id);
    if (type) return { id: category.id, group: category.group, type: type.id };
  }
  throw new PublishFailure("site-refused", "YouMagine doesn't have that category");
}

/** The field its form takes a file under, by what it is. */
function fieldOf(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return ext === ".pdf" ? "design[pdf_files][]" : ext === ".mp4" ? "design[videos][]" : "design[documents][]";
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const state = run.state as State;
  // In its team's hands: that's looked at with or without a sign-in, as a review can outlast one.
  if (state.asked && state.slug) return review(run, state.slug);
  try {
    return await withYoumagineSession(run.userId, async (session) => {
      if (!session) throw new PublishFailure("not-signed-in");
      return send(run, session);
    });
  } catch (err) {
    if (err instanceof YoumagineAuthError) throw new PublishFailure("not-signed-in");
    // Another sign-in came while this one was turned down: the next try goes with that.
    if (err instanceof HttpError && err.status === 409) throw new PublishFailure("site-unreachable", null, true);
    throw err;
  }
}

async function send(run: PublishRun, session: YoumagineSession): Promise<PublishOutcome | "pending"> {
  const input = run.input;
  const state = run.state as State;
  const account = (await getYoumagineConnection(run.userId)).account?.handle ?? null;
  if (state.account && account && state.account !== account) throw new PublishFailure("other-account");
  state.account ??= account;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      plates: { select: { id: true, filename: true } },
      files: { where: { storagePath: { not: PENDING_STORAGE_PATH } }, select: { id: true, filename: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = LICENSES.find(([, id]) => id === input.license)?.[0];
  if (!license) throw new PublishFailure("license-not-offered");
  const category = categoryOf(input.categoryId);
  const description = descriptionOf(input);
  if (!description) throw new PublishFailure("no-description");

  // Asked again, it could make a second: the user looks on YouMagine instead.
  if (!state.slug && state.making) throw new PublishFailure("made-unknown");
  if (!state.slug) {
    const form = new FormData();
    form.set("authenticity_token", tokenOf(await page("/designs/new", session), "/designs"));
    form.set("design[name]", input.title);
    // It makes no design without one.
    form.set("design[premium_category_id]", String(category.id));
    form.set("commit", "Save");
    state.making = true;
    await run.save({ state, step: "draft" });
    const made = await call("/designs", session, { accept: TURBO, send: { body: form } }).catch((err: unknown) => {
      // Sent, but its answer lost: whether it's there is unknown, so it isn't sent again.
      throw err instanceof PublishFailure && err.retry ? new PublishFailure("made-unknown") : err;
    });
    // It sends the browser on to the draft's form: by a redirect, or by a Turbo stream that says where.
    const slug = `${made.location ?? ""} ${made.body}`.match(/\/designs\/([a-z0-9][a-z0-9-]{0,199})\/edit\b/i)?.[1];
    delete state.making;
    if (!slug) throw new PublishFailure("site-refused", refusalIn(made) ?? "YouMagine made no design");
    state.slug = slug.toLowerCase();
    // Before the save, which ends a run stopped as the call went: its draft is the run's link even so.
    await run.drafted(editUrlOf(state.slug));
    await run.save({ state });
  }
  const slug = state.slug;
  const design = `/designs/${slug}`;
  const editUrl = editUrlOf(slug);
  await run.drafted(editUrl);

  // Its answer to the form was lost: the draft lists its files where it took it.
  if (state.saving && !state.saved) {
    const kept = await call(design, session);
    if (kept.status === 200 && youmagineModelFromPage(kept.body, slug)?.files.length) state.saved = true;
    delete state.saving;
    await run.save({ state });
  }

  if (!state.saved) {
    const $ = await page(`${design}/edit`, session);
    const token = tokenOf($);
    const offered = $('select[name*="category_id"] option')
      .toArray()
      .map((el) => $(el).attr("value"))
      .filter(Boolean);
    if (offered.length && !offered.includes(String(category.id))) {
      throw new PublishFailure("site-refused", "YouMagine doesn't offer your account that category");
    }
    const uploads = (state.uploads ??= {});
    for (const [i, id] of input.pictures.entries()) {
      const key = `picture:${id}`;
      if (uploads[key]) continue;
      await run.save({ step: "uploading" });
      const { bytes, ext, type } = await pictureToPublish(run.printId, id);
      uploads[key] = await upload(run, session, token, {
        name: `picture-${i + 1}.${ext}`,
        type,
        blob: new Blob([new Uint8Array(bytes)], { type }),
        md5: createHash("md5").update(bytes).digest("base64"),
      });
      await run.save({ state });
    }
    const files = input.files.map((f) => {
      const row = (f.kind === "plate" ? print.plates : print.files).find((one) => one.id === f.id);
      if (!row) throw new PublishFailure("profile-gone");
      return { key: `${f.kind}:${f.id}`, source: { printId: run.printId, ...f }, name: row.filename };
    });
    for (const file of files) {
      if (uploads[file.key]) continue;
      await run.save({ step: "uploading" });
      uploads[file.key] = await withFileToPublish(file.source, async (at) => {
        const hash = createHash("md5");
        await pipeline(createReadStream(at), hash);
        const type = "application/octet-stream";
        return upload(run, session, token, {
          name: file.name,
          type,
          blob: await openAsBlob(at, { type }),
          md5: hash.digest("base64"),
        });
      });
      await run.save({ state });
    }

    const form = new FormData();
    form.set("_method", "patch");
    form.set("authenticity_token", tokenOf($, design));
    form.set("design[name]", input.title);
    form.set("design[description]", description);
    // Its "Technical information", which it won't do without: what's in the download.
    const named = files.slice(0, FILES_NAMED).map((file) => file.name);
    const more = files.length - named.length;
    form.set("design[materials]", paragraphHtml(`Files: ${named.join(", ")}${more ? ` and ${more} more` : ""}`));
    form.set("tag_list", input.tags.map((tag) => tag.replaceAll(",", " ")).join(","));
    form.set("design[premium_category_id]", String(category.id));
    if (category.type) form.append(`subcategory_ids[${category.group}][]`, String(category.type));
    form.set("design[price]", "0");
    form.set("design[license]", license);
    for (const id of input.pictures) form.append("design[images][]", uploads[`picture:${id}`]);
    for (const file of files) form.append(fieldOf(file.name), uploads[file.key]);
    form.set("commit", "Save");
    state.saving = true;
    await run.save({ state });
    const answer = await call(design, session, { accept: TURBO, send: { body: form } });
    delete state.saving;
    const refused = refusalIn(answer);
    if (refused) throw new PublishFailure("site-refused", refused);
    state.saved = true;
    await run.save({ state });
  }
  if (input.visibility === "draft") return { url: editUrl, externalId: null, draft: true };

  const publishing = `${design}/mark_as/published`;
  const $ = await page(design, session);
  // Already with its team where an earlier try's press went through.
  if (!/pending/i.test(statusOn($))) {
    const form = new FormData();
    form.set("_method", "put");
    form.set("authenticity_token", tokenOf($, publishing));
    await run.save({ step: "reviewing", status: "reviewing" });
    const refused = refusalIn(await call(publishing, session, { accept: TURBO, send: { body: form } }));
    if (refused) throw new PublishFailure("site-refused", refused);
  }
  state.asked = true;
  await run.save({ state, step: "reviewing", status: "reviewing" });
  return review(run, slug);
}

/** A design's page as its owner sees it; null without a sign-in that still works. */
async function ownPage(userId: string, design: string): Promise<string | null> {
  try {
    return await withYoumagineSession(userId, async (session) => {
      if (!session) return null;
      const own = await call(design, session);
      if (own.status === 200) {
        // A draft opens for a visitor too, which a sign-in that ran out makes this.
        if (!signedInOn(cheerio.load(own.body))) throw new YoumagineAuthError();
        return own.body;
      }
      // Sent away, as a visitor is while it's reviewed: an account's own page turns down a sign-in that ran out.
      await call("/profile", session);
      throw new PublishFailure("site-refused", "The design is gone from YouMagine");
    });
  } catch (err) {
    if (err instanceof YoumagineAuthError || (err instanceof HttpError && err.status === 409)) return null;
    throw err;
  }
}

/** Whether its team let it out: anyone can open its page then. Sent back, it's a draft again, which anyone with its
 *  link can open too: only its owner's page tells the two apart, so without a sign-in it goes on waiting. */
async function review(run: PublishRun, slug: string): Promise<PublishOutcome | "pending"> {
  const design = `/designs/${slug}`;
  await run.drafted(editUrlOf(slug));
  const own = await ownPage(run.userId, design);
  const status = own ? statusOn(cheerio.load(own)) : "";
  if (/marked as deleted/i.test(status)) {
    throw new PublishFailure("site-refused", "The design was deleted on YouMagine");
  }
  if (/not published/i.test(status) && !/pending/i.test(status)) throw new PublishFailure("rejected");
  const seen =
    own &&
    (await call(design, null).catch((err: unknown) => {
      // Sent to sign in, as anyone is from a page that isn't out.
      if (err instanceof YoumagineAuthError) return null;
      throw err;
    }));
  if (!seen || seen.status !== 200 || !youmagineModelFromPage(seen.body, slug)) {
    await run.save({ step: "reviewing", status: "reviewing" });
    return "pending";
  }
  return { url: youmagineModelUrl(slug), externalId: slug, draft: false };
}

async function options(): Promise<PublishOptions> {
  return {
    categories: YOUMAGINE_GENERAL_CATEGORIES.flatMap((category) => [
      { id: String(category.id), name: category.name, parentId: null },
      ...category.types.map((type) => ({ id: String(type.id), name: type.name, parentId: String(category.id) })),
    ]),
    licenses: LICENSES.map(([, id]) => id),
  };
}

export const youmaginePublisher: ProviderPublisher = {
  options,
  signedIn: async (userId) => Boolean(await getUserYoumagineSession(userId)),
  publish,
};
