import type { Locale } from "../constants/languages";

/** Every language's words at once, keyed by code. For tests only: the app fetches the one it shows. */
export const LOCALES: Record<string, Locale> = Object.fromEntries(
  Object.entries(import.meta.glob<Locale>("./locales/*.json", { eager: true, import: "default" })).map(
    ([path, locale]) => [path.slice(path.lastIndexOf("/") + 1, -".json".length), locale],
  ),
);
