import fs from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { DEFAULT_MCP_TOOL_NAMES } from "../src/mcp/tools";
import { API_TOKEN_SCOPE_IDS, DEFAULT_API_TOKEN_SCOPE_IDS, scopeForPath } from "../src/services/apiTokenScopes";
import { MAX_API_TOKENS } from "../src/services/apiTokenService";

const app = createApp();
let session: string;
let userId: string;

function auth(t: string) {
  return { Authorization: `Bearer ${t}` };
}

beforeAll(async () => {
  const email = `api-token-test-${Date.now()}@example.com`;
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: "API Token Test", email, password: "password123" });
  if (registered.status !== 200) {
    throw new Error(`Failed to register during test setup: ${registered.status} ${JSON.stringify(registered.body)}`);
  }
  // No SMTP in tests, so registration signs in immediately.
  session = registered.body.token;
  userId = registered.body.user.id;
});

const TOKENS = "/api/profile/api-tokens";
const create = async (body: object = {}, as = session) => {
  const res = await request(app).post(TOKENS).set(auth(as)).send(body);
  expect(res.status).toBe(200);
  return res.body;
};
const list = async (as = session) => (await request(app).get(TOKENS).set(auth(as))).body;
const change = (id: string, body: object, as = session) =>
  request(app).patch(`${TOKENS}/${id}`).set(auth(as)).send(body);
const reads = async (token: string, url = "/api/dashboard/summary") =>
  (await request(app).get(url).set(auth(token))).status;

async function register(label: string): Promise<{ session: string; userId: string }> {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: label, email: `api-token-${label}-${Date.now()}@example.com`, password: "password123" });
  return { session: res.body.token, userId: res.body.user.id };
}

