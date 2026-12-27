import { useEffect, useRef, useState, type HTMLAttributes, type Key } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Autocomplete from "@mui/material/Autocomplete";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import PersonIcon from "@mui/icons-material/Person";
import { authorsApi, type AuthorMatch, type AuthorSite } from "../../api/authors";
import { UnauthorizedError } from "../../api/client";
import HelpTip from "../../components/HelpTip";
import { SectionLabel } from "../../components/Layout/ConfigurationDialog/parts";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { draftSites, joinSite, separatedMatches, separateSite, type SitesDraft } from "./authorSites";
import SiteChip from "./SiteChip";

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; }`;
const DEBOUNCE_MS = 250;

function SiteFacts({ site, providers }: { site: AuthorSite; providers: string[] }) {
  const { t } = useTranslation(["models", "app"]);
  const name = site.name || site.handle || t("models:card.unknownAuthor");
  const facts = [
    site.handle && `@${site.handle}`,
    site.model_count > 0 && t("app:dashboard.topAuthors.modelCount", { count: site.model_count }),
  ].filter(Boolean);
  return (
    <>
      <Avatar src={site.avatar_url ?? undefined} alt="" sx={{ width: 34, height: 34 }}>
        <PersonIcon fontSize="small" />
      </Avatar>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" columnGap={0.75}>
          <Typography variant="body2" fontWeight={600} noWrap sx={{ maxWidth: "100%" }}>
            {name}
          </Typography>
          {providers.map((provider) => (
            <SiteChip key={provider} provider={provider} />
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
          {facts.join(" · ")}
        </Typography>
      </Box>
    </>
  );
}

type Props = {
  authorId: string;
  draft: SitesDraft;
  onChange: (draft: SitesDraft) => void;
  /** Shows another of their sites' name, bio and links, in the form too. */
  onShow: (site: AuthorSite) => void;
  disabled: boolean;
  onUnauthorized?: () => void;
};

/** The editor's Sites: the author on each site they're joined on, which one is shown, and a search to join another. Like
 *  the rest of the form, nothing is kept until Save. */
export default function EditAuthorSites({ authorId, draft, onChange, onShow, disabled, onUnauthorized }: Props) {
  const { t } = useTranslation("models");
  const [adding, setAdding] = useState(false);
  const sites = draftSites(draft);
  return (
    <Box>
      <SectionLabel>
        {t("author.sites.label")}
        <HelpTip text={t("author.sites.help")} />
      </SectionLabel>
      <Stack spacing={1}>
        {sites.map((site) => (
          <Stack
            key={site.id}
            direction="row"
            alignItems="center"
            spacing={1.25}
            sx={{
              px: 1.25,
              py: 0.75,
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              animation: `${appear} 180ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            <SiteFacts site={site} providers={[site.provider]} />
            {site.id === draft.shown ? (
              sites.length > 1 && (
                <Chip size="small" color="primary" variant="outlined" label={t("author.sites.shown")} />
              )
            ) : (
              <>
                <Button size="small" disabled={disabled} onClick={() => onShow(site)} sx={{ flexShrink: 0 }}>
                  {t("author.sites.show")}
                </Button>
                <Tooltip title={t("author.sites.separate")}>
                  <span>
                    <IconButton
                      size="small"
                      aria-label={t("author.sites.separate")}
                      disabled={disabled}
                      onClick={() => onChange(separateSite(draft, site.id))}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </>
            )}
          </Stack>
        ))}
        {adding && (
          <AuthorSearch
            authorId={authorId}
            draft={draft}
            disabled={disabled}
            onPick={(match) => {
              onChange(joinSite(draft, match));
              setAdding(false);
            }}
            onClose={() => setAdding(false)}
            onUnauthorized={onUnauthorized}
          />
        )}
      </Stack>
      {!adding && (
        <Button size="small" startIcon={<AddIcon />} disabled={disabled} onClick={() => setAdding(true)} sx={{ mt: 1 }}>
          {t("author.sites.add")}
        </Button>
      )}
    </Box>
  );
}

type SearchProps = {
  authorId: string;
  draft: SitesDraft;
  disabled: boolean;
  onPick: (match: AuthorMatch) => void;
  onClose: () => void;
  onUnauthorized?: () => void;
};

/** Finds an author to join: those who look like the same person first, then any by name. */
function AuthorSearch({ authorId, draft, disabled, onPick, onClose, onUnauthorized }: SearchProps) {
  const { t } = useTranslation(["models", "app", "common"]);
  const [text, setText] = useState("");
  const query = useDebouncedValue(text.trim(), DEBOUNCE_MS);
  const [found, setFound] = useState<{ query: string; attempt: number; items: AuthorMatch[]; failed?: boolean } | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);
  useEffect(() => {
    let cancelled = false;
    authorsApi.matches(authorId, query).then(
      (items) => {
        if (!cancelled) setFound({ query, attempt, items });
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof UnauthorizedError) unauthorized.current?.();
        else setFound({ query, attempt, items: [], failed: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [authorId, query, attempt]);
  const loading = found?.query !== text.trim() || found.attempt !== attempt;
  const failed = !loading && Boolean(found?.failed);
  const retry = () => setAttempt((current) => current + 1);
  const taken = new Set(draftSites(draft).map((site) => site.id));
  const options = [...separatedMatches(draft, text), ...(found?.items ?? []).filter((match) => !taken.has(match.id))];

  const reasonOf = (match: AuthorMatch) =>
    match.reason && t(match.reason === "linked" ? "author.sites.reasonLinked" : "author.sites.reasonName");

  return (
    <Autocomplete<AuthorMatch>
      size="small"
      openOnFocus
      value={null}
      options={options}
      // The server's order and matching stand.
      filterOptions={(all) => all}
      getOptionLabel={(match) => match.name || match.handle || match.id}
      getOptionKey={(match) => match.id}
      inputValue={text}
      onInputChange={(_event, value, reason) => {
        if (reason !== "reset") setText(value);
      }}
      onChange={(_event, match) => match && onPick(match)}
      onBlur={() => !text && onClose()}
      loading={loading}
      loadingText={t("author.sites.searching")}
      noOptionsText={
        failed ? (
          <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} role="alert">
            <span>{t("app:search.failed")}</span>
            <Button size="small" onClick={retry}>
              {t("common:retry")}
            </Button>
          </Stack>
        ) : (
          t(query ? "author.sites.noneFound" : "author.sites.typeName")
        )
      }
      // The Retry in the list can't be reached by Tab.
      onKeyDown={(event) => {
        if (failed && !options.length && event.key === "Enter") {
          event.preventDefault();
          retry();
        }
      }}
      disabled={disabled}
      renderOption={(props, match) => {
        const { key, ...rest } = props as HTMLAttributes<HTMLLIElement> & { key: Key };
        const reason = reasonOf(match);
        return (
          <Stack component="li" direction="row" spacing={1.25} key={key} {...rest}>
            <SiteFacts site={match} providers={match.providers} />
            {reason && <Chip size="small" label={reason} />}
          </Stack>
        );
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          // Opened by a press on Add: typing is what comes next.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          placeholder={t("author.sites.find")}
          slotProps={{ htmlInput: { ...params.inputProps, "aria-label": t("author.sites.find") } }}
        />
      )}
    />
  );
}
