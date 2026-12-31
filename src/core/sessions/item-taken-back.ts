/**
 * His answer to a decision letter or a Board choice, taken back before the task read it (his Delete of the queued row, a Stop that
 * hands it back to the composer): the letter or the choice asks him again, and its card with it, as it did.
 *
 * Kept as given, the answer would leave the card without its options and nothing asking, and
 * the task could close while it had never read a word. His answers to a thread's own question and to what a close left him come
 * back by org/thread-take-back.ts and hold-box.ts.
 *
 * One reading of the queue's own facts (person-row-guard.ts rowsHeTookBack), so a session that runs on another machine counts too:
 * the leader hears of its rows the same way.
 */
import { bus, EventNames } from '../event-bus.js';
import { rowsHeTookBack } from './person-row-guard.js';
import type { HeldKind } from '../org/held-marks.js';
import { heardTakenBack, saysGivenBack } from './given-back.js';
import { log } from '../../logging/index.js';

/** Rows he took back whose item did not say yet which row its answer went as: whoever writes that asks takenBackMeanwhile next. The newest ones. */
const early = new Set<string>();
const EARLY_MAX = 200;

const missed = (what: string, about: object) => (err: unknown): void => log.session.warn(`${what}: an answer he took back was not taken off it`, { ...about, error: err instanceof Error ? err.message : String(err) });

/** He took back what went as `rows` to `sessionId`: every letter and Board choice one of them answered asks him again. Never throws. */
export async function answersTakenBack(rows: readonly string[], sessionId?: string): Promise<void> {
  for (const back of Object.values(BACK)) await back(rows, sessionId);
}

/** How each kind of thing a card holds has its answer taken off it: a new kind says it here, or the type check refuses it. */
const BACK: Record<HeldKind, (rows: readonly string[], sessionId?: string) => Promise<void>> = {
  letter: (rows) => lettersTakenBack(rows),
  choice: async (rows, sessionId) => { if (sessionId) await choicesTakenBack(rows, sessionId).catch(missed('a Board choice', { sessionId, rows: rows.length })); },
};

/** The letters among them. Not `byHim`: the companion sends the words another way, so a closed task stays closed. Never throws. */
export async function lettersTakenBack(rows: readonly string[], byHim = true): Promise<void> {
  try {
    const { takeBackLetterTurns } = await import('../human-inbox/store.js');
    const { awaitsUserDecision, wordsSettle } = await import('../human-inbox/open-decision.js');
    for (const l of await takeBackLetterTurns(rows)) {
      for (const t of l.thread) {
        if (!t.delivery?.row) continue;
        early.delete(t.delivery.row);
        // Words to a letter that only a pick settles were a note beside it, no answer.
        if (byHim && rows.includes(t.delivery.row) && (wordsSettle(l) || l.picked.includes(t.delivery.row))) saysGivenBack(t.delivery.row, [{ kind: 'letter', id: l.id }]);
      }
      log.session.info('a letter\'s answer was taken back before the task read it, so the letter asks again', { letterId: l.id });
      // Its card is opened again on this event (human-inbox/letter-threads.ts), and an open page reads the letter again (useHumanInbox.ts).
      bus.emit('human-inbox:state', { letterId: l.id, field: 'read', value: !!l.read }, ['web-ui'], { source: 'human-inbox' });
      if (byHim && l.sender?.taskId && awaitsUserDecision(l)) await openAgain(l.sender.taskId, l.thread.at(-1)!.at);
    }
  } catch (err) { missed('a letter', { rows: rows.length })(err); }
}

async function choicesTakenBack(rows: readonly string[], sessionId: string): Promise<void> {
  const owner = (await import('../session-db.js')).sessionTaskAndEngineInStore(sessionId)?.taskId;
  if (!owner) return;
  const back = await (await import('../boards/board-items.js')).takeBackChoices(owner, rows);
  if (!back.length) return;
  for (const r of rows) early.delete(r);
  for (const c of back) for (const r of c.rows) saysGivenBack(r, [{ kind: 'choice', task: owner, id: c.id }]);
  log.session.info('a Board choice\'s answer was taken back before the task read it, so the choice asks again', { taskId: owner, choices: back.map((c) => c.id) });
  await (await import('../boards/choice-threads.js')).choicesAskAgain(owner, back);
  await openAgain(owner, Date.parse(back[0]!.at));
}

/** An item's answer was just recorded as sent in `row`: he may have taken it back while that was written. */
export async function takenBackMeanwhile(row: string, sessionId?: string): Promise<void> {
  if (early.delete(row)) await answersTakenBack([row], sessionId);
}

/** `taskId` closed on the answer of `at` he took back: it is open again, for a closed task shows him nothing. */
async function openAgain(taskId: string, at: number): Promise<void> {
  const { getTask, updateTask } = await import('../task-manager.js');
  const closed = Date.parse((await getTask(taskId).catch(() => null))?.completed_at ?? '');
  if (closed >= at) await updateTask(taskId, { phase: 'NEED_ACTION' }, { source: 'api', ifPhase: 'COMPLETE' });
}

/** Leader only (server.ts). */
export function startItemsTakenBack(): { stop: () => void } {
  const name = 'items-taken-back';
  bus.subscribe(name, (event) => {
    const rows = rowsHeTookBack(event);
    if (!rows.length) return;
    heardTakenBack(rows);
    for (const r of rows) early.add(r);
    for (const r of early) { if (early.size <= EARLY_MAX) break; early.delete(r); }
    void answersTakenBack(rows, (event.data as { sessionId?: string }).sessionId);
  }, { global: true, interest: [EventNames.SESSION_QUEUED_CANCELLED, EventNames.SESSION_QUEUE_LEFT] });
  return { stop: () => bus.unsubscribe(name) };
}
