/**
 * A question to the user kept on a report whose turn did not ask it (open-ask-kept.ts, ask-taken-report.ts withTakenAskBack),
 * and what that turn itself said of the work, in one field beside it (`turn_said`). Two facts, two readers:
 *  - his Needs you, and whatever settles the question, read the report as it stands (`state`, `ask`);
 *  - whoever asks what the task just told its lead, or where its work stands, reads workReportOf, or the status made of it
 *    (user-status.ts workStatusOf).
 * One field for both hid the second (2026-12-26, live for hours: a task with a question open to him that was done, or waited
 * on its lead, read Needs you, and its lead was never told). tests/core/turn-said-readers-guard.test.ts lists every reader.
 */
import type { StatusReport, TurnSaid } from './user-status.js';
import type { AskFields } from './ask-decision.js';
import { askedInWords } from './same-ask.js';
import { OWN_ASK_FIELDS } from './sessions/own-ask-write.js';

/** Every field that makes a report's ask: the ones a session may write itself, and what stamping adds (ask-decision.ts, user-spoke.ts). */
export const ASK_FIELDS = [...OWN_ASK_FIELDS, 'ask_also', 'ask_apart', 'ask_rev', 'ask_said', 'ask_since', 'ask_heard', 'ask_legacy_key'] as const satisfies ReadonlyArray<keyof AskFields>;
/** The question's fields of the report `r`, as they are, for one asked again later. Pure. */
export const askFieldsOf = (r: StatusReport): AskFields => Object.fromEntries(ASK_FIELDS.flatMap((f) => (r[f] === undefined ? [] : [[f, r[f]]])));

/**
 * `said` (a report that asks nothing itself) with the question `asked` beside it: that question's fields as they were, and
 * what the turn said in `turn_said`. What it waits on stays in his view as the start of `next`, except the question's own
 * words, or words for its lead. Pure.
 */
export function besideQuestion(said: StatusReport, asked: Partial<StatusReport>): StatusReport {
  const { state, waiting_kind, waiting_on, kindless_ask, turn_said: was, next, ...rest } = said;
  const turn_said: TurnSaid | undefined = was ?? (!state || (state === 'needs' && !kindless_ask) ? undefined : {
    state, ...(waiting_kind ? { waiting_kind } : {}), ...(waiting_on ? { waiting_on } : {}), ...(kindless_ask ? { kindless_ask } : {}), ...(next ? { next } : {}),
  });
  const shows = !!waiting_on?.trim() && !kindless_ask && waiting_kind !== 'lead' && !askedInWords(waiting_on, asked.ask);
  const nextNow = [shows ? waiting_on : '', next].filter((x) => x?.trim()).join('; ');
  const out = { ...rest, state: 'needs', ...(nextNow ? { next: nextNow } : {}), ...(turn_said ? { turn_said } : {}) } as StatusReport;
  for (const f of ASK_FIELDS) if (asked[f] !== undefined) (out as unknown as Record<string, unknown>)[f] = asked[f];
  return out;
}

/** The report as its turn said it: with no question kept from an earlier one. A report that holds none is its own word. Pure. */
export function workReportOf<R extends StatusReport | null | undefined>(report: R): R {
  if (!report?.turn_said) return report;
  const { turn_said, next: _next, ...rest } = report;
  for (const f of ASK_FIELDS) delete (rest as Partial<StatusReport>)[f];
  return { ...rest, ...turn_said } as R;
}
