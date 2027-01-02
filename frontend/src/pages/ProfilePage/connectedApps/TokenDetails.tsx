import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { apiTokensApi, type ApiToken, type ApiTokenCatalog } from "../../../api/apiTokens";
import { useConfirm } from "../../../components/ConfirmProvider";
import HelpTip from "../../../components/HelpTip";
import Segmented from "../../../components/controls/Segmented";
import { relativeTime } from "../../../utils/relativeTime";
import EditableName from "./EditableName";
import Facts from "./Facts";
import McpPermissionsSection from "./McpPermissionsSection";
import RestPermissionsSection from "./RestPermissionsSection";
import StatusChip, { useExpiryText } from "./StatusChip";
import { useDate, useExpiryOptions } from "./labels";
import { expiryDays, type ExpiryChoice } from "./newTokenPresets";
import { tokenState } from "./tokenStatus";
import type { ConnectedAppsState } from "./useConnectedApps";

type Props = {
  token: ApiToken;
  catalog: ApiTokenCatalog;
  state: ConnectedAppsState;
  onUnauthorized?: () => void;
};

/** One API token: when it was used and until when it works, what it may do, and replacing or revoking it. */
export default function TokenDetails({ token, catalog, state, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const confirm = useConfirm();
  const date = useDate();
  const expiryText = useExpiryText();
  const expiryOptions = useExpiryOptions();
  const [panel, setPanel] = React.useState<"rest" | "mcp">("rest");
  const [busy, setBusy] = React.useState(false);
  // The choice just made: a date alone doesn't say which of them it came from.
  const [chosen, setChosen] = React.useState<ExpiryChoice | null>(null);
  const status = tokenState(token);

  const run = async (change: () => Promise<void>) => {
    setBusy(true);
    const ok = await state.attempt(change);
    setBusy(false);
    return ok;
  };

  const changeExpiry = async (choice: ExpiryChoice) => {
    const ok = await run(async () =>
      state.putToken(await apiTokensApi.update(token.id, { expires_in_days: expiryDays(choice) })),
    );
    if (ok) setChosen(choice);
  };

  const replace = async () => {
    const ok = await confirm({
      title: t("profile.connectedApps.replaceTitle", { name: token.name }),
      message: t("profile.connectedApps.replaceMessage"),
      confirmLabel: t("profile.connectedApps.replace"),
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      const { token: secret, ...rest } = await apiTokensApi.replace(token.id);
      state.putToken(rest);
      state.setReplaced({ ...rest, token: secret });
    });
  };

  const revoke = async () => {
    const ok = await confirm({
      title: t("profile.connectedApps.revokeTitle", { name: token.name }),
      message: t("profile.apiToken.revokeMessage"),
      confirmLabel: t("profile.apiToken.revoke"),
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      await apiTokensApi.revoke(token.id);
      state.setTokens((tokens) => tokens.filter((other) => other.id !== token.id));
    });
  };

  return (
    <Stack spacing={2}>
      <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
        <EditableName
          name={token.name}
          maxLength={60}
          onSave={(name) => state.attempt(async () => state.putToken(await apiTokensApi.update(token.id, { name })))}
        />
        {token.expires_at && status !== "ok" && (
          <StatusChip
            tone={status === "expired" ? "error" : "warning"}
            label={expiryText(token.expires_at, status === "expired")}
          />
        )}
        <Box sx={{ ml: "auto", display: "flex", flexShrink: 0 }}>
          <Tooltip title={status === "expired" ? t("profile.connectedApps.replaceExpired") : ""}>
            <span>
              <Button size="small" disabled={busy || status === "expired"} onClick={() => void replace()}>
                {t("profile.connectedApps.replace")}
              </Button>
            </span>
          </Tooltip>
          <Button size="small" color="error" disabled={busy} onClick={() => void revoke()}>
            {t("profile.apiToken.revoke")}
          </Button>
        </Box>
      </Box>

      <Facts
        facts={[
          {
            label: t("profile.connectedApps.lastUsed"),
            value: token.last_used_at
              ? relativeTime(token.last_used_at, i18n.language)
              : t("profile.connectedApps.notUsed"),
          },
          { label: t("profile.connectedApps.created"), value: date(token.created_at) },
          {
            label: t("profile.connectedApps.expiry"),
            value: token.expires_at ? date(token.expires_at) : t("profile.connectedApps.never"),
          },
          { label: t("profile.connectedApps.token"), value: `tp_••••${token.hint}` },
        ]}
      />

      <Setting label={t("profile.connectedApps.changeExpiry")} help={t("profile.connectedApps.changeExpiryHelp")}>
        <Segmented<ExpiryChoice | "">
          label={t("profile.connectedApps.changeExpiry")}
          value={token.expires_at === null ? "never" : (chosen ?? "")}
          options={expiryOptions}
          disabled={busy}
          onChange={(choice) => choice && void changeExpiry(choice)}
        />
      </Setting>

      <Box>
        <Setting label={t("profile.apiToken.permissions.rest")}>
          <Segmented
            label={t("profile.apiToken.permissions.rest")}
            value={panel}
            onChange={setPanel}
            options={[
              { value: "rest", label: t("profile.apiToken.rest.heading") },
              { value: "mcp", label: t("profile.apiToken.mcp.heading") },
            ]}
          />
        </Setting>
        <Box sx={{ mt: 1 }}>
          {panel === "rest" ? (
            <RestPermissionsSection
              token={token}
              catalog={catalog}
              onChange={state.putToken}
              onUnauthorized={onUnauthorized}
            />
          ) : (
            <McpPermissionsSection
              token={token}
              catalog={catalog}
              onChange={state.putToken}
              onUnauthorized={onUnauthorized}
            />
          )}
        </Box>
      </Box>
    </Stack>
  );
}

function Setting({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
      <Typography variant="body2" sx={{ color: (theme) => theme.thingport.headingText }}>
        {label}
        {help && <HelpTip text={help} />}
      </Typography>
      {children}
    </Box>
  );
}
