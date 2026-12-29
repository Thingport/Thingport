import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import CloseIcon from "@mui/icons-material/Close";
import { UnauthorizedError } from "../../../api/client";
import { type AuthSlot, type ProviderId, manifestOf } from "../../../providers/index.generated";
import Segmented from "../../controls/Segmented";
import { ProviderLogo } from "./providerLogos";

type Props = {
  id: ProviderId;
  /** The credential to connect first: the tile's, or another of the user's (Cults3D's browser sign-in). */
  auth: AuthSlot;
  /** For a provider with several sites, each one's sign-in, which a toggle at the top switches between; else none. */
  sites: readonly AuthSlot[];
  siteName: (slot: string) => string;
  name: string;
  onCancel: () => void;
  /** The credential and each field's value, by the name the API takes it under. */
  onConnect: (auth: AuthSlot, values: Record<string, string>) => Promise<void>;
  onUnauthorized?: () => void;
  /** One side of a dialog that has a heading of its own: no frame, and the buttons where a dialog's go. */
  inDialog?: boolean;
};

const camelCase = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** A site's own host, as its toggle names it beside the site: voxelshare.cn. */
function siteHost(id: ProviderId, slot: string): string {
  const manifest = manifestOf(id);
  const site = slot === "default" ? manifest.site : manifest.regions?.find((region) => region.id === slot)?.site;
  return site ? new URL(site).hostname.replace(/^www\./, "") : "";
}

/** Asks for one of a provider's sign-ins: how to get it, and a field for each of its values. */
export default function ConnectBox({
  id,
  auth: first,
  sites,
  siteName,
  name,
  onCancel,
  onConnect,
  onUnauthorized,
  inDialog = false,
}: Props) {
  const { t } = useTranslation(["app", "common"]);
  const [auth, setAuth] = React.useState(first);
  const [drafts, setDrafts] = React.useState<string[]>(() => first.fields.map(() => ""));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const site = sites.some((s) => s.slot === auth.slot);
  // Another credential of the user's, with words of its own; another site's sign-in is the tile's, worded as it is.
  const extra = auth.slot !== "default" && !site;
  const keyPrefix = auth.slot !== "default" ? `providers:${id}.connect.${auth.slot}` : `providers:${id}.connect`;

  /** Another site starts empty: a sign-in is one site's, and what was typed for one is never sent to the other. */
  const switchSite = (slot: string) => {
    const next = sites.find((s) => s.slot === slot);
    if (!next || next.slot === auth.slot) return;
    setDrafts(next.fields.map(() => ""));
    setError(null);
    setAuth(next);
  };
  const steps = t(`${keyPrefix}.steps`, { returnObjects: true }) as string[];
  // Where there are several, each says what it is.
  const labelled = auth.fields.length > 1;
  const ready = drafts.every((draft) => Boolean(draft.trim()));
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  // It opens below the icons, often past the bottom of the panel.
  React.useEffect(() => {
    if (!inDialog) rootRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [inDialog]);

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      await onConnect(auth, Object.fromEntries(auth.fields.map((field, i) => [field.name, drafts[i].trim()])));
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(err instanceof Error ? err.message : t("providers.failed"));
      setSaving(false);
    }
  };

  const form = (
    <>
      {sites.length > 1 && (
        <Box sx={{ mb: 1.5 }}>
          <Segmented
            value={auth.slot}
            options={sites.map((s) => ({ value: s.slot, label: `${siteName(s.slot)} · ${siteHost(id, s.slot)}` }))}
            onChange={switchSite}
            label={t("providers.site")}
            disabled={saving}
          />
        </Box>
      )}
      <Box
        component="ol"
        sx={{ m: 0, mb: 1.5, pl: 2.5, color: "text.secondary", fontSize: "0.75rem", "& li": { mb: 0.5 } }}
      >
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </Box>
      {auth.scope === "instance" && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1.5 }}>
          {t(`providers:${id}.connect.shared`)}
        </Typography>
      )}
      {auth.fields.map((field, i) => (
        <TextField
          key={field.name}
          fullWidth
          multiline={field.multiline}
          minRows={field.multiline ? 3 : undefined}
          size="small"
          type={field.secret ? "password" : undefined}
          label={labelled ? t(`${keyPrefix}.${camelCase(field.name)}Label`) : undefined}
          value={drafts[i]}
          onChange={(e) => setDrafts((current) => current.map((draft, j) => (j === i ? e.target.value : draft)))}
          onKeyDown={(e) => {
            if (!field.multiline && e.key === "Enter") void submit();
          }}
          placeholder={i === 0 ? t(`${keyPrefix}.placeholder`) : undefined}
          disabled={saving}
          autoComplete="off"
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={i === 0}
          sx={i > 0 ? { mt: 1.5 } : undefined}
        />
      ))}
      {error && (
        <Alert severity="error" sx={{ mt: 1.5 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
    </>
  );
  const connect = (
    <Button
      size={inDialog ? undefined : "small"}
      variant="contained"
      onClick={() => void submit()}
      disabled={saving || !ready}
    >
      {saving ? t("providers.connecting") : extra ? t(`${keyPrefix}.save`) : t("providers.connect")}
    </Button>
  );
  const cancel = (
    <Button size={inDialog ? undefined : "small"} onClick={onCancel} disabled={saving}>
      {t("common:cancel")}
    </Button>
  );

  if (inDialog) {
    return (
      <>
        <DialogContent>{form}</DialogContent>
        <DialogActions>
          {cancel}
          {connect}
        </DialogActions>
      </>
    );
  }
  return (
    <Box ref={rootRef} sx={{ mt: 2.5, p: 2, border: 1, borderColor: "divider", borderRadius: "12px" }}>
      <Stack direction="row" alignItems="center" spacing={1.25} sx={{ mb: 1.5 }}>
        <ProviderLogo id={id} size={20} />
        <Typography
          variant="body2"
          fontWeight={600}
          sx={{ flex: 1, color: (muiTheme) => muiTheme.thingport.headingText }}
        >
          {extra ? t(`${keyPrefix}.title`) : t("providers.connectTitle", { name })}
        </Typography>
        <IconButton size="small" onClick={onCancel} aria-label={t("common:close") ?? undefined}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Stack>
      {form}
      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        {connect}
        {cancel}
      </Stack>
    </Box>
  );
}
