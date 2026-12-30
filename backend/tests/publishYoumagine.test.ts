import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import * as remote from "../src/utils/remoteRequest";

// Publishing to YouMagine against its own forms, as they were seen on the site on 2026-12-04 (docs/PROVIDER_DEVELOPMENT.md,
// Publishing): its draft, its storage, its draft's form, and its team's review. The real site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const SLUG = "2f3e2f82-3a51-458d-b509-2f42bd1fe6b6";
const PAGE = `https://youmagine.com/designs/${SLUG}`;
const cookie = (n: number) => `${"a".repeat(20)}${n}--${"b".repeat(12)}--${"c".repeat(12)}`;

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Call = { method: string; path: string; body: FormData | Record<string, unknown> | null; headers: Headers };
const calls: Call[] = [];
const stored: { url: string; method: string; headers: Headers }[] = [];
let renewals = 0;
let status: "none" | "draft" | "pending" | "published" | "deleted" = "none";
let files: string[] = [];
let storage = "https://ym-uploads.nyc3.digitaloceanspaces.com";
let categories = ["4", "5", "6", "7", "8", "9", "10"];
/** What becomes of its next form: taken, taken with the answer lost, or sent back. */
let draftAnswer: "ok" | "lost" | "refused" = "ok";
let formAnswer: "ok" | "lost" | "refused" = "ok";
let signedOut = false;
let onBlob: (() => Promise<void>) | null = null;

const BANNER = {
  none: "",
  draft: "This design is not published.",
  pending: "This design is not published. Pending review.",
  published: "",
  deleted: "This design was marked as <b>DELETED</b>.",
};
const MENU = `<button id="user-menu-button"></button>`;
const designPage = (
  own: boolean,
) => `<html><head><meta name="csrf-token" content="page-token"></head><body>${own ? MENU : ""}
  <div class="y-product-page-header"><h1 class="y-product-page-title">Coin</h1></div>
  <div><h3>Files and Archives</h3></div><table><tbody>${files.map((f) => `<tr><td><span>${f}</span></td></tr>`).join("")}</tbody></table>
  ${
    own
      ? `<div class="ym-design-control-bar"><div>${BANNER[status]}</div><div class="ym-design-controls">
        <form action="/designs/${SLUG}/mark_as/published"><input name="authenticity_token" value="publish-token">
        <button>Publish</button></form></div></div>`
      : ""
  }
  </body></html>`;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "youmagine.com") return new Response("not here", { status: 404 });
    const headers = new Headers(init?.headers);
    const own = Boolean(headers.get("cookie")) && !signedOut;
    const answer = (body: string | null, code = 200, more: Record<string, string> = {}) =>
      new Response(body, {
        status: code,
        headers: own ? { "set-cookie": `youmagine_com_session_01=${cookie(++renewals)}; path=/`, ...more } : more,
      });
    const to = (path: string) => answer(null, 302, { location: `https://youmagine.com${path}` });
    const method = init?.method ?? "GET";
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, path: url.pathname, body, headers });
    if (method === "GET" && url.pathname === `/designs/${SLUG}`) {
      if (own && status !== "none") return answer(designPage(true));
      return status === "draft" || status === "published" ? answer(designPage(false)) : to("/");
    }
    if (!own) return to("/users/sign_in");
    if (url.pathname === "/profile") {
      return answer(`${MENU}<a class="y-nav-user-menu-item" href="/maker">My profile</a>`);
    }
    if (url.pathname === "/designs/new") {
      return answer(`<form action="/designs"><input name="authenticity_token" value="new-token"></form>`);
    }
    if (url.pathname === "/designs" && method === "POST") {
      if (draftAnswer === "refused" || !(body as FormData).get("design[premium_category_id]")) {
        return answer(`<turbo-stream action="replace"><template><div class="field_with_errors"></div>
          <p class="yt-design-form__error">Pick a category</p></template></turbo-stream>`);
      }
      status = "draft";
      if (draftAnswer === "lost") throw new TypeError("fetch failed");
      return answer(`<turbo-stream action="redirect" url="/designs/${SLUG}/edit"></turbo-stream>`);
    }
    if (url.pathname === `/designs/${SLUG}/edit`) {
      return answer(`<meta name="csrf-token" content="page-token"><form action="/designs/${SLUG}">
        <input name="authenticity_token" value="edit-token"><select name="design[premium_category_id]"><option value="">
        </option>${categories.map((c) => `<option value="${c}">x</option>`).join("")}</select></form>`);
    }
    if (url.pathname === "/rails/active_storage/direct_uploads") {
      const hook = onBlob;
      onBlob = null;
      await hook?.();
      const { filename } = (body as { blob: { filename: string } }).blob;
      return answer(
        JSON.stringify({
          signed_id: `signed-${filename}`,
          direct_upload: { url: `${storage}/key?sig=1`, headers: { "Content-MD5": "m" } },
        }),
      );
    }
    if (url.pathname === `/designs/${SLUG}` && method === "POST") {
      if (formAnswer === "refused") {
        return answer(`<div class="field_with_errors"></div><p class="error">License is invalid</p>`);
      }
      files = (body as FormData).getAll("design[documents][]").map(String);
      if (formAnswer === "lost") {
        formAnswer = "ok";
        throw new TypeError("fetch failed");
      }
      return to(`/designs/${SLUG}/edit`);
    }
    if (url.pathname === `/designs/${SLUG}/mark_as/published`) {
      status = "pending";
      return to(`/designs/${SLUG}`);
    }
    return answer("", 404);
  }) as unknown as typeof fetch;
  vi.spyOn(remote, "fetchPublic").mockImplementation(async (url, init) => {
    stored.push({ url: String(url), method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    return new Response(null, { status: 200 });
  });
}

const STL = "solid coin\nendsolid coin";
async function model(): Promise<string> {
  const res = await request(app).post("/api/upload").set(auth()).attach("files", Buffer.from(STL), `coin-${stamp}.stl`);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  const picture = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#cc3366" } })
    .png()
    .toBuffer();
  await request(app).post(`/api/print/${printId}/preview-images`).set(auth()).attach("files", picture, "photo.png");
  await prisma.print.update({
    where: { id: printId },
    data: { title: "Coin", notes: "A **coin** for carts.", tags: ["coin", "cart, shop"] },
  });
  return printId;
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/youmagine`).set(auth());
const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/youmagine`).set(auth()).send(body);
async function answers(printId: string, changes: Record<string, unknown> = {}) {
  return { ...(await form(printId)).body.input, category_id: "145", license: "CC-BY-SA-4.0", ...changes };
}
async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}
async function publish(printId: string, changes: Record<string, unknown> = {}) {
  const started = await start(printId, await answers(printId, changes));
  expect(started.status).toBe(202);
  return finish(started.body.id);
}
const posts = (path: string) => calls.filter((c) => c.method === "POST" && c.path === path);
const sent = (path: string) => [...(posts(path)[0].body as FormData).entries()].map(([k, v]) => [k, String(v)]);

