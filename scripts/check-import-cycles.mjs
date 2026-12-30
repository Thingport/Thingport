// Files that import each other in a loop can only be loaded in one order, so moving an import can leave one of them
// half made. `npm run cycles:check` fails on a loop that isn't in import-cycles.json, on a file joining one that is, and
// on one that shrank or came apart, until it's written down smaller. Imports of types alone, and `await import()`, don't
// count.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const KNOWN = path.join(root, "scripts/import-cycles.json");
const IMPORT = /^(?:import|export)\s+(?!type\b)(?:([^;"']*?)\s+from\s+)?["'](\.[^"']+)["']/gm;

function sourcesIn(dir) {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name))
    .map((name) => path.join(dir, name));
}

const onlyTypes = (names) =>
  /^\{[^}]*\}$/.test(names) &&
  names
    .slice(1, -1)
    .split(",")
    .map((name) => name.trim())
    .every((name) => !name || name.startsWith("type "));

function importsOf(file, sources) {
  const found = [];
  for (const [, names, from] of fs.readFileSync(file, "utf8").matchAll(IMPORT)) {
    if (names && onlyTypes(names.trim())) continue;
    const base = path.resolve(path.dirname(file), from);
    const target = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end).find((f) => sources.has(f));
    if (target) found.push(target);
  }
  return found;
}

/** The groups of files that can all reach each other (Tarjan's strongly connected components). */
function loopsIn(dir) {
  const files = sourcesIn(dir);
  const sources = new Set(files);
  const seen = new Map();
  const lowest = new Map();
  const stack = [];
  const loops = [];
  const visit = (file) => {
    seen.set(file, seen.size);
    lowest.set(file, seen.get(file));
    stack.push(file);
    for (const next of importsOf(file, sources)) {
      if (!seen.has(next)) visit(next);
      if (stack.includes(next)) lowest.set(file, Math.min(lowest.get(file), lowest.get(next)));
    }
    if (lowest.get(file) !== seen.get(file)) return;
    const loop = stack.splice(stack.indexOf(file));
    if (loop.length > 1) loops.push(loop.map((f) => path.relative(root, f).replaceAll(path.sep, "/")).toSorted());
  };
  for (const file of files) if (!seen.has(file)) visit(file);
  return loops;
}

const loops = ["backend/src", "frontend/src"]
  .flatMap((dir) => loopsIn(path.join(root, dir)))
  .toSorted((a, b) => a[0].localeCompare(b[0]));

if (process.argv.includes("--write")) {
  fs.writeFileSync(KNOWN, `${JSON.stringify(loops, null, 2)}\n`);
} else {
  const known = JSON.parse(fs.readFileSync(KNOWN, "utf8"));
  const problems = [];
  for (const loop of loops) {
    const before = known.find((group) => loop.some((file) => group.includes(file))) ?? [];
    const joined = loop.filter((file) => !before.includes(file));
    if (joined.length) problems.push(`These now import each other in a loop: ${joined.join(", ")} (with ${loop[0]})`);
  }
  for (const group of known) {
    if (loops.some((loop) => group.every((file) => loop.includes(file)))) continue;
    problems.push(`This loop is smaller now, so write that down with \`npm run cycles:write\`: ${group.join(", ")}`);
  }
  if (problems.length) {
    console.error(problems.join("\n"));
    console.error("Import the part both need from a file of its own, or with `import type` when only types are used.");
    process.exit(1);
  }
}
