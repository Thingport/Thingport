import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AchievementsOffError } from "./achievements";
import { ChatsOffError } from "./chats";
import { UnauthorizedError } from "./client";

const fetched = vi.fn<(url: string) => Promise<Response>>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const paths = () => fetched.mock.calls.map(([url]) => decodeURIComponent(url.replace(/^.*\/api/, "")));

let askBadge: typeof import("./badges").askBadge;
beforeEach(async () => {
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.resetModules();
  ({ askBadge } = await import("./badges"));
});
afterEach(() => {
  fetched.mockReset();
  vi.unstubAllGlobals();
});
// The module is loaded afresh, so its errors are other classes than those imported here: told apart by message.
const message = (Kind: new () => Error) => new Kind().message;

it("asks for what's wanted at the same moment in one request", async () => {
  fetched.mockResolvedValue(json({ notifications: { unread_count: 3 }, chats: { unread: 1, latest: null } }));
  const [bell, bellAgain, chats] = await Promise.all([
    askBadge("notifications"),
    askBadge("notifications"),
    askBadge("chats"),
  ]);
  expect(paths()).toEqual(["/badges?of=notifications,chats&seen=1"]);
  expect([bell.unread_count, bellAgain.unread_count, chats.unread]).toEqual([3, 3, 1]);
});

it("asks one alone at its own endpoint", async () => {
  fetched.mockResolvedValue(json({ unread: 2, latest: null }));
  expect((await askBadge("chats")).unread).toBe(2);
  expect(paths()).toEqual(["/chats/unread?seen=1"]);
});

it("tells one that's off or failed without the others", async () => {
  fetched.mockResolvedValue(json({ notifications: { unread_count: 0 }, chats: null, achievements: null }));
  const answers = await Promise.allSettled([
    askBadge("notifications"),
    askBadge("chats"),
    askBadge("achievements"),
    askBadge("tools"),
  ]);
  expect(answers.map((answer) => (answer.status === "rejected" ? answer.reason.message : answer.status))).toEqual([
    "fulfilled",
    message(ChatsOffError),
    message(AchievementsOffError),
    "Failed to load tools",
  ]);
});

it("falls back to each one's own endpoint on an older server, without asking it again", async () => {
  const answer = (url: string) =>
    url.includes("/badges") ? json({ detail: "Not found" }, 404) : json(url.includes("/chats") ? { unread: 4 } : []);
  fetched.mockImplementation(async (url) => answer(url));
  const both = () => Promise.all([askBadge("chats"), askBadge("achievements")]);
  expect(await both()).toEqual([{ unread: 4 }, []]);
  await both();
  expect(paths().filter((path) => path.startsWith("/badges"))).toHaveLength(1);
  expect(paths()).toHaveLength(5);
});

it("tells everyone the session ended", async () => {
  fetched.mockResolvedValue(json({}, 401));
  const answers = await Promise.allSettled([askBadge("chats"), askBadge("tools")]);
  expect(answers.map((answer) => (answer as PromiseRejectedResult).reason.message)).toEqual(
    Array(2).fill(message(UnauthorizedError)),
  );
});
