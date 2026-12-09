/**
 * A chat reply is linked to the threads its turn wrote (experiment `reply_turn_threads`): a turn the
 * user did not start (a subtask's reply, a notice, a trigger, a background command ending) often
 * writes one of his threads and answers in the chat too, and that answer showed no thread line,
 * since only a row whose message Walnut filed in a thread carries one (reply-thread.ts).
 *
 * The write side. Each thread a session's turn wrote for him keeps a mark `{ sid, at }` on the
 * thread itself (`turnWrites`, threads-store.ts mutateThreads, inside the write that changed it):
 * the session and when. Only a write that changed something he sees counts (`linkingWrite`): a new
 * thread, a new summary, or a move of the state to answered or needs. A close, a merge, `known`,
 * `add_tasks`, a title, a watch or a snooze leaves no mark.
 * The doors a turn writes through mark their write by running it inside `writtenByTurn`
 * (TURN_WRITE_DOORS lists every door and why it marks or not; tests/core/org/turn-wrote-guard.test.ts
 * fails on a door it does not name).
 *
 * The read side (reply-thread-index.ts): a mark is placed on the chat row that is the last words of
 * the turn holding its time (`turnReplyRows`), so it holds after a reload, a restart, and a turn end
 * heard late, with nothing kept in memory. The row only learns which threads its turn wrote: nothing
 * is filed, read or moved on any thread.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { experimentCache } from '../experimental-cache.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
import { turnStartsOf, type MarkerTurnMessage } from '../../lib/turn-end-marker.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { TURN_WRITES_MAX, type TurnWrite } from './turn-write-mark.js';

const flag = experimentCache('reply_turn_threads');
/** The experiment, read from the config now. */
export const turnThreadsOn = flag.on;

export { normalizeTurnWrites, TURN_WRITES_MAX, type TurnWrite } from './turn-write-mark.js';

/**
 * Every door through which a session's turn writes a thread, and what it does with the link. The
 * routes are the ones the thread ops call; `reply card lines` is the turn's end (reply-card.ts).
 */
export const TURN_WRITE_DOORS: Readonly<Record<string, string>> = {
  'PATCH /tasks/:id/threads/:thread': 'links: thread_update (a summary, answered or needs; on its own thread or a task\'s below)',
  'POST /tasks/:id/threads/open': 'links: thread_create (a new thread)',
  'POST /tasks/:id/threads/:thread/split': 'links: thread_split (a new thread of its own; into another one only with a new summary or state)',
  'reply card lines': 'links: the card lines of the turn\'s last words, applied at its end',
  'reply card lines at stop': 'links: a decision line the check before the turn\'s end puts up',
  'POST /tasks/:id/threads': 'quiet: thread_file files his own words, the node writes no answer there',
  'PUT /tasks/:id/threads/:thread/follow-ups/:messageId': 'quiet: his follow-up from a card, never a session\'s',
  'POST /tasks/:id/threads/:thread/move': 'quiet: thread_move hands the thread on, its summary and state unchanged',
  'POST /tasks/:id/thread-parents': 'quiet: thread_parent groups threads, no summary or state',
  'PATCH /tasks/:id/thread-parents/:parent': 'quiet: thread_parent renames a group, no summary or state',
};

/** The thread ops a session calls and the door each writes through (null: it writes no thread). */
export const TURN_WRITE_OPS: Readonly<Record<string, string | null>> = {
  thread_update: 'PATCH /tasks/:id/threads/:thread',
  thread_create: 'POST /tasks/:id/threads/open',
  thread_split: 'POST /tasks/:id/threads/:thread/split',
  thread_file: 'POST /tasks/:id/threads',
  thread_move: 'POST /tasks/:id/threads/:thread/move',
  thread_parent: 'POST /tasks/:id/thread-parents',
  thread_audit: null,
};

interface Writing { turn: TurnWrite | { sid: string }; live: boolean }
const writing = new AsyncLocalStorage<Writing>();

/**
 * Run a door's write as session `sid`'s turn: every thread it changes for him gets the mark. `at`:
 * the turn's end, for lines read at that end (the write may land after his next message). No session:
 * `fn` as it is. Work `fn` leaves running after it settles writes no mark.
 */
