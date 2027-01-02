import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import SectionedDialog, { type DialogSection } from "../../../components/SectionedDialog";
import type { StatusTone } from "../../../theme";
import { relativeTime } from "../../../utils/relativeTime";
import BrowserDetails from "./BrowserDetails";
import { useExpiryText } from "./StatusChip";
import TokenDetails from "./TokenDetails";
import { TokenKindIcon } from "./labels";
import { tokenState, type TokenState } from "./tokenStatus";
import type { ConnectedApps, ConnectedAppsState } from "./useConnectedApps";

const TONES: Record<TokenState, StatusTone> = { ok: "success", expiring: "warning", expired: "error" };

type Props = {
  open: boolean;
  onClose: () => void;
  apps: ConnectedApps;
  state: ConnectedAppsState;
  /** The id of the token or browser shown; the first one while it names none that's there. */
  selected: string | null;
  onSelect: (id: string) => void;
  onNewToken: () => void;
  onUnauthorized?: () => void;
};

/** Every API token and Grab browser on the left, the chosen one on the right. */
export default function ConnectedAppsDialog({
  open,
  onClose,
  apps,
  state,
  selected,
  onSelect,
  onNewToken,
  onUnauthorized,
}: Props) {
  const { t, i18n } = useTranslation("app");
  const expiryText = useExpiryText();
  const used = (when: string | null) =>
    when
      ? t("profile.connectedApps.used", { when: relativeTime(when, i18n.language) })
      : t("profile.connectedApps.notUsed");

  const sections: DialogSection<string>[] = [
    ...apps.tokens.map((token) => {
      const status = tokenState(token);
      return {
        id: token.id,
        label: token.name,
        title: token.name,
        icon: <TokenKindIcon kind={token.kind} />,
        group: t("profile.connectedApps.tokensHeading"),
        status: TONES[status],
        detail:
          token.expires_at && status !== "ok"
            ? expiryText(token.expires_at, status === "expired")
            : used(token.last_used_at),
      };
    }),
    ...apps.browsers.map((browser) => ({
      id: browser.id,
      label: browser.name,
      title: browser.name,
      icon: <ExtensionOutlinedIcon fontSize="small" />,
      group: "Thingport Grab",
      status: "success" as const,
      detail: used(browser.last_used_at),
    })),
  ];
  const section = sections.find(({ id }) => id === selected)?.id ?? sections[0]?.id ?? "";
  const token = apps.tokens.find(({ id }) => id === section);
  const browser = apps.browsers.find(({ id }) => id === section);

  const newToken = (
    <Button variant="contained" size="small" fullWidth startIcon={<AddIcon />} onClick={onNewToken} sx={{ mb: 1 }}>
      {t("profile.connectedApps.newToken")}
    </Button>
  );

  return (
    <SectionedDialog
      open={open}
      onClose={onClose}
      title={t("profile.connectedApps.heading")}
      sections={sections}
      section={section}
      onSectionChange={onSelect}
      size="large"
      navWidth={240}
      phoneNav="grid"
      navLabel={t("profile.connectedApps.heading")}
      railHeader={newToken}
    >
      {token && (
        <TokenDetails
          key={token.id}
          token={token}
          catalog={apps.catalog}
          state={state}
          onUnauthorized={onUnauthorized}
        />
      )}
      {browser && <BrowserDetails key={browser.id} browser={browser} state={state} />}
      {!token && !browser && (
        <Stack alignItems="center" justifyContent="center" spacing={1.5} sx={{ height: "100%", textAlign: "center" }}>
          <Typography variant="body2" color="text.secondary">
            {t("profile.connectedApps.empty")}
          </Typography>
        </Stack>
      )}
    </SectionedDialog>
  );
}
