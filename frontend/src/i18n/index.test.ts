import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "../constants/languages";

type Deferred = { resolve: (locale: Locale) => void; reject: (err: Error) => void };

/** The app's i18n as it starts, with each language's file answered by hand: `answer("lt")` is its latest request. */
async function start() {
  vi.resetModules();
  const languages = await import("../constants/languages");
  const asked: Record<string, Deferred[]> = {};
  for (const code of Object.keys(languages.LOCALE_LOADERS)) {
    languages.LOCALE_LOADERS[code] = () =>
      new Promise((resolve, reject) => {
        (asked[code] ??= []).push({ resolve, reject });
      });
  }
  const { default: i18n, changeLanguage, languageReady } = await import("./index");
  return { i18n, changeLanguage, languageReady, asked, answer: (code: string) => asked[code].at(-1)! };
}

const words = (retry: string): Locale => ({ common: { retry } });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("languageReady", () => {
  it("opens in the browser's language, which is then the one the language picker shows", async () => {
    vi.stubGlobal("navigator", { languages: ["lt"] });
    const { i18n, languageReady, answer } = await start();
    answer("lt").resolve(words("Dar kartą"));
    await languageReady;
    expect(i18n.t("common:retry")).toBe("Dar kartą");
    expect(i18n.resolvedLanguage).toBe("lt");
  });

  it("opens in English when that language can't be fetched", async () => {
    vi.stubGlobal("navigator", { languages: ["lt"] });
    const page = { documentElement: { lang: "" } };
    vi.stubGlobal("document", page);
    const { i18n, languageReady, answer } = await start();
    answer("lt").reject(new Error("gone"));
    await languageReady;
    expect(i18n.t("common:retry")).toBe("Retry");
    expect(i18n.resolvedLanguage).toBe("en");
    // For a screen reader's voice: what the words are in, not what was asked for.
    expect(page.documentElement.lang).toBe("en");
  });

  it("opens in English when that language is slow, and changes to it on arrival", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { languages: ["lt"] });
    const page = { documentElement: { lang: "" } };
    vi.stubGlobal("document", page);
    const { i18n, languageReady, answer } = await start();
    await vi.advanceTimersByTimeAsync(5000);
    await languageReady;
    expect(i18n.t("common:retry")).toBe("Retry");
    expect(page.documentElement.lang).toBe("en");
    answer("lt").resolve(words("Dar kartą"));
    await vi.advanceTimersByTimeAsync(0);
    expect(i18n.t("common:retry")).toBe("Dar kartą");
    expect(page.documentElement.lang).toBe("lt");
  });
});

describe("changeLanguage", () => {
  it("keeps the present language until the new one's words are here, then fetches it no more", async () => {
    const { i18n, changeLanguage, asked, answer } = await start();
    await changeLanguage("en");
    const change = changeLanguage("lt");
    await Promise.resolve();
    expect(i18n.t("common:retry")).toBe("Retry");
    expect(i18n.language).toBe("en");
    answer("lt").resolve(words("Dar kartą"));
    await change;
    expect(i18n.t("common:retry")).toBe("Dar kartą");
    // What the language is missing is in English.
    expect(i18n.t("common:close")).toBe("Close");
    await changeLanguage("en");
    await changeLanguage("lt");
    expect(asked.lt).toHaveLength(1);
  });

  it("changes nothing when the words can't be fetched, and can be tried again", async () => {
    const { i18n, changeLanguage, answer } = await start();
    await changeLanguage("en");
    const failed = changeLanguage("de");
    answer("de").reject(new Error("gone"));
    await expect(failed).rejects.toThrow("gone");
    expect(i18n.language).toBe("en");
    const again = changeLanguage("de");
    answer("de").resolve(words("Noch einmal"));
    await again;
    expect(i18n.t("common:retry")).toBe("Noch einmal");
  });

  it("stays on the present language when it's picked again while another is on its way", async () => {
    const { i18n, changeLanguage, answer } = await start();
    await changeLanguage("en");
    const change = changeLanguage("de");
    await changeLanguage("en");
    answer("de").resolve(words("Noch einmal"));
    await change;
    expect(i18n.language).toBe("en");
  });

  it("ends on the later of two picks, whichever arrives first", async () => {
    const { i18n, changeLanguage, answer } = await start();
    await changeLanguage("en");
    const first = changeLanguage("fr");
    const second = changeLanguage("lt");
    answer("lt").resolve(words("Dar kartą"));
    await second;
    answer("fr").resolve(words("Encore"));
    await first;
    expect(i18n.language).toBe("lt");
  });
});
