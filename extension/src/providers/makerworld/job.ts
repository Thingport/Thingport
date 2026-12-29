// MakerWorld guided collection import: navigates the tab to each model's page and imports it
// there, one at a time. Real page loads pace the requests the way no config value can, which
// keeps MakerWorld's account-wide CAPTCHA from tripping.
//
// Beyond each model's own profile, its others come in as steps of their own on the same page: each
// is picked in the page's list and downloaded with its button, after the same wait as a model.
//
// A model that can't come in is set aside and named in the run's summary, and the run carries on: only what every later
// model would meet too ends it (see stepFailure.ts), or several models failing in a row.
//
// State lives in chrome.storage because an MV3 background can be suspended between steps. For the
// same reason the wait between models is counted down by the next model's page (see overlays.ts),
// not slept here: the background is killed after 30s idle.

import type { ImportStatus } from "../../shared/api";
import type {
  MakerworldJob,
  MakerworldJobError,
  MakerworldSetAside,
  Reply,
  ResolvedDownload,
} from "../../shared/messages";
import { sendToTab } from "../../shared/messages";
import { apiCall } from "../../background/api";
import { importSingle } from "../../background/importJobs";
import { type BackgroundMessages, type Handlers, senderTabId } from "../../shared/messages";
import { makerworldModelUrl, parseMakerworldModelUrl } from "./urls.generated";
import { backgroundText } from "../../background/localize";
import { showMakerworldPuzzle } from "./puzzleBackground";
import { makerworldStepKey } from "./step";
import { PageStepError, readStepFailure, type StepFailure } from "./stepFailure";

const JOB_STORAGE_KEY = "makerworldCollectionJob";
const JOB_ERROR_STORAGE_KEY = "makerworldJobError";
// tabs.sendMessage has no timeout; this is well above the content script's own worst case.
const DOWNLOAD_RESOLVE_TIMEOUT_MS = 30000;
// Before asking a model's page for its print profiles a second time.
const PROFILES_RETRY_MS = 2000;
const TITLE_TIMEOUT_MS = 2000;
// This many models in a row with nothing brought in, for no known reason of their own, end the run: MakerWorld is likely
// turning it down, and more requests would make that worse. As many of one model's profiles leave the rest of it.
const MAX_FAILED_IN_ROW = 3;
// The summary names this many of the models set aside, and counts them all.
const SET_ASIDE_NAMED = 50;

async function getJob(): Promise<MakerworldJob | null> {
  const stored = await chrome.storage.local.get(JOB_STORAGE_KEY);
  return (stored[JOB_STORAGE_KEY] as MakerworldJob | undefined) ?? null;
}

