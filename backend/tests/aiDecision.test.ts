import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { categorizePrint, listAiProviderModels } from "../src/services/aiCategorizationService";
import { createAiConnection } from "../src/services/aiConnectionService";
import { setAiRetryDelayForTest } from "../src/services/aiProviderClient";
import { previewImagePath } from "../src/services/previewImageService";
import {
  DEFAULT_AI_CATEGORIZATION_PREFS,
  DEFAULT_AI_DESCRIPTION_PREFS,
  getAiCategorizationPrefs,
  getAiDescriptionPrefs,
  normalizeAiBaseUrl,
  setAiCategorizationPrefs,
  setAiDescriptionPrefs,
} from "../src/services/settingsService";

const app = createApp();
const stamp = Date.now();
const KEY = "ts-test-key";
let adminId: string;
let adminToken: string;
let server: http.Server | null = null;
let origin = "";

type Question = { type: string; instructions: string; criteria?: Record<string, unknown> };
type Asked = {
  model: string;
  state: string | string[];
  assets?: Record<string, { type: string; format: string; data_base64: string }>;
  questions: { pick: Question; fits: Question };
};
type Reply = { status?: number; headers?: Record<string, string>; body: unknown };
let seen: { url: string; headers: http.IncomingHttpHeaders; body: Asked }[] = [];
let reply: (body: Asked, attempt: number) => Reply;

const auth = () => ({ Authorization: `Bearer ${adminToken}` });

/** An answer picking the option that contains `name`, with how likely it is that any fits. */
function deciding(body: Asked, name: string, { fit = 0.97, confidence = 0.62 } = {}): Reply {
  const options = Object.keys(body.questions.pick.criteria!);
  const choice = options.find((option) => option.includes(name)) ?? options[0];
  return {
    body: {
      model: body.model,
      answers: {
        pick: { type: "choice", choice, confidence, probabilities: { [choice]: 0.8 } },
        fits: { type: "noul", noul: fit },
      },
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  };
}

beforeAll(async () => {
  const email = `ai-decision-${stamp}@example.com`;
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: "AI Decision", email, password: "password123" });
  adminId = registered.body.user.id;
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  adminToken = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;
  setAiRetryDelayForTest(async () => undefined);
});

beforeEach(async () => {
  seen = [];
  reply = (body) => deciding(body, "Calibration");
  await prisma.aiConnection.deleteMany();
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (req.url === "/v1/models")
      return send(200, { models: [{ name: "jev-latest", description: "", release_date: "2026-09-15" }] });
    if (req.url === "/api/v1/models?output_modalities=decisions")
      return send(200, { data: [{ id: "typesafe/jev-1.16", name: "TypeSafe: Jev 1.16" }] });
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { detail: "Invalid API key" });
    if (req.url !== "/v1/systemone" && req.url !== "/api/v1/decisions") return send(404, { detail: "Not Found" });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Asked;
    seen.push({ url: req.url, headers: req.headers, body });
    const answer = reply(body, seen.length);
    send(answer.status ?? 200, answer.body, answer.headers);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  server?.closeAllConnections?.();
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  await prisma.aiConnection.deleteMany();
  await setAiCategorizationPrefs(DEFAULT_AI_CATEGORIZATION_PREFS);
  await setAiDescriptionPrefs(DEFAULT_AI_DESCRIPTION_PREFS);
});

afterAll(async () => {
  setAiRetryDelayForTest();
  await prisma.print.deleteMany({ where: { userId: adminId } });
  await prisma.category.deleteMany({ where: { userId: adminId } });
  await prisma.user.deleteMany({ where: { id: adminId } });
});

/** A decision model that categorization is on with. */
async function deciderOn(patch: { path?: string; mode?: "suggest" | "auto"; sendImage?: boolean } = {}) {
  const connection = await createAiConnection({
    kind: "decision",
    baseUrl: `${origin}${patch.path ?? "/v1"}`,
    apiKey: KEY,
    model: "jev-latest",
    timeoutMs: 2000,
    concurrency: 1,
    reasoningEffort: null,
  });
  await setAiCategorizationPrefs({
    enabled: true,
    mode: patch.mode ?? "suggest",
    threshold: 0.1,
    sendImage: patch.sendImage ?? false,
    aiConnectionId: connection.id,
  });
  return connection;
}

