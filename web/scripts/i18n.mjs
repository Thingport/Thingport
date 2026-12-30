#!/usr/bin/env node
// Compares the translations in src/i18n/ with the English site in dist/ (`npm run build` first).
//
//   npm run i18n                        what each language lacks, and what the site no longer says
//   npm run i18n lt                     the same for one, with each text it lacks as JSON to fill in, by file
//   npm run i18n lt -- --add new.json   first adds the translations in new.json: that JSON, filled in
//   npm run i18n lt -- --tidy           removes what the site no longer says, and puts the rest in the site's order
//   npm run i18n -- --check             fails if a page is mostly in English and isn't listed as that
//
// Build with SHOW_FUTURE_POSTS=true to have blog posts dated in the future in it too.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isTranslated, LANGUAGES, TRANSLATIONS_DIR } from "../src/lib/languages.mjs";
import { lookupIn, NAMES, problemWith, samePlurals, shapeOf, textsOf } from "../src/lib/translate.mjs";
import { translationFiles } from "../src/lib/translations.mjs";

/** A picture's size, such as 440x280: the same in every language. */
const PIXELS = /^\d+x\d+$/;

const DIST = "dist";
if (!existsSync(join(DIST, "index.html"))) throw new Error("No English site in dist/: run `npm run build` first");

/** The file each part of the site has, by how its routes start. The first that fits is it. */
const FILES = Object.entries({
  404: "common",
  "features/": "features",
  "docs/install/": "getting-started",
  "docs/guides/one-container/": "getting-started",
  "docs/guides/reverse-proxy/": "getting-started",
  "docs/providers/": "docs-providers",
  "docs/features/": "docs-features",
  "docs/guides/": "docs-guides",
  "docs/grab/": "docs-apps",
  "docs/bridge/": "docs-apps",
  "docs/": "docs-developers",
  "blog/": "blog",
  "community/": "community",
  "merch/": "community",
});
/** The file a page's texts go in. What's in more than one of these, as the menus are, goes in common.json. */
const fileOf = (/** @type {string} */ route) => {
  if (route === "") return "home.json";
  if (route === "docs/") return "getting-started.json";
  return `${FILES.find(([start]) => route.startsWith(start))?.[1] ?? "common"}.json`;
};

/** @type {Map<string, string>} each text and its file, in the order the site has them */
const texts = new Map();
/** @type {Map<string, string[]>} each page's own texts, without the menus around them */
const pages = new Map();
// A heading that's only code is in the page's contents without its code element.
const code = new Set();
for (const file of readdirSync(DIST, { recursive: true, encoding: "utf8" }).sort()) {
  if (!file.endsWith(".html")) continue;
  const html = readFileSync(join(DIST, file), "utf8");
  if (html.includes('http-equiv="refresh"')) continue; // a page that moved
  for (const [, heading] of html.matchAll(/<h[1-6][^>]*><code[^>]*>([^<]*)<\/code><\/h/g)) code.add(heading);
  const route = file.replace(/(^|\/)index\.html$/, "$1");
  // A page listed as English only counts too, so its translations can be added before it's taken off the list.
  const own = textsOf(html).filter((text) => !NAMES.has(text) && !code.has(text) && !PIXELS.test(text));
  if (isTranslated(route)) {
    const around = new Set(textsOf(html, { content: false }));
    pages.set(
      route,
      own.filter((text) => !around.has(text)),
    );
  }
  for (const text of own) {
    const home = fileOf(route);
    texts.set(text, (texts.get(text) ?? home) === home ? home : "common.json");
  }
}
const byShape = new Map([...texts].reverse().map(([text, file]) => [shapeOf(text), { text, file }]));

/** @param {string} language @param {Record<string, Record<string, string>>} files */
const write = (language, files) => {
  for (const [file, known] of Object.entries(files))
    writeFileSync(join(TRANSLATIONS_DIR, language, file), `${JSON.stringify(known, null, 2)}\n`);
};

