import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import { UnauthorizedError } from "../../../api/client";
import type { AuthSlot, ProviderId } from "../../../providers/index.generated";
import ConnectBox from "./ConnectBox";

type Props = {
  id: ProviderId;
  auth: AuthSlot;
  name: string;
  status: "connected" | "expired" | "disconnected" | undefined;
  onClose: () => void;
  onConnect: (auth: AuthSlot, values: Record<string, string>) => Promise<void>;
  /** Asks first; throws when the sign-in couldn't be forgotten. */
  onDisconnect: () => Promise<void>;
  onUnauthorized?: () => void;
};

/** The sign-in imports use, as the other side of a provider's account dialog (MyMiniFactory's bought models). */
export default function ImportSide({
  id,
  auth,
  name,
  status,
  onClose,
  onConnect,
  onDisconnect,
  onUnauthorized,
}: Props) {
  const { t } = useTranslation(["app", "common"]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  if (status !== "connected") {
    return (
      <>
        <Box sx={{ px: 3 }}>
          {status === "expired" ? (
            <Alert severity="warning">{t(`providers:${id}.status.expiredStatus`)}</Alert>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {t(`providers:${id}.status.notConnected`)}
            </Typography>
          )}
        </Box>
        <ConnectBox
          inDialog
          id={id}
          auth={auth}
          sites={[]}
          siteName={() => name}
          name={name}
          onCancel={onClose}
          onConnect={onConnect}
          onUnauthorized={onUnauthorized}
        />
      </>
    );
  }

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDisconnect();
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(err instanceof Error ? err.message : t("providers.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogContent>
        <Stack spacing={1} alignItems="center" sx={{ pt: 2, textAlign: "center" }}>
          <CheckCircleIcon color="success" sx={{ fontSize: 44 }} />
          <Typography variant="subtitle1" fontWeight={600} sx={{ color: (theme) => theme.thingport.headingText }}>
            {t("providers.connected")}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t(`providers:${id}.account.importsNote`)}
          </Typography>
        </Stack>
        {error && (
          <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="error" onClick={() => void disconnect()} disabled={busy}>
          {t("providers.disconnect")}
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button variant="contained" onClick={onClose}>
          {t(`providers:${id}.account.done`)}
        </Button>
      </DialogActions>
    </>
  );
}
