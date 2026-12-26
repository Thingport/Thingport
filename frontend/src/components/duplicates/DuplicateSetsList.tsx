import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import LinearProgress from "@mui/material/LinearProgress";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { keyframes } from "@mui/material/styles";
import FilterNoneRoundedIcon from "@mui/icons-material/FilterNoneRounded";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import RefreshIcon from "@mui/icons-material/Refresh";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import { adminApi } from "../../api/admin";
import { UnauthorizedError } from "../../api/client";
import {
  type DuplicateCheck,
  type DuplicateModel,
  type DuplicateSet,
  type DuplicateSets,
  printsApi,
} from "../../api/prints";
import { formatFileSize } from "../../utils/fileSize";
import HelpTip from "../HelpTip";
import { ListRowSkeletons } from "../ListSkeleton";
import ProviderBadge from "../ProviderBadge";
import { useToast } from "../ToastProvider";
import { matchToKept, setOutcome } from "./duplicateSets";
import MergeDuplicatesDialog, { type MergeBy } from "./MergeDuplicatesDialog";

/** Whose sets a list shows, and how its merges go. */
export type DuplicateSetsSource = {
  load: () => Promise<DuplicateSets>;
  check: () => Promise<{ check: DuplicateCheck | null }>;
  /** Set for an admin's list of everyone's: merges go as each set's owner, who also keeps the say on what isn't a
   *  duplicate. */
  mergeBy?: MergeBy;
};

export const OWN_DUPLICATES: DuplicateSetsSource = {
  load: printsApi.listDuplicateSets,
  check: printsApi.checkDuplicates,
};
export const EVERYONES_DUPLICATES: DuplicateSetsSource = {
  load: adminApi.duplicateSets,
  check: adminApi.checkDuplicates,
  mergeBy: adminApi.mergeDuplicates,
};

