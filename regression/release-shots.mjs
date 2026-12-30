#!/usr/bin/env node
// Captures the What's new pictures for a release from a running instance with a populated library, cropped to the
// thing each one is about and written as WebP into release-notes/screenshots/, named after the version:
//
//   THINGPORT_PASSWORD='…' npm --prefix regression run release-shots -- --url https://thingport.example \
//     --email me@example.com --channel chrome --model <id> --share-model <id> --joined-authors <id>,<id>
//
// Options, also settable as env vars:
//   --url                 THINGPORT_URL              instance to capture (required)
//   --email               THINGPORT_EMAIL            admin account to sign in with (required)
//   --password            THINGPORT_PASSWORD
//   --model               SCREENSHOT_PUBLISH_MODEL   a model of your own, for publishing and as one kept three times
//   --share-model         SCREENSHOT_SHARE_MODEL     a model of your own to show a share link of, default --model
//   --joined-authors      SCREENSHOT_JOINED_AUTHORS  ids of one author's pages on several sites, comma-separated
//   --channel             SCREENSHOT_CHANNEL         a browser on this machine in place of Playwright's: chrome
//   --host-rules          SCREENSHOT_HOST_RULES      Chromium --host-resolver-rules, for names this machine can't resolve
//   --no-blur                                        leave addresses unblurred, on a demo instance of made-up handles
//   --version             RELEASE_SHOTS_VERSION      names the files, default the version the notes name
//   --theme               RELEASE_SHOTS_THEME        light (the default) or dark
//   --only                RELEASE_SHOTS_ONLY         comma-separated shot names, e.g. open-adapted,storage
//   --out                 RELEASE_SHOTS_OUT          output folder, default release-notes/screenshots
//   --decor               RELEASE_SHOTS_DECOR        a seasonal decoration drawn into each picture: winter (shot-decor.mjs)
//   --headed                                         show the browser
//
// Shots needing something the instance doesn't have, such as an author on two sites, are skipped with a line saying so,
// and the rest still run. Nothing in the library is changed: dialogs and menus are only opened, and what a shot needs
// that the instance may not have -- backups, a share link, duplicates, joined authors -- is answered in the browser.
// Email addresses are blurred. The theme and layouts are answered in the browser, so the account's own aren't changed.
//
// Thingport Grab's own pictures aren't covered: they come from `npm --prefix extension run screenshots`, which loads
// the built extension into a visible browser. Convert the ones you want with `sharp` as this script does.
//
// The file a shot writes is what a release-notes item then names in its `images`, e.g.
//
//   { "src": "screenshots/1.7.0-storage.webp", "caption": "Administration → Storage: what takes the disk, by kind" }
//
// so a shot added here wants an item in release-notes/latest-release-notes.json to put it in, and the other way
// round: an item naming a picture nothing captures leaves a gap in What's new. Earlier releases' shots are in this
// file's git history.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { browserSettings, stubBackups, stubDuplicates, stubJoinedAuthors, stubShareLink } from "./shot-stubs.mjs";
import { DECORS, decorate } from "./shot-decor.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Only the backend has sharp, and one script isn't worth a dependency of its own here.
let sharp;
try {
  sharp = require(path.join(here, "../backend/node_modules/sharp"));
} catch {
  console.error("Needs the backend's sharp: run `npm --prefix backend install` first.");
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    email: { type: "string" },
    password: { type: "string" },
    model: { type: "string" },
    "share-model": { type: "string" },
    "joined-authors": { type: "string" },
    channel: { type: "string" },
    "host-rules": { type: "string" },
    "no-blur": { type: "boolean", default: false },
    version: { type: "string" },
    theme: { type: "string" },
    only: { type: "string" },
    out: { type: "string" },
    decor: { type: "string" },
    headed: { type: "boolean", default: false },
  },
});

