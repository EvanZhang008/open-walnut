/**
 * The time a greyed card or box has left, beside its word ("Acknowledged", "Replied"): a small pie that runs out in its minute
 * (ack-stay-ends.ts). It moves in RING_STEPS steps, one style write each by one timeout, never per frame, and only it is painted
 * anew. Its minute over while he is still in the card (stay-minute.ts), it stands still, empty, and its hover text says what lets
 * the card go. With less motion (Reduce Motion, styles/motion.css's data-motion) it is not drawn (thread-ack-stay.css) and
 * nothing is timed. Drawn in the room of the row it stands in, so its coming moves nothing.
 */
import { createContext, memo, use, useLayoutEffect, useRef, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { markBox } from '@/hooks/useSheetMark';
import { fullMotion } from '@/utils/motion';
import { ACK_STAY_MS, boxGreyed } from './ack-stay';
import { endOf } from './ack-stay-ends';
import { useAckStaysOf } from './ack-stay-store';
import { HIDES_AS_YOU_LEAVE, HIDES_AS_WORDS_GO, hidesInWords } from './stay-words';
import { holdsWords } from './stay-writing';

/** A circle of r = 4 drawn with a stroke as wide as the pie (8 in a 16 box), so the time gone reads as a clear wedge from the first step. Its length: 2 pi r. */
const RING = 25.13;
/** 5 s each. */
export const RING_STEPS = 12;
const STEP_MS = ACK_STAY_MS / RING_STEPS;

/**
 * The ring's steps still to go with `left` ms left: one less than the steps left at once, so it
 * starts as a countdown already under way, never a plain full circle, and is empty at the end. Pure.
 */
export const ringSteps = (left: number): number => Math.max(0, Math.min(RING_STEPS - 1, Math.floor((Math.max(0, left) - 1) / STEP_MS)));

/** What it says on hover with `left` ms left; `words`: his words not sent keep the card past it. Pure. */
export const ringWords = (left: number, words = false): string => (left > 0 ? hidesInWords(Math.ceil(left / 1000)) : words ? HIDES_AS_WORDS_GO : HIDES_AS_YOU_LEAVE);

/** The cards under it have no clock (useAckStay `noClock`), so no ring. */
export const NoStayClock = createContext(false);

/** On a card, or an item of By conversation, while a ring stands after the word of a message in its own row: then none stands beside an Undo of it (thread-ack-stay.css). */
const ROW_MARK = 'data-ring-row';
/** The card around `at` carries that mark while `says`, read after every draw. A mark, as a `:has()` over a whole card is looked up at each change in it. */
function useRowMark(at: RefObject<Element | null>, says: (el: Element) => boolean): void {
  const off = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const el = at.current, around = el && says(el) ? el.closest('.org-thread, .thread-time-item') : null;
    if (!!around === !!off.current) return;
    off.current?.();
    off.current = around && markBox(around, ROW_MARK);
  });
  useLayoutEffect(() => () => { off.current?.(); off.current = null; }, []);
}

/** When the minute of card `threadId` ends, or of the message or decision on it he pressed by one of `names`; null while no press of this visit greys it. */
function useRingEnd(threadId: string, names?: readonly string[]): number | null {
  const none = use(NoStayClock);
  const until = useAckStaysOf((m) => {
    const s = m.stays.get(threadId);
    return s && (names ? names.length > 0 && (s.whole || names.some((x) => boxGreyed(m, threadId, x))) : s.whole || s.boxes.size > 0) ? endOf(m, threadId) : null;
  });
  return none ? null : until;
}

/** The ring of card `threadId`, or of the message or decision on it he pressed by one of `names`; null while no press of this visit greys it. */
export function StayRing({ threadId, names, row }: { threadId: string; names?: readonly string[] | undefined; /** It stands after the word of a message, in its own row. */ row?: boolean }) {
  const until = useRingEnd(threadId, names);
  return until === null ? null : <Ring until={until} row={!!row} />;
}

/** The ring of a question he answered in its Request, whose minute is the Request's own (request-stands.ts standsUntil). */
export const StandsRing = ({ until }: { until: number }) => (use(NoStayClock) ? null : <Ring until={until} row />);

/** The ring of the message his press named `name`, right after its word in a row where its time follows: its room is there before his press, so that time stands. */
export function RingSeat({ threadId, name }: { threadId: string; name: string }) {
  const seat = useRef<HTMLSpanElement>(null), until = useRingEnd(threadId, [name]);
  // Its word is the message's status before it, and it is seen after "Acknowledged" alone.
  useRowMark(seat, (el) => until !== null && el.previousElementSibling?.getAttribute('data-status') === 'acknowledged');
  return useExperimental('threads_ack_stays') ? <span ref={seat} className="thread-ack-stay-seat">{until !== null && <Ring until={until} row={false} />}</span> : null;
}

const Ring = memo(function Ring({ until, row }: { until: number; row: boolean }) {
  const at = useRef<HTMLSpanElement>(null), left = useRef<SVGCircleElement>(null);
  useRowMark(at, () => row);
  useLayoutEffect(() => {
    const c = left.current;
    if (!c || !fullMotion()) return;
    let id: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const ms = until - Date.now(), k = ringSteps(ms);
      c.style.strokeDashoffset = (RING * (1 - k / RING_STEPS)).toFixed(2);
      // The next write when the step changes (at k steps of STEP_MS left), none after the last.
      if (k > 0) id = setTimeout(step, Math.max(50, ms - k * STEP_MS + 1));
    };
    step();
    return () => clearTimeout(id);
  }, [until]);
  // Counted as the pointer comes: the browser shows the words it had then. Written on the element, so nothing is drawn for it.
  const say = () => { const el = at.current, card = el?.closest('[data-thread-id]'); if (el) el.title = ringWords(until - Date.now(), !!card && holdsWords(card)); };
  return (
    <span ref={at} className="thread-ack-stay-time" data-testid="thread-ack-stay-ring" aria-hidden="true" onPointerEnter={say}>
      <svg className="thread-ack-stay-ring" viewBox="0 0 16 16">
        <circle className="thread-ack-stay-ring-track" cx="8" cy="8" r="4" />
        {/* Its length is said, so a card may draw it wider (thread-light-card.css). */}
        <circle ref={left} className="thread-ack-stay-ring-left" cx="8" cy="8" r="4" pathLength={RING} strokeDasharray={RING} />
      </svg>
    </span>
  );
});
