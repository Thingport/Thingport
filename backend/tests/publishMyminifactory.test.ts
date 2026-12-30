import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import * as connections from "../src/providers/connections";
import { myminifactoryUser } from "../src/providers/myminifactory/account";
import { setMyminifactoryApiKey } from "../src/providers/myminifactory/apiKey";
import { kickPublishRunner, publishTiming } from "../src/services/publish";
import * as browser from "../src/utils/browserFetch";

// Publishing to MyMiniFactory, and the sign-in with the user's own app it goes with, against the answers its public API
// documentation gives (github.com/MyMiniFactory/api-documentation). The real site is never called.

const { readConnection } = connections;
const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const CONNECTION = "/api/providers/myminifactory/connection/publish";
const PAGE = "https://www.myminifactory.com/object/3d-print-coin-42";

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Call = { method: string; path: string; body: unknown; bearer: string | null; type: string | null };
const calls: Call[] = [];
const grants: { basic: string; form: Record<string, string> }[] = [];
let issued = 0;
let expiresIn = 3600;
let refuseGrants = false;
let username = "maker";
let making: "ok" | "lost" | "refused" = "ok";
let failing: string[] = [];
let failingAs = "failed";
let turnDown = false;
let published = false;
let renewalsDown = false;
/** What happens elsewhere while a file goes up. */
let duringFile: (() => Promise<unknown>) | null = null;

function mockSite() {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "auth.myminifactory.com") return new Response("not here", { status: 404 });
    const basic = new Headers(init?.headers).get("authorization")!.replace("Basic ", "");
    grants.push({
      basic: Buffer.from(basic, "base64").toString(),
      form: Object.fromEntries(new URLSearchParams(String(init?.body))),
    });
    if (renewalsDown) throw new TypeError("fetch failed");
    if (refuseGrants) return json({ error: "Invalid client ID or secret" }, 401);
    issued++;
    return json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: expiresIn });
  }) as unknown as typeof fetch;
  vi.spyOn(browser, "browserFetch").mockImplementation(async (input, init = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const path = `${url.pathname.replace("/api/v2", "")}${url.search}`;
    const body = init.body instanceof Blob ? init.body.size : init.body ? JSON.parse(String(init.body)) : null;
    const bearer = headers.get("authorization")?.replace("Bearer ", "") ?? null;
    calls.push({ method: init.method ?? "GET", path, body, bearer, type: headers.get("content-type") });
    if (path === "/user") return json({ username });
    if (path.startsWith("/objects/42?key=")) return published ? json({ id: 42 }) : json({ error: "forbidden" }, 403);
    if (turnDown) return json({ error: "access_denied", error_description: "Authentication required." }, 401);
    if (path === "/object") {
      if (making === "lost") throw new TypeError("fetch failed");
      if (making === "refused") return json({ error: "invalid", error_description: "Name is too long" }, 400);
      const sent = body as { files: { filename: string }[]; images: { filename: string }[] };
      return json({
        id: 42,
        object_url: PAGE,
        files: sent.files.map((f, i) => ({ upload_id: `f${i}`, filename: f.filename })),
        images: sent.images.map((f, i) => ({ upload_id: `i${i}`, filename: f.filename })),
      });
    }
    if (path.startsWith("/file?")) await duringFile?.();
    if (path.startsWith("/file?") || path.startsWith("/image?")) return json({ filename: "x" }, 201);
    if (path === "/objects/42/upload_status") {
      const failed = failing;
      failing = [];
      return json({
        id: 42,
        files: [{ upload_id: "f0", status: failed.includes("f0") ? failingAs : "under_review" }],
        images: [{ upload_id: "i0", status: "pending" }],
      });
    }
    if (path === "/objects/42") return json({ id: 42, published_at: published ? "2026-12-29T10:00:00Z" : null });
    return json({ error: "not_found" }, 404);
  });
}

const save = (body: unknown) =>
  request(app)
    .patch(CONNECTION)
    .set(auth())
    .send(body as object);
async function begin() {
  const res = await save({ client_id: "my-app", client_secret: "hush" });
  expect(res.status).toBe(200);
  return new URL(res.body.authorize_url);
}
const connect = async () => {
  const state = (await begin()).searchParams.get("state");
  return save({ code: "code-12345678", state });
};

