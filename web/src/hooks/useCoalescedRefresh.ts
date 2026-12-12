import { useEffect, useState } from 'react';
import { coalesceRefresh, type CoalescedRefresh } from '@/utils/coalesce-refresh';
import { useCommittedRef } from './useCommittedRef';

/**
 * A component's own coalesced reload (web/src/utils/coalesce-refresh.ts): one run for a burst of
 * signals, one more if a signal lands while it is out. The object keeps its identity for the
 * component's life, so `request` can go in deps and handlers as is; each run calls the `run` of
 * the last committed render, and a pending run is dropped on unmount. `shownOnly`: while the page is
 * hidden the run waits, and runs once when the page shows again.
 */
export function useCoalescedRefresh(run: () => Promise<void> | void, delayMs: number, opts: { shownOnly?: boolean | (() => boolean) } = {}): CoalescedRefresh {
  const runRef = useCommittedRef(run);
  const [refresh] = useState(() => coalesceRefresh(async () => { await runRef.current(); }, delayMs, opts));
  useEffect(() => () => refresh.cancel(), [refresh]);
  return refresh;
}
