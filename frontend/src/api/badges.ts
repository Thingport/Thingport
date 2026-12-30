import { authHeaders } from "../utils/auth";
import { type Achievement, achievementsApi, AchievementsOffError } from "./achievements";
import { chatsApi, ChatsOffError, type ChatUnread } from "./chats";
import { apiBase, UnauthorizedError } from "./client";
import { notificationsApi } from "./notifications";
import { type ToolAccess, toolsApi } from "./tools";

type Badges = {
  notifications: { unread_count: number };
  chats: ChatUnread;
  tools: { access: ToolAccess; ids: string[] };
  achievements: Achievement[];
};
type Name = keyof Badges;

const onScreen = () => document.visibilityState === "visible";

// Each one's own endpoint: for one asked alone, and all a server older than /badges has.
const alone: { [N in Name]: () => Promise<Badges[N]> } = {
  notifications: () => notificationsApi.list({ limit: 1 }),
  chats: () => chatsApi.unread(onScreen()),
  tools: () => toolsApi.status(),
  achievements: () => achievementsApi.unseen(),
};
const off: { [N in Name]?: () => Error } = {
  chats: () => new ChatsOffError(),
  achievements: () => new AchievementsOffError(),
};

type Asked = { answer: Promise<never>; resolve: (value: never) => void; reject: (err: unknown) => void };
let asked = new Map<Name, Asked>();
let olderServer = false;

async function readTogether(names: Name[]): Promise<Partial<Record<Name, unknown>> | null> {
  const query = new URLSearchParams({ of: names.join(",") });
  if (onScreen()) query.set("seen", "1");
  const res = await fetch(`${apiBase()}/badges?${query}`, { headers: authHeaders() });
  if (res.status === 401) throw new UnauthorizedError();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("Failed to load badges");
  return res.json();
}

async function send() {
  const batch = asked;
  asked = new Map();
  const separately = () =>
    batch.forEach(({ resolve, reject }, name) => (alone[name]() as Promise<never>).then(resolve, reject));
  if (batch.size === 1 || olderServer) return separately();
  try {
    const found = await readTogether([...batch.keys()]);
    if (!found) {
      olderServer = true;
      return separately();
    }
    batch.forEach(({ resolve, reject }, name) => {
      const value = found[name];
      if (value === undefined) reject(new Error(`Failed to load ${name}`));
      else if (value === null) reject(off[name]?.() ?? new Error(`No ${name}`));
      else resolve(value as never);
    });
  } catch (err) {
    batch.forEach(({ reject }) => reject(err));
  }
}

/** What one of the badges shows now. Those asked for at the same moment go in one request. */
export function askBadge<N extends Name>(name: N): Promise<Badges[N]> {
  if (!asked.size) queueMicrotask(() => void send());
  let entry = asked.get(name);
  if (!entry) {
    let resolve!: Asked["resolve"];
    let reject!: Asked["reject"];
    const answer = new Promise<never>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    entry = { answer, resolve, reject };
    asked.set(name, entry);
  }
  return entry.answer;
}
