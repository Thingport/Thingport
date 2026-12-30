// Translates a finished page. The pages, and the Markdown the docs are made from, stay in English only: this goes over
// their HTML and swaps each piece of text for its translation in src/i18n/<language>/*.json, which is keyed by the
// English. A piece without one stays English, so a change to a page never breaks its translations, it only leaves that
// piece to be translated again (`npm run i18n`).
//
// A piece is a run of text with the inline elements in it, numbered in order: `Read <a href="…">the guide</a> first`
// is "Read <1>the guide</1> first". A translation can move them about, but has each exactly once.
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { LANGUAGE, LANGUAGES } from "./languages.mjs";
import { PROVIDER_NAMES, SITE_NAME } from "./site.mjs";
import names from "../i18n/names.json" with { type: "json" };

/** @typedef {import("hast").Element} Element */
/** @typedef {import("hast").ElementContent} Child */
/** @typedef {(text: string) => string | undefined} Lookup */

const INLINE = new Set(
  "a abbr b bdi bdo cite code data dfn em i img kbd mark q s samp small span strong sub sup svg time u var wbr".split(
    " ",
  ),
);
/** Never text to translate. A date is written in the site's language already (formatDate). */
const SKIPPED = new Set("script style pre template svg noscript iframe textarea time".split(" "));
/** Kept as in the English, whatever a translation has in their place. */
const VERBATIM = new Set(["code", "kbd", "samp"]);
const ATTRIBUTES = ["alt", "title", "ariaLabel", "placeholder"];
const META = new Set([
  "description",
  "og:title",
  "og:description",
  "og:image:alt",
  "twitter:title",
  "twitter:description",
]);
/** The JSON-LD fields that are prose. */
const PROSE = new Set(["description", "headline", "featureList"]);

/** After a page's name in its title. */
const TITLE_END = ` · ${SITE_NAME}`;

const LETTER = /\p{L}/u;
const MARK = /<(\/?)(\d+)(\/?)>/g;
const NUMBER_OR_MARK = /<\/?\d+\/?>|\d+(?:[.,]\d+)*/g;

const squeeze = (/** @type {string} */ text) => text.replace(/\s+/g, " ");

/** @param {any} node @param {string} name */
const hasClass = (node, name) => Array.isArray(node?.properties?.className) && node.properties.className.includes(name);

/** @param {any} node */
const isHeadingWithLink = (node) =>
  hasClass(node, "sl-heading-wrapper") &&
  hasClass(node.children.filter((/** @type {any} */ child) => child.type === "element")[1], "sl-anchor-link");

/** @param {any} node @returns {string} */
const textOf = (node) =>
  node.type === "text" ? node.value : SKIPPED.has(node.tagName) ? "" : (node.children ?? []).map(textOf).join("");

/** @param {any} node */
const isMarked = (node) => "dataUntranslated" in (node.properties ?? {});

/** @param {any} node @returns {boolean} */
const isInline = (node) =>
  node.type === "text" ||
  node.tagName === "svg" ||
  (node.type === "element" && INLINE.has(node.tagName) && node.children.every(isInline));

/**
 * A run of nodes as the text its translation is kept under, and the elements its numbers stand for. One without words,
 * or marked data-untranslated, is a number alone.
 * @param {any[]} run
 */
function toSource(run) {
  /** @type {Element[]} */
  const elements = [];
  /** @param {any} node @returns {string} */
  const write = (node) => {
    if (node.type === "text") return node.value;
    const number = elements.push(node);
    return LETTER.test(textOf(node)) && !isMarked(node)
      ? `<${number}>${node.children.map(write).join("")}</${number}>`
      : `<${number}/>`;
  };
  return { source: squeeze(run.map(write).join("")).trim(), elements };
}

/**
 * A translation as nodes, or null if it doesn't have each of the English's elements exactly once.
 * @param {string} translation
 * @param {Element[]} elements
 */
