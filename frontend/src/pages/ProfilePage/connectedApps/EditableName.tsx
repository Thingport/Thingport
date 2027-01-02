import React from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@mui/material/IconButton";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";

type Props = {
  name: string;
  maxLength: number;
  /** Whether it was saved; if not, the field stays open with what was typed. */
  onSave: (name: string) => Promise<boolean>;
};

/** A heading that turns into a field to rename what it names. Enter saves, Escape puts it back. */
export default function EditableName({ name, maxLength, onSave }: Props) {
  const { t } = useTranslation("common");
  const [draft, setDraft] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    const next = draft?.trim();
    if (!next || next === name) {
      setDraft(null);
      return;
    }
    setSaving(true);
    if (await onSave(next)) setDraft(null);
    setSaving(false);
  };

  if (draft !== null) {
    return (
      <>
        <TextField
          size="small"
          // It takes the place of the button just pressed.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
            if (event.key === "Escape") {
              // Only the field closes, not the dialog it's in.
              event.stopPropagation();
              setDraft(null);
            }
          }}
          slotProps={{ htmlInput: { maxLength, "aria-label": t("name") } }}
          sx={{ flex: "0 1 260px" }}
        />
        <Tooltip title={t("save")}>
          <span>
            <IconButton size="small" disabled={saving} onClick={() => void save()} aria-label={t("save")}>
              <CheckIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </>
    );
  }
  return (
    <>
      <Typography
        component="h3"
        variant="subtitle1"
        fontWeight={600}
        sx={{ minWidth: 0, overflowWrap: "anywhere", color: (theme) => theme.thingport.headingText }}
      >
        {name}
      </Typography>
      <Tooltip title={t("rename")}>
        <IconButton size="small" onClick={() => setDraft(name)} aria-label={t("rename")}>
          <EditOutlinedIcon sx={{ fontSize: 17 }} />
        </IconButton>
      </Tooltip>
    </>
  );
}
