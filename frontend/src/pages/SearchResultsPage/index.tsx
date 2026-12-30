import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import { UnauthorizedError } from "../../api/client";
import type { Print } from "../../api/prints";
import { type PreviewMode } from "../../api/settings";
import type { AuthUser } from "../../api/auth";
import { type ResolvedTheme } from "../../constants/settingsOptions";
import { usePageHeader } from "../../components/Layout/PageHeaderContext";
import { useFinishedVersion } from "../../components/importQueue/ImportQueueContext";
import { filtersQuery, usePagedModels } from "../../hooks/usePagedModels";
import { useRememberedList } from "../../hooks/useRememberedList";
import { useLibrarySources, useModelFilters } from "../../hooks/useModelFilters";
import ModelCard from "../ModelsPage/ModelCard";
import { usePrintSort } from "../../hooks/usePrintSort";
import SortTabs from "../ModelsPage/SortTabs";
import ModelFiltersButton from "../../components/ModelFilters/ModelFiltersButton";
import FiltersEmptyNote from "../../components/ModelFilters/FiltersEmptyNote";
import { CardSkeletons } from "../../components/media/CardSkeleton";
import { cardGridSx } from "../../components/media/cardGrid";
import ModelGrid from "../../components/media/ModelGrid";
import ModelSelectionToolbar from "../../components/modelSelection/ModelSelectionToolbar";
import { useModelSelection } from "../../hooks/useModelSelection";
import { useToast } from "../../components/ToastProvider";

type Props = {
  theme: ResolvedTheme;
  previewMode: PreviewMode;
  onUnauthorized?: () => void;
  viewer?: AuthUser | null;
};

/** Every model matching `?q=`, where the search palette's "see all results" leads. GlobalSearch
 *  leaves `?q=` alone on this page. */
export default function SearchResultsPage({ theme, previewMode, onUnauthorized, viewer }: Props) {
  const { t } = useTranslation(["models", "app"]);
  const showToast = useToast();
  const [searchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const list = useRememberedList<Print>({ loadingAtFirst: true });
  const { items, hasMore, loading } = list;
  const finishedVersion = useFinishedVersion();
  const selection = useModelSelection(items);
  const { sortMode, direction, setSortMode, setDirection } = usePrintSort({ search: true });

  const filters = useModelFilters();
  const sources = useLibrarySources(null);

  usePageHeader({
    title: query ? t("app:search.resultsTitle", { query }) : undefined,
    subtitle: query ? t("app:search.resultsSubtitle") : undefined,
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
    query: query ? { q: query, ...filtersQuery(filters, sortMode, direction) } : null,
    version: finishedVersion,
    onError: handleError,
    failedMessage: t("models:errors.loadFailed"),
  });

  return (
    <Stack spacing={2} sx={{ maxWidth: "1920px", mx: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
        <ModelSelectionToolbar
          selection={selection}
          total={items.length}
          hasMore={hasMore}
          onDeleted={models.drop}
          onUpdated={models.replace}
          onUnauthorized={onUnauthorized}
        />
        <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1.5 }}>
          <SortTabs
            value={sortMode}
            onChange={setSortMode}
            direction={direction}
            onDirectionChange={setDirection}
            search
          />
          <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />
          <ModelFiltersButton filters={filters} sources={sources} />
        </Box>
      </Box>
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
              onFavoriteChange={(updated) => models.replace([updated])}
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
          {query && filters.active ? (
            <FiltersEmptyNote filters={filters} />
          ) : (
            <Typography variant="body2">
              {query ? t("app:search.noResults", { query }) : t("app:search.keepTyping")}
            </Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}
