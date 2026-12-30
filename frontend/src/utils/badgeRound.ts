type Listener = (visible: boolean) => void;

const ROUND_MS = 30_000;
// A hidden tab shows only its unread count, on its icon and title: every other round is enough for that.
const HIDDEN_EVERY = 2;

const listeners = new Set<Listener>();
let timer: ReturnType<typeof setInterval> | null = null;
let hiddenRounds = 0;

const visible = () => document.visibilityState === "visible";
const tell = (shows: boolean) => [...listeners].forEach((listener) => listener(shows));

function round() {
  if (visible()) {
    hiddenRounds = 0;
    tell(true);
  } else if (++hiddenRounds % HIDDEN_EVERY === 0) tell(false);
}

function restart() {
  if (timer) clearInterval(timer);
  timer = setInterval(round, ROUND_MS);
}

// Back in front of the user: at once, with the next round a whole one later.
function onReturn() {
  if (!visible()) return;
  restart();
  round();
}

/** Calls `listener` twice a minute while Thingport is on screen and as the user comes back to it, once a minute while
 *  it's hidden, together with everyone else listening, so that what they ask goes out as one request (askBadge).
 *  Returns how to stop. */
export function onBadgeRound(listener: Listener): () => void {
  if (!listeners.size) {
    hiddenRounds = 0;
    restart();
    document.addEventListener("visibilitychange", onReturn);
  }
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size) return;
    if (timer) clearInterval(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onReturn);
  };
}
