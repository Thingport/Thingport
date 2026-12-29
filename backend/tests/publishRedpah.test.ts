import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { redpahTiming } from "../src/providers/redpah/publish";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import * as remote from "../src/utils/remoteRequest";

// Publishing to Redpah against the calls its own "Sell a File" form makes: the address it signs for each file, its
// storage, and the call that makes the model. The real site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const limits = { ...redpahTiming };
const TOKEN = "123|abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN01234567";

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Call = { method: string; path: string; body: Record<string, unknown> | null; auth: string | null };
const calls: Call[] = [];
const stored: { url: string; method: string; fields: string[]; file: string | null }[] = [];
let account = 77;
let storage = "https://s3.amazonaws.com/redpah-uploads";
/** Whether it signs a form to post, or an address to put at. */
let signs: "form" | "address" = "form";
let made: { id: number; name: string }[] = [];
/** The next call that makes a model: taken but its answer lost, or refused. */
let making: "ok" | "lost" | "refused" = "ok";
let limited = 0;
let turnDown = false;
let onPresign: (() => Promise<void>) | null = null;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.hostname !== "api.redpah.com") return new Response("not here", { status: 404 });
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const path = url.pathname.replace("/api/", "");
    calls.push({ method, path, body, auth: new Headers(init?.headers).get("authorization") });
    if (path === "categories")
      return json({
        data: [
          { id: 5, name: "DIY" },
          { id: 11, name: "Other" },
        ],
      });
    if (turnDown) return json({ message: "Unauthenticated." }, 401);
    if (path === "me") return json({ id: account, name: "Maker" });
    if (path === `profile/${account}/products`) {
      return json({ data: made.toReversed().map((m) => ({ ...m, name: m.name.replace("&", "&amp;") })) });
    }
    if (path === "uploads/presign") {
      const hook = onPresign;
      onPresign = null;
      await hook?.();
      if (limited > 0) {
        limited--;
        return json({ message: "Too Many Attempts." }, 429);
      }
      const n = calls.filter((c) => c.path === path).length;
      const file = { uuid: `uuid-${n}`, ext: String(body.filename).split(".").pop() };
      return json(
        signs === "form"
          ? { ...file, upload: { url: storage, fields: { key: `tmp/${n}`, policy: "p" } } }
          : { ...file, upload_url: `${storage}/tmp/${n}?X-Amz-Signature=s` },
      );
    }
    if (path === "products" && method === "POST") {
      if (making === "refused") {
        return json({ message: "Invalid.", errors: { description: ["The description field is required."] } }, 422);
      }
      const id = 9000 + made.length;
      made.push({ id, name: body.name });
      if (making === "lost") {
        making = "ok";
        throw new TypeError("fetch failed");
      }
      return json({ data: { id, slug: "coin" } }, 201);
    }
    return json({ message: "Not found" }, 404);
  }) as unknown as typeof fetch;
  vi.spyOn(remote, "fetchPublic").mockImplementation(async (url, init) => {
    const form = init?.body instanceof FormData ? init.body : null;
    stored.push({
      url: String(url),
      method: init?.method ?? "GET",
      fields: form ? [...form.keys()] : [],
      file: form ? ((form.get("file") as File | null)?.name ?? null) : null,
    });
    return new Response(null, { status: 204 });
  });
}

