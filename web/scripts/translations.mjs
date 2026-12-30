#!/usr/bin/env node
// Builds the site in every language but English, one after another (builds share Astro's cache), each into its dist-*/.
//
//   npm run build:translations             build them all
//   npm run build:translations lt          only that one
//   npm run build:translations -- --deploy and put each on Cloudflare, as a Worker that only serves its files
//
// The first deploy of a language makes its subdomain too, DNS record and certificate included, in place of any record
// that name has already. It needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANGUAGES, originOf } from "../src/lib/languages.mjs";

const WRANGLER = "wrangler@4.177.0";

const args = process.argv.slice(2);
const deploying = args.includes("--deploy");
const only = args.find((arg) => !arg.startsWith("--"));
const languages = LANGUAGES.filter(({ code }) => code !== "en" && (!only || code === only));
if (!languages.length) throw new Error(only ? `No translations in src/i18n/${only}/` : "No translations in src/i18n/");

/** @param {string} command @param {string[]} params @param {Record<string, string>} [env] */
const run = (command, params, env) => {
  const { status, error } = spawnSync(command, params, { stdio: "inherit", env: { ...process.env, ...env } });
  if (error) throw error;
  return status === 0;
};

// The build runs without the token, which only the deploy needs.
const buildEnv = Object.fromEntries(
  Object.keys(process.env).flatMap((k) => (k.startsWith("CLOUDFLARE_") ? [[k, ""]] : [])),
);

// Cloudflare has browsers ask again for every file. Those named by their content never change.
const HEADERS = `/_astro/*
  Cache-Control: public, max-age=31536000, immutable
/*
  Strict-Transport-Security: max-age=31556952
`;

/** @param {string} code */
const configOf = (code) => {
  const dir = join(process.cwd(), ".wrangler");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${code}.json`);
  const config = {
    name: `thingport-site-${code}`,
    compatibility_date: "2026-12-01",
    // Its subdomain is its only address: a second one would be a copy to search engines.
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: new URL(originOf(code)).hostname, custom_domain: true }],
    // Addresses as on GitHub Pages: /docs goes to /docs/, and what isn't there gets the site's own 404 page.
    assets: {
      directory: `../dist-${code}`,
      html_handling: "force-trailing-slash",
      not_found_handling: "404-page",
    },
  };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(process.cwd(), `dist-${code}`, "_headers"), HEADERS);
  return file;
};

// One that fails doesn't hold up the rest.
const failed = languages.filter(
  ({ code }) =>
    !run("npm", ["run", "build"], { ...buildEnv, SITE_LANG: code }) ||
    (deploying && !run("npx", ["--yes", WRANGLER, "deploy", "--config", configOf(code)])),
);
if (failed.length) {
  console.error(`Failed: ${failed.map(({ code }) => code).join(", ")}`);
  process.exit(1);
}
