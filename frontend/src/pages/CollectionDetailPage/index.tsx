import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import { UnauthorizedError } from "../../api/client";
import { type Collection, collectionsApi } from "../../api/collections";
import { type Print, printsApi } from "../../api/prints";
import { type PreviewMode } from "../../api/settings";
import type { AuthUser } from "../../api/auth";
import { type ResolvedTheme } from "../../constants/settingsOptions";
import { usePageHeader } from "../../components/Layout/PageHeaderContext";
import { filtersQuery, usePagedModels } from "../../hooks/usePagedModels";
import { useRememberedList } from "../../hooks/useRememberedList";
import { useLibrarySources, useModelFilters } from "../../hooks/useModelFilters";
import { collectionDisplayName } from "../../utils/collectionDisplay";
import ModelCard from "../ModelsPage/ModelCard";
import { usePrintSort } from "../../hooks/usePrintSort";
import SortTabs from "../ModelsPage/SortTabs";
import ModelFiltersButton from "../../components/ModelFilters/ModelFiltersButton";
import FiltersEmptyNote from "../../components/ModelFilters/FiltersEmptyNote";
import CollectionActionsMenu, { type CollectionActionsHandle } from "./CollectionActionsMenu";
import SharedWithChip from "./SharedWithChip";
import { useSocialStatus } from "../../hooks/useSocialStatus";
import CollectionBookmarkButton from "./CollectionBookmarkButton";
import CollectionSyncDialog from "./CollectionSyncDialog";
import SharedCollectionActions from "./SharedCollectionActions";
import CollectionSyncIndicator from "../../components/CollectionSyncIndicator";
import InfoBanner from "../../components/InfoBanner";
import { CardSkeletons } from "../../components/media/CardSkeleton";
import { cardGridSx } from "../../components/media/cardGrid";
import ModelGrid from "../../components/media/ModelGrid";
import ModelSelectionToolbar from "../../components/modelSelection/ModelSelectionToolbar";
import { useModelSelection } from "../../hooks/useModelSelection";
import { useFinishedVersion } from "../../components/importQueue/ImportQueueContext";
import { useToast } from "../../components/ToastProvider";

type Props = {
  theme: ResolvedTheme;
  previewMode: PreviewMode;
  onUnauthorized?: () => void;
  onBookmarksChanged?: () => void;
  viewer?: AuthUser | null;
};

export default function CollectionDetailPage(props: Props) {
  const { collectionId } = useParams<{ collectionId: string }>();
  return <CollectionDetail key={collectionId} {...props} collectionId={collectionId} />;
}

