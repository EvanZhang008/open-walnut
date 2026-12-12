/**
 * The new Threads screen's section of old cards (request-view-old-cards.tsx), its pure model: which
 * threads it draws and in what order, where it stands among the request groups, and the groups a card
 * that leaves it may go to, by name. Split from request-view-model.ts (the groups' own model).
 */
import type { OrgThread } from '@/api/org-threads';
import type { RequestStatus } from '../../../../src/core/org/thread-requests';
import { changedForHimAt } from '@open-walnut/thread-view';
import { REQUEST_GROUPS, REQUEST_GROUP_LABEL, snoozedNow, type RequestGroups } from './request-view-model';

/**
 * The threads drawn with their old card: open, not snoozed, popped up from a task below or waited on
 * by an approval; the ones waiting on him first, then the newest. `all` is the section's rows as its
 * stay draws them (useAckStay drawStays). While the stay runs (QA recheck 2026-12-10: his choice took
 * the card out of the section within half a second, to read Waiting far down the list), a card it
 * holds (`held`: greyed whole or in part by his press) stays in the section whatever the server files
 * meanwhile (an approval answered, the thread his reply made the node's turn), and the cards keep the
 * order they were drawn in (`order`: the ids as drawn before; one that comes meanwhile joins at the
 * end). Pure.
 */
export function oldCardThreads(all: readonly OrgThread[], waiting: ReadonlyMap<string, number>, now: number, held?: { has: (id: string) => boolean }, order?: readonly string[] | null): OrgThread[] {
  const list = all
    .filter((t) => !!held?.has(t.id) || (!t.closed && !t.mergedInto && !t.movedTo && !snoozedNow(t, now) && (!!t.owner || waiting.has(t.id))))
    .sort((a, b) => Number(b.state === 'needs') - Number(a.state === 'needs') || changedForHimAt(b).localeCompare(changedForHimAt(a)) || a.id.localeCompare(b.id));
  if (!order?.length) return list;
  const at = new Map(order.map((id, i) => [id, i]));
  const place = (t: OrgThread) => at.get(t.id) ?? Infinity;
  // A stable sort: the ones drawn before in their order, the new ones after them in the order above.
  return list.sort((a, b) => place(a) - place(b));
}

/** The new screen's section of old cards: its head (request-view-old-cards.tsx). */
export const OLD_CARDS_LABEL = 'From tasks below and approvals';

/** A group a card of that section is drawn in: a request group, or the section itself (its `data-group`). */
export type OldTarget = RequestStatus | 'old';

/** The name a move out of the section says for where the card went (thread-went.ts wentOf `label`). */
export const oldTargetLabel = (g: OldTarget): string => (g === 'old' ? OLD_CARDS_LABEL : REQUEST_GROUP_LABEL[g]);

/**
 * The groups each card of the section is drawn in now, for the move it may make (thread-went.ts
 * useWentOf): the section's own threads, and each request group's. A thread in several request groups
 * is told as in the first the screen draws (drawnGroupOf takes the last named, so they are named in
 * reverse). Pure.
 */
export function oldCardTargets(threads: readonly OrgThread[], groups: RequestGroups): Record<OldTarget, readonly OrgThread[]> {
  const out = {} as Record<OldTarget, readonly OrgThread[]>;
  for (const g of [...REQUEST_GROUPS].reverse()) out[g] = groups[g].map((r) => r.t);
  out.old = threads;
  return out;
}

/**
 * The group the section of old cards is drawn right after (QA walk 2026-12-09: at 390 px the old
 * cards filled the first screen and the groups that need him came after a scroll): after Needs you
 * when one of them waits on him (a task below's question, an approval), else after For your
 * information, so the groups that need him always come first. Pure.
 */
export const oldCardsAfter = (anyNeeds: boolean): RequestStatus => (anyNeeds ? 'needs' : 'fyi');
