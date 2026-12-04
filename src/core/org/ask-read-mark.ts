/**
 * The read a card that asks the user got (card-whole.ts), kept WITH the card: a task's report
 * (`StatusReport.ask_read`), a thread (`OrgThread.askRead`), a decision letter (`LetterRecord.askRead`)
 * and a Board choice (`BoardFile.choice_read`). Written by Walnut alone, quietly: nothing he sees
 * changes. A card with no mark for its words as stored now is owed a read (card-owed.ts); an older
 * version keeps the field unread or drops it, and then the card reads as not judged yet (one read).
 *
 *   whole    read at its door or later: carries what it refers to (`full`: under threads_card_full's
 *            stricter rules, which a plain read never stands in for);
 *   missing  read later, or by the thread check: refers to what it does not carry, its writer told
 *            (`told`) once, by whichever reader told it first;
 *   through  let through after LET_THROUGH_AFTER refusals in a row: its writer insisted, that stands;
 *   unread   written where no model may be called (a test run, background AI off, a leader switch's
 *            stop); with `tries`: owed reads that got no answer in a row, the last at `at`, tried
 *            again OWED_TRIES_IN_A_ROW times, then once a day (a model that never answers costs a
 *            few calls a card, never one a pass).
 * Pure; no imports, so every store can carry it.
 */

export type AskReadVerdict = 'whole' | 'missing' | 'through' | 'unread';

export interface AskReadMark {
  /** The signature of the card the verdict is for (card-whole.ts wholeSig of its face, without rules). */
  sig: string;
  at: string;
  verdict: AskReadVerdict;
  /** missing: what the card refers to that is not on it, in the model's words. */
  missing?: string;
  /** missing: its writer was told. */
  told?: true;
  /** whole or missing: read under threads_card_full's stricter rules (card-full.ts). */
  full?: true;
  /** unread: owed reads in a row that got no answer. */
  tries?: number;
}

const VERDICTS: readonly AskReadVerdict[] = ['whole', 'missing', 'through', 'unread'];
const SIG_MAX = 64;
const MISSING_MAX = 200;
const TRIES_MAX = 10_000;

/** Owed reads with no answer in a row before a card waits a day between tries. */
export const OWED_TRIES_IN_A_ROW = 5;
/** How long a card waits between tries once OWED_TRIES_IN_A_ROW found no answer. */
export const OWED_RETRY_MS = 24 * 3_600_000;

/** The stored mark as read, or null when it is not one. Pure. */
export function normalizeAskRead(raw: unknown): AskReadMark | null {
  const m = raw as Partial<AskReadMark> | null;
  if (!m || typeof m !== 'object') return null;
  if (typeof m.sig !== 'string' || !m.sig || m.sig.length > SIG_MAX) return null;
  if (typeof m.at !== 'string' || !Number.isFinite(Date.parse(m.at))) return null;
  if (!VERDICTS.includes(m.verdict as AskReadVerdict)) return null;
  const judged = m.verdict === 'whole' || m.verdict === 'missing';
  return {
    sig: m.sig, at: m.at, verdict: m.verdict as AskReadVerdict,
    ...(m.verdict === 'missing' && typeof m.missing === 'string' && m.missing ? { missing: m.missing.slice(0, MISSING_MAX) } : {}),
    ...(m.verdict === 'missing' && m.told === true ? { told: true as const } : {}),
    ...(judged && m.full === true ? { full: true as const } : {}),
    ...(m.verdict === 'unread' && Number.isInteger(m.tries) && m.tries! > 0 ? { tries: Math.min(m.tries!, TRIES_MAX) } : {}),
  };
}

/**
 * The mark that holds for the card of signature `sig` read under the rules in force (`full`), or
 * null: none, another version's, or a plain WHOLE while the stricter rules are on. Pure.
 */
export function markFor(mark: AskReadMark | null | undefined, sig: string, full: boolean): AskReadMark | null {
  if (!mark || mark.sig !== sig) return null;
  return full && mark.verdict === 'whole' && !mark.full ? null : mark;
}

/**
 * What the card owes now: `read` (a model call), `tell` (read MISSING, its writer not told yet: no
 * call), or null (judged, or waiting out its tries). Pure.
 */
export function owedNow(mark: AskReadMark | null | undefined, sig: string, now: number, full: boolean): 'read' | 'tell' | null {
  const m = markFor(mark, sig, full);
  if (!m) return 'read';
  if (m.verdict === 'missing') return m.told ? null : 'tell';
  if (m.verdict === 'unread' && m.tries) return m.tries < OWED_TRIES_IN_A_ROW || now - Date.parse(m.at) >= OWED_RETRY_MS ? 'read' : null;
  return null;
}

/**
 * A v1 answer with no card-read mark on its letters (`askRead`, org/ask-read-mark.ts: Walnut's own
 * bookkeeping, with the model's words for what a card leaves out): `letter`, and each of `letters`.
 * Anything else passes as it is. Pure.
 */
export function withoutLetterBookkeeping<T>(payload: T): T {
  const strip = (l: unknown): unknown => {
    if (!l || typeof l !== 'object' || !('askRead' in l)) return l;
    const { askRead: _mark, ...rest } = l as Record<string, unknown>;
    return rest;
  };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const p = payload as Record<string, unknown>;
  const letter = 'letter' in p ? strip(p.letter) : undefined;
  const letters = Array.isArray(p.letters) ? p.letters.map(strip) : undefined;
  if (letter === p.letter && (!letters || letters.every((l, i) => l === (p.letters as unknown[])[i]))) return payload;
  return { ...p, ...('letter' in p ? { letter } : {}), ...(letters ? { letters } : {}) } as T;
}

/**
 * A v1 answer with no card-read mark on its tasks' asks (`status_report.ask_read`, org/ask-read-mark.ts:
 * Walnut's own bookkeeping): the answer itself when it is a task, `task`, and each of `tasks`.
 * Anything else passes as it is. Pure.
 */
export function withoutReportBookkeeping<T>(payload: T): T {
  const strip = (t: unknown): unknown => {
    const r = t && typeof t === 'object' ? (t as { status_report?: unknown }).status_report : undefined;
    if (!r || typeof r !== 'object' || !('ask_read' in r)) return t;
    const { ask_read: _mark, ...report } = r as Record<string, unknown>;
    return { ...(t as object), status_report: report };
  };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const p = strip(payload) as Record<string, unknown>;
  const task = 'task' in p ? strip(p.task) : undefined;
  const tasks = Array.isArray(p.tasks) ? p.tasks.map(strip) : undefined;
  if (p === payload && task === p.task && (!tasks || tasks.every((t, i) => t === (p.tasks as unknown[])[i]))) return payload;
  return { ...p, ...('task' in p ? { task } : {}), ...(tasks ? { tasks } : {}) } as T;
}
