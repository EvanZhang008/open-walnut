/**
 * A reply's card lines, read before its turn ends, so a wrong or missing line is sent back and fixed
 * in the same turn. The session's Stop hook hands Walnut the shape of the reply's last lines with
 * its card lines whole (providers/stop-unanswered-hook.ts LAST_LINES_SCRIPT; never the user's words),
 * and Walnut answers block for two things only, since each further check over an agent's words can
 * hold a turn that is otherwise done:
 *  - `unread`: a card line cannot be read: its tag or a quote is broken, it names no thread, or it asks him with no question. What else is wrong in one
 *    is left out of it and told once after the turn (lib/card-tag.ts CardRead `left`), for a line sent back came with its words said twice;
 *  - `missing`: a message of his that this turn read was filed under an open thread of the task, and the
 *    reply holds no card line for that thread (no message of the turn since
 *    his message reached it does, turnLinesSoFar, reachedTurn), nor did this session write that thread
 *    since (wroteSince).
 * It writes nothing: the lines it read are kept for the turn's end (reply-card-held.ts), which writes
 * them, refuses what the store refuses, and tells the session of a line it did not write
 * (reply-card-told.ts), so a send-back's second reply, which holds only the lines asked for, loses none
 * of the first one's. When the turn is sent on, its decisions are stored at once from the reply he
 * already reads (`waits`, reply-held-decision.ts), so he can answer while it goes on.
 *
 * Once per turn (the hook says nothing on a stop it caused: `stop_hook_active`), and each thing is
 * named at most MAX_CARD_NUDGES times, so a session that cannot fix a line is not held again for it.
 * A session with no Stop hook, or spawned before the hook sent the last lines, is never held: its
 * threads without a line are asked by the status question, as before. Never throws.
 *
 * What goes back is answered with card lines alone (a session sent back about its threads
 * wrote him a closing chat message about them), so the reason ends by asking for the lines and no other
 * words (cardStopEnd). This is the only check of the Stop hook that asks a session that writes card
 * lines about its threads; tests/core/org/stop-checks-guard.test.ts lists every check and every text.
 */
import { owesNoLine } from './thread-agent-files.js';
import { CARD_TAG_NAME, cardTagLine, CARD_TAG_FORM, type CardTag } from '../../lib/card-tag.js';
import { readTurnBlocks } from '../../lib/card-turn-blocks.js';
import { NO_TURN_WINDOW, turnWindowOf, type TurnWindow } from '../session-hooks/turn-window.js';
import { cameAfter, reachedTurn, wroteSince } from './reply-turn-reached.js';
import { keepsThreads } from './keeps-threads.js';
import { log } from '../../logging/index.js';
import { holdCards, noteStopCheck, readBefore, replyTurnOf, type ReadMarkRecord } from './reply-card.js';
import type { Task } from '../types.js';
import { queuedLines, queuedUnread } from './reply-queued.js';
import { cardsNow, lineSlot, turnLinesNow, notOpenReason } from './reply-card-decision.js';
import { namedLinesNow } from './reply-card-named.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { cardReadNow } from './card-read-now.js';
import { reactedOwed, reactsOnly } from './message-reactions.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { lastEndRead, lastTurnEnd, recordedEndBefore } from '../sessions/turn-ends.js';
import { namingThreads, threadIdsIn } from './threads-named.js';
import { noteStopSent } from './reply-card-again.js';

export const MAX_CARD_NUDGES = 2;
/** A message of his older than this is not this turn's: its thread is the status question's to ask. */
const OWED_MS = 6 * 3600_000;
/** The hook waits five seconds for all its checks: this one gives up well before. */
const CHECK_MS = 3000;
/** Send-backs per task and thing, in memory: a restart may send one again, once per process. */
const nudged = new Map<string, number>();
/** How many of the reply's last lines the Stop hook's shape holds (providers/stop-unanswered-hook.ts LAST_LINES_AWK). */
const SHAPE_LINES = 16;

/** For tests. */
export function resetCardNudges(): void { nudged.clear(); }

export interface CardStop {
  /** What to send back, or null when every line is in order. */
  reason: string | null;
  /** The threads the reason names. */
  threads: string[];
  /** The decision lines in order, but those only the turn's end can write, with their task and when the turn before this one ended: stored at once when the turn is sent on (reply-held-decision.ts). */
  waits?: { taskId: string; cards: CardTag[]; prevEndedAt?: string };
}

