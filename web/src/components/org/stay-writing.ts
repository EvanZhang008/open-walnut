/**
 * A greyed card he is writing in keeps its stay past the list's timer (useAckStay.tsx letGo; 2026-12-18
 * review r2, finding 2). After his Acknowledge the card keeps one usable reply place (the task owner,
 * 2026-12-18); were the stay to end on its timer while he types there, the card would move to its group
 * and his focus fall to the page. So while one of its fields holds the focus or words not sent, the
 * timer leaves it; it lets go on his send (a new stay with its own timer), on his leaving the field
 * empty, or on his next input elsewhere in the list (let-go-input.ts), as a card holding its place does.
 * Read off the page: what he is writing is in the field, not in the list's model.
 */
import { useEffect, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { CARD_ROWS } from './leave-motion-names';
import { useLetGoOnInput } from './let-go-input';
import { dropStay, releaseBoxes, releaseIds } from './ack-stay-draw';
import { noteReleased } from './ack-stay-release';
import type { AckStays } from './ack-stay';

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

/**
 * The list's hold of the greyed cards it kept past its timer for his writing (useAckStay.tsx letGo tells
 * them, `hold`): each lets go (its stay dropped, the close motion told) on his leaving its field with no words in it (the frame after the
 * focus left), or on his next input elsewhere in the list (let-go-input.ts), never on one inside the card.
 * A press that starts a new stay (his send from that field) arms a timer again (`deadline`): the hold ends,
 * the timer is the rule again.
 */
export function useWritingHold(deadline: number | null, latest: { readonly current: AckStays }, setModel: (f: (m: AckStays) => AckStays) => void): (ids: readonly string[]) => void {
  const [held, setHeld] = useState<ReadonlySet<string>>(NONE);
  const go = useLeanCallback((ids: readonly string[]) => {
    // A press since runs a timer of its own, which ends this hold: the list hears of it a frame later (ack-stay-store.tsx press).
    if (!ids.length || latest.current.deadline !== null) return;
    // Told to the close motion first, as the timer's own release is (ack-stay-release.ts).
    const gone: AckStays = { ...latest.current, stays: new Map([...latest.current.stays].filter(([id]) => ids.includes(id))) };
    if (gone.stays.size) {
      noteReleased(releaseIds(gone), releaseBoxes(gone));
      setModel((m) => ids.reduce(dropStay, m));
    }
    setHeld((h) => { const next = new Set([...h].filter((id) => !ids.includes(id))); return next.size ? next : NONE; });
  }, [latest, setModel]);
  if (deadline !== null && held.size) setHeld(NONE);
  useLetGoOnInput(held.size > 0, (inside) => go([...held].filter((id) => !inside.has(id))));
  useEffect(() => {
    if (!held.size || typeof document === 'undefined') return;
    let frame = 0;
    const left = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; const still = cardsWriting(held); go([...held].filter((id) => !still.has(id))); });
    };
    document.addEventListener('focusout', left, true);
    // The focus may have left between the timer's hold and this listener: look once now, as a focusout would.
    left();
    return () => { if (frame) cancelAnimationFrame(frame); document.removeEventListener('focusout', left, true); };
  }, [held, go]);
  return useLeanCallback((ids: readonly string[]) => { if (ids.length) setHeld(new Set(ids)); }, []);
}

const NONE: ReadonlySet<string> = new Set();

/** The threads among `ids` whose card on the page holds words of his not sent yet, or a mic that takes them down: what his own Clear all leaves (an empty field with the focus is no words). None outside a page. */
export function cardsWithWords(ids: Iterable<string>, doc: Document | null = typeof document === 'undefined' ? null : document): Set<string> {
  return cardsWhere(ids, doc, (c) => writingIn(c, null) || !!c.querySelector(MIC_AT_WORK));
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
  for (const id of ids) {
    // The card as drawn, never the close motion's copy of it.
    const cards = doc.querySelectorAll(`${CARD_ROWS}[data-thread-id="${quoted(id)}"]:not([data-copy])`);
    if (Array.from(cards).some(is)) out.add(id);
  }
  return out;
}
