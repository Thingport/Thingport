import { afterLicenseChange } from "./licenseService";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma, type Plate, type PreviewImage, type Print } from "@prisma/client";
import { STORAGE } from "../config";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { HttpError } from "../utils/fileUtils";
import { normalizeTags } from "../utils/tagNormalization";
import { FORGOTTEN_AI_DESCRIPTION } from "./aiDescriptionService";
import { pruneDescriptionImages } from "./descriptionImageService";
import { assetKindOf, assetPath, galleryImageFile, ownedAssetFiles, plateThumbFile, removeAsset } from "./modelAssets";
import { pruneWhatModelsLeft } from "./printEditService";
import { managedPlatePath } from "./printService";
import { printFilePathOrNull } from "./printFileService";
import { sha256OfRegularFile } from "./fileReuse";
import { MERGED_SOURCE } from "./mergedSources";
import { SITE_LINK_LIMIT } from "./siteLinkService";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { stayed, type Stamp } from "../modelFiles/journal";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { removeModelIn } from "../modelFiles/removeModel";
import {
  ensureAssetHome,
  freePlateFilename,
  isOwnUpload,
  plateThumbReplaceable,
  pruneEmptyStorageDirs,
  relocatePrint,
  removeAssetHome,
  saveThumbFromBytes,
} from "./printService";
import { assertLane, raiseRevision, withModel, withModels, type Lane } from "../modelFiles/lane";

// Merging models into one. Of parts, for a model whose parts each arrived as a model of their own: only the user's own
// uploads, as an imported model is tied to its source, which knows nothing of the others' files. Of duplicates, for a
// design kept more than once (services/duplicateModels.ts): imported ones too, as the kept model stays tied to its own
// source and only links to the others'.

const log = createLogger("model-merge");

/** The models in the order given, first the one kept; refuses all of them if any can't be merged. */
async function mergeableModels(userId: string, ids: string[], duplicates = false) {
  const unique = [...new Set(ids)];
  const rows = await prisma.print.findMany({
    where: { id: { in: unique }, userId },
    include: {
      plates: { orderBy: { position: "asc" } },
      previewImages: { orderBy: { position: "asc" } },
      descriptionImages: { select: { id: true } },
      files: true,
    },
  });
  if (rows.length !== unique.length) throw new HttpError(404, "Print not found");
  // Duplicates are the same design whatever brought each; parts are only the user's own uploads.
  const refused = rows.find((row) => (duplicates ? Boolean(row.toolId) : !isOwnUpload(row)));
  if (refused) {
    const why = duplicates ? "belongs to a tool" : "was imported or belongs to a tool";
    throw new HttpError(409, `"${refused.title || refused.name}" ${why}, so it can't be merged`);
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  return unique.map((id) => byId.get(id)!);
}

type Mergeable = Awaited<ReturnType<typeof mergeableModels>>[number];

type Described = Pick<Print, "name" | "title" | "notes">;

/** The kept model's description, then each other's under its name. Text they share appears once. The heading tells
 *  apart what would otherwise run together, so a description that ends up alone doesn't get one. */
function mergedNotes(primary: Described, others: Described[]): string | null {
  const seen = new Set<string>();
  const fresh = (notes: string | null) => {
    const text = notes?.trim();
    if (!text || seen.has(text)) return null;
    seen.add(text);
    return text;
  };
  const own = fresh(primary.notes);
  const added = others.flatMap((other) => {
    const text = fresh(other.notes);
    return text ? [{ name: other.title || other.name, text }] : [];
  });
  if (!added.length) return primary.notes;
  if (!own && added.length === 1) return added[0].text;
  return [...(own ? [own] : []), ...added.map(({ name, text }) => `## ${name}\n\n${text}`)].join("\n\n");
}

/** A real picture taking over the cover from another model takes over the card too, which reads the first plate's
 *  thumbnail: as with a picture added to a model that had only our render (preferImageOverRenders). */
async function leadWithAdoptedCover(primary: Pick<Print, "id">, home: string, plate?: Plate, cover?: PreviewImage) {
  if (!plate || !cover || cover.generated || cover.printId === primary.id) return;
  const picture = await fs.readFile(assetPath(home, galleryImageFile(cover.id)));
  // Decided in the turn that writes it: a thumbnail its owner saves meanwhile stays.
  await withModel(primary.id, "merge-cover", async (lane) => {
    if (await plateThumbReplaceable(plate.id)) await saveThumbFromBytes(plate.id, picture, false, undefined, lane);
  });
}

/** Copies the pictures to where they're going around `save`, removing the copies if it fails. `Print.assetsPath` is the
 *  only thing that finds a picture, so copying rather than moving keeps every one of them findable on either side of the
 *  commit, whatever stops the process in between. The originals are for the caller to remove once it stands.
 *
 *  A commit whose answer was lost rejects too, and the rows then find only the copies, so they go only if `notSaved` is
 *  sure: one left behind is just a stray file. */
async function withPicturesCopied<T>(
  copies: [string, string][],
  notSaved: () => Promise<boolean>,
  save: () => Promise<T>,
): Promise<T> {
  // In the merge's turn, which holds every model, so nothing moves these between the listing and the commit. Each copy
  // goes to a path named by a picture's new row, which no other writer places at.
  const made: string[] = [];
  try {
    for (const [from, to] of copies) {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to);
      made.push(to);
    }
    return await save();
  } catch (err) {
    if (await notSaved().catch(() => false)) {
      for (const to of made) {
        await fs.rm(to, { force: true }).catch(() => undefined);
        await pruneEmptyStorageDirs(path.dirname(to));
      }
    }
    throw err;
  }
}

