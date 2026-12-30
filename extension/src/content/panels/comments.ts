// The import's "Include comments" switch, on the sites whose comments Grab reads. Off until it's turned on, then as it
// was last left. The page reads them, so it's this panel's import alone that brings them: not the queue's, nor a list's.

import { STORAGE_KEYS } from "../../shared/storage";
import { CONTENT_MODULES } from "../../providers/content";
import { t } from "../../shared/i18n";
import { commentsMarkdown } from "../comments";
import { ctx } from "../context";
import { escapeHtml, sleep } from "../runtime";
import { panelQuery } from "../shell";

// The import waits on them no longer than this, and goes on without.
const READ_TIMEOUT_MS = 20_000;

const commentsBox = () => panelQuery<HTMLInputElement>("#tg-comments");

export async function commentsHtml(): Promise<string> {
  if (!CONTENT_MODULES[ctx().classification.provider].loadComments) return "";
  const stored: { includeComments?: unknown } = await chrome.storage.local
    .get(STORAGE_KEYS.includeComments)
    .catch(() => ({}));
  return `
    <label class="tg-toggle">
      <input id="tg-comments" type="checkbox" ${stored.includeComments === true ? "checked" : ""} />
      <span>
        <span class="tg-toggle__label">${escapeHtml(t("comments"))}</span>
        <span class="tg-toggle__hint">${escapeHtml(t("commentsHint"))}</span>
      </span>
    </label>
  `;
}

export function wireComments(): void {
  const box = commentsBox();
  box?.addEventListener("change", () => {
    chrome.storage.local.set({ [STORAGE_KEYS.includeComments]: box.checked }).catch(() => undefined);
  });
}

export const commentsWanted = (): boolean => commentsBox()?.checked === true;

/** The comments of the page at `url` as the import takes them; null where there are none. `failed` where they couldn't
 *  be read, which the model comes in without. */
export async function readComments(url: string): Promise<{ comments: string | null; failed: boolean }> {
  try {
    const page = await Promise.race([
      CONTENT_MODULES[ctx().classification.provider].loadComments?.(url),
      sleep(READ_TIMEOUT_MS).then(() => Promise.reject(new Error("Timed out"))),
    ]);
    return { comments: page ? commentsMarkdown(page, url, new Date()) : null, failed: false };
  } catch {
    return { comments: null, failed: true };
  }
}
