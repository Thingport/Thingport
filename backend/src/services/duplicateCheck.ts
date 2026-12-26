import { prisma } from "../db";
import { createLogger } from "../logger";
import { duplicateSets } from "./duplicateModels";
import { hashOne } from "./fileReuseBackfill";
import { createNotification } from "./notificationService";
import { currentStorageMove } from "./storageMoveService";
import { STORED } from "./storedContent";

// Reading the model files stored before a hash was kept for each, in the background, so the duplicates among them can
// be told (duplicateModels.ts). It only reads files and records what it read; it starts when someone asks, never by
// itself, as it reads every such file once. One person's files, or everyone's for an admin. Progress is kept in memory
// for the page to poll: a restart ends a check, and asking again carries on with the files still without a hash.

const log = createLogger("duplicate-check");
const PAGE = 500;
const EVERYONE = "*";

export type DuplicateCheck = {
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  /** Files without a hash when it started. */
  total: number;
  done: number;
  /** Files whose hash was recorded. */
  hashed: number;
  /** Files that couldn't be read: gone, or not a regular file in the storage folder. */
  skipped: number;
  /** It ended early on an error; the server log says what. */
  failed: boolean;
};

const checks = new Map<string, DuplicateCheck>();

/** The check of this person's files, or of everyone's with no `userId`: the one running, else the last one. A person
 *  is shown everyone's while it runs, as it reads their files too, but not its numbers, which count other people's. */
export function currentDuplicateCheck(userId: string | null): DuplicateCheck | null {
  const everyone = checks.get(EVERYONE) ?? null;
  if (userId === null) return everyone;
  const own = checks.get(userId) ?? null;
  if (own?.running || !everyone?.running) return own;
  return { ...everyone, total: 0, done: 0, hashed: 0, skipped: 0 };
}

/** Starts a check, or answers with the one already reading these files. */
export function startDuplicateCheck(userId: string | null): DuplicateCheck {
  const going = currentDuplicateCheck(userId);
  if (going?.running) return going;
  const state: DuplicateCheck = {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: 0,
    done: 0,
    hashed: 0,
    skipped: 0,
    failed: false,
  };
  checks.set(userId ?? EVERYONE, state);
  void run(state, userId);
  return state;
}

/** A check as the API answers with it. */
export function duplicateCheckOut(check: DuplicateCheck | null) {
  if (!check) return null;
  return {
    running: check.running,
    started_at: check.startedAt,
    finished_at: check.finishedAt,
    total: check.total,
    done: check.done,
    hashed: check.hashed,
    skipped: check.skipped,
    failed: check.failed,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(state: DuplicateCheck, userId: string | null): Promise<void> {
  // Whose files it read: they're told when that found duplicates.
  const owners = new Set<string>();
  try {
    const where = {
      contentSha256: null,
      ...STORED.plate.managed,
      print: { toolId: null, ...(userId === null ? {} : { userId }) },
    };
    state.total = await prisma.plate.count({ where });
    let after = "";
    for (;;) {
      const rows = await prisma.plate.findMany({
        where: { ...where, id: { gt: after } },
        orderBy: { id: "asc" },
        take: PAGE,
        // What hashOne reads a plate by (STORED.plate.select), and whose it is.
        select: { id: true, storagePath: true, sourcePath: true, print: { select: { userId: true } } },
      });
      if (!rows.length) break;
      for (const row of rows) {
        // A move changes where files are: a file read mid-move would only be skipped, so wait for it, then read the rows
        // again, as they say where the files were.
        if (currentStorageMove()?.running) {
          while (currentStorageMove()?.running) await sleep(1000);
          break;
        }
        // A person's own check is reading theirs: left to it, so no file is read twice and they're told once.
        if (userId === null && checks.get(row.print.userId)?.running) {
          state.done += 1;
          after = row.id;
          continue;
        }
        try {
          const result = await hashOne("plate", row);
          if (result === true) {
            state.hashed += 1;
            owners.add(row.print.userId);
          } else {
            log.debug("left a model file unread", { plate: row.id, reason: result });
            state.skipped += 1;
          }
        } catch (error) {
          log.warn("couldn't read a model file", { plate: row.id, error });
          state.skipped += 1;
        }
        state.done += 1;
        after = row.id;
      }
    }
    log.info("model files checked for duplicates", { hashed: state.hashed, skipped: state.skipped });
  } catch (error) {
    log.error("checking for duplicate models failed", { error });
    state.failed = true;
  } finally {
    // Before it ends, so whoever waits for the end finds the notification made.
    for (const owner of owners) await notifyFound(owner).catch((error) => log.warn("couldn't notify", { error }));
    state.running = false;
    state.finishedAt = new Date().toISOString();
  }
}

/** Tells a person whose files were read that they have duplicates, if they do. */
async function notifyFound(userId: string): Promise<void> {
  const { total } = await duplicateSets(userId);
  if (!total) return;
  await createNotification(userId, {
    type: "general",
    title: total === 1 ? "1 set of duplicate models found" : `${total} sets of duplicate models found`,
    message: { key: "duplicatesFound", values: { count: total } },
    internalPath: "/models?manage=duplicates",
  });
}
