import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import LinkIcon from "@mui/icons-material/Link";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import PublishIcon from "@mui/icons-material/Publish";
import AccountCircleOutlinedIcon from "@mui/icons-material/AccountCircleOutlined";
import { UnauthorizedError } from "../../../api/client";
import { providersApi, type ProviderState } from "../../../api/providers";
import { useConfirm } from "../../ConfirmProvider";
import { AppGrid, AppTile, menuPosition, reopenContextMenuBelow, TileMenuHeader } from "./AppTiles";
import { PanelHeader } from "./parts";
import { COMING_SOON_PROVIDERS, ProviderLogo, type ProviderId } from "./providerLogos";
import { refreshProviders, useProviders } from "../../../hooks/useProviders";
import { type AuthSlot, MANIFESTS, PROVIDER_IDS, manifestOf } from "../../../providers/index.generated";
import {
  expiredSite,
  expiredTexts,
  missingOf as missingFor,
  signInStatus,
  sitesOnInstance,
  tileSlot,
} from "../../../providers/overrides";
import { useProviderAbout } from "../../providerAbout/ProviderAboutProvider";
import { ACCOUNT_DIALOGS } from "../../../providers/accountDialogs";
import { type AccountSide, firstSide } from "../../../providers/AppAccountDialog";
import ConnectBox from "./ConnectBox";
import ImportSide from "./ImportSide";

const PROVIDERS: { id: ProviderId; name: string }[] = [
  ...PROVIDER_IDS.map((id) => ({ id, name: MANIFESTS[id].name })),
  ...COMING_SOON_PROVIDERS,
];
const isComingSoon = (id: ProviderId) => COMING_SOON_PROVIDERS.some((provider) => provider.id === id);
const authOf = (id: ProviderId) => MANIFESTS[id].auth as readonly AuthSlot[];
/** The credential its tile connects: its "default" one, or Printables' own sign-in; none for one that needs none
 *  (OwlCAD). */
const defaultAuth = (id: ProviderId) => authOf(id).find((auth) => auth.slot === tileSlot(id));
/** One credential for the whole instance, which only an admin sets. */
const isShared = (id: ProviderId) => defaultAuth(id)?.scope === "instance";
/** Its other sites with accounts of their own (VoxelShare's China one), each signed in to in the slot named after it. */
const regionsOf = (id: ProviderId) => manifestOf(id).regions ?? [];
const isRegionSlot = (id: ProviderId, slot: string) => regionsOf(id).some((region) => region.id === slot);
/** The sign-ins the tile connects, one per site, its connect form switching between them: its own and its regions'. */
const siteAuths = (id: ProviderId) =>
  authOf(id).filter((auth) => auth.slot === tileSlot(id) || isRegionSlot(id, auth.slot));
/** Whether models can be published to the site (its manifest's `capabilities.publish`). */
const takesModels = (id: ProviderId) => "publish" in MANIFESTS[id].capabilities;
/** The sign-in publishing to it uses: its own publish one where it has that (Printables'), else its main one. */
const publishSlot = (id: ProviderId) => (authOf(id).some((auth) => auth.slot === "publish") ? "publish" : "default");

/** The account of their own a user connects in a dialog of its own (Thingiverse's), beside what the tile connects. */
const ownSlot = (id: ProviderId) => ACCOUNT_DIALOGS[id]?.slot;
/** The user's other credentials, besides those the tile connects (Cults3D's browser sign-in). */
const extraAuths = (id: ProviderId) =>
  authOf(id).filter(
    (auth) =>
      auth.slot !== tileSlot(id) && auth.scope === "user" && !isRegionSlot(id, auth.slot) && auth.slot !== ownSlot(id),
  );
/** Whether its tile opens one dialog for both the publishing account and the sign-in imports use (MyMiniFactory). */
const sharesDialog = (id: ProviderId) => ACCOUNT_DIALOGS[id]?.imports === false && defaultAuth(id)?.scope === "user";
const forget = (auth: AuthSlot) => Object.fromEntries(auth.fields.map((field) => [field.name, null]));

