import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import type { AuthorSite } from "../../api/authors";
import { siteLabel } from "../../components/siteLinks/sites";
import SiteChip from "./SiteChip";

type Props = {
  sites: AuthorSite[];
  /** The site whose models are the only ones listed, if any. */
  selected: string | null;
  onSelect: (id: string | null) => void;
};

/** An author joined on several sites: the name they go by on each and how many models are from there. A click lists only
 *  that site's, a second one all of them again; the arrow opens their page there. */
export default function AuthorSitesList({ sites, selected, onSelect }: Props) {
  const { t } = useTranslation(["models", "app"]);
  return (
    <Stack component="ul" sx={{ listStyle: "none", p: 0, m: 0, mt: 1.5 }}>
      {sites.map((site) => {
        const on = selected === site.id;
        const provider = siteLabel(site.provider);
        const name = site.handle || site.name || "";
        const count = t("app:dashboard.topAuthors.modelCount", { count: site.model_count });
        return (
          <Stack
            component="li"
            key={site.id}
            direction="row"
            alignItems="center"
            sx={{ borderBottom: 1, borderColor: "divider" }}
          >
            <Tooltip title={t(on ? "models:author.sites.showAll" : "models:author.sites.showOnly", { provider })}>
              <ButtonBase
                aria-pressed={on}
                aria-label={[provider, name, count].filter(Boolean).join(", ")}
                onClick={() => onSelect(on ? null : site.id)}
                sx={{
                  flex: 1,
                  minWidth: 0,
                  gap: 1,
                  px: 0.75,
                  py: 0.75,
                  borderRadius: 1,
                  justifyContent: "flex-start",
                  textAlign: "left",
                  bgcolor: on ? "action.selected" : undefined,
                  opacity: selected && !on ? 0.6 : 1,
                  transition: "opacity 150ms ease, background-color 150ms ease",
                  "&:hover": { bgcolor: on ? "action.selected" : "action.hover" },
                  "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              >
                <SiteChip provider={site.provider} />
                <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>
                  {name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {site.model_count}
                </Typography>
              </ButtonBase>
            </Tooltip>
            {site.profile_url ? (
              <Tooltip title={t("models:author.viewOnProvider", { provider })}>
                <IconButton
                  component="a"
                  size="small"
                  href={site.profile_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t("models:author.viewOnProvider", { provider })}
                >
                  <OpenInNewIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Tooltip>
            ) : (
              <Box sx={{ width: 26 }} />
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}
