/**
 * An ask a session wrote itself (task_report_set) outlives its turns' own reports.
 *
 * An ask's detail (ask_more) can hold the exact text to approve, written with task_report_set. A
 * turn-end status answer stored over it would replace that text with a summary, and the card would
 * ask for approval of words that are not the text. The session's own write is the deliberate one: report-set marks it
 * (`ask_by_self`), and every report a turn end stores (saveStatusAnswer, status-question.ts, for the
 * status question, the summary with status lines and a watch's mid-turn ask) keeps its ask while
 * the answer still asks it: by its id, in its very words, or in no words. One that asks another decision
 * (FOR_USER_ASK_ID: new or another id, or other words with no id) is stored as said, and this one waits beside it (org/ask-beside-ask.ts). One that stops asking ends
 * no unanswered question, whoever wrote it: that is open-ask-kept.ts, run after this.
 *
 * Once a person wrote in the task after the report that showed the ask, a turn end that asks nothing
 * is no longer that ask: a turn can end "needs you" only to have its reply read, with no ask and no
 * decision named, and keeping the ask would put an answered question back on the card, options and
 * all. It is kept then only when the answer asks something in words. "Since it was shown" is
 * read from when the decision began being asked (`ask_since`, which report-set stamps and every
 * kept report carries), never the stored report's own time: that one moves to each turn-end answer,
 * so a person's answer given before the writing turn's status was stored, or before a watch's
 * mid-turn answer, would read as written before the ask.
 *
 * Inside the turn that wrote it, the own write of any state is the turn's report, as written: a
 * status answer can take a reminder in the turn's chat for a needs ask, and stored over a waiting
 * state set with task_report_set it would show a question the task had decided was no ask. Its
 * words, state and ask stay; the answer adds only
 * where the work stands now (`now`, which a write never gives) and the turn-end stamps, and its
 * thread lines still go to the threads. To change it within the turn the session writes again; the
 * next turn's answer replaces it (needs: under keepOwnAskWrite above). The turn is the answer's
 * bound (org/reply-card-op.ts answerBound): a write after the turn before it ended. A write hours
 * old is over all the same (OWN_WRITE_STANDS_MS): background work can hold a turn open very long,
 * and its answer would keep outdated words with a new time. No bound known
 * (a session's first turn): the write stands, as a thread op does.
 *
 * Naming a card of another task, an open letter or a place it follows as the one that already asks that decision (FOR_USER_ASK_SAME) is
 * the one word of the answer that moves its own ask too, and only when the answer says by its id that this is the
 * ask it means: it then waits there, as it wrote it (cardForOwnAsk), so the same decision is not asked twice.
 * With no id the place may be meant for another question of that turn, and moving the ask would take an
 * unanswered question off the user's list. A card named by mistake is taken back
 * the same way: an answer that still asks the ask and says it is another decision than every one it was
 * told of (FOR_USER_ASK_SAME: different) puts it before the user again (keepOwnAskWrite).
 */
import type { StatusReport } from '../user-status.js';
import { readDeclared } from '../ask-decision.js';
import { askedInWords } from '../same-ask.js';
import type { TurnBound } from '../org/reply-card-op.js';
// From the types, never the model: every `walnut` command carries this file (src/cli-fast.ts), and the model brings the store.
import { THREAD_ID_RE } from '../org/thread-types.js';

/** A turn end asked again for the same turn reads it within this of the first (report-phase.ts turnAnsweredPerson). */
const SAME_TURN_MS = 5_000;
/** An own write older than this no longer speaks for the turn: the work has moved since. */
export const OWN_WRITE_STANDS_MS = 2 * 3_600_000;

/**
 * Whether the stored report is the session's own write (task_report_set) in the turn `bound` covers,
 * the turn that ended at `endedMs`. Besides the bound, the write is either not yet answered by a turn
 * end (its turn_ended_at is still its own time, which a mid-turn watch answer keeps), or answered for
 * this same turn (a re-ask): a bound read too wide (a reconcile's end a moment before the hook's, a
 * restart that lost the turn ends) never keeps a write past the turn it was written in. Pure.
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

/** The fields that make the ask: its words, how it is answered, its detail, its kind, its decision, the mark. */
export const OWN_ASK_FIELDS = [
  'ask', 'ask_kind', 'ask_options', 'ask_more', 'ask_own', 'kindless_ask',
  'ask_id', 'ask_new', 'same_as', 'ask_distinct', 'decision_owner', 'ask_by_self',
] as const satisfies ReadonlyArray<keyof StatusReport>;

