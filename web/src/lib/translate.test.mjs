import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { TRANSLATIONS_DIR } from "./languages.mjs";
import { lookupIn, problemWith, textsOf, translatePage } from "./translate.mjs";
import { translationFiles } from "./translations.mjs";

/** The body of a page translated with a catalogue. */
const body = (html, catalogue, options) =>
  translatePage(`<!doctype html><html><head></head><body>${html}</body></html>`, lookupIn(catalogue), options)
    .replace(/^.*<body>/s, "")
    .replace(/<\/body>.*$/s, "");

test("a sentence is one piece, with its links and icons numbered", () => {
  assert.deepEqual(textsOf('<p>Read <a href="/x">the <b>guide</b></a> first, <svg><path/></svg> then go.</p>'), [
    "Read <1>the <2>guide</2></1> first, <3/> then go.",
  ]);
});

test("a translation moves the links and keeps where they go", () => {
  assert.equal(
    body('<p>Read <a href="/x">the guide</a> first.</p>', {
      "Read <1>the guide</1> first.": "<1>Gidą</1> skaityk pirma.",
    }),
    '<p><a href="/x">Gidą</a> skaityk pirma.</p>',
  );
});

test("elements side by side without words between them are pieces of their own, icons at the ends left out", () => {
  assert.deepEqual(textsOf("<nav><a>Docs</a> <a>Blog</a></nav><a>Demo <svg></svg></a>"), ["Docs", "Blog", "Demo"]);
  assert.equal(body("<a>Demo <svg></svg></a>", { Demo: "Bandymas" }), "<a>Bandymas <svg></svg></a>");
});

test("code stays as it is, and code blocks aren't text", () => {
  const html = "<p>Run <code>docker compose up</code> now</p><pre>echo hello</pre>";
  assert.equal(
    body(html, { "Run <1>docker compose up</1> now": "Dabar paleisk <1>kažką</1>", "echo hello": "ne" }),
    "<p>Dabar paleisk <code>docker compose up</code></p><pre>echo hello</pre>",
  );
});

test("a text without a translation, or with one that lost a link, stays English", () => {
  const html = '<p>Read <a href="/x">it</a></p>';
  assert.equal(body(html, {}), html);
  assert.equal(body(html, { "Read <1>it</1>": "Skaityk" }), html);
});

test("a heading's link is labelled with the translated heading", () => {
  const html =
    '<div class="sl-heading-wrapper"><h2>Back up</h2><a class="sl-anchor-link" href="#x"><span>Skyrius „Back up“</span></a></div>';
  assert.deepEqual(textsOf(html), ["Back up"]);
  assert.match(body(html, { "Back up": "Kopija" }), /<h2>Kopija<\/h2>.*Skyrius „Kopija“/);
});

test("a number that changed takes the translation it had", () => {
  assert.equal(
    body("<p>22 sites, 22 lists and 3 apps</p>", { "21 sites, 21 lists and 5 apps": "5 programos, 21 svetainė" }),
    "<p>3 programos, 22 svetainė</p>",
  );
  assert.equal(body("<p>1 of 2</p>", { "3 of 3": "3 iš 3" }), "<p>1 of 2</p>");
});

test("a number that changed leaves the text in English if the translation writes it another way", () => {
  const known = { "20 MB and 2,000 keys": "20 MB ir 2 000 raktų" };
  assert.equal(lookupIn(known, "lt")("50 MB and 5,000 keys"), undefined);
  assert.equal(lookupIn(known, "lt")("50 MB and 2,000 keys"), "50 MB ir 2 000 raktų");
});

test("a number that changed takes a translation with the plural form it needs", () => {
  const known = { "22 sites": "22 сайта", "25 sites": "25 сайтов", "0 stars": "звёзд: 0", "20 MB": "20 MB" };
  const find = lookupIn(known, "ru");
  assert.equal(find("24 sites"), "24 сайта");
  assert.equal(find("36 sites"), "36 сайтов");
  assert.equal(find("31 sites"), undefined);
  assert.equal(find("378 stars"), "звёзд: 378");
  assert.equal(find("21 MB"), "21 MB");
  const sizes = lookupIn({ "0.9 MB": "0,9 МБ", "Version 1.9": "Версия 1.9" }, "ru");
  assert.equal(sizes("1.05 MB"), "1,05 МБ");
  assert.equal(sizes("1,050 MB"), undefined);
  assert.equal(sizes("Version 1.10"), "Версия 1.10");
  assert.equal(lookupIn({ "Picture 1 of 3": "Снимок 1 из 3" }, "ru")("Picture 2 of 4"), "Снимок 2 из 4");
});

