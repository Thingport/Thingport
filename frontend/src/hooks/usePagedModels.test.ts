import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListPrintsResult, Print } from "../api/prints";
import type { ModelsQuery } from "./usePagedModels";

// The hook's state as a mounted component keeps it, without a DOM: each hook has a cell, and an effect runs again, after
// its last run's cleanup, when what it depends on has changed.
type Cell = { value?: unknown; deps?: unknown[]; cleanup?: void | (() => void) };
let cells: Cell[] = [];
let effects: (() => void)[] = [];
let cursor = 0;
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const cell = (cells[cursor++] ??= { value: initial });
    const set = (next: unknown) => (cell.value = typeof next === "function" ? next(cell.value) : next);
    return [cell.value, set];
  },
  useRef: (initial: unknown) => (cells[cursor++] ??= { value: { current: initial } }).value,
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const cell = (cells[cursor++] ??= {});
    if (cell.deps && deps.every((dep, index) => dep === cell.deps![index])) return;
    cell.deps = deps;
    effects.push(() => {
      cell.cleanup?.();
      cell.cleanup = effect();
    });
  },
}));
vi.mock("../api/prints", () => ({ printsApi: { list: vi.fn<() => void>() } }));
vi.mock("./useInfiniteScroll", () => ({ useInfiniteScroll: (more: () => Promise<void>) => more }));

const { usePagedModels } = await import("./usePagedModels");

const model = (id: number, over: Partial<Print> = {}) => ({ id: `m${id}`, name: `m${id}`, ...over }) as Print;
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => model(from + index));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Asked = {
  params: ModelsQuery & { limit: number; offset: number };
  answer: (items: Print[], hasMore?: boolean) => Promise<void>;
  fail: (err?: Error) => Promise<void>;
};

let asked: Asked[];
let shown: { items: Print[]; hasMore: boolean; loading: boolean };
let kept: Print[] | null;
let errors: (string | undefined)[];

const read = (params: Asked["params"]) =>
  new Promise<ListPrintsResult>((resolve, reject) => {
    asked.push({
      params,
      answer: async (items, hasMore = true) => {
        resolve({ items, hasMore });
        await settle();
      },
      fail: async (err = new Error("down")) => {
        reject(err);
        await settle();
      },
    });
  });

function render(over: Partial<Parameters<typeof usePagedModels>[0]> = {}) {
  cursor = 0;
  effects = [];
  const models = usePagedModels({
    list: {
      ...shown,
      setItems: (next) => (shown.items = typeof next === "function" ? next(shown.items) : next),
      setHasMore: (next) => (shown.hasMore = typeof next === "function" ? next(shown.hasMore) : next),
      setLoading: (next) => (shown.loading = typeof next === "function" ? next(shown.loading) : next),
      returning: () => {
        if (!kept) return null;
        shown = { items: kept, hasMore: true, loading: false };
        return kept.length;
      },
    },
    query: { q: "vase" },
    version: 0,
    read,
    onError: (_err, message) => {
      errors.push(message);
      return false;
    },
    failedMessage: "failed",
    ...over,
  });
  effects.forEach((run) => run());
  return { ...models, loadMore: models.sentinelRef as unknown as () => Promise<void> };
}
const ids = () => shown.items.map((item) => item.id);

beforeEach(() => {
  cells = [];
  asked = [];
  errors = [];
  kept = null;
  shown = { items: [], hasMore: false, loading: true };
});

describe("usePagedModels", () => {
  it("reads the first page, then the next from what's on screen", async () => {
    render();
    expect(asked[0].params).toEqual({ q: "vase", limit: 24, offset: 0 });
    await asked[0].answer(range(0, 24));
    expect(shown).toMatchObject({ hasMore: true, loading: false });

    void render().loadMore();
    expect(asked[1].params).toMatchObject({ limit: 24, offset: 24 });
    await asked[1].answer(range(24, 3), false);
    expect(shown.items).toHaveLength(27);
    expect(shown.hasMore).toBe(false);
  });

  it("counts the next page from what's left once models were deleted here", async () => {
    render();
    await asked[0].answer(range(0, 24));
    render().drop(["m1", "m2"]);
    void render().loadMore();
    expect(asked[1].params.offset).toBe(22);
  });

  it("drops a next page asked for before a model left the list", async () => {
    render();
    await asked[0].answer(range(0, 24));
    const list = render();
    void list.loadMore();
    list.drop(["m0"]);
    await asked[1].answer(range(24, 24));
    expect(shown.items).toHaveLength(23);
  });

  it("drops the answer to a list that has since changed", async () => {
    render();
    render({ query: { q: "gear" } });
    await asked[1].answer([model(50)], false);
    await asked[0].answer(range(0, 24));
    expect(ids()).toEqual(["m50"]);
  });

  it("isn't read again for the same query made afresh", async () => {
    render({ query: { hide_providers: ["cults"] } });
    await asked[0].answer(range(0, 24));
    render({ query: { hide_providers: ["cults"] } });
    expect(asked).toHaveLength(1);
  });

  it("reloads quietly when an import finishes, as many as are on screen", async () => {
    render();
    await asked[0].answer(range(0, 24));
    void render().loadMore();
    await asked[1].answer(range(24, 24));
    render({ version: 1 });
    expect(shown).toMatchObject({ loading: false });
    expect(shown.items).toHaveLength(48);
    expect(asked[2].params).toMatchObject({ limit: 48, offset: 0 });
    await asked[2].fail();
    expect(shown.items).toHaveLength(48);
    expect(errors).toEqual([undefined]);
  });

  it("asks again if a model was deleted while a reload was on its way", async () => {
    render();
    await asked[0].answer(range(0, 24));
    render({ version: 1 }).drop(["m0"]);
    await asked[1].answer(range(0, 24));
    expect(ids()).not.toContain("m0");
    await asked[2].answer(range(1, 24));
    expect(ids()).toEqual(range(1, 24).map((item) => item.id));
  });

  it("puts a list left before back at once and checks it quietly", async () => {
    kept = range(0, 60);
    render();
    expect(shown).toMatchObject({ loading: false });
    expect(shown.items).toHaveLength(60);
    expect(asked[0].params.limit).toBe(60);
  });

  it("starts again from the top when told to, even on the way back to a kept list", async () => {
    kept = range(0, 60);
    render().restart();
    render();
    expect(shown).toMatchObject({ items: [], hasMore: false, loading: true });
    expect(asked[1].params).toMatchObject({ limit: 24, offset: 0 });
    await asked[0].answer(range(0, 60));
    expect(shown.items).toEqual([]);
  });

  it("waits for a retry once a next page fails", async () => {
    render();
    await asked[0].answer(range(0, 24));
    void render().loadMore();
    await asked[1].fail();
    expect(render().moreFailed).toBe(true);
    render().retryMore();
    expect(render().moreFailed).toBe(false);
  });

  it("says a list couldn't be read, or lets the page show it", async () => {
    render();
    await asked[0].fail();
    expect(errors).toEqual(["failed"]);
    expect(shown).toMatchObject({ items: [], loading: false });

    const onFailed = vi.fn<() => void>();
    render({ query: { q: "gear" }, onFailed });
    await asked[1].fail();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(errors).toEqual(["failed", undefined]);
  });

  it("lists nothing without a query", () => {
    render({ query: null });
    expect(asked).toEqual([]);
    expect(shown).toEqual({ items: [], hasMore: false, loading: false });
  });
});
