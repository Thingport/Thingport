import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { createKeyedLock } from "../utils/concurrency";
import { createNotification } from "./notificationService";
import { detectProvider, MANIFESTS } from "../providers/index.generated";

/** Lists names for a notification body, shortening long lists to the first few. */
export function nameList(names: string[], max = 5): string {
  return firstFew(
    names.map((name) => `"${name}"`),
    names.length,
    max,
  );
}

/** `total`: how many there are, where `entries` may hold only the first of them. */
function firstFew(entries: string[], total: number, max = 5): string {
  const shown = entries.slice(0, max);
  const more = total - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

export type ImportOutcome = "created" | "profile_added" | "already_imported";

const MERGE_WINDOW_MS = 10 * 60 * 1000;
const SINGLE_IMPORT_GROUP = "single-import";
const MAX_GROUP_ITEMS = 200;

type ImportGroup = { key: typeof SINGLE_IMPORT_GROUP; items: { id: string; name: string }[] };

/** The stored JSON is checked, not trusted: anything malformed just starts a new notification. */
function readImportGroup(value: unknown): ImportGroup | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { key, items } = value as Record<string, unknown>;
  if (key !== SINGLE_IMPORT_GROUP || !Array.isArray(items)) return null;
  const valid = items.filter(
    (item): item is { id: string; name: string } =>
      Boolean(item) && typeof item.id === "string" && typeof item.name === "string",
  );
  return { key, items: valid };
}

// Two imports finishing together would otherwise both miss, or both rewrite, the same notification.
const withUserLock = createKeyedLock();

// Single imports notify whether or not anyone is still waiting: a closed tab or extension, or a proxy
// timing out, would otherwise lose the result.
/** `replacesFailure`: a second try of the link, whose first one failed only for it to be tried again (Thingport Grab's,
 *  with an NSFW Thingiverse Thing read in the user's tab): once it imports, that failure isn't how it ended, so the
 *  link's unread "Couldn't import" notifications from the last few minutes are taken back. */
