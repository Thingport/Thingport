import i18n from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";

import {
  FALLBACK_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  LOCALE_LOADERS,
  type Locale,
  matchLanguage,
  NAMESPACES,
  SUPPORTED_LANGUAGES,
} from "../constants/languages";
import en from "./locales/en.json";

function syncDocumentLanguage(language: string) {
  if (typeof document !== "undefined") document.documentElement.lang = matchLanguage(language);
}

i18n.on("languageChanged", syncDocumentLanguage);

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { [FALLBACK_LANGUAGE]: en },
    ns: NAMESPACES,
    defaultNS: "common",
    fallbackLng: FALLBACK_LANGUAGE,
    supportedLngs: SUPPORTED_LANGUAGES.map((l) => l.code),
    interpolation: { escapeValue: false },
    detection: {
      order: ["localStorage", "navigator"],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
      caches: ["localStorage"],
    },
  });

// `{{word, lowercase}}` lowercases a word put into a sentence, for languages that write it so: German keeps its
// nouns capitalised by leaving the format off.
i18n.services.formatter?.add("lowercase", (value: unknown, lng: string | undefined) =>
  String(value).toLocaleLowerCase(lng),
);

const loaded = new Map<string, Promise<void>>();

/** Fetches a language's words and hands them to i18next, once. A failed fetch is forgotten, so it can be tried again. */
function loadLanguage(language: string): Promise<void> {
  const code = matchLanguage(language);
  const load = LOCALE_LOADERS[code];
  if (!load) return Promise.resolve();
  const started = loaded.get(code);
  if (started) return started;
  const loading = load().then((locale: Locale) => {
    for (const ns of NAMESPACES) if (locale[ns]) i18n.addResourceBundle(code, ns, locale[ns]);
  });
  loaded.set(code, loading);
  loading.catch(() => loaded.delete(code));
  return loading;
}

/** How long the app stays blank for its language. */
const OPENS_WITHIN_MS = 5000;

// What's on screen, which isn't i18n.language while that one's words are missing.
const syncShownLanguage = () => syncDocumentLanguage(i18n.resolvedLanguage ?? FALLBACK_LANGUAGE);

const opening = loadLanguage(i18n.language)
  // i18next settled on English while the words were missing (resolvedLanguage), and only looks again when told to.
  .then(async () => {
    await i18n.changeLanguage(i18n.language);
  })
  .catch((err: unknown) => {
    console.error("The language didn't load", err);
    syncShownLanguage();
  });

/** Settled once the language this browser opens in is here. One that can't be fetched leaves the app in English, and a
 *  slow one opens it in English and changes it on arrival. */
export const languageReady: Promise<void> = Promise.race([
  opening,
  new Promise<void>((resolve) => {
    setTimeout(() => {
      syncShownLanguage();
      resolve();
    }, OPENS_WITHIN_MS);
  }),
]);

let latestChange = 0;

/** Changes the UI's language, keeping the present one on screen until the new one is here. Rejects, changing nothing,
 *  when it can't be fetched. Of two changes at once, the later one wins. Use this, never `i18n.changeLanguage`, which
 *  would show English for a language not fetched yet. */
export async function changeLanguage(code: string): Promise<void> {
  const change = ++latestChange;
  try {
    await loadLanguage(code);
  } catch (err) {
    if (change !== latestChange) return;
    throw err;
  }
  if (change === latestChange) await i18n.changeLanguage(code);
}

export default i18n;
