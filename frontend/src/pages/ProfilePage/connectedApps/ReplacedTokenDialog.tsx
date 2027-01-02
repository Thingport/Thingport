import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import type { NewApiToken } from "../../../api/apiTokens";
import TokenReveal from "./TokenReveal";

type Props = { token: NewApiToken; mcpOff: boolean; onDone: () => void };

/** The token that took another's place, to copy. Closed by its button alone: a click beside it would lose the token
 *  for good. */
export default function ReplacedTokenDialog({ token, mcpOff, onDone }: Props) {
  const { t } = useTranslation("app");
  return (
    <Dialog open fullWidth maxWidth="sm" aria-labelledby="token-replaced-title">
      <DialogTitle id="token-replaced-title">{t("profile.connectedApps.ready", { name: token.name })}</DialogTitle>
      <DialogContent>
        <TokenReveal token={token} mcpOff={mcpOff} />
      </DialogContent>
      <DialogActions>
        <Button variant="contained" onClick={onDone}>
          {t("profile.connectedApps.done")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