async function model(filename = `coin-${stamp}.stl`, notes = "A **coin** for carts."): Promise<string> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .attach("files", Buffer.from("solid coin\nendsolid coin"), filename);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  const picture = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#cc3366" } })
    .png()
    .toBuffer();
  await request(app).post(`/api/print/${printId}/preview-images`).set(auth()).attach("files", picture, "photo.png");
  await prisma.print.update({ where: { id: printId }, data: { title: "Coin & holder", notes, tags: ["coin"] } });
  return printId;
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/redpah`).set(auth());
const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/redpah`).set(auth()).send(body);
async function answers(printId: string, changes: Record<string, unknown> = {}) {
  return { ...(await form(printId)).body.input, category_id: "5", license: "CC-BY-4.0", ...changes };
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

describe("publishing a model to Redpah", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Redpah publisher", email: `rpp-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(redpahTiming, { limitWaitMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    stored.length = 0;
    account = 77;
    storage = "https://s3.amazonaws.com/redpah-uploads";
    signs = "form";
    made = [];
    making = "ok";
    limited = 0;
    turnDown = false;
    onPresign = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    const connected = await request(app)
      .patch("/api/providers/redpah/connection/default")
      .set(auth())
      .send({ token: TOKEN, verify: true });
    if (connected.status !== 200) throw new Error(`Couldn't connect: ${connected.status}`);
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
    Object.assign(redpahTiming, limits);
  });

  it("starts the wizard with its categories and licences, and no tags", async () => {
    const res = await form(await model());
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.input).toMatchObject({ title: "Coin & holder", tags: [], visibility: "public" });
    expect(res.body.options.categories).toEqual([
      { id: "5", name: "DIY", parent_id: null },
      { id: "11", name: "Other", parent_id: null },
    ]);
    expect(res.body.options.licenses).toContain("redpah");
  });

  it("offers only the kinds of file Redpah takes", async () => {
    const res = await form(await model(`coin-${stamp}.obj`));
    expect(res.body.files).toEqual([]);
    expect(res.body.problems).toEqual(["no-files"]);
  });

  it("uploads each file, then makes the model of them for free", async () => {
    const printId = await model();
    const job = await publish(printId);
    expect(job).toMatchObject({ status: "done", url: "https://redpah.com/product/9000" });
    expect(job.site_links).toEqual([expect.objectContaining({ url: "https://redpah.com/product/9000" })]);
    expect(stored).toEqual([
      { url: storage, method: "POST", fields: ["key", "policy", "file"], file: `coin-${stamp}.stl` },
      expect.objectContaining({ file: "picture-1.jpg" }),
    ]);
    expect(posts("uploads/presign").map((c) => c.body!.type)).toEqual(["product_file", "image"]);
    expect(posts("products").map((c) => c.body)).toEqual([
      {
        name: "Coin & holder",
        category_id: 5,
        license_id: 2,
        price: 0,
        description: "<p>A <strong>coin</strong> for carts.</p>",
        files: [{ uuid: "uuid-1", ext: "stl", original_filename: `coin-${stamp}.stl` }],
        images: [{ uuid: "uuid-2", ext: "jpg" }],
      },
    ]);
    expect(posts("products")[0].auth).toBe(`Bearer ${TOKEN}`);
  });

  it("puts a file at the address it signs where it gives no form", async () => {
    signs = "address";
    expect((await publish(await model())).status).toBe("done");
    expect(stored.map((s) => s.method)).toEqual(["PUT", "PUT"]);
  });

  it("credits a remix's original in the description", async () => {
    const original = "https://www.thingiverse.com/thing:1";
    await publish(await model(), { source: "remix", original_url: original });
    expect(posts("products")[0].body!.description).toContain(`<p>Remix of ${original}</p>`);
  });

  it("sends no file to storage that isn't S3", async () => {
    storage = "https://s3.amazonaws.com.example.org/x";
    expect(await publish(await model())).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(stored).toEqual([]);
  });

  it("finds the model whose answer was lost rather than make a second", async () => {
    // One by the same title from before isn't it.
    made = [{ id: 8000, name: "Coin & holder" }];
    making = "lost";
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job).toMatchObject({ status: "done", url: "https://redpah.com/product/9001" });
    expect(posts("products")).toHaveLength(1);
  });

  it("waits out a burst of uploads it turned away", async () => {
    limited = 2;
    expect((await publish(await model())).status).toBe("done");
    expect(posts("uploads/presign")).toHaveLength(4);
  });

  it("says what Redpah found wrong", async () => {
    making = "refused";
    expect((await publish(await model())).error).toEqual({
      code: "site-refused",
      message: "The description field is required.",
    });
  });

  it("asks for a new sign-in once Redpah turns it down", async () => {
    const printId = await model();
    const input = await answers(printId);
    turnDown = true;
    const started = await start(printId, input);
    expect((await finish(started.body.id)).error.code).toBe("not-signed-in");
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("makes nothing once it's stopped", async () => {
    const printId = await model();
    onPresign = async () => {
      const job = await prisma.publishJob.findFirstOrThrow({ where: { printId, status: "running" } });
      await cancelPublishJob(userId, job.id);
    };
    expect((await publish(printId)).status).toBe("cancelled");
    expect(stored).toEqual([]);
    expect(posts("products")).toEqual([]);
  });
});
