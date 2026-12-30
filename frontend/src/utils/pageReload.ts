// A page's file that's gone was usually replaced by an update since this tab opened: loading the app again finds the
// new one. Once a minute at most, so a file that never loads doesn't reload forever.
const RELOADED_KEY = "thingport_reloaded_at";
const RELOAD_AT_MOST_EVERY_MS = 60 * 1000;
const SERVER_ANSWERS_WITHIN_MS = 10 * 1000;

let holds = 0;

/** Keeps the app from reloading itself while something a reload would lose is under way, such as an upload. Returns
 *  what ends the hold. */
export function holdReload(): () => void {
  let held = true;
  holds++;
  return () => {
    if (held) holds--;
    held = false;
  };
}

/** Does `work` with the app kept from reloading itself until it's over: it may go on after its page is left. */
export async function withoutReload<T>(work: () => Promise<T>): Promise<T> {
  const release = holdReload();
  try {
    return await work();
  } finally {
    release();
  }
}

/** Loads the app again at the current address, unless it just did, something holds it, the server doesn't answer (the
 *  browser's own error page would take the app's place) or `wanted` says no by then. False when it didn't. */
export async function reloadForNewVersion(wanted: () => boolean = () => true): Promise<boolean> {
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_KEY));
    if (holds || Date.now() - last < RELOAD_AT_MOST_EVERY_MS) return false;
    const answer = await fetch(import.meta.env.BASE_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(SERVER_ANSWERS_WITHIN_MS),
    });
    if (!answer.ok || holds || !wanted()) return false;
    // Refused storage throws, so without a way to remember the reload there is none.
    window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}
