import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { getHostStatus, onHostFrame, serverNow } from '@/hooks/useHostStatus';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { addedRowState, type FirstRunHostRow } from './first-run-model';

/** What a first run row shows now, read from the store at this moment. */
export function rowStateNow(row: FirstRunHostRow): string {
  return row.waits ? 'waits' : addedRowState(row, getHostStatus(row.alias), serverNow()).type;
}

/**
 * A Try again's answer can come half a minute later, below the visible part of the list: once it
 * lands (failed again, or connected), the row scrolls into view. The caller sets the returned
 * flag on the click.
 *
 * The answer is heard as a new state (a render) and as a frame of this host. A frame that says
 * the same failure again keeps the store's entry and draws nothing (only its clock moves), so
 * only the frame shows it. A frame is told before the render it asks for, so its state is read
 * from the store then, not from the last render (that would still say the failure the person
 * just retried, and scroll on the first frame of the new attempt).
 */
export function useFollowAnswer(
  row: FirstRunHostRow,
  stateType: string,
  el: RefObject<HTMLElement | null>,
): MutableRefObject<boolean> {
  const follow = useRef(false);
  const rowRef = useCommittedRef(row);
  useEffect(() => {
    const land = (state: string) => {
      if (!follow.current || state === 'connecting') return;
      follow.current = false;
      el.current?.scrollIntoView?.({ block: 'nearest' });
    };
    land(stateType);
    return onHostFrame((host) => { if (host === rowRef.current.alias) land(rowStateNow(rowRef.current)); });
  }, [stateType, el, rowRef]);
  return follow;
}
