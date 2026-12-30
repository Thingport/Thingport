// The translations of one language, from src/i18n/<code>/: a file per part of the site, each English text and its
// translation. Starlight's own words are in src/content/i18n/ instead, as it looks for them there.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEnglish, LANGUAGE, TRANSLATIONS_DIR } from "./languages.mjs";
import { lookupIn } from "./translate.mjs";

/** @param {string} code @returns {Record<string, Record<string, string>>} by file name */
export function translationFiles(code) {
  const dir = join(TRANSLATIONS_DIR, code);
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => [file, JSON.parse(readFileSync(join(dir, file), "utf8"))]),
  );
}

/** @param {string} code @returns {Record<string, string>} */
export const translationsOf = (code) => Object.assign({}, ...Object.values(translationFiles(code)));

/**
 * A function that gives a text in this build's language, or in English if it isn't translated. For what isn't a page,
 * as pages are translated whole (middleware.ts).
 * @returns {(text: string) => string}
 */
export const translator = () => {
  if (isEnglish) return (text) => text;
  const lookup = lookupIn(translationsOf(LANGUAGE.code));
  return (text) => lookup(text) ?? text;
};