/** What a merge of duplicates brings to the kept model beside what always comes (its links, tags, collections and
 *  print records): the others' files it has no copy of, and their pictures. */
export type DuplicatesTaking = { files: boolean; pictures: boolean };

/** A file's hash, with what the file was when it was read. */
type Hashed = Map<string, { sha: string; stamp: Stamp }>;
type Duplicates = DuplicatesTaking & { hashed: Hashed };

const sameFile = (a: Stamp, b: Stamp) =>
  a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** Where the model's own files are, each with its row's id: its plates and supporting files. Not a tool's file a plate
 *  reads, the licence text Thingport writes, or a file not yet in its place. */
function storedFilesOf(model: Mergeable): { id: string; abs: string }[] {
  const plates = model.plates
    .filter((plate) => !plate.sourcePath)
    .map((plate) => ({ id: plate.id, abs: managedPlatePath(plate) }));
  const files = model.files.flatMap((file) => {
    const abs = file.role === "LICENSE" || file.storagePath === PENDING_STORAGE_PATH ? null : printFilePathOrNull(file);
    return abs ? [{ id: file.id, abs }] : [];
  });
  return [...plates, ...files];
}

/** Hashes, before the turn (Lane 4), the files that could be another's copy: those whose size another of the merge's
 *  files has on disk. Each hash is kept with the file as it was read, and counts in the turn only while the file still
 *  is that one (Fs 3). A file that can't be read has none, so it's never taken for a copy. */
async function hashFiles(models: Mergeable[]): Promise<Hashed> {
  const unread = (abs: string) => (error: unknown) => {
    log.warn("couldn't read a file to compare it", { file: abs, error });
    return "missing" as const;
  };
  const found = new Map<string, Stamp>();
  const sizes = new Map<number, number>();
  for (const { abs } of models.flatMap(storedFilesOf)) {
    const stamp = await stayed(abs).catch(unread(abs));
    if (stamp === "missing" || !stamp.size) continue;
    found.set(abs, stamp);
    sizes.set(stamp.size, (sizes.get(stamp.size) ?? 0) + 1);
  }
  const hashed: Hashed = new Map();
  for (const [abs, before] of found) {
    if (sizes.get(before.size)! < 2) continue;
    try {
      const sha = await sha256OfRegularFile(abs);
      const after = await stayed(abs);
      if (after !== "missing" && sameFile(before, after)) hashed.set(abs, { sha, stamp: after });
    } catch (error) {
      unread(abs)(error);
    }
  }
  return hashed;
}