function toNodes(translation, elements) {
  /** @type {Child[]} */
  const root = [];
  /** @type {{ number: number; children: Child[] }[]} */
  const open = [{ number: 0, children: root }];
  const seen = new Set();
  let from = 0;
  const text = (/** @type {number} */ to) => {
    if (to > from) open.at(-1)?.children.push({ type: "text", value: translation.slice(from, to) });
  };
  for (const match of translation.matchAll(MARK)) {
    text(match.index);
    from = match.index + match[0].length;
    const number = Number(match[2]);
    if (match[1]) {
      if (open.pop()?.number !== number || !open.length) return null;
      continue;
    }
    const element = elements[number - 1];
    if (!element || seen.has(number)) return null;
    seen.add(number);
    // One written empty is an icon or a picture, put back as it was, with whatever is in it.
    const whole = Boolean(match[3]) || VERBATIM.has(element.tagName);
    /** @type {Child[]} */
    const children = [];
    open.at(-1)?.children.push({ ...element, children: whole ? element.children : children });
    if (!match[3]) open.push({ number, children });
  }
  text(translation.length);
  if (open.length !== 1) return null;
  // An element inside one that's put back whole isn't written again.
  const inside = (/** @type {any} */ element) =>
    elements.some((other, i) => seen.has(i + 1) && other !== element && contains(other, element));
  return elements.every((element, i) => seen.has(i + 1) || inside(element)) ? root : null;
}

/** @param {any} parent @param {any} node @returns {boolean} */
const contains = (parent, node) =>
  (parent.children ?? []).some((/** @type {any} */ child) => child === node || contains(child, node));

/**
 * What's wrong with a translation, or null if it fits its English: the same numbered elements, each once and closed.
 * @param {string} source
 * @param {string} translation
 */
export function problemWith(source, translation) {
  if (!translation.trim()) return "is empty";
  const count = Math.max(0, ...[...source.matchAll(MARK)].map((match) => Number(match[2])));
  const elements = Array.from({ length: count }, () => ({
    type: "element",
    tagName: "i",
    properties: {},
    children: [],
  }));
  return toNodes(translation, /** @type {any} */ (elements)) ? null : "doesn't have the English's <1>…</1> once each";
}

const DECIMAL = /^\d+\.\d+$/;

/** A text with its numbers left out, which is what makes two of them the same but for those. @param {string} text */
export const shapeOf = (text) => text.replace(NUMBER_OR_MARK, (match) => (match.startsWith("<") ? match : "#"));
/** @param {string} text */
const numbersIn = (text) => (text.match(NUMBER_OR_MARK) ?? []).filter((match) => !match.startsWith("<"));

/** @param {string} tag @returns {(number: string) => string} the plural form a number takes, such as "few" */
const pluralsOf = (tag) => {
  const rules = new Intl.PluralRules(tag);
  return (number) => rules.select(Number(number.replaceAll(",", "")));
};

/** Whether two texts of one shape have numbers that take the same plural forms in a language. */
export const samePlurals = (/** @type {string} */ a, /** @type {string} */ b, /** @type {string} */ tag) => {
  const pluralOf = pluralsOf(tag);
  const others = numbersIn(b);
  return numbersIn(a).every((number, i) => pluralOf(number) === pluralOf(others[i]));
};

/** Whether a number in a text has a word after it to agree with, which a unit of measure or the "of" of "1 of 3" isn't. */
const hasWordAfter = (/** @type {string} */ text, /** @type {string} */ number) =>
  new RegExp(`(?<![\\d.,])${RegExp.escape(number)}\\s?(?:<\\d+>)?(?!(?:[KMGT]B|mm|px|of)\\b)\\p{L}`, "u").test(text);

/**
 * Finds translations in a catalogue. A text that differs from a known one only in its numbers, as a count of sites or
 * stars does over time, takes that one's translation with the new numbers, if they fit in it: it must have the old
 * ones as the English writes them, or with a decimal comma, and before a word they must take the same plural form. A page's title takes its
 * heading's.
 * @param {Record<string, string>} catalogue
 * @param {string} [tag] the catalogue's language
 * @returns {Lookup}
 */
