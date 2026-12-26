/**
 * An ask a session wrote itself (task_report_set) outlives its turns' own reports.
 *
 * 2026-11-23 and 11-24: a task put the full English message the user was to approve into its ask's
 * detail (ask_more) with task_report_set and read it back; at the turn's end Walnut stored the
 * turn's status answer over it, a Chinese summary, so the card asked him to approve words that were
 * not the message. The session's own write is the deliberate one: report-set marks it
 * (`ask_by_self`), and every report a turn end stores (saveStatusAnswer, status-question.ts, for the
 * status question, the summary with status lines and a watch's mid-turn ask) keeps its ask while
 * the answer still asks and names no other decision. An answer that stops asking, or says the ask
 * is another decision (FOR_USER_ASK_ID: new, or another id), replaces it, and the mark goes with it.
 *
 * Once he wrote in the task after the report that showed him the ask, a turn end that asks nothing
 * is no longer that ask (2026-11-26, replaying one of his cases: he answered the ask, the session
 * replied and ended its turn "needs you" only for him to read the reply, with no ask and no
 * decision named; the answered question came back on his card, options and all, three runs in
 * three). It is kept then only when the answer asks something in words. "Since it was shown" is
 * read from when the decision began being asked (`ask_since`, which report-set stamps and every
 * kept report carries), never the stored report's own time: that one moves to each turn-end answer,
 * so an answer he gave before the writing turn's status was stored, or before a watch's mid-turn
 * answer, read as written before the ask (review 2026-11-26).
 *
 * Inside the turn that wrote it, the own write of any state is the turn's report, as written
 * (2026-12-09, twice: a task set waiting with task_report_set, and the status answer of that turn
 * stored a needs ask it read from a reminder in the turn's chat, so the card asked the user a
 * question the task had decided was no ask). Its words, state and ask stay; the answer adds only
 * where the work stands now (`now`, which a write never gives) and the turn-end stamps, and its
 * thread lines still go to the threads. To change it within the turn the session writes again; the
 * next turn's answer replaces it (needs: under keepOwnAskWrite above). The turn is the answer's
 * bound (org/reply-card-op.ts answerBound): a write after the turn before it ended. A write hours
 * old is over all the same (OWN_WRITE_STANDS_MS): a turn whose background work never stopped lasted
 * a day, and its answer kept the write's words with a new time (2026-12-25). No bound known
 * (a session's first turn): the write stands, as a thread op does.
 *
 * Naming a card of another task as the place that already asks him that decision (FOR_USER_ASK_SAME) is
 * the one word of the answer that moves its own ask too: it then waits on that card, as it wrote it
 * (cardForOwnAsk; before 2026-12-26 it had no effect, and he had both).
 */
import type { StatusReport } from '../user-status.js';
import { readDeclared } from '../ask-decision.js';
import type { TurnBound } from '../org/reply-card-op.js';
import { THREAD_ID_RE, threadIdNow } from '../org/threads-model.js';
import { askKey } from '../same-ask.js';

/** A turn end asked again for the same turn reads it within this of the first (report-phase.ts turnAnsweredPerson). */
const SAME_TURN_MS = 5_000;
/** An own write older than this no longer speaks for the turn: the work has moved since. */
export const OWN_WRITE_STANDS_MS = 2 * 3_600_000;

/**
 * Whether the stored report is the session's own write (task_report_set) in the turn `bound` covers,
 * the turn that ended at `endedMs`. Besides the bound, the write is either not yet answered by a turn
 * end (its turn_ended_at is still its own time, which a mid-turn watch answer keeps), or answered for
 * this same turn (a re-ask): a bound read too wide (a reconcile's end a moment before the hook's, a
 * restart that lost the turn ends) never keeps a write past the turn it was written in (review
 * 2026-12-10). Pure.
 */
export function ownWriteOfTurn(prev: StatusReport | null | undefined, sessionId: string, bound: TurnBound, endedMs: number): prev is StatusReport {
  const wrote = Date.parse(prev?.own_write_at ?? '');
  if (!prev || !Number.isFinite(wrote) || prev.session_id !== sessionId) return false;
  if (endedMs - wrote >= OWN_WRITE_STANDS_MS) return false;
  const since = Date.parse(bound.since ?? '');
  if (Number.isFinite(since) && wrote <= since) return false;
  const answeredFor = Date.parse(prev.turn_ended_at ?? '');
  return !Number.isFinite(answeredFor) || answeredFor === wrote || Math.abs(answeredFor - endedMs) <= SAME_TURN_MS;
}