async function writer() {
  return createAiConnection({
    baseUrl: `${origin}/v1`,
    apiKey: null,
    model: "local",
    timeoutMs: 2000,
    concurrency: 1,
    reasoningEffort: null,
  });
}

let modelNumber = 0;
async function model() {
  const name = `Decision cube ${stamp}-${modelNumber++}`;
  return prisma.print.create({
    data: {
      userId: adminId,
      name,
      nameNormalized: name.toLowerCase(),
      notes: "A cube to calibrate with.",
      tags: ["xyz"],
    },
  });
}

async function category(name: string) {
  return prisma.category.create({ data: { userId: adminId, name: `${name} ${stamp}`, kind: "category" } });
}

const suggestionOf = async (id: string) =>
  (await prisma.print.findUniqueOrThrow({ where: { id } })).aiSuggestion as Record<string, unknown> | null;

describe("asking a decision model", () => {
  it("offers every category in one request and suggests the pick, without a reason", async () => {
    const wanted = await category("Zcalibration");
    reply = (body) => deciding(body, `Zcalibration ${stamp}`);
    await deciderOn();
    const print = await model();
    expect(await categorizePrint(adminId, print.id)).toBe("suggested");
    expect(await suggestionOf(print.id)).toMatchObject({ categoryId: wanted.id, confidence: 0.62, reason: "" });

    expect(seen).toHaveLength(1);
    const [{ url, headers, body }] = seen;
    expect(url).toBe("/v1/systemone");
    expect(headers["typesafe-danger-zone-images"]).toBeUndefined();
    expect(body.assets).toBeUndefined();
    expect(body.state).toContain(`Title: ${print.name}`);
    expect(body.state).toContain("Tags: xyz");
    const options = Object.keys(body.questions.pick.criteria!);
    expect(options).toHaveLength(await prisma.category.count({ where: { userId: adminId, kind: "category" } }));
    // The second question is answered on its own, so it has to name the categories too.
    for (const option of options) expect(body.questions.fits.instructions.split("\n")).toContain(option);
  });

  it("uses OpenRouter's address and takes an answer with only probabilities", async () => {
    await deciderOn({ path: "/api/v1" });
    reply = (body) => {
      const answer = deciding(body, "Calibration") as { body: { answers: { pick: { confidence?: number } } } };
      delete answer.body.answers.pick.confidence;
      return answer;
    };
    const print = await model();
    expect(await categorizePrint(adminId, print.id)).toBe("suggested");
    expect(seen[0].url).toBe("/api/v1/decisions");
    expect(await suggestionOf(print.id)).toMatchObject({ confidence: 0.8 });
  });

  it("finds no match when no category is likely to fit, whatever it picked", async () => {
    await deciderOn();
    reply = (body) => deciding(body, "Calibration", { fit: 0.2, confidence: 0.99 });
    const print = await model();
    expect(await categorizePrint(adminId, print.id)).toBe("no_match");
    expect(await suggestionOf(print.id)).toBeNull();
  });

  it("only suggests, even with automatic mode saved", async () => {
    await deciderOn({ mode: "auto" });
    reply = (body) => deciding(body, "Calibration", { confidence: 1 });
    const print = await model();
    expect(await categorizePrint(adminId, print.id)).toBe("suggested");
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).categoryId).toBeNull();
    const status = await request(app).get("/api/ai-categorization/status").set(auth());
    expect(status.body).toEqual({ enabled: true, mode: "suggest" });
    // Kept for when another AI is picked.
    expect((await getAiCategorizationPrefs()).mode).toBe("auto");
  });

  it("sends a narrow picture padded to a square, named in the state", async () => {
    const print = await model();
    const image = await prisma.previewImage.create({ data: { printId: print.id, position: 0 } });
    const { assetsPath } = await prisma.print.findUniqueOrThrow({ where: { id: print.id } });
    const file = previewImagePath(image.id, assetsPath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      await sharp({ create: { width: 900, height: 90, channels: 3, background: "#f00" } })
        .jpeg()
        .toBuffer(),
    );
    try {
      for (const [at, danger] of [
        ["/v1", "true"],
        ["/api/v1", undefined],
      ] as const) {
        seen = [];
        await prisma.aiConnection.deleteMany();
        await deciderOn({ path: at, sendImage: true });
        await categorizePrint(adminId, print.id);
        const { body, headers } = seen[0];
        const [reference, asset] = Object.entries(body.assets!)[0];
        expect((body.state as string[])[1]).toBe(reference);
        expect(asset).toMatchObject({ type: "image", format: "jpg" });
        const sent = await sharp(Buffer.from(asset.data_base64, "base64")).metadata();
        expect([sent.width, sent.height]).toEqual([512, 512]);
        expect(headers["typesafe-danger-zone-images"]).toBe(danger);
      }
    } finally {
      await fs.rm(file, { force: true });
    }
  });

  it("asks again when it's busy, and says what went wrong when it can't answer", async () => {
    await deciderOn();
    const print = await model();
    reply = (body, attempt) =>
      attempt === 1 ? { status: 529, body: { detail: "Overloaded" } } : deciding(body, "Calibration");
    expect(await categorizePrint(adminId, print.id)).toBe("suggested");
    expect(seen).toHaveLength(2);

    const failures: [Reply, RegExp][] = [
      [{ status: 400, body: { detail: `Unknown model for ${KEY}` } }, /HTTP 400: Unknown model for \[redacted\]/],
      [
        { status: 422, body: { detail: [{ loc: ["body"], msg: "Field required", type: "missing" }] } },
        /Field required/,
      ],
      [{ status: 402, body: { error: { code: 402, message: "Out of credits" } } }, /HTTP 402: Out of credits/],
      [{ body: { answers: { pick: { type: "refusal" }, fits: { type: "noul", noul: 1 } } } }, /declined/],
      [{ body: { answers: { fits: { type: "noul", noul: 1 } } } }, /not a decision/],
      [{ body: "<html>" }, /not a decision/],
      [
        {
          body: {
            answers: { pick: { type: "choice", choice: "Made up", confidence: 1 }, fits: { type: "noul", noul: 1 } },
          },
        },
        /not a decision/,
      ],
    ];
    for (const [answer, message] of failures) {
      seen = [];
      reply = () => answer;
      await expect(categorizePrint(adminId, print.id)).rejects.toThrow(message);
      expect(seen).toHaveLength(1);
    }
  });

  it("turns down a likelihood that isn't one, which could be saved but never shown", async () => {
    await deciderOn();
    const print = await model();
    reply = (body) => {
      const choice = Object.keys(body.questions.pick.criteria!)[0];
      const pick = { type: "choice", choice, probabilities: { [choice]: 1.7 } };
      return { body: { answers: { pick, fits: { type: "noul", noul: 1 } } } };
    };
    await expect(categorizePrint(adminId, print.id)).rejects.toThrow(/not a decision/);
    expect(await suggestionOf(print.id)).toBeNull();
  });

  it("says there are too many categories instead of asking", async () => {
    await deciderOn();
    const print = await model();
    const names = Array.from({ length: 256 }, (_, index) => `Many ${stamp} ${index}`);
    await prisma.category.createMany({
      data: names.map((name) => ({ userId: adminId, name, kind: "category" as const })),
    });
    try {
      await expect(categorizePrint(adminId, print.id)).rejects.toThrow(/up to 255 categories/);
      expect(seen).toHaveLength(0);
    } finally {
      await prisma.category.deleteMany({ where: { userId: adminId, name: { in: names } } });
    }
  });
});

