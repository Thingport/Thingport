import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { completeness } from "./src/i18n/completeness.ts";

const LOCALES_DIR = fileURLToPath(new URL("./src/i18n/locales/", import.meta.url));

/** `virtual:translated-percents`: how much of English each language has, so the app needn't fetch them all to say so. */
export function translatedPercents() {
  const name = "virtual:translated-percents";
  const resolved = `\0${name}`;
  return {
    name: "translated-percents",
    resolveId: (id) => (id === name ? resolved : undefined),
    load(id) {
      if (id !== resolved) return undefined;
      const read = (file) => JSON.parse(readFileSync(path.join(LOCALES_DIR, file), "utf8"));
      const english = read("en.json");
      const percents = {};
      for (const file of readdirSync(LOCALES_DIR).filter((entry) => entry.endsWith(".json"))) {
        const code = file.slice(0, -".json".length);
        percents[code] = completeness(english, read(file), code);
      }
      return `export default ${JSON.stringify(percents)}`;
    },
  };
}

// Text, and the engines. Pictures and woff files are compressed already.
const COMPRESSIBLE = /\.(css|js|json|scad|svg|ttf|wasm)$/;
const WORTH_COMPRESSING_BYTES = 1024;

/** Writes a `.gz` beside each built file under assets/, which nginx sends as it is (gzip_static in nginx.conf), so a small
 *  server doesn't compress the same files again for every visit. */
export function compressedAssets() {
  return {
    name: "compressed-assets",
    apply: "build",
    writeBundle({ dir }, bundle) {
      for (const file of Object.keys(bundle)) {
        if (!file.startsWith("assets/") || !COMPRESSIBLE.test(file)) continue;
        const bytes = readFileSync(path.join(dir, file));
        if (bytes.length >= WORTH_COMPRESSING_BYTES)
          writeFileSync(path.join(dir, `${file}.gz`), gzipSync(bytes, { level: 9 }));
      }
    },
  };
}
