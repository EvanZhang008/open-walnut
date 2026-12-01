/**
 * The mark a card folded under a new decision carries (experiment threads_decision_one_card,
 * thread-decision-fold.ts): which decision card holds its answer now, and since when. This module is
 * the part the model needs (the shape and its reader). Types only from the model, so the model can
 * import it.
 */

/** On the folded card: the decision card that holds its answer, and when it was folded. */
export interface ThreadFoldedUnder {
  /** The decision that superseded it (followed through later merges: threadIdNow). */
  into: string;
  /** When it left his sight. */
  at: string;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** The field as read from disk: kept only whole, else dropped. Pure. */
export function normalizeFoldedUnder(v: unknown): ThreadFoldedUnder | undefined {
  const x = v as Partial<ThreadFoldedUnder> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.into) || !isStr(x.at) || !Number.isFinite(Date.parse(x.at))) return undefined;
  return { into: x.into, at: x.at };
}

type FoldSide = { id: string; foldedUnder?: ThreadFoldedUnder };

/**
 * A folded card takes part in exactly one merge: its own join into the decision card it is folded
 * under (`idNow` follows that id through later merges). Any other merge with a folded card on either
 * side is refused, in words that name the decision card: it would take the answer it holds for him
 * somewhere his view may not show. Null: the merge may go on. Pure.
 */
export function foldedMergeRefusal(from: FoldSide, into: FoldSide, idNow: (id: string) => string): string | null {
  if (into.foldedUnder) {
    return `Thread ${into.id} is out of his sight under the decision ${idNow(into.foldedUnder.into)}, waiting to join it once he decides: nothing joins ${into.id} meanwhile. Leave ${from.id} apart.`;
  }
  if (from.foldedUnder) {
    const decision = idNow(from.foldedUnder.into);
    if (into.id !== decision) return `Thread ${from.id} is out of his sight under the decision ${decision}: it joins only that card, by itself once he decides. Leave it apart from ${into.id}.`;
  }
  return null;
}
