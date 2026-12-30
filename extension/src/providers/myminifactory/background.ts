// MyMiniFactory's own background message: the sign-in with the user's own app, handed to their Thingport instance.

import { apiCall } from "../../background/api";
import { closeCallbackTab } from "../../background/callbackTab";
import type { BackgroundMessages, Handlers } from "../../shared/messages";
import { MANIFESTS } from "../index.generated";
import { MYMINIFACTORY_CALLBACK_URL } from "./urls.generated";

export const myminifactoryHandlers: Partial<Handlers<BackgroundMessages>> = {
  async SAVE_MYMINIFACTORY_SIGN_IN({ code, state }, sender) {
    const saved = await apiCall<{ account?: string | null }>(
      "PATCH",
      `/providers/${MANIFESTS.myminifactory.id}/connection/publish`,
      { code, state },
    );
    await closeCallbackTab(sender.tab?.id, MYMINIFACTORY_CALLBACK_URL);
    return { account: saved.account ?? null };
  },
};
