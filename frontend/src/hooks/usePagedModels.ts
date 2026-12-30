import { useEffect, useRef, useState } from "react";
import { type ListPrintsResult, type Print, type PrintSortMode, printsApi } from "../api/prints";
import type { SortDirection } from "../utils/sortDirection";
import { keepLoaded, useBackgroundReload } from "./useBackgroundReload";
import { useInfiniteScroll } from "./useInfiniteScroll";
import type { ModelFilters } from "./useModelFilters";
import { replacePrints } from "./useModelSelection";
import type { useRememberedList } from "./useRememberedList";

export const MODELS_PAGE_SIZE = 24;

/** What a list asks for, whichever page of it. */
export type ModelsQuery = Omit<NonNullable<Parameters<typeof printsApi.list>[0]>, "limit" | "offset">;

/** The part of a list's query that its filter button and sort tabs choose. */
export function filtersQuery(filters: ModelFilters, sortMode: PrintSortMode, direction: SortDirection): ModelsQuery {
  return {
    generative: filters.generative || undefined,
    hide_providers: filters.hiddenProviders,
    license_allows: filters.licenseAllows,
    licensed: filters.licensed || undefined,
    printed: filters.printed,
    order_by: sortMode,
    order_direction: direction,
  };
}

type RememberedModels<X> = Omit<ReturnType<typeof useRememberedList<Print, X>>, "restored">;

type Options<X, R extends ListPrintsResult> = {
  /** The page's own useRememberedList. */
  list: RememberedModels<X>;
  /** Null lists nothing, as for a search with no words. Compared by content, so it may be made afresh each render. */
  query: ModelsQuery | null;
  /** Moves when models changed somewhere else: the list then reloads quietly, keeping what's on screen. */
  version: number;
  /** Moves when the page itself changed what's listed: the list then starts again. */
  reload?: number;
  /** Reads one page; the library's models by default. */
  read?: (params: ModelsQuery & { limit: number; offset: number }) => Promise<R>;
  /** Each time the list loads from the top, for what the page reads beside it. What it returns runs once that load no
   *  longer counts. */
  onStart?: (background: boolean) => void | (() => void);
  /** A page that counts has come, before it's shown. `first` is false for one added to the end. */
  onPage?: (result: R, first: boolean) => void;
  /** Handles an error, saying `message` if there is one; true when the user was signed out. */
  onError: (err: unknown, message?: string) => boolean;
  /** What to say when the list can't be read. */
  failedMessage: string;
  /** Instead of saying it, for a page that shows the failure itself. */
  onFailed?: () => void;
};

/** A grid of models read a page at a time: loading, reloading, the next page as the reader nears the end, and models
 *  leaving or changing on screen. An answer to a list that has since been replaced is dropped. */
export function usePagedModels<X, R extends ListPrintsResult = ListPrintsResult>({
  list,
  query,
  version,
  reload = 0,
  read = printsApi.list as (params: ModelsQuery) => Promise<R>,
  onStart,
  onPage,
  onError,
  failedMessage,
  onFailed,
}: Options<X, R>) {
  const { items, setItems, hasMore, setHasMore, loading, setLoading, returning } = list;
  const [loadingMore, setLoadingMore] = useState(false);
  // A next page that couldn't be read waits for the user's retry, rather than being asked for again and again.
  const [moreFailed, setMoreFailed] = useState(false);
  // A quiet reload keeps the list on screen: no next page is added to it until the reload has replaced it.
  const [reloading, setReloading] = useState(false);
  const [restarts, setRestarts] = useState(0);
  const restarted = useRef(false);
  const run = useRef(0);
  // Bumped when models leave the list here: a page asked for before that counted from where they were.
  const drops = useRef(0);
  const isBackgroundReload = useBackgroundReload(version);
  const key = query && JSON.stringify(query);

  useEffect(() => {
    const mine = ++run.current;
    setMoreFailed(false);
    setLoadingMore(false);
    const moved = isBackgroundReload();
    const afresh = restarted.current;
    restarted.current = false;
    if (!query) {
      setItems([]);
      setHasMore(false);
      setLoading(false);
      setReloading(false);
      return;
    }
    // Back to this list puts it back as it was left, then checks it quietly, like a reload nobody asked for.
    const kept = afresh ? null : returning();
    const background = !afresh && (moved || kept !== null);
    setReloading(background);
    if (!background) {
      // Only a successful replacement can make this list pageable again.
      setItems([]);
      setHasMore(false);
      setLoading(true);
    }
    const ended = onStart?.(background);
    const limit = background ? keepLoaded(MODELS_PAGE_SIZE, kept ?? items.length) : MODELS_PAGE_SIZE;
    void (async () => {
      try {
        let result: R;
        let dropped: number;
        // Asked again if models left the list while this was on its way, as it may still hold them.
        do {
          dropped = drops.current;
          result = await read({ ...query, limit, offset: 0 });
          if (mine !== run.current) return;
        } while (dropped !== drops.current);
        onPage?.(result, true);
        setItems(result.items);
        setHasMore(result.hasMore);
      } catch (err) {
        if (mine !== run.current) return;
        if (background || onFailed) {
          if (!onError(err) && !background) onFailed?.();
        } else onError(err, failedMessage);
      } finally {
        if (mine === run.current) {
          setLoading(false);
          setReloading(false);
        }
      }
    })();
    return () => {
      run.current += 1;
      ended?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version, reload, restarts]);

  const loadMore = async () => {
    if (loading || loadingMore || !hasMore || !query) return;
    const mine = run.current;
    const dropped = drops.current;
    setLoadingMore(true);
    try {
      // From what's on screen, so models that left the list here don't make the next page skip any.
      const result = await read({ ...query, limit: MODELS_PAGE_SIZE, offset: items.length });
      // Models that left meanwhile shift this page: it's asked for again from the new place.
      if (mine !== run.current || dropped !== drops.current) return;
      onPage?.(result, false);
      setItems((prev) => [...prev, ...result.items]);
      setHasMore(result.hasMore);
    } catch (err) {
      if (mine !== run.current) return;
      onError(err);
      setMoreFailed(true);
    } finally {
      if (mine === run.current) setLoadingMore(false);
    }
  };

  const sentinelRef = useInfiniteScroll(loadMore, hasMore && !moreFailed, loading || loadingMore || reloading);

  return {
    loadingMore,
    moreFailed,
    retryMore: () => setMoreFailed(false),
    sentinelRef,
    /** Takes models that were deleted, moved or no longer fit off the screen. */
    drop: (ids: string[]) => {
      drops.current += 1;
      setItems((prev) => prev.filter((item) => !ids.includes(item.id)));
    },
    replace: (updated: Print[]) => setItems((prev) => replacePrints(prev, updated)),
    /** Starts again from the top at once, as when a change moves models across pages. */
    restart: () => {
      run.current += 1;
      restarted.current = true;
      setMoreFailed(false);
      setHasMore(false);
      setLoading(true);
      setRestarts((count) => count + 1);
    },
  };
}
