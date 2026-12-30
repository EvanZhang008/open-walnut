/**
 * Holding words for him, marked seen (threads_card_boxes, thread-card-boxes.tsx): a box of his message
 * on holding words has no Acknowledge; once he had it in front of him for as long as reading those
 * words takes (readMsFor), the card writes the same read mark their Acknowledge did
 * (`ack_answers: [{ id, at }]`, read as of the time of those words). Review round 1:
 *
 *  - never under automation (M4): an agent's Playwright look at his Walnut is not him reading
 *    (test-run.ts passiveWritesAllowed; a spec about this write opts in with SEEN_AUTOMATION_OPT_IN);
 *  - sent when the box is no longer in front of him (S2): it left the screen, the card folded or
 *    closed (the box unmounts), the tab hid or the page went away, so a card never changes group or
 *    leaves while he reads it; one write per card view;
 *  - a failed write shows him nothing (S1): it was not his action. It is logged, and tried at most
 *    once more, on a later view of that card;
 *  - never under a cover (`[inert]`: the list while its search's found cards stand over it): a box
 *    he cannot see is not in front of him, wherever it is on the screen.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { passiveWritesAllowed } from '@/api/test-run';
import { log } from '@/utils/log';

/** How long words that only tell how the work goes must be in front of him to be seen, in ms: 25 characters a second, at least two seconds. */
export const readMsFor = (text: string | undefined): number => Math.max(2_000, Math.ceil((Array.from(text ?? '').length / 25) * 1000));

/** localStorage key a spec sets to "1" to let a browser under automation write the seen mark. */
export const SEEN_AUTOMATION_OPT_IN = 'walnut.threads.seen.allowAutomation';

/** At most this many writes of one mark per page (the first, and one more on a later view). */
export const SEEN_TRIES = 2;

/** One box's clock: since when it is in front of him, and whether its reading time was met. */
export interface SeenClock { since: number | null; met: boolean; sent: boolean }
export const SEEN_CLOCK: SeenClock = { since: null, met: false, sent: false };

/**
 * One step of a box's clock (`ms`: the reading time). `shown`: in front of him now (at least half of
 * it on screen, or half the window, with the tab visible and the window focused); `leave`: the box
 * unmounts or the page goes. A stretch in front of him of at least `ms` without a break meets the
 * reading time; a break shorter than it starts it over. `send` once, the first time the box is no
 * longer in front of him after the reading time was met. Pure.
 */
export function seenStep(c: SeenClock, ms: number, ev: { shown: boolean; leave?: boolean; now: number }): { clock: SeenClock; send: boolean } {
  if (c.sent) return { clock: c, send: false };
  if (ev.shown && !ev.leave) return { clock: c.since === null ? { ...c, since: ev.now } : c, send: false };
  const met = c.met || (c.since !== null && ev.now - c.since >= ms);
  return met ? { clock: { since: null, met: true, sent: true }, send: true } : { clock: { ...c, since: null }, send: false };
}

/** Writes tried this page, by mark (`thread\nmessage\nanswer time`): two surfaces of one card write once. */
const tries = new Map<string, number | 'done'>();

/** May the mark `key` be written now (not written yet, and tried fewer than SEEN_TRIES times)? Pure on the map. */
export function seenMayTry(key: string, map: ReadonlyMap<string, number | 'done'> = tries): boolean {
  const n = map.get(key);
  return n !== 'done' && (n ?? 0) < SEEN_TRIES;
}

/** Write the mark once, quietly: `write` resolves to whether it saved. */
export async function writeSeen(key: string, write: () => Promise<boolean>, ids: { taskId?: string; threadId: string; messageId: string }): Promise<void> {
  if (!seenMayTry(key)) return;
  const n = tries.get(key);
  tries.set(key, typeof n === 'number' ? n + 1 : 1);
  let ok = false;
  try { ok = await write(); } catch { ok = false; }
  if (ok) tries.set(key, 'done');
  else log.warn('org-threads', 'holding words seen mark not saved', { ...ids, tries: tries.get(key) });
}

/**
 * The box is in front of him now: on screen (`inView`: at least half of it, or half the window),
 * not under a cover (`[inert]`), the tab visible and the window focused.
 */
export function inFrontOfHim(el: Element, inView: boolean, doc: Pick<Document, 'visibilityState' | 'hasFocus'> = document): boolean {
  return inView && !el.closest('[inert]') && doc.visibilityState === 'visible' && (typeof doc.hasFocus !== 'function' || doc.hasFocus());
}

/** Test hook: forget the writes of this page. */
export function _resetSeenWrites(): void { tries.clear(); }

/**
 * Runs `onSeen(mark.value)` once, when the box `ref` is no longer in front of him after he had it
 * there for `ms` (seenStep). `mark.key` names what it writes: new words, a new key, and the clock
 * starts over (the old words, if met, are written as the old mark). Null: nothing to mark.
 * Nothing under automation unless a spec opted in.
 */
export function useSeenOnScreen<T>(ref: RefObject<HTMLElement | null>, mark: { key: string; value: T } | null, ms: number, onSeen: (value: T) => void): void {
  const fn = useRef(onSeen);
  fn.current = onSeen;
  const markRef = useRef(mark);
  markRef.current = mark;
  const key = mark?.key ?? null;
  useEffect(() => {
    const el = ref.current;
    const value = markRef.current?.value;
    if (!key || value === undefined || !el || typeof IntersectionObserver === 'undefined' || !passiveWritesAllowed(SEEN_AUTOMATION_OPT_IN)) return;
    let clock = SEEN_CLOCK;
    let inView = false;
    const step = (leave = false) => {
      const r = seenStep(clock, ms, { shown: inFrontOfHim(el, inView), leave, now: Date.now() });
      clock = r.clock;
      if (r.send) fn.current(value);
    };
    const io = new IntersectionObserver((es) => {
      const e = es[es.length - 1];
      inView = !!e && e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= window.innerHeight / 2);
      step();
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    io.observe(el);
    const onChange = () => step();
    const onGone = () => step(true);
    // A cover coming or going moves nothing on screen: the clock hears of it here.
    const covers = typeof MutationObserver === 'undefined' ? null : new MutationObserver(onChange);
    covers?.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('visibilitychange', onChange);
    window.addEventListener('focus', onChange);
    window.addEventListener('blur', onChange);
    window.addEventListener('pagehide', onGone);
    return () => {
      io.disconnect();
      covers?.disconnect();
      document.removeEventListener('visibilitychange', onChange);
      window.removeEventListener('focus', onChange);
      window.removeEventListener('blur', onChange);
      window.removeEventListener('pagehide', onGone);
      // Folded, closed or gone from the list while in front of him: the mark goes now.
      step(true);
    };
  }, [ref, key, ms]);
}
