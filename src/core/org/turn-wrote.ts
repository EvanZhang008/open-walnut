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
 * fails on a door it does not name, and tests/core/org/turn-wrote-callers.test.ts on any caller of a
 * store writer that runs outside writtenByTurn without its reason).
 *
 * The read side (reply-thread-index.ts): a mark is placed on the chat row that is the last words of
 * the turn it is known to belong to (`turnReplyRows`: its row, its op call's id, its op's call row,
 * else one turn alone near its time; a guess is no line), so it holds after a reload, a restart, and
 * a turn end heard late, with nothing kept in memory. The row only learns which threads its turn wrote: nothing
 * is filed, read or moved on any thread.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { experimentCache } from '../experimental-cache.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
import { lastWordRow, spanEndsInAnswer, turnStartsOf, type MarkerTurnMessage } from '../../lib/turn-end-marker.js';
import { commandRunsOp } from '../../lib/walnut-op-command.js';
import { isCallId } from '../../lib/op-call-id.js';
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
  'inbox update filed as a thread': 'links: a human_inbox_send update filed as its thread\'s new summary or a new thread (the inbox send route and the relay run human-inbox/letter-to-thread.ts inside writtenByTurn)',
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

/** What a door knows of the turn it writes for: the session, and where the write sits in its chat. */
export interface TurnDoor { sid?: string | undefined; at?: string | undefined; op?: string | undefined; row?: string | undefined; call?: string | undefined }

/** The op call a write of it came from: its op id (`x-walnut-op-id`, lib/op-call-id.ts writeOpId) holds the call id. Pure. */
export function callOfOpId(opId: unknown): string | undefined {
  const m = typeof opId === 'string' ? /^(oc-[A-Za-z0-9_-]+)-[0-9a-f]{8}-\d+$/.exec(opId) : null;
  return m && isCallId(m[1]) ? m[1] : undefined;
}

/**
 * The door of a thread op a session called: the caller's session (none for a person), the op, and
 * the call's own id when the request's op id carries one (`opId`: its `x-walnut-op-id` header).
 */
export function opTurn(source: { sid?: string | undefined } | null | undefined, op: string, opId?: unknown): TurnDoor | null {
  if (!source?.sid) return null;
  const call = callOfOpId(opId);
  return { sid: source.sid, op, ...(call ? { call } : {}) };
}

interface Writing { turn: Omit<TurnWrite, 'at'> & { at?: string }; live: boolean }
const writing = new AsyncLocalStorage<Writing>();

/**
 * Run a door's write as session `sid`'s turn: every thread it changes for him gets the mark. `op`: the
 * thread op the session called (its tool call row places the mark, turnReplyRows); `call`: that op
 * call's own id; `row`: the chat message the write is of (the turn's reply, for card lines read at
 * its end); `at`: when, else now.
 * No session: `fn` as it is. Work `fn` leaves running after it settles writes no mark.
 */
export async function writtenByTurn<T>(turn: TurnDoor | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (!turn?.sid) return fn();
  const ctx: Writing = { turn: { sid: turn.sid, ...(turn.at ? { at: turn.at } : {}), ...(turn.op ? { op: turn.op } : {}), ...(turn.row ? { row: turn.row } : {}), ...(turn.call ? { call: turn.call } : {}) }, live: true };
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
  return { ...ctx.turn, at: ctx.turn.at ?? new Date().toISOString() };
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
    return { ...t, turnWrites: [...kept, { ...turn }].slice(-TURN_WRITES_MAX) };
  });
  return changed ? { ...made, threads } : made;
}

/** A chat row as the placement reads it (history-parse.ts SessionHistoryMessage). */
export interface TurnRow {
  role: string; text?: string; timestamp?: string; injected?: boolean; queued?: boolean; cliError?: boolean | true; opensTurn?: boolean | true;
  msgId?: string; systemVariant?: 'compact' | 'error' | 'info'; tools?: ReadonlyArray<{ name: string; input?: unknown; result?: string }>;
}