describe("a decision model among the AIs", () => {
  const add = (fields: object = {}) =>
    request(app)
      .post("/api/settings/ai-connections")
      .set(auth())
      .send({ kind: "decision", base_url: origin, model: "jev-latest", api_key: KEY, ...fields });

  it("is tested and saved, but isn't the default; categorization uses it when there's no other", async () => {
    expect((await add({ api_key: "wrong" })).status).toBe(422);
    const created = await add();
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ kind: "decision", base_url: `${origin}/v1`, is_default: false });
    expect(await getAiCategorizationPrefs()).toMatchObject({ enabled: false, aiConnectionId: created.body.id });

    // The first that writes text is the default, and stays the only one that can be.
    const text = await writer();
    expect(text.isDefault).toBe(true);
    const made = await request(app).post(`/api/settings/ai-connections/${created.body.id}/default`).set(auth());
    expect(made.status).toBe(422);
    expect((await prisma.aiConnection.findUniqueOrThrow({ where: { id: text.id } })).isDefault).toBe(true);
  });

  it("leaves categorization on the default when there is one", async () => {
    await writer();
    expect((await add()).status).toBe(201);
    expect((await getAiCategorizationPrefs()).aiConnectionId).toBeNull();
  });

  it("is refused by the features that need text, and can't change into another type", async () => {
    const decider = await deciderOn();
    const text = await writer();
    const refusals = [
      await request(app).patch("/api/settings/ai-descriptions").set(auth()).send({ ai_connection_id: decider.id }),
      await request(app)
        .patch("/api/settings/studio-assistant")
        .set(auth())
        .send({ ai_connection_ids: [decider.id] }),
    ];
    for (const refusal of refusals) expect(refusal.status).toBe(422);
    const moves = [
      await request(app).patch(`/api/settings/ai-connections/${decider.id}`).set(auth()).send({ kind: "openai" }),
      await request(app).patch(`/api/settings/ai-connections/${text.id}`).set(auth()).send({ kind: "decision" }),
    ];
    for (const move of moves) expect(move.status).toBe(409);
  });

  it("isn't made the default when the default is deleted, and what needs text switches off", async () => {
    const decider = await deciderOn();
    const text = await writer();
    await setAiDescriptionPrefs({ enabled: true });
    await request(app).delete(`/api/settings/ai-connections/${text.id}`).set(auth()).expect(204);
    expect((await prisma.aiConnection.findUniqueOrThrow({ where: { id: decider.id } })).isDefault).toBe(false);
    expect((await getAiDescriptionPrefs()).enabled).toBe(false);
    expect(await getAiCategorizationPrefs()).toMatchObject({ enabled: true, aiConnectionId: decider.id });

    await request(app).delete(`/api/settings/ai-connections/${decider.id}`).set(auth()).expect(204);
    expect(await getAiCategorizationPrefs()).toMatchObject({ enabled: false, aiConnectionId: null });
  });

  it("lists each service's decision models", async () => {
    const list = (at: string) => listAiProviderModels({ kind: "decision", baseUrl: `${origin}${at}`, apiKey: KEY });
    expect(await list("/v1")).toEqual({ ok: true, models: ["jev-latest"] });
    expect(await list("/api/v1")).toEqual({ ok: true, models: ["typesafe/jev-1.16"] });
  });

  it("puts a pasted address right", () => {
    const base = (url: string) => normalizeAiBaseUrl(url, "decision");
    expect(base("https://api.typesafe.ai")).toBe("https://api.typesafe.ai/v1");
    expect(base("https://api.typesafe.ai/v1/systemone/")).toBe("https://api.typesafe.ai/v1");
    for (const url of [
      "https://openrouter.ai",
      "https://openrouter.ai/api/v1/",
      "https://openrouter.ai/api/v1/decisions",
    ])
      expect(base(url)).toBe("https://openrouter.ai/api/v1");
    expect(base("http://proxy.lan/jev/v1")).toBe("http://proxy.lan/jev/v1");
  });
});
