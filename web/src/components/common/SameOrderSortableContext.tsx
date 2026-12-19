import { SortableContext, type SortableContextProps } from '@dnd-kit/sortable';
import { useSameOrder } from '@/hooks/useSameSet';

/**
 * dnd-kit's SortableContext, handed the same `items` array for as long as the ids and their order
 * stay the same. An id added, one removed or a new order hands it the new array, as before.
 *
 * dnd-kit reads "the items changed" off the array's identity (useSortable: `items !==
 * previous.current.items`). Each row that kept its index is then given the inline style
 * `transition: transform 0ms linear` for that draw, and has it taken off in the next draw that
 * comes with the same array; every row of the list is drawn again as well, a memo'd one included,
 * since the array is part of the context they all read.
 *
 * A list whose ids were built anew when the tasks changed (a tier's, memo'd on the task map) or on
 * every draw (the main list's projects and rows) so had its rows' inline styles written by a push
 * that changed no order. A style written on the row a scroll keeper holds, or on one above it, is
 * a change that may have moved the row, so the keeper read layout inside that commit
 * (hooks/scroll-anchor-changes.ts). Home, 2026-12-19: a push renamed a task while the list held a
 * pinned card at its top edge (tests/e2e/browser/home-task-push-reads.ts).
 *
 * Every sortable list in web/src is drawn through this one (tests/web/sortable-same-order.test.ts).
 */
export function SameOrderSortableContext({ items, children, ...rest }: SortableContextProps) {
  return <SortableContext {...rest} items={useSameOrder(items)}>{children}</SortableContext>;
}
