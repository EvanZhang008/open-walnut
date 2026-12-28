/**
 * The head of a Threads group that folds: one line with its word, its count and, while folded with
 * something for him in it (thread-group-folds.ts groupHasNews), the one unread dot every list uses
 * (.task-unread-dot; UI rule 17: one plain dot, never a number or a word). Every folding head of the
 * list is this one: the state groups (OrgThreadsByState), Watching (OrgThreadsWatching) and Pending
 * triage (ThreadTriageGroup). With nothing new it draws exactly the head those three drew before.
 *
 * Its count is GroupCount, the one count every group head draws, folded or not: while cards of the
 * group stand greyed after his Acknowledge (experiment threads_ack_stays, ack-stay.ts) it leaves them
 * out at once and adds how many, by what greyed them, and one small ring with the time left before they
 * leave together: "Needs you 5, 2 acknowledged, 1 handled" and the ring (groupStayed). With
 * none greyed (the switch off too) it is the count alone. Needs you counts its cards that still need
 * him while the list says which those are (`needs`, thread-needs-him.ts): the Threads tab's number.
 *
 * In the Tree a family stays together, so a group also draws relatives: rows the List draws in another
 * group (thread-cards-tree-model.ts relativeIn). The count stays the group's own, as in the List, and
 * the relatives are said after it in quiet words, never a second badge or dot: "26 + 16 related"
 * (`related`). Their rows are drawn as every other row: each says its own state. With none (the List, the Time views, a group with no relative) nothing is added.
 */
import { memo, useContext, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';
import { useLightCard } from './light-card';
import { ACK_STAY_MS, type AckStays } from './ack-stay';
import { stayedIn } from './ack-stay-draw';
import { closedHere } from './gone-stay';
import { AckStayContext } from './useAckStay';
import { RING_AFTER_ACK, RING_AFTER_GONE, RING_AFTER_PRESS } from './stay-words';
import { fullMotion } from '@/utils/motion';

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
  const pressed = [...m.stays.values()].filter((s) => !s.gone);
  // The clock runs from his last press of any kind: "Acknowledge" only while every press of his is one.
  const title = ringTitle(pressed.length > 0, pressed.every((s) => !s.word && !s.followed?.size));
  return <>{shown}<AckStayRing words={stayedWords(acked, took.closed, took.other, took.moved, took.snoozed)} title={title} deadline={m.deadline} />{more}</>;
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

/**
 * The ring's hover text: when the greyed cards leave, from his last Acknowledge (`acksOnly`: every
 * press of his greyed in the list is one), from his last action (another press among them: the
 * head says "handled"), or from the first one that left while none of his is greyed in the list. Pure.
 */
export const ringTitle = (pressed: boolean, acksOnly = true): string => `They leave together ${MINUTES} minutes ${!pressed ? RING_AFTER_GONE : acksOnly ? RING_AFTER_ACK : RING_AFTER_PRESS}`;

/** What the head says of its greyed cards: "· 2 acknowledged", "· 3 closed", "· 2 acknowledged, 1 handled, 3 closed, 1 snoozed, 1 moved". Pure. */
export function stayedWords(acked: number, closed: number, other = 0, moved = 0, snoozed = 0): string {
  return `\u00b7 ${[acked ? `${acked} acknowledged` : '', other ? `${other} handled` : '', closed ? `${closed} closed` : '', snoozed ? `${snoozed} snoozed` : '', moved ? `${moved} moved` : ''].filter(Boolean).join(', ')}`;
}

/**
 * The ring is a small pie of the time left: a circle of r = 4 drawn with a stroke as wide as the pie
 * (8 in a 16 box), so the time gone reads as a clear wedge from the first step. Its length: 2 pi r.
 */
const RING = 25.13;
const MINUTES = Math.round(ACK_STAY_MS / 60_000);
/** The ring moves in this many steps, one style write each, never a frame in between (12: 25 s each). */
export const RING_STEPS = 12;
const STEP_MS = ACK_STAY_MS / RING_STEPS;

/**
 * The ring's steps still to go with `left` ms left: one less than the steps left at once, so it
 * starts as a countdown already under way, never a plain full circle, and is empty at the end. Pure.
 */
export const ringSteps = (left: number): number => Math.max(0, Math.min(RING_STEPS - 1, Math.floor((Math.max(0, left) - 1) / STEP_MS)));

/**
 * "N acknowledged" (and "N handled", "N closed", "N moved": stayedWords) after a middle dot, and the ring of the time left, moving a step at a time: one
 * timeout to the next step, never per frame. With less motion (Reduce Motion, styles/motion.css's
 * data-motion) the ring is not drawn (thread-ack-stay.css) and nothing is timed. Kept while what it says is the same.
 */
const AckStayRing = memo(function AckStayRing({ words, title, deadline }: { words: string; title: string; deadline: number | null }) {
  const left = useRef<SVGCircleElement>(null);
  useLayoutEffect(() => {
    const c = left.current;
    if (!c || deadline === null || !fullMotion()) return;
    let id: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const ms = deadline - Date.now();
      const k = ringSteps(ms);
      c.style.strokeDashoffset = (RING * (1 - k / RING_STEPS)).toFixed(2);
      // The next write when the step changes (at k steps of STEP_MS left), none after the last.
      if (k > 0) id = setTimeout(step, Math.max(50, ms - k * STEP_MS + 1));
    };
    step();
    return () => clearTimeout(id);
  }, [deadline]);
  return (
    <span className="thread-ack-stay-head" data-testid="thread-ack-stay-head" data-ack-until={deadline ?? undefined} title={title}>
      {words}
      <svg className="thread-ack-stay-ring" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="thread-ack-stay-ring-track" cx="8" cy="8" r="4" />
        <circle ref={left} className="thread-ack-stay-ring-left" cx="8" cy="8" r="4" strokeDasharray={RING} />
      </svg>
    </span>
  );
});
