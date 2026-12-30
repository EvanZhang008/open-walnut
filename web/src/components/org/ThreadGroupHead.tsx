/**
 * The head of a Threads group that folds: one line with its word, its count and, while folded with
 * something for him in it (thread-group-folds.ts groupHasNews), the one unread dot every list uses
 * (.task-unread-dot; UI rule 17: one plain dot, never a number or a word). Every folding head of the
 * list is this one: the state groups (OrgThreadsByState), Watching (OrgThreadsWatching) and Pending
 * triage (ThreadTriageGroup). With nothing new it draws exactly the head those three drew before.
 *
 * Its count is GroupCount, the one count every group head draws, folded or not: while cards of the
 * group stand greyed after his Acknowledge (experiment threads_ack_stays, ack-stay.ts) it leaves them
 * out at once and adds how many, by what greyed them: "Needs you 5, 2 acknowledged, 1 handled"
 * (groupStayed). Each leaves by itself, so the ring of the time left is on the card, not here (stay-ring.tsx). With
 * none greyed (the switch off too) it is the count alone. Needs you counts its cards that still need
 * him while the list says which those are (`needs`, thread-needs-him.ts): the Threads tab's number.
 *
 * In the Tree a family stays together, so a group also draws relatives: rows the List draws in another
 * group (thread-cards-tree-model.ts relativeIn). The count stays the group's own, as in the List, and
 * the relatives are said after it in quiet words, never a second badge or dot: "26 + 16 related"
 * (`related`). Their rows are drawn as every other row: each says its own state. With none (the List, the Time views, a group with no relative) nothing is added.
 */
import { useContext, type MouseEvent, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';
import { useLightCard } from './light-card';
import { ACK_STAY_MS, type AckStays } from './ack-stay';
import { stayedIn } from './ack-stay-draw';
import { endOf } from './ack-stay-ends';
import { closedHere } from './gone-stay';
import { AckStayContext } from './useAckStay';

export const GROUP_NEWS_LABEL = 'Something here is new for you';

/** What a group counts: `count` in all, of which `cards` are its thread cards (a greyed one is left out). */
interface Counted {
  count: number;
  cards?: readonly { id: string }[];
  /** How many of `cards` still need him (thread-needs-him.ts): the number a group for him shows, in place of its cards not greyed. */
  needs?: number;
  /** The Tree: how many more rows stand in the group only with their family (never among `count` or `cards`). */
  related?: number;
}

export function ThreadGroupHead({ open, count, cards, needs, related, news = false, onClick, children }: Counted & {
  open: boolean;
  /** Folded with something for him in it: the unread dot after the count. */
  news?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  const trailing = (<>
    <GroupCount count={count} cards={cards} needs={needs} related={related} />
    {news && !open && <i className="task-unread-dot org-thread-group-unread" role="img" aria-label={GROUP_NEWS_LABEL} title={GROUP_NEWS_LABEL} data-testid="org-thread-group-unread" />}
  </>);
  // Over lighter cards (threads_light_card) a quiet line: its word, its count beside it, then the chevron (thread-light-bar.css).
  const light = useLightCard();
  return (
    <DisclosureButton block={!light} expanded={open} trailing={trailing} className={`org-thread-group-fold${light ? ' thread-light-group' : ''}`} data-testid="org-thread-group-head" onClick={onClick}>
      {children}{light && <span className="thread-light-group-dot" aria-hidden="true">{'\u00b7'}</span>}
    </DisclosureButton>
  );
}

/** The one count of a group's head (a folding one above, or a plain heading). */
export function GroupCount({ count, cards = [], needs, related = 0 }: Counted) {
  const m = useContext(AckStayContext);
  const greyed = stayedIn(cards, m);
  const shown = <span className="org-thread-group-count" data-testid="org-thread-group-count">{needs ?? count - greyed}</span>;
  // After everything the group says of its own cards: the rows that are here only with their family.
  const more = related > 0 ? <span className="org-thread-group-related" data-testid="org-thread-group-related" title={RELATED_TITLE}>{relatedWords(related)}</span> : null;
  if (!greyed) return more ? <>{shown}{more}</> : shown;
  const { acked, ...took } = groupStayed(cards, m, greyed);
  // The end of the last of them, for a group folded over its cards: each card carries its own.
  const until = Math.max(...cards.flatMap((t) => (m.stays.get(t.id)?.whole ? endOf(m, t.id) ?? [] : [])));
  return <>{shown}<span className="thread-ack-stay-head" data-testid="thread-ack-stay-head" data-ack-until={until} title={HEAD_TITLE}>{stayedWords(acked, took.closed, took.other, took.moved, took.snoozed)}</span>{more}</>;
}

/** What the head says of the rows that stand in its group only with their family, after its own count: "+ 16 related". Pure. */
export const relatedWords = (related: number): string => `+ ${related} related`;
/** Said on hover of those words. */
export const RELATED_TITLE = 'Shown here with their parent or sub-thread. Each row says its own state.';

/**
 * How a group's `greyed` cards (stayedIn) are said on its head. Cards another's write took out of the
 * list stay greyed on the same clock (gone-stay.ts): "closed", "snoozed", or "moved" for any other way out, never
 * acknowledged. Of his own: his Acknowledge is
 * "acknowledged", any other press that greys a card whole (a reply, a choice, a Snooze, a fold)
 * "handled" (QA 2026-12-10: a Snooze counted as acknowledged). Pure.
 */
export function groupStayed(cards: readonly { id: string }[], m: AckStays, greyed = stayedIn(cards, m)): { acked: number; closed: number; snoozed: number; moved: number; other: number } {
  const gone = cards.flatMap((t) => m.stays.get(t.id)?.gone ?? []);
  const closed = gone.filter(closedHere).length;
  const snoozed = gone.filter((t) => !t.closed && !!t.snoozed).length;
  const other = cards.filter((t) => { const s = m.stays.get(t.id); return !!s?.whole && !s.gone && !!s.word; }).length;
  return { acked: greyed - gone.length - other, closed, snoozed, moved: gone.length - closed - snoozed, other };
}

const MINUTES = Math.round(ACK_STAY_MS / 60_000);
/** Said on hover of what is greyed in a group. */
export const HEAD_TITLE = `Each hides by itself ${MINUTES} ${MINUTES === 1 ? 'minute' : 'minutes'} after your last press on it`;

/** What the head says of its greyed cards: "· 2 acknowledged", "· 3 closed", "· 2 acknowledged, 1 handled, 3 closed, 1 snoozed, 1 moved". Pure. */
export function stayedWords(acked: number, closed: number, other = 0, moved = 0, snoozed = 0): string {
  return `\u00b7 ${[acked ? `${acked} acknowledged` : '', other ? `${other} handled` : '', closed ? `${closed} closed` : '', snoozed ? `${snoozed} snoozed` : '', moved ? `${moved} moved` : ''].filter(Boolean).join(', ')}`;
}
