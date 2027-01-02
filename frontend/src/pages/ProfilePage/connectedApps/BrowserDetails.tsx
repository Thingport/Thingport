import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import { grabApi, type GrabConnection } from "../../../api/grab";
import { useConfirm } from "../../../components/ConfirmProvider";
import { neutralTint } from "../../../theme";
import { relativeTime } from "../../../utils/relativeTime";
import EditableName from "./EditableName";
import Facts from "./Facts";
import { useDate } from "./labels";
import type { ConnectedAppsState } from "./useConnectedApps";

/** A browser whose Thingport Grab was connected by approval. It signs in as the user, so there's nothing to allow. */
export default function BrowserDetails({ browser, state }: { browser: GrabConnection; state: ConnectedAppsState }) {
  const { t, i18n } = useTranslation("app");
  const confirm = useConfirm();
  const date = useDate();

  const rename = (name: string) =>
    state.attempt(async () => {
      await grabApi.rename(browser.id, name);
      state.setBrowsers((browsers) => browsers.map((other) => (other.id === browser.id ? { ...other, name } : other)));
    });

  const disconnect = async () => {
    const ok = await confirm({
      title: t("grab.profile.removeTitle", { name: browser.name }),
      message: t("grab.profile.removeMessage", { name: browser.name }),
      confirmLabel: t("grab.profile.remove"),
      destructive: true,
    });
    if (!ok) return;
    await state.attempt(async () => {
      await grabApi.remove(browser.id);
      state.setBrowsers((browsers) => browsers.filter((other) => other.id !== browser.id));
    });
  };

  return (
    <Stack spacing={2}>
      <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
        <EditableName name={browser.name} maxLength={80} onSave={rename} />
        <Button size="small" color="error" onClick={() => void disconnect()} sx={{ ml: "auto", flexShrink: 0 }}>
          {t("grab.profile.remove")}
        </Button>
      </Box>
      <Facts
        facts={[
          {
            label: t("profile.connectedApps.lastUsed"),
            value: browser.last_used_at
              ? relativeTime(browser.last_used_at, i18n.language)
              : t("profile.connectedApps.notUsed"),
          },
          { label: t("profile.connectedApps.connected"), value: date(browser.connected_at) },
        ]}
      />
      <Box
        sx={{
          display: "flex",
          gap: 1.5,
          p: 1.75,
          borderRadius: "10px",
          bgcolor: (theme) => neutralTint(theme),
        }}
      >
        <ExtensionOutlinedIcon fontSize="small" />
        <Box>
          <Typography variant="body2" fontWeight={600} sx={{ color: (theme) => theme.thingport.headingText }}>
            {t("profile.connectedApps.grabTitle")}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t("profile.connectedApps.grabBody")}
          </Typography>
        </Box>
      </Box>
    </Stack>
  );
}
