/**
 * Whether a thread still holds its item (a decision letter or a Board choice) and waits on him for
 * it: the pure part of held-thread-model.ts, which also opens and settles such threads (and needs
 * node's crypto for their ids). The web bundles this one through choice-reads.ts decisionApart.
 */
export type HeldKind = 'letter' | 'choice';
/** What every held item carries on its thread. */
export interface HeldMark { done?: true; off?: true }
export interface Marks { letter?: HeldMark; choice?: HeldMark }
/** What the reads take of a thread. */
export type Holding = { closed?: unknown; state?: string } & Marks;

export const markOf = (t: Marks, kind: HeldKind): HeldMark | undefined => (kind === 'letter' ? t.letter : t.choice);

/** The item the thread still stands for: not ended, not set aside by the experiment going off. */
export function liveHeld(t: Marks, kind: HeldKind): boolean {
  const m = markOf(t, kind);
  return !!m && !m.done && !m.off;
}

/** The thread still waits on him for its item: open, in needs, holding a live item. */
export function holdsHeld(t: Holding, kind: HeldKind): boolean {
  return liveHeld(t, kind) && !t.closed && t.state === 'needs';
}
