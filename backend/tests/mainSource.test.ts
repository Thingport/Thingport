import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

vi.hoisted(() => {
  process.env.IMPORT_MAKERWORLD_CALL_DELAY_MS = "0";
  process.env.IMPORT_PREVIEW_IMAGE_DELAY_MS = "0";
});
vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

import fs from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { PROVIDERS } from "../src/providers/registry";
import { findLibraryPrints } from "../src/services/collectionSyncService";
import { findImportedExternalIds } from "../src/services/importService";
import { licenseData, licenseFillRunning, licensePending, startLicenseFill } from "../src/services/licenseService";
import { scanMissingFiles } from "../src/services/missingFilesService";
import { copyPrintToLibrary } from "../src/services/modelCopyService";
import { setProviderEnabled } from "../src/services/providerSettingsService";
import { getSocialSettings, setSocialSettings } from "../src/services/settingsService";
import { libraryCopyIds } from "../src/services/socialService";

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const IMPORTED_AT = new Date("2026-11-03T10:00:00.000Z");
const LINKED_AT = new Date("2026-12-01T10:00:00.000Z");

let token: string;
let userId: string;
let otherToken: string;
let otherId: string;
let number = 0;
const asked: string[] = [];
const designs = new Map<string, Record<string, unknown>>();
const auth = (as = token) => ({ Authorization: `Bearer ${as}` });
const nextId = () => String((stamp % 100_000_000) + ++number);

async function register(name: string) {
  const email = `mainsource-${name}-${stamp}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: name, email, password: "password123" });
  return { token: res.body.token as string, id: (await prisma.user.findFirstOrThrow({ where: { email } })).id };
}

async function upload(as = token) {
  const res = await request(app)
    .post("/api/upload")
    .set(auth(as))
    .attach("files", Buffer.from(`solid m${++number}\nendsolid`), `main-${stamp}-${number}.stl`);
  expect(res.status).toBe(200);
  return res.body.prints[0].id as string;
}

/** A model imported from Printables on IMPORTED_AT, by an author under a licence, with a link to its page on
 *  MakerWorld added on LINKED_AT. */
async function imported({ as = token, addedBy = "owner" }: { as?: string; addedBy?: string } = {}) {
  const id = await upload(as);
  const externalId = nextId();
  const design = nextId();
  const author = await prisma.author.create({
    data: {
      id: `printables:a${externalId}`,
      provider: "printables",
      externalId: `a${externalId}`,
      name: `Nora Prints ${externalId}`,
    },
  });
  await prisma.print.update({
    where: { id },
    data: {
      title: "Cable clip",
      notes: "Clips a cable.",
      tags: ["clip"],
      creator: author.name,
      authorId: author.id,
      sourceProvider: "printables",
      sourceExternalId: externalId,
      createdAt: IMPORTED_AT,
      ...licenseData({ id: "CC-BY-4.0", raw: "CC BY" }, "provider", "printables"),
    },
  });
  const link = await prisma.printSiteLink.create({
    data: {
      printId: id,
      provider: "makerworld",
      externalId: design,
      url: `https://makerworld.com/en/models/${design}`,
      addedBy,
      createdAt: LINKED_AT,
    },
  });
  return { id, externalId, design, linkId: link.id, authorId: author.id };
}

const makeMain = (printId: string, linkId: string, as = token) =>
  request(app).post(`/api/print/${printId}/main-source`).set(auth(as)).send({ link_id: linkId });
