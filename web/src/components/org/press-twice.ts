/**
 * A choice that lets something leave this machine, spend, open an access or do what cannot be taken
 * back takes two presses in a view that goes on to the next one at his press (OneCardView.tsx): there
 * a slip answers, and the card is gone before he sees which one. The server says which these are
 * (`leavesHere`, src/core/org/leaves-here-served.ts), never the option's words.
 *
 * The first press marks the option. A second one on it answers, once GAP_MS passed (a double click is
 * one press); a press anywhere else, Escape, other options or another card take the mark off. Its write
 * then waits HOLD_MS in this browser (api/kept-writes.ts holdPress), and Undo takes it back whole.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { holdPress } from '@/api/kept-writes';

export const PressTwiceContext = createContext(false);
/** Told as he answers a question the thread keeps open beside its own (KeptAnswer.tsx), by what the card says of it: no press of a box says so. */
export const GaveContext = createContext<((thread: string, ask: string, gave: { word: string; grace?: string } | null) => void) | null>(null);
const GAP_MS = 500;
export const HOLD_MS = 10_000;

/** `asked`: what the options are of; `sig`: the options, so others in their place are not marked. */
export function usePressTwice(asked: { id: string; leavesHere?: true | undefined } | null | undefined, sig: string): { /** In such a view. */ here: boolean; on: boolean; armed: string | null; press: (value: string, go: () => void) => void } {
  const here = useContext(PressTwiceContext), on = here && !!asked?.leavesHere;
  const [mark, setMark] = useState<{ value: string; sig: string } | null>(null), at = useRef(0);
  const armed = on && mark?.sig === sig ? mark.value : null;
  useEffect(() => {
    if (armed === null) return undefined;
    const off = () => setMark(null);
    const down = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('[data-armed]'))) off(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); off(); } };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [armed]);
  return { here, on, armed, press: (value, go) => {
    if (!on) { go(); return; }
    if (armed !== value) { at.current = performance.now(); setMark({ value, sig }); return; }
    if (performance.now() - at.current < GAP_MS) return;
    setMark(null);
    holdPress(asked!.id, HOLD_MS);
    go();
  } };
}