export function lookupIn(catalogue, tag = LANGUAGE.tag) {
  const byShape = Map.groupBy(Object.keys(catalogue), shapeOf);
  const pluralOf = pluralsOf(tag);
  /** @param {string} known @param {string[]} are */
  const renumbered = (known, are) => {
    const were = numbersIn(known);
    const translation = catalogue[known];
    const has = new Set(numbersIn(translation));
    /** @type {Map<string, string>} */
    const put = new Map();
    const fits = were.every((number, i) => {
      // Two that were alike can't be told apart in the translation once they differ.
      if (are[were.indexOf(number)] !== are[i]) return false;
      if (number === are[i]) return true;
      // "0.9 MB" is "0,9 MB" in most of the languages.
      const comma = !has.has(number) && DECIMAL.test(number) && DECIMAL.test(are[i]);
      const [was, is] = comma ? [number.replace(".", ","), are[i].replace(".", ",")] : [number, are[i]];
      put.set(was, is);
      const agrees = hasWordAfter(known, number) && hasWordAfter(translation, was);
      return has.has(was) && (!agrees || pluralOf(number) === pluralOf(are[i]));
    });
    if (fits) return translation.replace(NUMBER_OR_MARK, (match) => put.get(match) ?? match);
  };
  /** @type {Lookup} */
  const find = (text) => {
    if (Object.hasOwn(catalogue, text)) return catalogue[text];
    for (const known of byShape.get(shapeOf(text)) ?? []) {
      const translation = renumbered(known, numbersIn(text));
      if (translation) return translation;
    }
    const name = text.endsWith(TITLE_END) ? find(text.slice(0, -TITLE_END.length)) : undefined;
    return name && name + TITLE_END;
  };
  return find;
}

/** The elements that hold a page's own text: a docs page's title and Markdown, what's marked data-content,
 *  or a site page's <main>. */
const isContent = (/** @type {Element} */ node) =>
  node.properties.id === "_top" ||
  "dataContent" in node.properties ||
  (node.tagName === "main" && node.properties.id === "main") ||
  hasClass(node, "sl-markdown-content");

/**
 * Goes over a page's pieces of text, replacing those `lookup` has a translation for. An element with
 * data-untranslated, and all in it, is left alone and marked as English.
 * @param {string} html
 * @param {Lookup} lookup
 * @param {{ content?: boolean }} options `content: false` leaves the page's own text in English, translating only
 *   what's around it and anything in it marked data-translated
 */
