import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import TerminalIcon from "@mui/icons-material/Terminal";
import { apiTokensApi, type ApiToken, type ApiTokenCatalog, type McpToolInfo } from "../../../api/apiTokens";
import { UnauthorizedError } from "../../../api/client";
import { useConfirm } from "../../../components/ConfirmProvider";
import McpConnectDialog from "../../../components/mcp/McpConnectDialog";
import { SectionLabel } from "../../../components/Layout/ConfigurationDialog/parts";
import PermissionRow from "../../../components/PermissionRow";
import { useToast } from "../../../components/ToastProvider";

type Props = {
  token: ApiToken;
  catalog: ApiTokenCatalog;
  onChange: (token: ApiToken) => void;
  onUnauthorized?: () => void;
};

/** Token permissions' MCP panel: which tools the token may call at /api/mcp. Each choice saves on its own, so there's no
 *  unsaved state to lose; a refused save puts it back. */
export default function McpPermissionsSection({ token, catalog, onChange, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const confirm = useConfirm();
  const toast = useToast();
  const [saving, setSaving] = React.useState<string | null>(null);
  const [connectOpen, setConnectOpen] = React.useState(false);
  // Ahead of the server while a save is in flight; back in step with it once the save answers.
  const [selected, setSelected] = React.useState<string[]>(token.mcp_tools);
  React.useEffect(() => setSelected(token.mcp_tools), [token.mcp_tools]);
  const enabled = new Set(selected);

  // A tool added on the server before its translation falls back to the server's English text.
  const label = (tool: McpToolInfo, part: "title" | "description") => {
    const key = `profile.apiToken.mcp.tools.${tool.name}.${part}`;
    return i18n.exists(key, { ns: "app" }) ? t(key) : tool[part];
  };

  const toggle = async (tool: McpToolInfo, on: boolean) => {
    const name = tool.name;
    // Reading needs no second thought; letting an assistant change the library does.
    if (on && !tool.read_only) {
      const ok = await confirm({
        title: t("profile.apiToken.mcp.writeConfirmTitle", { tool: label(tool, "title") }),
        message: t("profile.apiToken.mcp.writeConfirmMessage"),
        confirmLabel: t("profile.apiToken.mcp.writeConfirm"),
      });
      if (!ok) return;
    }
    // Only the offered tools: the server keeps the ticks of any an admin has hidden.
    const next = catalog.available_mcp_tools
      .map((available) => available.name)
      .filter((other) => (other === name ? on : enabled.has(other)));
    setSelected(next);
    setSaving(name);
    try {
      onChange(await apiTokensApi.update(token.id, { mcp_tools: next }));
    } catch (err) {
      setSelected(token.mcp_tools);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else toast({ message: t("profile.apiToken.mcp.failed"), severity: "error" });
    } finally {
      setSaving(null);
    }
  };

  // Studio's tools are one permission: every step of a design, or none.
  const studioTools = catalog.available_mcp_tools.filter((tool) => tool.group === "studio");
  const studioOn = studioTools.length > 0 && studioTools.every((tool) => enabled.has(tool.name));
  const toggleStudio = async (on: boolean) => {
    const writes = studioTools.some((tool) => !tool.read_only);
    if (on && writes) {
      const ok = await confirm({
        title: t("profile.apiToken.mcp.writeConfirmTitle", { tool: t("profile.apiToken.mcp.studio.title") }),
        message: t("profile.apiToken.mcp.studio.confirm"),
        confirmLabel: t("profile.apiToken.mcp.writeConfirm"),
      });
      if (!ok) return;
    }
    const names = new Set(studioTools.map((tool) => tool.name));
    const next = catalog.available_mcp_tools
      .map((available) => available.name)
      .filter((other) => (names.has(other) ? on : enabled.has(other)));
    setSelected(next);
    setSaving("studio");
    try {
      onChange(await apiTokensApi.update(token.id, { mcp_tools: next }));
    } catch (err) {
      setSelected(token.mcp_tools);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else toast({ message: t("profile.apiToken.mcp.failed"), severity: "error" });
    } finally {
      setSaving(null);
    }
  };

  const ungrouped = catalog.available_mcp_tools.filter((tool) => !tool.group);
  const groups = [
    { key: "reads", tools: ungrouped.filter((tool) => tool.read_only) },
    { key: "writes", tools: ungrouped.filter((tool) => !tool.read_only) },
  ].filter((group) => group.tools.length);

  return (
    <>
      <Box sx={{ mb: 1.5, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1, minWidth: 180 }}>
          {t("profile.apiToken.mcp.subtitle")}
        </Typography>
        {catalog.mcp_access !== "off" && (
          <Button size="small" startIcon={<TerminalIcon />} onClick={() => setConnectOpen(true)}>
            {t("mcpConnect.open")}
          </Button>
        )}
      </Box>
      <McpConnectDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
      {catalog.mcp_access === "off" ? (
        <Typography variant="body2" color="text.secondary">
          {t("profile.apiToken.mcp.adminOff")}
        </Typography>
      ) : (
        <Stack spacing={2.5}>
          {groups.map((group) => (
            <Box key={group.key}>
              <SectionLabel>
                {group.key === "reads" ? t("profile.apiToken.mcp.reads") : t("profile.apiToken.mcp.writes")}
              </SectionLabel>
              {group.tools.map((tool) => (
                <PermissionRow
                  key={tool.name}
                  name={tool.name}
                  title={label(tool, "title")}
                  description={label(tool, "description")}
                  allowed={enabled.has(tool.name)}
                  disabled={saving !== null}
                  onChange={(on) => void toggle(tool, on)}
                />
              ))}
            </Box>
          ))}
          {studioTools.length > 0 && (
            <Box>
              <SectionLabel>{t("profile.apiToken.mcp.studio.heading")}</SectionLabel>
              <PermissionRow
                name="studio"
                title={t("profile.apiToken.mcp.studio.title")}
                description={t("profile.apiToken.mcp.studio.description")}
                allowed={studioOn}
                disabled={saving !== null}
                onChange={(on) => void toggleStudio(on)}
              />
            </Box>
          )}
          {catalog.mcp_access === "read" && (
            <Typography variant="caption" color="text.secondary">
              {t("profile.apiToken.mcp.adminReadOnly")}
            </Typography>
          )}
        </Stack>
      )}
    </>
  );
}