async function setJob(job: MakerworldJob | null): Promise<void> {
  if (job) await chrome.storage.local.set({ [JOB_STORAGE_KEY]: job });
  else await chrome.storage.local.remove(JOB_STORAGE_KEY);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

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

/** One notification for the whole run, instead of one per model. `unreached`: the models a run that stopped by itself
 *  never got to, for a sync of the collection to bring in. Best-effort: an older backend has no summary endpoint, or
 *  leaves out what it doesn't know. */
async function sendRunSummary(job: MakerworldJob, stopped: string | null, unreached: string[] = []): Promise<void> {
  await apiCall("POST", "/import/summary", {
    source_url: job.originalUrl,
    total: job.total,
    print_ids: job.printIds ?? [],
    collection_id: job.collectionId,
    // The most the instance takes.
    stopped: stopped?.slice(0, 500) ?? null,
    set_aside: setAsideSummary(job.setAside ?? []),
    unreached_ids: unreached.flatMap((url) => parseMakerworldModelUrl(url)?.designId ?? []),
  }).catch(() => undefined);
}

/** `urls` are the designs to visit: the not-yet-imported ones, and with more than each page's own profile wanted, those
 *  already in the library too, for the profiles they lack. tabs.onUpdated drives every step after the first. */
export async function startJob(
  tabId: number,
  {
    urls,
    collectionId,
    originalUrl,
    stepDelayMs,
    profileScope,
  }: BackgroundMessages["START_MAKERWORLD_COLLECTION_JOB"]["payload"],
): Promise<null> {
  if (!urls.length) return null;
  await setJob({
    tabId,
    originalUrl,
    collectionId: collectionId || null,
    urls,
    index: 0,
    imported: 0,
    total: urls.length,
    awaitingLoad: true,
    stepDelayMs,
    startAt: 0,
    paused: false,
    printIds: [],
    runId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
    profileScope,
    profiles: null,
  });
  await chrome.tabs.update(tabId, { url: urls[0] });
  return null;
}

/** Returns the tab to where the run started. Nothing already imported is undone. */
export async function abortJob(tabId: number): Promise<null> {
  const job = await getJob();
  if (!job || job.tabId !== tabId) return null;
  await setJob(null);
  void sendRunSummary(job, await backgroundText("guidedImportAborted"));
  await chrome.tabs.update(tabId, { url: job.originalUrl });
  return null;
}

/** Takes up the step the run paused on, once MakerWorld's puzzle is solved. With the file the page got by solving it,
 *  the step imports that, on the page already open; without, the model's page loads again and the step asks anew.
 *  `step`, the one the page meant: a resume for a step the run has left behind, or another run's, does nothing. */
export async function resumeJob(tabId: number, resolved?: ResolvedDownload | null, step?: string): Promise<null> {
  const job = await getJob();
  if (!job || job.tabId !== tabId || !job.paused) return null;
  if (step !== undefined && step !== makerworldStepKey(job)) return null;
  const resumed: MakerworldJob = { ...job, paused: false, awaitingLoad: true, startAt: 0, handed: null };
  if (!resolved?.downloadUrl) {
    await setJob(resumed);
    await chrome.tabs.update(tabId, { url: job.urls[job.index] });
    return null;
  }
  const { index, profile, runId } = stepOf(job);
  await setJob({ ...resumed, handed: { index, profile, runId, download: resolved } });
  const reply = await sendToTab(tabId, "MAKERWORLD_JOB_UPDATED").catch(() => undefined);
  if (!reply?.ok) await chrome.tabs.reload(tabId).catch(() => undefined);
  return null;
}

/** The file handed over for this step, if one was, the profile it's for checked where the step names one. Taken off
 *  the job either way: a later step mustn't import it. */
function takeHanded(job: MakerworldJob, instanceId: string | null): ResolvedDownload | null {
  const handed = job.handed;
  job.handed = null;
  if (
    !handed ||
    handed.runId !== job.runId ||
    handed.index !== job.index ||
    handed.profile !== (job.profiles?.done ?? 0)
  ) {
    return null;
  }
  return instanceId && handed.download.instanceId !== instanceId ? null : handed.download;
}

/** A just-stopped job's error is read-and-clear, so it's shown exactly once. */
export async function getJobForTab(
  tabId: number | undefined,
): Promise<{ job: MakerworldJob | null; error: MakerworldJobError | null }> {
  const job = tabId != null ? await getJob() : null;
  if (job && job.tabId === tabId) return { job, error: null };
  const stored = await chrome.storage.local.get(JOB_ERROR_STORAGE_KEY);
  const error = (stored[JOB_ERROR_STORAGE_KEY] as MakerworldJobError | undefined) ?? null;
  if (error) await chrome.storage.local.remove(JOB_ERROR_STORAGE_KEY);
  return { job: null, error };
}

/** Which run, which of its models, and how many of that model's profiles are behind it. */
type Step = { runId: string | undefined; index: number; profile: number };
const stepOf = (job: MakerworldJob): Step => ({
  runId: job.runId,
  index: job.index,
  profile: job.profiles?.done ?? 0,
});

/** Keeps a late automatic completion from double-advancing a step "Import next" already moved past, or from acting for
 *  a run aborted meanwhile whose tab has started another: that one's first step looks the same but for its id. */
async function isStillAtStep(tabId: number, step: Step): Promise<boolean> {
  const current = await getJob();
  return Boolean(
    current &&
    current.tabId === tabId &&
    current.runId === step.runId &&
    current.index === step.index &&
    (current.profiles?.done ?? 0) === step.profile,
  );
}

/** The next model's page counts down `stepDelayMs` before its step starts. */
async function moveForward(tabId: number, job: MakerworldJob): Promise<void> {
  job.index += 1;
  job.profiles = null;
  if (job.index >= job.urls.length) {
    await setJob(null);
    void sendRunSummary(job, null);
    await chrome.tabs.update(tabId, { url: job.originalUrl });
    return;
  }
  await setJob({ ...job, awaitingLoad: true, startAt: Date.now() + job.stepDelayMs });
  await chrome.tabs.update(tabId, { url: job.urls[job.index] });
}

/** The model's next profile waits as a model would, counted down on the page already open, which re-renders for it.
 *  Reloaded where it can't be told, so its countdown starts anyway. */
async function waitForNextProfile(tabId: number, job: MakerworldJob): Promise<void> {
  await setJob({ ...job, awaitingLoad: true, startAt: Date.now() + job.stepDelayMs });
  const reply = await sendToTab(tabId, "MAKERWORLD_JOB_UPDATED").catch(() => undefined);
  if (!reply?.ok) await chrome.tabs.reload(tabId).catch(() => undefined);
}

/** Ends the run before its last model, saying why where it started from. */
async function stopRun(tabId: number, job: MakerworldJob, message: string): Promise<void> {
  await setJob(null);
  const unreached = new Set([...(job.failedInRow ?? []), ...job.urls.slice(job.index)]);
  void sendRunSummary(job, message, [...unreached]);
  const error: MakerworldJobError = { message, imported: job.imported, total: job.total };
  await chrome.storage.local.set({ [JOB_ERROR_STORAGE_KEY]: error });
  await chrome.tabs.update(tabId, { url: job.originalUrl });
}

/** Adds the current model to those the run went on without, by the name its page gives. */
async function noteSetAside(
  tabId: number,
  job: MakerworldJob,
  reason: MakerworldSetAside["reason"],
  error: string | null,
): Promise<void> {
  const reply = await withTimeout(sendToTab(tabId, "READ_MAKERWORLD_TITLE"), TITLE_TIMEOUT_MS).catch(() => null);
  const url = job.urls[job.index];
  const name = (reply?.ok && reply.data) || `MakerWorld ${parseMakerworldModelUrl(url)?.designId ?? url}`;
  job.setAside = [...(job.setAside ?? []), { name, reason, error }];
}

/** What came of a step: `held`, nothing was missing, so MakerWorld was asked for nothing. */
type StepOutcome = "imported" | "held" | StepFailure;

/** Past the current profile, to the model's next one or, with none left, the next model. */
async function finishProfile(tabId: number, job: MakerworldJob, outcome: StepOutcome = "imported"): Promise<void> {
  const step = stepOf(job);
  const failure = typeof outcome === "object" ? outcome : null;
  if (job.profiles) {
    const { ids, done, brought, failedInRow = 0, error } = job.profiles;
    job.profiles = {
      ...job.profiles,
      ids: ids.slice(1),
      done: done + 1,
      brought: brought || outcome === "imported",
      failedInRow: failure ? failedInRow + 1 : 0,
      error: failure?.message ?? error,
    };
    // The licence is the model's, so its other profiles have no file either.
    const leaveRest = failure?.kind === "printOnly" || job.profiles.failedInRow! >= MAX_FAILED_IN_ROW;
    if (job.profiles.ids.length && !leaveRest) {
      await waitForNextProfile(tabId, job);
      return;
    }
  }

  const brought = job.profiles ? job.profiles.brought : outcome === "imported";
  const error = job.profiles ? (job.profiles.error ?? null) : (failure?.message ?? null);
  const inLibrary = brought || outcome === "held" || Boolean(job.profiles?.held);
  if (failure?.kind === "printOnly") await noteSetAside(tabId, job, "print_only", null);
  else if (error) await noteSetAside(tabId, job, inLibrary ? "profiles" : "failed", error);
  // Aborted, or moved on with Import next, while the page was asked for the name.
  if (!(await isStillAtStep(tabId, step))) return;

  if (inLibrary) job.imported += 1;
  if (brought) job.failedInRow = [];
  else if (error && failure?.kind !== "printOnly") {
    job.failedInRow = [...(job.failedInRow ?? []), job.urls[job.index]];
    if (job.failedInRow.length >= MAX_FAILED_IN_ROW) {
      const count = job.failedInRow.length;
      await stopRun(tabId, job, await backgroundText("makerworldFailedInRow", { count, error }));
      return;
    }
  }
  await moveForward(tabId, job);
}

/** A model's link naming one of its profiles, as the page's own links do. */
function profileUrl(modelUrl: string, instanceId: string): string {
  const designId = parseMakerworldModelUrl(modelUrl)?.designId;
  return designId ? makerworldModelUrl(designId, instanceId) : `${modelUrl.split("#")[0]}#profileId-${instanceId}`;
}

/** Records a model the run brought in or added to, once. */
function notePrint(job: MakerworldJob, printId: string | undefined): void {
  if (printId && !(job.printIds ?? []).includes(printId)) job.printIds = [...(job.printIds ?? []), printId];
}

/** Ends a step the run has left while it waited on the page or the library -- aborted, or moved past with Import
 *  next -- so nothing more is clicked or imported for it. advanceJob lets the error go quietly. */
async function stayAtStep(tabId: number, job: MakerworldJob): Promise<void> {
  if (!(await isStillAtStep(tabId, stepOf(job)))) throw new Error("The run has moved on from this model.");
}

/** What the page resolved with its own session. Null lets the backend resolve it; the content script only answers
 *  with an error for a CAPTCHA, the daily download limit or a print-only model, which the backend would hit too, so
 *  those are thrown. */
async function resolvedInPage(
  reply: Promise<Reply<ResolvedDownload | null> | undefined>,
): Promise<ResolvedDownload | null> {
  const answer = await withTimeout(reply, DOWNLOAD_RESOLVE_TIMEOUT_MS).catch(() => null);
  if (answer && !answer.ok) throw new PageStepError(answer.error);
  return answer?.ok ? answer.data : null;
}

/** The profile the page shows, as every model came in before profiles could be chosen. */
async function importPageProfile(tabId: number, job: MakerworldJob): Promise<void> {
  const resolved = takeHanded(job, null) ?? (await resolvedInPage(sendToTab(tabId, "RESOLVE_MAKERWORLD_DOWNLOAD_URL")));
  await stayAtStep(tabId, job);
  const print = await importSingle(
    { url: job.urls[job.index], collectionId: job.collectionId, resolved },
    { notify: false },
  );
  notePrint(job, print?.id);
}

/** Which of `ids` the library doesn't have on the model yet. One it can't tell about is imported: the instance won't
 *  add a profile twice. */
async function missingProfiles(modelUrl: string, ids: string[]): Promise<string[]> {
  const held = await Promise.all(
    ids.map((id) =>
      apiCall<ImportStatus>("GET", `/import/status?url=${encodeURIComponent(profileUrl(modelUrl, id))}`)
        .then((status) => status.already_imported)
        .catch(() => false),
    ),
  );
  return ids.filter((_, index) => !held[index]);
}

/** The page's profiles the scope brings: none for a design without any, null when the page couldn't say. */
async function readProfiles(tabId: number, job: MakerworldJob): Promise<string[] | null> {
  const scope = job.profileScope ?? "url";
  const reply = await withTimeout(
    sendToTab(tabId, "READ_MAKERWORLD_PROFILES", { scope }),
    DOWNLOAD_RESOLVE_TIMEOUT_MS,
  ).catch(() => null);
  return reply?.ok ? reply.data : null;
}

/** On a model's first visit, the profiles the scope brings less those the library has, the first of them imported
 *  straight away; on each later step the next. A design without profiles brings its own download, as before. */
async function importProfileStep(tabId: number, job: MakerworldJob): Promise<"imported" | "held"> {
  const modelUrl = job.urls[job.index];
  if (!job.profiles) {
    // Asked again once, for a page still reading its data. After that the model is set aside rather than brought in with
    // only the page's own profile, which would quietly leave the others out.
    const ids =
      (await readProfiles(tabId, job)) ??
      (await new Promise((resolve) => setTimeout(resolve, PROFILES_RETRY_MS)).then(() => readProfiles(tabId, job)));
    if (!ids) {
      throw new PageStepError(await backgroundText("couldNotReadMakerworldProfiles"));
    }
    await stayAtStep(tabId, job);
    if (!ids.length) {
      await importPageProfile(tabId, job);
      return "imported";
    }
    const missing = await missingProfiles(modelUrl, ids);
    // Kept only for a run still here: saving it for one aborted meanwhile would bring that run back.
    await stayAtStep(tabId, job);
    job.profiles = { ids: missing, done: 0, total: missing.length, held: missing.length < ids.length };
    // Kept, so a CAPTCHA or a background woken afresh carries on with this plan rather than asking again.
    await setJob(job);
    if (!missing.length) return "held";
  }
  const instanceId = job.profiles.ids[0];
  const resolved =
    takeHanded(job, instanceId) ??
    (await resolvedInPage(sendToTab(tabId, "RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD", { instanceId })));
  await stayAtStep(tabId, job);
  const print = await importSingle(
    { url: profileUrl(modelUrl, instanceId), collectionId: job.collectionId, resolved },
    { notify: false },
  );
  notePrint(job, print?.id);
  return "imported";
}

let claimQueue: Promise<unknown> = Promise.resolve();

/** Takes the current step if it's due. Serialized: the page load and the page's countdown can both
 *  ask at once, and the check-then-set on storage would otherwise let both through. */
function claimStep(tabId: number): Promise<MakerworldJob | null> {
  const claimed = claimQueue.then(async () => {
    const job = await getJob();
    if (!job || job.tabId !== tabId || !job.awaitingLoad || job.paused || Date.now() < job.startAt) return null;
    job.awaitingLoad = false;
    await setJob(job);
    return job;
  });
  claimQueue = claimed.catch(() => undefined);
  return claimed;
}

/** A CAPTCHA pauses the run on this model for the user to solve on its page. What every later model would meet too, the
 *  daily download limit say, stops it. Any other failure is this model's: it's set aside, and the run carries on. */
export async function advanceJob(tabId: number): Promise<void> {
  const job = await claimStep(tabId);
  if (!job) return;
  const step = stepOf(job);

  let outcome: StepOutcome = "imported";
  try {
    if ((job.profileScope ?? "url") === "url") await importPageProfile(tabId, job);
    else outcome = await importProfileStep(tabId, job);
  } catch (err) {
    // A manual "Import next" may have moved past this step while the request was in flight.
    if (!(await isStillAtStep(tabId, step))) return;
    const failure = await readStepFailure(err);
    if (failure.kind === "captcha") {
      // Stays on this page, which brings up MakerWorld's own puzzle (see overlays.ts) and resumes once it's solved.
      await setJob({ ...job, paused: true, handed: null });
      await sendToTab(tabId, "MAKERWORLD_JOB_UPDATED").catch(() => undefined);
      return;
    }
    if (failure.kind === "stop") {
      await stopRun(tabId, job, failure.message);
      return;
    }
    outcome = failure;
  }

  if (!(await isStillAtStep(tabId, step))) return;
  await finishProfile(tabId, job, outcome);
}

/** Manual escape hatch: MV3 can kill the background mid-request on a large import. Confirms the
 *  stuck step actually landed in Thingport before continuing, to the model's next profile if it has one. */
export async function forceAdvanceJob(tabId: number): Promise<null> {
  const job = await getJob();
  if (!job || job.tabId !== tabId) return null;
  const instanceId = job.profiles?.ids[0];
  const currentUrl = instanceId ? profileUrl(job.urls[job.index], instanceId) : job.urls[job.index];
  let landed = false;
  try {
    const status = await apiCall<ImportStatus>("GET", `/import/status?url=${encodeURIComponent(currentUrl)}`);
    landed = status.already_imported;
    if (landed) {
      notePrint(job, status.print_id ?? undefined);
      if (job.collectionId && status.print_id) {
        await apiCall("POST", `/collection/${job.collectionId}/items/${status.print_id}`).catch(() => undefined);
      }
    }
  } catch {
    // Status check failed: proceed anyway, the user saw it land before clicking.
  }
  // A model counts once whatever came of its profiles; without them, only once it's seen to have landed.
  if (!job.profiles && !landed) {
    await moveForward(tabId, job);
    return null;
  }
  await finishProfile(tabId, job);
  return null;
}

/** Closing the tab ends the run; its summary still goes out. A model still importing when the tab
 *  closed lands, but isn't counted in it. */
export async function dropJobIfForTab(tabId: number): Promise<void> {
  const job = await getJob();
  if (!job || job.tabId !== tabId) return;
  await setJob(null);
  await sendRunSummary(job, await backgroundText("makerworldTabClosed"));
}

export const makerworldHandlers: Partial<Handlers<BackgroundMessages>> = {
  START_MAKERWORLD_COLLECTION_JOB: (payload, sender) => startJob(senderTabId(sender), payload),
  ABORT_MAKERWORLD_COLLECTION_JOB: (_payload, sender) => abortJob(senderTabId(sender)),
  FORCE_ADVANCE_MAKERWORLD_JOB: (_payload, sender) => forceAdvanceJob(senderTabId(sender)),
  RESUME_MAKERWORLD_JOB: ({ resolved, step }, sender) => resumeJob(senderTabId(sender), resolved, step),
  SHOW_MAKERWORLD_PUZZLE: (payload, sender) => showMakerworldPuzzle(payload, sender),
  // Not awaited: the step runs for as long as the import takes.
  MAKERWORLD_JOB_STEP_DUE: (_payload, sender) => {
    void advanceJob(senderTabId(sender));
    return null;
  },
  GET_MAKERWORLD_JOB: (_payload, sender) => getJobForTab(sender.tab?.id),
};
