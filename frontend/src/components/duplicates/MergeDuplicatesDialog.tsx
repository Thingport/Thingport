import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, keyframes } from "@mui/material/styles";
import CallMergeIcon from "@mui/icons-material/CallMerge";
import CheckIcon from "@mui/icons-material/Check";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FilterNoneRoundedIcon from "@mui/icons-material/FilterNoneRounded";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import LinkIcon from "@mui/icons-material/Link";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import { UnauthorizedError } from "../../api/client";
import { type DuplicateModel, type Print, type PrintDuplicates, printsApi } from "../../api/prints";
import { formatFileSize } from "../../utils/fileSize";
import { oneOrSeveral } from "../../utils/oneOrSeveral";
import HelpTip from "../HelpTip";
import { SectionLabel } from "../Layout/ConfigurationDialog/parts";
import { Outcome } from "../MergeDialog";
import ProviderBadge from "../ProviderBadge";
import { siteList } from "../siteLinks/sites";
import { useToast } from "../ToastProvider";
import { bestToKeep, matchToKept, mergeOutcome, strongMatches } from "./duplicateSets";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The model the dialog was opened from, and its duplicates. */
  found: PrintDuplicates;
  /** The merge went through into `keptId` and `mergedIds` are gone; `print` is null when the kept model couldn't be
   *  read back. */
  onMerged: (keptId: string, print: Print | null, mergedIds: string[]) => void;
  /** The user said none of them is a duplicate of the model. */
  onDismissed: () => void;
  /** A merge into `keptId` failed with `message`, perhaps part way: what's listed may no longer be so. */
  onStale: (keptId: string, message: string) => void;
  onUnauthorized?: () => void;
  /** How the merge is sent, when not as the models' owner: an admin merging someone else's. */
  mergeBy?: MergeBy;
  /** Whether "Not duplicates" is offered: it's the owner's to say. */
  canDismiss?: boolean;
};

export type MergeBy = (
  keptId: string,
  ids: string[],
  taking: { files: boolean; pictures: boolean },
) => Promise<{ print: Print | null; merged_ids: string[] }>;

const fadeIn = keyframes`
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: none; }
`;
const motion = { "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" } } as const;

/** Merges a model's duplicates into the one the user keeps. The ticked ones go; of their files and pictures only what
 *  the switches ask for comes along, and what the merge does is spelled out before anything changes. */
