/**
 * The server's brake on a noisy trigger: one whose fires its session keeps answering with the
 * agent-ack line alone, which means its check fires on things that need nothing.
 *
 * 2026-12-17, the Walnut VP's overnight reflection: 337 fires in 12 hours, about 70 of them answered
 * with the ack line alone. A check that only listed new cells woke its session 21 times, 18 of them
 * for nothing (the session ran the same analysis and found every cell fine); another fired 23 times
 * while the Mac it waited for stayed busy. The walnut-trigger skill now says to judge in the check
 * ("Fire only on a finding"); this is the brake behind it, for checks written before that or without it:
 *   1. Each fire's queue row is noted with its trigger (noteFireRow, from trigger-events.ts: the
 *      row's id is the fire's message id).
 *   2. A turn whose every line was one trigger's fire rows (`session:user-line`), ended at
 *      `session:result`, records on that fire's History row how it ended: `ack` for the agent-ack line
 *      alone (ack-on-person.ts isAckOnly, the one reader of that), `words` for anything more
 *      (cron/trigger-fire-answer.ts). A turn that took anything else as well records nothing.
 *   3. The next fire of that trigger counts its newest answered fires (ackStreak): at
 *      ACK_STREAK_LINE in a row, at twice that, then every 12th fire while it lasts, its message carries one
 *      (with the experiment trigger_ack_streak_note on)
 *      more line (ackStreakNote) asking the session to move what it ran to judge into the check, or
 *      to delete the trigger. The count also shows on trigger_list (`ackStreak`), where a lead sees it.
 * Rows and turns are kept in memory (bounded): a restart between a fire and its turn's end loses that
 * one answer, never the count, which lives in the fire log. Leader only, where fires are delivered.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { log } from '../../logging/index.js';
export { ACK_STREAK_LINE, ackStreak, ackStreakDue, ackStreakNote } from './trigger-ack-streak.js';

/** A fire's queue row: its trigger and the fire the History row names (its lowest seq). */
interface FireRow { jobId: string; epoch?: string; seq: number }
const MAX_ROWS = 2_000;
const fireRows = new Map<string, FireRow>();

/** A fire's message `messageId` went to a session queue (trigger-events.ts). Never throws. */
export function noteFireRow(messageId: string, jobId: string, epoch: string | undefined, seqs: readonly number[]): void {
  if (!messageId || !jobId || !seqs.length) return;
  fireRows.delete(messageId);
  fireRows.set(messageId, { jobId, ...(epoch ? { epoch } : {}), seq: Math.min(...seqs) });
  if (fireRows.size > MAX_ROWS) fireRows.delete(fireRows.keys().next().value!);
}

/** What one session's turn took so far: one trigger's fire, or `mixed` once anything else came too. */
type TurnTook = FireRow | 'mixed';
const MAX_SESSIONS = 500;
const turns = new Map<string, TurnTook>();

function noteLine(sessionId: string, rowIds: readonly string[] | undefined): void {
  const prev = turns.get(sessionId);
  let took: TurnTook | undefined = prev;
  for (const id of rowIds?.length ? rowIds : ['']) {
    const row = fireRows.get(id);
    if (!row || (took && took !== 'mixed' && took.jobId !== row.jobId)) { took = 'mixed'; break; }
    if (!took) took = row;
  }
  // A turn that took other lines first is kept as mixed too: a fire it takes later is not its only line.
  turns.delete(sessionId);
  turns.set(sessionId, took!);
  if (turns.size > MAX_SESSIONS) turns.delete(turns.keys().next().value!);
}

/** The wait before the one more try for a fire whose row was not written yet. */
const RETRY_MS = 3_000;

/** One bus event. Exported for tests; the promise settles once its work is done. */
export async function onTriggerAnswerEvent(event: BusEvent): Promise<void> {
  if (event.late) return;
  if (event.name === EventNames.SESSION_USER_LINE) {
    const d = eventData<'session:user-line'>(event);
    if (d.sessionId) noteLine(d.sessionId, d.rowIds);
    return;
  }
  if (event.name === EventNames.SESSION_DELETED) {
    for (const sid of eventData<'session:deleted'>(event).sessionIds ?? []) turns.delete(sid);
    return;
  }
  if (event.name !== EventNames.SESSION_RESULT) return;
  const d = eventData<'session:result'>(event);
  if (!d.sessionId || !turns.has(d.sessionId)) return;
  // Not the turn's end yet: its team or a background command still runs.
  if (d.teamActive || d.backgroundActive) return;
  const took = turns.get(d.sessionId)!;
  turns.delete(d.sessionId);
  if (took === 'mixed' || d.isError || d.interrupted || d.processDied) return;
  const { isAckOnly } = await import('../sessions/ack-on-person.js');
  const answer = isAckOnly(d.result) ? 'ack' : 'words';
  try {
    const { getCronService } = await import('../../web/routes/cron.js');
    const service = getCronService();
    let recorded = await service?.recordFireAnswer(took.jobId, took, answer);
    // A turn that ended within moments of its delivery may come before the fire's own row is written
    // (the delivery runs outside the store's lock, its row is appended after it): one more try.
    if (recorded === false) {
      await new Promise((r) => setTimeout(r, RETRY_MS).unref?.());
      recorded = await service?.recordFireAnswer(took.jobId, took, answer);
    }
    log.cron.info('trigger fire answered', { jobId: took.jobId, seq: took.seq, sessionId: d.sessionId, answer, recorded: recorded === true });
  } catch (err) {
    log.cron.warn('trigger fire answer not recorded', { jobId: took.jobId, error: err instanceof Error ? err.message : String(err) });
  }
}

const SUBSCRIBER = 'trigger-answers';

export function startTriggerAnswerWatch(): { stop: () => void } {
  bus.subscribe(SUBSCRIBER, (event) => { void onTriggerAnswerEvent(event); }, {
    global: true,
    interest: [EventNames.SESSION_USER_LINE, EventNames.SESSION_RESULT, EventNames.SESSION_DELETED],
  });
  return { stop: () => bus.unsubscribe(SUBSCRIBER) };
}

/** Test seam. */
export function _clearTriggerAnswersForTest(): void { fireRows.clear(); turns.clear(); }
