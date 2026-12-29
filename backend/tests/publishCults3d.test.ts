import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { setUserCults3dCredentials } from "../src/providers/cults3d/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import * as remote from "../src/utils/remoteRequest";

// Publishing to Cults3D against its GraphQL API's own shapes and the storage its forms post to, as they answered on
// 2026-12-29. The real site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const STORAGE = "https://s3.eu-west-3.amazonaws.com/files.cults3d.com";
const PAGE = "https://cults3d.com/en/3d-model/various/";
const node = (kind: string, id: number) => Buffer.from(`${kind}/${id}`).toString("base64");

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Upload = { url: string; key: string; name: string; body: string; last: string };
let designs: { name: string; url: string }[] = [];
let mutations: string[] = [];
let uploads: Upload[] = [];
let storage = STORAGE;
/** How many more files its storage takes before it fails one. */
let stored = Infinity;
/** The next call that makes a design: taken but its answer lost, refused, or over the rate limit. */
let making: "ok" | "lost" | "refused" | "limited" = "ok";
let forms = 0;
let turnDown = false;
let onMake: (() => Promise<void>) | null = null;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.href !== "https://cults3d.com/graphql") return new Response("not here", { status: 404 });
    if (turnDown) return new Response("HTTP Basic: Access denied.", { status: 401 });
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    const uploader = /create(File|Image)Uploader/.exec(query)?.[1];
    if (uploader) {
      const fields = [
        { name: "key", value: `uploaders/1/${uploader}/${++forms}/\${filename}` },
        { name: "acl", value: "public-read" },
        { name: "x-amz-signature", value: "signed" },
      ];
      return json({ data: { [`create${uploader}Uploader`]: { uploader: { url: storage, fields }, errors: [] } } });
    }
    if (query.includes("createCreation")) {
      mutations.push(query);
      await onMake?.();
      if (making === "limited") {
        making = "ok";
        // Longer than the API's own wait for it, as its limit for a day is.
        const reset = new Date(Date.now() + 60 * 60_000).toISOString();
        return new Response("Too many requests", { status: 429, headers: { "x-ratelimit-reset": reset } });
      }
      if (making === "refused") {
        return json({ data: { createCreation: { creation: null, errors: ["Name is already taken"] } } });
      }
      const design = {
        name: JSON.parse(/name: (".*")/.exec(query)![1]),
        url: `${PAGE}coin-${designs.length}`,
      };
      designs.push(design);
      if (making === "lost") {
        making = "ok";
        throw new TypeError("fetch failed");
      }
      return json({ data: { createCreation: { creation: { url: design.url }, errors: [] } } });
    }
    if (query.includes("creationsBatch")) {
      const results = designs.toReversed();
      return json({ data: { myself: { creationsBatch: { results } } } });
    }
    if (query.includes("licenses")) {
      return json({
        data: {
          categories: [
            { id: node("Category", 30), name: "Various", children: [{ id: node("Category", 31), name: "Coins" }] },
          ],
          licenses: [
            { code: "cc_by", name: "CC BY", availableOnFreeDesigns: true },
            { code: "cults_cu", name: "CULTS - Commercial Use", availableOnFreeDesigns: false },
          ],
        },
      });
    }
    return json({ data: {} });
  }) as unknown as typeof fetch;
  vi.spyOn(remote, "fetchPublic").mockImplementation(async (input, init) => {
    if (stored-- <= 0) return new Response("SlowDown", { status: 503 });
    const form = init?.body as FormData;
    const file = form.get("file") as File;
    const key = String(form.get("key"));
    uploads.push({ url: String(input), key, name: file.name, body: await file.text(), last: [...form.keys()].at(-1)! });
    return new Response("<PostResponse/>", { status: 201 });
  });
}

const NOTES = "A **coin** for shopping carts, with a hole for your key ring.";
async function model(filename = `coin-${stamp}.stl`, notes = NOTES): Promise<string> {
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

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/cults3d`).set(auth());
const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/cults3d`).set(auth()).send(body);
async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const { input } = (await form(printId)).body;
  return { ...input, category_id: "31", license: "CC-BY-4.0", ai_generated: false, ...changes };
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
/** The list a design was made with, by the argument's name. */
const listOf = (name: string) => JSON.parse(new RegExp(`${name}: (\\[.*\\])`).exec(mutations[0])![1]) as string[];
const endOpenRuns = () =>
  prisma.publishJob.updateMany({
    where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    data: { status: "cancelled" },
  });