function CollectionDetail({
  collectionId,
  theme,
  previewMode,
  onUnauthorized,
  onBookmarksChanged,
  viewer,
}: Props & { collectionId?: string }) {
  const navigate = useNavigate();
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const { restored, ...list } = useRememberedList<Print, Collection | null>({
    loadingAtFirst: true,
    alongside: (): Collection | null => collection,
  });
  const { items, hasMore, loading } = list;
  const [collection, setCollection] = useState<Collection | null>(restored ?? null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const finishedVersion = useFinishedVersion();
  const selection = useModelSelection(items);
  const { sortMode, direction, setSortMode, setDirection } = usePrintSort();

  const filters = useModelFilters();
  const sources = useLibrarySources(null);

  const goBack = () => navigate("/models/collections");
  // Another user's public collection: theirs to change. Its models can be opened, downloaded and filed into the
  // user's own collections, which copies them.
  const owner = collection?.owner ?? null;
  const menuRef = useRef<CollectionActionsHandle>(null);
  const socialOn = useSocialStatus()?.enabled === true;
  // Who sees the user's own shared one, beside its menu.
  const sharedWith =
    socialOn && collection && !owner && collection.visibility === "shared" ? (collection.shared_with ?? null) : null;
  const ownCollectionId =
    collection && !collection.system_key && !collection.tool_id && !owner ? collection.id : undefined;

  usePageHeader({
    title: collection
      ? t("models:collections.detail.title", { name: collectionDisplayName(collection, t) })
      : undefined,
    subtitle: collection
      ? owner
        ? t("models:shared.collectionSubtitle", { name: owner.display_name })
        : t("models:collections.detail.subtitle")
      : undefined,
    actions:
      collection && owner ? (
        <SharedCollectionActions collection={collection} owner={owner} onUnauthorized={onUnauthorized} />
      ) : collection && !collection.system_key ? (
        <Stack direction="row" alignItems="center" spacing={0.5}>
          {sharedWith && !collection.tool_id && (
            <SharedWithChip sharedWith={sharedWith} onClick={() => menuRef.current?.openShare()} />
          )}
          <CollectionBookmarkButton
            collectionId={collection.id}
            bookmarked={collection.bookmarked}
            onUnauthorized={onUnauthorized}
            onBookmarksChanged={onBookmarksChanged}
            onToggled={(bookmarked) => setCollection((prev) => (prev ? { ...prev, bookmarked } : prev))}
          />
          {/* A tool's collection can be bookmarked, nothing more. */}
          {!collection.tool_id && (
            <CollectionActionsMenu
              ref={menuRef}
              collection={collection}
              onUpdated={setCollection}
              onUnauthorized={onUnauthorized}
              onDeleted={goBack}
              onBookmarksChanged={onBookmarksChanged}
            />
          )}
        </Stack>
      ) : undefined,
  });

  const handleError = (err: unknown, message?: string) => {
    if (err instanceof UnauthorizedError) {
      onUnauthorized?.();
      return true;
    }
    console.error(err);
    if (message) showToast({ message, severity: "error" });
    return false;
  };

  const models = usePagedModels({
    list,
    query: collectionId ? { collection_id: collectionId, ...filtersQuery(filters, sortMode, direction) } : null,
    version: finishedVersion,
    // The collection comes with its first models, so both go on screen together.
    read: async (params) => {
      const [details, page] = await Promise.all([
        params.offset === 0 && collectionId ? collectionsApi.get(collectionId) : null,
        printsApi.list(params),
      ]);
      return { ...page, details };
    },
    onStart: (background) => {
      if (!background) setNotFound(false);
    },
    onPage: ({ details }) => {
      if (details) setCollection(details);
    },
    onError: handleError,
    failedMessage: t("models:errors.loadFailed"),
    onFailed: () => setNotFound(true),
  });

  // Unfavoriting inside Favourites takes them off the screen at once.
  const updateModels = (updated: Print[]) => {
    models.replace(updated);
    if (collection?.system_key !== "favorites") return;
    const left = updated.filter((print) => !print.is_favorite).map((print) => print.id);
    if (left.length) models.drop(left);
  };

  if (loading && !collection) {
    return (
      <Box sx={{ maxWidth: "1920px", mx: "auto", pt: 7 }}>
        <Box sx={cardGridSx(6)}>
          <CardSkeletons count={12} />
        </Box>
      </Box>
    );
  }

  if (notFound || !collection) {
    return (
      <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
        <Typography variant="body2">{t("models:collections.errors.notFound")}</Typography>
      </Stack>
    );
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: "1920px", mx: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
        {collection.syncs.length > 0 && (
          <CollectionSyncIndicator syncs={collection.syncs} onClick={() => setSyncOpen(true)} />
        )}
        <ModelSelectionToolbar
          selection={selection}
          total={items.length}
          hasMore={hasMore}
          onDeleted={models.drop}
          onUpdated={updateModels}
          onUnauthorized={onUnauthorized}
          collectionId={ownCollectionId}
          toolOwned={Boolean(collection.tool_id)}
          shared={Boolean(owner)}
          onRemovedFromCollection={models.drop}
        />
        <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1.5 }}>
          <SortTabs value={sortMode} onChange={setSortMode} direction={direction} onDirectionChange={setDirection} />
          <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />
          <ModelFiltersButton filters={filters} sources={sources} />
        </Box>
      </Box>
      {/* Its name is already the page's title. */}
      <InfoBanner description={collection.description} />
      {syncOpen && collection.syncs.length > 0 && (
        <CollectionSyncDialog
          collection={collection}
          onClose={() => setSyncOpen(false)}
          onUpdated={setCollection}
          onUnauthorized={onUnauthorized}
        />
      )}
      {loading ? (
        <Box sx={cardGridSx(6)}>
          <CardSkeletons count={12} />
        </Box>
      ) : items.length ? (
        <ModelGrid
          items={items}
          maxColumns={6}
          loadingMore={models.loadingMore}
          sentinelRef={hasMore ? models.sentinelRef : null}
          failed={models.moreFailed ? { message: t("models:errors.loadFailed"), onRetry: models.retryMore } : null}
          renderCard={(item) => (
            <ModelCard
              item={item}
              theme={theme}
              previewMode={previewMode}
              onDeleted={(deletedId) => models.drop([deletedId])}
              onFavoriteChange={(updated) => updateModels([updated])}
              collectionId={ownCollectionId}
              onRemovedFromCollection={(removedId) => models.drop([removedId])}
              onUpdated={(updated) => models.replace([updated])}
              onUnauthorized={onUnauthorized}
              viewer={viewer}
              selectMode={selection.active}
              selected={selection.isSelected(item.id)}
              onToggleSelect={(range) => selection.toggle(item.id, range)}
            />
          )}
        />
      ) : (
        <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
          {filters.active ? (
            <FiltersEmptyNote filters={filters} />
          ) : (
            <Typography variant="body2">{t("models:collections.detail.empty")}</Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}
