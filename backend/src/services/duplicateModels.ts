import { Prisma, type Plate, type PreviewImage, type Print } from "@prisma/client";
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

/** The models offered beside one: past this, the ones sure to be the same design, then the oldest. */
const MAX_DUPLICATES = 20;
/** The sets one list holds: past this it says how many there are, and shows the oldest. */
const MAX_SETS = 200;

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
  /** Whether it has a prepared print, which comes along with its files. */
  prepared_print: boolean;
  /** The pages it's known by on other sites: the one it was imported from, then its links. */
  pages: { provider: string; id: string }[];
  /** Its own pictures, without the renders Thingport drew. */
  pictures: number;
  print_count: number;
  has_share_link: boolean;
  created_at: string;
  /** How its files stand to the asked model's; null on the asked model. */
  match: DuplicateMatch | null;
};

export type PrintDuplicatesOut = { model: DuplicateModelOut; duplicates: DuplicateModelOut[] };

/** One set: its oldest model and the models that share a file with it. `owner` only in the list of everyone's. */
export type DuplicateSetOut = PrintDuplicatesOut & { owner?: { id: string; name: string } };

export type DuplicateSetsOut = {
  sets: DuplicateSetOut[];
  /** How many sets there are; more than `sets` holds past its limit. */
  total: number;
  /** Model files with no hash on record, so nothing says yet whether another model has them. */
  unchecked: number;
};

/** A plate's file by its content, or null where it isn't known: not hashed, empty, or a tool's file the plate reads.
 *  The hash alone: the size on record is from when the file was stored, and it may have been edited since. */
export function contentKey(plate: Pick<Plate, "contentSha256" | "size" | "sourcePath">): string | null {
  return plate.size > 0 && plate.sourcePath === null ? plate.contentSha256 : null;
}

type PlateContent = Pick<Plate, "id" | "contentSha256" | "size" | "sourcePath">;

/** A model's files as a set: a file whose content isn't known is one no other model has. */
function contentOf(plates: PlateContent[]): Set<string> {
  return new Set(plates.map((plate) => contentKey(plate) ?? `row:${plate.id}`));
}

/** How two models' files stand, or null when they share none. */
export function matchOf(a: ReadonlySet<string>, b: ReadonlySet<string>): DuplicateMatch | null {
  const shared = [...a].filter((key) => b.has(key)).length;
  if (!shared) return null;
  if (shared === a.size && shared === b.size) return "same";
  return shared === a.size || shared === b.size ? "contains" : "partial";
}

/** At most MAX_DUPLICATES of `models`, in their order: when there are more, one sharing only some files goes before one
 *  sure to be the same design does. */
function mostAlike<T>(models: T[], matchWith: (model: T) => DuplicateMatch | null): T[] {
  if (models.length <= MAX_DUPLICATES) return models;
  const partial: T[] = [];
  const sure: T[] = [];
  for (const model of models) (matchWith(model) === "partial" ? partial : sure).push(model);
  const kept = new Set([...sure, ...partial].slice(0, MAX_DUPLICATES));
  return models.filter((model) => kept.has(model));
}

const WITH_FILES = {
  plates: { orderBy: { position: "asc" } },
  previewImages: { orderBy: { position: "asc" } },
  shareLink: { select: { id: true } },
  siteLinks: { select: { provider: true, externalId: true }, orderBy: { createdAt: "asc" } },
  _count: { select: { files: { where: { role: "SUPPORTING" } } } },
} as const;

type Listed = Print & {
  plates: Plate[];
  previewImages: PreviewImage[];
  shareLink: { id: string } | null;
  siteLinks: { provider: string; externalId: string }[];
  _count: { files: number };
};

function toOut(print: Listed, match: DuplicateMatch | null): DuplicateModelOut {
  const home = print.assetsPath;
  const first = print.plates[0];
  const { sourceProvider, sourceExternalId } = print;
  const source = sourceProvider && sourceExternalId ? [{ provider: sourceProvider, externalId: sourceExternalId }] : [];
  return {
    id: print.id,
    name: print.title || print.name,
    source_provider: print.sourceProvider,
    thumb_url:
      coverThumbUrl(galleryCover(print.previewImages, home), home) ?? (first ? plateThumbUrl(first.id, home) : null),
    files: print.plates.map((plate) => ({ name: plate.filename, key: contentKey(plate), size: plate.size })),
    supporting_files: print._count.files,
    prepared_print: print.preparedFileId !== null,
    pages: [...source, ...print.siteLinks].map(({ provider, externalId }) => ({ provider, id: externalId })),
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
  return { model, duplicates: mostAlike(duplicates, (other) => other.match) };
}

/** Remembers that the user's model and each of `otherIds` aren't duplicates, so they aren't offered as such again. */
export async function dismissDuplicates(userId: string, printId: string, otherIds: string[]): Promise<void> {
  const ids = [...new Set(otherIds)].filter((id) => id !== printId);
  const owned = await prisma.print.count({ where: { id: { in: [printId, ...ids] }, userId } });
  if (owned !== ids.length + 1) throw new HttpError(404, "Print not found");
  await prisma.duplicateDismissal.createMany({ data: ids.map((id) => pairOf(printId, id)), skipDuplicates: true });
}

// --- Every set of one person, or of everyone ---

/** The models that hold a file another model of the same person holds too, by what's on record: nothing is read. */
async function sharingIds(userId: string | null): Promise<string[]> {
  const mine = userId === null ? Prisma.empty : Prisma.sql`AND pr."userId" = ${userId}`;
  const rows = await prisma.$queryRaw<{ printId: string }[]>`
    WITH own AS (
      SELECT p."printId", p."contentSha256" AS sha, pr."userId"
        FROM "Plate" p JOIN "Print" pr ON pr."id" = p."printId"
        WHERE p."contentSha256" IS NOT NULL AND p."size" > 0 AND p."sourcePath" IS NULL AND pr."toolId" IS NULL ${mine}
    ), shared AS (
      SELECT sha, "userId" FROM own GROUP BY sha, "userId" HAVING count(DISTINCT "printId") > 1
    )
    SELECT DISTINCT own."printId" FROM own JOIN shared USING (sha, "userId")`;
  return rows.map((row) => row.printId);
}

/** The ids in lists a query takes: a library can have more models in sets than one query has room for. */
function chunksOf<T>(items: T[], size = 5000): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < items.length; at += size) chunks.push(items.slice(at, at + size));
  return chunks;
}

