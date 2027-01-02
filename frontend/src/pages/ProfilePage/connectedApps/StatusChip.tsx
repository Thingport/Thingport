import { useTranslation } from "react-i18next";
import Chip from "@mui/material/Chip";
import { statusTint } from "../../../theme";
import { relativeTime } from "../../../utils/relativeTime";

/** A small tinted label: amber for what's about to stop working, red for what has. */
export default function StatusChip({ tone, label }: { tone: "warning" | "error"; label: string }) {
  return (
    <Chip
      size="small"
      label={label}
      sx={(theme) => {
        const { background, text } = statusTint(theme, tone);
        return { height: 20, fontSize: "0.6875rem", fontWeight: 600, bgcolor: background, color: text };
      }}
    />
  );
}

/** "Expires in 3 days" and the like, for a token that's about to or has. */
export function useExpiryText() {
  const { t, i18n } = useTranslation("app");
  return (when: string, expired: boolean) =>
    expired
      ? t("profile.connectedApps.expired")
      : t("profile.connectedApps.expires", { when: relativeTime(when, i18n.language) });
}
