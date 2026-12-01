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
