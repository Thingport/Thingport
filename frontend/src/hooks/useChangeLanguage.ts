import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "../components/ToastProvider";
import { changeLanguage } from "../i18n";

/** Changes the UI's language, saying so when it can't be fetched and leaving the present one. */
export function useChangeLanguage(): (code: string) => void {
  const { t } = useTranslation("app");
  const showToast = useToast();
  return useCallback(
    (code) =>
      void changeLanguage(code).catch(() =>
        showToast({ message: t("profile.language.loadFailed"), severity: "error" }),
      ),
    [showToast, t],
  );
}
