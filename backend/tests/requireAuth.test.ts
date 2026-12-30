import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";

const app = createApp();
// Behind nearly every router that asks for a sign-in, so its requests used to be checked dozens of times.
const LATE_ROUTE = "/api/studio/designs";
let token: string;
let userId: string;

const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });

async function register(name: string): Promise<{ token: string; userId: string }> {
  const email = `require-auth-${name}-${Date.now()}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: name, email, password: "password123" });
  expect(res.status).toBe(200);
  return { token: res.body.token, userId: res.body.user.id };
}

beforeAll(async () => {
  ({ token, userId } = await register("once"));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("requireAuth", () => {
  it("reads a session and its user once per request, however many routers ask", async () => {
    const users = vi.spyOn(prisma.user, "findUnique");
    const sessions = vi.spyOn(prisma.session, "findUnique");
    await request(app).get(LATE_ROUTE).set(bearer(token)).expect(200);
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(users.mock.calls.filter(([query]) => query.where.id === userId)).toHaveLength(1);

    // The next request is checked again.
    await request(app).get(LATE_ROUTE).set(bearer(token)).expect(200);
    expect(sessions).toHaveBeenCalledTimes(2);
  });

  it("reads an API token once per request, and still keeps it to its scopes", async () => {
    const { body } = await request(app).post("/api/profile/api-token").set(bearer(token)).expect(200);
    const users = vi.spyOn(prisma.user, "findUnique");
    await request(app).get(LATE_ROUTE).set(bearer(body.token)).expect(200);
    expect(users.mock.calls.filter(([query]) => query.where.apiTokenHash)).toHaveLength(1);

    await request(app)
      .put("/api/profile/api-token/rest-scopes")
      .set(bearer(token))
      .send({ rest_scopes: ["search"] })
      .expect(200);
    await request(app).get("/api/search").query({ q: "x" }).set(bearer(body.token)).expect(200);
    await request(app).get(LATE_ROUTE).set(bearer(body.token)).expect(403);
  });

  it("turns away a session on the request after it's signed out", async () => {
    const other = await register("signed-out");
    const status = async () => (await request(app).get(LATE_ROUTE).set(bearer(other.token))).status;
    expect(await status()).toBe(200);
    await prisma.session.deleteMany({ where: { userId: other.userId } });
    expect(await status()).toBe(401);
  });
});
