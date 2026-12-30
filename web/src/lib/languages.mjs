// The site's languages. Each is a build of its own (SITE_LANG), at its own address: English on www, the others on a
// subdomain. Plain Node, as astro.config.mjs and scripts/i18n.mjs read this too.
import { existsSync } from "node:fs";
import { join } from "node:path";

const DOMAIN = "thingport.net";

/**
 * Every language Thingport itself has, English first, then by their own names. `tag` is the language as HTML and search
 * engines write it, `offer` what the bar over the page says to a visitor whose browser prefers it (LanguageOffer.astro),
 * and `only` what a page that isn't translated says over its English (NotTranslated.astro).
 */
const ALL = [
  {
    code: "en",
    tag: "en",
    locale: "en_US",
    name: "English",
    flag: "US",
    offer: ["This page is also in English.", "Read it in English", "Close"],
  },
  {
    code: "be",
    tag: "be",
    locale: "be_BY",
    name: "Беларуская",
    flag: "BY",
    offer: ["Гэтая старонка ёсць і па-беларуску.", "Чытаць па-беларуску", "Закрыць"],
    only: ["Гэтая старонка пакуль толькі па-англійску.", "Адкрыць на англійскім сайце"],
  },
  {
    code: "de",
    tag: "de",
    locale: "de_DE",
    name: "Deutsch",
    flag: "DE",
    offer: ["Diese Seite gibt es auch auf Deutsch.", "Auf Deutsch lesen", "Schließen"],
    only: ["Diese Seite gibt es bisher nur auf Englisch.", "Auf der englischen Website öffnen"],
  },
  {
    code: "es",
    tag: "es",
    locale: "es_ES",
    name: "Español",
    flag: "ES",
    offer: ["Esta página también está en español.", "Leer en español", "Cerrar"],
    only: ["Esta página está por ahora solo en inglés.", "Abrir en el sitio en inglés"],
  },
  {
    code: "fr",
    tag: "fr",
    locale: "fr_FR",
    name: "Français",
    flag: "FR",
    offer: ["Cette page existe aussi en français.", "Lire en français", "Fermer"],
    only: ["Cette page n’existe pour l’instant qu’en anglais.", "L’ouvrir sur le site en anglais"],
  },
  {
    code: "lt",
    tag: "lt",
    locale: "lt_LT",
    name: "Lietuvių",
    flag: "LT",
    offer: ["Šis puslapis yra ir lietuviškai.", "Skaityti lietuviškai", "Uždaryti"],
    only: ["Šis puslapis kol kas tik anglų kalba.", "Atverti angliškoje svetainėje"],
  },
  {
    code: "ru",
    tag: "ru",
    locale: "ru_RU",
    name: "Русский",
    flag: "RU",
    offer: ["Эта страница есть и на русском.", "Читать на русском", "Закрыть"],
    only: ["Эта страница пока только на английском.", "Открыть на английском сайте"],
  },
  {
    code: "uk",
    tag: "uk",
    locale: "uk_UA",
    name: "Українська",
    flag: "UA",
    offer: ["Ця сторінка є й українською.", "Читати українською", "Закрити"],
    only: ["Ця сторінка поки що лише англійською.", "Відкрити на англійському сайті"],
  },
  {
    code: "zh",
    tag: "zh-CN",
    locale: "zh_CN",
    name: "简体中文",
    flag: "CN",
    offer: ["本页面也有简体中文版。", "阅读中文版", "关闭"],
    only: ["本页面目前只有英文版。", "在英文网站打开"],
  },
];

/** Where the translations are: a folder per language, so adding one adds the language. From web/, where Astro runs. */
export const TRANSLATIONS_DIR = join(process.cwd(), "src/i18n");

/**
 * The languages the site is in. SITE_LANGUAGES="en lt" has it offer only those: the deploy leaves out the ones whose
 * site isn't up (.github/workflows/web-pages.yml).
 */
const offered = process.env.SITE_LANGUAGES?.split(" ");
export const LANGUAGES = ALL.filter(
  ({ code }) => code === "en" || ((!offered || offered.includes(code)) && existsSync(join(TRANSLATIONS_DIR, code))),
);

const wanted = process.env.SITE_LANG || "en";
const current = LANGUAGES.find(({ code }) => code === wanted);
if (!current) throw new Error(`SITE_LANG=${wanted}: no translations in src/i18n/${wanted}/`);

/** The language of this build. */
export const LANGUAGE = current;
export const isEnglish = LANGUAGE.code === "en";

/** @param {string} code */
export const originOf = (code) => `https://${code === "en" ? "www" : code}.${DOMAIN}`;

/**
 * Pages that aren't translated yet, as routes without the leading slash, such as a new blog post ("blog/<id>/"). On the
 * other languages' sites, one of these has its menus translated and its text in English, says so (NotTranslated.astro),
 * and names the English page as the original to search engines. `npm run i18n -- --check`, which CI runs, fails on a
 * page that belongs here and isn't.
 * @type {Set<string>}
 */
const ENGLISH_ONLY = new Set([]);

/** @param {string} route a page's route, without the base path or a leading slash */
export const isTranslated = (route) => !ENGLISH_ONLY.has(route);

/** The route of a URL's path, for isTranslated(). @param {string} pathname @param {string} base */
export const routeOf = (pathname, base) => pathname.slice(base.replace(/\/?$/, "/").length);