/**
 * His newest message on `t` that this session read and has not answered yet (the turn that is ending
 * answers it). `readBefore`: one filed up to then was read by a turn that has ended (reply-card.ts
 * readBefore, which a restart does not empty), so it is not this turn's, with or without its answer
 * kept under it. `unread`: his lines still in the session's queue (reply-queued.ts), which this
 * turn never read: a later turn's to answer. Pure.
 */
export function owedMessage(t: OrgThread, sid: string, nowMs: number, readBefore?: string, unread?: (m: ThreadMessage) => boolean): ThreadMessage | null {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.answer || m.via === 'letter' || m.sid !== sid || nowMs - Date.parse(m.at) > OWED_MS || unread?.(m)) continue;
    if (readBefore && m.at <= readBefore) continue;
    // A reply from a card above that has not reached this session yet.
    if (m.delivery && m.delivery.state !== 'delivered') continue;
    return m;
  }
  return null;
}

/**
 * Where the turn owed a line starts (decision B): the turn's own start (reply-turn-read.ts replyTurnOf:
 * the memory, else the session record's read mark, so a restart does not
 * owe a line for an earlier turn's message), else what readBefore knows (the stored report's turn end).
 */
export function owedFrom(sid: string, task: Pick<Task, 'status_report'>, nowMs: number, rec?: ReadMarkRecord | null): string | undefined {
  return replyTurnOf(sid, nowMs, rec).after ?? readBefore(sid, task.status_report);
}

const windowLost = (sid: string, err: unknown) => log.task.warn('reply card lines: the turn\'s earlier messages could not be read, the reply\'s last lines alone are', { sessionId: sid, error: errorText(err) });

/** The dispatcher's window of the turn, read at once (review step 2b r1, minor 3): a check that outlives the hook's wait never reads the next turn's. Never throws. */
function windowNow(sid: string): TurnWindow {
  try { return turnWindowOf(sid); } catch (err) { windowLost(sid, err); return NO_TURN_WINDOW; }
}

/**
 * The lines of the turn's messages so far (decision B, 2026-12-11: a line in an earlier message was
 * judged missing, as the Stop hook's shape holds only the reply's last lines), each message's named as
 * the threads are now, with the message's place in the turn's order (reachedTurn). The messages are the
 * dispatcher's window of the turn (session-hooks/derive/session.ts peekTurnWindow: read, never taken,
 * the same messages the turn's end reads), so the reply itself may be among them: they only ever place
 * or name a thread here, never write or refuse one (the shape alone does that, as before). Only a
 * message holding a tag is read. Any error: none, logged, and the shape alone is read as before. Never throws.
 */
function turnLinesSoFar(sid: string, win: TurnWindow, file: ThreadsFile): Array<{ card: CardTag; seq: number }> {
  try {
    const tagged = win.messages.filter((x) => x.text.includes(`<${CARD_TAG_NAME}`));
    const texts = tagged.map((x) => x.text);
    if (!texts.length) return [];
    const { reads, of } = readTurnBlocks(texts, cardReadNow());
    return turnLinesNow(file, reads).flatMap((r, i) => r.cards.map((card) => ({ card, seq: tagged[of[i]!]!.seq })));
  } catch (err) {
    windowLost(sid, err);
    return [];
  }
}

const endOf = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim();
const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The two texts this check sends back. */
export const CARD_STOP_LINES = {
  /** A line that could not be read (lib/card-tag.ts readCardTags names what is wrong). */
  unread: (error: string) => `a card line of your reply was not read: ${period(error)} Its form: ${CARD_TAG_FORM}`,
  /** His message went to a thread the reply gave no line. */
  missing: (t: Pick<OrgThread, 'id' | 'title'>) => `your reply holds no card line for thread ${t.id} ${JSON.stringify(t.title)}, where his message went: ${cardTagLine(t.id)}, with its state (wip, snoozed or done).`,
} as const;

/** How every reason ends: the lines and nothing else, since anything else the session adds is a chat message to him. */
export function cardStopEnd(count: number): string {
  return count === 1
    ? 'Write only this line now, and no other words about it: anything else you add is shown to him as chat.'
    : 'Write only these lines now, each on a line of its own, and no other words about them: anything else you add is shown to him as chat.';
}

