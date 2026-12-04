/**
 * The read a card that asks the user got (card-whole.ts), kept WITH the card: a task's report
 * (`StatusReport.ask_read`), a thread (`OrgThread.askRead`), a decision letter (`LetterRecord.askRead`)
 * and a Board choice (`BoardFile.choice_read`). Written by Walnut alone, quietly: nothing he sees
 * changes. A card with no mark for its words as stored now is owed a read (card-owed.ts); an older
 * version keeps the field unread or drops it, and then the card reads as not judged yet (one read).
 *
 *   whole    read at its door or later: carries what it refers to;
 *   missing  read later: refers to what it does not carry, its writer told (`told`) once;
 *   through  let through after LET_THROUGH_AFTER refusals in a row: its writer insisted, that stands;
 *   unread   written where no model may be called (a test run, background AI off, a leader switch's stop).
 * Pure; no imports, so every store can carry it.
 */

export type AskReadVerdict = 'whole' | 'missing' | 'through' | 'unread';

export interface AskReadMark {
  /** The signature of the card the verdict is for (card-whole.ts wholeSig, with its rules). */
  sig: string;
  at: string;
  verdict: AskReadVerdict;
  /** missing: what the card refers to that is not on it, in the model's words. */
  missing?: string;
  /** missing: its writer was told. */
  told?: true;
}

const VERDICTS: readonly AskReadVerdict[] = ['whole', 'missing', 'through', 'unread'];
const SIG_MAX = 64;
const MISSING_MAX = 200;

/** The stored mark as read, or null when it is not one. Pure. */
export function normalizeAskRead(raw: unknown): AskReadMark | null {
  const m = raw as Partial<AskReadMark> | null;
  if (!m || typeof m !== 'object') return null;
  if (typeof m.sig !== 'string' || !m.sig || m.sig.length > SIG_MAX) return null;
  if (typeof m.at !== 'string' || !Number.isFinite(Date.parse(m.at))) return null;
  if (!VERDICTS.includes(m.verdict as AskReadVerdict)) return null;
  return {
    sig: m.sig, at: m.at, verdict: m.verdict as AskReadVerdict,
    ...(m.verdict === 'missing' && typeof m.missing === 'string' && m.missing ? { missing: m.missing.slice(0, MISSING_MAX) } : {}),
    ...(m.verdict === 'missing' && m.told === true ? { told: true as const } : {}),
  };
}