test("alt texts, labels and a script's words are translated", () => {
  assert.equal(
    body('<img alt="A cat"><button aria-label="Close" data-t-open="Open"></button>', {
      "A cat": "Katė",
      Close: "Uždaryti",
      Open: "Atidaryti",
    }),
    '<img alt="Katė"><button aria-label="Uždaryti" data-t-open="Atidaryti"></button>',
  );
});

test("a page's title is its heading's translation", () => {
  assert.equal(lookupIn({ Tags: "Žymos" })("Tags · Thingport"), "Žymos · Thingport");
  assert.equal(lookupIn({})("Tags · Thingport"), undefined);
});

test("a date, which is in the page's language already, is left alone and out of the text", () => {
  const html = "<p>On <time>30 December 2026</time> by us</p>";
  assert.deepEqual(textsOf(html), ["On <1/> by us"]);
  assert.match(body(html, { "On <1/> by us": "Mūsų, <1/>" }), /Mūsų, <time>30 December 2026<\/time>/);
});

test("a page that isn't translated keeps its text in English and its menus not", () => {
  const html = '<nav>Docs</nav><main id="main"><p>Docs</p><p data-translated>Docs</p></main>';
  assert.equal(
    body(html, { Docs: "Dokumentacija" }, { content: false }),
    '<nav>Dokumentacija</nav><main id="main" lang="en"><p>Docs</p><p data-translated="" lang="en">Dokumentacija</p></main>',
  );
});

test("text marked untranslated is left alone and marked as English", () => {
  assert.equal(
    body("<p data-untranslated>Docs</p>", { Docs: "Dokumentacija" }),
    '<p data-untranslated="" lang="en">Docs</p>',
  );
  const html = "<p>Made by <b data-untranslated>Docs <i>Inc</i></b> here</p>";
  assert.deepEqual(textsOf(html), ["Made by <1/> here"]);
  assert.equal(
    body(html, { "Made by <1/> here": "Čia sukūrė <1/>", Docs: "Dokumentacija" }),
    '<p>Čia sukūrė <b data-untranslated="" lang="en">Docs <i>Inc</i></b></p>',
  );
});

test("a picture in a link inside a sentence has its alt text translated", () => {
  assert.equal(
    body('<p>See <a href="/x"><img alt="A cat"></a> here</p>', { "A cat": "Katė", "See <1/> here": "Čia <1/>" }),
    '<p>Čia <a href="/x"><img alt="Katė"></a></p>',
  );
  assert.equal(
    body('<p>See <svg aria-label="A cat"></svg> here</p>', { "A cat": "Katė", "See <1/> here": "Čia <1/>" }),
    '<p>Čia <svg aria-label="Katė"></svg></p>',
  );
});

test("structured data is translated where it's prose", () => {
  const html = '<script type="application/ld+json">{"@type":"Thing","name":"Docs","description":"Docs"}</script>';
  assert.match(body(html, { Docs: "Dokumentacija" }), /"name":"Docs","description":"Dokumentacija"/);
  const crumb = '<script type="application/ld+json">{"@type":"ListItem","name":"Docs"}</script>';
  assert.match(body(crumb, { Docs: "Dokumentacija" }), /"name":"Dokumentacija"/);
});

for (const code of readdirSync(TRANSLATIONS_DIR).filter((name) => !name.endsWith(".json"))) {
  test(`${code}: every translation fits its English, and is in one file only`, () => {
    const seen = new Map();
    const problems = [];
    for (const [file, texts] of Object.entries(translationFiles(code))) {
      for (const [source, translation] of Object.entries(texts)) {
        const problem = seen.has(source) ? `is in ${seen.get(source)} too` : problemWith(source, translation);
        if (problem) problems.push(`${file}: "${source}" ${problem}`);
        seen.set(source, file);
      }
    }
    assert.deepEqual(problems, []);
  });
}