const args = process.argv.slice(2);
if (args.includes("--tidy")) {
  const hidden = readdirSync("src/content/blog", { encoding: "utf8" })
    .filter(
      (file) => /\.mdx?$/.test(file) && !/^draft: true/m.test(readFileSync(join("src/content/blog", file), "utf8")),
    )
    .map((file) => file.replace(/\.mdx?$/, ""))
    .filter((id) => !existsSync(join(DIST, "blog", id, "index.html")));
  if (hidden.length)
    throw new Error(`Not in dist/, so their translations would go: ${hidden}. Build with SHOW_FUTURE_POSTS=true first`);
}
let unlisted = false;
const adding = args.includes("--add") ? args.splice(args.indexOf("--add"), 2)[1] : undefined;
const one = args.find((arg) => !arg.startsWith("--"));
if (adding && !one) throw new Error("--add needs a language");

for (const { code: language, tag } of LANGUAGES) {
  if (language === "en" || (one && language !== one)) continue;
  const files = translationFiles(language);
  if (adding) {
    // As printed for filling in, by file, or without the files.
    const added = Object.entries(JSON.parse(readFileSync(adding, "utf8"))).flatMap(([key, value]) =>
      typeof value === "object" ? Object.entries(value) : [[key, value]],
    );
    for (const [text, translation] of added) {
      const problem = byShape.has(shapeOf(text)) ? problemWith(text, translation) : "isn't on the site";
      if (problem) console.error(`Left out: "${text}" ${problem}`);
      else {
        // It takes the place of one that had other numbers, but not of another plural form.
        const replaces = (/** @type {string} */ known) =>
          known === text || (!texts.has(known) && shapeOf(known) === shapeOf(text) && samePlurals(known, text, tag));
        for (const known of Object.values(files))
          for (const key of Object.keys(known).filter(replaces)) delete known[key];
        (files[byShape.get(shapeOf(text))?.file ?? "common.json"] ??= {})[text] = translation;
      }
    }
    write(language, files);
  }
  const known = Object.assign({}, ...Object.values(files));
  // By shape, as they're looked up: one whose numbers have changed since is still in use.
  const unused = Object.keys(known).filter((text) => !byShape.has(shapeOf(text)));
  if (args.includes("--tidy")) {
    /** @type {Record<string, Record<string, string>>} */
    const tidy = Object.fromEntries(Object.keys(files).map((file) => [file, {}]));
    const order = [...byShape.keys()].reverse();
    const at = new Map(order.map((shape, i) => [shape, i]));
    const kept = Object.keys(known).filter((text) => at.has(shapeOf(text)));
    kept.sort((a, b) => /** @type {number} */ (at.get(shapeOf(a))) - /** @type {number} */ (at.get(shapeOf(b))));
    for (const text of kept) (tidy[byShape.get(shapeOf(text))?.file ?? "common.json"] ??= {})[text] = known[text];
    write(language, tidy);
  }

  const lookup = lookupIn(known, tag);
  const lacks = (/** @type {string} */ text) => lookup(text) === undefined;
  /** @type {Record<string, Record<string, string>>} */
  const missing = {};
  const shapes = new Set();
  for (const [text, file] of texts) {
    // A page's title follows from its heading.
    const isTitle = text.endsWith(" · Thingport") && texts.has(text.replace(" · Thingport", ""));
    if (!lacks(text) || shapes.has(shapeOf(text)) || isTitle) continue;
    shapes.add(shapeOf(text));
    (missing[file] ??= {})[text] = "";
  }
  const count = shapes.size;
  console.error(`${language}: lacks ${count} of ${texts.size} texts, ${unused.length} no longer used`);
  const english = [...pages].filter(([, own]) => own.filter(lacks).length > own.length / 2);
  if (english.length) {
    unlisted = true;
    console.error(`Mostly in English (translate them, or list them in ENGLISH_ONLY, src/lib/languages.mjs):`);
    for (const [route] of english) console.error(`  ${route}`);
  }
  if (one) console.log(JSON.stringify(missing, null, 2));
}
if (unlisted && args.includes("--check")) process.exitCode = 1;