/** A mark as the placement reads it: its time on this server's clock, and the row, op or call it names. */
export interface PlacedMark<T> { atMs: number; value: T; op?: string | undefined; row?: string | undefined; call?: string | undefined }

/** What the placement knows of the rows besides them: `fromStart`, the first row is the session's first (no turn came before it). */
export interface PlaceRows { fromStart?: boolean }

/**
 * How far this server's clock and the transcript's (the host's) may differ for a mark placed by
 * its time: a mark within this of one turn only is that turn's; within it of two, it is no one's.
 */
export const MARK_SLACK_MS = 5_000;
/** How long before its mark the op's own tool call row may sit (the call runs, then the store writes). */
export const OP_ROW_SLACK_MS = 10_000;

/** One whole turn of the rows: (from, end) exclusive; `whole`: its opening row is among them. */
interface Turn { from: number; end: number; startMs: number; lastMs: number; reply: number; whole: boolean }

/** A row sent into the session (his message, a peer's, a notice): never a line the CLI injected (a Stop hook's sent-back note among them), nor one still queued. */
const isSent = (r: TurnRow): boolean => r.role === 'user' && !r.injected && !r.queued;
const msOf = (r: TurnRow | undefined): number => Date.parse(r?.timestamp ?? '');

/**
 * The rows as whole turns, by the history's one turn rule (lib/turn-end-marker.ts turnStartsOf and
 * spanEndsInAnswer, as turn-lines-durable.ts turnFrom walks it): a message sent while the turn still
 * worked (the span before it does not end in an answer) is inside that turn. Each turn's reply is its
 * last word row (lastWordRow) when that is an answer with words; a turn still working, or one with no
 * words, has none. Rows before the first opening read are a turn whose start is not among them. Pure.
 */
export function wholeTurns(rows: readonly TurnRow[]): Turn[] {
  const view = rows as unknown as readonly MarkerTurnMessage[];
  const bounds = turnStartsOf(view, (m) => isSent(m as unknown as TurnRow));
  const groups: Array<{ from: number; at: number; whole: boolean }> = [];
  for (let j = 0; j < bounds.length; j++) {
    const b = bounds[j]!;
    const prevFrom = j > 0 ? bounds[j - 1]!.from : -1;
    const inside = b.sent && !spanEndsInAnswer(view, prevFrom, b.at);
    if (j === 0) {
      // Rows before the first opening are a turn begun earlier; a message that came while it worked joins it.
      if (b.at > 0) groups.push({ from: -1, at: 0, whole: false });
      if (!(inside && groups.length)) groups.push({ from: b.from, at: b.at, whole: true });
      continue;
    }
    if (!inside) groups.push({ from: b.from, at: b.at, whole: true });
  }
  if (!groups.length && rows.length) groups.push({ from: -1, at: 0, whole: false });
  return groups.map((g, k) => {
    const end = k + 1 < groups.length ? groups[k + 1]!.at : rows.length;
    let lastMs = Number.NaN;
    for (let i = end - 1; i > g.from && !Number.isFinite(lastMs); i--) lastMs = msOf(rows[i]);
    const i = lastWordRow(view, g.from, end);
    const r = i >= 0 ? rows[i]! : undefined;
    const reply = r && r.role === 'assistant' && !isEngineRow(r) && !r.tools?.length && (r.text ?? '').trim() ? i : -1;
    const startMs = msOf(rows[g.whole ? g.at : 0]);
    // A turn just opened, no row of it written yet, still spans its opening: a mark near it is never the turn before's alone.
    return { from: g.from, end, startMs, lastMs: Number.isFinite(lastMs) ? Math.max(lastMs, startMs) : startMs, reply, whole: g.whole };
  });
}

/** Does this tool call run `op` (a `walnut tools call <op>` Bash command, or the op as an MCP tool)? Pure. */
function callsOp(tool: { name: string; input?: unknown }, op: string): boolean {
  if (tool.name === op || tool.name.endsWith(`__${op}`)) return true;
  const command = (tool.input as { command?: unknown } | undefined)?.command;
  return tool.name === 'Bash' && typeof command === 'string' && command.includes(op) && commandRunsOp(command, op);
}

