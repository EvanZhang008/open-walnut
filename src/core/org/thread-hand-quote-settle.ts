/**
 * A quoted hand-off is settled after its sender's turn (experiment threads_hand_quoted,
 * thread-hand-quote.ts). The send only listed the task on the thread his quoted words are on and
 * marked it (OrgThread.handQuoted, kept in the thread's own record, so a restart keeps it; an older
 * version keeps it unread and never moves the thread by it). Each marked thread then goes on as if
 * the sender had named it (thread-handoff-run.ts handOne, the named path) when quoteSettleDecision
 * says the turn left it to the one task quoted to; otherwise it stays on the sender with its chips.
 * The marks are taken off under the lock first (takeHandQuoted), so a second turn end, a redelivered
 * send's settle or the pass below settles each once. When:
 *
 *  1. at the sender's turn end, once its reply's card lines are written (org/reply-card.ts
 *     turnEndedWith), a thread a line of the sender spoke for since the send (lines-spoken.ts: a
 *     state line, a merge line, a decision): the line is the sender's word on it;
 *  2. a thread no line spoke for waits for that turn's answered check (sessions/status-question.ts,
 *     after the turn's status answer is stored: org/thread-answered-check.ts checkTurnVerdict), which
 *     reads his quoted messages themselves, whatever their shape or turn, and it moves only on that
 *     verdict: the check read a quoted message beside the turn's reply and found no answer (a
 *     plain-words answer, or the thing done, makes the thread answered, and it stays). A thread none
 *     of whose quoted messages got a verdict (the check did not run, had no model, failed or timed
 *     out) stays listed (`stay: 'unjudged'`): no verdict, no move;
 *  3. a turn that never got either (a restart, a crash, no status answer stored, a sender that is no
 *     session any more): the thread follow pass (thread-follow.ts runThreadFollowPass) drops a mark
 *     older than QUOTE_SETTLE_AFTER_MS whose sender is not in a turn of its own (dropStaleQuoted): no
 *     check is on record for it, so it moves nothing, and the thread stays listed.
 *
 * A thread the sender decided to keep is kept there (OrgThread.quoteKept): it answered him, asked him,
 * or quoted him to several tasks. The follow rule does not take it to the lead of a task it lists
 * while that work stays where it was; a move (a named hand-off, a move by hand, a later quoted
 * hand-off that settles as one) clears it. A thread that stays for no decision of the sender's (no
 * verdict, or only an expired mark) is not kept: a follow, a named hand-off or his next message work
 * on it as before the feature (2026-12-04, review M1).
 *
 * A mark lives at most QUOTE_MARK_MAX_MS: an older one is dropped wherever it is read, with one log
 * row, and its thread stays listed. With the switch off nothing is read: a mark left from when it was
 * on stays as it is (unread) and nothing moves.
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import type { HandQuoteMark, OrgThread } from './threads-model.js';
import type { QuoteSettle, QuoteStay } from './thread-hand-quote.js';
import { AWAITING_MAX_MS, HAND_QUOTE_WINDOW_MS } from './thread-handoff.js';
import type { HandOffResult } from './thread-handoff-line.js';

/** A mark the turn-end hook left this long is settled by the follow pass (the hook runs within seconds of a turn end). */
export const QUOTE_SETTLE_AFTER_MS = HAND_QUOTE_WINDOW_MS;
/**
 * A mark's longest life: past it, it is dropped (one log row) and the thread stays listed. The window
 * his waiting words count in (AWAITING_MAX_MS, 12 h): a mark that old is no turn of the sender's any
 * more (a trip back to an older release, the switch off and on again).
 */
export const QUOTE_MARK_MAX_MS = AWAITING_MAX_MS;

/** The stays the sender decided (QuoteSettle): only these keep the thread on it (OrgThread.quoteKept). */
const KEPT: ReadonlySet<QuoteStay> = new Set(['answered', 'asks', 'several']);

/** The mark is past its longest life at `nowMs` (an unreadable time counts as past). */
const expired = (m: HandQuoteMark, nowMs: number): boolean => !(nowMs - Date.parse(m.at) <= QUOTE_MARK_MAX_MS);

/**
 * Settle the marks `pick` chooses on `taskId`'s threads (and any past its longest life). Returns how
 * many threads moved. `judged`: his messages a check reached a verdict on (TurnVerdict.messages);
 * given, a thread moves only when one of the messages its marks quote is among them (a message keeps
 * its id through a merge), else it stays `unjudged`. With the switch off it reads nothing and the
 * marks stay. Never throws.
 */
