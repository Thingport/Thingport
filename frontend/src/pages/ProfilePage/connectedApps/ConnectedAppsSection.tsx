import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { relativeTime } from "../../../utils/relativeTime";
import ConnectedAppsDialog from "./ConnectedAppsDialog";
import NewTokenDialog from "./NewTokenDialog";
import ReplacedTokenDialog from "./ReplacedTokenDialog";
import StatusChip from "./StatusChip";
import { summarizeApps } from "./tokenStatus";
import { useConnectedApps, type ConnectedApps } from "./useConnectedApps";

/** The profile's one row for everything that signs in as the user: API tokens and browsers with Thingport Grab. */
export default function ConnectedAppsSection({ onUnauthorized }: { onUnauthorized?: () => void }) {
  const state = useConnectedApps(onUnauthorized);
  const { apps, failed, load } = state;
  const [managing, setManaging] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(null);

  return (
    <>
      <ConnectedAppsRow
        apps={apps}
        failed={failed}
        onRetry={load}
        onManage={() => {
          // An app may have been set up with a token, or a browser connected, since the page opened.
          load();
          setManaging(true);
        }}
        onNewToken={() => setCreating(true)}
      />
      {apps && (
        <>
          <ConnectedAppsDialog
            open={managing}
            onClose={() => setManaging(false)}
            apps={apps}
            state={state}
            selected={selected}
            onSelect={setSelected}
            onNewToken={() => setCreating(true)}
            onUnauthorized={onUnauthorized}
          />
          <NewTokenDialog
            open={creating}
            catalog={apps.catalog}
            state={state}
            onClose={() => setCreating(false)}
            onDone={(id) => {
              setSelected(id);
              setCreating(false);
              // From the profile too, so it's seen where the token went.
              setManaging(true);
            }}
          />
          {state.replaced && (
            <ReplacedTokenDialog
              token={state.replaced}
              mcpOff={apps.catalog.mcp_access === "off"}
              onDone={() => state.setReplaced(null)}
            />
          )}
        </>
      )}
    </>
  );
}

type RowProps = {
  apps: ConnectedApps | null;
  failed: boolean;
  onRetry: () => void;
  onManage: () => void;
  onNewToken: () => void;
};

export function ConnectedAppsRow({ apps, failed, onRetry, onManage, onNewToken }: RowProps) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const summary = apps && summarizeApps(apps.tokens, apps.browsers);
  const none = apps !== null && apps.tokens.length + apps.browsers.length === 0;

  const details = (() => {
    if (failed && !apps) return t("profile.connectedApps.loadFailed");
    if (!summary) return <Skeleton width={260} />;
    if (none) return t("profile.connectedApps.description");
    return [
      // Browsers alone needn't say there are no tokens.
      (apps.tokens.length > 0 || !summary.browsers) && t("profile.connectedApps.tokens", { count: summary.active }),
      summary.browsers > 0 && t("profile.connectedApps.browsers", { count: summary.browsers }),
      summary.lastUsed && t("profile.apiToken.lastUsed", { when: relativeTime(summary.lastUsed, i18n.language) }),
    ]
      .filter(Boolean)
      .join(" · ");
  })();

  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 1 }}>
          <Typography variant="body1">{t("profile.connectedApps.heading")}</Typography>
          {summary?.nextExpiry && (
            <StatusChip
              tone="warning"
              label={t("profile.connectedApps.expiring", {
                count: summary.expiring,
                when: relativeTime(summary.nextExpiry, i18n.language),
              })}
            />
          )}
        </Box>
        <Typography variant="caption" color="text.secondary" component="div">
          {details}
        </Typography>
      </Box>
      {failed && !apps ? (
        <Button variant="text" onClick={onRetry} sx={{ flexShrink: 0 }}>
          {t("common:retry")}
        </Button>
      ) : (
        <Button variant="text" disabled={!apps} onClick={none ? onNewToken : onManage} sx={{ flexShrink: 0 }}>
          {none ? t("profile.connectedApps.newToken") : t("profile.connectedApps.manage")}
        </Button>
      )}
    </Stack>
  );
}
