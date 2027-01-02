import React from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import CheckIcon from "@mui/icons-material/Check";
import { apiTokensApi, type ApiTokenCatalog, type ApiTokenKind, type NewApiToken } from "../../../api/apiTokens";
import Segmented from "../../../components/controls/Segmented";
import TokenReveal from "./TokenReveal";
import { TokenKindIcon, useDate, useExpiryOptions, useScopeLabel } from "./labels";
import { expiryDays, TOKEN_KINDS, TOKEN_PRESETS, type ExpiryChoice } from "./newTokenPresets";
import type { ConnectedAppsState } from "./useConnectedApps";

const DAY_MS = 24 * 60 * 60 * 1000;

const stepIn = keyframes`
  from { opacity: 0; transform: translateX(8px); }
  to { opacity: 1; transform: none; }
`;

type Props = {
  open: boolean;
  catalog: ApiTokenCatalog;
  state: ConnectedAppsState;
  /** Closed without making one. */
  onClose: () => void;
  /** Closed after making one, by its id. */
  onDone: (id: string) => void;
};

/** Makes an API token in three steps: what it's for, its name and permissions, and the token to copy. */
export default function NewTokenDialog({ open, onClose, ...rest }: Props) {
  // The steps are its content, so each opening starts over.
  const [locked, setLocked] = React.useState(false);
  return (
    <Dialog
      open={open}
      // From when it's being made, only the button closes it: a click beside it would lose the token for good.
      onClose={() => !locked && onClose()}
      fullWidth
      maxWidth="sm"
      aria-labelledby="new-token-title"
    >
      <Steps {...rest} onClose={onClose} onLock={setLocked} />
    </Dialog>
  );
}