/** Does this tool call show the op call's id (a re-run's `_call_id` in its input, or its output naming it)? Pure. */
function showsCall(tool: { input?: unknown; result?: string }, call: string): boolean {
  if (tool.result?.includes(call)) return true;
  try { return JSON.stringify(tool.input ?? null).includes(call); } catch { return false; }
}

/**
 * The turn a mark belongs to, or none when it cannot be told (a wrong line is worse than none):
 *   1. `row`: the turn holding that chat message; a row not among them places it nowhere;
 *   2. `call`: the turn holding the tool row that shows the op call's own id;
 *   3. `op`: the one turn holding every call of that op from OP_ROW_SLACK_MS before the mark to
 *      MARK_SLACK_MS after it, when no other turn spans the mark; no such call (a subagent's, a
 *      script's, one that waited long): none;
 *   4. by time: the one whole turn within MARK_SLACK_MS of it (two within it: none).
 * By op or by time, a mark earlier than MARK_SLACK_MS after the first row goes nowhere unless the
 * rows start at the session's start: a turn before them may hold it.
 */
function turnOfMark<T>(rows: readonly TurnRow[], turns: readonly Turn[], m: PlacedMark<T>, place: PlaceRows): Turn | undefined {
  const holding = (i: number) => turns.find((t) => i > t.from && i < t.end);
  const holdingAll = (hit: (r: TurnRow) => boolean): Set<Turn> => {
    const found = new Set<Turn>();
    rows.forEach((r, i) => { if (hit(r)) { const t = holding(i); if (t) found.add(t); } });
    return found;
  };
  if (m.row) {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.msgId === m.row) return holding(i);
    return undefined;
  }
  if (m.call) {
    const found = holdingAll((r) => !!r.tools?.some((t) => showsCall(t, m.call!)));
    if (found.size) return found.size === 1 ? [...found][0] : undefined;
  }
  if (!Number.isFinite(m.atMs)) return undefined;
  const firstMs = msOf(rows[0]);
  if (!place.fromStart && !(Number.isFinite(firstMs) && m.atMs >= firstMs + MARK_SLACK_MS)) return undefined;
  if (m.op) {
    const found = holdingAll((r) => {
      const ts = msOf(r);
      return ts >= m.atMs - OP_ROW_SLACK_MS && ts <= m.atMs + MARK_SLACK_MS && !!r.tools?.some((t) => callsOp(t, m.op!));
    });
    if (found.size !== 1) return undefined;
    const only = [...found][0]!;
    const spansOther = turns.some((t) => t !== only && Number.isFinite(t.startMs) && t.startMs <= m.atMs && m.atMs <= t.lastMs);
    return spansOther ? undefined : only;
  }
  const near = turns.filter((t) => Number.isFinite(t.startMs) && Number.isFinite(t.lastMs) && t.startMs - MARK_SLACK_MS < m.atMs && m.atMs < t.lastMs + MARK_SLACK_MS);
  return near.length === 1 && near[0]!.whole ? near[0] : undefined;
}

/**
 * Where each mark goes: the reply of its turn (turnOfMark), the turn's last words. A mark whose turn
 * cannot be told, or whose turn has no reply yet, goes nowhere. Row index → its marks' values, in
 * mark order, once each. Pure.
 */
export function turnReplyRows<R extends TurnRow, T>(rows: readonly R[], marks: ReadonlyArray<PlacedMark<T>>, place: PlaceRows = {}): Map<number, T[]> {
  const out = new Map<number, T[]>();
  if (!rows.length || !marks.length) return out;
  const turns = wholeTurns(rows);
  for (const m of marks) {
    const reply = turnOfMark(rows, turns, m, place)?.reply ?? -1;
    if (reply < 0) continue;
    const list = out.get(reply) ?? [];
    if (!list.includes(m.value)) list.push(m.value);
    out.set(reply, list);
  }
  return out;
}
