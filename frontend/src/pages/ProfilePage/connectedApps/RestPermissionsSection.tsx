import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { apiTokensApi, type ApiToken, type ApiTokenCatalog } from "../../../api/apiTokens";
import { UnauthorizedError } from "../../../api/client";
import HelpTip from "../../../components/HelpTip";
import { SectionLabel } from "../../../components/Layout/ConfigurationDialog/parts";
import PermissionRow from "../../../components/PermissionRow";
import { useToast } from "../../../components/ToastProvider";
import { useScopeLabel } from "./labels";

type Props = {
  token: ApiToken;
  catalog: ApiTokenCatalog;
  onChange: (token: ApiToken) => void;
  onUnauthorized?: () => void;
};

const MEDIA = new Set(["images", "files"]);
const OTHER = "other";

/** Token permissions' REST panel: what other apps using the token may read under /api. Each choice saves
 *  on its own, as in the MCP panel; a refused save puts it back. */
export default function RestPermissionsSection({ token, catalog, onChange, onUnauthorized }: Props) {
  const { t } = useTranslation("app");
  const label = useScopeLabel();
  const toast = useToast();
  const [saving, setSaving] = React.useState(false);
  // Ahead of the server while a save is in flight; back in step with it once the save answers.
  const [selected, setSelected] = React.useState<string[]>(token.rest_scopes);
  React.useEffect(() => setSelected(token.rest_scopes), [token.rest_scopes]);
  const enabled = new Set(selected);

  const toggle = async (id: string, on: boolean) => {
    const next = catalog.available_rest_scopes
      .map((scope) => scope.id)
      .filter((other) => (other === id ? on : enabled.has(other)));
    setSelected(next);
    setSaving(true);
    try {
      onChange(await apiTokensApi.update(token.id, { rest_scopes: next }));
    } catch (err) {
      setSelected(token.rest_scopes);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else toast({ message: t("profile.apiToken.rest.failed"), severity: "error" });
    } finally {
      setSaving(false);
    }
  };

  const scopes = catalog.available_rest_scopes;
  const groups = [
    { key: "library", scopes: scopes.filter((scope) => !MEDIA.has(scope.id) && scope.id !== OTHER) },
    { key: "media", scopes: scopes.filter((scope) => MEDIA.has(scope.id)) },
    { key: "other", scopes: scopes.filter((scope) => scope.id === OTHER) },
  ].filter((group) => group.scopes.length);

  return (
    <>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, mb: 1.5 }}>
        {t("profile.apiToken.rest.subtitle")}
        <HelpTip text={t("profile.apiToken.rest.description")} />
      </Typography>
      <Stack spacing={2.5}>
        {groups.map((group) => (
          <Box key={group.key}>
            <SectionLabel>{t(`profile.apiToken.rest.groups.${group.key}`)}</SectionLabel>
            {group.scopes.map((scope) => (
              <PermissionRow
                key={scope.id}
                name={scope.id}
                title={label(scope, "title")}
                description={label(scope, "description")}
                allowed={enabled.has(scope.id)}
                disabled={saving}
                onChange={(on) => void toggle(scope.id, on)}
              />
            ))}
          </Box>
        ))}
      </Stack>
    </>
  );
}