const list = (value) =>
  (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const baseUrl = (args.url || process.env.THINGPORT_URL || "").replace(/\/+$/, "");
const email = args.email || process.env.THINGPORT_EMAIL;
const password = args.password || process.env.THINGPORT_PASSWORD;
const model = args.model || process.env.SCREENSHOT_PUBLISH_MODEL;
const shareModel = args["share-model"] || process.env.SCREENSHOT_SHARE_MODEL || model;
const joinedAuthors = list(args["joined-authors"] || process.env.SCREENSHOT_JOINED_AUTHORS);
const channel = args.channel || process.env.SCREENSHOT_CHANNEL;
const hostRules = args["host-rules"] || process.env.SCREENSHOT_HOST_RULES;
const theme = args.theme || process.env.RELEASE_SHOTS_THEME || "light";
const only = list(args.only || process.env.RELEASE_SHOTS_ONLY);
const decor = args.decor || process.env.RELEASE_SHOTS_DECOR;
const outDir = path.resolve(
  args.out || process.env.RELEASE_SHOTS_OUT || path.join(here, "../release-notes/screenshots"),
);

if (!baseUrl || !email || !password) {
  console.error("Needs --url, --email and THINGPORT_PASSWORD (or --password). See the header of this file.");
  process.exit(1);
}
if (decor && !DECORS.includes(decor)) {
  console.error(`--decor is one of: ${DECORS.join(", ")}`);
  process.exit(1);
}

/** A shot's picture, resized and written as WebP, with the run's decoration drawn in. */
async function writeShot(input, file) {
  const resized = await sharp(input).resize({ width: MAX_WIDTH, withoutEnlargement: true }).toBuffer();
  const picture = decor ? await decorate(sharp, resized, decor, path.basename(file)) : sharp(resized);
  await picture.webp({ quality: 85 }).toFile(file);
}

// Wider than the README's shots: a cut-out of one panel wants room around it, not a phone-shaped column.
const VIEWPORT = { width: 1500, height: 940 };
// What a crop leaves around the thing it is about, so nothing sits hard against the edge.
const PAD = 16;
// Captured at 2x for sharpness, then down to this: What's new shows a dozen of these, and the earlier releases'
// run 30-60 kB apiece rather than the quarter of a megabyte a full-size retina crop costs.
const MAX_WIDTH = 1600;

/** Waits for the page's requests and every visible image, so no shot has half-loaded cards. */
async function settle(page, extraMs = 700) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page
    .waitForFunction(() => [...document.images].every((img) => img.complete), null, { timeout: 15000 })
    .catch(() => console.warn("  some images were still loading"));
  await page.waitForTimeout(extraMs);
}

async function open(page, url) {
  await page.goto(url);
  // It floats over whatever is under it, and lands in a shot that had to scroll to reach its subject.
  await page.addStyleTag({ content: '[aria-label="Back to top"] { visibility: hidden !important; }' });
  await settle(page, 0);
}

/** The box a locator covers, padded and held inside the viewport, for `clip`. */
async function clipOf(page, locator, pad = PAD) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("nothing to crop to");
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  return {
    x,
    y,
    width: Math.min(VIEWPORT.width - x, box.width + pad * 2),
    height: Math.min(VIEWPORT.height - y, box.height + pad * 2),
  };
}

/** Everything right of the sidebar, top bar included: the page without the navigation it's always shown with. */
async function mainClip(page) {
  const main = await page.locator("main").first().boundingBox();
  if (!main) throw new Error("no main area to crop to");
  return { x: main.x, y: 0, width: VIEWPORT.width - main.x, height: VIEWPORT.height };
}

// No address, the account's own included, should end up in a published screenshot.
async function blurEmails(page) {
  await page.evaluate(() => {
    const email = /[^\s@]+@[^\s@]+\.[^\s@]+/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (email.test(node.textContent ?? "") && node.parentElement) node.parentElement.style.filter = "blur(5px)";
    }
    for (const input of document.querySelectorAll("input, textarea")) {
      if (email.test(input.value)) input.style.filter = "blur(5px)";
    }
  });
}