type Props = {
  isAdmin: boolean;
  onUnauthorized?: () => void;
};

/** The import sites as app icons: right-click one to connect or disconnect it, or double-click a
 *  disconnected one to connect it. Stored credentials are never shown, only whether one is set. */
export default function ProvidersPanel({ isAdmin, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const confirm = useConfirm();
  const providers = useProviders();
  const [menu, setMenu] = React.useState<{ id: ProviderId; top: number; left: number } | null>(null);
  const [connecting, setConnecting] = React.useState<{ id: ProviderId; auth: AuthSlot } | null>(null);
  const [accountOf, setAccountOf] = React.useState<{ id: ProviderId; side: AccountSide } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  // Thingport Grab may have sent a sign-in since it was last asked.
  React.useEffect(() => {
    void refreshProviders().catch(() => undefined);
  }, []);

  const stateOf = (id: ProviderId): ProviderState | undefined => providers?.find((p) => p.id === id);
  const instanceSites = (id: ProviderId) => sitesOnInstance(siteAuths(id), stateOf(id));
  // Any of its sites' sign-ins connects the tile.
  const statusOf = (id: ProviderId) => {
    const state = stateOf(id);
    return state ? signInStatus(state) : undefined;
  };
  /** What its tile connects. Null until known, so a non-admin doesn't briefly see a shared one locked. */
  const siteConnected = (id: ProviderId): boolean | null => {
    if (isComingSoon(id)) return false;
    if (!defaultAuth(id)) return true;
    const status = statusOf(id);
    return status ? status !== "disconnected" : null;
  };
  // Only one imports use as well: with MyMiniFactory's, just publishing works, which the tile's corner says.
  const ownConnected = (id: ProviderId) => {
    const slot = ownSlot(id);
    return Boolean(slot && ACCOUNT_DIALOGS[id]?.imports && stateOf(id)?.slots[slot]?.status === "connected");
  };
  /** Its tile's sign-in, or the user's own account where it has one. */
  const isConnected = (id: ProviderId): boolean | null => {
    const site = siteConnected(id);
    return site === null ? null : site || ownConnected(id);
  };
  // No site's sign-in left that works, and one was turned down.
  const isExpired = (id: ProviderId) => statusOf(id) === "expired";
  /** What says which site's sign-in ran out, as a tooltip and as a menu's status. */
  const expiredOf = (id: ProviderId) => {
    const state = stateOf(id);
    return expiredTexts(id, (state && expiredSite(state)) ?? "default", t);
  };
  /** Connected, but not all its imports need, or another site's sign-in ran out: half connected. */
  const missingOf = (id: ProviderId) => {
    const state = stateOf(id);
    return state && isConnected(id) && !isExpired(id) ? missingFor(state, t) : undefined;
  };
  /** Its sites' names, as its connect form's toggle shows them: "International" for its main site. */
  const siteName = (id: ProviderId, slot: string) =>
    slot === "default"
      ? t("providers.regions.main")
      : t(`providers.regions.${slot}`, { defaultValue: regionsOf(id).find((region) => region.id === slot)?.name });
  /** "Connected", and for a provider with several sites, through which. */
  const connectedText = (id: ProviderId) => {
    const state = stateOf(id);
    const own = ownSlot(id);
    if (state && own && !siteConnected(id) && ownConnected(id)) {
      return t(`providers:${id}.status.ownAccount`, { account: state.slots[own]?.account ?? "" });
    }
    if (!state || !regionsOf(id).length) return t("providers.connected");
    const sites = siteAuths(id).filter((auth) => state.slots[auth.slot]?.status === "connected");
    // Narrow, so English stays "International, China" and Chinese lists its own way: 国际、中国.
    const names = new Intl.ListFormat(i18n.language, { type: "conjunction", style: "narrow" });
    return t("providers.connectedSites", { sites: names.format(sites.map((auth) => siteName(id, auth.slot))) });
  };
  /** The tile's sites not connected yet, which its menu offers to connect besides those that are. */
  const unconnectedSites = (id: ProviderId) =>
    regionsOf(id).length
      ? instanceSites(id).filter((auth) => stateOf(id)?.slots[auth.slot]?.status !== "connected")
      : [];
  /** The sign-in a connect starts on: the one that ran out, else the tile's own. */
  const firstAuth = (id: ProviderId) => {
    const state = stateOf(id);
    const expired = state && expiredSite(state);
    return siteAuths(id).find((auth) => auth.slot === expired) ?? defaultAuth(id);
  };
  const nameOf = (id: ProviderId) => PROVIDERS.find((provider) => provider.id === id)?.name ?? id;
  // Why this user can't connect or disconnect it, if they can't.
  const lockedReason = (id: ProviderId) => {
    if (isComingSoon(id)) return t("providers.comingSoon");
    if (!defaultAuth(id)) return t(`providers:${id}.status.alwaysConnected`);
    if (isShared(id) && !isAdmin) return t(`providers:${id}.status.adminOnly`);
    return null;
  };

  /** Saves a credential, or forgets it with null: the tile's credential takes the user's others with it, its other
   *  sites' too, so disconnecting leaves Thingport nothing of the account. */
  const save = async (id: ProviderId, auth: AuthSlot, values: Record<string, string> | null) => {
    if (values) {
      await providersApi.saveConnection(id, auth.slot, values);
    } else {
      if (auth.slot === "default") {
        const others = [...extraAuths(id), ...instanceSites(id).filter((site) => site.slot !== "default")];
        for (const other of others) await providersApi.saveConnection(id, other.slot, forget(other));
      }
      await providersApi.saveConnection(id, auth.slot, forget(auth));
    }
    await refreshProviders();
  };

  const startConnect = (id: ProviderId, auth = firstAuth(id)) => {
    if (!auth) return;
    setError(null);
    setNotice(null);
    setConnecting({ id, auth });
  };

  /** Its account dialog, on the side that still needs connecting. */
  const openAccount = (id: ProviderId) => {
    const slot = ownSlot(id);
    const slots = stateOf(id)?.slots;
    setConnecting(null);
    setAccountOf({ id, side: slot && sharesDialog(id) ? firstSide(slots?.[slot], slots?.[tileSlot(id)]) : "publish" });
  };

  // Double-click or Enter: connects a disconnected site, or says why this one can't be.
  const activate = (id: ProviderId) => {
    if (isComingSoon(id)) return;
    if (sharesDialog(id)) {
      openAccount(id);
      return;
    }
    const locked = lockedReason(id);
    if (locked && ACCOUNT_DIALOGS[id]) {
      // What they can connect themselves.
      openAccount(id);
    } else if (locked) {
      setConnecting(null);
      setNotice(locked);
    } else if (isConnected(id) === false || isExpired(id)) {
      startConnect(id);
    }
  };

  /** Forgets the tile's sign-in once the user agrees; throws when it couldn't be. */
  const askToDisconnect = async (id: ProviderId) => {
    const auth = defaultAuth(id);
    if (!auth) return;
    const name = nameOf(id);
    const ok = await confirm({
      title: t("providers.disconnectTitle", { name }),
      message: isShared(id)
        ? t("providers.disconnectMessageShared", { name })
        : t("providers.disconnectMessage", { name }),
      confirmLabel: t("providers.disconnect"),
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    await save(id, auth, null);
    if (connecting?.id === id) setConnecting(null);
  };

  const disconnect = async (id: ProviderId) => {
    try {
      await askToDisconnect(id);
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(err instanceof Error ? err.message : t("providers.failed"));
    }
  };

  const openMenu = (id: ProviderId, event: React.MouseEvent<HTMLElement>) => {
    setNotice(null);
    setMenu({ id, ...menuPosition(event) });
  };

  const menuId = menu?.id;
  const menuConnected = menuId ? Boolean(isConnected(menuId)) : false;
  // What its Connect or Disconnect is for: the tile's sign-in, not the user's own account.
  const menuSiteConnected = menuId ? Boolean(siteConnected(menuId)) : false;
  // Still connected, so it can be disconnected, but offered a fresh connect first.
  const menuExpired = menuId ? isExpired(menuId) : false;
  const menuLocked = menuId ? lockedReason(menuId) : null;
  const menuMissing = menuId ? missingOf(menuId) : undefined;
  // Another of its sites to connect, besides the one it's connected through.
  const menuMoreSites = menuId && menuConnected && !menuExpired ? unconnectedSites(menuId) : [];

  const accountId = accountOf?.id;
  const AccountDialog = accountId ? ACCOUNT_DIALOGS[accountId]?.Dialog : undefined;
  const importAuth = accountId && sharesDialog(accountId) ? defaultAuth(accountId) : undefined;

  return (
    <>
      <PanelHeader title={t("providers.title")} subtitle={t("providers.subtitle")} />
      <AppGrid>
        {/* Turned off by an admin: not shown to connect. */}
        {PROVIDERS.filter(({ id }) => stateOf(id)?.enabled !== false).map(({ id, name }) => {
          const connected = isConnected(id);
          const locked = lockedReason(id);
          // Apart from whether it's connected: imports may need no sign-in where publishing does.
          const publishReady = takesModels(id) && stateOf(id)?.slots[publishSlot(id)]?.status === "connected";
          const publishing = !takesModels(id)
            ? null
            : t(publishReady ? "providers.publishOn" : "providers.publishConnect", { site: name });
          const tileExpired = isExpired(id);
          const missing = missingOf(id);
          const status = connected === null ? null : connected && !tileExpired && !missing;
          const tooltip = isComingSoon(id)
            ? t("providers.comingSoon")
            : missing
              ? missing.tooltip
              : tileExpired
                ? expiredOf(id).tooltip
                : isShared(id) && locked && !connected && !ACCOUNT_DIALOGS[id]
                  ? locked
                  : connected
                    ? connectedText(id)
                    : t(`providers:${id}.status.notConnected`, { defaultValue: t("providers.notConnected") });
          const label = `${name}: ${tileExpired ? tooltip : connected ? connectedText(id) : t("providers.notConnected")}`;
          return (
            <AppTile
              key={id}
              name={name}
              logo={<ProviderLogo id={id} size={26} />}
              on={Boolean(connected)}
              badge={status === null || isComingSoon(id) ? undefined : status}
              cornerIcon={publishing ? <PublishIcon /> : undefined}
              cornerTone={publishReady ? "primary" : "off"}
              highlighted={connecting?.id === id || menuId === id}
              tooltip={status === null ? undefined : [tooltip, publishing].filter(Boolean).join(" · ")}
              ariaLabel={[label, publishing].filter(Boolean).join(". ")}
              onContextMenu={(event) => openMenu(id, event)}
              onActivate={() => activate(id)}
            />
          );
        })}
      </AppGrid>

      <Menu
        open={Boolean(menu)}
        onClose={() => setMenu(null)}
        onContextMenu={(event) => reopenContextMenuBelow(event, () => setMenu(null))}
        anchorReference="anchorPosition"
        anchorPosition={menu ? { top: menu.top, left: menu.left } : undefined}
        slotProps={{ paper: { sx: { minWidth: 220 } } }}
      >
        {menuId && (
          <TileMenuHeader
            logo={<ProviderLogo id={menuId} size={20} />}
            name={nameOf(menuId)}
            status={
              isComingSoon(menuId)
                ? t("providers.comingSoon")
                : menuExpired
                  ? expiredOf(menuId).status
                  : menuMissing
                    ? menuMissing.status
                    : menuConnected
                      ? connectedText(menuId)
                      : t("providers.notConnected")
            }
          />
        )}
        {menuId && <AboutMenuItem id={menuId} onClick={() => setMenu(null)} />}
        {menuId && !isComingSoon(menuId) && <Divider />}
        {menuId && ACCOUNT_DIALOGS[menuId] && (
          <MenuItem
            onClick={() => {
              setMenu(null);
              openAccount(menuId);
            }}
          >
            <ListItemIcon>
              <AccountCircleOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t(`providers:${menuId}.account.menu`)}</ListItemText>
          </MenuItem>
        )}
        {menuId && menuExpired && !sharesDialog(menuId) && (
          <MenuItem
            onClick={() => {
              setMenu(null);
              startConnect(menuId);
            }}
          >
            <ListItemIcon>
              <LinkIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("providers.connect")}</ListItemText>
          </MenuItem>
        )}
        {menuId &&
          menuMoreSites.map((auth) => (
            <MenuItem
              key={auth.slot}
              onClick={() => {
                setMenu(null);
                startConnect(menuId, auth);
              }}
            >
              <ListItemIcon>
                <LinkIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t("providers.connectSite", { site: siteName(menuId, auth.slot) })}</ListItemText>
            </MenuItem>
          ))}
        {menuId &&
          menuConnected &&
          !menuExpired &&
          extraAuths(menuId).map((auth) => (
            <MenuItem
              key={auth.slot}
              onClick={() => {
                setMenu(null);
                startConnect(menuId, auth);
              }}
            >
              <ListItemIcon>
                <ContentPasteIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t(`providers:${menuId}.connect.${auth.slot}.paste`)}</ListItemText>
            </MenuItem>
          ))}
        {/* The account dialog above connects both of its sign-ins. */}
        {menuId && (menuSiteConnected || !sharesDialog(menuId)) && (
          <MenuItem
            disabled={Boolean(menuLocked)}
            onClick={() => {
              setMenu(null);
              if (menuSiteConnected) void disconnect(menuId);
              else startConnect(menuId);
            }}
          >
            <ListItemIcon>
              {menuSiteConnected ? <LinkOffIcon fontSize="small" /> : <LinkIcon fontSize="small" />}
            </ListItemIcon>
            <ListItemText>{menuSiteConnected ? t("providers.disconnect") : t("providers.connect")}</ListItemText>
          </MenuItem>
        )}
        {/* Coming soon is already said in the header. */}
        {menuLocked && menuId && !isComingSoon(menuId) && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "block", px: 2, pt: 0.5, pb: 1, maxWidth: 240 }}
          >
            {menuLocked}
          </Typography>
        )}
      </Menu>

      {error && (
        <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {notice && (
        <Alert severity="info" sx={{ mt: 2 }} onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}

      {AccountDialog && accountOf && (
        <AccountDialog
          key={accountOf.id}
          open
          onClose={() => setAccountOf(null)}
          onUnauthorized={onUnauthorized}
          imports={
            importAuth && {
              first: accountOf.side === "imports",
              content: (
                <ImportSide
                  id={accountOf.id}
                  auth={importAuth}
                  name={nameOf(accountOf.id)}
                  status={statusOf(accountOf.id)}
                  onClose={() => setAccountOf(null)}
                  onConnect={(auth, values) => save(accountOf.id, auth, values)}
                  onDisconnect={() => askToDisconnect(accountOf.id)}
                  onUnauthorized={onUnauthorized}
                />
              ),
            }
          }
        />
      )}

      {connecting && (
        <ConnectBox
          // Starts afresh for each site and credential.
          key={`${connecting.id}-${connecting.auth.slot}`}
          id={connecting.id}
          auth={connecting.auth}
          sites={
            isRegionSlot(connecting.id, connecting.auth.slot) || connecting.auth.slot === "default"
              ? instanceSites(connecting.id)
              : []
          }
          siteName={(slot) => siteName(connecting.id, slot)}
          name={nameOf(connecting.id)}
          onCancel={() => setConnecting(null)}
          onConnect={async (auth, values) => {
            await save(connecting.id, auth, values);
            setConnecting(null);
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}

function AboutMenuItem({ id, onClick }: { id: ProviderId; onClick: () => void }) {
  const { t } = useTranslation("app");
  const openAbout = useProviderAbout(id);
  if (!openAbout) return null;
  return (
    <MenuItem
      onClick={() => {
        onClick();
        openAbout();
      }}
    >
      <ListItemIcon>
        <InfoOutlinedIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText>{t("providerAbout.about")}</ListItemText>
    </MenuItem>
  );
}