export function translatePage(html, lookup, { content = true } = {}) {
  const tree = fromHtml(html);

  /** @param {any} node */
  const attributes = (node) => {
    for (const name of Object.keys(node.properties)) {
      const value = node.properties[name];
      // data-t-*: words a script puts on the page.
      if (typeof value !== "string" || !(ATTRIBUTES.includes(name) || /^dataT[A-Z]/.test(name))) continue;
      if (LETTER.test(value)) node.properties[name] = lookup(squeeze(value).trim()) ?? value;
    }
  };

  /** @param {any} node */
  const jsonLd = (node) => {
    /** @param {any} value @param {boolean} prose @returns {any} */
    const walk = (value, prose) => {
      if (typeof value === "string") return prose ? (lookup(value) ?? value) : value;
      if (Array.isArray(value)) return value.map((item) => walk(item, prose));
      if (!value || typeof value !== "object") return value;
      // A breadcrumb's name is a page's title. Elsewhere a name is a product's or a person's.
      const isProse = (/** @type {string} */ key) =>
        PROSE.has(key) || (key === "name" && value["@type"] === "ListItem");
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item, isProse(key))]));
    };
    node.children = [
      { type: "text", value: JSON.stringify(walk(JSON.parse(textOf({ children: node.children })), false)) },
    ];
  };

  /** @param {any} node */
  const visit = (node) => {
    if (node.type === "element") {
      const { tagName, properties } = node;
      // Starlight's contents of the page: the list only, not its "On this page".
      if (!content && /^(mobile-)?starlight-toc$/.test(tagName)) return toc(node);
      if (tagName === "meta") {
        const wantsIt = content && META.has(String(properties.name ?? properties.property));
        if (wantsIt) properties.content = lookup(String(properties.content)) ?? properties.content;
        return;
      }
      if (tagName === "script" && properties.type === "application/ld+json" && content) return jsonLd(node);
      if (SKIPPED.has(tagName) || (tagName === "title" && !content)) return;
      if (isMarked(node) || (!content && isContent(node))) {
        properties.lang = "en";
        return translatedIslands(node);
      }
      attributes(node);
      if (VERBATIM.has(tagName)) return;
    }
    if (isHeadingWithLink(node)) return heading(node);
    if (node.children) node.children = runs(node.children);
  };

  /**
   * A docs heading and the link to it, whose label repeats the heading (`Section titled “…”`, which Starlight has in
   * every language): the heading is translated, and its words put in the label.
   * @param {any} node
   */
  const heading = (node) => {
    const [title, link] = node.children.filter((/** @type {any} */ child) => child.type === "element");
    const before = textOf(title).trim();
    visit(title);
    const relabel = (/** @type {any} */ inner) => {
      if (inner.type === "text") inner.value = inner.value.replace(before, () => textOf(title).trim());
      else if (inner.tagName !== "svg") inner.children?.forEach(relabel);
    };
    relabel(link);
  };

  /** @param {any} node */
  const toc = (node) => {
    for (const child of node.children) {
      if (child.tagName === "ul") child.properties.lang = "en";
      else if (child.children?.some(isInline)) visit(child);
      else if (child.children) toc(child);
    }
  };

  /** @param {any} node */
  const translatedIslands = (node) => {
    for (const child of node.children ?? []) {
      if ("dataTranslated" in (child.properties ?? {})) {
        child.properties.lang = LANGUAGE.tag;
        visit(child);
      } else translatedIslands(child);
    }
  };

  /** @param {any[]} children */
  const runs = (children) => {
    /** @type {any[]} */
    const done = [];
    /** @type {any[]} */
    let run = [];
    const finish = () => {
      done.push(...translateRun(run));
      run = [];
    };
    for (const child of children) {
      if (child.type === "comment") continue;
      if (isInline(child)) run.push(child);
      else {
        finish();
        visit(child);
        done.push(child);
      }
    }
    finish();
    return done;
  };

  /** @param {any[]} run */
  const translateRun = (run) => {
    // Icons and spaces at either end aren't part of the piece, so "Docs" is the same with an arrow after it.
    const says = run.map((node) => (node.type === "text" ? /\S/ : LETTER).test(textOf(node)));
    const start = says.indexOf(true);
    const end = says.lastIndexOf(true) + 1;
    const piece = run.slice(start, end);
    if (start === -1 || !piece.some((node) => node.type === "text" && LETTER.test(node.value))) {
      for (const node of run) visit(node);
      return run;
    }
    const { source, elements } = toSource(piece);
    for (const node of [...run.slice(0, start), ...elements, ...run.slice(end)]) {
      if (!node.properties) continue;
      if (isMarked(node)) visit(node);
      else {
        attributes(node);
        // One that's a number alone keeps what's in it, such as a picture in a link.
        if (!LETTER.test(textOf(node)) && !SKIPPED.has(node.tagName)) node.children.forEach(visit);
      }
    }
    const translation = lookup(source);
    const nodes = translation === undefined ? null : toNodes(translation, elements);
    if (!nodes) return run;
    const space = (/** @type {any} */ node, /** @type {RegExp} */ at) =>
      node.type === "text" ? (at.exec(node.value)?.[0] ?? "") : "";
    return [
      ...run.slice(0, start),
      { type: "text", value: space(piece[0], /^\s+/) },
      ...nodes,
      { type: "text", value: space(piece.at(-1), /\s+$/) },
      ...run.slice(end),
    ];
  };

  visit(tree);
  return toHtml(tree, { allowDangerousCharacters: false, characterReferences: { useNamedReferences: true } });
}

/** Texts that are the same in every language: names, and what a reader types or finds in a file. */
export const NAMES = new Set([...PROVIDER_NAMES, ...LANGUAGES.map(({ name }) => name), ...names]);

/** Every piece of text on a page, in order. @param {string} html @param {{ content?: boolean }} [options] */
export function textsOf(html, options) {
  /** @type {Set<string>} */
  const texts = new Set();
  translatePage(
    html,
    (text) => {
      if (LETTER.test(text)) texts.add(text);
      return undefined;
    },
    options,
  );
  return [...texts];
}