export async function writtenByTurn<T>(turn: { sid?: string | undefined; at?: string | undefined } | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!turn?.sid) return fn();
  const ctx: Writing = { turn: { sid: turn.sid, ...(turn.at ? { at: turn.at } : {}) }, live: true };
  try {
    return await writing.run(ctx, fn);
  } finally {
    ctx.live = false;
  }
}

/** The turn the current write runs for, its time fixed now when none was given; null outside a door or with the switch off. */
export async function turnWritingNow(): Promise<TurnWrite | null> {
  const ctx = writing.getStore();
  if (!ctx?.live || !(await turnThreadsOn())) return null;
  return { sid: ctx.turn.sid, at: 'at' in ctx.turn ? ctx.turn.at : new Date().toISOString() };
}

const SHOWS: ReadonlySet<string> = new Set(['answered', 'needs']);

/** Did this write change the thread for him: new, a new summary, or into answered or needs (and not closed)? Pure. */
export function linkingWrite(before: Pick<OrgThread, 'reply' | 'state' | 'closed'> | undefined, after: Pick<OrgThread, 'reply' | 'state' | 'closed' | 'movedTo'>): boolean {
  if (after.closed || after.movedTo) return false;
  if (!before) return true;
  if ((after.reply ?? '') !== (before.reply ?? '') && !!after.reply?.trim()) return true;
  return after.state !== before.state && SHOWS.has(after.state);
}

/** The file with the mark on every thread `made` changed for him (linkingWrite). Pure. */
export function withTurnWrites(cur: ThreadsFile, made: ThreadsFile, turn: TurnWrite): ThreadsFile {
  const was = new Map(cur.threads.map((t) => [t.id, t]));
  let changed = false;
  const threads = made.threads.map((t) => {
    if (!linkingWrite(was.get(t.id), t)) return t;
    changed = true;
    const kept = (t.turnWrites ?? []).filter((w) => !(w.sid === turn.sid && w.at === turn.at));
    return { ...t, turnWrites: [...kept, { sid: turn.sid, at: turn.at }].slice(-TURN_WRITES_MAX) };
  });
  return changed ? { ...made, threads } : made;
}

/** A chat row as the placement reads it. */
export interface TurnRow { role: string; text?: string; timestamp?: string; injected?: boolean; cliError?: boolean | true; opensTurn?: boolean | true }

/**
 * Where each mark goes: the last row with words of the turn that holds its time (the turn begun by
 * the latest row sent in, or begun by the CLI, at or before it). A mark older than the first row,
 * or in a turn with no words, goes nowhere. Row index → its marks' values, in mark order, once each. Pure.
 */
export function turnReplyRows<R extends TurnRow, T>(rows: readonly R[], marks: ReadonlyArray<{ atMs: number; value: T }>): Map<number, T[]> {
  const out = new Map<number, T[]>();
  if (!rows.length || !marks.length) return out;
  const starts = turnStartsOf(rows as unknown as readonly MarkerTurnMessage[], (m) => !m.injected).map((s) => s.at);
  if (starts[0] !== 0) starts.unshift(0);
  const startMs = starts.map((i) => Date.parse(rows[i]!.timestamp ?? ''));
  for (const m of marks) {
    if (!Number.isFinite(m.atMs)) continue;
    let k = -1;
    for (let j = 0; j < starts.length; j++) if (Number.isFinite(startMs[j]!) && startMs[j]! <= m.atMs) k = j;
    if (k < 0) continue;
    const end = k + 1 < starts.length ? starts[k + 1]! : rows.length;
    let reply = -1;
    for (let i = end - 1; i >= starts[k]!; i--) {
      const r = rows[i]!;
      if (r.role === 'assistant' && !isEngineRow(r) && (r.text ?? '').trim()) { reply = i; break; }
    }
    if (reply < 0) continue;
    const list = out.get(reply) ?? [];
    if (!list.includes(m.value)) list.push(m.value);
    out.set(reply, list);
  }
  return out;
}
