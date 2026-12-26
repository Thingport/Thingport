import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { withModel } from "../src/modelFiles/lane";
import { modelUrl } from "../src/providers/index.generated";
import { PROVIDERS } from "../src/providers/registry";
import { checkImportStatus, findImportedExternalIds } from "../src/services/importService";
import { findLibraryPrints } from "../src/services/collectionSyncService";
import { currentStorageMove } from "../src/services/storageMoveService";
import { currentDuplicateCheck } from "../src/services/duplicateCheck";
import { duplicateSets } from "../src/services/duplicateModels";
import { mergeModels } from "../src/services/modelMergeService";
import { checkLibraryInvariants, faults, pauseAt, useStorageKit, type KitModel, type KitUser } from "./harness";

// A person's models that hold the same model files are found by content, and merged into the one they keep: the
// others' sources become its links, a file is removed only when it and the kept model's were read and are the same,
// and what the kept model lacks comes along.

vi.mock("../src/services/storageMoveService", async (original) => {
  const actual = await original<typeof import("../src/services/storageMoveService")>();
  return { ...actual, currentStorageMove: vi.fn<typeof actual.currentStorageMove>(actual.currentStorageMove) };
});

vi.mock("../src/services/duplicateModels", async (original) => {
  const actual = await original<typeof import("../src/services/duplicateModels")>();
  return { ...actual, duplicateSets: vi.fn<typeof actual.duplicateSets>(actual.duplicateSets) };
});

const app = createApp();
const kit = useStorageKit(app);
const at = (relative: string) => path.join(STORAGE, relative);
const sha256 = (bytes: Buffer) => crypto.createHash("sha256").update(bytes).digest("hex");

const duplicates = (owner: KitUser, printId: string) =>
  request(app).get(`/api/print/${printId}/duplicates`).set(owner.auth);
const dismiss = (owner: KitUser, printId: string, ids: string[]) =>
  request(app).post(`/api/print/${printId}/duplicates/dismiss`).set(owner.auth).send({ ids });
const merge = (owner: KitUser, primaryId: string, ids: string[], taking = { files: true, pictures: false }) =>
  request(app).post("/api/prints/merge").set(owner.auth).send({ primary_id: primaryId, ids, duplicates: taking });

let pageNumber = 0;
/** Makes the model one imported from `provider`, under an id no other has. */
async function imported(model: KitModel, provider: string) {
  const externalId = `${Date.now()}${pageNumber++}`;
  await prisma.print.update({
    where: { id: model.print.id },
    data: { sourceProvider: provider, sourceExternalId: externalId },
  });
  return { provider, externalId, url: modelUrl(provider, externalId)! };
}

/** Links the model to a page on another site, as its owner does by hand. */
const linked = (model: KitModel, provider: string, externalId: string) =>
  prisma.printSiteLink.create({
    data: { printId: model.print.id, provider, externalId, url: modelUrl(provider, externalId)! },
  });

const platesOf = (printId: string) => prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
const idsOf = (body: { duplicates: { id: string }[] }) => body.duplicates.map((model) => model.id);

