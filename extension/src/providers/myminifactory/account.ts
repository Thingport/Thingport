// Who the user is signed in as on MyMiniFactory, read on its pages for the web app's Browse tab, and its session.

import { send } from "../../shared/messages";
import { MANIFESTS } from "../index.generated";
import { MYMINIFACTORY_STATE_PREFIX, myminifactorySignInFrom } from "./urls.generated";

/** MyMiniFactory renders its top menu from data in the page, which names the signed-in user;
 *  `userDetails` is null when signed out. */
function readMyminifactoryUsername(): string | null {
  try {
    const data = document.querySelector('[data-component-name="TopMenu"]')?.textContent;
    const user = data ? (JSON.parse(data) as { userDetails?: { username?: unknown } | null }).userDetails : null;
    return typeof user?.username === "string" && user.username.trim() ? user.username.trim() : null;
  } catch {
    return null;
  }
}

/** Hands Thingport the sign-in the user started there with their own app, which ends on this page: MyMiniFactory puts
 *  its code in the address. Read as the page was opened, before its own scripts could change that. */
function catchThingportSignIn(): void {
  const opened = performance.getEntriesByType("navigation")[0]?.name || location.href;
  const signIn = myminifactorySignInFrom(opened);
  if (signIn?.state.startsWith(MYMINIFACTORY_STATE_PREFIX)) void send("SAVE_MYMINIFACTORY_SIGN_IN", signIn);
}

export function captureMyminifactoryAccount(): void {
  catchThingportSignIn();
  const value = readMyminifactoryUsername();
  if (!value) return;
  const provider = MANIFESTS.myminifactory.id;
  void send("REPORT_PROVIDER_ACCOUNT", { provider, value });
  // Signed in: its session downloads the paid and login-only models in the user's library.
  void send("SYNC_PROVIDER_SESSION", { provider });
}