describe("publishing a model to Cults3D", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Cults3D publisher", email: `c3p-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
  });

  beforeEach(async () => {
    designs = [];
    mutations = [];
    uploads = [];
    storage = STORAGE;
    stored = Infinity;
    making = "ok";
    turnDown = false;
    onMake = null;
    mockSite();
    await endOpenRuns();
    await setUserCults3dCredentials(userId, { nick: "Maker", apiKey: "secret" });
  });

  afterAll(async () => {
    await endOpenRuns();
    await kickPublishRunner();
    vi.restoreAllMocks();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
  });

  it("starts the wizard with its categories and the licences a free design may have", async () => {
    const res = await form(await model());
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.options).toEqual({
      categories: [
        { id: "30", name: "Various", parent_id: null },
        { id: "31", name: "Coins", parent_id: "30" },
      ],
      licenses: ["CC-BY-4.0"],
    });
  });

  it("sends each file to its storage, then makes a free design of them", async () => {
    const job = await publish(await model());
    expect(job).toMatchObject({ status: "done", url: `${PAGE}coin-0` });
    expect(job.site_links).toEqual([expect.objectContaining({ url: "https://cults3d.com/en/creations/coin-0" })]);
    const [file, picture] = uploads;
    expect(file).toMatchObject({
      url: STORAGE,
      name: `coin-${stamp}.stl`,
      body: "solid coin\nendsolid coin",
      last: "file",
    });
    expect(file.key).toMatch(new RegExp(`^uploaders/1/File/\\d+/coin-${stamp}\\.stl$`));
    expect(picture.key).toMatch(/^uploaders\/1\/Image\/\d+\/picture-1\.(jpg|png)$/);
    expect(listOf("fileKeys")).toEqual([file.key]);
    expect(listOf("imageKeys")).toEqual([picture.key]);
    expect(mutations).toHaveLength(1);
    for (const line of [
      'name: "Coin & holder"',
      `categoryId: "${node("Category", 30)}"`,
      `subCategoryIds: ["${node("Category", 31)}"]`,
      "downloadPrice: 0",
      'licenseCode: "cc_by"',
      'tagNames: ["coin"]',
      "madeWithAi: false",
      "visibility: SECRET",
    ]) {
      expect(mutations[0]).toContain(line);
    }
  });

  it("makes it public when asked", async () => {
    await publish(await model(), { visibility: "public" });
    expect(mutations[0]).toContain("visibility: PUBLIC");
  });

  it("goes on after a failed upload with those that are up", async () => {
    stored = 1;
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    expect(mutations).toEqual([]);
    stored = Infinity;
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job.status).toBe("done");
    expect(uploads.map((u) => u.name)).toEqual([`coin-${stamp}.stl`, expect.stringMatching(/^picture-1\./)]);
  });

  it("sends nothing to an address that isn't its storage", async () => {
    storage = "https://files.example.com/upload";
    expect((await publish(await model())).error.code).toBe("site-refused");
    expect(uploads).toEqual([]);
    expect(mutations).toEqual([]);
  });

  it("needs 50 characters of description, counted as the plain text it gets", async () => {
    const printId = await model(undefined, `**${"x".repeat(48)}**`);
    expect((await start(printId, await answers(printId))).body).toMatchObject({ code: "DESCRIPTION_SHORT" });
    expect((await start(printId, await answers(printId, { description: "x".repeat(50) }))).status).toBe(202);
  });

  it("finds the design whose answer was lost rather than make a second", async () => {
    designs = [{ name: "Coin & holder", url: `${PAGE}older` }];
    making = "lost";
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job).toMatchObject({ status: "done", url: `${PAGE}coin-1` });
    expect(mutations).toHaveLength(1);
  });

  it("makes it on the next try when the rate limit refused the first", async () => {
    making = "limited";
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job).toMatchObject({ status: "done", url: `${PAGE}coin-0` });
    expect(mutations).toHaveLength(2);
    expect(uploads).toHaveLength(2);
  });

  it("says what Cults3D found wrong", async () => {
    making = "refused";
    const job = await publish(await model());
    expect(job.error).toEqual({ code: "site-refused", message: "Name is already taken" });
    // Nothing was made, so nothing is looked for later.
    const { state } = await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(state).not.toHaveProperty("making");
  });

  it("credits a remix's original in the description", async () => {
    const original = "https://www.thingiverse.com/thing:1";
    await publish(await model(), { source: "remix", original_url: original });
    expect(mutations[0]).toContain(`\\n\\nRemix of ${original}"`);
  });

  it("asks for a new key once Cults3D turns it down", async () => {
    const printId = await model();
    const input = await answers(printId);
    turnDown = true;
    const started = await start(printId, input);
    expect((await finish(started.body.id)).error.code).toBe("not-signed-in");
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("leaves the design's page on a run stopped as it was made", async () => {
    const printId = await model();
    onMake = async () => {
      const job = await prisma.publishJob.findFirstOrThrow({ where: { printId, status: "running" } });
      await cancelPublishJob(userId, job.id);
    };
    expect(await publish(printId)).toMatchObject({ status: "cancelled", url: `${PAGE}coin-0` });
  });
});