/** In the turn: the rows of the others' files the kept model has no copy of. A file is a copy only when it and the
 *  kept model's are still the files that were hashed, and hashed the same; anything else comes along, so no file is
 *  removed on the word of a hash on record. One the others have twice comes once. */
async function filesToBring(primary: Mergeable, others: Mergeable[], hashed: Hashed): Promise<Set<string>> {
  const contentAt = async (abs: string) => {
    const known = hashed.get(abs);
    if (!known) return null;
    const now = await stayed(abs).catch(() => "missing" as const);
    return now !== "missing" && sameFile(now, known.stamp) ? `${known.sha}:${now.size}` : null;
  };
  const held = new Set<string>();
  for (const { abs } of storedFilesOf(primary)) {
    const content = await contentAt(abs);
    if (content) held.add(content);
  }
  const bring = new Set<string>();
  for (const other of others) {
    const stored = new Map(storedFilesOf(other).map((file) => [file.id, file.abs]));
    for (const row of [...other.plates, ...other.files]) {
      // Only the kept model's licence stays, and its own text says it.
      if ("role" in row && row.role === "LICENSE") continue;
      const abs = stored.get(row.id);
      const content = abs ? await contentAt(abs) : null;
      if (content && held.has(content)) continue;
      if (content) held.add(content);
      bring.add(row.id);
    }
  }
  return bring;
}

/**
 * Moves everything of `ids` into `primaryId` and deletes them: files after its files, pictures after its pictures with
 * our own renders behind every real one, and descriptions, tags and collections combined. It keeps its name and its
 * category or folder. The merged models' plate thumbnails go rather than move; a file list draws a new one if asked.
 *
 * The pictures are in place before the rows change (withPicturesCopied). Plates and supporting files are found by their
 * own stored paths, so they can follow afterwards, and a move that fails then leaves them working where they were.
 *
 * With `duplicates`, the models are the same design kept more than once, imported ones among them: the kept model
 * keeps its description and its source, the others' sources become links of its own, and of their files only those it
 * has no copy of come along, if asked for. Each other model then goes as any model does (removeModel), with the files
 * it still has.
 */
export async function mergeModels(
  userId: string,
  primaryId: string,
  ids: string[],
  duplicates?: DuplicatesTaking,
): Promise<{ primary: Print; merged: Print[] }> {
  // Whose they are is checked before their lanes (Lane 5), and again in the turn, which takes them all in sorted order.
  const asked = await mergeableModels(userId, [primaryId, ...ids], Boolean(duplicates));
  if (asked.length < 2) throw new HttpError(400, "Pick at least one other model to merge");
  const dup = duplicates && { ...duplicates, hashed: duplicates.files ? await hashFiles(asked) : new Map() };
  const { primary, others, home, cover, left } = await withModels(
    asked.map((model) => model.id),
    "merge",
    (lane) => mergeIn(lane, userId, [primaryId, ...ids], dup),
  );
  // The merge stands from here on, so nothing below fails it. What follows takes the kept model's turns of its own.
  const didNot = (step: string) => (error: unknown) => log.warn(`couldn't ${step}`, { print: primary.id, error });
  const kept = await prisma.print
    .findUnique({ where: { id: primary.id }, include: { plates: { orderBy: { position: "asc" } } } })
    .catch(didNot("read it back"));
  if (kept) {
    // Before the move below takes the pictures it reads.
    await leadWithAdoptedCover(primary, home, kept.plates[0], cover).catch(didNot("take on its new cover"));
    await relocatePrint(kept).catch(didNot("move its files where the storage structure puts them"));
  }
  // The merged models' LICENSE.txt files came along with their other files: only the kept model's licence stays.
  await afterLicenseChange(primary.id);
  await pruneDescriptionImages(primary.id).catch(didNot("remove description images nothing uses"));
  const merged = others.filter((other) => !left.has(other.id));
  await pruneWhatModelsLeft(userId, merged).catch(didNot("tidy what the merged models left"));
  if (left.size) {
    // Everything of theirs is the kept model's by now, so merging again only has them to remove.
    throw new HttpError(500, "The models were merged, but a duplicate couldn't be removed. Merge them again.");
  }
  return { primary, merged };
}

