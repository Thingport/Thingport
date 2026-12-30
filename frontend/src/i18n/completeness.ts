// Kept free of Vite's own imports: vite.config.js runs it at build time (translatedPercents).

const PLURAL = /_(zero|one|two|few|many|other)$/;
// Whole numbers up to 999 and the powers of ten, as `npm run i18n:check` counts: Spanish and French take `many` only
// for 1,000,000 and the like, and a fraction-only form (Lithuanian `many`) isn't asked for.
const SAMPLES = [...Array.from({ length: 1000 }, (_, n) => n), ...Array.from({ length: 10 }, (_, k) => 10 ** (k + 3))];

function leaves(node: unknown, prefix = "", into = new Set<string>()): Set<string> {
  if (node && typeof node === "object")
    for (const [key, value] of Object.entries(node)) leaves(value, prefix ? `${prefix}.${key}` : key, into);
  else into.add(prefix);
  return into;
}

function pluralForms(code: string): string[] {
  const rules = new Intl.PluralRules(code);
  return [...new Set(SAMPLES.map((n) => rules.select(n)))];
}

/**
 * How much of `english` a language's `own` messages translate, 0 to 100, rounded down so only a complete one says 100.
 * A counted word is there once it has every form the language's whole numbers take; a plain English key some
 * languages count (they give it plural forms instead) is there with either.
 */
export function completeness(english: unknown, own: unknown, code: string): number {
  const englishKeys = leaves(english);
  const plurals = new Set([...englishKeys].filter((key) => PLURAL.test(key)).map((key) => key.replace(PLURAL, "")));
  const plain = [...englishKeys].filter((key) => !PLURAL.test(key));
  const ownKeys = leaves(own);
  const ownPlurals = new Set([...ownKeys].filter((key) => PLURAL.test(key)).map((key) => key.replace(PLURAL, "")));
  const forms = pluralForms(code);
  let found = 0;
  for (const key of plain) if (ownKeys.has(key) || ownPlurals.has(key)) found++;
  for (const base of plurals) if (forms.every((form) => ownKeys.has(`${base}_${form}`))) found++;
  const total = plain.length + plurals.size;
  // Nothing to translate is nothing missing.
  return total ? Math.floor((found / total) * 100) : 100;
}
