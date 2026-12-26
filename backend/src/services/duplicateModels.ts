import type { Plate, PreviewImage, Print } from "@prisma/client";
import { prisma } from "../db";
import { coverThumbUrl, galleryCover, plateThumbUrl } from "../dto";
import { createLogger } from "../logger";
import { HttpError } from "../utils/fileUtils";
import { plateContentSha256 } from "./importService";

// One person's models that hold the same model files: a design imported from two sites, or uploaded and then imported.
// Told by content, so it works on any disk: two plates whose files hash the same are one file, whatever they're named.
// Supporting files and pictures don't count, as a licence text or a logo is in models with nothing else in common.
// What's found is only offered: the merge reads the files again before it removes one (modelMergeService.ts).

const log = createLogger("duplicate-models");

/** The models offered beside one: past this the page lists the oldest. */
const MAX_DUPLICATES = 20;

/** "same": each has every file of the other. "contains": one has every file of the other, and more. "partial": they
 *  share some, and each has files the other lacks. */
export type DuplicateMatch = "same" | "contains" | "partial";

export type DuplicateModelOut = {
  id: string;
  name: string;
  source_provider: string | null;
  thumb_url: string | null;
  /** Its model files. `key` is the same for the same content in any model, and null for a file that wasn't read. */
  files: { name: string; key: string | null; size: number }[];
  supporting_files: number;
  /** Its own pictures, without the renders Thingport drew. */
  pictures: number;
  print_count: number;
  has_share_link: boolean;
  created_at: string;
  /** How its files stand to the asked model's; null on the asked model. */
  match: DuplicateMatch | null;
};

export type PrintDuplicatesOut = { model: DuplicateModelOut; duplicates: DuplicateModelOut[] };

/** A plate's file by its content, or null where it isn't known: not hashed, empty, or a tool's file the plate reads. */
export function contentKey(plate: Pick<Plate, "contentSha256" | "size" | "sourcePath">): string | null {
  return plate.contentSha256 && plate.size > 0 && plate.sourcePath === null
    ? `${plate.contentSha256}:${plate.size}`
    : null;
}

/** A model's files as a set: a file whose content isn't known is one no other model has. */
function contentOf(plates: Plate[]): Set<string> {
  return new Set(plates.map((plate) => contentKey(plate) ?? `row:${plate.id}`));
}

/** How two models' files stand, or null when they share none. */
export function matchOf(a: ReadonlySet<string>, b: ReadonlySet<string>): DuplicateMatch | null {
  const shared = [...a].filter((key) => b.has(key)).length;
  if (!shared) return null;
  if (shared === a.size && shared === b.size) return "same";
  return shared === a.size || shared === b.size ? "contains" : "partial";
}

const WITH_FILES = {
  plates: { orderBy: { position: "asc" } },
  previewImages: { orderBy: { position: "asc" } },
  shareLink: { select: { id: true } },
  _count: { select: { files: { where: { role: "SUPPORTING" } } } },
} as const;

type Listed = Print & {
  plates: Plate[];
  previewImages: PreviewImage[];
  shareLink: { id: string } | null;
  _count: { files: number };
};

function toOut(print: Listed, match: DuplicateMatch | null): DuplicateModelOut {
  const home = print.assetsPath;
  const first = print.plates[0];
  return {
    id: print.id,
    name: print.title || print.name,
    source_provider: print.sourceProvider,
    thumb_url:
      coverThumbUrl(galleryCover(print.previewImages, home), home) ?? (first ? plateThumbUrl(first.id, home) : null),
    files: print.plates.map((plate) => ({ name: plate.filename, key: contentKey(plate), size: plate.size })),
    supporting_files: print._count.files,
    pictures: print.previewImages.filter((image) => !image.generated).length,
    print_count: print.printCount,
    has_share_link: print.shareLink !== null,
    created_at: print.createdAt.toISOString(),
    match,
  };
}

/** The pair's row: the smaller id first. */
const pairOf = (a: string, b: string) => (a < b ? { printAId: a, printBId: b } : { printAId: b, printBId: a });

async function dismissedWith(printId: string): Promise<Set<string>> {
  const rows = await prisma.duplicateDismissal.findMany({
    where: { OR: [{ printAId: printId }, { printBId: printId }] },
  });
  return new Set(rows.map((row) => (row.printAId === printId ? row.printBId : row.printAId)));
}

/** Records the hash of each of the model's files that has none yet, so it can be found by it. */
async function hashUnread(plates: Plate[]): Promise<void> {
  for (const plate of plates) {
    if (plate.sourcePath !== null || plate.contentSha256) continue;
    try {
      plate.contentSha256 = await plateContentSha256(plate);
    } catch (error) {
      // Left unread: it then counts as a file no other model has.
      log.warn("couldn't hash a model file", { plate: plate.id, error });
    }
  }
}

/** The user's other models that share a model file with this one, the oldest first, without the pairs they said
 *  aren't duplicates. Null when the model isn't theirs. A tool's model has none: it isn't theirs to merge. */
export async function duplicatesOf(userId: string, printId: string): Promise<PrintDuplicatesOut | null> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId }, include: WITH_FILES });
  if (!print) return null;
  if (print.toolId) return { model: toOut(print, null), duplicates: [] };
  await hashUnread(print.plates);
  const model = toOut(print, null);
  const hashes = [...new Set(print.plates.flatMap((plate) => (contentKey(plate) ? [plate.contentSha256!] : [])))];
  if (!hashes.length) return { model, duplicates: [] };

  const [hits, dismissed] = await Promise.all([
    prisma.plate.findMany({
      where: {
        contentSha256: { in: hashes },
        sourcePath: null,
        printId: { not: printId },
        print: { userId, toolId: null },
      },
      select: { printId: true },
      distinct: ["printId"],
    }),
    dismissedWith(printId),
  ]);
  const ids = hits.map((hit) => hit.printId).filter((id) => !dismissed.has(id));
  if (!ids.length) return { model, duplicates: [] };
  const others = await prisma.print.findMany({
    where: { id: { in: ids }, userId },
    include: WITH_FILES,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const own = contentOf(print.plates);
  const duplicates = others.flatMap((other) => {
    const match = matchOf(own, contentOf(other.plates));
    return match ? [toOut(other, match)] : [];
  });
  return { model, duplicates: duplicates.slice(0, MAX_DUPLICATES) };
}

/** Remembers that the user's model and each of `otherIds` aren't duplicates, so they aren't offered as such again. */
export async function dismissDuplicates(userId: string, printId: string, otherIds: string[]): Promise<void> {
  const ids = [...new Set(otherIds)].filter((id) => id !== printId);
  const owned = await prisma.print.count({ where: { id: { in: [printId, ...ids] }, userId } });
  if (owned !== ids.length + 1) throw new HttpError(404, "Print not found");
  await prisma.duplicateDismissal.createMany({ data: ids.map((id) => pairOf(printId, id)), skipDuplicates: true });
}
