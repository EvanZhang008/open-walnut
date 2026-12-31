/**
 * What is his own to the view that goes on to the next one at his press (OneCardView.tsx): his answer
 * goes at one press there, and the card is gone as he presses. So one that lets something leave this
 * machine, spend, open an access or do what cannot be taken back waits HOLD_MS in this browser first
 * (api/kept-writes.ts holdPress), and Undo in the foot takes it back whole. The server says which these
 * are (`leavesHere`, src/core/org/leaves-here-served.ts), never the option's words. (Until 2026-12-31
 * such an option also asked for a second press.)
 */
import { createContext, useContext } from 'react';
import { holdPress } from '@/api/kept-writes';

/** The parts of a card are drawn in that view. */
export const InCardView = createContext(false);
/** Told as he answers a question the thread keeps open beside its own (KeptAnswer.tsx), by what the card says of it: no press of a box says so. */
export const GaveContext = createContext<((thread: string, ask: string, gave: { word: string; grace?: string } | null) => void) | null>(null);
export const HOLD_MS = 10_000;

/** `asked`: what the options are of. `press`: runs his answer, held first where it goes out. */
export function useHeldPress(asked: { id: string; leavesHere?: true | undefined } | null | undefined): { /** In such a view. */ here: boolean; press: (go: () => void) => void } {
  const here = useContext(InCardView);
  return { here, press: (go) => { if (here && asked?.leavesHere) holdPress(asked.id, HOLD_MS); go(); } };
}