describe("finding duplicates", () => {
  it("finds a person's other model with the same file, whatever it's named", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "clip.stl", bytes }] });
    const two = await kit.model(owner, { plates: [{ name: "Cable clip v2.stl", bytes }] });
    await kit.model(owner);

    // Recorded as the file was stored, with identical files not shared on disk (the default).
    expect((await platesOf(one.print.id))[0].contentSha256).toBe(sha256(bytes));

    const found = await duplicates(owner, one.print.id);
    expect(found.status).toBe(200);
    expect(found.body.model.id).toBe(one.print.id);
    expect(idsOf(found.body)).toEqual([two.print.id]);
    expect(found.body.duplicates[0].match).toBe("same");
    expect(found.body.duplicates[0].files[0].key).toBe(found.body.model.files[0].key);
  });

  it("reads a file stored before hashes were kept when its model is asked about", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const two = await kit.model(owner, { plates: [{ name: "b.stl", bytes }] });
    await prisma.plate.updateMany({
      where: { printId: { in: [one.print.id, two.print.id] } },
      data: { contentSha256: null },
    });

    // The other's file hasn't been read yet, so nothing says they're the same.
    expect(idsOf((await duplicates(owner, one.print.id)).body)).toEqual([]);
    expect((await platesOf(one.print.id))[0].contentSha256).toBe(sha256(bytes));
    expect(idsOf((await duplicates(owner, two.print.id)).body)).toEqual([one.print.id]);
  });

  it("says whether they hold the same files, one holds the other's, or they only share some", async () => {
    const owner = await kit.user();
    const [x, y, z] = [kit.distinctBytes(), kit.distinctBytes(), kit.distinctBytes()];
    const both = await kit.model(owner, {
      plates: [
        { name: "x.stl", bytes: x },
        { name: "y.stl", bytes: y },
      ],
    });
    const part = await kit.model(owner, { plates: [{ name: "x.stl", bytes: x }] });
    const mixed = await kit.model(owner, {
      plates: [
        { name: "x.stl", bytes: x },
        { name: "z.stl", bytes: z },
      ],
    });

    const found = (await duplicates(owner, both.print.id)).body;
    expect(
      Object.fromEntries(found.duplicates.map((model: { id: string; match: string }) => [model.id, model.match])),
    ).toEqual({
      [part.print.id]: "contains",
      [mixed.print.id]: "partial",
    });
  });

  it("finds a file edited since it was stored, whose size on record is the old one", async () => {
    const owner = await kit.user();
    const edited = kit.distinctBytes(128);
    const legacy = await kit.model(owner, { plates: [{ name: "a.stl", bytes: kit.distinctBytes(64) }] });
    await prisma.plate.updateMany({ where: { printId: legacy.print.id }, data: { contentSha256: null } });
    fs.writeFileSync(at(legacy.plates[0].storagePath), edited);
    const fresh = await kit.model(owner, { plates: [{ name: "b.stl", bytes: edited }] });

    expect(idsOf((await duplicates(owner, legacy.print.id)).body)).toEqual([fresh.print.id]);
    expect(setIds((await sets(owner)).body)).toEqual([[legacy.print.id, fresh.print.id]]);

    // The merge compares what's on disk too: the copy goes rather than come along.
    expect((await merge(owner, fresh.print.id, [legacy.print.id])).status).toBe(200);
    expect((await platesOf(fresh.print.id)).map((plate) => plate.id)).toEqual([fresh.plates[0].id]);
  });

  it("offers an exact copy before older models that share only some files, past the most it offers", async () => {
    const owner = await kit.user();
    const [x, y] = [kit.distinctBytes(), kit.distinctBytes()];
    const both = {
      plates: [
        { name: "x.stl", bytes: x },
        { name: "y.stl", bytes: y },
      ],
    };
    const model = await kit.model(owner, both);
    const partial: string[] = [];
    for (let index = 0; index < 20; index++) {
      const other = { name: "z.stl", bytes: kit.distinctBytes() };
      partial.push((await kit.model(owner, { plates: [{ name: "x.stl", bytes: x }, other] })).print.id);
    }
    const copy = await kit.model(owner, both);

    const offered = [...partial.slice(0, 19), copy.print.id];
    expect(idsOf((await duplicates(owner, model.print.id)).body)).toEqual(offered);
    expect(setIds((await sets(owner)).body)[0]).toEqual([model.print.id, ...offered]);
  });

  it("says what else comes with a model: its prepared print, and its pages on other sites", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "a.stl", bytes }], prepared: "a.gcode" });
    const two = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const page = await imported(two, "printables");
    await linked(two, "thingiverse", "41");

    const { model, duplicates: others } = (await duplicates(owner, one.print.id)).body;
    expect(model).toMatchObject({ prepared_print: true, supporting_files: 0, pages: [] });
    expect(others[0]).toMatchObject({
      prepared_print: false,
      pages: [
        { provider: "printables", id: page.externalId },
        { provider: "thingiverse", id: "41" },
      ],
    });
  });

  it("leaves out another person's model and a tool's, and answers 404 for a model that isn't the asker's", async () => {
    const owner = await kit.user();
    const other = await kit.user();
    const bytes = kit.distinctBytes();
    const mine = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const theirs = await kit.model(other, { plates: [{ name: "a.stl", bytes }] });
    const tool = await kit.toolModel(owner);

    expect(idsOf((await duplicates(owner, mine.print.id)).body)).toEqual([]);
    expect(idsOf((await duplicates(owner, tool.print.id)).body)).toEqual([]);
    expect((await duplicates(owner, theirs.print.id)).status).toBe(404);
  });

  it("doesn't offer a pair again once its owner said they aren't duplicates", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const two = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const three = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });

    expect((await dismiss(owner, two.print.id, [one.print.id])).status).toBe(204);
    expect(idsOf((await duplicates(owner, one.print.id)).body)).toEqual([three.print.id]);
    expect(idsOf((await duplicates(owner, two.print.id)).body)).toEqual([three.print.id]);
    // Another person's model can't be named.
    const stranger = await kit.user();
    expect((await dismiss(stranger, one.print.id, [two.print.id])).status).toBe(404);
  });
});

