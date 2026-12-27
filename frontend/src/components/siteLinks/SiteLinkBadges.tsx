import { useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Popover from "@mui/material/Popover";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/Add";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import { UnauthorizedError } from "../../api/client";
import { printsApi, SiteLinkError, type Print, type SiteLink } from "../../api/prints";
import { copyText } from "../../utils/clipboard";
import { useConfirm } from "../ConfirmProvider";
import { hasProviderLogo, ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import ProviderBadge from "../ProviderBadge";
import ProviderRing from "../ProviderRing";
import { useToast } from "../ToastProvider";
import AddSiteLinkDialog from "./AddSiteLinkDialog";
import { SITE_LINK_LIMIT } from "./siteLinkProblem";
import { siteAccent, siteLabel, siteStack } from "./sites";

const SOURCE_SIZE = 40;
const LINK_SIZE = 30;
const LEAVE_MS = 180;
/** Long enough to read the change's message and pick one of its two buttons. */
const CHANGED_MS = 12_000;
/** Until the page's answer takes over. */
const READING_MS = 60_000;
const ADD_CLASS = "tp-site-link-add";

const popIn = keyframes`
  from { opacity: 0; transform: scale(0.6); }
  to { opacity: 1; transform: none; }
`;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** On the box around the picture: hovering anywhere on it shows the + badge, as hovering the badges does. */
export const siteLinkRevealSx = {
  [`&:hover .${ADD_CLASS}`]: { opacity: 1, transform: "none" },
} as const;

const badgeSx = (size: number) => ({
  width: size,
  height: size,
  borderRadius: "50%",
  display: "grid",
  placeItems: "center",
  bgcolor: "background.paper",
  border: 1,
  borderColor: "divider",
  boxShadow: 2,
  transition: "transform 150ms ease, opacity 150ms ease",
  "&:hover": { transform: "scale(1.08)" },
  "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
  "@media (prefers-reduced-motion: reduce)": { transition: "none", "&:hover": { transform: "none" } },
});

type MenuTarget = { anchor: HTMLElement; at: { left: number; top: number } | null; link: SiteLink | "source" };

type Props = {
  print: Print;
  /** The owner's own model, not a tool's: links can be added and removed. */
  canEdit: boolean;
  /** An addition's answer, which sets the model's links (usePageSiteLinks). */
  onUpdated: (print: Print) => void;
  /** A link's removal went through: the page drops it from the model it shows, rather than take the removal's answer,
   *  which can be older than an addition's. */
  onLinkRemoved: (linkId: string) => void;
  /** Another page is the main source: the answer, and the links it took out. */
  onSourceChanged: (print: Print, removedLinks: string[]) => void;
  /** An answer that changed the model's details only. */
  onDetailsUpdated: (print: Print) => void;
  onUnauthorized?: () => void;
  sx?: SxProps<Theme>;
};

/** Where the model is on other sites, on its picture: the badge of the site it came from, then one per page it has
 *  elsewhere, and a + for its owner to add one. Past three icons they merge into one ring with how many sites, as a
 *  collection's sources do, which opens them all in a popup. A badge's right-click menu, or a tap's on a touch screen,
 *  opens, copies and removes its link, or makes its page the model's main source. */
export default function SiteLinkBadges({
  print,
  canEdit,
  onUpdated,
  onLinkRemoved,
  onSourceChanged,
  onDetailsUpdated,
  onUnauthorized,
  sx,
}: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const theme = useTheme();
  const confirm = useConfirm();
  const showToast = useToast();
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [listAnchor, setListAnchor] = useState<HTMLElement | null>(null);
  const links = print.site_links ?? [];
  const { sites, merged } = siteStack(
    print.source_provider,
    links.map((link) => link.provider),
  );
  // Gone with the ring once a removal leaves three icons or fewer, and not back unasked when an addition brings it.
  if (listAnchor && !merged) setListAnchor(null);
  const listOpen = Boolean(listAnchor);
  const label = siteLabel;
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { year: "numeric", month: "short", day: "numeric" });

  const openMenu = (link: MenuTarget["link"]) => (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    // A keyboard's menu key fires it at no point: the menu then opens under the badge.
    const byPointer = event.clientX !== 0 || event.clientY !== 0;
    setMenu({
      anchor: event.currentTarget,
      at: byPointer ? { left: event.clientX, top: event.clientY } : null,
      link,
    });
  };

  // Nothing to right-click on a touch screen: a tap opens the menu instead, its first item the page.
  const tapOpensMenu = (link: SiteLink) => (event: MouseEvent<HTMLElement>) => {
    if (!window.matchMedia?.("(hover: none)").matches) return;
    event.preventDefault();
    setMenu({ anchor: event.currentTarget, at: null, link });
  };

  const menuLink = menu?.link ?? null;
  const menuProvider = menuLink === "source" ? (print.source_provider ?? "") : (menuLink?.provider ?? "");
  const menuUrl = menuLink === "source" ? (print.source_url ?? null) : (menuLink?.url ?? null);

  const copy = async () => {
    setMenu(null);
    if (!menuUrl) return;
    try {
      await copyText(menuUrl);
      showToast({ message: t("models:siteLinks.copied") });
    } catch {
      showToast({ message: t("models:siteLinks.copyFailed"), severity: "error" });
    }
  };

  const remove = async (link: SiteLink) => {
    setMenu(null);
    const provider = label(link.provider);
    const ok = await confirm({
      title: t("models:siteLinks.removeTitle"),
      message: t("models:siteLinks.removeMessage", { provider }),
      confirmLabel: t("models:siteLinks.remove"),
      destructive: true,
    });
    if (!ok) return;
    setLeaving(link.id);
    try {
      await Promise.all([
        printsApi.removeSiteLink(print.id, link.id),
        new Promise((resolve) => setTimeout(resolve, reducedMotion() ? 0 : LEAVE_MS)),
      ]);
      onLinkRemoved(link.id);
      showToast({ message: t("models:siteLinks.removed", { provider }) });
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("models:siteLinks.removeFailed"), severity: "error" });
    } finally {
      setLeaving(null);
    }
  };

  /** The author and licence of the page that's now its main source, in place of the model's own. */
  const takeCredit = async (site: string) => {
    const provider = label(site);
    showToast({
      message: t("models:siteLinks.takingCredit", { provider }),
      severity: "info",
      autoHideMs: READING_MS,
    });
    try {
      const { print: updated, author, license } = await printsApi.takeSourceCredit(print.id);
      onDetailsUpdated(updated);
      const said = author
        ? license
          ? "models:siteLinks.tookCredit"
          : "models:siteLinks.tookAuthor"
        : license
          ? "models:siteLinks.tookLicense"
          : "models:siteLinks.tookNothing";
      showToast({ message: t(said, { provider }), severity: author || license ? "success" : "info" });
    } catch (err) {
      if (err instanceof UnauthorizedError) return onUnauthorized?.();
      const reason = err instanceof Error ? err.message : String(err);
      showToast({ message: t("models:siteLinks.takeFailed", { provider, reason }), severity: "error" });
    }
  };

  /** Swaps the link's page with the main source, at once. `undoes`: puts back the source it had. */
  const makeMain = async (linkId: string, site: string, undoes = false) => {
    setMenu(null);
    setChanging(true);
    try {
      const { print: updated, removedSiteLinks, previousLinkId } = await printsApi.makeMainSource(print.id, linkId);
      onSourceChanged(updated, removedSiteLinks);
      const before = updated.site_links?.find((link) => link.id === previousLinkId)?.provider;
      if (undoes) return showToast({ message: t("models:siteLinks.mainBack", { provider: label(site) }) });
      showToast({
        message: t("models:siteLinks.mainChanged", { provider: label(site) }),
        autoHideMs: CHANGED_MS,
        action: { label: t("models:siteLinks.takeCredit"), onClick: () => void takeCredit(site) },
        ...(previousLinkId &&
          before && {
            secondAction: {
              label: t("models:siteLinks.undo"),
              onClick: () => void makeMain(previousLinkId, before, true),
            },
          }),
      });
    } catch (err) {
      if (err instanceof UnauthorizedError) return onUnauthorized?.();
      const taken = err instanceof SiteLinkError && err.code === "MAIN_SOURCE_TAKEN";
      showToast({
        message: t(taken ? "models:siteLinks.mainTaken" : "models:siteLinks.mainFailed"),
        severity: "error",
      });
    } finally {
      setChanging(false);
    }
  };

  const badges = (inList: boolean) => (
    <>
      <Box
        key={print.source_url ?? "source"}
        onContextMenu={print.source_url ? openMenu("source") : undefined}
        sx={{
          display: "flex",
          animation: `${popIn} 200ms ease-out`,
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }}
      >
        <ProviderBadge provider={print.source_provider} size={SOURCE_SIZE} />
      </Box>
      {links.map((link) => (
        <Tooltip
          key={link.id}
          title={
            <>
              <Box component="span" sx={{ display: "block", fontWeight: 600 }}>
                {label(link.provider)}
              </Box>
              {link.added_by === "publish"
                ? t("models:siteLinks.publishedOn", { date: date(link.created_at) })
                : link.added_by === "merge"
                  ? t("models:siteLinks.mergedFrom", { date: date(link.created_at) })
                  : link.added_by === "source"
                    ? t("models:siteLinks.filesFrom", { date: date(link.created_at) })
                    : t("models:siteLinks.addedOn", { date: date(link.created_at) })}
            </>
          }
        >
          <ButtonBase
            component="a"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("models:siteLinks.badge", { provider: label(link.provider) })}
            onContextMenu={openMenu(link)}
            onClick={tapOpensMenu(link)}
            sx={{
              ...badgeSx(LINK_SIZE),
              animation: `${popIn} 200ms ease-out`,
              ...(leaving === link.id && { opacity: 0, transform: "scale(0.6)" }),
              "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" },
            }}
          >
            {hasProviderLogo(link.provider) && <ProviderLogo id={link.provider} size={18} />}
          </ButtonBase>
        </Tooltip>
      ))}
      {canEdit && links.length < SITE_LINK_LIMIT && (
        <Tooltip title={t("models:siteLinks.action")}>
          <ButtonBase
            className={inList ? undefined : ADD_CLASS}
            aria-label={t("models:siteLinks.action")}
            onClick={() => {
              setListAnchor(null);
              setAdding(true);
            }}
            sx={{
              ...badgeSx(LINK_SIZE),
              borderStyle: "dashed",
              borderColor: "text.secondary",
              boxShadow: "none",
              color: "text.secondary",
              bgcolor: `color-mix(in srgb, ${theme.palette.background.paper} 85%, transparent)`,
              ...(!inList && { opacity: 0, transform: "scale(0.8)" }),
              // Nothing to hover on a touch screen.
              "@media (hover: none)": { opacity: 1, transform: "none" },
            }}
          >
            <AddIcon sx={{ fontSize: 18 }} />
          </ButtonBase>
        </Tooltip>
      )}
    </>
  );

  const ring = (
    <Tooltip title={t("models:siteLinks.sites", { count: sites.length })}>
      <ButtonBase
        aria-label={`${t("models:siteLinks.sites", { count: sites.length })}. ${t("models:siteLinks.showAll")}`}
        aria-haspopup="dialog"
        aria-expanded={listOpen}
        onClick={(event) => setListAnchor(event.currentTarget)}
        sx={{
          ...badgeSx(SOURCE_SIZE),
          animation: `${popIn} 200ms ease-out`,
          "@media (prefers-reduced-motion: reduce)": { animation: "none", transition: "none" },
        }}
      >
        <ProviderRing
          colours={sites.map((site) => siteAccent(site) ?? theme.palette.text.secondary)}
          size={Math.round(SOURCE_SIZE * 0.8)}
          countSize={Math.round(SOURCE_SIZE * 0.37)}
          hole={theme.palette.background.paper}
        />
      </ButtonBase>
    </Tooltip>
  );

  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={0.75}
      // Three icons at most here, but they still wrap on a picture narrower than them.
      useFlexGap
      flexWrap="wrap"
      sx={[
        { position: "absolute", top: 12, left: 12, maxWidth: "calc(100% - 24px)", zIndex: 1, ...siteLinkRevealSx },
        { [`&:focus-within .${ADD_CLASS}`]: { opacity: 1, transform: "none" } },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {merged ? ring : badges(false)}
      <Popover
        open={listOpen}
        anchorEl={listAnchor}
        onClose={() => setListAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transitionDuration={reducedMotion() ? 0 : "auto"}
        slotProps={{
          paper: {
            role: "dialog",
            "aria-label": t("models:siteLinks.sites", { count: sites.length }),
            sx: { mt: 1, p: 1.5, maxWidth: "min(360px, calc(100vw - 32px))" },
          },
        }}
      >
        <Typography variant="caption" sx={{ display: "block", mb: 1, fontWeight: 600, color: "text.secondary" }}>
          {t("models:siteLinks.sites", { count: sites.length })}
        </Typography>
        <Stack direction="row" alignItems="center" spacing={0.75} useFlexGap flexWrap="wrap">
          {badges(true)}
        </Stack>
      </Popover>

      <Menu
        open={Boolean(menu)}
        onClose={() => setMenu(null)}
        anchorEl={menu?.at ? undefined : menu?.anchor}
        anchorReference={menu?.at ? "anchorPosition" : "anchorEl"}
        anchorPosition={menu?.at ?? undefined}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transitionDuration={reducedMotion() ? 0 : "auto"}
        slotProps={{ list: { "aria-label": t("models:siteLinks.menu", { provider: label(menuProvider) }) } }}
      >
        {menuUrl && (
          <MenuItem
            component="a"
            href={menuUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setMenu(null)}
          >
            <ListItemIcon>
              <OpenInNewIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("models:siteLinks.open", { provider: label(menuProvider) })}</ListItemText>
          </MenuItem>
        )}
        <MenuItem onClick={() => void copy()}>
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:siteLinks.copy")}</ListItemText>
        </MenuItem>
        {canEdit &&
          menuLink &&
          menuLink !== "source" && [
            // An upload has no source to trade places with: linking it to a provider gives it one.
            print.source_url && (
              <MenuItem key="main" disabled={changing} onClick={() => void makeMain(menuLink.id, menuLink.provider)}>
                <ListItemIcon>
                  <SwapHorizIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t("models:siteLinks.makeMain")}</ListItemText>
              </MenuItem>
            ),
            <Divider key="divider" />,
            <MenuItem key="remove" onClick={() => void remove(menuLink)} sx={{ color: "error.main" }}>
              <ListItemIcon sx={{ color: "inherit" }}>
                <LinkOffIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t("models:siteLinks.remove")}</ListItemText>
            </MenuItem>,
          ]}
      </Menu>

      {adding && (
        <AddSiteLinkDialog
          print={print}
          onClose={() => setAdding(false)}
          onAdded={onUpdated}
          onUnauthorized={onUnauthorized}
        />
      )}
    </Stack>
  );
}
