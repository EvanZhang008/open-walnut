/**
 * Whether a thread still holds its item (a decision letter or a Board choice) and waits on him for
 * it: the pure part of held-thread-model.ts, which also opens and settles such threads (and needs
 * node's crypto for their ids). The web bundles this one through choice-reads.ts decisionApart.
 */
export type HeldKind = 'letter' | 'choice';
/** What every held item carries on its thread. */
export interface HeldMark { done?: true; off?: true; moot?: true }
export interface Marks { letter?: HeldMark; choice?: HeldMark }
/** What the reads take of a thread. */
export type Holding = { closed?: unknown; state?: string } & Marks;

export const markOf = (t: Marks, kind: HeldKind): HeldMark | undefined => (kind === 'letter' ? t.letter : t.choice);

/** The item the thread still stands for: not ended, not set aside by the experiment going off. */
export function liveHeld(t: Marks, kind: HeldKind): boolean {
  const m = markOf(t, kind);
  return !!m && !m.done && !m.off;
}

const walnutClosed = (c: unknown): boolean => { const x = c as { how?: string; by?: string; told?: boolean } | undefined; return x?.how === 'dropped' && x.by === 'agent' && !!x.told; };

/**
 * This write ended what the thread asked with nobody needing to answer it: its item (settled, withdrawn, archived, off the
 * Board), or the card itself, closed by Walnut (the last sign-in done). The words it left are Walnut's own, never his to read. Pure.
 */
export const endedMoot = (before: Holding, t: Holding): boolean =>
  (!before.closed && walnutClosed(t.closed)) || (['letter', 'choice'] as const).some((kind) => liveHeld(before, kind) && !!markOf(t, kind)?.done && !!markOf(t, kind)?.moot);

/** The thread still waits on him for its item: open, in needs, holding a live item. */
export function holdsHeld(t: Holding, kind: HeldKind): boolean {
  return liveHeld(t, kind) && !t.closed && t.state === 'needs';
}

/** The thread waits on him for the item it holds, a letter or a Board choice: its first post is that item, so it is the decision's own words. */
export const holdsItem = (t: Holding): boolean => holdsHeld(t, 'letter') || holdsHeld(t, 'choice');

/**
 * The words of what he answers on a thread that holds it (a decision letter, a Board choice): its first post, and a
 * letter's summary written with it (letter-thread-model.ts openLetterThread). They ARE the item, so answering it reads
 * them (2026-12-24: he wrote back on a letter and its own text stayed "Need you to read"). Pure.
 */
export function heldAskSeen(t: Holding & { opener?: { at?: string }; replyAt?: string }): Array<{ id: 'opener' | 'description'; at: string }> {
  const at = t.opener?.at;
  if (!at || !holdsItem(t)) return [];
  return [{ id: 'opener', at }, ...(t.replyAt === at ? [{ id: 'description' as const, at }] : [])];
}
