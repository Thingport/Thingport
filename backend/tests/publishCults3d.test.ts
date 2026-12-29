import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { cults3dTiming } from "../src/providers/cults3d/publish";
import { setUserCults3dCredentials } from "../src/providers/cults3d/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";

// Publishing to Cults3D against its GraphQL API's documented shapes, and the links it fetches the files by. The real
// site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const limits = { ...cults3dTiming };
const PUBLIC = "https://93.184.216.34";
const PAGE = "https://cults3d.com/en/3d-model/various/";
const node = (kind: string, id: number) => Buffer.from(`${kind}/${id}`).toString("base64");

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Design = { name: string; url: string; files: number; pictures: number };
let designs: Design[] = [];
let mutations: string[] = [];
let links: { files: string[]; pictures: string[] } = { files: [], pictures: [] };
/** The next call that makes a design: taken but its answer lost, or refused. */
let making: "ok" | "lost" | "refused" = "ok";
/** Whether it has fetched a design's files. */
let fetches = true;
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
    if (query.includes("createCreation")) {
      mutations.push(query);
      const list = (name: string) => JSON.parse(new RegExp(`${name}: (\\[.*\\])`).exec(query)![1]) as string[];
      links = { files: list("fileUrls"), pictures: list("imageUrls") };
      await onMake?.();
      if (making === "refused") {
        return json({ data: { createCreation: { creation: null, errors: ["Name is already taken"] } } });
      }
      const design = {
        name: JSON.parse(/name: (".*")/.exec(query)![1]),
        url: `${PAGE}coin-${designs.length}`,
        files: fetches ? links.files.length : 0,
        pictures: links.pictures.length,
      };
      designs.push(design);
      if (making === "lost") {
        making = "ok";
        throw new TypeError("fetch failed");
      }
      return json({ data: { createCreation: { creation: { url: design.url }, errors: [] } } });
    }
    if (query.includes("creationsBatch")) {
      const results = designs.toReversed().map((d) => ({
        name: d.name,
        url: d.url,
        blueprints: Array.from({ length: d.files }, () => ({ fileUrl: "https://files.cults3d.com/x" })),
        illustrations: Array.from({ length: d.pictures }, () => ({ imageUrl: "https://images.cults3d.com/x" })),
      }));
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
}

const setPublicUrl = (value: string) =>
  prisma.setting.upsert({
    where: { key: "public_url" },
    create: { key: "public_url", value },
    update: { value },
  });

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
/** As Cults3D fetches a link: with no sign-in, at the instance's address. */
const open = (link: string) => request(app).get(link.replace(PUBLIC, ""));
const endOpenRuns = () =>
  prisma.publishJob.updateMany({
    where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    data: { status: "cancelled" },
  });