async function model(filename = `coin-${stamp}.stl`): Promise<string> {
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
  await prisma.print.update({
    where: { id: printId },
    data: { title: "Coin", notes: "A **coin** for carts.", tags: ["coin", "cart, shop"] },
  });
  return printId;
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/myminifactory`).set(auth());
const start = (printId: string, body: object) =>
  request(app).post(`/api/print/${printId}/publish/myminifactory`).set(auth()).send(body);
async function answers(printId: string, changes: Record<string, unknown> = {}) {
  return {
    ...(await form(printId)).body.input,
    license: "myminifactory-credit-remix-nc",
    visibility: "private",
    ...changes,
  };
}
async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}
async function publish(changes: Record<string, unknown> = {}) {
  const printId = await model();
  const started = await start(printId, await answers(printId, changes));
  expect(started.status).toBe(202);
  return finish(started.body.id);
}
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path.startsWith(path));
const closeRuns = () =>
  prisma.publishJob.updateMany({
    where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    data: { status: "cancelled" },
  });

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "MMF publisher", email: `mmfp-${stamp}@example.com`, password: "password123" });
  token = res.body.token;
  userId = res.body.user.id;
  Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
});

beforeEach(async () => {
  expiresIn = 3600;
  refuseGrants = false;
  username = "maker";
  making = "ok";
  failing = [];
  turnDown = false;
  published = false;
  renewalsDown = false;
  duringFile = null;
  mockSite();
  await closeRuns();
  await setMyminifactoryApiKey(null);
  await save({ token: null });
  calls.length = 0;
  grants.length = 0;
});

afterAll(async () => {
  await closeRuns();
  await kickPublishRunner();
  await setMyminifactoryApiKey(null);
  vi.restoreAllMocks();
  global.fetch = originalFetch;
  Object.assign(publishTiming, timing);
});

describe("a user's own MyMiniFactory sign-in", () => {
  const state = async () => (await request(app).get("/api/providers").set(auth())).body;
  const slot = async () => {
    const list = await state();
    const rows = Array.isArray(list) ? list : list.providers;
    return rows.find((p: { id: string }) => p.id === "myminifactory").slots.publish;
  };

  it("sends the user to allow their app, then trades the code for a sign-in", async () => {
    const url = await begin();
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.myminifactory.com/web/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "my-app",
      redirect_uri: "https://www.myminifactory.com/",
      response_type: "code",
    });
    expect(await slot()).toMatchObject({ status: "disconnected", pending: true });
    const done = await save({ code: "code-12345678", state: url.searchParams.get("state") });
    expect(done.body).toEqual({ configured: true, account: "maker" });
    expect(grants).toEqual([
      {
        basic: "my-app:hush",
        form: {
          grant_type: "authorization_code",
          code: "code-12345678",
          redirect_uri: "https://www.myminifactory.com/",
        },
      },
    ]);
    expect(await slot()).toMatchObject({ status: "connected", account: "maker", pending: false });
  });

  it("takes the address MyMiniFactory landed on, pasted", async () => {
    const answer = (await begin()).searchParams.get("state");
    const res = await save({ token: `https://www.myminifactory.com/?code=code-12345678&state=${answer}` });
    expect(res.body.account).toBe("maker");
    expect((await save({ token: "https://www.myminifactory.com/" })).status).toBe(422);
  });

  it("takes no code for a sign-in that wasn't started here", async () => {
    expect((await save({ code: "code-12345678", state: "thingport.other" })).status).toBe(422);
    await begin();
    expect((await save({ code: "code-12345678", state: "thingport.other" })).status).toBe(422);
    expect(grants).toEqual([]);
  });

  it("asks for the app's secret, and says when MyMiniFactory turns it down", async () => {
    expect((await save({ client_id: "my-app" })).status).toBe(422);
    refuseGrants = true;
    expect((await connect()).status).toBe(422);
    expect((await slot()).status).toBe("disconnected");
  });
});

