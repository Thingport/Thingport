import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAKERWORLD_CAPTCHA_REPLY,
  MAKERWORLD_DOWNLOAD_LIMIT_REPLY,
  MAKERWORLD_PRINT_ONLY_REPLY,
  type MakerworldJob,
  type Reply,
} from "../../shared/messages";
import { makerworldModelUrl } from "./urls.generated";

// The guided collection import, step by step: what each page visit imports and where the run goes next. The page and
// the instance are stand-ins; a step is what the page asks for once its countdown ends.
const TAB = 7;
const ORIGIN = "https://makerworld.com/en/collections/5";
const MODEL_A = makerworldModelUrl("100");
const MODEL_B = makerworldModelUrl("200");
const profileOf = (model: string, instanceId: string) => `${model}#profileId-${instanceId}`;

const store: Record<string, unknown> = {};
const sent: { type: string; payload: unknown }[] = [];
const visited: string[] = [];
/** What the page answers, by message. */
let page: Record<string, (payload: { instanceId?: string }) => Reply<unknown> | Promise<Reply<unknown>>>;
/** Profile links the library already holds. */
const held = new Set<string>();
const imported: { url: string; resolved: unknown }[] = [];
/** Held open, the library's answer waits until a test lets it through. */
let libraryGate: Promise<void> | null = null;
const libraryAsked: string[] = [];
/** What the instance fails an import with, by the link's model or profile id. */
const refused = new Map<string, Error>();
const summaries: Record<string, unknown>[] = [];
/** What the instance answers a summary with, where it doesn't take it. */
let summaryError: Error | null = null;
/** Happens while the instance is taking a summary. */
let duringSummary: (() => void) | null = null;

vi.mock("../../background/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../background/api")>()),
  apiCall: async (method: string, path: string, body?: Record<string, unknown>) => {
    if (path === "/import/summary") {
      if (summaryError) throw summaryError;
      summaries.push(body!);
      duringSummary?.();
    }
    if (method === "GET" && path.startsWith("/import/status?url=")) {
      const url = decodeURIComponent(path.slice("/import/status?url=".length));
      libraryAsked.push(url);
      await libraryGate;
      return held.has(url) ? { already_imported: true, print_id: "existing" } : { already_imported: false };
    }
    return null;
  },
}));

vi.mock("../../background/importJobs", () => ({
  importSingle: async ({ url, resolved }: { url: string; resolved: unknown }) => {
    const error = refused.get(url.match(/profileId-(\d+)/)?.[1] ?? url.match(/models\/(\d+)/)![1]);
    if (error) throw error;
    imported.push({ url, resolved });
    return { id: `print-${url.match(/models\/(\d+)/)![1]}` };
  },
}));

vi.stubGlobal("chrome", {
  storage: {
    local: {
      // Copies, as the browser's storage gives: a change to what was read isn't saved by itself.
      get: async (keys: string | string[]) =>
        Object.fromEntries([keys].flat().map((key) => [key, structuredClone(store[key])])),
      set: async (values: Record<string, unknown>) => void Object.assign(store, structuredClone(values)),
      remove: async (key: string) => void delete store[key],
    },
  },
  tabs: {
    update: async (_tabId: number, { url }: { url: string }) => void visited.push(url),
    reload: async () => undefined,
    sendMessage: async (_tabId: number, { type, payload }: { type: string; payload: { instanceId?: string } }) => {
      sent.push({ type, payload });
      return (await page[type]?.(payload)) ?? { ok: true, data: null };
    },
  },
});

const { abortJob, advanceJob, forceAdvanceJob, getJobForTab, resumeJob, startJob } = await import("./job");
const { makerworldStepKey } = await import("./step");
const { ApiError, ImportTaskError } = await import("../../background/api");
const noFile = () => new ImportTaskError("No downloadable model file found.", 400);

const job = () => store.makerworldCollectionJob as MakerworldJob | undefined;
const importedUrls = () => imported.map(({ url }) => url);

/** Started, and on the first model's page: from there on `visited` holds where the run goes next. */
async function start(urls: string[], profileScope: MakerworldJob["profileScope"], stepDelayMs = 30_000) {
  await startJob(TAB, { urls, collectionId: "col1", originalUrl: ORIGIN, stepDelayMs, profileScope: profileScope! });
  expect(visited).toEqual([urls[0]]);
  visited.length = 0;
}