function Steps({ catalog, state, onClose, onDone, onLock }: Omit<Props, "open"> & { onLock: (on: boolean) => void }) {
  const { t } = useTranslation(["app", "common"]);
  const date = useDate();
  const scopeLabel = useScopeLabel();
  const expiryOptions = useExpiryOptions();
  const mcpOff = catalog.mcp_access === "off";
  const offered = catalog.available_rest_scopes;

  const [step, setStep] = React.useState(0);
  const [openedAt] = React.useState(() => Date.now());
  const [kind, setKind] = React.useState<ApiTokenKind | null>(null);
  const [name, setName] = React.useState("");
  const [expiry, setExpiry] = React.useState<ExpiryChoice>("90");
  const [scopes, setScopes] = React.useState<ReadonlySet<string>>(new Set());
  const [mcp, setMcp] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [made, setMade] = React.useState<NewApiToken | null>(null);

  // The dialog's own content goes with it, so what it left locked is let go for the next one.
  React.useEffect(() => () => onLock(false), [onLock]);

  const choose = (next: ApiTokenKind) => {
    // Going back to look and picking the same one keeps what was changed.
    if (next !== kind) {
      const preset = TOKEN_PRESETS[next];
      setKind(next);
      setName(next === "other" ? "" : t(`profile.connectedApps.kinds.${next}.title`));
      setScopes(new Set(offered.map(({ id }) => id).filter((id) => preset.scopes.includes(id))));
      setMcp(preset.mcp && !mcpOff);
    }
    setStep(1);
  };

  const toggleScope = (id: string) =>
    setScopes((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const create = async () => {
    if (!kind) return;
    setBusy(true);
    onLock(true);
    const ok = await state.attempt(async () => {
      const created = await apiTokensApi.create({
        name: name.trim(),
        kind,
        rest_scopes: [...scopes],
        // Left out, the server gives it the tools that are on by default.
        ...(mcp ? {} : { mcp_tools: [] }),
        expires_in_days: expiryDays(expiry),
      });
      const { token: _secret, ...token } = created;
      state.putToken(token);
      setMade(created);
      setStep(2);
    });
    if (!ok) onLock(false);
    setBusy(false);
  };

  const days = expiryDays(expiry);
  const ready = name.trim() !== "" && (scopes.size > 0 || mcp);
  const steps = (["what", "access", "copy"] as const).map((id) => t(`profile.connectedApps.steps.${id}`));

  return (
    <>
      <DialogTitle id="new-token-title">
        {made ? t("profile.connectedApps.ready", { name: made.name }) : t("profile.connectedApps.newToken")}
      </DialogTitle>
      <DialogContent>
        <Box component="ol" sx={{ display: "flex", gap: 0.75, listStyle: "none", m: 0, mb: 2.5, p: 0 }}>
          {steps.map((label, index) => (
            <Box component="li" key={label} aria-current={index === step ? "step" : undefined} sx={{ flex: 1 }}>
              <Box
                sx={{
                  height: 3,
                  borderRadius: 1,
                  bgcolor: index <= step ? "primary.main" : "divider",
                  transition: "background-color 200ms",
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              />
              <Typography
                variant="caption"
                sx={{ color: index === step ? (theme) => theme.thingport.headingText : "text.secondary" }}
              >
                {label}
              </Typography>
            </Box>
          ))}
        </Box>

        <Box
          key={step}
          sx={{
            animation: `${stepIn} 180ms ease-out both`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        >
          {step === 0 && (
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
              {TOKEN_KINDS.map((value) => {
                const off = value === "assistant" && mcpOff;
                return (
                  <ButtonBase
                    key={value}
                    disabled={off}
                    onClick={() => choose(value)}
                    sx={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      justifyContent: "flex-start",
                      gap: 0.75,
                      p: 2,
                      textAlign: "left",
                      border: 1,
                      borderColor: value === kind ? "primary.main" : "divider",
                      borderRadius: "10px",
                      color: (theme) => theme.thingport.headingText,
                      transition: "border-color 150ms, background-color 150ms",
                      "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                      "&:hover": { borderColor: "primary.main", bgcolor: "action.hover" },
                      "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 1 },
                      "&.Mui-disabled": { opacity: 0.5 },
                    }}
                  >
                    <TokenKindIcon kind={value} fontSize="medium" />
                    <Typography variant="body2" fontWeight={600}>
                      {t(`profile.connectedApps.kinds.${value}.title`)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {off ? t("profile.apiToken.mcp.adminOff") : t(`profile.connectedApps.kinds.${value}.description`)}
                    </Typography>
                  </ButtonBase>
                );
              })}
            </Box>
          )}

          {step === 1 && (
            <Stack spacing={2.25}>
              <TextField
                label={t("common:name")}
                size="small"
                fullWidth
                // The step it was chosen in is gone, so focus has to go somewhere.
                // oxlint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 60 } }}
                // Its label would be cut off at the top of the animated box.
                sx={{ mt: 0.75 }}
              />
              <Box>
                <Typography variant="body2" sx={{ mb: 0.75 }}>
                  {t("profile.connectedApps.expiry")}
                </Typography>
                {/* On a phone the choices take a second row, rather than each a second line. */}
                <Box sx={{ "& button": { whiteSpace: "nowrap" } }}>
                  <Segmented
                    fullWidth
                    label={t("profile.connectedApps.expiry")}
                    value={expiry}
                    options={expiryOptions}
                    onChange={setExpiry}
                  />
                </Box>
                <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, mt: 0.5 }}>
                  {days === null
                    ? t("profile.connectedApps.worksForever")
                    : t("profile.connectedApps.worksUntil", { date: date(openedAt + days * DAY_MS) })}
                </Typography>
              </Box>
              <Box>
                <Typography variant="body2" sx={{ mb: 0.75 }}>
                  {t("profile.apiToken.permissions.rest")}
                </Typography>
                <Box
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a fieldset has layout rules of its own
                  role="group"
                  aria-label={t("profile.apiToken.permissions.rest")}
                  sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}
                >
                  {offered.map((scope) => (
                    <PermissionChip
                      key={scope.id}
                      label={scopeLabel(scope, "title")}
                      hint={scopeLabel(scope, "description")}
                      on={scopes.has(scope.id)}
                      onToggle={() => toggleScope(scope.id)}
                    />
                  ))}
                  {!mcpOff && (
                    <PermissionChip
                      label={t("profile.connectedApps.mcpTools")}
                      hint={t("profile.connectedApps.mcpToolsHint")}
                      on={mcp}
                      onToggle={() => setMcp((on) => !on)}
                    />
                  )}
                </Box>
                <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, mt: 0.75 }}>
                  {t("profile.connectedApps.permissionsLater")}
                </Typography>
              </Box>
            </Stack>
          )}

          {step === 2 && made && <TokenReveal token={made} mcpOff={mcpOff} />}
        </Box>
      </DialogContent>
      <DialogActions>
        {step === 0 && <Button onClick={onClose}>{t("common:cancel")}</Button>}
        {step === 1 && (
          <>
            <Button disabled={busy} onClick={() => setStep(0)}>
              {t("common:back")}
            </Button>
            <Button variant="contained" disabled={busy || !ready} onClick={() => void create()}>
              {t("profile.connectedApps.create")}
            </Button>
          </>
        )}
        {step === 2 && made && (
          <Button variant="contained" onClick={() => onDone(made.id)}>
            {t("profile.connectedApps.done")}
          </Button>
        )}
      </DialogActions>
    </>
  );
}

function PermissionChip(props: { label: string; hint: string; on: boolean; onToggle: () => void }) {
  const { label, hint, on, onToggle } = props;
  return (
    <Tooltip title={hint}>
      <Chip
        clickable
        aria-pressed={on}
        onClick={onToggle}
        color={on ? "primary" : "default"}
        variant="outlined"
        icon={on ? <CheckIcon /> : <AddIcon />}
        label={label}
        sx={{ bgcolor: on ? "action.selected" : undefined, ...(on && { color: "text.primary" }) }}
      />
    </Tooltip>
  );
}
