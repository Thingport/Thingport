import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ButtonBase from "@mui/material/ButtonBase";
import Tooltip from "@mui/material/Tooltip";
import { keyframes } from "@mui/material/styles";
import FilterNoneRoundedIcon from "@mui/icons-material/FilterNoneRounded";
import type { Print, PrintDuplicates } from "../../api/prints";
import { useToast } from "../ToastProvider";
import { strongMatches, tellOnce } from "./duplicateSets";
import MergeDuplicatesDialog from "./MergeDuplicatesDialog";
import { useDuplicates } from "./useDuplicates";

const pop = keyframes`
  0% { transform: scale(0.3); opacity: 0; }
  65% { transform: scale(1.12); opacity: 1; }
  100% { transform: scale(1); }
`;

type Props = {
  print: Print;
  /** Duplicates were merged into the model shown: `merged` is it as it is now, or null when it has to be read again. */
  onUpdated: (merged: Print | null) => void;
  /** The model shown was merged into `keptId` and is gone. */
  onGone: (keptId: string) => void;
  onUnauthorized?: () => void;
};

/** On the model's picture, beside the quality badge: how many more times the user has this model, when they do. Opens
 *  the dialog that merges them. A toast says it the first time it's found. */
export default function DuplicatesBadge({ print, onUpdated, onGone, onUnauthorized }: Props) {
  const { t } = useTranslation("models");
  const showToast = useToast();
  const { found, reload } = useDuplicates(print, onUnauthorized);
  const [open, setOpen] = useState(false);
  // What the dialog lists: it follows a fresh answer while open, and keeps the last one while it closes.
  const [shown, setShown] = useState<PrintDuplicates | null>(null);
  if (open && found && found !== shown) setShown(found);
  const count = found ? strongMatches(found.duplicates).length : 0;

  // Kept out of the effect's deps: a new toast function or translation mustn't say it again.
  const now = useRef({ showToast, t, found });
  useEffect(() => {
    now.current = { showToast, t, found };
  }, [showToast, t, found]);
  const reading = useRef(false);
  const review = async (modelId: string) => {
    // The toast outlives the page it was about: its button opens nothing on another model.
    const isHere = () => now.current.found?.model.id === modelId;
    if (reading.current || !isHere()) return;
    // Read before it opens, as that's when the dialog picks what to keep and what goes: pictures or files may have
    // changed since the page loaded. With no answer, it opens on the last one.
    reading.current = true;
    const answer = await reload();
    reading.current = false;
    if (answer === "gone" || !isHere()) return;
    const current = answer ?? now.current.found;
    if (!current?.duplicates.length) return;
    setShown(current);
    setOpen(true);
  };
  const modelId = found?.model.id;
  useEffect(() => {
    if (!modelId || !count || !tellOnce(modelId)) return;
    now.current.showToast({
      message: now.current.t("duplicates.toast"),
      severity: "info",
      action: { label: now.current.t("duplicates.review"), onClick: () => void review(modelId) },
      autoHideMs: 8000,
    });
    // `review` reads what's current when it's pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId, count]);

  const label = t("duplicates.badge", { count });
  return (
    <>
      {count > 0 && (
        <Tooltip title={label}>
          <ButtonBase
            aria-label={label}
            onClick={() => found && void review(found.model.id)}
            sx={{
              height: 32,
              minWidth: 32,
              px: 1,
              gap: 0.5,
              borderRadius: "16px",
              bgcolor: "rgba(0, 0, 0, 0.65)",
              color: "warning.light",
              fontSize: "0.8125rem",
              fontWeight: 700,
              "&:hover": { bgcolor: "rgba(0, 0, 0, 0.8)" },
              "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "warning.light", outlineOffset: 2 },
              animation: `${pop} 320ms ease-out both`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            <FilterNoneRoundedIcon sx={{ fontSize: 16 }} />
            {count}
          </ButtonBase>
        </Tooltip>
      )}
      {shown && (
        <MergeDuplicatesDialog
          open={open}
          onClose={() => setOpen(false)}
          found={shown}
          onMerged={(keptId, merged, mergedIds) => {
            if (mergedIds.includes(print.id)) return onGone(keptId);
            // Kept here, or left out of the merge: either way what's left to offer has changed.
            void reload();
            if (keptId === print.id) onUpdated(merged);
          }}
          onDismissed={() => void reload()}
          onStale={(keptId, message) => {
            // The merge may have gone part of the way: with the model shown gone, the kept one's page is where the
            // rest can be merged again.
            void reload().then((answer) => {
              if (answer !== "gone") {
                // Kept or not: some of its files may be the other's by now.
                onUpdated(null);
                return;
              }
              setOpen(false);
              showToast({ message, severity: "warning", autoHideMs: 8000 });
              onGone(keptId);
            });
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
