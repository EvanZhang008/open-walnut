/**
 * The lists a node's Threads draw from its threads (OrgThreads): his open cards, the ones in
 * progress, the snoozed, Pending triage, and the ids each list and the header count by. Newest
 * change first, as the server sorts them; under top_thread the ones that need him lead. With
 * threads_feed_stable on (`stable`), every list in the order its cards came into it (thread-groups.ts
 * inEntryOrder, the one sort of every list, by the entry the server served): a new one last, an
 * update moving none.
 */
import { useMemo } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { forHimInList, listedForHim, orderedForHim, snoozedNow } from '@open-walnut/thread-view';
import { inEntryOrder } from '@open-walnut/thread-groups';
import { inPendingTriage, triageMergeEnds, wasInTriage } from './thread-triage';

export interface ThreadLists {
  open: OrgThread[];
  hidden: OrgThread[];
  snoozed: OrgThread[];
  triage: OrgThread[];
  listedIds: Set<string>;
  forHimIds: Set<string>;
  triageIds: Set<string>;
  /** When a merged record's minute in Pending triage ends next (null: none). */
  triageNext: number | null;
  /** The clock the lists were made at. */
  clock: number;
}

export function useThreadLists(all: readonly OrgThread[] | null, now: number, needsFirst: boolean, stable: boolean, tick: number): ThreadLists {
  return useMemo(() => {
    // The page's clock ticks once a minute; the re-read at a snooze's end (useOrgThreads) must not wait for it.
    const at = Math.max(now, Date.now());
    const list = all ?? [];
    const order = (l: OrgThread[], opts?: { needsFirst?: boolean }) => (stable ? inEntryOrder(l, null) : orderedForHim(l, opts));
    // The list the header and the tab count (thread-view.ts listedForHim), so they agree.
    const listed = listedForHim(list, at);
    // A card from below listed only while his reply is on its way goes with the ones in progress (forHimInList).
    const forHim = forHimInList(listed, at);
    const shownSet = new Set(forHim);
    // Waiting for the agent to place it (thread-triage.ts): its own group, after the cards for him and before In progress.
    // Joined to another just now: its merged record stays in that place a minute (MERGED_SHOWN_MS).
    const mergedEnds = list.filter((t) => wasInTriage(t.id)).map((t) => triageMergeEnds(t, list)).filter((x): x is number => x !== null && x > at);
    // His Acknowledge the AI has not placed yet waits there as well, saying it was acknowledged (ackAwaitsPlace).
    const triage = order(list.filter((t) => !snoozedNow(t, at) && !shownSet.has(t) && inPendingTriage(t, list, at)));
    const inTriage = new Set(triage);
    return {
      clock: at, triage, triageIds: new Set(triage.map((t) => t.id)), triageNext: mergedEnds.length ? Math.min(...mergedEnds) : null,
      // A watch moves nothing here. Under top_thread (and not stable) the ones that need him lead the
      // rest, the order the top of the chat steps in.
      open: order(forHim, { needsFirst }),
      listedIds: new Set(listed.map((t) => t.id)),
      forHimIds: new Set(forHim.map((t) => t.id)),
      hidden: order(list.filter((t) => !t.closed && !snoozedNow(t, at) && !shownSet.has(t) && !inTriage.has(t))),
      snoozed: list.filter((t) => snoozedNow(t, at)).sort((a, b) => a.snoozed!.until.localeCompare(b.snoozed!.until)),
    };
  }, [all, now, needsFirst, stable, tick]);
}