describe("publishing a model to MyMiniFactory", () => {
  it("needs the user's own sign-in, and asks for no category", async () => {
    const printId = await model();
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
    await connect();
    const res = await form(printId);
    expect(res.body.problems).toEqual([]);
    expect(res.body.options.categories).toEqual([]);
    // The only one its API gives an object.
    expect(res.body.options.licenses).toEqual(["myminifactory-credit-remix-nc"]);
    expect(res.body.input.category_id).toBeNull();
  });

  it("offers no 3MF, which MyMiniFactory doesn't take", async () => {
    await connect();
    expect((await form(await model(`coin-${stamp}.3mf`))).body.problems).toEqual(["no-files"]);
  });

  it("makes a private object, then sends each file and picture to its place", async () => {
    await connect();
    const job = await publish();
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(sent("POST", "/object")[0].body).toEqual({
      name: "Coin",
      description: "A coin for carts.",
      visibility: 0,
      tags: "coin,cart  shop",
      files: [{ filename: `coin-${stamp}.stl`, size: 24 }],
      images: [{ filename: "picture-1.jpg", size: expect.any(Number) }],
    });
    expect(sent("POST", "/file")).toEqual([
      expect.objectContaining({ path: "/file?upload_id=f0", body: 24, type: "application/octet-stream" }),
    ]);
    expect(sent("POST", "/image")).toEqual([
      expect.objectContaining({ path: "/image?upload_id=i0", type: "image/jpeg" }),
    ]);
    expect(sent("PATCH", "/")).toEqual([]);
  });

  it("makes it public once its files are up, and waits until anyone can see it", async () => {
    await connect();
    await setMyminifactoryApiKey("instance-key");
    const job = await publish({ visibility: "public" });
    expect(job.status).toBe("reviewing");
    expect(sent("PATCH", "/objects/42").map((c) => c.body)).toEqual([{ visibility: 2 }]);
    const order = calls.map((c) => `${c.method} ${c.path.split("?")[0]}`);
    expect(order.indexOf("PATCH /objects/42")).toBeGreaterThan(order.indexOf("POST /image"));
    published = true;
    const out = await finish(job.id);
    expect(out.status).toBe("done");
    expect(out.site_links).toEqual([
      expect.objectContaining({ url: "https://www.myminifactory.com/object/3d-print-42" }),
    ]);
    expect(sent("PATCH", "/objects/42")).toHaveLength(1);
  });

  it("reads when it was published as its owner where the instance has no API key", async () => {
    await connect();
    const job = await publish({ visibility: "public" });
    expect(job.status).toBe("reviewing");
    published = true;
    expect((await finish(job.id)).status).toBe("done");
  });

  it.each(["not_uploaded", "failed"])("sends a file that is still %s again, to the same object", async (status) => {
    await connect();
    failing = ["f0"];
    failingAs = status;
    const printId = await model();
    const started = await start(printId, await answers(printId, { visibility: "public" }));
    let job = await finish(started.body.id);
    if (job.status === "queued") job = await finish(started.body.id);
    expect(job.status).toBe("reviewing");
    expect(sent("POST", "/file")).toHaveLength(2);
    expect(sent("POST", "/image")).toHaveLength(1);
    expect(sent("POST", "/object")).toHaveLength(1);
    const order = calls.map((c) => `${c.method} ${c.path.split("?")[0]}`);
    expect(order.indexOf("PATCH /objects/42")).toBeGreaterThan(order.lastIndexOf("POST /file"));
  });

  it("renews a token that's nearly out, with the newest refresh token", async () => {
    expiresIn = 60;
    await connect();
    expiresIn = 3600;
    grants.length = 0;
    const first = issued;
    expect((await publish()).status).toBe("done");
    expect(grants.map((g) => g.form)).toEqual([{ grant_type: "refresh_token", refresh_token: `refresh-${first}` }]);
    expect(sent("POST", "/object")[0].bearer).toBe(`access-${first + 1}`);
    const row = await readConnection<{ refreshToken: string }>(userId, "myminifactory", "publish");
    expect(row?.secret?.refreshToken).toBe(`refresh-${first + 1}`);
  });

  it("names the account a token is of when the sign-in is replaced as the old one is renewed", async () => {
    expiresIn = 60;
    await connect();
    const old = await readConnection(userId, "myminifactory", "publish");
    username = "other";
    expiresIn = 3600;
    await connect();
    const reads = vi.spyOn(connections, "readConnection").mockResolvedValueOnce(old);
    expect(await myminifactoryUser(userId)).toEqual({ token: `access-${issued}`, account: "other" });
    expect(reads).toHaveBeenCalledTimes(2);
    reads.mockRestore();
  });

  it("asks for a new sign-in once MyMiniFactory won't renew it", async () => {
    expiresIn = 60;
    await connect();
    const printId = await model();
    const input = await answers(printId);
    refuseGrants = true;
    const started = await start(printId, input);
    expect((await finish(started.body.id)).error.code).toBe("not-signed-in");
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("asks for a new sign-in once its API turns the token down", async () => {
    await connect();
    turnDown = true;
    expect((await publish()).error.code).toBe("not-signed-in");
  });

  it("stops once the sign-in is removed as a file goes up", async () => {
    await connect();
    duringFile = () => save({ token: null });
    expect((await publish({ visibility: "public" })).error.code).toBe("not-signed-in");
    expect(sent("POST", "/file")).toHaveLength(1);
    expect(sent("POST", "/image")).toHaveLength(0);
  });

  it("waits, and keeps the sign-in, when its token can't be renewed just now", async () => {
    await connect();
    const old = `access-${issued}`;
    duringFile = async () => {
      renewalsDown = true;
      await prisma.providerConnection.updateMany({ where: { userId }, data: { expiresAt: new Date() } });
    };
    // Each try finds it down, until there are none left.
    let job = await publish();
    for (let i = 0; i < 4 && job.status === "queued"; i++) job = await finish(job.id);
    expect(job.error.code).toBe("site-unreachable");
    expect(calls.filter((c) => c.bearer === old).map((c) => c.path.split("?")[0])).toEqual([
      "/user",
      "/object",
      "/file",
    ]);
    expect((await readConnection(userId, "myminifactory", "publish"))?.rejectedAt).toBeNull();
  });

  it("doesn't make a second object when the first one's answer was lost", async () => {
    await connect();
    making = "lost";
    expect((await publish()).error.code).toBe("made-unknown");
    expect(sent("POST", "/object")).toHaveLength(1);
  });

  it("says what MyMiniFactory found wrong", async () => {
    await connect();
    making = "refused";
    expect((await publish()).error).toEqual({ code: "site-refused", message: "Name is too long" });
  });
});