describe("merging duplicates", () => {
  it("keeps one model with the other's source as its link, removes the copy and brings the file it lacked", async () => {
    const owner = await kit.user();
    const [same, extra] = [kit.distinctBytes(), kit.distinctBytes()];
    const kept = await kit.model(owner, { plates: [{ name: "clip.stl", bytes: same }] });
    const other = await kit.model(owner, {
      plates: [
        { name: "clip.stl", bytes: same },
        { name: "tall.stl", bytes: extra },
      ],
    });
    const keptPage = await imported(kept, "printables");
    const otherPage = await imported(other, "thingiverse");

    const res = await merge(owner, kept.print.id, [other.print.id]);
    expect(res.status).toBe(200);
    expect(res.body.merged_ids).toEqual([other.print.id]);

    expect(await prisma.print.findUnique({ where: { id: other.print.id } })).toBeNull();
    expect(fs.existsSync(at(other.plates[0].storagePath))).toBe(false);
    const plates = await platesOf(kept.print.id);
    expect(plates.map((plate) => plate.id)).toEqual([kept.plates[0].id, other.plates[1].id]);
    expect(fs.readFileSync(at(plates[0].storagePath)).equals(same)).toBe(true);
    expect(fs.readFileSync(at(plates[1].storagePath)).equals(extra)).toBe(true);

    const after = await prisma.print.findUniqueOrThrow({ where: { id: kept.print.id }, include: { siteLinks: true } });
    expect([after.sourceProvider, after.sourceExternalId]).toEqual([keptPage.provider, keptPage.externalId]);
    expect(after.siteLinks.map(({ provider, externalId, addedBy }) => ({ provider, externalId, addedBy }))).toEqual([
      { provider: otherPage.provider, externalId: otherPage.externalId, addedBy: "merge" },
    ]);
    expect(res.body.print.site_links[0].added_by).toBe("merge");
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);

    // The merged model's page is the kept model from now on: importing it again makes no second model.
    expect(await checkImportStatus(owner.id, otherPage.url)).toMatchObject({
      already_imported: true,
      print_id: kept.print.id,
    });
    expect(await findImportedExternalIds(owner.id, otherPage.provider, [otherPage.externalId])).toEqual(
      new Set([otherPage.externalId]),
    );
    expect(await findLibraryPrints(owner.id, otherPage.provider, [otherPage.externalId])).toEqual(
      new Map([[otherPage.externalId, kept.print.id]]),
    );
  });

  it("knows the merged model's page by the id its link names it by, when it was kept under another", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const kept = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const other = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const alias = `clip-${kept.print.id}`;
    await prisma.print.update({
      where: { id: other.print.id },
      data: { sourceProvider: "crealitycloud", sourceExternalId: alias },
    });
    const keptId = vi.spyOn(PROVIDERS.crealitycloud, "keptId").mockResolvedValue(alias);
    try {
      const url = modelUrl("crealitycloud", "0123456789abcdef01234567")!;
      expect(await checkImportStatus(owner.id, url)).toMatchObject({ print_id: other.print.id });
      expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);
      expect(await checkImportStatus(owner.id, url)).toMatchObject({
        already_imported: true,
        print_id: kept.print.id,
      });
    } finally {
      keptId.mockRestore();
    }
  });

  it("knows the merged model's page when the kept model already linked to it, and counts its links only", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const kept = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const other = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const third = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    await imported(kept, "printables");
    const page = await imported(other, "thingiverse");
    await linked(kept, page.provider, page.externalId);
    const importedAt = new Date("2026-01-02T03:04:05.000Z");
    await prisma.print.update({ where: { id: other.print.id }, data: { createdAt: importedAt } });
    // One short of the most a model has: its own source isn't one of them.
    for (let index = 0; index < 28; index++) await linked(kept, "cults3d", `clip-${index}`);
    await imported(third, "thingiverse");

    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);
    expect(await checkImportStatus(owner.id, page.url)).toMatchObject({
      already_imported: true,
      print_id: kept.print.id,
    });
    // The link says when the duplicate was imported, not when it was added here by hand.
    expect(
      await prisma.printSiteLink.findFirst({ where: { printId: kept.print.id, externalId: page.externalId } }),
    ).toMatchObject({ addedBy: "merge", createdAt: importedAt });
    expect((await merge(owner, kept.print.id, [third.print.id])).status).toBe(200);
    expect(await prisma.printSiteLink.count({ where: { printId: kept.print.id } })).toBe(30);
  });

  it("counts prints and views once when a duplicate couldn't be removed and is merged again", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const kept = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const other = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    await prisma.print.updateMany({
      where: { id: { in: [kept.print.id, other.print.id] } },
      data: { printCount: 1, viewCount: 3 },
    });

    // The first look at the duplicate's files as it's removed fails, so it stays.
    faults.at("fileState:journal.remove", 1, "EIO");
    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(500);
    expect(await prisma.print.count({ where: { id: other.print.id } })).toBe(1);
    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);

    const after = await prisma.print.findUniqueOrThrow({ where: { id: kept.print.id } });
    expect([after.printCount, after.viewCount]).toEqual([2, 6]);
    expect(await prisma.print.count({ where: { id: other.print.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("removes the files only the others had when they aren't asked for", async () => {
    const owner = await kit.user();
    const [same, extra] = [kit.distinctBytes(), kit.distinctBytes()];
    const kept = await kit.model(owner, { plates: [{ name: "clip.stl", bytes: same }] });
    const other = await kit.model(owner, {
      plates: [
        { name: "clip.stl", bytes: same },
        { name: "tall.stl", bytes: extra },
      ],
      supporting: ["Guide.pdf"],
    });

    expect((await merge(owner, kept.print.id, [other.print.id], { files: false, pictures: false })).status).toBe(200);

    expect((await platesOf(kept.print.id)).map((plate) => plate.id)).toEqual([kept.plates[0].id]);
    expect(await prisma.printFile.count({ where: { printId: kept.print.id } })).toBe(0);
    expect(fs.existsSync(at(other.plates[1].storagePath))).toBe(false);
    expect(fs.existsSync(at(other.files[0].storagePath))).toBe(false);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("brings a file that was changed on disk since its hash was recorded, rather than take it for a copy", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const kept = await kit.model(owner, { plates: [{ name: "clip.stl", bytes }] });
    const other = await kit.model(owner, { plates: [{ name: "clip.stl", bytes }] });
    // Edited outside Thingport: the same length, and its row still holds the old hash.
    const edited = kit.distinctBytes(bytes.length);
    fs.writeFileSync(at(other.plates[0].storagePath), edited);
    expect((await duplicates(owner, kept.print.id)).body.duplicates).toHaveLength(1);

    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);

    const plates = await platesOf(kept.print.id);
    expect(plates.map((plate) => plate.id)).toEqual([kept.plates[0].id, other.plates[0].id]);
    expect(fs.readFileSync(at(plates[1].storagePath)).equals(edited)).toBe(true);
  });

  it("keeps a copy edited after it was compared, and brings it when merged again", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const kept = await kit.model(owner, { plates: [{ name: "clip.stl", bytes }] });
    const other = await kit.model(owner, { plates: [{ name: "clip.stl", bytes }] });
    const copy = at(other.plates[0].storagePath);
    const edited = kit.distinctBytes(bytes.length);

    const look = pauseAt("fileState:journal.remove", 1, { path: copy });
    const merging = kit.start(() =>
      mergeModels(owner.id, kept.print.id, [other.print.id], { files: true, pictures: false }),
    );
    await look.reachedBy(merging);
    fs.writeFileSync(copy, edited);
    look.release();
    await expect(merging).rejects.toMatchObject({ status: 500 });
    expect(fs.readFileSync(copy).equals(edited)).toBe(true);

    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);
    const plates = await platesOf(kept.print.id);
    expect(plates.map((plate) => plate.id)).toEqual([kept.plates[0].id, other.plates[0].id]);
    expect(fs.readFileSync(at(plates[1].storagePath)).equals(edited)).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("treats supporting files the same way, and keeps only the kept model's licence", async () => {
    const owner = await kit.user();
    const [plate, guide, notes] = [kit.distinctBytes(), kit.distinctBytes(), kit.distinctBytes()];
    const kept = await kit.model(owner, {
      plates: [{ name: "a.stl", bytes: plate }],
      supporting: [{ name: "Guide.pdf", bytes: guide }],
      license: "CC-BY-4.0",
    });
    const other = await kit.model(owner, {
      plates: [{ name: "a.stl", bytes: plate }],
      supporting: [
        { name: "Guide.pdf", bytes: guide },
        { name: "notes.txt", bytes: notes },
      ],
      license: "CC0-1.0",
    });

    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);

    const files = await prisma.printFile.findMany({ where: { printId: kept.print.id }, orderBy: { createdAt: "asc" } });
    expect(files.map((file) => [file.role, file.filename]).toSorted()).toEqual([
      ["LICENSE", "LICENSE.txt"],
      ["SUPPORTING", "Guide.pdf"],
      ["SUPPORTING", "notes.txt"],
    ]);
    expect(files.find((file) => file.filename === "notes.txt")!.id).toBe(other.files[1].id);
    expect(fs.existsSync(at(other.files[0].storagePath))).toBe(false);
    const license = files.find((file) => file.role === "LICENSE")!;
    expect(license.id).toBe(kept.files.find((file) => file.role === "LICENSE")!.id);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("numbers a file that comes along under a name the kept model has", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const spec = () => ({
      plates: [{ name: "a.stl", bytes }],
      supporting: [{ name: "Guide.pdf", bytes: kit.distinctBytes() }],
    });
    const kept = await kit.model(owner, spec());
    const other = await kit.model(owner, spec());

    expect((await merge(owner, kept.print.id, [other.print.id])).status).toBe(200);

    const files = await prisma.printFile.findMany({ where: { printId: kept.print.id } });
    expect(Object.fromEntries(files.map((file) => [file.id, file.filename]))).toEqual({
      [kept.files[0].id]: "Guide.pdf",
      [other.files[0].id]: "Guide (2).pdf",
    });
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("brings the others' pictures only when asked, and their description only where the kept model has none", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const spec = { plates: [{ name: "a.stl", bytes }] };
    const plain = await kit.model(owner, spec);
    const pictured = await kit.model(owner, { ...spec, gallery: 2 });
    await prisma.print.update({ where: { id: pictured.print.id }, data: { notes: "From the other site" } });

    expect((await merge(owner, plain.print.id, [pictured.print.id])).status).toBe(200);
    expect(await prisma.previewImage.count({ where: { printId: plain.print.id, generated: false } })).toBe(0);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: plain.print.id } })).notes).toBe("From the other site");

    const again = await kit.model(owner, { ...spec, gallery: 2 });
    await prisma.print.update({ where: { id: again.print.id }, data: { notes: "Another description" } });
    expect((await merge(owner, plain.print.id, [again.print.id], { files: true, pictures: true })).status).toBe(200);
    const kept = await prisma.print.findUniqueOrThrow({
      where: { id: plain.print.id },
      include: { previewImages: true },
    });
    expect(
      kept.previewImages
        .filter((image) => !image.generated)
        .map((image) => image.id)
        .toSorted(),
    ).toEqual(again.previewImages.map((image) => image.id).toSorted());
    expect(kept.notes).toBe("From the other site");
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("refuses a tool's model, and still refuses an imported one as a part", async () => {
    const owner = await kit.user();
    const mine = await kit.model(owner);
    const tool = await kit.toolModel(owner);
    const site = await kit.model(owner);
    await imported(site, "printables");

    expect((await merge(owner, mine.print.id, [tool.print.id])).status).toBeGreaterThanOrEqual(403);
    const asParts = await request(app)
      .post("/api/prints/merge")
      .set(owner.auth)
      .send({ primary_id: mine.print.id, ids: [site.print.id] });
    expect(asParts.status).toBe(409);
    expect(await prisma.print.count({ where: { id: { in: [mine.print.id, tool.print.id, site.print.id] } } })).toBe(3);
  });
});