describe("API tokens", () => {
  it("lists none for a new account, and what one could be allowed", async () => {
    const res = await request(app).get(TOKENS).set(auth(session));
    expect(res.status).toBe(200);
    expect(res.body.tokens).toEqual([]);
    expect(res.body.available_rest_scopes.map((scope: { id: string }) => scope.id)).toContain("search");
    expect(res.body.mcp_access).toBe("write");
    expect(res.body.available_mcp_tools.map((tool: { name: string }) => tool.name)).toContain("search_models");
  });

  it("makes a token that is shown once and stored only as a hash", async () => {
    const made = await create({ name: "  Homarr ", kind: "dashboard" });
    expect(made.token).toMatch(/^tp_[A-Za-z0-9_-]{43}$/);
    expect(made).toMatchObject({
      name: "Homarr",
      kind: "dashboard",
      hint: made.token.slice(-4),
      expires_at: null,
      expired: false,
      last_used_at: null,
    });

    const row = await prisma.apiToken.findUniqueOrThrow({ where: { id: made.id } });
    expect(JSON.stringify(row)).not.toContain(made.token);
    const listed = (await list()).tokens.find((token: { id: string }) => token.id === made.id);
    expect(listed.name).toBe("Homarr");
    expect(listed.token).toBeUndefined();
  });

  it("keeps several working at once, each with its own permissions, and revokes one alone", async () => {
    const search = await create({ name: "Search", rest_scopes: ["search"] });
    const dashboard = await create({ name: "Dashboard", rest_scopes: ["dashboard"] });
    expect(await reads(search.token, "/api/search?q=x")).toBe(200);
    expect(await reads(search.token)).toBe(403);
    expect(await reads(dashboard.token)).toBe(200);
    expect(await reads(dashboard.token, "/api/search?q=x")).toBe(403);

    await request(app).delete(`${TOKENS}/${search.id}`).set(auth(session)).expect(204);
    expect(await reads(search.token, "/api/search?q=x")).toBe(401);
    expect(await reads(dashboard.token)).toBe(200);
    await request(app).delete(`${TOKENS}/${search.id}`).set(auth(session)).expect(404);
  });

  it("reads as its owner and records when each was last used", async () => {
    const used = await create({ name: "Used" });
    const unused = await create({ name: "Unused" });
    expect(await reads(used.token)).toBe(200);
    // The last-used write is fire-and-forget.
    await vi.waitFor(async () => {
      const row = await prisma.apiToken.findUniqueOrThrow({ where: { id: used.id } });
      expect(row.lastUsedAt).not.toBeNull();
    });
    const { tokens } = await list();
    expect(tokens.find((token: { id: string }) => token.id === unused.id).last_used_at).toBeNull();
  });

  it("can't write, mint a session, or list, make, change, replace or revoke a token", async () => {
    const { id, token } = await create({ rest_scopes: API_TOKEN_SCOPE_IDS });
    const as = auth(token);
    expect((await request(app).get(TOKENS).set(as)).status).toBe(403);
    expect((await request(app).post("/api/refresh").set(as)).status).toBe(403);
    expect((await request(app).post(TOKENS).set(as)).status).toBe(403);
    expect((await change(id, { rest_scopes: API_TOKEN_SCOPE_IDS }, token)).status).toBe(403);
    expect((await change(id, { expires_in_days: null }, token)).status).toBe(403);
    expect((await request(app).post(`${TOKENS}/${id}/replace`).set(as)).status).toBe(403);
    expect((await request(app).delete(`${TOKENS}/${id}`).set(as)).status).toBe(403);
    expect(await reads(token)).toBe(200);
  });

  it("is only accepted in the Authorization header, not ?token=", async () => {
    const { token } = await create();
    expect((await request(app).get(TOKENS).query({ token })).status).toBe(401);
  });

  it("gets a new secret when replaced, keeping its name, permissions and end date", async () => {
    const first = await create({ name: "Slicer", rest_scopes: ["files"], mcp_tools: [], expires_in_days: 30 });
    const res = await request(app).post(`${TOKENS}/${first.id}/replace`).set(auth(session));
    expect(res.status).toBe(200);
    expect(res.body.token).not.toBe(first.token);
    expect(res.body).toMatchObject({
      id: first.id,
      name: "Slicer",
      rest_scopes: ["files"],
      mcp_tools: [],
      expires_at: first.expires_at,
      hint: res.body.token.slice(-4),
    });
    expect(await reads(first.token, "/api/print/none/files")).toBe(401);
    expect(await reads(res.body.token, "/api/print/none/files")).toBe(404);
  });

  it("stops working when it expires, stays listed, and works again once extended", async () => {
    const made = await create({ name: "Temporary", expires_in_days: 7 });
    const days = (new Date(made.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
    expect(await reads(made.token)).toBe(200);

    await prisma.apiToken.update({ where: { id: made.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const refused = await request(app).get("/api/dashboard/summary").set(auth(made.token));
    expect([refused.status, refused.body.detail]).toEqual([401, "This API token has expired"]);
    expect((await list()).tokens.find((token: { id: string }) => token.id === made.id).expired).toBe(true);
    // A new secret for it would be dead on arrival.
    expect((await request(app).post(`${TOKENS}/${made.id}/replace`).set(auth(session))).status).toBe(409);

    const extended = await change(made.id, { expires_in_days: null });
    expect(extended.body).toMatchObject({ expires_at: null, expired: false });
    expect(await reads(made.token)).toBe(200);
  });

  it("changes only what it's asked to", async () => {
    const made = await create({
      name: "Before",
      rest_scopes: ["search"],
      mcp_tools: ["list_tags"],
      expires_in_days: 5,
    });
    const renamed = await change(made.id, { name: "After" });
    expect(renamed.body).toMatchObject({
      name: "After",
      rest_scopes: ["search"],
      mcp_tools: ["list_tags"],
      expires_at: made.expires_at,
    });
  });

  it("refuses a bad name, kind, scope or end date", async () => {
    const { id } = await create();
    for (const body of [
      { name: " " },
      { name: "x".repeat(61) },
      { rest_scopes: ["everything"] },
      { expires_in_days: 0 },
    ]) {
      expect((await change(id, body)).status).toBe(400);
      expect((await request(app).post(TOKENS).set(auth(session)).send(body)).status).toBe(400);
    }
    expect((await request(app).post(TOKENS).set(auth(session)).send({ kind: "robot" })).status).toBe(400);
  });

  it("keeps one user's tokens out of another's reach", async () => {
    const made = await create({ name: "Mine" });
    const other = await register("stranger");
    expect((await list(other.session)).tokens).toEqual([]);
    expect((await change(made.id, { name: "Theirs" }, other.session)).status).toBe(404);
    expect((await request(app).post(`${TOKENS}/${made.id}/replace`).set(auth(other.session))).status).toBe(404);
    expect((await request(app).delete(`${TOKENS}/${made.id}`).set(auth(other.session))).status).toBe(404);
    expect(await reads(made.token)).toBe(200);
  });

  it("stops at the most a user can have", async () => {
    const hoarder = await register("hoarder");
    await prisma.apiToken.createMany({
      data: Array.from({ length: MAX_API_TOKENS }, (_, i) => ({
        userId: hoarder.userId,
        name: `Token ${i}`,
        tokenHash: `hoarded-${hoarder.userId}-${i}`,
        hint: "abcd",
      })),
    });
    expect((await request(app).post(TOKENS).set(auth(hoarder.session))).status).toBe(409);
  });

  it("rejects a made-up token", async () => {
    expect((await request(app).get(TOKENS).set(auth("tp_not-a-real-token"))).status).toBe(401);
  });

  it("can't reach admin routes, even for an admin", async () => {
    await prisma.user.update({ where: { id: userId }, data: { role: "ADMIN" } });
    try {
      const { token } = await create();
      expect(await reads(token, "/api/admin/users")).toBe(403);
    } finally {
      await prisma.user.update({ where: { id: userId }, data: { role: "MEMBER" } });
    }
  });

  it("reads every REST scope but chats when new, and only the allowed ones once narrowed", async () => {
    const made = await create();
    expect(made.rest_scopes).toEqual(DEFAULT_API_TOKEN_SCOPE_IDS);
    expect(made.rest_scopes).not.toContain("chats");
    expect(made.mcp_tools).toEqual(DEFAULT_MCP_TOOL_NAMES);

    const narrowed = await change(made.id, { rest_scopes: ["search"] });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.rest_scopes).toEqual(["search"]);

    expect(await reads(made.token, "/api/search?q=x")).toBe(200);
    const summary = await request(app).get("/api/dashboard/summary").set(auth(made.token));
    expect(summary.status).toBe(403);
    expect(summary.body.scope).toBe("dashboard");
    // A path no scope lists needs "everything else".
    expect(await reads(made.token, "/api/notifications")).toBe(403);
    // The token's session-signed-in owner is unaffected.
    expect(await reads(session)).toBe(200);
  });

  it("reads the import queue under the imports scope", async () => {
    const { token } = await create({ rest_scopes: ["imports"] });
    const allowed = await request(app).get("/api/import/queue").set(auth(token));
    expect(allowed.status).toBe(200);
    expect(allowed.body.jobs).toEqual([]);

    const other = await create({ rest_scopes: ["search"] });
    const denied = await request(app).get("/api/import/queue").set(auth(other.token));
    expect(denied.status).toBe(403);
    expect(denied.body.scope).toBe("imports");
  });
});

describe("scopeForPath", () => {
  it("maps the paths integrations read to their scopes", () => {
    expect(scopeForPath("/search")).toBe("search");
    expect(scopeForPath("/prints")).toBe("models");
    expect(scopeForPath("/print/abc")).toBe("models");
    expect(scopeForPath("/print/abc/collections")).toBe("collections");
    expect(scopeForPath("/dashboard/featured")).toBe("dashboard");
    expect(scopeForPath("/activity")).toBe("activity");
    expect(scopeForPath("/me/new-year/2027")).toBe("activity");
    expect(scopeForPath("/plate/p1/thumb.jpg")).toBe("images");
    expect(scopeForPath("/preview-image/i1/file.jpg")).toBe("images");
    expect(scopeForPath("/print/m1/plate/p1/file/Benchy%20v2.stl")).toBe("files");
    expect(scopeForPath("/plate/p1/preview.glb")).toBe("files");
    expect(scopeForPath("/tags/summary")).toBe("tags");
    expect(scopeForPath("/tags/benchy/mosaic.webp")).toBe("images");
    expect(scopeForPath("/import/queue")).toBe("imports");
    expect(scopeForPath("/import/jobs/j1/items")).toBe("imports");
  });

  it("puts anything unlisted under other", () => {
    expect(scopeForPath("/settings/theme")).toBe("other");
    expect(scopeForPath("/profile/api-tokens")).toBe("other");
    expect(scopeForPath("/searchx")).toBe("other");
    expect(scopeForPath("/plate/p1/thumbxjpg")).toBe("other");
  });
});

/** Runs migrations from when a user had one token, on a "User" table of their own that's gone afterwards. */
async function onOldUsers<T>(
  users: { id: string; hash: string | null; tools: string[]; scopes?: string[] }[],
  migration: string,
  read: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const done = new Error("rolled back");
  let result: T | undefined;
  await prisma
    .$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA old_users`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO old_users`);
      await tx.$executeRawUnsafe(`
        CREATE TABLE "User" (
          "id" TEXT PRIMARY KEY, "apiTokenHash" TEXT, "apiTokenHint" TEXT, "apiTokenCreatedAt" TIMESTAMP(3),
          "apiTokenLastUsedAt" TIMESTAMP(3), "apiTokenMcpTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
          "apiTokenRestScopes" TEXT[] DEFAULT ARRAY[]::TEXT[]
        )`);
      await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "User_apiTokenHash_key" ON "User"("apiTokenHash")`);
      for (const user of users) {
        await tx.$executeRaw`
          INSERT INTO "User" VALUES (${user.id}, ${user.hash}, ${user.hash && "abcd"}, '2026-10-12', '2027-01-01',
            ${user.tools}, ${user.scopes ?? []})`;
      }
      const file = path.join(process.cwd(), "prisma/migrations", migration, "migration.sql");
      const sql = fs.readFileSync(file, "utf8").replace(/^--.*$/gm, "");
      for (const statement of sql.split(";").filter((part) => part.trim())) await tx.$executeRawUnsafe(statement);
      result = await read(tx);
      throw done;
    })
    .catch((err) => {
      if (err !== done) throw err;
    });
  return result as T;
}

describe("the set_model_file_role grant", () => {
  it("goes to every token that may add files, once, and to no other", async () => {
    const tools = await onOldUsers(
      [
        { id: "adds", hash: "h1", tools: ["search_models", "add_model_files"] },
        { id: "has", hash: "h2", tools: ["add_model_files", "set_model_file_role"] },
        { id: "reads", hash: "h3", tools: ["search_models"] },
      ],
      "20261230120000_model_file_role_grant",
      (tx) => tx.$queryRaw<{ id: string; tools: string[] }[]>`SELECT id, "apiTokenMcpTools" AS tools FROM "User"`,
    );
    expect(Object.fromEntries(tools.map((row) => [row.id, row.tools]))).toEqual({
      adds: ["search_models", "add_model_files", "set_model_file_role"],
      has: ["add_model_files", "set_model_file_role"],
      reads: ["search_models"],
    });
  });
});

describe("the move to several tokens", () => {
  it("keeps the token each user had, with its permissions and dates, and makes none for anyone else", async () => {
    const rows = await onOldUsers(
      [
        { id: "ana", hash: "hash-ana", tools: ["search_models", "group:studio"], scopes: ["search", "chats"] },
        { id: "ben", hash: null, tools: [] },
      ],
      "20270106000000_api_tokens",
      (tx) => tx.$queryRaw<Record<string, unknown>[]>`SELECT * FROM "ApiToken"`,
    );
    expect(rows).toEqual([
      {
        id: expect.stringMatching(/^c[0-9a-f]{24}$/),
        userId: "ana",
        name: "API token",
        kind: "other",
        tokenHash: "hash-ana",
        hint: "abcd",
        mcpTools: ["search_models", "group:studio"],
        restScopes: ["search", "chats"],
        expiresAt: null,
        lastUsedAt: new Date("2027-01-01T00:00:00Z"),
        createdAt: new Date("2026-10-12T00:00:00Z"),
      },
    ]);
  });
});