describe("publishing a model to Cults3D", () => {
  let savedUrl: unknown;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Cults3D publisher", email: `c3p-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    savedUrl = (await prisma.setting.findUnique({ where: { key: "public_url" } }))?.value;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(cults3dTiming, { fetchWaitMs: 1, fetchWaits: 1 });
  });

  beforeEach(async () => {
    designs = [];
    mutations = [];
    links = { files: [], pictures: [] };
    making = "ok";
    fetches = true;
    turnDown = false;
    onMake = null;
    cults3dTiming.fetchLimitMs = limits.fetchLimitMs;
    mockSite();
    await setPublicUrl(PUBLIC);
    await endOpenRuns();
    await setUserCults3dCredentials(userId, { nick: "Maker", apiKey: "secret" });
  });

  afterAll(async () => {
    await endOpenRuns();
    await kickPublishRunner();
    if (typeof savedUrl === "string") await setPublicUrl(savedUrl);
    else await prisma.setting.deleteMany({ where: { key: "public_url" } });
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
    Object.assign(cults3dTiming, limits);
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

  it.each(["", "http://192.168.1.20:8080"])("needs a Public URL the internet can open, not %j", async (url) => {
    await setPublicUrl(url);
    const printId = await model();
    expect((await form(printId)).body.problems).toEqual(["no-public-url"]);
    expect((await start(printId, await answers(printId))).status).toBeGreaterThanOrEqual(400);
    expect(mutations).toEqual([]);
  });

  it("makes a free design of the files' links, with a subcategory under its own", async () => {
    const job = await publish(await model());
    expect(job).toMatchObject({ status: "done", url: `${PAGE}coin-0` });
    expect(job.site_links).toEqual([expect.objectContaining({ url: "https://cults3d.com/en/creations/coin-0" })]);
    expect(mutations).toHaveLength(1);
    for (const line of [
      'name: "Coin & holder"',
      `categoryId: "${node("Category", 30)}"`,
      `subCategoryIds: ["${node("Category", 31)}"]`,
      "downloadPrice: 0",
      'licenseCode: "cc_by"',
      'tagNames: ["coin"]',
      "madeWithAi: false",
    ]) {
      expect(mutations[0]).toContain(line);
    }
    expect(links.files).toEqual([
      expect.stringMatching(new RegExp(`^${PUBLIC}/api/publish-files/.+/coin-${stamp}\\.stl$`)),
    ]);
    expect(links.pictures).toEqual([expect.stringMatching(/\/picture-1\.(jpg|png)$/)]);
  });

  it("opens only the run's own files, and only while it goes", async () => {
    const printId = await model();
    const other = await model(`other-${stamp}.stl`);
    const plate = (await prisma.plate.findFirstOrThrow({ where: { printId: other } })).id;
    const got: Record<string, { status: number; body: string; robots?: string }> = {};
    onMake = async () => {
      const [link] = links.files;
      const [key, kind, id, name] = link.split("/").slice(-4);
      const tries = {
        file: link,
        picture: links.pictures[0],
        wrongKey: link.replace(key, `${key.slice(0, -2)}xx`),
        otherFile: link.replace(id, plate),
        otherKind: link.replace(`/${kind}/${id}/${name}`, `/file/${id}/${name}`),
      };
      for (const [what, at] of Object.entries(tries)) {
        const res = await open(at)
          .buffer(true)
          .parse(async (r, done) => {
            const parts: Buffer[] = [];
            for await (const part of r) parts.push(Buffer.from(part));
            done(null, Buffer.concat(parts));
          });
        got[what] = { status: res.status, body: String(res.body), robots: res.headers["x-robots-tag"] };
      }
    };
    expect((await publish(printId)).status).toBe("done");
    expect(got.file).toEqual({ status: 200, body: "solid coin\nendsolid coin", robots: "noindex, nofollow" });
    expect(got.picture.status).toBe(200);
    expect([got.wrongKey.status, got.otherFile.status, got.otherKind.status]).toEqual([404, 404, 404]);
    // Over: the same links are gone.
    expect((await open(links.files[0])).status).toBe(404);
    expect((await open(links.pictures[0])).status).toBe(404);
  });

  it("waits for Cults3D to fetch the files, its page known meanwhile", async () => {
    fetches = false;
    const printId = await model();
    const started = await start(printId, await answers(printId));
    const waiting = await finish(started.body.id);
    expect(waiting).toMatchObject({ status: "reviewing", step: "fetching", url: `${PAGE}coin-0` });
    expect((await open(links.files[0])).status).toBe(200);
    designs[0].files = 1;
    expect((await finish(started.body.id)).status).toBe("done");
    expect(mutations).toHaveLength(1);
  });

  it("says so where the files are never fetched", async () => {
    fetches = false;
    cults3dTiming.fetchLimitMs = -1;
    expect(await publish(await model())).toMatchObject({
      status: "failed",
      error: { code: "not-fetched" },
      url: `${PAGE}coin-0`,
    });
  });

  it("finds the design whose answer was lost rather than make a second", async () => {
    designs = [{ name: "Coin & holder", url: `${PAGE}older`, files: 1, pictures: 1 }];
    making = "lost";
    const printId = await model();
    const started = await start(printId, await answers(printId));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job).toMatchObject({ status: "done", url: `${PAGE}coin-1` });
    expect(mutations).toHaveLength(1);
  });

  it("says what Cults3D found wrong", async () => {
    making = "refused";
    expect((await publish(await model())).error).toEqual({ code: "site-refused", message: "Name is already taken" });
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

  it("ticks ten files at first and takes no more", async () => {
    const printId = await model();
    const { id: _id, ...plate } = await prisma.plate.findFirstOrThrow({ where: { printId } });
    await prisma.plate.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        ...plate,
        filename: `more-${i}.stl`,
        position: plate.position + i + 1,
        storagePath: `${plate.storagePath}-${i}`,
      })) as never,
    });
    const res = await form(printId);
    expect(res.body.files).toHaveLength(11);
    expect(res.body.input.files).toHaveLength(10);
    const files = res.body.files.map((f: { id: string; kind: string }) => ({ id: f.id, kind: f.kind }));
    expect((await start(printId, await answers(printId, { files }))).body).toMatchObject({ code: "FILE_COUNT" });
  });

  it("leaves the design's page on a run stopped as it was made, its links closed", async () => {
    const printId = await model();
    onMake = async () => {
      const job = await prisma.publishJob.findFirstOrThrow({ where: { printId, status: "running" } });
      await cancelPublishJob(userId, job.id);
    };
    expect(await publish(printId)).toMatchObject({ status: "cancelled", url: `${PAGE}coin-0` });
    expect((await open(links.files[0])).status).toBe(404);
  });
});
