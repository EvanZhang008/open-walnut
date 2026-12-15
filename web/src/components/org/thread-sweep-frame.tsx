/**
 * What a thread card carries for the Threads sweep (experiment threads_sweep, useThreadSweep.ts): its
 * frame can take the focus the sweep hands it, and its foot says what Enter does while it has it.
 * Both cards of a Threads list draw these (OrgThreads.tsx ThreadCard, PoppedThreadCard.tsx); off,
 * neither is drawn. The frame that has the sweep's focus is marked by the sweep itself (SWEEP_AT, set
 * on the element it focused and taken off when the focus leaves), so a click on a card's words, which
 * also focuses the frame, draws no ring and no hint (styles/thread-sweep.css reads the mark).
 *
 * The rest is how the sweep reads a frame: the Acknowledge its Enter presses and the options its
 * number keys press, found among the controls the card itself drew; its end, which he reads to before
 * either acts; and the one line of a card folded away, whose own Show the jump presses.
 */
import { listBarOf } from './thread-focus';
import '@/styles/thread-sweep.css';

/** On the frame of a card the sweep can focus. */
export const SWEEP_FRAME = 'data-sweep-frame';
/** On the frame the sweep focused, while it has the focus: "ack" when Enter has an Acknowledge to press, else "". */
export const SWEEP_AT = 'data-sweep-at';
/** On the list's root while the sweep is on. */
export const SWEEP_LIST = 'data-sweep-list';
/** The bar's count key ("3 to acknowledge"), where Escape on a focused frame hands the focus. */
export const SWEEP_COUNT_KEY = 'data-sweep-count-key';

/** The count key of the bar of the list `root` (thread-focus.ts listBarOf, the one lookup of the bar), when it draws one. */
export const sweepCountKeyOf = (root: Element): HTMLButtonElement | null => listBarOf(root)?.querySelector<HTMLButtonElement>(`button[${SWEEP_COUNT_KEY}]`) ?? null;

/** The frame's own attributes: focusable by the sweep (never a Tab stop). None with the switch off. */
export function sweepFrameAttrs(on: boolean): { tabIndex?: -1; 'data-sweep-frame'?: '' } {
  return on ? { tabIndex: -1, [SWEEP_FRAME]: '' } : {};
}

/**
 * The line in a card, above its answer row, while its frame has the sweep's focus and something on it
 * is his to acknowledge; and the mark of the card's end (its bottom edge, out of the layout), for the
 * sweep's "read to the end" rule.
 */
export function ThreadSweepFoot({ on }: { on: boolean }) {
  if (!on) return null;
  return (<>
    <p className="thread-sweep-keys" data-testid="thread-sweep-keys"><kbd className="wn-key">Enter</kbd> Acknowledge</p>
    <i className="thread-sweep-end" aria-hidden="true" data-testid="thread-sweep-end" />
  </>);
}

/** The card's own frame for `id` in `root`: never its copy in Watching, its folded line or its stand-in. */
export function sweepFrameOf(root: Element, id: string): HTMLElement | null {
  return [...root.querySelectorAll<HTMLElement>(`[${SWEEP_FRAME}]:not([data-copy])`)].find((el) => el.dataset.threadId === id) ?? null;
}

/** The mark of a frame's end (ThreadSweepFoot): the card's bottom edge. */
export const sweepEndOf = (frame: Element): HTMLElement | null => frame.querySelector<HTMLElement>('.thread-sweep-end');

/**
 * The Show of the card `id` where `root` draws it folded to one line (thread-fold.tsx
 * ThreadFoldedItem): the jump presses it, as he would, so the card is drawn whole. Null when the card
 * is not folded (or not drawn yet).
 */
export function sweepFoldedShowOf(root: Element, id: string): HTMLButtonElement | null {
  const line = [...root.querySelectorAll<HTMLElement>('.org-thread-folded[data-thread-id]')].find((el) => el.dataset.threadId === id);
  return line?.querySelector<HTMLButtonElement>('button[data-testid="org-thread-show"]') ?? null;
}

const pressable = (b: HTMLButtonElement): boolean => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.hasAttribute('data-live-room');
const keysOf = (frame: Element, testId: string): HTMLButtonElement[] => [...frame.querySelectorAll<HTMLButtonElement>(`button[data-testid="${testId}"]`)].filter(pressable);

/**
 * The Acknowledge Enter presses on a card, among the controls the card drew: its "Acknowledge n
 * replies", else its own Acknowledge, else the first of its boxes' own. Never one that is off, never
 * the room of one whose answer is still being written. `more`: other boxes keep their own after this
 * press, so the card is not done. Null when the card offers none.
 */
export function sweepAckOf(frame: Element): { key: HTMLButtonElement; more: boolean } | null {
  const whole = keysOf(frame, 'org-thread-ack-all')[0] ?? keysOf(frame, 'org-thread-ack')[0];
  if (whole) return { key: whole, more: false };
  const boxes = keysOf(frame, 'org-thread-entry-ack');
  return boxes[0] ? { key: boxes[0], more: boxes.length > 1 } : null;
}

/**
 * The options of a decision as AskOptions draws them (OrgInlineAnswer.tsx): the keys of its row. Each
 * holds the room of its number, and the numbers are counted over those rooms inside this same selector
 * (styles/thread-sweep.css), so the number a key shows is the number that presses it.
 */
export const SWEEP_OPTION = '.org-answer-options > .btn';

/** The options a card draws for its decision, in the order drawn: the number keys press them (1 is the first). */
export function sweepOptionsOf(frame: Element): HTMLButtonElement[] {
  return [...frame.querySelectorAll<HTMLButtonElement>(SWEEP_OPTION)];
}

/**
 * Whether `el` is on screen now: inside the window and inside every box above it that cuts what it
 * holds. `floor`: the page height above which something drawn over the list covers it (the bar's
 * bottom edge): what is under it is not on screen.
 */
export function inViewNow(el: Element, floor = 0): boolean {
  const r = el.getBoundingClientRect();
  if (r.height <= 0 && r.width <= 0) return false;
  let top = floor;
  let bottom = el.ownerDocument.defaultView?.innerHeight ?? 0;
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowY)) continue;
    const b = box.getBoundingClientRect();
    top = Math.max(top, b.top);
    bottom = Math.min(bottom, b.bottom);
  }
  return r.bottom > top && r.top < bottom;
}