/** The block reason for these things, one plain line each, ending with what to write. Pure. */
export function cardStopReason(lines: readonly string[]): string {
  const end = cardStopEnd(lines.length);
  return lines.length === 1 ? `Walnut: ${lines[0]} ${end}` : `Walnut, on the card lines of your reply:\n${lines.map((l) => `- ${l}`).join('\n')}\n${end}`;
}

/**
 * Decision lines that were not read (an attribute it does not know, two lines for one thread) are
 * marked as a refused decision is, so the next status question names their threads: never dropped
 * with only a log row (2026-11-25, a live session's corrected line was not read after its one
 * send-back, and nothing reached it). A thread another line of the turn wrote, or no open thread
 * of the task, is not marked. The turn's end tells such a line itself (reply-card-told.ts).
 */
export function noteUnreadDecisions(taskId: string, file: ThreadsFile, unread: ReadonlyArray<{ thread: string; needs: boolean }>, written: ReadonlySet<string> = new Set()): void {
  const ids = unread.filter((u) => u.needs && !written.has(u.thread) && !notOpenReason(file, u.thread)).map((u) => u.thread);
  if (!ids.length) return;
  noteLineAsks(taskId, ids, []);
  log.task.info('reply card lines: a decision line was not read, the status question names it', { taskId, threads: ids });
}

