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

/**
 * The threads his view lists: the ones listedForHim lists, and one whose reply its session writes
 * now (`writing`: the turn's live cards, written or waiting for the stored card, card-stream.ts
 * LiveStore heldKey; 2026-12-10, a card left the list between its end line and the stored write) while it is open and not put
 * aside, where its stored state alone would hide it (working, pending): a card with a live reply has
 * something for him, so it stays listed from its first words until the stored card takes over, which
 * then lists it by its unread reply (2026-12-10 brief, A2 item 5: the card left the Threads-only list
 * for 4 to 5 s around the write). One the agent has not placed yet stays in Pending triage, the
 * group it is drawn in, until the stored card places it (2026-12-12: listed here, it left that group
 * for a folded Working at its first words while its word still said Pending triage). In the order
 * `list` holds them. Pure.
 */
export function listedNow(list: readonly OrgThread[], at: number, writing: ReadonlySet<string>): OrgThread[] {
  const listed = new Set(listedForHim(list, at));
  return list.filter((t) => listed.has(t) || (writing.has(t.id) && !t.closed && !snoozedNow(t, at) && !inPendingTriage(t, list, at)));
}

export function useThreadLists(all: readonly OrgThread[] | null, now: number, needsFirst: boolean, stable: boolean, tick: number, writingKey = ''): ThreadLists {
  // The page's clock ticks once a minute; the re-read at a snooze's end (useOrgThreads) must not wait for it.
  return useMemo(() => threadLists(all ?? [], Math.max(now, Date.now()), needsFirst, stable, new Set(writingKey ? writingKey.split(' ') : [])), [all, now, needsFirst, stable, tick, writingKey]);
}

/** The lists of `list` at time `at`, with `writing` the ids of the cards being written (listedNow). Pure but for Pending triage's merged records (thread-triage.ts wasInTriage). */
export function threadLists(list: readonly OrgThread[], at: number, needsFirst: boolean, stable: boolean, writing: ReadonlySet<string>): ThreadLists {
  const order = (l: OrgThread[], opts?: { needsFirst?: boolean }) => (stable ? inEntryOrder(l, null) : orderedForHim(l, opts));
  // The list the header and the tab count (thread-view.ts listedForHim), so they agree; with a card being written (listedNow).
  const listed = listedNow(list, at, writing);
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
}
