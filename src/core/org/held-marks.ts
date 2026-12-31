/**
 * Whether a thread still holds its item (a decision letter or a Board choice) and waits on the user for
 * it: the pure part of held-thread-model.ts, which also opens and settles such threads (and needs
 * node's crypto for their ids). The web bundles this one through choice-reads.ts decisionApart.
 */
export type HeldKind = 'letter' | 'choice';
/** What every held item carries on its thread. */
export interface HeldMark { done?: true; off?: true; moot?: true; /** When it asked him again because he took his answer back (held-thread-model.ts askedAgain). */ again?: string }
export interface Marks { letter?: HeldMark; choice?: HeldMark }
/** What the first post of a Board choice's thread says it is of (choice-thread-model.ts openChoiceThread). */
export const BOARD_CHOICE_REF = 'a choice on its Board';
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
 * Board), or the card itself, closed by Walnut (the last sign-in done). The words it left are Walnut's own, never the user's to read. Pure.
 */
export const endedMoot = (before: Holding, t: Holding): boolean =>
  (!before.closed && walnutClosed(t.closed)) || (['letter', 'choice'] as const).some((kind) => liveHeld(before, kind) && !!markOf(t, kind)?.done && !!markOf(t, kind)?.moot);

/** The thread still waits on the user for its item: open, in needs, holding a live item. */
export function holdsHeld(t: Holding, kind: HeldKind): boolean {
  return liveHeld(t, kind) && !t.closed && t.state === 'needs';
}

/** The thread waits on the user for the item it holds, a letter or a Board choice: its first post is that item, so it is the decision's own words. */
export const holdsItem = (t: Holding): boolean => holdsHeld(t, 'letter') || holdsHeld(t, 'choice');

/** What tells the card Walnut opened for a task's question from one that took that question in. */
export interface OpenedFor { askThread?: { id: string; at?: string }; reportAsk?: { id: string }; opener?: { at?: string; by?: unknown; round?: string; replies?: ReadonlyArray<{ name?: string; askId?: string }> }; was?: readonly string[] }

/**
 * The decision Walnut opened this card for (threads-store.ts openAskThreadIn), so its first post is that question; undefined on
 * any other. By how it was written: the mark is of the post's own time, or the post's first reply is that question. A mark a
 * merge brought (thread-merge-way.ts carriedDecision) is neither, and the card's own first post stays a message of its own. Pure.
 */
export function openedForAsk(t: OpenedFor): string | undefined {
  const mark = t.askThread, o = t.opener;
  if (!mark || !o || o.by === 'human') return undefined;
  const own = !t.was?.length || mark.at === o.at || o.replies?.some((r) => r.askId === mark.id && r.name === `${o.round ?? 'A'}1`);
  return own ? mark.id : undefined;
}

/** The mark a merge brought from the card Walnut opened for that question: its id, and the time of that card's first post. Pure. */
export const askBrought = (t: OpenedFor): { id: string; at?: string } | undefined => (t.askThread && !openedForAsk(t) ? t.askThread : undefined);

/** That question stands here still: the card is open and holds its place. Pure. */
export const holdsItsAsk = (t: OpenedFor & { closed?: unknown }): boolean => { const id = openedForAsk(t); return !!id && !t.closed && t.reportAsk?.id === id; };

/**
 * The words of what a reply answers on a thread that holds it (a decision letter, a Board choice): its first post, and a
 * letter's summary written with it (letter-thread-model.ts openLetterThread). They ARE the item, so answering it reads
 * them; otherwise an answered letter's own text would stay "Need you to read". So is the first post of the
 * card Walnut opened for a task's question, while it holds that question. Pure.
 */
export function heldAskSeen(t: Holding & OpenedFor & { replyAt?: string }): Array<{ id: 'opener' | 'description'; at: string }> {
  const at = t.opener?.at;
  if (!at || !(holdsItsAsk(t) || holdsItem(t))) return [];
  return [{ id: 'opener', at }, ...(t.replyAt === at ? [{ id: 'description' as const, at }] : [])];
}
