/**
 * The questions a task's report keeps beside the one it asks (`ask_taken`), read: each as it was asked, with the card that
 * took it or asks it, the newest whole and the one before it inside its ask, and so on down (ask-taken-report.ts writes them).
 * THE one reader of that chain, with no limit of depth: a question it stopped short of would be asked nowhere, with no word. Pure.
 */
import type { StatusReport } from '../user-status.js';

/**
 * The task's own ask a needs card took off its report (askNowOnThread, askOnNeedsThread), kept on
 * that report (`ask_taken`) so it is asked again, word for word, if the card stops asking without
 * his answer (ask-taken.ts). A newer report carries it over (withTakenCarried) unless it asks that
 * decision itself. An older version keeps the field unread when it writes no report of its own.
 */
export interface AskTaken {
  /** The card that took it. */
  thread: string;
  /** When it took it. */
  at: string;
  /** The report's own ask as it was: its ask fields (ASK_FIELDS), stamped; in a chain, the one taken before it as `ask_taken`. */
  ask: Partial<StatusReport>;
  /**
   * When the report it was taken from asked it (that report's time): his word since then answers it,
   * whichever newer report carries it now. Absent in data the first build wrote: the report's own time.
   */
  asked_at?: string;
  /**
   * When the task first asked another decision after this one (a later take's asked_at, or a report
   * that said itself it asks another one): his input to the session from then on answers that one,
   * not this. Absent: none asked since. An older build keeps it unread.
   */
  next_at?: string;
  /** It waits beside the report's own question (ask-beside-ask.ts), on a card of its own or on none (`thread` empty): no card took it. An older build keeps it unread. */
  beside?: true;
  /** The task had left it to that card on another task, which came to it since (sessions/pointer-follows.ts): the pointer it had, which goes on with the card when that leaves again. An older build keeps it unread. */
  left?: StatusReport['decision_owner'];
}
const validTaken = (t: unknown): t is AskTaken => {
  const x = t as AskTaken | null;
  return !!x && typeof x === 'object' && typeof x.thread === 'string' && typeof x.at === 'string' && !!x.ask && typeof x.ask === 'object' && typeof x.ask.ask === 'string' && !!x.ask.ask.trim();
};
/** A time the chain can be ordered by. */
export const okTime = (s: string | undefined): s is string => !!s && Number.isFinite(Date.parse(s));

/** The newest ask a card took off this report (its `ask_taken`, as stored), or null. Pure. */
export function askTakenOf(r: StatusReport | null | undefined): AskTaken | null {
  const t = (r as { ask_taken?: unknown } | null | undefined)?.ask_taken;
  return validTaken(t) ? t : null;
}

/**
 * Every ask a card took off this report, oldest first, each on its own (its ask without the one
 * before it) and with when it was asked (the report's own time in data the first build wrote). A
 * broken link ends the chain. Pure.
 */
export function takenAsksOf(r: StatusReport | null | undefined): AskTaken[] {
  const out: AskTaken[] = [];
  let t: unknown = (r as { ask_taken?: unknown } | null | undefined)?.ask_taken;
  while (validTaken(t)) {
    const { ask_taken, ...ask } = t.ask as Partial<StatusReport> & { ask_taken?: unknown };
    out.push({ ...t, ask, asked_at: okTime(t.asked_at) ? t.asked_at : r!.at });
    t = ask_taken;
  }
  return out.reverse();
}
