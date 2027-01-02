import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ScheduleOutlinedIcon from "@mui/icons-material/ScheduleOutlined";
import type { NewApiToken } from "../../../api/apiTokens";
import CodeBlock from "../../../components/CodeBlock";
import { copyText } from "../../../utils/clipboard";
import { useDate } from "./labels";

/** A token just made, the one time it can be seen: to copy, with the command that connects an assistant filled in. */
export default function TokenReveal({ token, mcpOff }: { token: NewApiToken; mcpOff: boolean }) {
  const { t } = useTranslation("app");
  const date = useDate();
  const [copied, setCopied] = React.useState(false);
  const box = React.useRef<HTMLElement>(null);

  // Where the browser won't copy, the token is selected so it can be copied by hand.
  const copy = async () => {
    try {
      await copyText(token.token);
      setCopied(true);
    } catch {
      if (box.current) window.getSelection()?.selectAllChildren(box.current);
    }
  };

  // Same origin as the app: nginx (or Vite in dev) passes /api through to the backend.
  const command = `claude mcp add --transport http thingport ${window.location.origin}/api/mcp --header "Authorization: Bearer ${token.token}"`;

  return (
    <Stack spacing={1.75}>
      <Typography variant="body2">{t("profile.apiToken.copyNow")}</Typography>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          p: 0.75,
          pl: 1.5,
          border: 1,
          borderColor: "divider",
          borderRadius: "8px",
        }}
      >
        <Box
          component="code"
          ref={box}
          sx={{
            flex: 1,
            minWidth: 0,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            fontSize: "0.75rem",
            overflowWrap: "anywhere",
            color: (theme) => theme.thingport.headingText,
          }}
        >
          {token.token}
        </Box>
        <Button
          variant="contained"
          size="small"
          startIcon={copied ? <CheckIcon /> : <ContentCopyIcon />}
          onClick={() => void copy()}
          sx={{ flexShrink: 0 }}
        >
          {copied ? t("profile.apiToken.copied") : t("profile.apiToken.copy")}
        </Button>
      </Box>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary" }}>
        <ScheduleOutlinedIcon sx={{ fontSize: 17 }} />
        <Typography variant="caption">
          {token.expires_at
            ? t("profile.connectedApps.worksUntil", { date: date(token.expires_at) })
            : t("profile.connectedApps.worksForever")}
        </Typography>
      </Stack>
      {token.mcp_tools.length > 0 && !mcpOff && (
        <Box>
          <Typography variant="body2">{t("profile.apiToken.mcp.connect")}</Typography>
          <CodeBlock code={command} />
        </Box>
      )}
    </Stack>
  );
}