/** The page's countdown ran out and it asked for its step. */
async function step(): Promise<void> {
  store.makerworldCollectionJob = { ...job()!, startAt: 0 };
  await advanceJob(TAB);
  await settled();
}

/** A run's summary goes out without the run waiting for it. */
const settled = () => new Promise((resolve) => setTimeout(resolve));

/** Any page Grab opens on asks for its run, which is when an unsent summary goes out. */
async function nextPage() {
  await getJobForTab(TAB);
  await settled();
}

/** A run of two models that ends at the first, with the instance gone. */
async function stopUnreachable() {
  Object.assign(store, { instanceUrl: "http://nas.lan:3000", email: "a@example.test" });
  refused.set("100", new TypeError("Failed to fetch"));
  summaryError = new TypeError("Failed to fetch");
  await start([MODEL_A, MODEL_B], "url");
  await step();
  expect(job()).toBeUndefined();
  expect(summaries).toEqual([]);
}

describe("the guided MakerWorld collection import", () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    sent.length = 0;
    visited.length = 0;
    imported.length = 0;
    held.clear();
    libraryGate = null;
    libraryAsked.length = 0;
    refused.clear();
    summaries.length = 0;
    summaryError = null;
    duringSummary = null;
    page = {
      READ_MAKERWORLD_TITLE: () => ({ ok: true, data: `Model ${Number(job()!.index) + 1}` }),
      READ_MAKERWORLD_PROFILES: () => ({ ok: true, data: ["10", "11", "12"] }),
      RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD: ({ instanceId }) => ({
        ok: true,
        data: { downloadUrl: `https://s3.example.com/${instanceId}.3mf`, instanceId: instanceId! },
      }),
      RESOLVE_MAKERWORLD_DOWNLOAD_URL: () => ({
        ok: true,
        data: { downloadUrl: "https://s3.example.com/page.3mf", instanceId: "10" },
      }),
    };
  });

  it("imports each model's own profile once when that's all that's wanted, as before", async () => {
    await start([MODEL_A, MODEL_B], "url");
    await step();

    expect(imported).toEqual([
      { url: MODEL_A, resolved: { downloadUrl: "https://s3.example.com/page.3mf", instanceId: "10" } },
    ]);
    expect(sent.map(({ type }) => type)).not.toContain("READ_MAKERWORLD_PROFILES");
    expect(visited).toEqual([MODEL_B]);
    expect(job()).toMatchObject({ index: 1, imported: 1, profiles: null });
  });

  it("brings a new model's profiles in one at a time, each after the wait, on the same page", async () => {
    await start([MODEL_A, MODEL_B], "designer");
    const before = Date.now();
    await step();

    expect(importedUrls()).toEqual([profileOf(MODEL_A, "10")]);
    expect(imported[0].resolved).toEqual({ downloadUrl: "https://s3.example.com/10.3mf", instanceId: "10" });
    expect(job()).toMatchObject({
      index: 0,
      imported: 0,
      awaitingLoad: true,
      profiles: { ids: ["11", "12"], done: 1 },
    });
    expect(job()!.startAt).toBeGreaterThanOrEqual(before + 30_000);
    expect(sent.map(({ type }) => type)).toContain("MAKERWORLD_JOB_UPDATED");
    expect(visited).toEqual([]);

    await step();
    await step();
    expect(importedUrls()).toEqual(["10", "11", "12"].map((id) => profileOf(MODEL_A, id)));
    expect(visited).toEqual([MODEL_B]);
    expect(job()).toMatchObject({ index: 1, imported: 1, profiles: null });
  });

  it("visits a model already in the library only for the profiles it lacks", async () => {
    held.add(profileOf(MODEL_A, "10"));
    held.add(profileOf(MODEL_A, "12"));
    await start([MODEL_A, MODEL_B], "all");
    await step();
    expect(importedUrls()).toEqual([profileOf(MODEL_A, "11")]);
    expect(visited).toEqual([MODEL_B]);

    held.add(profileOf(MODEL_B, "10"));
    held.add(profileOf(MODEL_B, "11"));
    held.add(profileOf(MODEL_B, "12"));
    await step();
    expect(importedUrls()).toEqual([profileOf(MODEL_A, "11")]);
    expect(sent.filter(({ type }) => type === "RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD")).toHaveLength(1);
    expect(visited).toEqual([MODEL_B, ORIGIN]);
    expect(job()).toBeUndefined();
  });

  it("pauses on a CAPTCHA and picks up from the same profile once resumed", async () => {
    await start([MODEL_A], "designer");
    await step();
    const resolve = page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD;
    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = () => ({ ok: false, error: "MakerWorld is asking for a CAPTCHA" });
    await step();
    expect(job()).toMatchObject({ paused: true, profiles: { ids: ["11", "12"], done: 1 } });

    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = resolve;
    await resumeJob(TAB);
    expect(visited).toEqual([MODEL_A]);
    await step();
    expect(importedUrls()).toEqual(["10", "11"].map((id) => profileOf(MODEL_A, id)));
    expect(job()).toMatchObject({ paused: false, profiles: { ids: ["12"], done: 2 } });
  });

  it("carries on with the file the solved puzzle got, on the page already open", async () => {
    await start([MODEL_A], "designer");
    await step();
    const resolve = page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD;
    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = () => ({ ok: false, error: MAKERWORLD_CAPTCHA_REPLY });
    await step();
    expect(job()).toMatchObject({ paused: true });
    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = resolve;
    const asked = () => sent.filter(({ type }) => type === "RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD").length;
    const before = asked();

    const solved = { downloadUrl: "https://s3.example.com/solved-11.3mf", instanceId: "11" };
    await resumeJob(TAB, solved);
    expect(visited).toEqual([]);
    expect(sent.at(-1)?.type).toBe("MAKERWORLD_JOB_UPDATED");
    await step();

    expect(imported.at(-1)).toEqual({ url: profileOf(MODEL_A, "11"), resolved: solved });
    expect(asked()).toBe(before);
    expect(job()).toMatchObject({ paused: false, handed: null, profiles: { ids: ["12"], done: 2 } });
    // The next profile asks the page, as every step does.
    await step();
    expect(asked()).toBe(before + 1);
  });

  it("asks the page anew rather than import a file handed over for another profile", async () => {
    await start([MODEL_A], "designer");
    await step();
    const resolve = page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD;
    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = () => ({ ok: false, error: MAKERWORLD_CAPTCHA_REPLY });
    await step();
    page.RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD = resolve;

    await resumeJob(TAB, { downloadUrl: "https://s3.example.com/solved-12.3mf", instanceId: "12" });
    await step();
    expect(imported.at(-1)).toEqual({
      url: profileOf(MODEL_A, "11"),
      resolved: { downloadUrl: "https://s3.example.com/11.3mf", instanceId: "11" },
    });
  });

  it("brings the page's own profile in with the handed file, as the run does without profiles", async () => {
    await start([MODEL_A, MODEL_B], "url");
    page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_CAPTCHA_REPLY });
    await step();
    expect(job()).toMatchObject({ paused: true, index: 0 });

    const solved = { downloadUrl: "https://s3.example.com/solved.3mf", instanceId: "10" };
    await resumeJob(TAB, solved);
    await step();
    expect(imported).toEqual([{ url: MODEL_A, resolved: solved }]);
    expect(visited).toEqual([MODEL_B]);
  });

  it("takes a resume only for the step it's paused on", async () => {
    await start([MODEL_A, MODEL_B], "url");
    page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_CAPTCHA_REPLY });
    await step();
    const solved = { downloadUrl: "https://s3.example.com/solved.3mf", instanceId: "10" };

    // Sent for an earlier run's step that looked the same.
    await resumeJob(TAB, solved, "another-run:0:0");
    expect(job()).toMatchObject({ paused: true, handed: null });

    await resumeJob(TAB, solved, makerworldStepKey(job()!));
    await step();
    expect(imported).toEqual([{ url: MODEL_A, resolved: solved }]);
  });

  it("moves past a stuck profile on Import next, not past the whole model", async () => {
    await start([MODEL_A, MODEL_B], "designer");
    await step();
    await forceAdvanceJob(TAB);

    expect(job()).toMatchObject({ index: 0, profiles: { ids: ["12"], done: 2 } });
    expect(visited).toEqual([]);
  });

  it("brings a design without print profiles in by its page's own download", async () => {
    page.READ_MAKERWORLD_PROFILES = () => ({ ok: true, data: [] });
    await start([MODEL_A, MODEL_B], "designer");
    await step();

    expect(importedUrls()).toEqual([MODEL_A]);
    expect(visited).toEqual([MODEL_B]);
  });

  it("asks a page that couldn't say which profiles it has once more", async () => {
    const answers = [null, ["10"]];
    page.READ_MAKERWORLD_PROFILES = () => ({ ok: true, data: answers.shift() });
    await start([MODEL_A, MODEL_B], "designer");
    await step();

    expect(importedUrls()).toEqual([profileOf(MODEL_A, "10")]);
    expect(visited).toEqual([MODEL_B]);
  });

  it("sets a model aside rather than bring only the page's own profile, when the page still can't say", async () => {
    page.READ_MAKERWORLD_PROFILES = () => ({ ok: true, data: null });
    await start([MODEL_A, MODEL_B], "designer");
    await step();

    expect(imported).toEqual([]);
    expect(visited).toEqual([MODEL_B]);
    expect(job()).toMatchObject({
      index: 1,
      imported: 0,
      setAside: [{ name: "Model 1", reason: "failed", error: expect.stringMatching(/print profiles/) }],
    });
  });

  it("stores a guided-import error in the saved locale", async () => {
    store.locale = "uk";
    page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_DOWNLOAD_LIMIT_REPLY });
    await start([MODEL_A], "url");
    await step();

    expect(store.makerworldJobError).toMatchObject({ message: expect.stringMatching(/ліміту завантажень/) });
  });

  describe("with a model that can't come in", () => {
    const models = ["1", "2", "3", "4", "5"].map((id) => makerworldModelUrl(id));

    it("goes on without a print-only model, asking the instance for nothing, and says so at the end", async () => {
      const resolve = page.RESOLVE_MAKERWORLD_DOWNLOAD_URL;
      page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_PRINT_ONLY_REPLY });
      await start([MODEL_A, MODEL_B], "url");
      await step();
      expect(imported).toEqual([]);
      expect(visited).toEqual([MODEL_B]);

      page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = resolve;
      await step();
      expect(importedUrls()).toEqual([MODEL_B]);
      expect(visited).toEqual([MODEL_B, ORIGIN]);
      expect(store.makerworldJobError).toBeUndefined();
      expect(summaries).toEqual([
        expect.objectContaining({
          total: 2,
          print_ids: ["print-200"],
          stopped: null,
          set_aside: { counts: { print_only: 1 }, models: [{ name: "Model 1", reason: "print_only", error: null }] },
          unreached_ids: [],
        }),
      ]);
    });

    it("leaves a print-only model's other profiles too, whether its page or the instance says so", async () => {
      refused.set("10", new ImportTaskError("This model is print-only", 400, "MAKERWORLD_PRINT_ONLY"));
      await start([MODEL_A, MODEL_B], "all");
      await step();
      expect(visited).toEqual([MODEL_B]);
      expect(job()!.setAside).toEqual([{ name: "Model 1", reason: "print_only", error: null }]);
    });

    it("never stops for print-only models, however many come in a row", async () => {
      page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_PRINT_ONLY_REPLY });
      await start(models, "url");
      for (const _ of models) await step();
      expect(visited).toEqual([...models.slice(1), ORIGIN]);
      expect(summaries[0]).toMatchObject({ stopped: null, set_aside: { counts: { print_only: 5 } } });
    });

    it("sets a failed model aside with its reason and carries on", async () => {
      refused.set("100", new ImportTaskError("Internal server error", 500));
      await start([MODEL_A, MODEL_B], "url");
      await step();
      await step();
      expect(importedUrls()).toEqual([MODEL_B]);
      expect(summaries[0]).toMatchObject({
        stopped: null,
        set_aside: { models: [{ name: "Model 1", reason: "failed", error: "Internal server error" }] },
      });
    });

    it("names a model by its id when its page can't say", async () => {
      page.READ_MAKERWORLD_TITLE = () => ({ ok: true, data: null });
      refused.set("100", noFile());
      await start([MODEL_A, MODEL_B], "url");
      await step();
      expect(job()!.setAside).toMatchObject([{ name: "MakerWorld 100" }]);
    });

    it("carries on with a model's other profiles past one that fails", async () => {
      refused.set("11", noFile());
      await start([MODEL_A, MODEL_B], "designer");
      for (let i = 0; i < 3; i++) await step();
      expect(importedUrls()).toEqual(["10", "12"].map((id) => profileOf(MODEL_A, id)));
      expect(visited).toEqual([MODEL_B]);
      expect(job()).toMatchObject({ imported: 1, setAside: [{ name: "Model 1", reason: "profiles" }] });
      expect(job()!.failedInRow).toEqual([]);
    });

    it("counts a model whose every profile fails as one failure, and leaves the rest of them after three", async () => {
      page.READ_MAKERWORLD_PROFILES = () => ({ ok: true, data: ["10", "11", "12", "13", "14"] });
      for (const id of ["10", "11", "12", "13", "14"]) refused.set(id, noFile());
      await start([MODEL_A, MODEL_B], "all");
      for (let i = 0; i < 3; i++) await step();
      expect(visited).toEqual([MODEL_B]);
      expect(job()).toMatchObject({ imported: 0, failedInRow: [MODEL_A], setAside: [{ reason: "failed" }] });
    });

    it("stops after three models in a row, handing them and the rest back for sync to find", async () => {
      for (const id of ["2", "3", "4"]) refused.set(id, noFile());
      await start(models, "url");
      for (let i = 0; i < 4; i++) await step();

      expect(job()).toBeUndefined();
      expect(visited.at(-1)).toBe(ORIGIN);
      expect(store.makerworldJobError).toMatchObject({
        message: expect.stringMatching(/^3 models in a row/),
        imported: 1,
      });
      expect(summaries[0]).toMatchObject({ set_aside: { counts: { failed: 3 } }, unreached_ids: ["2", "3", "4", "5"] });
    });

    it("starts counting afresh once a model comes in", async () => {
      for (const id of ["1", "2", "4", "5"]) refused.set(id, noFile());
      await start(models, "url");
      for (const _ of models) await step();
      expect(importedUrls()).toEqual([models[2]]);
      expect(summaries[0]).toMatchObject({ stopped: null, set_aside: { counts: { failed: 4 } } });
    });

    it("doesn't take a model with nothing missing for a sign MakerWorld lets it through", async () => {
      held.add(profileOf(models[1], "10"));
      page.READ_MAKERWORLD_PROFILES = () => ({ ok: true, data: ["10"] });
      refused.set("10", noFile());
      await start(models, "all");
      for (let i = 0; i < 4; i++) await step();
      expect(job()).toBeUndefined();
      expect(summaries[0]).toMatchObject({ unreached_ids: ["1", "3", "4", "5"] });
    });

    it.each([
      ["the daily limit, as the page meets it", null, /daily download limit reached/],
      [
        "the daily limit, as the instance does",
        () => new ImportTaskError("Limit", 429, "MAKERWORLD_DOWNLOAD_LIMIT"),
        /Limit/,
      ],
      ["a rejected sign-in", () => new ImportTaskError("Expired", 400, "MAKERWORLD_AUTH"), /Expired/],
      ["MakerWorld turned off", () => new ApiError("Turned off", 403, "provider_disabled"), /Turned off/],
      ["a proxy that can't reach the instance", () => new ApiError("Bad gateway", 502), /Bad gateway/],
      ["no answer at all", () => new TypeError("Failed to fetch"), /Failed to fetch/],
    ] as const)("still stops at once on %s", async (_what, error, message) => {
      if (error) refused.set("100", error());
      else page.RESOLVE_MAKERWORLD_DOWNLOAD_URL = () => ({ ok: false, error: MAKERWORLD_DOWNLOAD_LIMIT_REPLY });
      await start([MODEL_A, MODEL_B], "url");
      await step();
      expect(job()).toBeUndefined();
      expect(visited).toEqual([ORIGIN]);
      expect(store.makerworldJobError).toMatchObject({ message: expect.stringMatching(message) });
      expect(summaries[0]).toMatchObject({ set_aside: null, unreached_ids: ["100", "200"] });
    });

    it("hands nothing back to sync when the user stops the run", async () => {
      await start([MODEL_A, MODEL_B], "url");
      await abortJob(TAB);
      await settled();
      expect(summaries[0]).toMatchObject({ unreached_ids: [] });
    });

    describe("and an instance that can't be reached", () => {
      it("keeps the summary until it answers, then sends it once", async () => {
        await stopUnreachable();
        await nextPage();
        expect(summaries).toEqual([]);

        summaryError = null;
        await nextPage();
        await nextPage();
        expect(summaries).toEqual([expect.objectContaining({ unreached_ids: ["100", "200"] })]);
      });

      it("keeps it from another account, for the one the run was for", async () => {
        await stopUnreachable();
        summaryError = null;
        store.email = "b@example.test";
        await nextPage();
        expect(summaries).toEqual([]);

        store.email = "a@example.test";
        await nextPage();
        expect(summaries).toHaveLength(1);
      });

      it("takes the account's email in any case", async () => {
        await stopUnreachable();
        summaryError = null;
        store.email = "A@Example.test";
        await nextPage();
        expect(summaries).toHaveLength(1);
      });

      it("sends no more of them once another account signs in", async () => {
        await stopUnreachable();
        visited.length = 0;
        await stopUnreachable();
        summaryError = null;
        duringSummary = () => {
          store.email = "b@example.test";
        };
        await nextPage();
        expect(summaries).toHaveLength(1);
      });

      it("drops it where the instance has no use for it", async () => {
        await stopUnreachable();
        summaryError = new ApiError("Not found", 404);
        await nextPage();
        summaryError = null;
        await nextPage();
        expect(summaries).toEqual([]);
      });
    });
  });

  it("stays stopped when aborted while the library is asked about the model", async () => {
    let letThrough!: () => void;
    libraryGate = new Promise((resolve) => (letThrough = resolve));
    await start([MODEL_A, MODEL_B], "designer");
    const running = step();
    await vi.waitFor(() => expect(libraryAsked).toHaveLength(3));

    await abortJob(TAB);
    letThrough();
    await running;

    expect(job()).toBeUndefined();
    expect(imported).toEqual([]);
    expect(visited).toEqual([ORIGIN]);
  });

  it.each([
    ["a design without print profiles, while its page is asked for them", "designer", "READ_MAKERWORLD_PROFILES", []],
    ["the page's own profile, while the page resolves it", "url", "RESOLVE_MAKERWORLD_DOWNLOAD_URL", null],
    ["a print profile, while the page picks and resolves it", "designer", "RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD", null],
  ] as const)("imports nothing more of %s, once aborted meanwhile", async (_what, scope, waitingOn, answer) => {
    let letThrough!: () => void;
    const gate = new Promise<void>((resolve) => (letThrough = resolve));
    const answering = page[waitingOn];
    page[waitingOn] = async (payload) => {
      await gate;
      return answer === null ? answering(payload) : { ok: true, data: answer };
    };
    await start([MODEL_A, MODEL_B], scope);
    const running = step();
    await vi.waitFor(() => expect(sent.map(({ type }) => type)).toContain(waitingOn));

    await abortJob(TAB);
    letThrough();
    await running;

    expect(imported).toEqual([]);
    expect(job()).toBeUndefined();
    expect(visited).toEqual([ORIGIN]);
  });

  it("leaves a run started afresh in the same tab alone, when an aborted run's step stops waiting", async () => {
    let letThrough!: () => void;
    libraryGate = new Promise((resolve) => (letThrough = resolve));
    await start([MODEL_A, MODEL_B], "designer");
    const running = step();
    await vi.waitFor(() => expect(libraryAsked).toHaveLength(3));

    await abortJob(TAB);
    visited.length = 0;
    await start([MODEL_A, MODEL_B], "designer");
    const fresh = job();
    letThrough();
    await running;

    expect(job()).toEqual(fresh);
    expect(imported).toEqual([]);
  });
});