const takeCredit = (printId: string) => request(app).post(`/api/print/${printId}/main-source/credit`).set(auth());
const row = (id: string) => prisma.print.findUniqueOrThrow({ where: { id }, include: { author: true } });
const linksOf = (printId: string) =>
  prisma.printSiteLink.findMany({ where: { printId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const design = (id: string, overrides: Record<string, unknown> = {}) =>
  designs.set(id, {
    id: Number(id),
    title: "Cable clip, desk edge",
    summary: "<p>Another text.</p>",
    tags: ["desk"],
    coverUrl: "https://makerworld.bblmw.com/cover.jpg",
    designCreator: { uid: 1692606088, name: `Nora_P ${stamp}` },
    license: "BY-NC",
    ...overrides,
  });

describe("changing a model's main source", () => {
  beforeAll(async () => {
    ({ token, id: userId } = await register("owner"));
    ({ token: otherToken, id: otherId } = await register("other"));
    await request(app).patch("/api/settings/makerworld").set(auth()).send({ cookie: "token=test-bearer" });
  });

  beforeEach(() => {
    asked.length = 0;
    designs.clear();
    global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input);
      asked.push(url);
      const id = url.match(/^https:\/\/api\.bambulab\.com\/v1\/design-service\/design\/(\d+)/)?.[1];
      const found = id && designs.get(id);
      return new Response(JSON.stringify(found || {}), {
        status: found ? 200 : 404,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("swaps the link with the source, fetching nothing and keeping every detail", async () => {
    const model = await imported();
    const before = await row(model.id);

    const res = await makeMain(model.id, model.linkId);

    expect(res.status).toBe(200);
    expect(asked).toEqual([]);
    expect(res.body.removed_site_links).toEqual([model.linkId]);
    expect(res.body.print).toMatchObject({
      source_provider: "makerworld",
      source_url: expect.stringContaining(model.design),
      files_provider: "printables",
      title: "Cable clip",
      notes: "Clips a cable.",
      tags: ["clip"],
    });
    expect(res.body.print.site_links).toEqual([
      {
        id: res.body.previous_link_id,
        provider: "printables",
        url: expect.stringContaining(model.externalId),
        added_by: "source",
        created_at: IMPORTED_AT.toISOString(),
      },
    ]);
    const after = await row(model.id);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect([after.authorId, after.creator, after.license]).toEqual([before.authorId, before.creator, before.license]);
    const file = await prisma.printFile.findFirstOrThrow({ where: { printId: model.id, role: "LICENSE" } });
    expect(fs.readFileSync(path.join(STORAGE, file.storagePath), "utf8")).toContain(
      `Source: ${res.body.print.source_url}`,
    );
  });

  it.each(["owner", "publish", "merge"])(
    "switches back to exactly what it was, a link added by %s",
    async (addedBy) => {
      const model = await imported({ addedBy });
      const there = await makeMain(model.id, model.linkId);

      const back = await makeMain(model.id, there.body.previous_link_id);

      expect(back.status).toBe(200);
      expect(await row(model.id)).toMatchObject({
        sourceProvider: "printables",
        sourceExternalId: model.externalId,
        filesProvider: null,
        filesExternalId: null,
        mainSourceLink: null,
      });
      expect(await linksOf(model.id)).toEqual([
        expect.objectContaining({ provider: "makerworld", externalId: model.design, addedBy, createdAt: LINKED_AT }),
      ]);
    },
  );

  it("keeps the files' page through a second change", async () => {
    const model = await imported();
    const third = await prisma.printSiteLink.create({
      data: {
        printId: model.id,
        provider: "thingiverse",
        externalId: "77",
        url: "https://www.thingiverse.com/thing:77",
      },
    });
    await makeMain(model.id, model.linkId);

    const res = await makeMain(model.id, third.id);

    expect(res.body.print).toMatchObject({ source_provider: "thingiverse", files_provider: "printables" });
    expect((await linksOf(model.id)).map((link) => [link.provider, link.addedBy, link.createdAt])).toEqual([
      ["printables", "source", IMPORTED_AT],
      ["makerworld", "owner", LINKED_AT],
    ]);
  });

  it("doesn't say a copy's files came from the main source it was copied with", async () => {
    const model = await imported();
    // As a copy of a model whose main source was changed is stored: both pages, and not how the main one was listed.
    await prisma.print.update({
      where: { id: model.id },
      data: { filesProvider: "thingiverse", filesExternalId: nextId() },
    });

    expect((await makeMain(model.id, model.linkId)).status).toBe(200);

    expect(await linksOf(model.id)).toMatchObject([
      { provider: "printables", externalId: model.externalId, addedBy: "owner" },
    ]);
    expect(await row(model.id)).toMatchObject({ sourceProvider: "makerworld", filesProvider: "thingiverse" });
  });

  it("doesn't say an upload's files came from the page it was linked to", async () => {
    const model = await imported();
    await prisma.log.create({
      data: { userId, action: "model_linked", targetId: model.id, details: {}, createdAt: LINKED_AT },
    });

    const res = await makeMain(model.id, model.linkId);

    expect(res.body.print.site_links).toEqual([
      expect.objectContaining({ provider: "printables", added_by: "owner", created_at: LINKED_AT.toISOString() }),
    ]);
  });

  it("refuses an upload, another user's model and a page another model stands for", async () => {
    const model = await imported();
    expect((await makeMain(model.id, model.linkId, otherToken)).status).toBe(404);

    const own = await upload();
    await request(app)
      .post(`/api/print/${own}/site-links`)
      .set(auth())
      .send({ url: `https://makerworld.com/en/models/${nextId()}` });
    const [ownLink] = await linksOf(own);
    const uploaded = await makeMain(own, ownLink.id);
    expect([uploaded.status, uploaded.body.code]).toEqual([409, "NO_MAIN_SOURCE"]);

    // The page another model has as its source, then as where its files came from.
    const other = await imported();
    const wanted = await prisma.printSiteLink.create({
      data: { printId: model.id, provider: "printables", externalId: other.externalId, url: "https://example.com" },
    });
    const taken = async () => {
      const res = await makeMain(model.id, wanted.id);
      return [res.status, res.body.code];
    };
    expect(await taken()).toEqual([409, "MAIN_SOURCE_TAKEN"]);
    expect((await makeMain(other.id, other.linkId)).status).toBe(200);
    expect(await taken()).toEqual([409, "MAIN_SOURCE_TAKEN"]);
    expect((await row(model.id)).sourceExternalId).toBe(model.externalId);
  });

  it("is found by either page, and brings nothing from its new source", async () => {
    const model = await imported();
    await prisma.plate.updateMany({ where: { printId: model.id }, data: { sourceInstanceId: "111" } });
    await makeMain(model.id, model.linkId);
    const status = (url: string) => request(app).get("/api/import/status").query({ url }).set(auth());

    const files = await status(`https://www.printables.com/model/${model.externalId}`);
    // Its missing details come from its main source, which isn't this page's site.
    expect(files.body).toMatchObject({
      already_imported: true,
      print_id: model.id,
      imported_profile_ids: ["111"],
      source_provider: "makerworld",
    });
    expect(files.body).not.toHaveProperty("takes_profiles");
    // Its profiles aren't this page's: none is said to be missing.
    const main = await status(`https://makerworld.com/en/models/${model.design}#profileId-222`);
    expect(main.body).toMatchObject({
      already_imported: true,
      print_id: model.id,
      state: "imported",
      gaps: ["category", "images"],
      imported_profile_ids: [],
      takes_profiles: false,
    });
    expect(await findImportedExternalIds(userId, "makerworld", [model.design])).toEqual(new Set([model.design]));
    expect(await findImportedExternalIds(userId, "printables", [model.externalId])).toEqual(
      new Set([model.externalId]),
    );
    expect(await findLibraryPrints(userId, "printables", [model.externalId])).toEqual(
      new Map([[model.externalId, model.id]]),
    );
    const plates = await prisma.plate.count({ where: { printId: model.id } });
    const again = await request(app)
      .post("/api/import")
      .set(auth())
      .send({ url: `https://makerworld.com/en/models/${model.design}#profileId-222` });
    expect(again.status).toBe(200);
    expect(await prisma.plate.count({ where: { printId: model.id } })).toBe(plates);
    expect(await prisma.print.count({ where: { userId, sourceExternalId: model.design } })).toBe(1);
  });

  it("repairs its files from the page they came from", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);
    for (const plate of await prisma.plate.findMany({ where: { printId: model.id } })) {
      fs.rmSync(path.join(STORAGE, plate.storagePath));
    }

    const { broken } = await scanMissingFiles(userId);

    expect(broken.find((one) => one.id === model.id)).toMatchObject({
      provider: "printables",
      externalId: model.externalId,
      sourceUrl: expect.stringContaining("printables.com"),
    });
    await prisma.print.delete({ where: { id: model.id } });
  });

  it("isn't asked for its old licence at its new source", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);
    const stale = async (provider: string) => {
      const license = { id: "CC-BY-4.0", raw: "CC BY", source: "provider", provider, v: 0 };
      await prisma.print.update({ where: { id: model.id }, data: { license } });
      return licensePending(await row(model.id));
    };
    // Read from its files' page: read there again. Read from a page that's neither: kept.
    expect(await stale("printables")).toBe(true);
    expect(await stale("thingiverse")).toBe(false);
  });

  it("is asked for a licence never read at its files' page, not at the main source nobody took it from", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);
    design(model.design);
    await prisma.print.update({
      where: { id: model.id },
      data: { license: Prisma.DbNull, licenseAllows: [], licenseReadAt: null },
    });
    const reader = vi.spyOn(PROVIDERS.printables.details, "read").mockRejectedValue(new Error("site down"));
    try {
      startLicenseFill(model.id);
      await vi.waitFor(() => expect(licenseFillRunning(model.id)).toBe(false), { timeout: 5000 });
      expect(reader).toHaveBeenCalledWith(userId, model.externalId);
      expect(asked).toEqual([]);
      const failed = async () =>
        (await request(app).get(`/api/print/${model.id}`).set(auth())).body.license_failed as boolean;
      expect(await failed()).toBe(true);

      // Taking the main source's settles it.
      expect((await takeCredit(model.id)).body.print).toMatchObject({
        license: { id: "CC-BY-NC-4.0", provider: "makerworld" },
        license_failed: false,
      });
      expect(await failed()).toBe(false);
    } finally {
      reader.mockRestore();
    }
  });

  it("counts as the same model as one imported from either page, and says so in a copy", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);
    const theirs = await imported({ as: otherToken });
    await prisma.print.update({
      where: { id: theirs.id },
      data: { sourceProvider: "printables", sourceExternalId: model.externalId },
    });

    const copies = await libraryCopyIds(otherId, [await row(model.id)]);

    expect(copies.get(model.id)).toBe(theirs.id);
  });

  it("lists the page its files came from on a copy", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);
    const social = await getSocialSettings();
    await setSocialSettings({ enabled: true });
    try {
      const { body } = await request(app)
        .post("/api/collections")
        .set(auth())
        .send({ name: `Shared ${model.id}`, is_public: true });
      await request(app).post(`/api/collection/${body.id}/items/${model.id}`).set(auth());

      const { print, copied } = await copyPrintToLibrary(otherId, model.id);

      expect(copied).toBe(true);
      expect(print).toMatchObject({ sourceProvider: "makerworld", filesProvider: "printables" });
      expect(await linksOf(print.id)).toMatchObject([
        {
          provider: "printables",
          externalId: model.externalId,
          url: expect.stringContaining(`printables.com/model/${model.externalId}`),
          addedBy: "source",
        },
      ]);
    } finally {
      await setSocialSettings(social);
    }
  });

  it("becomes an upload whole when its author and source are reset", async () => {
    const model = await imported();
    await makeMain(model.id, model.linkId);

    const res = await request(app).post(`/api/print/${model.id}/author-reset`).set(auth());

    expect(res.body.print).toMatchObject({ source_provider: null, files_provider: null });
    expect((await linksOf(model.id)).map((link) => link.addedBy)).toEqual(["owner"]);
  });

  it("gives both its pages to the model it's merged into", async () => {
    const kept = await imported();
    const model = await imported();
    await makeMain(model.id, model.linkId);

    const res = await request(app)
      .post("/api/prints/merge")
      .set(auth())
      .send({ primary_id: kept.id, ids: [model.id], duplicates: { files: false, pictures: false } });

    expect(res.status).toBe(200);
    const pages = (await linksOf(kept.id)).filter((link) => link.addedBy === "merge");
    expect(pages.map((link) => link.externalId).toSorted()).toEqual([model.externalId, model.design].toSorted());
  });

  describe("taking its author and licence", () => {
    it("replaces both, a licence its owner picked too, and nothing else", async () => {
      const model = await imported();
      design(model.design);
      await request(app).post(`/api/print/${model.id}/meta`).set(auth()).send({ license: "CC0-1.0" });
      await makeMain(model.id, model.linkId);

      const res = await takeCredit(model.id);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ author: true, license: true });
      expect(res.body.print).toMatchObject({
        author: { name: `Nora_P ${stamp}` },
        license: { id: "CC-BY-NC-4.0", source: "provider", provider: "makerworld" },
        title: "Cable clip",
        notes: "Clips a cable.",
        tags: ["clip"],
      });
      expect((await row(model.id)).creator).toBe(`Nora_P ${stamp}`);
      // The author nothing else is by.
      expect(await prisma.author.count({ where: { id: model.authorId } })).toBe(0);
    });

    it("keeps the new source's licence over a read of the old one that ends later", async () => {
      const model = await imported();
      design(model.design);
      await prisma.print.update({
        where: { id: model.id },
        data: { license: Prisma.DbNull, licenseAllows: [], licenseReadAt: null },
      });
      let answer: (meta: { license: { id: string; raw: string } }) => void = () => undefined;
      const reader = vi
        .spyOn(PROVIDERS.printables.details, "read")
        .mockImplementation(() => new Promise((resolve) => (answer = resolve as typeof answer)));
      try {
        startLicenseFill(model.id);
        await vi.waitFor(() => expect(reader).toHaveBeenCalled());
        await makeMain(model.id, model.linkId);
        expect((await takeCredit(model.id)).body.license).toBe(true);

        answer({ license: { id: "CC-BY-4.0", raw: "CC BY" } });
        await vi.waitFor(() => expect(licenseFillRunning(model.id)).toBe(false), { timeout: 5000 });

        expect((await row(model.id)).license).toMatchObject({ id: "CC-BY-NC-4.0", provider: "makerworld" });
      } finally {
        reader.mockRestore();
      }
    });

    it("keeps the licence where the page states none", async () => {
      const model = await imported();
      design(model.design, { license: "" });
      await makeMain(model.id, model.linkId);

      const res = await takeCredit(model.id);

      expect(res.body).toMatchObject({ author: true, license: false });
      expect(res.body.print.license).toMatchObject({ id: "CC-BY-4.0", provider: "printables" });
    });

    it("changes nothing when the page can't be read, or its site is off", async () => {
      const model = await imported();
      await makeMain(model.id, model.linkId);
      const before = await row(model.id);

      expect((await takeCredit(model.id)).status).toBeGreaterThanOrEqual(400);
      await setProviderEnabled("makerworld", false);
      try {
        asked.length = 0;
        expect((await takeCredit(model.id)).status).toBeGreaterThanOrEqual(400);
        expect(asked).toEqual([]);
      } finally {
        await setProviderEnabled("makerworld", true);
      }
      expect(await row(model.id)).toEqual(before);
    });
  });
});
