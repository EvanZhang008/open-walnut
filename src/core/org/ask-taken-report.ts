/**
 * The report-level part of an ask a card took (ask-taken.ts, thread-report-ask.ts askNowOnThread,
 * askOnNeedsThread): the field a task's report keeps it in (`ask_taken`), how it is taken off, carried
 * by a newer report, and put back. Pure; no I/O, so every writer of a task's report can import it.
 */
import type { StatusReport } from '../user-status.js';
import { OWN_ASK_FIELDS } from '../sessions/own-ask-write.js';

/** Every field that makes a report's ask: the ones a session may write itself, and what stamping adds (ask-decision.ts, user-spoke.ts). */
export const ASK_FIELDS = [...OWN_ASK_FIELDS, 'ask_rev', 'ask_said', 'ask_since', 'ask_legacy_key'] as const satisfies ReadonlyArray<keyof StatusReport>;

/** The report asking nothing of its own: its state and its other words stay. Pure. */
export function withoutOwnAsk(report: StatusReport): StatusReport {
  const next: StatusReport = { ...report };
  for (const f of ASK_FIELDS) delete next[f];
  return next;
}

/**
 * The task's own ask a needs card took off its report (askNowOnThread, askOnNeedsThread), kept on
 * that report (`ask_taken`) so it is asked again, word for word, if the card stops asking without
 * his answer (ask-taken.ts). A newer report that asks nothing itself carries it over
 * (withTakenCarried). An older version keeps the field unread (a report is stored as written) and
 * never asks it again.
 */
export interface AskTaken {
  /** The card that took it. */
  thread: string;
  /** When it took it. */
  at: string;
  /** The report's own ask as it was: its ask fields (ASK_FIELDS), stamped. */
  ask: Partial<StatusReport>;
  /**
   * When the report it was taken from asked it (that report's time): his word since then answers it,
   * whichever newer report carries it now. Absent in data the first build wrote: the report's own time.
   */
  asked_at?: string;
}
type TakenReport = StatusReport & { ask_taken?: AskTaken };

/** The ask a card took off this report, or null. Pure. */
export function askTakenOf(r: StatusReport | null | undefined): AskTaken | null {
  const t = (r as TakenReport | null | undefined)?.ask_taken;
  return t && typeof t.thread === 'string' && typeof t.at === 'string' && typeof t.ask?.ask === 'string' && !!t.ask.ask.trim() ? t : null;
}

/** When the ask a card took off `r` was asked: his word at or after it answers it (ask-taken.ts takenAskHeld). Pure. */
export function takenAskedAt(r: StatusReport): string {
  const t = askTakenOf(r);
  return t?.asked_at && Number.isFinite(Date.parse(t.asked_at)) ? t.asked_at : r.at;
}

/** `next` (the report asking nothing of its own) remembering the ask of `was` that card `thread` took. Pure. */
export function takenOff(next: StatusReport, was: StatusReport, thread: string, at: string): StatusReport {
  const ask: Partial<StatusReport> = {};
  for (const f of ASK_FIELDS) if (was[f] !== undefined) (ask as Record<string, unknown>)[f] = was[f];
  return { ...next, ask_taken: { thread, at, ask, asked_at: was.at } } as TakenReport;
}

/** A report that says itself what it asks: its own ask, one it points at another task's, or one it hands a node above it. Pure. */
const saysWhatItAsks = (r: StatusReport): boolean =>
  (r.state === 'needs' && (!!r.ask?.trim() || r.kindless_ask === true)) || !!r.same_as || !!r.decision_owner || !!r.same_as_request || !!r.handed_ask;

/**
 * A newer report `next` about to replace `stored`, with the ask a card took off `stored` carried over
 * (2026-12-15 review: after the card took the question, the session's next status answer said what it
 * works on and asked nothing; that report held no `ask_taken`, so when the card then left needs
 * without his answer nothing asked the decision). Every writer that replaces a task's report runs
 * this inside its write, against the report as stored then (tests/core/org/ask-taken-writers-guard.test.ts).
 * Carried, it keeps when the ask was asked (`asked_at`), so his word since still answers it; whether
 * it is asked again stays takenAskHeld's call (ask-taken.ts). Dropped when `next` says itself what it
 * asks (saysWhatItAsks: the same decision asked again is taken again by its own door). His own report
 * carries it too: his report is no answer to the decision (user-status.ts askStands reads his input to
 * the session and his messages on its cards, as takenAskHeld does), so dropping it there left the
 * decision asked nowhere once the card left needs (review 2026-12-15); he answers or closes it on the card.
 * A take of its own (askOnNeedsThread) stands.
 *
 * `seen`: the report the writer read when it made `next`. When the stored one is that report asked
 * again meanwhile (askedBackMeanwhile: a derive's askTakenBack between the writer's read and its
 * write), `next` never saw the ask come back, so it carries the ask as `seen` held it (review
 * 2026-12-15: a turn-end answer made before the ask-back replaced the report asking it, and the
 * decision was asked nowhere). Pure.
 */
export function withTakenCarried(next: StatusReport, stored: StatusReport | null | undefined, seen?: StatusReport | null): StatusReport {
  const from = askTakenOf(stored) ? stored! : askedBackMeanwhile(stored, seen) ? seen! : null;
  const taken = from ? askTakenOf(from) : null;
  const own = askTakenOf(next);
  if (own && !(taken && own.thread === taken.thread && own.at === taken.at)) return next;
  if (!taken || saysWhatItAsks(next)) {
    if (!(next as TakenReport).ask_taken) return next;
    const { ask_taken: _dropped, ...rest } = next as TakenReport;
    return rest;
  }
  return { ...next, ask_taken: { ...taken, asked_at: takenAskedAt(from!) } } as TakenReport;
}

/** `stored` is `seen` with the ask a card took off it asked again (withTakenAskBack: same report time, asking those words). Pure. */
export function askedBackMeanwhile(stored: StatusReport | null | undefined, seen: StatusReport | null | undefined): boolean {
  const t = askTakenOf(seen);
  return !!t && !!stored && !askTakenOf(stored) && stored.at === seen!.at && stored.state === 'needs' && stored.ask === t.ask.ask;
}

/** The report asking again the ask a card took off it, as it was (its memory of it goes: it asks it). Pure. */
export function withTakenAskBack(r: StatusReport): StatusReport {
  const taken = askTakenOf(r);
  if (!taken) return r;
  const { ask_taken: _taken, last_ask: _last, ...rest } = r as TakenReport;
  return { ...rest, ...taken.ask, state: 'needs' };
}
