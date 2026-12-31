/**
 * The field he types in, in the row he reads (useScrollAnchor.ts, a box with `parts`: a Threads list): its own place
 * on the screen is what holds, wherever its card's top is. Here is how that field is read and how far it moved
 * (FieldHold, fieldMoved), and which field is his (caretHold).
 */
import { isTypingField } from '@/utils/focus-unless-typing';
import { ANCHOR_SLOP_PX } from './scroll-anchor';

/** Drawn for him to see. Not a field that keeps his focus out of sight after a send (styles/thread-stay-field.css): the list would scroll after it. */
export const hasBox = (el: Element) => el.getClientRects().length > 0 && !el.closest?.('[data-stays]');

/** The field a part is, or null: a part with a textarea and no part inside it (a box around his field is none). */
export const fieldOf = (part: Element, parts: string): HTMLTextAreaElement | null => (part.querySelector(parts) ? null : part.querySelector('textarea'));

/** What of `row` the box pins at the bottom of its view, `part` or in what is; null when nothing does. */
export function pinOf(part: Element, row: Element): Element | null {
  for (let el: Element | null = part; el && el !== row; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.position === 'sticky' && s.bottom !== 'auto') return el;
  }
  return null;
}

/**
 * The field the caret is in, as the row being read was read. An agent's answer is drawn above the field at a card's
 * foot, in that same card, so holding the card's top would push the field down by the answer's height while the user
 * types. Its own place holds instead, wherever the card's top is: what comes in above it in its card goes upward, out
 * of the view if it must. `top`: its top in the row. A field that grows by the words typed in it keeps its top line,
 * as its top in the row did not move.
 */
export interface FieldHold {
  el: Element;
  /** The draft it showed (data-draft-key): the page may draw another question in the same field, and his words in a new one (fieldNow). */
  key?: string | undefined;
  top: number;
  /** His words were in it: gone since with no key of his, he sent them (caretHold). */
  words: boolean;
  /** What the list pins at its bottom (a Threads card's last row, the field in it), and whether it stood pinned. */
  pin: Element | null;
  pinned: boolean;
  /** How far the pinned row's own end is over the card's, as read at its own place. */
  under: number;
}

const keyOf = (el: Element): string | undefined => (el as HTMLElement).dataset?.draftKey;
/** The field of `row` his words are in now: the one read, or the one that shows its draft since (2026-12-31: another question took the
 * decision's own field, his words went on in a field over it, and the list held the new question where his had stood). */
const fieldNow = (row: Element, f: FieldHold): Element => (keyOf(f.el) === f.key && f.el.isConnected ? f.el
  : [...(f.key ? row.querySelectorAll('textarea[data-draft-key]') : [])].find((x) => keyOf(x) === f.key) ?? f.el);

/** Whether a field has words in it. */
export const hasWords = (el: Element): boolean => ((el as HTMLTextAreaElement).value ?? el.textContent ?? '') !== '';

/** Whether `pin` stands at the line where `box` pins it (its bottom edge less its padding and the row's own `bottom`), not at its own place in its card. */
export function atPin(box: HTMLElement, pin: Element): boolean {
  const px = (v: string) => Number.parseFloat(v) || 0;
  const line = box.getBoundingClientRect().top + (box.clientTop || 0) + box.clientHeight - px(getComputedStyle(box).paddingBottom) - px(getComputedStyle(pin).bottom);
  return pin.getBoundingClientRect().bottom >= line - ANCHOR_SLOP_PX;
}

/** `field` of `row` as it stands now (FieldHold); null while none of it is in view. */
export function readField(box: HTMLElement, row: Element, field: Element): FieldHold | null {
  const edge = box.getBoundingClientRect().top;
  const f = field.getBoundingClientRect();
  if (!hasBox(field) || f.bottom <= edge || f.top - edge >= box.clientHeight) return null;
  const r = row.getBoundingClientRect();
  const pin = pinOf(field, row);
  return { el: field, key: keyOf(field), top: f.top - r.top, words: hasWords(field), pin, pinned: !!pin && atPin(box, pin), under: pin ? r.bottom - pin.getBoundingClientRect().bottom : 0 };
}

/**
 * How far the field he types in moved in the row since it was read, at its own place in the row: the row goes up
 * by as much (useScrollAnchor keepAt). Undefined when it does not hold: no longer drawn there, his words sent from
 * it, or pinned before and after (it stands still by itself, and the row holds by what he reads). Read before the
 * scroll is put back, so a card grown past the view's end has the field pinned higher than its own place: that is
 * worked out from the card's end, which the pinned row ends as far over as it did. Pinned before and at its own
 * place now (the card got shorter), it goes back to where it was pinned, unless he scrolled since (`scrolled`).
 */
export function fieldMoved(held: { el: Element; field?: FieldHold }, box: HTMLElement, scrolled: boolean): number | undefined {
  const f = held.field, el = f && fieldNow(held.el, f);
  if (!f || !el || !el.isConnected || !held.el.contains(el) || !hasBox(el) || (f.words && !hasWords(el))) return undefined;
  const row = held.el.getBoundingClientRect();
  const top = el.getBoundingClientRect().top;
  if (el !== f.el) { const pin = pinOf(el, held.el); return (f.pinned && scrolled) || (pin && atPin(box, pin)) ? undefined : top - row.top - f.top; }
  if (f.pin && atPin(box, f.pin)) return f.pinned ? undefined : row.bottom - f.under - (f.pin.getBoundingClientRect().bottom - top) - row.top - f.top;
  return f.pinned && scrolled ? undefined : top - row.top - f.top;
}

/** The field his caret is in, when it is to hold, and what tells it so: his press in a field, the focus, his writing. */
export interface CaretHold {
  field(): Element | null;
  pressed(field: Element): void;
  focused(at: EventTarget | null): void;
  wrote(field: Element): void;
}

/**
 * Which field holds: the one his caret is in, while his words are in it, and empty while he is about to write in it,
 * so he went into it himself: his press in it, or a key of his that opened it (a message's Reply) or took him to it
 * (`ownAct`: an act of his is being laid out, its press not one of a field's own keys, as Send). Not once he sent (the
 * words went with no key of his), nor a field the page gave the caret after that: the sent message and
 * its answer grow below what is being read.
 */
export function caretHold(ownAct: () => boolean): CaretHold {
  let begun: { el: Element; words: boolean } | null = null;
  return {
    field: () => {
      const at = document.activeElement;
      if (!at || !isTypingField(at)) return null;
      if (hasWords(at)) begun = { el: at, words: true };
      else if (begun?.el === at && begun.words) begun = null;
      return begun?.el === at ? at : null;
    },
    pressed: (el) => { begun = { el, words: hasWords(el) }; },
    focused: (at) => { if (at instanceof Element && isTypingField(at) && !hasWords(at) && ownAct()) begun = { el: at, words: false }; },
    wrote: (el) => { begun = { el, words: hasWords(el) }; },
  };
}