async function check(sid: string, tail: string, nowMs: number, turn: { gaveUp: boolean }): Promise<CardStop | null> {
  // When the turn before this one ended, read before any await: a check that outlives the hook's
  // wait runs on after this turn's end is noted (session-hooks/builtins.ts noteTurnEnd).
  const prevMem = lastTurnEnd(sid), began = new Date(nowMs).toISOString(), readMem = lastEndRead(sid, null, began);
  const win = windowNow(sid);
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sid).catch(() => null);
  const taskId = rec?.taskId;
  if (!taskId) return null;
  // After a restart: the record's turn ends from before this check began (only a turn's end writes them).
  const prevEnd = endOf(prevMem ?? recordedEndBefore(rec, nowMs));
  // What a decision stored now joins is of this turn alone, an end with work still open being an end too.
  const since = readMem ?? lastEndRead(sid, rec, began);
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([taskId]).catch(() => []))[0];
  if (!task || task.phase === 'COMPLETE' || !keepsThreads(task)) return null;
  // Lines are read wherever they stand; the shape holds no words, so no part is kept (the turn's end reads them).
  // Read with the turn's end's options (card-read-now.ts), so a line the end takes is never held here; state="update" reads as working.
  const { reads } = readTurnBlocks([tail], cardReadNow());
  // Several blocks of one thread: its last line is the thread's, as at the turn's end.
  const lines = reads.flatMap((r) => r.cards), at = new Map(lines.map((c, i) => [lineSlot(c), i]));
  const read = { ...reads.at(-1)!, cards: lines.filter((c, i) => at.get(lineSlot(c)) === i).map(({ part: _p, ...c }) => c) };
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(taskId);
  // His lines still in the session's queue: this turn never read them (reply-queued.ts).
  const queued = await queuedLines(sid);
  // Every message of the turn so far: a line in any of them places his thread (the turn's end reads them all:
  // thread-for-now.ts settleForNow) and names it.
  const turnLines = turnLinesSoFar(sid, win, file);
  // The shape is lossy by nature (an older hook keeps only a tag's first line, the 16-line window,
  // a line over its byte limit): a start with no end in it may be a whole tag in the reply. Never
  // sent back nor noted from here; the turn's end reads the whole reply and tells one that is truly
  // unclosed (reply-card.ts applyReplyCards). 2026-12-01: an older hook's shape of a right tag over
  // lines was sent back as unclosed.
  // Nor one whose words would be written again for it (CardRead `told`): the turn's end tells it.
  const cut = new Set([...(read.unclosed ?? []), ...(read.told ?? [])]);
  noteUnreadDecisions(taskId, file, read.unread.filter((u) => !u.unclosed));
  const things: Array<{ key: string; line: string; thread?: string }> = read.errors.filter((e) => !cut.has(e)).map((e) => ({ key: `unread:${e}`, line: CARD_STOP_LINES.unread(e) }));
  // Kept for the turn's end, which writes them; each names the thread its card's record names (reply-card-named.ts).
  const now = namedLinesNow(cardsNow(file, read.cards));
  holdCards(sid, now, nowMs, turn);
  const named = new Set(now.map((c) => c.thread));
  // A line may stand anywhere, and the shape holds only the reply's last lines,
  // so a line owed is asked only when the shape is the whole reply (the status question asks the rest).
  const owedKnown = tail.split('\n').length < SHAPE_LINES;
  const from = owedFrom(sid, task, nowMs, rec);
  const owing: Array<{ t: OrgThread; m: ThreadMessage }> = [];
  for (const t of file.threads) {
    if (!owedKnown) break;
    // A line for it that was not read is named above already; a chat-only thread owes none (thread-agent-files.ts owesNoLine).
    if (owesNoLine(t) || t.closed || t.movedTo || named.has(t.id) || things.some((x) => x.thread === t.id) || read.unread.some((u) => u.thread === t.id) || read.errors.some((e) => e.includes(t.id))) continue;
    const m = owedMessage(t, sid, nowMs, from, (x) => queuedUnread(t, queued, x));
    if (!m) continue;
    // Only what came after his message reached the turn answers it: an earlier message's line, or a write of the thread.
    const reached = reachedTurn(win, m);
    if (turnLines.some((l) => l.card.thread === t.id && cameAfter(reached, l.seq))) continue;
    if (wroteSince(t, sid, m, { after: prevEnd, reached })) continue;
    owing.push({ t, m });
  }
  // A reply that is only an emoji for his message owes no line for the thread it is on: its words would be one more message to read (message-reactions.ts).
  const reacted = reactsOnly(tail) ? reactedOwed(file, reads.flatMap((r) => r.reacts ?? []), owing) : new Set<string>();
  for (const { t, m } of owing) if (!reacted.has(t.id)) things.push({ key: `missing:${t.id}:${m.id}`, thread: t.id, line: CARD_STOP_LINES.missing(t) });
  // Nobody waits for this answer any more, so nothing goes back and nothing counts as named.
  if (turn.gaveUp) return null;
  const due = things.filter((x) => (nudged.get(`${taskId}:${x.key}`) ?? 0) < MAX_CARD_NUDGES).slice(0, 8);
  for (const x of due) nudged.set(`${taskId}:${x.key}`, (nudged.get(`${taskId}:${x.key}`) ?? 0) + 1);
  // What goes back of a line that cannot be read, and the message it was read in: the turn's end says it short once the session read this (reply-card-again.ts).
  noteStopSent(sid, win.messages.at(-1)?.text, tail.split('\n').filter((l) => l.includes(`<${CARD_TAG_NAME}`)), due.flatMap((x) => (x.key.startsWith('unread:') ? [x.key] : [])));
  // A long-running server: forget the oldest names.
  while (nudged.size > 2000) nudged.delete(nudged.keys().next().value as string);
  // Stored at once when the turn is sent on. Left to the turn's end: a new decision (its own thread), one a merge line carries,
  // a thread not open here, one named above, and any of a reply that splits a card first (apart), whose lines may name the new card.
  const waiting = now.some((c) => c.apart) ? [] : now.filter((c) => c.state === 'needs' && !c.merge && !c.rides && c.decision !== 'new'
    && !notOpenReason(file, c.thread) && !things.some((x) => x.thread === c.thread));
  return { reason: due.length ? cardStopReason(due.map((x) => x.line)) : null, threads: [...new Set(due.flatMap((x) => (x.thread ? [x.thread] : [])))], ...(waiting.length ? { waits: { taskId, cards: waiting, ...(since ? { prevEndedAt: since } : {}) } } : {}) };
}

/**
 * `tail`: the reply's last lines as the Stop hook sent them (absent: a hook that sends none, so
 * nothing is checked). Null when this session writes no card lines, or the check could not finish in time.
 */
export async function cardLinesAtStop(callerSid: string | undefined, tail: unknown, nowMs = Date.now()): Promise<CardStop | null> {
  const sid = (callerSid ?? '').trim();
  // Asked again without the lines: the answer that held them never reached the CLI.
  if (sid && typeof tail !== 'string') noteStopSent(sid, undefined, [], []);
  if (!sid || typeof tail !== 'string') return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // It goes on after its time ran out: the turn's end waits for it a moment, for the lines it read.
  const turn = { gaveUp: false };
  const run = namingThreads(threadIdsIn(tail), () => check(sid, tail, nowMs, turn));
  noteStopCheck(sid, turn, run);
  try {
    return await Promise.race([
      run,
      new Promise<null>((r) => { timer = setTimeout(() => { turn.gaveUp = true; r(null); }, CHECK_MS); timer.unref?.(); }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