async function settle(taskId: string, pick: (t: OrgThread, m: HandQuoteMark) => boolean, nowMs = Date.now(), judged?: ReadonlySet<string>): Promise<number> {
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return 0;
    // The switch first: off, no thread file is read (the turn end of every task that keeps Threads comes here).
    const { handQuotedOn, quoteSettleDecision } = await import('./thread-hand-quote.js');
    if (!(await handQuotedOn())) return 0;
    const store = await import('./threads-store.js');
    const taken = await store.takeHandQuoted(taskId, (t, m) => expired(m, nowMs) || pick(t, m));
    if (!taken.length) return 0;
    const follow = await import('./thread-follow.js');
    const { handOne } = await import('./thread-handoff-run.js');
    const { orgTasks } = await import('./org-store.js');
    const { oneIdOn } = await import('./thread-one-id.js');
    const p = follow.orgPlaces(await orgTasks());
    const from = p.byId.get(taskId);
    if (!from) return 0;
    const oneId = await oneIdOn();
    let n = 0;
    // A thread the sender decided to keep (it answered, asked, or quoted several tasks) stays on this node:
    // the follow rule does not take it to the lead of a task it lists (OrgThread.quoteKept), until that
    // work moves on or a hand-off moves it. No verdict and an expired mark decide nothing: no keep.
    const keep = (t: OrgThread) => store.keepQuoted(taskId, t.id, { owners: follow.ownersKey(t.tasks, p), at: new Date(nowMs).toISOString() }).catch(() => {});
    for (const { thread, marks: all } of taken) {
      const old = all.filter((m) => expired(m, nowMs));
      // One row per thread whose mark aged out: it stays listed, nothing moves by it.
      if (old.length) {
        log.task.info('org threads: quoted hand-off mark expired', { taskId, thread: thread.id, quotedTo: [...new Set(old.map((m) => m.task))], byQuote: true });
      }
      const marks = all.filter((m) => !expired(m, nowMs));
      if (!marks.length) continue;
      const decided = quoteSettleDecision(thread, marks);
      // No verdict, no move: a thread no line spoke for goes on only once the check judged it.
      const unjudged = decided.move && !!judged && !marks.some((m) => m.messages.some((id) => judged.has(id)));
      const d: QuoteSettle = unjudged ? { move: false, stay: 'unjudged' } : decided;
      const target = d.move ? p.byId.get(d.task) : undefined;
      const out: HandOffResult = { moved: [], linked: [] };
      if (d.move && target) {
        const to = follow.handOffTo(from, target, p);
        const quoted = [...new Set(marks.flatMap((m) => m.messages))];
        await handOne({ from, target, p, to, writer: `task:${from.id}`, oneId, named: true, tellFrom: true, quoted }, thread, out);
        n += out.moved.length;
      }
      if (!d.move && KEPT.has(d.stay)) await keep(thread);
      // One row per thread settled: ids and the reason only, never his words.
      log.task.info('org threads: quoted hand-off settled', {
        taskId, thread: thread.id, quotedTo: [...new Set(marks.map((m) => m.task))], byQuote: true,
        ...(d.move ? { moved: out.moved.map((m) => m.to.task) } : { stay: d.stay }),
      });
    }
    return n;
  } catch (err) {
    log.task.warn('org threads: quoted hand-off not settled', { taskId, error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

/** The mark was made by this session (or by none it can name). */
const madeBy = (m: HandQuoteMark, sessionId: string): boolean => !m.sid || m.sid === sessionId;

/**
 * The turn of `sessionId` on `task` ended and its lines are written: settle what it marked on the
 * threads a line of the sender spoke for since the mark (by any id the thread had: a merge line names
 * the thread merged away too). The rest waits for the turn's answered check (settleQuotedAfterAnswers).
 */
export async function settleQuotedAtTurnEnd(task: Pick<Task, 'id'>, sessionId: string): Promise<number> {
  const { linesSpokenSince } = await import('./lines-spoken.js');
  const spoke = (t: OrgThread, m: HandQuoteMark): boolean => {
    const ids = linesSpokenSince(task.id, Date.parse(m.at));
    return ids.has(t.id) || (t.was ?? []).some((id) => ids.has(id));
  };
  return settle(task.id, (t, m) => madeBy(m, sessionId) && spoke(t, m));
}

/**
 * The answered check of the turn of `sessionId` that ended at `turnEndedMs` has run: settle every mark
 * that turn made. `judged`: his messages it reached a verdict on (TurnVerdict.messages); only a thread
 * with a quoted one among them may move, a plain-words answer it read now on the thread.
 */
export async function settleQuotedAfterAnswers(taskId: string, sessionId: string, turnEndedMs: number, judged: readonly string[]): Promise<number> {
  return settle(taskId, (_t, m) => madeBy(m, sessionId) && Date.parse(m.at) <= turnEndedMs, Date.now(), new Set(judged));
}

/**
 * The follow pass: drops every node's marks the turn end and the check left (older than
 * QUOTE_SETTLE_AFTER_MS, their sender in no turn of its own). No check is on record for them, so
 * nothing moves by it: each thread stays listed (`unjudged`). Switch off: none are read. Returns 0.
 */
export async function dropStaleQuoted(nowMs: number): Promise<number> {
  const { handQuotedOn } = await import('./thread-hand-quote.js');
  if (!(await handQuotedOn())) return 0;
  const store = await import('./threads-store.js');
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const inTurn = (m: HandQuoteMark): boolean => !!m.sid && sessionRunner.isTurnRunning(m.sid);
  const stale = (m: HandQuoteMark): boolean => expired(m, nowMs) || (nowMs - Date.parse(m.at) >= QUOTE_SETTLE_AFTER_MS && !inTurn(m));
  let n = 0;
  for (const node of await store.listThreadNodes()) {
    const file = await store.readThreads(node);
    if (!file.threads.some((t) => t.handQuoted?.some(stale))) continue;
    n += await settle(node, (_t, m) => stale(m), nowMs, new Set());
  }
  return n;
}