type SetsBody = {
  sets: { model: { id: string }; duplicates: { id: string }[]; owner?: { id: string; name: string } }[];
  total: number;
  unchecked: number;
  check: { running: boolean; hashed: number; skipped: number } | null;
};
const sets = (owner: KitUser) => request(app).get("/api/prints/duplicates").set(owner.auth);
const setIds = (body: SetsBody) => body.sets.map((set) => [set.model.id, ...set.duplicates.map((model) => model.id)]);

/** Waits for the check `read` answers with to end. */
async function checked(read: () => PromiseLike<{ body: SetsBody }>): Promise<SetsBody> {
  for (let tries = 0; tries < 200; tries++) {
    const { body } = await read();
    if (body.check && !body.check.running) return body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the check didn't end");
}

describe("listing every set", () => {
  it("lists a person's sets, each the oldest model with the models that share a file with it", async () => {
    const owner = await kit.user();
    const other = await kit.user();
    const [x, y, z] = [kit.distinctBytes(), kit.distinctBytes(), kit.distinctBytes()];
    const first = await kit.model(owner, { plates: [{ name: "x.stl", bytes: x }] });
    // Holds the first one's file and the third one's: it's the first one's duplicate, so the third waits for that
    // set to be merged, and no model is in two sets.
    const second = await kit.model(owner, {
      plates: [
        { name: "x.stl", bytes: x },
        { name: "y.stl", bytes: y },
      ],
    });
    const third = await kit.model(owner, { plates: [{ name: "y.stl", bytes: y }] });
    const fourth = await kit.model(owner, { plates: [{ name: "z.stl", bytes: z }] });
    const fifth = await kit.model(owner, { plates: [{ name: "z again.stl", bytes: z }] });
    await kit.model(owner);
    await kit.model(other, { plates: [{ name: "x.stl", bytes: x }] });

    const found = await sets(owner);
    expect(found.status).toBe(200);
    expect(setIds(found.body)).toEqual([
      [first.print.id, second.print.id],
      [fourth.print.id, fifth.print.id],
    ]);
    expect(found.body.total).toBe(2);
    expect(found.body.unchecked).toBe(0);
    expect(found.body.sets[0].duplicates[0].match).toBe("contains");
    expect(found.body.sets[0].owner).toBeUndefined();
    expect(third.print.id).not.toBe(second.print.id);

    // Not duplicates: the pair is left apart, and the second one's other match is a set now.
    expect((await dismiss(owner, first.print.id, [second.print.id])).status).toBe(204);
    expect(setIds((await sets(owner)).body)).toEqual([
      [second.print.id, third.print.id],
      [fourth.print.id, fifth.print.id],
    ]);
    // Another person's model with the same file is nobody's duplicate.
    expect(setIds((await sets(other)).body)).toEqual([]);
  });

  it("reads the files stored before hashes were kept when asked to check, and tells their owner what it found", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const two = await kit.model(owner, { plates: [{ name: "b.stl", bytes }] });
    const gone = await kit.model(owner);
    await prisma.plate.updateMany({ where: { print: { userId: owner.id } }, data: { contentSha256: null } });
    fs.rmSync(at(gone.plates[0].storagePath));

    // Listing reads nothing: what isn't hashed is only counted.
    const before = await sets(owner);
    expect(setIds(before.body)).toEqual([]);
    expect(before.body.unchecked).toBe(3);

    const started = await request(app).post("/api/prints/duplicates/check").set(owner.auth);
    expect(started.status).toBe(200);
    const after = await checked(() => sets(owner));
    await prisma.print.delete({ where: { id: gone.print.id } });
    expect(setIds(after)).toEqual([[one.print.id, two.print.id]]);
    expect(after.check).toMatchObject({ hashed: 2, skipped: 1 });
    // The file that's gone stays unread.
    expect(after.unchecked).toBe(1);
    expect((await platesOf(two.print.id))[0].contentSha256).toBe(sha256(bytes));

    const told = await prisma.notification.findMany({ where: { userId: owner.id } });
    expect(told.map((each) => each.internalPath)).toEqual(["/models?manage=duplicates"]);
    expect(told[0].message).toEqual({ key: "duplicatesFound", values: { count: 1 } });
  });
});

