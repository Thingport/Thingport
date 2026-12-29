// A provider whose users each connect an account of their own in a dialog of its own, beside what its tile connects
// (Thingiverse's own-app sign-in, beside the instance's App Token): the slot it fills and the dialog.

import type { ComponentType } from "react";
import type { SlotName } from "../api/providers";
import AppAccountDialog, { type AccountDialogProps } from "./AppAccountDialog";
import { MANIFESTS, type ProviderId } from "./index.generated";
import { MYMINIFACTORY_CALLBACK_URL } from "./myminifactory/urls.generated";
import { THINGIVERSE_CALLBACK_URL } from "./thingiverse/urls.generated";

const THINGIVERSE = {
  id: MANIFESTS.thingiverse.id,
  appsUrl: `${MANIFESTS.thingiverse.site}/developers/my-apps`,
  callbackUrl: THINGIVERSE_CALLBACK_URL,
  docsAnchor: "your-own-thingiverse-account",
};
const MYMINIFACTORY = {
  id: MANIFESTS.myminifactory.id,
  appsUrl: `${MANIFESTS.myminifactory.site}/settings/developer`,
  callbackUrl: MYMINIFACTORY_CALLBACK_URL,
  docsAnchor: "setup-your-own-app-for-publishing",
  secret: true,
};

/** `imports`: the account reads the site for imports too, so the site counts as connected with it alone. */
export const ACCOUNT_DIALOGS: Partial<
  Record<ProviderId, { slot: SlotName; imports: boolean; Dialog: ComponentType<AccountDialogProps> }>
> = {
  thingiverse: {
    slot: "publish",
    imports: true,
    Dialog: (props) => <AppAccountDialog {...props} site={THINGIVERSE} />,
  },
  myminifactory: {
    slot: "publish",
    imports: false,
    Dialog: (props) => <AppAccountDialog {...props} site={MYMINIFACTORY} />,
  },
};
