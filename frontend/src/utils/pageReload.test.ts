import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFiles } from "../api/client";
import { holdReload, reloadForNewVersion } from "./pageReload";

const reload = vi.fn<() => void>();
let kept: Record<string, string>;
let answer: () => Promise<Response>;

beforeEach(() => {
  kept = {};
  reload.mockReset();
  answer = () => Promise.resolve(new Response("", { status: 200 }));
  vi.stubGlobal("window", {
    location: { reload },
    sessionStorage: {
      getItem: (key: string) => kept[key] ?? null,
      setItem: (key: string, value: string) => void (kept[key] = value),
    },
  });
  vi.stubGlobal("fetch", () => answer());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reloadForNewVersion", () => {
  it("reloads once, and not again within a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await reloadForNewVersion()).toBe(true);
    expect(await reloadForNewVersion()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await reloadForNewVersion()).toBe(true);
  });

  it("leaves the app on screen when the server doesn't answer, or answers with an error", async () => {
    answer = () => Promise.reject(new TypeError("offline"));
    expect(await reloadForNewVersion()).toBe(false);
    answer = () => Promise.resolve(new Response("", { status: 502 }));
    expect(await reloadForNewVersion()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("waits for nothing to be under way", async () => {
    const release = holdReload();
    const other = holdReload();
    release();
    release();
    expect(await reloadForNewVersion()).toBe(false);
    other();
    expect(await reloadForNewVersion()).toBe(true);
  });

  it("waits for files being sent, whether they arrive or not", async () => {
    const answers = [new Response("", { status: 200 }), new TypeError("offline")];
    for (const outcome of answers) {
      kept = {};
      let finish = () => {};
      vi.stubGlobal(
        "fetch",
        () =>
          new Promise<Response>((resolve, reject) => {
            finish = () => (outcome instanceof Response ? resolve(outcome) : reject(outcome));
          }),
      );
      const sent = sendFiles("/api/upload", { method: "POST" }).catch(() => null);
      vi.stubGlobal("fetch", () => answer());
      expect(await reloadForNewVersion()).toBe(false);
      finish();
      await sent;
      expect(await reloadForNewVersion()).toBe(true);
    }
  });

  it("doesn't reload once the page that asked has been left", async () => {
    expect(await reloadForNewVersion(() => false)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("doesn't reload when it couldn't remember having done so", async () => {
    window.sessionStorage.setItem = () => {
      throw new Error("refused");
    };
    expect(await reloadForNewVersion()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