const SHOTS = [
  {
    name: "backups",
    run: async (page, { api }) => {
      await stubBackups(page, api);
      await open(page, "/admin-backups");
      await page.getByText("Made by hand").first().waitFor();
      await settle(page);
      // The page is narrower than the window: down to the last backup, without the room beside it.
      const main = await mainClip(page);
      const automatic = await page
        .getByText("Automatic backups")
        .first()
        .locator("xpath=ancestor::*[contains(@class, 'MuiPaper-root')][1]")
        .boundingBox();
      const last = await page.getByRole("button", { name: "Restore", exact: true }).last().boundingBox();
      const top = automatic.y - PAD;
      return {
        clip: {
          x: main.x,
          y: top,
          width: automatic.x + automatic.width + PAD - main.x,
          height: Math.min(VIEWPORT.height, last.y + last.height + PAD * 2) - top,
        },
      };
    },
  },
  {
    name: "share-link",
    run: async (page, { api }) => {
      if (!shareModel) return { skip: "no --share-model" };
      await stubShareLink(page, api, shareModel);
      await open(page, `/models/${encodeURIComponent(shareModel)}`);
      await page.getByRole("button", { name: "More actions" }).first().click();
      await page.getByRole("menuitem", { name: "Share link…" }).click();
      const dialog = page.getByRole("dialog", { name: "Share link" });
      await dialog.getByLabel("Link address").waitFor();
      await settle(page);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "shared-page",
    run: async (page, { api }) => {
      if (!shareModel) return { skip: "no --share-model" };
      await open(page, await stubShareLink(page, api, shareModel));
      const card = page.locator("main .MuiPaper-root").first();
      await card.getByText(/^Download all/).waitFor();
      await settle(page);
      const box = await card.boundingBox();
      return { clip: { x: box.x - 140, y: 0, width: box.width + 280, height: VIEWPORT.height } };
    },
  },
  {
    name: "duplicates",
    run: async (page, { api }) => {
      if (!model) return { skip: "no --model" };
      await stubDuplicates(page, api, model);
      await open(page, `/models/${encodeURIComponent(model)}`);
      const badge = page.getByRole("button", { name: /^You have this model/ });
      await badge.waitFor();
      // The message that points at the badge would cover the dialog's buttons.
      const toast = page.locator(".MuiSnackbar-root");
      await toast.getByRole("button", { name: "Close" }).click();
      await toast.waitFor({ state: "detached" });
      await badge.click();
      const dialog = page.getByRole("dialog", { name: "Merge duplicates" });
      await dialog.waitFor();
      await settle(page);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "publish",
    run: async (page) => {
      if (!model) return { skip: "no --model" };
      await open(page, `/models/${encodeURIComponent(model)}`);
      await page.getByRole("button", { name: "More actions" }).first().click();
      await page.getByRole("menuitem", { name: "Publish to…" }).click();
      await page.getByRole("menuitem", { name: "Several sites…" }).click();
      const dialog = page.getByRole("dialog", { name: "Publish to several sites" });
      await dialog.getByLabel(/^Title/).waitFor({ timeout: 60000 });
      // Four of the fourteen ticked. Only the form changes, and nothing is sent.
      const unticked = ["MyMiniFactory", "Snapmaker Space", "MakerOnline", "Creality Cloud", "NexPrint", "Cults3D"];
      for (const site of [...unticked, "eufyMake", "QIDI Maker", "VoxelShare", "Redpah"]) {
        await dialog.getByRole("button", { name: site, exact: true }).click();
      }
      await page.evaluate(() => document.activeElement?.blur());
      await settle(page);
      return { clip: await clipOf(page, dialog) };
    },
  },
  {
    name: "author-sites",
    run: async (page) => {
      if (joinedAuthors.length < 2) return { skip: "no --joined-authors" };
      await stubJoinedAuthors(page, joinedAuthors);
      await open(page, `/authors/${encodeURIComponent(joinedAuthors[0])}`);
      await page
        .getByRole("button", { name: /, \d+ models?$/ })
        .nth(1)
        .waitFor();
      await settle(page);
      // Down to the end of the author's details, the longest part of the page.
      const main = await mainClip(page);
      const link = await page.locator("main a[target=_blank]").last().boundingBox();
      return { clip: { ...main, height: Math.min(main.height, link.y + link.height + PAD * 3) } };
    },
  },
  {
    name: "ai-descriptions",
    run: async (page) => {
      await page.setViewportSize({ width: VIEWPORT.width, height: 1300 });
      await open(page, "/admin-ai");
      await page.getByRole("button", { name: "Improved descriptions settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Improved descriptions" });
      // Into German, with English left alone. Nothing is saved: that takes the dialog's Save.
      await dialog.getByLabel("Translate to").click();
      await page.getByRole("option", { name: /Deutsch/ }).click();
      await dialog.getByRole("button", { name: /English/, pressed: false }).click();
      await settle(page);
      const box = await dialog.boundingBox();
      return { clip: { x: box.x - PAD, y: box.y - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2 } };
    },
  },
];

// The notes being written are what the pictures are for, so the version they name is the one to name files after.
const notesFile = path.join(here, "../release-notes/latest-release-notes.json");
const version =
  args.version ||
  process.env.RELEASE_SHOTS_VERSION ||
  (() => {
    try {
      return JSON.parse(fs.readFileSync(notesFile, "utf8")).version;
    } catch {
      return null;
    }
  })();
if (!version) {
  console.error(`Couldn't read a version from ${notesFile}; pass --version.`);
  process.exit(1);
}
const wanted = SHOTS.filter((shot) => !only.length || only.includes(shot.name));
if (only.length && !wanted.length) {
  console.error(`No shot is named ${only.join(", ")}. Shots: ${SHOTS.map((shot) => shot.name).join(", ")}.`);
  process.exit(1);
}

const browser = await chromium.launch({
  headless: !args.headed,
  channel,
  args: hostRules ? [`--host-resolver-rules=${hostRules}`] : [],
});

/** A signed-in browser context of its own, in the run's theme. */
async function signIn(accountEmail, accountPassword) {
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    locale: "en-US",
    // Self-hosted instances often run on a self-signed certificate.
    ignoreHTTPSErrors: true,
  });
  await context.addInitScript(() => {
    localStorage.setItem("thingport_language", "en");
    localStorage.setItem("thingport_sidebar_collapsed", "false");
    // A library that has lost files greets every visit with a dialog, seconds after the page loads, and an open
    // dialog takes everything behind it out of the accessibility tree -- so no shot could find what it came for.
    localStorage.setItem("thingport.missingFiles.dismissedAt", "999999");
  });
  // Answered in the browser: nothing is saved on the account, so runs can go side by side.
  await browserSettings(context, { theme, "categories-view": "categories", "print-profiles-view": "picker" });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByLabel("Email").fill(accountEmail);
  await page.getByLabel(/^Password/).fill(accountPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Not a button on the page: an instance with broken models greets you with a dialog, and a dialog hides
  // everything behind it from role queries. The session landing is what says the sign-in worked.
  await page.waitForFunction(() => !!localStorage.getItem("thingport_auth_token"), null, { timeout: 30000 });
  const token = await page.evaluate(() => localStorage.getItem("thingport_auth_token"));
  if (!token) throw new Error(`Signed in as ${accountEmail}, but couldn't read the session from the page`);

  /** Through the browser context, so a self-signed certificate is accepted the same way. */
  const api = async (method, url, body) => {
    const res = await context.request.fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      data: body,
    });
    if (!res.ok()) throw new Error(`${method} ${url}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await page.emulateMedia({ colorScheme: theme });
  const user = JSON.parse((await page.evaluate(() => localStorage.getItem("thingport_auth_user"))) || "{}");
  const displayName = user.display_name || user.displayName;
  // Shots open the user menu by it, and an empty name would match every button.
  if (!displayName) throw new Error(`Signed in as ${accountEmail}, but couldn't read its display name from the page`);
  return { page, api, displayName };
}

let admin;
try {
  admin = await signIn(email, password);
  fs.mkdirSync(outDir, { recursive: true });

  for (const shot of wanted) {
    process.stdout.write(`${shot.name}... `);
    try {
      const file = path.join(outDir, `${version}-${shot.name}.webp`);
      if (shot.from) {
        // A tool's own screenshot: already the picture its window is best shown by.
        await writeShot(path.join(here, "..", shot.from), file);
        console.log(`${(fs.statSync(file).size / 1024).toFixed(0)} kB, from ${shot.from}`);
        continue;
      }
      await admin.page.setViewportSize(VIEWPORT);
      const result = await shot.run(admin.page, { api: admin.api, displayName: admin.displayName });
      if (result?.skip) {
        console.log(`skipped, ${result.skip}`);
        continue;
      }
      const page = result?.page ?? admin.page;
      // Off the page, so no tooltip shows up under the pointer, unless the tooltip is what the shot is about.
      if (result?.mouse !== false) {
        const size = page.viewportSize() ?? VIEWPORT;
        await page.mouse.move(size.width - 1, size.height - 1);
      }
      await settle(page, 300);
      if (!args["no-blur"]) await blurEmails(page);
      const png = await page.screenshot(result?.clip ? { clip: result.clip } : {});
      await writeShot(png, file);
      console.log(`${(fs.statSync(file).size / 1024).toFixed(0)} kB`);
    } catch (err) {
      console.log(`failed: ${err.message}`);
    } finally {
      // Twice: a dialog can open over another one.
      await admin.page.keyboard.press("Escape").catch(() => undefined);
      await admin.page.keyboard.press("Escape").catch(() => undefined);
      await admin.page.unrouteAll({ behavior: "ignoreErrors" });
    }
  }
  console.log(`Saved to ${outDir}`);
} finally {
  await browser.close();
}