describe("publishing a model to YouMagine", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "YouMagine publisher", email: `ymp-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
  });

  async function connect() {
    const connected = await request(app)
      .patch("/api/providers/youmagine/connection/default")
      .set(auth())
      .send({ session: cookie(0), verify: true });
    if (connected.status !== 200) throw new Error(`Couldn't connect: ${connected.status}`);
  }

  beforeEach(async () => {
    calls.length = 0;
    stored.length = 0;
    status = "none";
    files = [];
    storage = "https://ym-uploads.nyc3.digitaloceanspaces.com";
    categories = ["4", "5", "6", "7", "8", "9", "10"];
    draftAnswer = "ok";
    formAnswer = "ok";
    signedOut = false;
    onBlob = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await connect();
    calls.length = 0;
  });

  afterAll(async () => {
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await kickPublishRunner();
    vi.restoreAllMocks();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
  });

  it("starts the wizard with its general categories and the licences its form offers", async () => {
    const res = await form(await model());
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.input.visibility).toBe("draft");
    expect(res.body.options.categories).toContainEqual({ id: "145", name: "Hand Tools", parent_id: "7" });
    expect(res.body.options.licenses).not.toContain("CC-BY-NC-4.0");
    expect(res.body.options.licenses).not.toContain("youmagine-premium");
  });

  it("leaves a draft with its files, pictures and details", async () => {
    const job = await publish(await model());
    expect(job).toMatchObject({ status: "done", url: `${PAGE}/edit`, site_links: [] });
    expect(sent("/designs")).toEqual([
      ["authenticity_token", "new-token"],
      ["design[name]", "Coin"],
      ["design[premium_category_id]", "7"],
      ["commit", "Save"],
    ]);
    expect(posts("/rails/active_storage/direct_uploads").map((c) => (c.body as { blob: unknown }).blob)).toEqual([
      expect.objectContaining({ filename: "picture-1.jpg", content_type: "image/jpeg" }),
      {
        filename: `coin-${stamp}.stl`,
        content_type: "application/octet-stream",
        byte_size: STL.length,
        checksum: createHash("md5").update(STL).digest("base64"),
      },
    ]);
    expect(posts("/rails/active_storage/direct_uploads")[0].headers.get("x-csrf-token")).toBe("page-token");
    expect(stored.map((s) => [s.method, s.headers.get("x-amz-acl"), s.headers.get("content-md5")])).toEqual([
      ["PUT", "public-read", "m"],
      ["PUT", "public-read", "m"],
    ]);
    expect(sent(`/designs/${SLUG}`)).toEqual([
      ["_method", "patch"],
      ["authenticity_token", "edit-token"],
      ["design[name]", "Coin"],
      ["design[description]", "<p>A <strong>coin</strong> for carts.</p>"],
      ["design[materials]", `<p>Files: coin-${stamp}.stl</p>`],
      ["tag_list", "coin,cart  shop"],
      ["design[premium_category_id]", "7"],
      ["subcategory_ids[16][]", "145"],
      ["design[price]", "0"],
      ["design[license]", "ccbysa"],
      ["design[images][]", "signed-picture-1.jpg"],
      ["design[documents][]", `signed-coin-${stamp}.stl`],
      ["commit", "Save"],
    ]);
    expect(posts(`/designs/${SLUG}/mark_as/published`)).toEqual([]);
  });

  it("asks its team to publish it and links it once it's out", async () => {
    const printId = await model();
    const job = await publish(printId, { visibility: "public" });
    expect(job).toMatchObject({ status: "reviewing", url: `${PAGE}/edit` });
    expect(await finish(job.id)).toMatchObject({ status: "reviewing", error: null });
    expect(sent(`/designs/${SLUG}/mark_as/published`)).toEqual([
      ["_method", "put"],
      ["authenticity_token", "publish-token"],
    ]);
    status = "published";
    const out = await finish(job.id);
    expect(out).toMatchObject({ status: "done", url: PAGE });
    expect(out.site_links).toEqual([expect.objectContaining({ url: PAGE })]);
    expect(posts(`/designs/${SLUG}/mark_as/published`)).toHaveLength(1);
  });

  it("says a design its team sent back was turned down, though its draft opens for anyone", async () => {
    const job = await publish(await model(), { visibility: "public" });
    status = "draft";
    expect(await finish(job.id)).toMatchObject({ status: "failed", error: { code: "rejected" } });
  });

  it.each([
    ["published", "done"],
    ["draft", "failed"],
  ] as const)("waits for a new sign-in to say how the review ended (%s)", async (now, ends) => {
    const job = await publish(await model(), { visibility: "public" });
    signedOut = true;
    // Its page opens for anyone either way.
    status = now;
    expect((await finish(job.id)).status).toBe("reviewing");
    signedOut = false;
    await connect();
    expect((await finish(job.id)).status).toBe(ends);
  });

  it.each(["none", "deleted"] as const)("says a design deleted during its review is gone (%s)", async (now) => {
    const job = await publish(await model(), { visibility: "public" });
    status = now;
    expect(await finish(job.id)).toMatchObject({ status: "failed", error: { code: "site-refused" } });
  });

  it("keeps the newest sign-in YouMagine answered with", async () => {
    await publish(await model());
    const row = await prisma.providerConnection.findFirstOrThrow({ where: { userId, provider: "youmagine" } });
    expect(row.secret).toEqual({ session: cookie(renewals) });
  });

  it("doesn't make a second draft when the first one's answer was lost", async () => {
    draftAnswer = "lost";
    expect((await publish(await model())).error.code).toBe("made-unknown");
    expect(posts("/designs")).toHaveLength(1);
  });

  it("doesn't send the files twice when the form's answer was lost", async () => {
    formAnswer = "lost";
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job.status).toBe("done");
    expect(posts(`/designs/${SLUG}`)).toHaveLength(1);
  });

  it("says what its form found wrong, and keeps the draft's link", async () => {
    formAnswer = "refused";
    expect(await publish(await model())).toMatchObject({
      status: "failed",
      url: `${PAGE}/edit`,
      error: { code: "site-refused", message: "License is invalid" },
    });
  });

  it("says what it found wrong with the draft, and makes none", async () => {
    draftAnswer = "refused";
    expect(await publish(await model())).toMatchObject({
      status: "failed",
      url: null,
      error: { code: "site-refused", message: "Pick a category" },
    });
    expect(stored).toEqual([]);
  });

  it("uploads nothing for a category the account isn't offered", async () => {
    categories = ["1", "2"];
    expect((await publish(await model())).error.code).toBe("site-refused");
    expect(stored).toEqual([]);
  });

  it("sends no file to storage that isn't YouMagine's", async () => {
    storage = "https://other.nyc3.digitaloceanspaces.com";
    expect((await publish(await model())).error.code).toBe("site-refused");
    expect(stored).toEqual([]);
  });

  it("asks for a new sign-in once YouMagine turns it down", async () => {
    const printId = await model();
    const input = await answers(printId);
    signedOut = true;
    const started = await start(printId, input);
    expect((await finish(started.body.id)).error.code).toBe("not-signed-in");
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("stops before the next file once it's stopped", async () => {
    const printId = await model();
    onBlob = async () => {
      const job = await prisma.publishJob.findFirstOrThrow({ where: { printId, status: "running" } });
      await cancelPublishJob(userId, job.id);
    };
    expect(await publish(printId)).toMatchObject({ status: "cancelled", url: `${PAGE}/edit` });
    expect(stored).toEqual([]);
  });
});
