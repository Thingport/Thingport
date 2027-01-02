import { useTranslation } from "react-i18next";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import CodeOutlinedIcon from "@mui/icons-material/CodeOutlined";
import SmartToyOutlinedIcon from "@mui/icons-material/SmartToyOutlined";
import VpnKeyOutlinedIcon from "@mui/icons-material/VpnKeyOutlined";
import type { ApiTokenKind, RestScopeInfo } from "../../../api/apiTokens";
import { EXPIRY_CHOICES, type ExpiryChoice } from "./newTokenPresets";

const KIND_ICONS = {
  dashboard: DashboardOutlinedIcon,
  assistant: SmartToyOutlinedIcon,
  script: CodeOutlinedIcon,
  other: VpnKeyOutlinedIcon,
};

export function TokenKindIcon({ kind, fontSize = "small" }: { kind: ApiTokenKind; fontSize?: "small" | "medium" }) {
  const Icon = KIND_ICONS[kind] ?? VpnKeyOutlinedIcon;
  return <Icon fontSize={fontSize} />;
}

/** A REST scope's words: one added on the server before its translation falls back to the server's English. */
export function useScopeLabel() {
  const { t, i18n } = useTranslation("app");
  return (scope: RestScopeInfo, part: "title" | "description") => {
    const key = `profile.apiToken.rest.scopes.${scope.id}.${part}`;
    return i18n.exists(key, { ns: "app" }) ? t(key) : scope[part];
  };
}

/** The choices of how long a token works, for Segmented. */
export function useExpiryOptions(): { value: ExpiryChoice; label: string }[] {
  const { t } = useTranslation("app");
  return EXPIRY_CHOICES.map((value) => ({
    value,
    label:
      value === "never"
        ? t("profile.connectedApps.never")
        : value === "365"
          ? t("profile.connectedApps.year")
          : t("profile.connectedApps.days", { count: Number(value) }),
  }));
}

export function useDate() {
  const { i18n } = useTranslation();
  return (iso: string | number) =>
    new Date(iso).toLocaleDateString(i18n.language, { year: "numeric", month: "short", day: "numeric" });
}