/** The merge's rows and files, in the turn holding every model it takes. `left`: the duplicates that couldn't be
 *  removed once their part was the kept model's. */
async function mergeIn(lane: Lane, userId: string, ids: string[], dup?: Duplicates) {
  const [primary, ...others] = await mergeableModels(userId, ids, Boolean(dup));
  for (const model of [primary, ...others]) assertLane(lane, model.id);
  if (!others.length) throw new HttpError(400, "Pick at least one other model to merge");
  const otherIds = others.map((other) => other.id);
  const home = await ensureAssetHome(primary.id, lane);

  const everyone = [primary, ...others];
  const everyoneIds = everyone.map((print) => print.id);
  const ownerIds = (print: Mergeable) =>
    [...print.plates, ...print.previewImages, ...print.descriptionImages].map((row) => row.id);

  // What a merge of duplicates takes of the others; a merge of parts takes it all.
  const bring = dup ? (dup.files ? await filesToBring(primary, others, dup.hashed) : new Set<string>()) : null;
  const comes = (row: { id: string }) => !bring || bring.has(row.id);
  // The kept model's description stays; with none, it takes the first of the others', and its pictures.
  const describes = dup && !primary.notes?.trim() ? others.find((other) => other.notes?.trim()) : undefined;
  const heldPictures = new Set(primary.previewImages.flatMap((image) => image.contentSha256 ?? []));
  const pictures = new Map(
    others.map((other) => [
      other.id,
      !dup
        ? other.previewImages
        : dup.pictures
          ? other.previewImages.filter((image) => {
              if (!image.contentSha256) return true;
              if (heldPictures.has(image.contentSha256)) return false;
              heldPictures.add(image.contentSha256);
              return true;
            })
          : [],
    ]),
  );
  const movingPictures = new Set([...pictures.values()].flat().map((image) => image.id));
  const takenOf = (other: Mergeable) =>
    dup
      ? [
          ...other.plates.filter(comes).map((plate) => plate.id),
          ...pictures.get(other.id)!.map((image) => image.id),
          ...(other.id === describes?.id ? other.descriptionImages.map((image) => image.id) : []),
        ]
      : ownerIds(other);

  const pictureCopies: [string, string][] = [];
  for (const other of others) {
    if (!other.assetsPath) continue;
    const owned = await ownedAssetFiles(other.assetsPath, takenOf(other));
    for (const file of owned.filter((picture) => assetKindOf(picture) !== "thumb")) {
      pictureCopies.push([path.join(STORAGE, other.assetsPath, file), path.join(STORAGE, home, file)]);
    }
  }

  // The commit deletes them, or, of duplicates, which go after it, raises the kept model's revision.
  const notMerged = dup
    ? async () =>
        (await prisma.print.findUnique({ where: { id: primary.id }, select: { revision: true } }))?.revision ===
        primary.revision
    : async () => (await prisma.print.count({ where: { id: { in: otherIds } } })) > 0;
  const mergeable = (row: Print) => (dup ? !row.toolId : isOwnUpload(row));
  const cover = await withPicturesCopied(pictureCopies, notMerged, () =>
    prisma.$transaction(
      async (tx) => {
        // Locked, nothing more can be added to them: a row referring to one waits, and fails once it's gone. What came
        // before the lock has files nothing copied, and would otherwise be deleted with its model.
        await tx.$queryRaw`SELECT id FROM "Print" WHERE id IN (${Prisma.join(everyoneIds)}) ORDER BY id FOR UPDATE`;
        const unread = { printId: { in: everyoneIds }, id: { notIn: everyone.flatMap(ownerIds) } };
        const added =
          (await tx.plate.count({ where: unread })) +
          (await tx.previewImage.count({ where: unread })) +
          (await tx.descriptionImage.count({ where: unread })) +
          // Of duplicates, a file that wasn't looked at would go with its model.
          (dup
            ? await tx.printFile.count({
                where: {
                  printId: { in: everyoneIds },
                  id: { notIn: everyone.flatMap((print) => print.files.map((file) => file.id)) },
                },
              })
            : 0);
        // Read again, as what's written below would overwrite any change since. A model that's no longer an upload
        // can't be merged, and one whose pictures moved has them somewhere other than where they were copied.
        const rows = await tx.print.findMany({ where: { id: { in: everyoneIds } } });
        const current = everyone.flatMap((print) => rows.find((row) => row.id === print.id) ?? []);
        const changed =
          current.length !== everyone.length ||
          current.some(
            (row, index) => !mergeable(row) || row.assetsPath !== (index ? everyone[index].assetsPath : home),
          );
        if (added || changed) {
          throw new HttpError(409, "These models changed while they were being merged. Please try again.");
        }
        const [keptNow, ...othersNow] = current;
        const notes = !dup
          ? mergedNotes(keptNow, othersNow)
          : keptNow.notes?.trim()
            ? keptNow.notes
            : (othersNow.find((other) => other.id === describes?.id)?.notes ?? keptNow.notes);
        // A model whose first plate is a sliced print already has what a prepared file would be.
        const adoptedPrepared =
          keptNow.preparedFileId || keptNow.preparedMetadata !== null
            ? null
            : (othersNow.find((other) => other.preparedFileId && comes({ id: other.preparedFileId }))?.preparedFileId ??
              null);

        await tx.print.updateMany({ where: { id: { in: otherIds } }, data: { preparedFileId: null } });

        // Locked and read again too: renaming a file doesn't touch its model's row, and would otherwise be overwritten.
        await tx.$queryRaw`SELECT id FROM "Plate" WHERE "printId" IN (${Prisma.join(everyoneIds)}) ORDER BY id FOR UPDATE`;
        const plates = await tx.plate.findMany({
          where: { printId: { in: everyoneIds } },
          orderBy: { position: "asc" },
        });
        const platesOf = (printId: string) => plates.filter((plate) => plate.printId === printId);

        const keptPlates = platesOf(primary.id);
        let position = (keptPlates.at(-1)?.position ?? -1) + 1;
        // Names are unique within a folder, and each plate keeps its own.
        const names = new Map<string, Set<string>>();
        const namesIn = (folder: string | null) => {
          const taken = names.get(folder ?? "") ?? new Set<string>();
          names.set(folder ?? "", taken);
          return taken;
        };
        const files = await tx.printFile.findMany({
          where: { printId: { in: everyoneIds }, role: { not: "LICENSE" } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        const keptFiles = files.filter((file) => file.printId === primary.id);
        for (const row of [...keptPlates, ...keptFiles]) namesIn(row.folder).add(row.filename.toLowerCase());
        const instances = new Set(keptPlates.flatMap((plate) => plate.sourceInstanceId ?? []));
        for (const plate of otherIds.flatMap((id) => platesOf(id)).filter(comes)) {
          const filename = freePlateFilename(plate.filename, namesIn(plate.folder));
          namesIn(plate.folder).add(filename.toLowerCase());
          // A duplicate's profile is its own source's, which isn't the kept model's: it keeps what was read of it.
          const instance =
            !dup && plate.sourceInstanceId && !instances.has(plate.sourceInstanceId) ? plate.sourceInstanceId : null;
          if (instance) instances.add(instance);
          await tx.plate.update({
            where: { id: plate.id },
            data: {
              printId: primary.id,
              position: position++,
              filename,
              sourceInstanceId: instance,
              thumbGenerated: false,
            },
          });
        }

        for (const file of otherIds.flatMap((id) => files.filter((one) => one.printId === id)).filter(comes)) {
          const filename = freePlateFilename(file.filename, namesIn(file.folder));
          namesIn(file.folder).add(filename.toLowerCase());
          if (filename !== file.filename) await tx.printFile.update({ where: { id: file.id }, data: { filename } });
        }
        await tx.printFile.updateMany({
          where: { printId: { in: otherIds }, ...(bring ? { id: { in: [...bring] } } : {}) },
          // A duplicate's file would be asked for again at its own site, not the kept model's: it's a file someone
          // added from now on.
          data: { printId: primary.id, ...(dup ? { importedFrom: null } : {}) },
        });
        const demoted = othersNow.flatMap((other) =>
          other.preparedFileId && other.preparedFileId !== adoptedPrepared ? [other.preparedFileId] : [],
        );
        await tx.printFile.updateMany({ where: { id: { in: demoted } }, data: { role: "SUPPORTING" } });
        await raiseRevision(tx, [primary.id]);

        // Locked and read again as the plates are, for a change of order. Stable: each model's own order stays within the
        // real pictures, and within the renders.
        await tx.$queryRaw`SELECT id FROM "PreviewImage" WHERE "printId" IN (${Prisma.join(everyoneIds)}) ORDER BY id FOR UPDATE`;
        const images = await tx.previewImage.findMany({
          where: { printId: { in: everyoneIds } },
          orderBy: { position: "asc" },
        });
        const gallery = everyoneIds
          .flatMap((id) => images.filter((image) => image.printId === id))
          .filter((image) => !dup || image.printId === primary.id || movingPictures.has(image.id))
          .toSorted((a, b) => Number(a.generated) - Number(b.generated));

        // Two phases, as in previewImageService, to avoid (printId, position) collisions.
        for (const [index, image] of gallery.entries()) {
          await tx.previewImage.update({
            where: { id: image.id },
            data: { printId: primary.id, position: -(index + 1) },
          });
        }
        for (const [index, image] of gallery.entries()) {
          await tx.previewImage.update({ where: { id: image.id }, data: { position: index } });
        }

        await tx.descriptionImage.updateMany({
          where: { printId: { in: dup ? (describes ? [describes.id] : []) : otherIds } },
          data: { printId: primary.id },
        });

        // Their pages on other sites are the merged model's, where it doesn't have them already, within the limit a
        // model's links have: past it, the merge is refused rather than any of them dropped.
        const page = (link: { provider: string; externalId: string }) => `${link.provider}\n${link.externalId}`;
        const linked = await tx.printSiteLink.findMany({ where: { printId: primary.id } });
        const pages = new Set(linked.map(page));
        const theirs = await tx.printSiteLink.findMany({
          where: { printId: { in: otherIds } },
          orderBy: { createdAt: "asc" },
        });
        // A duplicate's own source is one of the kept model's pages from now on, under the id an import knows it by,
        // so importing that page again finds the kept model (importService's findExistingImportedPrint).
        const sources = (dup ? othersNow : []).flatMap((other) => {
          const url = buildImportSourceUrl(other.sourceProvider, other.sourceExternalId);
          if (!url || !other.sourceProvider || !other.sourceExternalId) return [];
          const source = { provider: other.sourceProvider, externalId: other.sourceExternalId };
          return [{ ...source, url, addedBy: MERGED_SOURCE, createdAt: other.createdAt }];
        });
        if (dup && keptNow.sourceProvider && keptNow.sourceExternalId) {
          pages.add(page({ provider: keptNow.sourceProvider, externalId: keptNow.sourceExternalId }));
        }
        // An import finds a merged model by these pages, whoever else linked to one: they come before another's link to
        // the same page, and a link the kept model has already becomes one of them, dated by its import as they are.
        const isMerged = (link: { addedBy: string }) => link.addedBy === MERGED_SOURCE;
        const imported = [...sources, ...theirs.filter(isMerged)];
        for (const link of linked.filter((had) => !isMerged(had))) {
          const from = imported.find((other) => page(other) === page(link));
          if (!from) continue;
          await tx.printSiteLink.update({
            where: { id: link.id },
            data: { addedBy: MERGED_SOURCE, createdAt: from.createdAt },
          });
        }
        const joining = [...imported, ...theirs].filter((link) => {
          if (pages.has(page(link))) return false;
          pages.add(page(link));
          return true;
        });
        if (joining.length && linked.length + joining.length > SITE_LINK_LIMIT) {
          throw new HttpError(
            409,
            `Together these models have more than ${SITE_LINK_LIMIT} links to other sites. Remove some first.`,
            "SITE_LINK_LIMIT",
          );
        }
        await tx.printSiteLink.createMany({
          data: joining.map(({ provider, externalId, url, addedBy, createdAt }) => ({
            provider,
            externalId,
            url,
            addedBy,
            createdAt,
            printId: primary.id,
          })),
        });

        await tx.printRecord.updateMany({ where: { printId: { in: otherIds } }, data: { printId: primary.id } });

        const memberships = await tx.collectionItem.findMany({
          where: { printId: { in: otherIds } },
          orderBy: { position: "asc" },
        });
        await tx.collectionItem.createMany({
          data: memberships.map(({ collectionId, position: at }) => ({
            collectionId,
            printId: primary.id,
            position: at,
          })),
          skipDuplicates: true,
        });

        const viewed = current.flatMap((print) => print.lastViewedAt ?? []);
        const printCount = current.reduce((sum, print) => sum + print.printCount, 0);
        // A printed model isn't asked, and removing its records later mustn't bring an old question back.
        const asked = printCount
          ? undefined
          : current
              .filter((print) => print.printAskAt)
              .toSorted((a, b) => b.printAskAt!.getTime() - a.printAskAt!.getTime())[0];
        await tx.print.update({
          where: { id: primary.id },
          data: {
            notes,
            tags: normalizeTags(current.flatMap((print) => print.tags)),
            creator: current.find((print) => print.creator)?.creator ?? null,
            favoritedAt: current.find((print) => print.favoritedAt)?.favoritedAt ?? null,
            lastViewedAt: viewed.length ? new Date(Math.max(...viewed.map((date) => date.getTime()))) : null,
            viewCount: current.reduce((sum, print) => sum + print.viewCount, 0),
            printCount,
            printAskAt: asked?.printAskAt ?? null,
            printAskKind: asked?.printAskKind ?? null,
            ...(adoptedPrepared ? { preparedFileId: adoptedPrepared } : {}),
            // With the change itself, so a suggestion written from the old description can't outlive it.
            ...(notes === keptNow.notes ? {} : FORGOTTEN_AI_DESCRIPTION),
          },
        });
        // Duplicates go after the commit, each as any model does, with the files it still has.
        // What they counted is the kept model's now: one that can't be removed mustn't bring it again when merged again.
        if (dup) await tx.print.updateMany({ where: { id: { in: otherIds } }, data: { printCount: 0, viewCount: 0 } });
        else await tx.print.deleteMany({ where: { id: { in: otherIds } } });
        return gallery.at(0);
      },
      // Sequential writes, per plate and picture of every model.
      { timeout: 60_000 },
    ),
  );

  // The merge stands from here on, so nothing below fails it.
  const didNot = (step: string) => (error: unknown) => log.warn(`couldn't ${step}`, { print: primary.id, error });
  const left = new Set<string>();
  if (dup) {
    const compared = new Map([...dup.hashed].map(([abs, { stamp }]) => [abs, stamp]));
    // In this turn, so nothing is added to one between its part moving and its going.
    for (const other of others) {
      try {
        await removeModelIn(lane, other.id, compared);
      } catch (error) {
        left.add(other.id);
        log.warn("couldn't remove a merged duplicate", { print: other.id, error });
      }
    }
  }
  for (const other of others.filter((model) => !left.has(model.id))) {
    for (const plate of other.plates) await removeAsset(other.assetsPath, plateThumbFile(plate.id));
    await removeAssetHome(other.assetsPath, ownerIds(other)).catch(didNot("clear a merged model's pictures"));
  }
  return { primary, others, home, cover, left };
}
