import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Avatar from "@mui/material/Avatar";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import PersonIcon from "@mui/icons-material/Person";
import { AuthorSaveError, authorsApi, type Author, type AuthorMatch } from "../../api/authors";
import { UnauthorizedError } from "../../api/client";
import { siteLabel } from "../../components/siteLinks/sites";
import { useToast } from "../../components/ToastProvider";

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; }`;

type Props = {
  authorId: string;
  /** The author as joined. */
  onJoined: (author: Author) => void;
  onUnauthorized?: () => void;
};

/** For an admin, on an author whose page on their site links to another author here, or the other way round: asks
 *  whether they're the same person. No is remembered, and one of only the same name is left to the editor. Mount it
 *  anew (a `key`) for another author or once their sites change. */
export default function AuthorMatchLine({ authorId, onJoined, onUnauthorized }: Props) {
  const { t } = useTranslation("models");
  const showToast = useToast();
  const [matches, setMatches] = useState<AuthorMatch[]>([]);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    authorsApi.matches(authorId).then(
      (found) => {
        if (mounted.current) setMatches(found.filter((match) => match.reason === "linked"));
      },
      // Only a suggestion: the page is complete without it.
      (err: unknown) => console.error(err),
    );
    return () => {
      mounted.current = false;
    };
  }, [authorId]);

  const match = matches[0];
  if (!match) return null;
  const name = match.name || match.handle || t("card.unknownAuthor");

  const answer = async (act: () => Promise<void>) => {
    setBusy(true);
    try {
      await act();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        if (mounted.current) onUnauthorized?.();
      } else {
        const message = err instanceof AuthorSaveError ? err.message : t("author.editAuthor.saveFailed");
        showToast({ message, severity: "error" });
      }
    } finally {
      setBusy(false);
    }
  };
  const join = () =>
    answer(async () => {
      const saved = await authorsApi.update(authorId, { sites: { join: [match.id] } });
      showToast({ message: t("author.sites.joined") });
      onJoined(saved);
    });
  const refuse = () =>
    answer(async () => {
      await authorsApi.notSame(authorId, match.id);
      setMatches((left) => left.filter((one) => one.id !== match.id));
    });

  return (
    <Stack
      key={match.id}
      direction="row"
      alignItems="center"
      useFlexGap
      flexWrap="wrap"
      spacing={1.25}
      sx={{
        mb: 2,
        px: 1.5,
        py: 1,
        borderRadius: 1,
        borderLeft: 3,
        borderColor: "primary.main",
        bgcolor: (theme) => alpha(theme.palette.primary.main, 0.1),
        animation: `${appear} 180ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <Avatar src={match.avatar_url ?? undefined} alt="" sx={{ width: 28, height: 28 }}>
        <PersonIcon fontSize="small" />
      </Avatar>
      <Typography variant="body2" sx={{ flex: 1, minWidth: 160 }}>
        {t("author.sites.alsoOn", { name, provider: siteLabel(match.provider) })}
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button size="small" disabled={busy} onClick={refuse}>
          {t("author.sites.no")}
        </Button>
        <Button size="small" variant="contained" disabled={busy} onClick={join}>
          {t("author.sites.join")}
        </Button>
      </Stack>
    </Stack>
  );
}