describe("a check during a storage move", () => {
  it("reads a file where the move put it", async () => {
    const owner = await kit.user();
    const bytes = kit.distinctBytes();
    const model = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const [plate] = model.plates;
    await prisma.plate.updateMany({ where: { id: plate.id }, data: { contentSha256: null } });
    const movedTo = path.join(path.dirname(plate.storagePath), "moved.stl");
    // The check has read the row by the time it asks; the file moves before it's told the move ended.
    vi.mocked(currentStorageMove).mockImplementationOnce(() => {
      fs.renameSync(at(plate.storagePath), at(movedTo));
      return { running: true } as ReturnType<typeof currentStorageMove>;
    });
    vi.mocked(currentStorageMove).mockImplementationOnce(() => {
      void withModel(model.print.id, "test", () =>
        prisma.plate.update({ where: { id: plate.id }, data: { storagePath: movedTo } }),
      );
      return { running: true } as ReturnType<typeof currentStorageMove>;
    });

    await request(app).post("/api/prints/duplicates/check").set(owner.auth);
    expect((await checked(() => sets(owner))).check).toMatchObject({ hashed: 1, skipped: 0 });
    expect((await platesOf(model.print.id))[0].contentSha256).toBe(sha256(bytes));
  });
});

describe("a check that ends while the list is read", () => {
  it.each([
    ["a person's", "/api/prints/duplicates", false],
    ["everyone's", "/api/admin/duplicates", true],
  ])("is still running in %s answer, whose list is from before it ended", async (_whose, route, admin) => {
    const owner = await kit.user();
    if (admin) await prisma.user.update({ where: { id: owner.id }, data: { role: "ADMIN" } });
    const model = await kit.model(owner);
    await prisma.plate.updateMany({ where: { printId: model.print.id }, data: { contentSha256: null } });
    const { duplicateSets: read } = await vi.importActual<typeof import("../src/services/duplicateModels")>(
      "../src/services/duplicateModels",
    );
    // Held as by a storage move, until the list has been read.
    let held = true;
    vi.mocked(currentStorageMove).mockImplementation(() =>
      held ? ({ running: true } as ReturnType<typeof currentStorageMove>) : null,
    );
    try {
      expect((await request(app).post(`${route}/check`).set(owner.auth)).status).toBe(200);
      vi.mocked(duplicateSets).mockImplementationOnce(async (...asked) => {
        const found = await read(...asked);
        held = false;
        while (currentDuplicateCheck(admin ? null : owner.id)?.running) await new Promise((r) => setTimeout(r, 25));
        return found;
      });
      const { body } = await request(app).get(route).set(owner.auth);
      expect(body.check.running).toBe(true);
      expect((await request(app).get(route).set(owner.auth)).body.check.running).toBe(false);
    } finally {
      held = false;
      vi.mocked(currentStorageMove).mockReset();
    }
  });
});

