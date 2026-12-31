import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What each site's comments come to, from answers shaped as the sites give them.
const requests: { url: string; body: { variables?: Record<string, unknown> } | null }[] = [];
let answer: (offset: number, url: string) => { status?: number; body: unknown; wait?: number };

vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  init.signal?.throwIfAborted();
  const body = init.body ? JSON.parse(init.body as string) : null;
  requests.push({ url, body });
  const { status = 200, body: said, wait } = answer(body?.variables?.offset ?? 0, url);
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  return new Response(JSON.stringify(said), { status });
});
vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ ok: true, data: null }) } });

const design = { id: 7, designCreator: { uid: 42, name: "Dee" } };
vi.stubGlobal("document", {
  getElementById: () => ({ textContent: JSON.stringify({ props: { pageProps: { design } } }) }),
});

const { loadMakerworldComments } = await import("./makerworld/comments");
const { loadPrintablesComments } = await import("./printables/comments");

const loadMakerworld = () => loadMakerworldComments("https://makerworld.com/en/models/7-thing");
const loadPrintables = () => loadPrintablesComments("https://www.printables.com/model/1-thing");
const printablesPage = (count: number) => ({
  body: {
    data: {
      print: {
        user: { id: "9" },
        comments: Array.from({ length: count }, () => ({
          text: "Hi",
          images: [{ filePath: "media/a.jpg" }],
          created: "2026-11-20T13:49:29+00:00",
          author: { id: "1", publicUsername: "Ann" },
          replies: [{ text: "Hello", created: "d", author: { id: "9", publicUsername: "Dee" } }],
        })),
      },
    },
  },
});
const offsets = () => requests.map(({ body }) => body?.variables?.offset);

beforeEach(() => void (requests.length = 0));
afterEach(() => vi.clearAllMocks());

describe("MakerWorld's comments", () => {
  const dee = { uid: 42, name: "Dee" };
  const list = {
    total: 84,
    hits: [
      {
        comment: {
          id: 11,
          user: { uid: 1, name: "Ann" },
          createTime: "d1",
          content: "Hi",
          images: ["https://cdn.test/a.jpg"],
          replyCount: 3,
          commentReply: [{ user: dee, content: "Thanks" }],
        },
        ratingItem: null,
      },
      {
        comment: null,
        ratingItem: { id: 12, creator: { uid: 2, name: "Bo" }, content: "Good", score: 5, replyCount: 1 },
      },
      { comment: { id: 13, user: { uid: 3, name: "Cy" }, content: "Nice", replyCount: 0 }, ratingItem: null },
    ],
  };

  it("reads comments and ratings, then the replies of those that came short of them", async () => {
    answer = (_offset, url) => {
      if (url.includes("/comment/11/reply?limit=50&"))
        return { body: { replies: ["Thanks", "And", "More"].map((content) => ({ user: dee, content })) } };
      if (url.includes("/rating/12/reply?limit=50&")) return { body: { hits: [{ creator: dee, content: "Glad" }] } };
      return { body: list };
    };
    const { comments, more } = await loadMakerworld();
    expect(requests).toHaveLength(3);
    expect(requests[0].url).toContain("designId=7&limit=100&");
    expect(more).toBe(true);
    expect(comments).toMatchObject([
      {
        author: "Ann",
        pictures: ["https://cdn.test/a.jpg"],
        designer: false,
        repliesLeft: 0,
        replies: [{ text: "Thanks" }, { text: "And" }, { text: "More" }],
      },
      { author: "Bo", stars: 5, repliesLeft: 0, replies: [{ author: "Dee", text: "Glad", designer: true }] },
      { author: "Cy", repliesLeft: 0, replies: [] },
    ]);
  });

  it("keeps the replies there are where MakerWorld refuses the rest, and asks no further", async () => {
    const hits = Array.from({ length: 12 }, () => list.hits[0]);
    answer = (_offset, url) => (url.includes("/reply") ? { status: 418, body: {} } : { body: { total: 12, hits } });
    const { comments } = await loadMakerworld();
    expect(requests).toHaveLength(6);
    expect(comments).toHaveLength(12);
    expect(comments[0]).toMatchObject({ text: "Hi", repliesLeft: 2, replies: [{ text: "Thanks" }] });
  });

  it("keeps the replies that come after another request was refused", async () => {
    answer = (_offset, url) => {
      if (url.includes("/comment/11/reply")) return { status: 503, body: {} };
      if (url.includes("/rating/12/reply")) return { body: { hits: [{ creator: dee, content: "Glad" }] }, wait: 20 };
      return { body: list };
    };
    const { comments } = await loadMakerworld();
    expect(comments[0].repliesLeft).toBe(2);
    expect(comments[1]).toMatchObject({ repliesLeft: 0, replies: [{ text: "Glad" }] });
  });

  it("keeps the comments where the replies take too long, and asks no further", async () => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    const hits = Array.from({ length: 12 }, () => list.hits[0]);
    answer = (_offset, url) => {
      if (url.includes("/reply")) timer.abort();
      return { body: { total: 12, hits } };
    };
    const { comments } = await loadMakerworld();
    timeout.mockRestore();
    expect(requests).toHaveLength(2);
    expect(comments).toHaveLength(12);
  });

  it("throws where MakerWorld refuses, rather than say there are none", async () => {
    answer = () => ({ status: 418, body: { captchaId: "x" } });
    await expect(loadMakerworld()).rejects.toThrow("418");
  });
});

describe("Printables' comments", () => {
  it("reads page after page up to the last, replies with them", async () => {
    answer = (offset) => printablesPage(offset < 40 ? 20 : 3);
    const { comments, more } = await loadPrintables();
    expect([comments.length, more, offsets()]).toEqual([43, false, [0, 20, 40]]);
    expect(requests[0].body?.variables?.id).toBe("1");
    expect(comments[0]).toMatchObject({
      author: "Ann",
      pictures: ["https://media.printables.com/media/thumbs/inside/1600x1200/jpg/a.webp"],
      designer: false,
      replies: [{ author: "Dee", designer: true }],
    });
  });

  it.each([
    [0, false],
    [1, true],
  ])("stops at a hundred, and says there are more only where there are: %i past them", async (past, there) => {
    answer = (offset) => printablesPage(offset < 100 ? 20 : past);
    const { comments, more } = await loadPrintables();
    expect([comments.length, more]).toEqual([100, there]);
  });

  it.each([20, 100])("keeps the %i it has where the next page fails", async (had) => {
    answer = (offset) => (offset < had ? printablesPage(20) : { status: 503, body: {} });
    const { comments, more } = await loadPrintables();
    expect([comments.length, more]).toEqual([had, true]);
  });

  it("throws where the first page fails", async () => {
    answer = () => ({ status: 503, body: {} });
    await expect(loadPrintables()).rejects.toThrow("503");
  });

  it("asks for no further page once the time is up", async () => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    answer = (offset) => {
      timer.abort();
      return printablesPage(offset ? 0 : 20);
    };
    const { comments, more } = await loadPrintables();
    timeout.mockRestore();
    expect([comments.length, more, requests.length]).toEqual([20, true, 1]);
  });

  it("throws where Printables gives no model", async () => {
    answer = () => ({ body: { data: { print: null } } });
    await expect(loadPrintables()).rejects.toThrow("no comments");
  });
});