/** The turn-end answer stored as the turn's own write: the write as written, with the answer's `now` and time. Pure. */
export function keepOwnTurnWrite(own: StatusReport, answer: StatusReport): StatusReport {
  return { ...own, ...(answer.now ? { now: answer.now } : {}), at: answer.at };
}

/** The fields that make the ask: its words, how he answers, its detail, its kind, its decision, the mark, its card's read. */
export const OWN_ASK_FIELDS = [
  'ask', 'ask_kind', 'ask_options', 'ask_more', 'ask_own', 'kindless_ask',
  'ask_id', 'ask_new', 'same_as', 'ask_distinct', 'decision_owner', 'ask_by_self', 'ask_read',
] as const satisfies ReadonlyArray<keyof StatusReport>;

/** Whether the answer says its ask is another decision than the stored one. */
function namesAnotherDecision(report: StatusReport, prev: StatusReport): boolean {
  const said = readDeclared(report.ask_id, report.ask_new);
  return !!said.isNew || (!!said.id && said.id !== prev.ask_id);
}

/** Whether a person wrote in the task after the ask was first shown to him (ask_since; an older record: its report's time). */
function wroteSince(personWroteAt: string | undefined, prev: StatusReport): boolean {
  const wrote = Date.parse(personWroteAt ?? '');
  const shown = Date.parse(prev.ask_since ?? prev.at ?? '');
  return Number.isFinite(wrote) && Number.isFinite(shown) && wrote > shown;
}

/** Whether the answer asks him something in words (a status answer reads a decision's id only beside an ask: readStatusReport). */
function asksItStill(report: StatusReport): boolean {
  return report.kindless_ask === true || !!report.ask?.trim();
}

/**
 * The turn-end report, with the ask the session wrote itself kept while it still asks it. Pure.
 * `personWroteAt`: when a person last sent the session a message (SessionRecord.humanInputAt).
 */
export function keepOwnAskWrite(report: StatusReport, prev: StatusReport | null | undefined, sessionId: string, personWroteAt?: string): StatusReport {
  // Still asking: a needs line, or one Walnut turned into a report to its lead for naming no kind
  // (readStatusReport's kindless_ask), which the session's own ask did name.
  const stillAsks = report.state === 'needs' || report.kindless_ask === true;
  if (!stillAsks || !prev?.ask_by_self || prev.state !== 'needs' || !prev.ask || prev.session_id !== sessionId) return report;
  if (namesAnotherDecision(report, prev)) return report;
  // He wrote since the ask was shown, and this turn end asks nothing: his reply is for reading, the ask is over.
  if (wroteSince(personWroteAt, prev) && !asksItStill(report)) return report;
  const { waiting_kind: _kind, waiting_on: _on, ...rest } = report;
  const kept: StatusReport = report.state === 'needs' ? { ...report } : { ...rest, state: 'needs' };
  for (const f of OWN_ASK_FIELDS) delete kept[f];
  for (const f of OWN_ASK_FIELDS) if (prev[f] !== undefined) (kept as unknown as Record<string, unknown>)[f] = prev[f];
  return kept;
}

/**
 * The card of another task that `answer` names for `own`, the ask the session wrote itself as a turn end
 * stores it. Only when the answer asks that very ask, in its words or by its decision's id: one that names
 * the card for something else it asks says nothing of this one, which would leave him unread. Never a card
 * of its own (org/own-card-asks.ts) nor over a place it points at already. Whether the card asks him now is
 * the binding's to say (decision-owner.ts bindDecisionOwnerNow).
 */
export async function cardForOwnAsk(taskId: string, own: StatusReport, answer: StatusReport): Promise<string | undefined> {
  const card = answer.same_as?.toLowerCase();
  if (!card || !THREAD_ID_RE.test(card) || !own.ask_by_self || own.state !== 'needs' || !own.ask || own.same_as) return undefined;
  const said = readDeclared(answer.ask_id, answer.ask_new);
  if (said.isNew || (said.id ? said.id !== own.ask_id : askKey(answer.ask) !== askKey(own.ask))) return undefined;
  const { readThreads } = await import('../org/threads-store.js');
  const mine = await readThreads(taskId).catch(() => null);
  return !mine || mine.threads.some((t) => t.id === threadIdNow(mine, card)) ? undefined : card;
}