export async function notifySingleImport(
  userId: string,
  url: string,
  result: { printId: string; name: string; outcome: ImportOutcome } | { error: string; internalPath?: string },
  { replacesFailure = false }: { replacesFailure?: boolean } = {},
): Promise<void> {
  if (replacesFailure && !("error" in result)) {
    await prisma.notification.deleteMany({
      where: {
        userId,
        type: "import",
        externalUrl: url,
        readAt: null,
        createdAt: { gte: new Date(Date.now() - MERGE_WINDOW_MS) },
        message: { path: ["key"], equals: "importFailed" },
      },
    });
  }
  if ("error" in result) {
    await createNotification(userId, {
      type: "import",
      title: "Couldn't import a model",
      message: { key: "importFailed" },
      body: result.error,
      externalUrl: url,
      internalPath: result.internalPath,
    });
    return;
  }
  if (result.outcome === "already_imported") {
    await createNotification(userId, {
      type: "import",
      title: `"${result.name}" is already in your library`,
      message: { key: "alreadyInLibrary", values: { name: result.name } },
      externalUrl: url,
      internalPath: `/models/${result.printId}`,
    });
    return;
  }
  const item = { id: result.printId, name: result.name };
  await withUserLock(userId, async () => {
    // Imports one after another fold into the newest notification while it's unread and recent, and
    // nothing else has come in since.
    const latest = await prisma.notification.findFirst({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const group = readImportGroup(latest?.group);
    if (latest && group && !latest.readAt && Date.now() - latest.createdAt.getTime() < MERGE_WINDOW_MS) {
      const items = [...group.items.filter((i) => i.id !== item.id), item].slice(-MAX_GROUP_ITEMS);
      await prisma.notification.update({
        where: { id: latest.id },
        data: {
          title: items.length === 1 ? latest.title : `Imported ${items.length} models`,
          message:
            items.length === 1
              ? (latest.message ?? Prisma.DbNull)
              : { key: "importedModels", values: { count: items.length } },
          body: items.length === 1 ? latest.body : `${nameList(items.map((i) => i.name))}.`,
          externalUrl: items.length === 1 ? latest.externalUrl : null,
          internalPath: items.length === 1 ? latest.internalPath : "/models",
          group: { key: SINGLE_IMPORT_GROUP, items },
        },
      });
      return;
    }
    await createNotification(userId, {
      type: "import",
      title:
        result.outcome === "profile_added"
          ? `Added another print profile to "${result.name}"`
          : `Imported "${result.name}"`,
      message: { key: result.outcome === "profile_added" ? "profileAdded" : "imported", values: { name: result.name } },
      externalUrl: url,
      internalPath: `/models/${result.printId}`,
      group: { key: SINGLE_IMPORT_GROUP, items: [item] },
    });
  });
}

/** One notification for a whole upload: a single request's, or a browser batch's summary. */
/**
 * How a model came to be, which is what its notification calls it.
 *
 * A model generated from a script, or built by a tool, was never a file anyone had: calling that "uploaded"
 * describes the one step the person didn't take. The notification's `type` stays "upload" either way -- that
 * is the feed's category, and these do arrive the same way.
 */
export type UploadOrigin = "upload" | "generated" | "created";

const ORIGIN_WORDS: Record<UploadOrigin, { done: string; failed: string }> = {
  upload: { done: "Uploaded", failed: "upload" },
  // Generating and building happen in the browser; what can fail by the time this is written is the saving.
  generated: { done: "Generated", failed: "save" },
  created: { done: "Created", failed: "save" },
};

export async function notifyUpload(
  userId: string,
  uploaded: { id: string; name: string }[],
  /** `count` where the files that didn't make it are fewer models than they are files -- several of them can
   *  belong to one model -- and the names are still what the body lists. */
  failed: { names: string[]; count?: number; reason?: string } = { names: [] },
  origin: UploadOrigin = "upload",
): Promise<void> {
  const lost = failed.count ?? failed.names.length;
  const total = uploaded.length + lost;
  if (!total) return;
  const words = ORIGIN_WORDS[origin] ?? ORIGIN_WORDS.upload;
  if (!uploaded.length) {
    await createNotification(userId, {
      type: "upload",
      title: total === 1 ? `Couldn't ${words.failed} a model` : `Couldn't ${words.failed} ${total} models`,
      body: [nameList(failed.names), failed.reason].filter(Boolean).join(": "),
    });
    return;
  }
  const title =
    uploaded.length === 1 && !lost
      ? `${words.done} "${uploaded[0].name}"`
      : lost
        ? `${words.done} ${uploaded.length} of ${total} models`
        : `${words.done} ${uploaded.length} models`;
  const parts: string[] = [];
  if (uploaded.length > 1) parts.push(`${nameList(uploaded.map((p) => p.name))}.`);
  if (lost) {
    const reason = failed.reason ? `: ${failed.reason.replace(/\.$/, "")}` : "";
    parts.push(`Couldn't ${words.failed} ${nameList(failed.names)}${reason}.`);
  }
  await createNotification(userId, {
    type: "upload",
    title,
    body: parts.join(" ") || null,
    internalPath: uploaded.length === 1 ? `/models/${uploaded[0].id}` : "/models",
  });
}

/** The models a run went on without: how many, and as many of them as its client named. */
export type SetAsideModels = {
  counts: Partial<Record<SetAsideReason, number>>;
  models: { name: string; reason: SetAsideReason; error?: string | null }[];
};
/** `print_only`: its licence leaves it no file. `failed`: nothing of it came in. `profiles`: it's in the library, but
 *  not with every print profile asked for. */
export const SET_ASIDE_REASONS = ["print_only", "failed", "profiles"] as const;
export type SetAsideReason = (typeof SET_ASIDE_REASONS)[number];

const SET_ASIDE_WORDS: Record<SetAsideReason, string> = {
  print_only: "print-only, no file to download",
  failed: "couldn't be imported",
  profiles: "missing some print profiles",
};

/** "1 print-only, no file to download: "A".", a sentence for each reason, with what went wrong with each model, or once
 *  where it was the same for all. */
function setAsideParts({ counts, models }: SetAsideModels): string[] {
  return SET_ASIDE_REASONS.flatMap((reason) => {
    const count = counts[reason] ?? 0;
    if (!count) return [];
    const named = models.filter((model) => model.reason === reason);
    if (!named.length) return [`${count} ${SET_ASIDE_WORDS[reason]}.`];
    const why = (error: string | null | undefined) =>
      error && reason !== "print_only" ? ` (${error.replace(/\.$/, "")})` : "";
    const same = named.every((model) => model.error === named[0].error);
    const list = named.map((model) => `"${model.name}"${same ? "" : why(model.error)}`);
    return [`${count} ${SET_ASIDE_WORDS[reason]}: ${firstFew(list, count)}${same ? why(named[0].error) : ""}.`];
  });
}

/** A client-driven run of single imports, summed up once at its end. */
export async function notifyImportRun(
  userId: string,
  run: {
    sourceUrl: string;
    total: number;
    prints: { id: string; name: string }[];
    collectionId: string | null;
    stopped: string | null;
    setAside?: SetAsideModels | null;
  },
): Promise<void> {
  const imported = run.prints.length;
  const parts: string[] = [];
  if (imported) parts.push(`${nameList(run.prints.map((p) => p.name))}.`);
  if (run.setAside) parts.push(...setAsideParts(run.setAside));
  if (run.stopped) parts.push(`Stopped early: ${run.stopped}`);
  const site = detectProvider(run.sourceUrl);
  await createNotification(userId, {
    type: "import",
    title: `Imported ${imported} of ${run.total} models${site ? ` from ${MANIFESTS[site].name}` : ""}`,
    // Counted by the total: "of 21 models" takes the total's plural form, whatever was imported.
    message: site
      ? { key: "importRunFrom", values: { done: imported, count: run.total, site: MANIFESTS[site].name } }
      : { key: "importRun", values: { done: imported, count: run.total } },
    body: parts.join(" ") || null,
    externalUrl: run.sourceUrl,
    internalPath: run.collectionId
      ? `/models/collections/${run.collectionId}`
      : imported === 1
        ? `/models/${run.prints[0].id}`
        : null,
  });
}