/** A model by what the sets are told from. */
type Light = { id: string; userId: string; at: number; content: Set<string> };

/**
 * The sets of duplicate models of one person, or of everyone with no `userId`: the oldest model first, with every
 * model not yet in a set that shares a file with it, so a model is in one set and a set is what merging into its
 * oldest takes. A model that only shares with one already in an older set waits for that set to be merged. Pairs
 * their owner said aren't duplicates are left apart. Nothing is read from disk: files without a hash count in
 * `unchecked` until a check reads them (duplicateCheck.ts). In the list of everyone's, a model that isn't `viewerId`'s
 * comes without its picture, which only its owner is served.
 */
export async function duplicateSets(userId: string | null, viewerId = userId): Promise<DuplicateSetsOut> {
  const mine = userId === null ? {} : { userId };
  const unchecked = await prisma.plate.count({
    where: { contentSha256: null, sourcePath: null, print: { toolId: null, ...mine } },
  });
  const ids = await sharingIds(userId);
  if (!ids.length) return { sets: [], total: 0, unchecked };

  const light: Light[] = [];
  const dismissed = new Set<string>();
  for (const chunk of chunksOf(ids)) {
    const [models, pairs] = await Promise.all([
      prisma.print.findMany({
        where: { id: { in: chunk }, toolId: null, ...mine },
        select: {
          id: true,
          userId: true,
          createdAt: true,
          plates: { select: { id: true, contentSha256: true, size: true, sourcePath: true } },
        },
      }),
      prisma.duplicateDismissal.findMany({ where: { printAId: { in: chunk } } }),
    ]);
    for (const pair of pairs) dismissed.add(`${pair.printAId}:${pair.printBId}`);
    for (const model of models) {
      light.push({
        id: model.id,
        userId: model.userId,
        at: model.createdAt.getTime(),
        content: contentOf(model.plates),
      });
    }
  }
  const byAge = light.toSorted((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const apart = (a: string, b: string) => dismissed.has(a < b ? `${a}:${b}` : `${b}:${a}`);

  // Who holds each file, per person: the same file in two people's libraries is nobody's duplicate.
  const holders = new Map<string, Light[]>();
  for (const model of byAge) {
    for (const key of model.content) {
      const list = holders.get(`${model.userId}:${key}`);
      if (list) list.push(model);
      else holders.set(`${model.userId}:${key}`, [model]);
    }
  }
  const age = new Map(byAge.map((model, index) => [model.id, index]));
  const placed = new Set<string>();
  const found: { first: string; others: string[] }[] = [];
  for (const model of byAge) {
    if (placed.has(model.id)) continue;
    const others = new Map<string, Light>();
    for (const key of model.content) {
      for (const other of holders.get(`${model.userId}:${key}`) ?? []) {
        if (other.id !== model.id && !placed.has(other.id) && !apart(model.id, other.id)) others.set(other.id, other);
      }
    }
    if (!others.size) continue;
    // In the order they were made, as the model page lists them.
    const listed = mostAlike(
      [...others.values()].toSorted((a, b) => age.get(a.id)! - age.get(b.id)!),
      (other) => matchOf(model.content, other.content),
    );
    placed.add(model.id);
    for (const other of listed) placed.add(other.id);
    found.push({ first: model.id, others: listed.map((other) => other.id) });
  }

  const shown = found.slice(0, MAX_SETS);
  const full = new Map<string, Listed & { user?: { id: string; displayName: string } }>();
  for (const chunk of chunksOf(shown.flatMap((set) => [set.first, ...set.others]))) {
    const models = await prisma.print.findMany({
      where: { id: { in: chunk }, toolId: null, ...mine },
      include: userId === null ? { ...WITH_FILES, user: { select: { id: true, displayName: true } } } : WITH_FILES,
    });
    for (const model of models) full.set(model.id, model);
  }
  const out = (model: Listed, match: DuplicateMatch | null): DuplicateModelOut => {
    const listed = toOut(model, match);
    return model.userId === viewerId ? listed : { ...listed, thumb_url: null };
  };
  const sets = shown.flatMap((set): DuplicateSetOut[] => {
    const first = full.get(set.first);
    if (!first) return [];
    const own = contentOf(first.plates);
    const duplicates = set.others.flatMap((id) => {
      const other = full.get(id);
      const match = other && matchOf(own, contentOf(other.plates));
      return other && match ? [out(other, match)] : [];
    });
    if (!duplicates.length) return [];
    const owner = first.user && { id: first.user.id, name: first.user.displayName };
    return [{ model: out(first, null), duplicates, ...(owner ? { owner } : {}) }];
  });
  // A set whose models went meanwhile isn't one any more.
  return { sets, total: found.length - (shown.length - sets.length), unchecked };
}
