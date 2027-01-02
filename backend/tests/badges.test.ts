import { afterAll, beforeAll, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import {
  getAchievementSettings,
  getSocialSettings,
  setAchievementSettings,
  setSocialSettings,
} from "../src/services/settingsService";

const app = createApp();
let user: { id: string; token: string };
let achievements: Awaited<ReturnType<typeof getAchievementSettings>>;
let social: Awaited<ReturnType<typeof getSocialSettings>>;

const get = (path: string, token = user.token) => request(app).get(path).set("Authorization", `Bearer ${token}`);

beforeAll(async () => {
  achievements = await getAchievementSettings();
  social = await getSocialSettings();
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Badges", email: `badges-${Date.now()}@example.com`, password: "password123" });
  user = { id: res.body.user.id, token: res.body.token };
  await prisma.notification.create({ data: { userId: user.id, type: "system", title: "Hello" } });
});

afterAll(async () => {
  await setAchievementSettings(achievements);
  await setSocialSettings(social);
  await prisma.user.delete({ where: { id: user.id } });
});

it("answers what each one's own endpoint does", async () => {
  await setSocialSettings({ ...social, enabled: true, chats: true });
  await setAchievementSettings({ enabled: true });
  const res = await get("/api/badges?of=notifications,chats,tools,achievements");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    notifications: { unread_count: 1 },
    chats: (await get("/api/chats/unread")).body,
    tools: (await get("/api/tools/status")).body,
    achievements: (await get("/api/me/achievements?unseen=1")).body,
  });
});

it("says the user is here only when asked to", async () => {
  const seenAt = async () => (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).lastSeenAt;
  await prisma.user.update({ where: { id: user.id }, data: { lastSeenAt: null } });
  await get("/api/badges?of=chats");
  expect(await seenAt()).toBeNull();
  await get("/api/badges?of=chats&seen=1");
  expect(await seenAt()).not.toBeNull();
});

it("answers null for what's switched off, and only what was asked", async () => {
  await setSocialSettings({ ...social, enabled: true, chats: false });
  await setAchievementSettings({ enabled: false });
  const res = await get("/api/badges?of=chats,achievements");
  expect(res.body).toEqual({ chats: null, achievements: null });
  expect((await get("/api/badges?of=passwords")).status).toBe(400);
  expect((await get("/api/badges")).status).toBe(400);
});

it("isn't for API tokens, which may be kept from chats", async () => {
  const token = (await request(app).post("/api/profile/api-tokens").set("Authorization", `Bearer ${user.token}`)).body
    .token;
  expect(typeof token).toBe("string");
  expect((await get("/api/badges?of=chats", token)).status).toBe(403);
});
