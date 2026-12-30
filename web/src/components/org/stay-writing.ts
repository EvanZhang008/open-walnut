/**
 * What he is writing on a card: a greyed one keeps its stay past its minute for it (stay-minute.ts; 2026-12-18 review r2,
 * finding 2). After his Acknowledge the card keeps one usable reply place; were the stay to end
 * while he types there, the card would move to its group and his focus fall to the page.
 * Read off the page: what he is writing is in the field, not in the list's model.
 */
import { CARD_ROWS } from './leave-motion-names';

/** What he can write in on a card: its composers' text boxes. */
const FIELDS = 'textarea, [contenteditable="true"]';
const quoted = (v: string): string => v.replace(/["\\]/g, '\\$&');

/** The card element `card` holds a field he is writing in: it has the focus (`active`), or words not sent yet. */
export function writingIn(card: Element, active: Element | null): boolean {
  for (const f of Array.from(card.querySelectorAll(FIELDS))) {
    if (active && (f === active || f.contains(active))) return true;
    const words = 'value' in f ? String((f as HTMLTextAreaElement).value ?? '') : f.textContent ?? '';
    if (words.trim()) return true;
  }
  return false;
}

/** `card` holds words of his not sent yet, or a mic that takes them down. */
export const holdsWords = (card: Element): boolean => writingIn(card, null) || !!card.querySelector(MIC_AT_WORK);

/** The threads among `ids` whose card on the page holds words of his not sent yet, or a mic that takes them down: what his own Clear all leaves (an empty field with the focus is no words). None outside a page. */
export function cardsWithWords(ids: Iterable<string>, doc: Document | null = typeof document === 'undefined' ? null : document): Set<string> {
  return cardsWhere(ids, doc, holdsWords);
}
const ENTRY = '[data-testid="org-thread-entry"]';
/** His words not sent yet are on the box `x` of `card`: in it, or in the card's own field, which answers its newest box. */
export function writesUnder(x: Element, card: Element): boolean {
  if (writingIn(x, null)) return true;
  if (x !== [...card.querySelectorAll(ENTRY)].at(-1)) return false;
  return [...card.querySelectorAll(FIELDS)].some((f) => !f.closest(ENTRY) && f.parentElement && writingIn(f.parentElement, null));
}
/** A mic that records or writes down what it heard (MicButton.tsx). */
export const MIC_AT_WORK = '.mic-recording, .mic-starting, .mic-transcribing';

/** The threads among `ids` whose card on the page holds a field he is writing in (writingIn). None outside a page. */
export function cardsWriting(ids: Iterable<string>, doc: Document | null = typeof document === 'undefined' ? null : document): Set<string> {
  return cardsWhere(ids, doc, (c) => writingIn(c, doc!.activeElement));
}

function cardsWhere(ids: Iterable<string>, doc: Document | null, is: (card: Element) => boolean): Set<string> {
  const out = new Set<string>();
  if (!doc) return out;
  for (const id of ids) if (drawnAs(id, doc).some(is)) out.add(id);
  return out;
}

/** Card `id` as drawn, never the close motion's copy of it. */
const drawnAs = (id: string, doc: Document): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>(`${CARD_ROWS}[data-thread-id="${quoted(id)}"]:not([data-copy])`)];

/**
 * Where card `id` stands on the page, the items of the Time view among it; of the list whose stay of it ends at `end` alone,
 * where one says so: the same thread in another pane is another list's, and what he does there keeps nothing here.
 */
export function cardsDrawn(id: string, end: number | null): HTMLElement[] {
  const all = [...drawnAs(id, document), ...document.querySelectorAll<HTMLElement>(`.thread-time-item[data-thread-id="${quoted(id)}"]`)];
  const mark = `[data-ack-until="${end}"]`, own = end === null ? [] : all.filter((c) => c.matches(mark) || !!c.querySelector(mark));
  return own.length ? own : all;
}