/** Whether the answer asks another decision than the stored one: it says so, or it asks in other words and says no id. */
function asksAnother(report: StatusReport, prev: StatusReport): boolean {
  const said = readDeclared(report.ask_id, report.ask_new);
  return !!said.isNew || (said.id ? said.id !== prev.ask_id : !!report.ask?.trim() && !askedInWords(report.ask, prev.ask));
}

/** Whether the answer names the stored ask by its id: the one way it says which question it means. */
function namesDecision(report: StatusReport, prev: StatusReport): boolean {
  const said = readDeclared(report.ask_id, report.ask_new);
  return !!said.id && said.id.toLowerCase() === prev.ask_id?.toLowerCase();
}

/** Whether a person wrote in the task after the ask was first shown (ask_since; an older record: its report's time). */
function wroteSince(personWroteAt: string | undefined, prev: StatusReport): boolean {
  const wrote = Date.parse(personWroteAt ?? '');
  const shown = Date.parse(prev.ask_since ?? prev.at ?? '');
  return Number.isFinite(wrote) && Number.isFinite(shown) && wrote > shown;
}

/** Whether the answer asks something in words (a status answer reads a decision's id only beside an ask: readStatusReport). */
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
  if (asksAnother(report, prev)) return report;
  // A person wrote since the ask was shown, and this turn end asks nothing: the reply is for reading, the ask is over.
  if (wroteSince(personWroteAt, prev) && !asksItStill(report)) return report;
  const { waiting_kind: _kind, waiting_on: _on, ...rest } = report;
  const kept: StatusReport = report.state === 'needs' ? { ...report } : { ...rest, state: 'needs' };
  for (const f of OWN_ASK_FIELDS) delete kept[f];
  for (const f of OWN_ASK_FIELDS) if (prev[f] !== undefined) (kept as unknown as Record<string, unknown>)[f] = prev[f];
  // "Different" of every ask it is told of: the place it was pointed at is none of them, so the ask is the user's again.
  if (report.ask_distinct) {
    delete kept.same_as;
    delete kept.decision_owner;
    kept.ask_distinct = true;
  }
  return kept;
}

/**
 * The card of another task that `answer` names for `own`, the ask the session wrote itself as a turn end
 * stores it; or, where the caller says so (`other`), the letter (letter-pointer.ts) or the followed place (standing-pointer.ts)
 * it names. Only an answer that names that ask by its id (FOR_USER_ASK_ID) says the place is for it: with none, or
 * another, it may be for a question of this turn, and an answer there would end one that was never answered. The
 * wordings are never compared, the place's or its own. Never a card of its own (org/thread-report-ask.ts askOnNeedsThread) nor over a place it waits at
 * already. `unused`: the place is not taken, and the line that tells the session which question stays where it is. Whether the place asks
 * the user now is the binding's to say (decision-owner.ts bindDecisionOwnerNow).
 */
export async function cardForOwnAsk(taskId: string, own: StatusReport, answer: StatusReport, other?: 'letter' | 'place'): Promise<{ card?: string; unused?: string }> {
  const card = answer.same_as?.toLowerCase();
  const kind = card && THREAD_ID_RE.test(card) ? 'card' : other;
  if (!card || !kind || !own.ask_by_self || own.state !== 'needs' || !own.ask) return {};
  if (kind === 'card' && await (await import('../ask-repeat.js')).isOwnCard(taskId, card) !== false) return {};
  const mine = `your question "${own.ask.replace(/\s+/g, ' ').trim().slice(0, 160)}"${own.ask_id ? ` (${own.ask_id})` : ''}`;
  const unused = (stays: string): { unused: string } => ({ unused: `- The ${kind} ${card} you named was not used for ${mine}, which ${stays} If that ${kind} asks this same decision, send it again with same_as "${card}" (task_report_set).` });
  if (own.same_as) {
    const at = own.decision_owner;
    if (kind !== 'card' || !at?.thread || at.apart || at.told_at) return {};
    const [{ readThreads }, { pointsAtCard }] = await Promise.all([import('../org/threads-store.js'), import('../org/card-pointer.js')]);
    const rows = (await readThreads(at.taskId).catch(() => null))?.threads;
    return !rows || pointsAtCard(at, at.taskId, card, rows) ? {} : unused(`waits on the card ${at.thread} you named before.`);
  }
  return namesDecision(answer, own) ? { card } : unused('stays before him: your answer did not name its id.');
}