export default function MergeDuplicatesDialog({
  open,
  onClose,
  found,
  onMerged,
  onDismissed,
  onStale,
  onUnauthorized,
  mergeBy = printsApi.merge,
  canDismiss = true,
}: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const models = useMemo(() => [found.model, ...found.duplicates], [found]);
  const [keptId, setKeptId] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [files, setFiles] = useState(true);
  const [pictures, setPictures] = useState(false);
  const [busy, setBusy] = useState<"merge" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fresh each open: the ones sure to be the same design are ticked, one sharing only some files waits for a tick.
  useEffect(() => {
    if (!open) return;
    const sure = [found.model, ...strongMatches(found.duplicates)];
    setTicked(new Set(sure.map((model) => model.id)));
    setKeptId(bestToKeep(sure)?.id ?? found.model.id);
    setFiles(true);
    setPictures(false);
    setError(null);
    // Only on opening: a refresh behind an open dialog mustn't undo what was picked in it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const kept = models.find((model) => model.id === keptId) ?? found.model;
  const others = models.filter((model) => model !== kept && ticked.has(model.id));
  const outcome = mergeOutcome(kept, others, { files, pictures });
  const list = (parts: string[]) => new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(parts);
  const quoted = (names: DuplicateModel[]) =>
    list(names.map((model) => t("models:merge.quoted", { name: model.name })));

  const fail = (err: unknown, fallback: string) => {
    if (err instanceof UnauthorizedError) onUnauthorized?.();
    else setError(err instanceof Error ? err.message : fallback);
  };

  const merge = async () => {
    setBusy("merge");
    setError(null);
    try {
      const result = await mergeBy(
        kept.id,
        others.map((model) => model.id),
        { files, pictures },
      );
      showToast({
        message: t("models:merge.models.merged", { count: result.merged_ids.length, name: kept.name }),
        severity: "success",
      });
      onMerged(kept.id, result.print, result.merged_ids);
      onClose();
    } catch (err) {
      fail(err, t("models:merge.failed"));
      if (!(err instanceof UnauthorizedError)) {
        onStale(kept.id, err instanceof Error ? err.message : t("models:merge.failed"));
      }
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async () => {
    setBusy("dismiss");
    setError(null);
    try {
      await printsApi.dismissDuplicates(
        found.model.id,
        found.duplicates.map((model) => model.id),
      );
      showToast({ message: t("models:duplicates.dismissed"), severity: "info" });
      onDismissed();
      onClose();
    } catch (err) {
      fail(err, t("models:duplicates.dismissFailed"));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setTicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const holds = (model: DuplicateModel) =>
    [
      t("models:merge.models.fileCount", { count: model.files.length }),
      formatFileSize(model.files.reduce((sum, file) => sum + file.size, 0)),
      ...(model.pictures > 0 ? [t("models:merge.models.pictureCount", { count: model.pictures })] : []),
      ...(model.print_count > 0 ? [t("models:duplicates.printed", { n: model.print_count })] : []),
    ].join(" · ");

  const matchText = (model: DuplicateModel) => {
    const { identical, onlyHere } = matchToKept(kept, model);
    const same = !identical
      ? t("models:duplicates.match.none")
      : onlyHere
        ? t("models:duplicates.match.some", { identical, total: model.files.length })
        : t("models:duplicates.match.all");
    return {
      sure: identical > 0 && !onlyHere,
      text: onlyHere && identical ? `${same} · ${t("models:duplicates.match.onlyHere", { n: onlyHere })}` : same,
    };
  };

  const removed = list([
    t("models:collections.card.itemCount", { count: others.length }),
    ...(outcome.removedFiles ? [t("models:merge.models.fileCount", { count: outcome.removedFiles })] : []),
  ]);

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} fullWidth maxWidth="sm">
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <FilterNoneRoundedIcon color="primary" />
        {t("models:duplicates.title")}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <Box>
            <SectionLabel>
              {t("models:duplicates.keep")}
              <HelpTip text={t("models:duplicates.keepHelp")} />
            </SectionLabel>
            <Stack spacing={0.75} sx={{ maxHeight: 300, overflowY: "auto", p: "2px", m: "-2px" }}>
              {models.map((model) => {
                const isKept = model === kept;
                const goes = !isKept && ticked.has(model.id);
                const match = isKept ? null : matchText(model);
                return (
                  <Stack
                    key={model.id}
                    direction="row"
                    alignItems="center"
                    sx={(theme) => ({
                      borderRadius: "10px",
                      border: 1,
                      borderColor: isKept ? "primary.main" : "divider",
                      bgcolor: isKept ? alpha(theme.palette.primary.main, 0.08) : "transparent",
                      boxShadow: isKept ? `inset 0 0 0 1px ${theme.palette.primary.main}` : "none",
                      transition: "border-color 150ms, background-color 150ms, box-shadow 150ms",
                      ...motion,
                    })}
                  >
                    <Tooltip title={isKept ? "" : t("models:duplicates.include")}>
                      <Checkbox
                        size="small"
                        checked={isKept || goes}
                        disabled={isKept || Boolean(busy)}
                        onChange={() => toggle(model.id)}
                        slotProps={{ input: { "aria-label": `${t("models:duplicates.include")}: ${model.name}` } }}
                        sx={{ ml: 0.25 }}
                      />
                    </Tooltip>
                    <ButtonBase
                      aria-pressed={isKept}
                      disabled={Boolean(busy)}
                      // Its tick stays as it was: one that waited for a tick waits again once another is kept.
                      onClick={() => setKeptId(model.id)}
                      sx={{
                        flex: 1,
                        minWidth: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "flex-start",
                        gap: 1.25,
                        p: 0.75,
                        pl: 0.25,
                        pr: 1,
                        borderRadius: "10px",
                        textAlign: "left",
                        "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 },
                      }}
                    >
                      <Box
                        sx={{
                          width: 40,
                          height: 40,
                          flexShrink: 0,
                          borderRadius: "8px",
                          overflow: "hidden",
                          bgcolor: "action.hover",
                          // The ones going away fade back, so the kept one reads first.
                          opacity: goes ? 0.6 : 1,
                          filter: goes ? "grayscale(0.6)" : "none",
                          transition: "opacity 200ms, filter 200ms",
                          ...motion,
                        }}
                      >
                        {model.thumb_url ? (
                          <Box
                            component="img"
                            src={printsApi.fileUrl(model.thumb_url)}
                            alt=""
                            sx={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        ) : (
                          <Stack
                            alignItems="center"
                            justifyContent="center"
                            sx={{ height: "100%", color: "text.disabled" }}
                          >
                            <ViewInArOutlinedIcon fontSize="small" />
                          </Stack>
                        )}
                      </Box>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Stack direction="row" alignItems="center" spacing={0.75}>
                          <Typography variant="body2" fontWeight={isKept ? 700 : 500} noWrap title={model.name}>
                            {model.name}
                          </Typography>
                          <ProviderBadge
                            provider={model.source_provider}
                            size={18}
                            interactive={false}
                            sx={{ flexShrink: 0, boxShadow: "none" }}
                          />
                        </Stack>
                        <Typography variant="caption" color="text.secondary" component="div" noWrap>
                          {holds(model)}
                        </Typography>
                        {match && (
                          <Typography
                            variant="caption"
                            component="div"
                            noWrap
                            sx={{ color: match.sure ? "success.main" : "warning.main", fontWeight: 600 }}
                          >
                            {match.text}
                          </Typography>
                        )}
                      </Box>
                      <StatePill
                        state={isKept ? "kept" : goes ? "goes" : "stays"}
                        label={
                          isKept
                            ? t("models:merge.kept")
                            : goes
                              ? t("models:merge.models.goes")
                              : t("models:duplicates.stays")
                        }
                      />
                    </ButtonBase>
                  </Stack>
                );
              })}
            </Stack>
          </Box>

          <Box>
            <SectionLabel>{t("models:duplicates.bring")}</SectionLabel>
            <Stack sx={{ ml: 0.25 }}>
              <BringSwitch
                checked={files}
                onChange={setFiles}
                disabled={Boolean(busy) || (!outcome.newFiles && !outcome.supporting)}
                label={
                  outcome.newFiles
                    ? t("models:duplicates.filesCount", { n: outcome.newFiles })
                    : t("models:duplicates.files")
                }
                help={t("models:duplicates.filesHelp")}
              />
              <BringSwitch
                checked={pictures}
                onChange={setPictures}
                disabled={Boolean(busy) || !outcome.pictures}
                label={
                  outcome.pictures
                    ? t("models:duplicates.picturesCount", { n: outcome.pictures })
                    : t("models:duplicates.pictures")
                }
                help={t("models:duplicates.picturesHelp")}
              />
            </Stack>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
              {t("models:duplicates.always")}
            </Typography>
          </Box>

          <Box>
            <SectionLabel>{t("models:merge.after")}</SectionLabel>
            <Box sx={{ border: 1, borderColor: "divider", borderRadius: "10px", p: 1.5 }}>
              <Typography
                key={kept.id}
                variant="subtitle1"
                fontWeight={700}
                noWrap
                title={kept.name}
                sx={{ animation: `${fadeIn} 200ms ease-out`, ...motion }}
              >
                {kept.name}
              </Typography>
              {others.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
                  {t("models:duplicates.nothingTicked")}
                </Typography>
              ) : (
                <Stack component="ul" spacing={0.75} sx={{ listStyle: "none", p: 0, m: 0, mt: 1.25 }}>
                  <Outcome icon={<DeleteOutlineIcon fontSize="small" color="error" />}>
                    {t("models:duplicates.after.removed", { what: removed })}
                    {outcome.freed > 0 &&
                      ` ${t("models:duplicates.after.freed", { size: formatFileSize(outcome.freed) })}`}
                  </Outcome>
                  {outcome.linkProviders.length > 0 && (
                    <Outcome icon={<LinkIcon fontSize="small" color="primary" />}>
                      {t("models:duplicates.after.links", { sites: siteList(outcome.linkProviders, i18n.language) })}
                    </Outcome>
                  )}
                  <Outcome icon={<LockOutlinedIcon fontSize="small" color="action" />}>
                    {t("models:duplicates.after.keeps", { name: kept.name })}
                  </Outcome>
                  {outcome.shared.length > 0 && (
                    <Outcome icon={<LinkOffIcon fontSize="small" color="warning" />}>
                      {t("models:duplicates.after.shareLink", {
                        names: quoted(outcome.shared),
                        count: oneOrSeveral(outcome.shared.length),
                      })}
                    </Outcome>
                  )}
                </Stack>
              )}
            </Box>
          </Box>

          {error && <Alert severity="error">{error}</Alert>}
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color: "text.secondary" }}>
            <InfoOutlinedIcon sx={{ fontSize: 16 }} />
            <Typography variant="caption">{t("models:merge.cantUndo")}</Typography>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        {canDismiss && (
          <Tooltip title={t("models:duplicates.notDuplicatesHelp")}>
            <span>
              <Button
                color="inherit"
                onClick={() => void dismiss()}
                disabled={Boolean(busy) || found.duplicates.length === 0}
                startIcon={busy === "dismiss" ? <CircularProgress size={14} color="inherit" /> : undefined}
              >
                {t("models:duplicates.notDuplicates")}
              </Button>
            </span>
          </Tooltip>
        )}
        <Box sx={{ flex: 1 }} />
        <Button onClick={onClose} disabled={Boolean(busy)}>
          {t("common:cancel")}
        </Button>
        <Button
          variant="contained"
          onClick={() => void merge()}
          disabled={Boolean(busy) || others.length === 0}
          startIcon={
            busy === "merge" ? <CircularProgress size={14} color="inherit" /> : <CallMergeIcon fontSize="small" />
          }
        >
          {t("models:merge.models.title", { count: others.length + 1 })}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function BringSwitch({
  checked,
  onChange,
  disabled,
  label,
  help,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
  label: string;
  help: string;
}) {
  return (
    <Stack direction="row" alignItems="center">
      <FormControlLabel
        sx={{ mr: 0 }}
        control={
          <Switch
            size="small"
            checked={checked && !disabled}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked)}
          />
        }
        label={<Typography variant="body2">{label}</Typography>}
      />
      <HelpTip text={help} />
    </Stack>
  );
}

function StatePill({ state, label }: { state: "kept" | "goes" | "stays"; label: string }) {
  return (
    <Box
      key={state}
      component="span"
      sx={(theme) => ({
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        gap: 0.5,
        px: 1,
        py: 0.25,
        borderRadius: "999px",
        fontSize: "0.72rem",
        fontWeight: 600,
        whiteSpace: "nowrap",
        color: state === "kept" ? "primary.contrastText" : state === "goes" ? "error.main" : "text.secondary",
        bgcolor:
          state === "kept"
            ? "primary.main"
            : state === "goes"
              ? alpha(theme.palette.error.main, 0.1)
              : theme.palette.action.hover,
        animation: `${fadeIn} 180ms ease-out`,
        ...motion,
      })}
    >
      {state === "kept" && <CheckIcon sx={{ fontSize: 14 }} />}
      {state === "goes" && <DeleteOutlineIcon sx={{ fontSize: 14 }} />}
      {label}
    </Box>
  );
}
