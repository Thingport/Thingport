import { Fragment, type ReactNode, type Ref } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import LoadMoreFailed from "../LoadMoreFailed";
import { cardGridSx } from "./cardGrid";
import { CardSkeletons } from "./CardSkeleton";

type Props<T> = {
  items: T[];
  renderCard: (item: T) => ReactNode;
  maxColumns: 5 | 6;
  loadingMore: boolean;
  /** Cards ahead of the models. */
  before?: ReactNode;
  /** What marks the end, for the next page to load as it nears. Null when there is none. */
  sentinelRef: Ref<HTMLDivElement> | null;
  /** Set when the next page couldn't be read. */
  failed?: { message: string; onRetry: () => void } | null;
};

/** A grid of model cards that grows a page at a time. Every card stays in the page: a dialog open from one belongs to
 *  it, and an import can move it out of sight. */
export default function ModelGrid<T extends { id: string }>({
  items,
  renderCard,
  maxColumns,
  loadingMore,
  before,
  sentinelRef,
  failed,
}: Props<T>) {
  return (
    <Stack spacing={2}>
      <Box sx={cardGridSx(maxColumns)}>
        {before}
        {items.map((item) => (
          <Fragment key={item.id}>{renderCard(item)}</Fragment>
        ))}
        {loadingMore && <CardSkeletons count={maxColumns} />}
      </Box>
      {failed ? <LoadMoreFailed {...failed} /> : sentinelRef && <Box ref={sentinelRef} sx={{ height: 1 }} />}
    </Stack>
  );
}
