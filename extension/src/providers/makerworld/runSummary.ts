// The one notification a guided collection import ends with, and what goes with it: the models a sync should still
// bring in. Kept until the instance has taken it, as a run can end because the instance can't be reached, and a sync
// would never learn of those models otherwise.

import { ApiError, apiCall } from "../../background/api";
import { getStoredConfig } from "../../background/config";
import type { MakerworldJob, MakerworldSetAside } from "../../shared/messages";
import { parseMakerworldModelUrl } from "./urls.generated";

const UNSENT_STORAGE_KEY = "makerworldUnsentSummaries";
// The latest runs', in case the instance they're for is never reached again.
const MAX_UNSENT = 5;
// The summary names this many of the models set aside, and counts them all.
const SET_ASIDE_NAMED = 50;
// The instance won't take it however often it's asked: an older one has no such endpoint, or it finds it invalid.
const REFUSED_STATUSES = new Set([400, 404, 413, 422]);

type Unsent = { id: string; account: string; body: Record<string, unknown> };

/** What the summary says of the models set aside. */
function setAsideSummary(setAside: MakerworldSetAside[]) {
  if (!setAside.length) return null;
  const counts: Partial<Record<MakerworldSetAside["reason"], number>> = {};
  for (const { reason } of setAside) counts[reason] = (counts[reason] ?? 0) + 1;
  const models = setAside.slice(0, SET_ASIDE_NAMED).map(({ name, reason, error }) => ({
    name: name.slice(0, 200),
    reason,
    error: error?.slice(0, 200) ?? null,
  }));
  return { counts, models };
}

/** Whose summaries can go out now: one is only for the instance and user its run imported to. */
async function currentAccount(): Promise<string> {
  const { instanceUrl, email } = await getStoredConfig();
  // The instance takes an email in any case.
  return `${instanceUrl ?? ""}|${(email ?? "").toLowerCase()}`;
}

async function readUnsent(): Promise<Unsent[]> {
  const stored = await chrome.storage.local.get(UNSENT_STORAGE_KEY);
  return (stored[UNSENT_STORAGE_KEY] as Unsent[] | undefined) ?? [];
}

let changes: Promise<unknown> = Promise.resolve();

/** One change at a time, so none is made to a list another has since replaced. */
function changeUnsent(change: (unsent: Unsent[]) => Unsent[]): Promise<void> {
  const changed = changes.then(async () => {
    const unsent = change(await readUnsent());
    if (unsent.length) await chrome.storage.local.set({ [UNSENT_STORAGE_KEY]: unsent });
    else await chrome.storage.local.remove(UNSENT_STORAGE_KEY);
  });
  changes = changed.catch(() => undefined);
  return changed;
}

async function sendAll(): Promise<void> {
  const account = await currentAccount();
  for (const { id, body } of (await readUnsent()).filter((unsent) => unsent.account === account)) {
    // Another may have signed in while the one before was on its way.
    if ((await currentAccount()) !== account) return;
    try {
      await apiCall("POST", "/import/summary", body);
    } catch (err) {
      if (!(err instanceof ApiError) || !REFUSED_STATUSES.has(err.status)) return;
    }
    await changeUnsent((unsent) => unsent.filter((other) => other.id !== id));
  }
}

let sending: Promise<void> | null = null;

/** Sends what an earlier run couldn't. Never throws: what fails waits for the next page. */
export function sendUnsentSummaries(): Promise<void> {
  sending ??= sendAll()
    .catch(() => undefined)
    .finally(() => {
      sending = null;
    });
  return sending;
}

/** One notification for the whole run, instead of one per model. `unreached`: the models a run that stopped by itself
 *  never got to, for a sync of the collection to bring in. An older instance leaves out what it doesn't know. */
export async function sendRunSummary(
  job: MakerworldJob,
  stopped: string | null,
  unreached: string[] = [],
): Promise<void> {
  const body = {
    source_url: job.originalUrl,
    total: job.total,
    print_ids: job.printIds ?? [],
    collection_id: job.collectionId,
    // The most the instance takes.
    stopped: stopped?.slice(0, 500) ?? null,
    set_aside: setAsideSummary(job.setAside ?? []),
    unreached_ids: unreached.flatMap((url) => parseMakerworldModelUrl(url)?.designId ?? []),
  };
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const account = await currentAccount();
  await changeUnsent((unsent) => [...unsent, { id, account, body }].slice(-MAX_UNSENT));
  // One already on its way read the list before this was added.
  await sending;
  await sendUnsentSummaries();
}