type Props = {
  source: DuplicateSetsSource;
  /** Told how many sets there are, each time the list is read. */
  onCount?: (count: number) => void;
  /** A merge went through: models are gone and one changed. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

const fadeIn = keyframes`
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
`;
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" } } as const;

/** Every set of duplicate models, one block each: its models, what's identical and what merging frees, with the merge
 *  dialog behind Review. The same list for a person's own models and for an admin's view of everyone's. */
export default function DuplicateSetsList({ source, onCount, onChanged, onUnauthorized }: Props) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const admin = Boolean(source.mergeBy);
  const [found, setFound] = useState<DuplicateSets | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Apart, as reading the list again clears the other.
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [dismissing, setDismissing] = useState<string | null>(null);
  // The set under review stays while its dialog fades out.
  const [reviewed, setReviewed] = useState<DuplicateSet | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  // The latest request's number: an answer to an older one is dropped.
  const asked = useRef(0);
  const told = useRef({ onCount, onUnauthorized });
  useEffect(() => {
    told.current = { onCount, onUnauthorized };
  }, [onCount, onUnauthorized]);

  const fail = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof UnauthorizedError) told.current.onUnauthorized?.();
      else setError(err instanceof Error ? err.message : fallback);
    },
    [setError],
  );

  /** Reads the list again. The answer, or null when it didn't come or a newer request took its place. */
  const reload = useCallback(async (): Promise<DuplicateSets | null> => {
    const mine = ++asked.current;
    try {
      const next = await source.load();
      if (mine !== asked.current) return null;
      setFound(next);
      setError(null);
      told.current.onCount?.(next.total);
      return next;
    } catch (err) {
      if (mine === asked.current) fail(err, t("models:duplicates.list.loadFailed"));
      return null;
    }
  }, [source, fail, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // While a check reads files, its progress; the read after it ended brings what it found.
  const checking = Boolean(found?.check?.running);
  useEffect(() => {
    if (!checking) return;
    let active = true;
    let timer = 0;
    // Each read waits for the one before: a slow answer isn't asked for again, or dropped for a newer request.
    const next = () => {
      timer = window.setTimeout(() => {
        void reload().finally(() => {
          if (active) next();
        });
      }, 1000);
    };
    next();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [checking, reload]);

  const check = async () => {
    setStarting(true);
    setError(null);
    try {
      await source.check();
      await reload();
    } catch (err) {
      fail(err, t("models:duplicates.list.checkFailed"));
    } finally {
      setStarting(false);
    }
  };

  /** None of the set's models is another's duplicate: every pair among them is remembered. */
  const dismiss = async (set: DuplicateSet) => {
    setDismissing(set.model.id);
    setDismissError(null);
    try {
      const models = [set.model, ...set.duplicates];
      for (const [index, model] of models.slice(0, -1).entries()) {
        await printsApi.dismissDuplicates(
          model.id,
          models.slice(index + 1).map((other) => other.id),
        );
      }
      showToast({ message: t("models:duplicates.list.dismissed"), severity: "info" });
    } catch (err) {
      if (err instanceof UnauthorizedError) told.current.onUnauthorized?.();
      else setDismissError(err instanceof Error ? err.message : t("models:duplicates.dismissFailed"));
    } finally {
      setDismissing(null);
      await reload();
    }
  };

  const review = (set: DuplicateSet) => {
    setReviewed(set);
    setReviewOpen(true);
  };

  if (!found) {
    return error ? <Alert severity="error">{error}</Alert> : <ListRowSkeletons count={4} twoLines trailing />;
  }

  const last = found.check;
  const freed = found.sets.reduce((sum, set) => sum + setOutcome(set).freed, 0);
  const checkButton = (
    <Button
      size="small"
      variant={found.unchecked && !found.sets.length ? "contained" : "outlined"}
      onClick={() => void check()}
      disabled={starting || checking}
      startIcon={starting || checking ? <CircularProgress size={14} color="inherit" /> : <RefreshIcon />}
      sx={{ flexShrink: 0 }}
    >
      {t("models:duplicates.list.check")}
    </Button>
  );
  const notes = (
    <>
      {checking && last && (
        <Box>
          <Typography variant="caption" color="text.secondary" aria-live="polite">
            {/* Everyone's check, seen by one person, comes without its numbers. */}
            {last.total
              ? t("models:duplicates.list.checking", { done: last.done, total: last.total })
              : t("models:duplicates.list.checkingAny")}
          </Typography>
          <LinearProgress
            variant={last.total ? "determinate" : "indeterminate"}
            value={last.total ? Math.min(100, (last.done / last.total) * 100) : undefined}
            sx={{ mt: 0.5, borderRadius: 1 }}
          />
        </Box>
      )}
      {!checking && found.unchecked > 0 && (
        <Typography variant="caption" color="text.secondary">
          {/* Asked to and couldn't: these stay unread however often it's checked. */}
          {last && !last.failed && last.skipped > 0
            ? t("models:duplicates.list.unreadable", { count: found.unchecked })
            : t("models:duplicates.list.unchecked", { count: found.unchecked })}
        </Typography>
      )}
      {!checking && last?.failed && <Alert severity="warning">{t("models:duplicates.list.checkFailed")}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      {dismissError && (
        <Alert severity="error" onClose={() => setDismissError(null)}>
          {dismissError}
        </Alert>
      )}
    </>
  );

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" alignItems="center" spacing={1}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" fontWeight={600}>
            {t("models:duplicates.list.summary", { count: found.total })}
            <HelpTip text={t(admin ? "models:duplicates.list.adminHelp" : "models:duplicates.list.help")} />
          </Typography>
          {freed > 0 && (
            <Typography variant="caption" color="text.secondary" component="div">
              {t("models:duplicates.list.freesAll", { size: formatFileSize(freed) })}
            </Typography>
          )}
        </Box>
        <Tooltip title={t("models:duplicates.list.checkHelp")}>
          <span>{checkButton}</span>
        </Tooltip>
      </Stack>
      {notes}

      {found.sets.length === 0 ? (
        <Stack alignItems="center" spacing={0.5} sx={{ py: 4, color: "text.secondary" }}>
          <FilterNoneRoundedIcon sx={{ fontSize: 32, opacity: 0.5 }} />
          <Typography variant="body2" fontWeight={600} color="text.primary">
            {t("models:duplicates.list.empty")}
          </Typography>
          <Typography variant="caption" align="center">
            {t("models:duplicates.list.emptyDetail")}
          </Typography>
        </Stack>
      ) : (
        found.sets.map((set) => (
          <SetBlock
            key={set.model.id}
            set={set}
            canDismiss={!admin}
            busy={dismissing === set.model.id}
            disabled={Boolean(dismissing)}
            onDismiss={() => void dismiss(set)}
            onReview={() => review(set)}
          />
        ))
      )}
      {found.total > found.sets.length && (
        <Typography variant="caption" color="text.secondary">
          {t("models:duplicates.list.more", { shown: found.sets.length, count: found.total })}
        </Typography>
      )}

      {reviewed && (
        <MergeDuplicatesDialog
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          found={reviewed}
          mergeBy={source.mergeBy}
          canDismiss={!admin}
          onMerged={() => {
            void reload();
            onChanged?.();
          }}
          onDismissed={() => void reload()}
          onStale={(keptId, message) => {
            // Perhaps part way: what's listed is read again, and the library behind it too. The dialog goes on
            // with the set as it is now, and closes when there's none left to merge.
            onChanged?.();
            void reload().then((next) => {
              if (!next) return;
              const has = (set: DuplicateSet, id: string) =>
                [set.model, ...set.duplicates].some((model) => model.id === id);
              const now =
                next.sets.find((set) => has(set, keptId)) ?? next.sets.find((set) => has(set, reviewed.model.id));
              if (now) return setReviewed(now);
              setReviewOpen(false);
              showToast({ message, severity: "error" });
            });
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </Stack>
  );
}

function SetBlock({
  set,
  canDismiss,
  busy,
  disabled,
  onDismiss,
  onReview,
}: {
  set: DuplicateSet;
  canDismiss: boolean;
  busy: boolean;
  disabled: boolean;
  onDismiss: () => void;
  onReview: () => void;
}) {
  const { t } = useTranslation(["models", "common"]);
  const { kept, freed } = setOutcome(set);
  const models = [kept, ...[set.model, ...set.duplicates].filter((model) => model !== kept)];
  const sizeOf = (model: DuplicateModel) => formatFileSize(model.files.reduce((sum, file) => sum + file.size, 0));

  const caption = (model: DuplicateModel) => {
    if (model === kept) {
      return { sure: null, text: t("models:merge.models.fileCount", { count: model.files.length }) };
    }
    const { identical, onlyHere } = matchToKept(kept, model);
    const text = !identical
      ? t("models:duplicates.match.none")
      : onlyHere
        ? t("models:duplicates.match.some", { identical, total: model.files.length })
        : t("models:duplicates.match.all");
    return { sure: identical > 0 && !onlyHere, text };
  };

  return (
    <Paper variant="outlined" sx={{ overflow: "hidden", animation: `${fadeIn} 200ms ease-out`, ...still }}>
      <Stack
        direction="row"
        alignItems="center"
        spacing={1}
        sx={{ px: 1.5, py: 0.75, bgcolor: "action.hover", flexWrap: "wrap", rowGap: 0.5 }}
      >
        <Box sx={{ flex: 1, minWidth: 140 }}>
          <Typography variant="body2" fontWeight={600} noWrap title={set.model.name}>
            {set.model.name}
          </Typography>
          <Stack direction="row" alignItems="center" spacing={0.5} sx={{ color: "text.secondary" }}>
            <Typography variant="caption" noWrap>
              {[
                t("models:collections.card.itemCount", { count: models.length }),
                ...(freed > 0 ? [t("models:duplicates.list.frees", { size: formatFileSize(freed) })] : []),
              ].join(" · ")}
            </Typography>
            {set.owner && (
              <>
                <PersonOutlineIcon sx={{ fontSize: 14, ml: 0.5 }} />
                <Typography variant="caption" noWrap title={set.owner.name}>
                  {set.owner.name}
                </Typography>
              </>
            )}
          </Stack>
        </Box>
        {canDismiss && (
          <Tooltip title={t("models:duplicates.list.notDuplicatesHelp")}>
            <span>
              <Button
                size="small"
                color="inherit"
                onClick={onDismiss}
                disabled={disabled}
                startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}
              >
                {t("models:duplicates.notDuplicates")}
              </Button>
            </span>
          </Tooltip>
        )}
        <Button size="small" variant="contained" onClick={onReview} disabled={disabled}>
          {t("models:duplicates.review")}
        </Button>
      </Stack>
      <Stack divider={<Box sx={{ borderTop: 1, borderColor: "divider" }} />}>
        {models.map((model) => {
          const { sure, text } = caption(model);
          return (
            <Stack key={model.id} direction="row" alignItems="center" spacing={1.25} sx={{ px: 1.5, py: 0.75 }}>
              <Thumb url={model.thumb_url} />
              <Stack direction="row" alignItems="center" spacing={0.75} sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" noWrap title={model.name}>
                  {model.name}
                </Typography>
                <ProviderBadge
                  provider={model.source_provider}
                  size={18}
                  interactive={false}
                  sx={{ flexShrink: 0, boxShadow: "none" }}
                />
              </Stack>
              <Typography
                variant="caption"
                noWrap
                sx={{
                  flexShrink: 0,
                  color: sure === null ? "text.secondary" : sure ? "success.main" : "warning.main",
                  fontWeight: sure === null ? 400 : 600,
                }}
              >
                {text}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                noWrap
                sx={{ flexShrink: 0, minWidth: 56 }}
                align="right"
              >
                {sizeOf(model)}
              </Typography>
            </Stack>
          );
        })}
      </Stack>
    </Paper>
  );
}

/** A model's picture, or a plain tile where it has none or it can't be shown. */
function Thumb({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <Box
      sx={{ width: 32, height: 32, flexShrink: 0, borderRadius: "6px", overflow: "hidden", bgcolor: "action.hover" }}
    >
      {url && !broken ? (
        <Box
          component="img"
          src={printsApi.fileUrl(url)}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          sx={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        <Stack alignItems="center" justifyContent="center" sx={{ height: "100%", color: "text.disabled" }}>
          <ViewInArOutlinedIcon sx={{ fontSize: 18 }} />
        </Stack>
      )}
    </Box>
  );
}
