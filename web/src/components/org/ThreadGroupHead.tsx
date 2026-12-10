/**
 * The head of a Threads group that folds: one line with its word, its count and, while folded with
 * something for him in it (thread-group-folds.ts groupHasNews), the one unread dot every list uses
 * (.task-unread-dot; UI rule 17: one plain dot, never a number or a word). Every folding head of the
 * list is this one: the state groups (OrgThreadsByState), Watching (OrgThreadsWatching) and Pending
 * triage (ThreadTriageGroup). With nothing new it draws exactly the head those three drew before.
 *
 * Its count is GroupCount, the one count every group head draws, folded or not: while cards of the
 * group stand greyed after his Acknowledge (experiment threads_ack_stays, ack-stay.ts) it leaves them
 * out at once and adds how many and one small ring with the time left before they leave together:
 * "For your information 5, 2 acknowledged" and the ring. With none greyed (the switch off too) it is the count alone.
 */
import { useContext, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';
import { ACK_STAY_MS } from './ack-stay';
import { stayedIn } from './ack-stay-draw';
import { AckStayContext } from './useAckStay';
import { fullMotion } from '@/utils/motion';

export const GROUP_NEWS_LABEL = 'Something here is new for you';

/** What a group counts: `count` in all, of which `cards` are its thread cards (a greyed one is left out). */
interface Counted {
  count: number;
  cards?: readonly { id: string }[];
}

export function ThreadGroupHead({ open, count, cards, news = false, onClick, children }: Counted & {
  open: boolean;
  /** Folded with something for him in it: the unread dot after the count. */
  news?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  const trailing = (<>
    <GroupCount count={count} cards={cards} />
    {news && !open && <i className="task-unread-dot org-thread-group-unread" role="img" aria-label={GROUP_NEWS_LABEL} title={GROUP_NEWS_LABEL} data-testid="org-thread-group-unread" />}
  </>);
  return (
    <DisclosureButton block expanded={open} trailing={trailing} className="org-thread-group-fold" data-testid="org-thread-group-head" onClick={onClick}>
      {children}
    </DisclosureButton>
  );
}

/** The one count of a group's head (a folding one above, or a plain heading). */
export function GroupCount({ count, cards = [] }: Counted) {
  const m = useContext(AckStayContext);
  const greyed = stayedIn(cards, m);
  const shown = <span className="org-thread-group-count" data-testid="org-thread-group-count">{count - greyed}</span>;
  if (!greyed) return shown;
  return <>{shown}<AckStayRing n={greyed} deadline={m.deadline} /></>;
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
 * "N acknowledged" after a middle dot, and the ring of the time left, moving a step at a time: one
 * timeout to the next step, never per frame. With less motion (Reduce Motion, styles/motion.css's
 * data-motion) the ring is not drawn (thread-ack-stay.css) and nothing is timed.
 */
function AckStayRing({ n, deadline }: { n: number; deadline: number | null }) {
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
    <span className="thread-ack-stay-head" data-testid="thread-ack-stay-head" data-ack-until={deadline ?? undefined} title={`They leave together ${MINUTES} minutes after your last Acknowledge`}>
      {`\u00b7 ${n} acknowledged`}
      <svg className="thread-ack-stay-ring" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="thread-ack-stay-ring-track" cx="8" cy="8" r="4" />
        <circle ref={left} className="thread-ack-stay-ring-left" cx="8" cy="8" r="4" strokeDasharray={RING} />
      </svg>
    </span>
  );
}