describe("an admin's view of everyone's duplicates", () => {
  const everyone = (admin: KitUser) => request(app).get("/api/admin/duplicates").set(admin.auth);
  const mergeFor = (admin: KitUser, primaryId: string, ids: string[]) =>
    request(app)
      .post("/api/admin/duplicates/merge")
      .set(admin.auth)
      .send({ primary_id: primaryId, ids, duplicates: { files: true, pictures: false } });

  it("lists each set with its owner, checks everyone's files and merges a set as its owner, who is told", async () => {
    const admin = await kit.user();
    await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
    const owner = await kit.user();
    const stranger = await kit.user();
    const bytes = kit.distinctBytes();
    const one = await kit.model(owner, { plates: [{ name: "a.stl", bytes }] });
    const two = await kit.model(owner, { plates: [{ name: "b.stl", bytes }] });
    const theirs = await kit.model(stranger, { plates: [{ name: "a.stl", bytes }] });
    await prisma.plate.updateMany({ where: { printId: two.print.id }, data: { contentSha256: null } });

    expect((await everyone(owner)).status).toBe(403);
    expect((await mergeFor(owner, one.print.id, [two.print.id])).status).toBe(403);
    const mine = (body: SetsBody) => body.sets.filter((set) => set.owner?.id === owner.id);
    expect(mine((await everyone(admin)).body)).toEqual([]);

    expect((await request(app).post("/api/admin/duplicates/check").set(admin.auth)).status).toBe(200);
    const found = mine(await checked(() => everyone(admin)));
    expect(found.map((set) => [set.model.id, ...set.duplicates.map((model) => model.id)])).toEqual([
      [one.print.id, two.print.id],
    ]);
    expect(found[0].owner?.name).toBeTruthy();

    // Only one person's models at a time: another's can't be merged into them.
    expect((await mergeFor(admin, one.print.id, [theirs.print.id])).status).toBe(404);
    const merged = await mergeFor(admin, one.print.id, [two.print.id]);
    expect(merged.status).toBe(200);
    expect(merged.body.merged_ids).toEqual([two.print.id]);
    expect(await prisma.print.findUnique({ where: { id: two.print.id } })).toBeNull();
    expect((await prisma.print.findUniqueOrThrow({ where: { id: one.print.id } })).userId).toBe(owner.id);

    const told = await prisma.notification.findMany({ where: { userId: owner.id }, orderBy: { createdAt: "asc" } });
    expect(told.map((each) => (each.message as { key: string } | null)?.key)).toEqual([
      "duplicatesFound",
      "duplicatesMergedByAdmin",
    ]);
    expect(told[1].internalPath).toBe(`/models/${one.print.id}`);
    expect(await prisma.notification.count({ where: { userId: admin.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});
