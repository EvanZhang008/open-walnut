/**
 * A question that took the place of another takes no press for its first moment on the screen: the second press of a double click was
 * stored as the answer to the question that came under it (2027-01-01, QA: the next one comes about 0.3 s after his answer, the second
 * press 0.3 to 0.6 s). Its options, its Acknowledge and a tick list's Send; his typing, the arrows and the keys around it go on, and
 * its look stays. Every block that shows one question at a time tells its name here (the strip above a chat, the card of a thread
 * there, a task's row), by its place: the block itself may go and come between two questions.
 */
import { useLayoutEffect, useRef } from 'react';
import '@/styles/just-came.css';

/** How long. The number keys of the Card view go by it too (OneCardView.tsx). */
export const CAME_MS = 700;
/** On a card in that moment (styles/just-came.css). */
export const CAME_MARK = 'data-just-came';
const KEPT_MAX = 300;
/** What each place had on show last. */
const last = new Map<string, { name: string; /** When it took the place of another; none: it was the first. */ at?: number }>();
const ends = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** `name`'s parts are questions: one that stood before is no newcomer. Pure. */
export const tookPlace = (was: string | undefined, name: string): boolean => was !== undefined && name.split('\n').some((n) => n && !was.split('\n').includes(n));

function hold(card: Element): void {
  clearTimeout(ends.get(card));
  card.setAttribute(CAME_MARK, '');
  ends.set(card, setTimeout(() => card.removeAttribute(CAME_MARK), CAME_MS));
}

/** Never held: his field's own keys, and an Undo, which answers nothing and has its own short time. */
const FREE = '.org-answer-words, .thread-ack-stay-key, [data-testid="thread-ack-stay-undo"], [data-testid="org-decision-ack-undo"]';
/** What takes a press on such a card; what is no control at all gets the press an option let through (styles/just-came.css). */
const ANSWERS = ':is(.ask-card-answer, .org-thread-box-choices, .action-needed-approval) :is(button, a), [data-testid="org-thread-decision-ack"], .org-thread-entry-ack, [data-testid="org-thread-ack"]';
const OTHER = 'button, a, input, textarea, select, label, summary, [contenteditable="true"], [role="button"]';
if (typeof document !== 'undefined') document.addEventListener('click', (e) => {
  const on = e.target instanceof Element ? e.target : null;
  if (!on?.closest(`[${CAME_MARK}]`) || on.closest(FREE) || (on.closest(OTHER) && !on.closest(ANSWERS))) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

/** The card `root` at `place` shows the question `name` now, or what waits on it, a line each; empty: none that asks him. */
export function useJustCame(place: string, name: string, root: () => Element | null | undefined): void {
  const card = useRef(root);
  card.current = root;
  useLayoutEffect(() => {
    if (!place || !name) return;
    const was = last.get(place), now = performance.now(), at = tookPlace(was?.name, name) ? now : was?.name === name ? was.at : undefined;
    // A second block of the same place (a row in two lists) draws it in the same moment.
    const el = at !== undefined && now - at < CAME_MS ? card.current() : null;
    last.delete(place);
    last.set(place, { name, ...(at !== undefined ? { at } : {}) });
    if (last.size > KEPT_MAX) last.delete(last.keys().next().value!);
    if (el) hold(el);
  }, [place, name]);
}
