/**
 * A chat reply is linked to the threads its turn wrote (experiment `reply_turn_threads`): a turn the
 * user did not start (a subtask's reply, a notice, a trigger, a background command ending) often
 * writes one of his threads and answers in the chat too, and that answer showed no thread line,
 * since only a row whose message Walnut filed in a thread carries one (reply-thread.ts).
 *
 * The write side. Each thread a session's turn wrote for him keeps a mark `{ sid, at }` on the
 * thread itself (`turnWrites`, threads-store.ts mutateThreads, inside the write that changed it):
 * the session and when. Only a write that changed something he sees counts (`linkingWrite`): a new
 * thread, a new summary, or a move of the state to answered or needs. A close, a merge
 * (but for what it leaves open, a new summary: thread-merge-left.ts), `known`,
 * `add_tasks`, a title, a watch or a snooze leaves no mark. The card lines of a turn's end are the
 * one door that marks without a change too: every line it accepted is the turn's word on that thread,
 * so a line that repeats what the thread holds is listed as well (markTurnLines; 2026-12-10, a reply
 * with lines for two threads listed one), and so are its merge and close lines: the merged thread is
 * marked once closed, and the read side lists it as the thread it went into, a closed one as closed.
 * That write changes no card, so its change event is the quiet kind (lib/threads-change.ts). A mark
 * only ever adds a line: the end's mark takes the place of an earlier mark only when that one carries
 * the same reply row (withMark); an op's mark and another reply's stay, and the read
 * side lists a thread once per row.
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
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
import { lastWordRow, spanEndsInAnswer, turnStartsOf, type MarkerTurnMessage } from '../../lib/turn-end-marker.js';
import { commandRunsOp } from '../../lib/walnut-op-command.js';
import { isCallId } from '../../lib/op-call-id.js';
import { givenBy, noteLinesTold } from './lines-told.js';
import type { LateRead, QueuedLines } from './reply-queued.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { joinedIds, TURN_WRITES_MAX, withIds, type FiledIds, type TurnWrite } from './turn-write-mark.js';
import { THREADS_MARKED } from '../../lib/threads-change.js';
import { cardSays } from './thread-said.js';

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
  'reply card lines': 'links: the card lines of the turn\'s last words, applied at its end; every line accepted, changed or not (markTurnLines)',
  'inbox update filed as a thread': 'links: a human_inbox_send update filed as its thread\'s new summary or a new thread (the inbox send route and the relay run human-inbox/letter-to-thread.ts inside writtenByTurn)',
  'POST /tasks/:id/threads': 'quiet: thread_file files his own words, the node writes no answer there',
  'PUT /tasks/:id/threads/:thread/follow-ups/:messageId': 'quiet: his follow-up from a card, never a session\'s',
  'POST /tasks/:id/threads/:thread/move': 'quiet: thread_move hands the thread on, its summary and state unchanged',
  'POST /tasks/:id/threads/:thread/undo': 'quiet: an Undo of a merge, a split or a move puts the threads back as they were, no summary or state of a turn',
  'POST /tasks/:id/threads/:thread/shown': 'quiet: marks his own replies as shown to the session, no words of the node\'s and nothing he sees',
  'POST /tasks/:id/threads/:thread/request-count': 'quiet: counts what a placing of his messages would make, writes nothing',
  'POST /org/threads-compact/run': 'quiet: thread_compact sets how his unread replies show (a Compact record or its Undo memory), no summary or state',
  'POST /org/threads-compact/undo': 'quiet: his Undo of a combined reply, no summary or state',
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
  thread_compact: 'POST /org/threads-compact/run',
  thread_benchmark: null,
};

/** What a door knows of the turn it writes for: the session, and where the write sits in its chat. */
/** `queued`: his lines in the session's queue as the turn's end saw it (reply-queued.ts); read at the write when absent. */
export interface TurnDoor { sid?: string | undefined; at?: string | undefined; op?: string | undefined; row?: string | undefined; call?: string | undefined; queued?: QueuedLines | undefined; /** His messages that came after all the turn said of their card: what it writes is no answer to them. */ late?: LateRead | undefined }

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

interface Writing { turn: Omit<TurnWrite, 'at'> & { at?: string }; queued?: QueuedLines | undefined; late?: LateRead | undefined; live: boolean; marked?: boolean; /** By thread, what this door's writes filed there so far. */ filed: Map<string, FiledIds> }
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
  const ctx: Writing = { turn: { sid: turn.sid, ...(turn.at ? { at: turn.at } : {}), ...(turn.op ? { op: turn.op } : {}), ...(turn.row ? { row: turn.row } : {}), ...(turn.call ? { call: turn.call } : {}) }, queued: turn.queued, late: turn.late, live: true, filed: new Map() };
  try {
    return await writing.run(ctx, fn);
  } catch (err) {
    // Refused with his own line quoted: the session has its words now.
    noteLinesTold(turn.sid, givenBy(err));
    throw err;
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

/** The session whose door this write runs in, whatever the switch of the marks says; none outside a door. */
export const writerNow = (): string | undefined => { const ctx = writing.getStore(); return ctx?.live ? ctx.turn.sid : undefined; };

/** What the current door's turn end knew he had not been answered on: the queue it saw, and what came after its words (TurnDoor). */
export const turnQueuedNow = (): { own?: QueuedLines | undefined; late?: LateRead | undefined } => { const ctx = writing.getStore(); return ctx?.live ? { own: ctx.queued, late: ctx.late } : {}; };

/**
 * The file with what this write filed (`filed`, by thread) kept on its turn's marks, with what the door's writes before it
 * filed there. Kept for the marks its later writes make too (markTurnLines): a write that changes no card has none yet.
 */
export function withFiledIds(file: ThreadsFile, filed: ReadonlyMap<string, FiledIds>, turn: TurnWrite | null): ThreadsFile {
  const ctx = writing.getStore();
  if (!turn || !ctx?.live) return file;
  for (const [id, ids] of filed) ctx.filed.set(id, joinedIds(ctx.filed.get(id) ?? {}, ids));
  const threads = file.threads.map((t) => withIds(t, turn, ctx.filed.get(t.id)));
  return threads.some((t, i) => t !== file.threads[i]) ? { ...file, threads } : file;
}

/** The current door's write left a mark (threads-store.ts mutateThreads, when withTurnWrites changed the file). */
export function noteTurnMarked(): void {
  const ctx = writing.getStore();
  if (ctx?.live) ctx.marked = true;
}

/**
 * The session whose turn marked a thread in the current door, else undefined: its change event says
 * so (`wroteBy`, OrgThreadsChangedEvent), and that session's open chat reads its rows again, so a
 * reply already on screen gets the line of a write heard after it (useTurnWroteRefresh.ts).
 * Only while the door is live: a timer a bus subscriber started inside the write (thread-follow,
 * turn-queued) keeps this store, and its later change is not this turn's.
 */
export function turnMarkedBy(): string | undefined {
  const ctx = writing.getStore();
  return ctx?.live && ctx.marked ? ctx.turn.sid : undefined;
}

const SHOWS: ReadonlySet<string> = new Set(['answered', 'needs']);

/** Did this write change the thread for him: new, a new summary, or into answered or needs (and not closed)? Pure. */
export function linkingWrite(before: Pick<OrgThread, 'reply' | 'state' | 'closed'> | undefined, after: Pick<OrgThread, 'reply' | 'state' | 'closed' | 'movedTo'>): boolean {
  if (after.closed || after.movedTo) return false;
  if (!before) return true;
  const says = cardSays(after)?.text;
  if (says?.trim() && says !== cardSays(before)?.text) return true;
  return after.state !== before.state && SHOWS.has(after.state);
}

/**
 * Does `turn`'s mark take the place of `w`: one session and the same reply row, or (both without a
 * row) the same time, the same door writing again. No time window: a mark of another row, an op's mark
 * placed by its call id and the Stop check's time-only mark all stay, since a mark may only ever add a
 * line under a reply (2026-12-10: a window dropped the turn before's end mark and its reply lost its
 * line). Pure.
 */
function replaces(w: TurnWrite, turn: TurnWrite): boolean {
  if (w.sid !== turn.sid || w.row !== turn.row) return false;
  return turn.row !== undefined || w.at === turn.at;
}

/** The thread with `turn`'s mark, newest last (replaces: a mark of the same row or the same door goes, and what it filed is this one's). Pure. */
function withMark(t: OrgThread, turn: TurnWrite): OrgThread {
  const all = t.turnWrites ?? [], kept = all.filter((w) => !replaces(w, turn));
  const filed = all.filter((w) => !kept.includes(w)).reduce<FiledIds>(joinedIds, {});
  return { ...t, turnWrites: [...kept, { ...turn, ...filed }].slice(-TURN_WRITES_MAX) };
}

/** Did `made` change nothing of `read` but the threads' turn marks? Pure; only what is not the same object is compared. */
export function onlyMarksMoved(read: ThreadsFile, made: ThreadsFile): boolean {
  if (read === made) return true;
  if (read.threads.length !== made.threads.length) return false;
  const bare = ({ turnWrites: _w, ...t }: OrgThread): string => JSON.stringify(t);
  for (let i = 0; i < made.threads.length; i++) {
    const a = read.threads[i]!;
    const b = made.threads[i]!;
    if (a !== b && (a.id !== b.id || bare(a) !== bare(b))) return false;
  }
  const was = read as unknown as Record<string, unknown>;
  const now = made as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].every((k) => k === 'threads' || was[k] === now[k] || JSON.stringify(was[k]) === JSON.stringify(now[k]));
}

/** The file with the mark on every thread `made` changed for him (linkingWrite). Pure. */
export function withTurnWrites(cur: ThreadsFile, made: ThreadsFile, turn: TurnWrite): ThreadsFile {
  const was = new Map(cur.threads.map((t) => [t.id, t]));
  let changed = false;
  const threads = made.threads.map((t) => {
    if (!linkingWrite(was.get(t.id), t)) return t;
    changed = true;
    return withMark(t, turn);
  });
  return changed ? { ...made, threads } : made;
}

/** What `withTurnMarks` marks besides the threads of the lines. */
interface LineMarks { /** Threads the line's own write closed or merged, marked closed or moved too. */ closing?: ReadonlySet<string> | undefined; /** Threads whose card said the line's words already, so nothing was filed: the message those words are (OrgThread.last) is what the line says. */ repeats?: ReadonlySet<string> | undefined; /** What the turn's writes filed, by thread. */ filed?: ReadonlyMap<string, FiledIds> | undefined }

/**
 * The file with `turn`'s mark on each open thread of `ids` that does not hold that very mark yet
 * (same session, time and row), whether or not the turn's write changed it, each with the replies its line was
 * filed as; `marked`: those a mark was put on or changed. Pure.
 */
export function withTurnMarks(file: ThreadsFile, ids: readonly string[], turn: TurnWrite, { closing, repeats, filed }: LineMarks = {}): { file: ThreadsFile; marked: string[] } {
  const want = new Set(ids);
  const marked: string[] = [];
  const holds = (t: OrgThread) => (t.turnWrites ?? []).some((w) => w.sid === turn.sid && w.at === turn.at && w.row === turn.row);
  const threads = file.threads.map((t) => {
    if (!want.has(t.id) || ((t.closed || t.movedTo) && !closing?.has(t.id))) return t;
    const its = filed?.get(t.id) ?? {}, says = its.replies || !repeats?.has(t.id) || !t.last ? its : joinedIds(its, { replies: [t.last] });
    const now = withIds(holds(t) ? t : withMark(t, turn), turn, says);
    if (now !== t) marked.push(t.id);
    return now;
  });
  return marked.length ? { file: { ...file, threads }, marked } : { file, marked };
}

/**
 * Every card line the turn's end accepted is listed on its reply (reply-card.ts writeCards): a line
 * whose write changed nothing (it repeats what the thread holds, or an earlier attempt of the reply,
 * the Stop check, or Walnut itself wrote the same before the end) leaves no mark through the store's
 * own write (withTurnWrites only marks a change), so the end marks each such thread here, inside its
 * door (writtenByTurn: no door or the switch off, nothing). A refused line is never passed in
 * (reply-card-end.ts acceptedLines). A closed or moved thread is marked only when the line's own write
 * closed or merged it (`closing`). Its change event is the quiet kind (THREADS_MARKED): the write
 * changes no card. Returns the threads marked; a store that cannot be written marks none and never throws.
 */
export async function markTurnLines(taskId: string, ids: readonly string[], of: Omit<LineMarks, 'filed'> = {}): Promise<string[]> {
  const turn = await turnWritingNow();
  if (!turn || !ids.length) return [];
  const lines: LineMarks = { ...of, filed: writing.getStore()?.filed };
  try {
    const store = await import('./threads-store.js');
    if (!withTurnMarks(await store.readThreads(taskId), ids, turn, lines).marked.length) return [];
    return await store.writeThreadsFor(taskId, (cur) => {
      const r = withTurnMarks(cur, ids, turn, lines);
      // The change event names the session, so its open chat reads its rows again (turnMarkedBy).
      if (r.marked.length) noteTurnMarked();
      return { file: r.file, out: r.marked, ...(r.marked.length ? { changed: { kind: THREADS_MARKED, threadId: r.marked[0]! } } : {}) };
    }, { marksOnly: true, keepsChatOnly: true });
  } catch (err) {
    log.task.warn('reply card lines: the turn\'s lines were not listed on its reply', { taskId, sessionId: turn.sid, threads: [...ids], error: err instanceof Error ? err.message : String(err) });
    return [];
  }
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

/** Does row `i` open a turn by the turn rule (wholeTurns): sent after an answer, or the CLI began one on a hidden line? */
function opensTurnAt(rows: readonly TurnRow[], i: number): boolean {
  const r = rows[i]!;
  if (isSent(r)) {
    if (i === 0) return true;
    const view = rows as unknown as readonly MarkerTurnMessage[];
    return spanEndsInAnswer(view, -1, i);
  }
  return !!r.opensTurn && !(i > 0 && isSent(rows[i - 1]!));
}

/**
 * Which rows a delta read places its lines over (reply-threads-json.ts): from the opening of the
 * turn that holds the last row the client has (row `start - 1`), so a turn's write early in it and
 * its reply at its end are read together however many rows apart, plus the rows of the few seconds
 * before that opening (a mark is placed only MARK_SLACK_MS after the first row read, turnOfMark).
 * The opening is found by the turn rule alone, walking back over roles, never over tool inputs, at
 * most `maxBack` rows. `lo`: the first row placed; `whole`: that turn's opening, from which the
 * placed lines are the held rows' whole answer (undefined when it lies further back than `maxBack`).
 * Pure; O(start - lo).
 */
export function lineReach(rows: readonly TurnRow[], start: number, maxBack: number): { lo: number; whole?: number } {
  const floor = Math.max(0, start - maxBack);
  let open = -1;
  for (let i = start - 1; i >= floor; i--) if (opensTurnAt(rows, i)) { open = i; break; }
  if (open < 0) return { lo: floor };
  const openMs = msOf(rows[open]);
  let lo = open;
  while (lo > floor && !(msOf(rows[lo]) <= openMs - MARK_SLACK_MS)) lo--;
  return { lo, whole: open };
}

/**
 * The wide read's reach (reply-threads-json.ts, a change that moved where lines point: lib/threads-change.ts
 * LINE_KINDS): the rows from `maxBack` before the slice, `lo`, and `from`, the first of them whose turn
 * is whole there, its opening read with the MARK_SLACK_MS before it (turnOfMark), so every mark of the
 * turns from it on is placed as a full read places it. `fromStart`: `rows` begin at the session's first
 * row, so from `lo` = 0 every turn is whole. `from` is undefined when no turn opens in reach. Pure; O(start - lo).
 */
export function wideReach(rows: readonly TurnRow[], start: number, maxBack: number, fromStart: boolean): { lo: number; from?: number } {
  const lo = Math.max(0, start - maxBack);
  if (lo === 0 && fromStart) return { lo, from: 0 };
  const loMs = msOf(rows[lo]);
  for (let i = lo; i < start; i++) if (opensTurnAt(rows, i) && msOf(rows[i]) - MARK_SLACK_MS >= loMs) return { lo, from: i };
  return { lo };
}

/** Does this tool call run `op` (a `walnut tools call <op>` Bash command, or the op as an MCP tool)? Pure. */
function callsOp(tool: { name: string; input?: unknown }, op: string): boolean {
  if (tool.name === op || tool.name.endsWith(`__${op}`)) return true;
  const command = (tool.input as { command?: unknown } | undefined)?.command;
  return tool.name === 'Bash' && typeof command === 'string' && command.includes(op) && commandRunsOp(command, op);
}

/** A tool whose row can show a Walnut op call's id: a Walnut tool (its MCP name, or a bare op name) or a shell command. */
const mayShowCall = (name: string): boolean => name === 'Bash' || name.startsWith('mcp__walnut__') || /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name);
/** An op call id as a whole word (lib/op-call-id.ts CALL_ID_RE), never part of a longer one. */
const CALL_WORD = /(?<![A-Za-z0-9_-])oc-[A-Za-z0-9_-]{8,48}(?![A-Za-z0-9_-])/g;

/** Each op call id this tool call shows: in a field of its input (a re-run's `_call_id`, a command) or in its output; a write's op id names its call. Pure. */
function callIdsShown(tool: { input?: unknown; result?: string }, add: (id: string) => void): void {
  const texts = tool.input && typeof tool.input === 'object' ? Object.values(tool.input).filter((v): v is string => typeof v === 'string') : [];
  if (typeof tool.result === 'string') texts.push(tool.result);
  for (const text of texts) {
    if (!text.includes('oc-')) continue;
    for (const [word] of text.matchAll(CALL_WORD)) { add(word); const call = callOfOpId(word); if (call) add(call); }
  }
}

/**
 * What one read knows of its rows, worked out once whatever the number of marks: the turns, each
 * row's turn (the first holding it) and time, and on first need the rows by message id, the rows
 * showing each op call id (one pass over Walnut and shell tool rows), and the rows calling each op.
 */
interface RowIndex {
  turns: Turn[]; turnAt: Array<Turn | undefined>; msAt: number[];
  byRow: () => Map<string, number>; byCall: () => Map<string, number[]>; byOp: (op: string) => number[];
}

function rowIndex(rows: readonly TurnRow[]): RowIndex {
  const turns = wholeTurns(rows);
  const turnAt: Array<Turn | undefined> = new Array(rows.length);
  for (const t of turns) for (let i = Math.max(t.from + 1, 0); i < t.end; i++) turnAt[i] ??= t;
  const msAt = rows.map(msOf);
  const toolsAt = rows.map((r) => r.tools);
  let rowsById: Map<string, number> | undefined;
  let calls: Map<string, number[]> | undefined;
  const ops = new Map<string, number[]>();
  const byRow = () => {
    if (rowsById) return rowsById;
    rowsById = new Map();
    rows.forEach((r, i) => { if (r.msgId) rowsById!.set(r.msgId, i); });
    return rowsById;
  };
  const byCall = () => {
    if (calls) return calls;
    const found = new Map<string, number[]>();
    toolsAt.forEach((tools, i) => {
      for (const t of tools ?? []) {
        if (!mayShowCall(t.name)) continue;
        callIdsShown(t, (id) => { const at = found.get(id) ?? []; if (at[at.length - 1] !== i) at.push(i); found.set(id, at); });
      }
    });
    return (calls = found);
  };
  const byOp = (op: string) => {
    let at = ops.get(op);
    if (!at) { const list: number[] = []; toolsAt.forEach((tools, i) => { if (tools?.some((t) => callsOp(t, op))) list.push(i); }); ops.set(op, (at = list)); }
    return at;
  };
  return { turns, turnAt, msAt, byRow, byCall, byOp };
}

/**
 * The turn a mark belongs to, or none when it cannot be told (a wrong line is worse than none):
 *   1. `row`: the turn holding that chat message; a row not among them places it nowhere;
 *   2. `call`: the turn holding the tool row that shows the op call's own id, a row no later than
 *      MARK_SLACK_MS after the mark;
 *   3. `op`: the one turn holding every call of that op from OP_ROW_SLACK_MS before the mark to
 *      MARK_SLACK_MS after it, when no other turn spans the mark and none opened after that turn
 *      by the mark (its script or background command may have written it); no such call (a
 *      subagent's, a script's, one that waited long): none;
 *   4. by time: the one whole turn within MARK_SLACK_MS of it (two within it: none).
 * By call, op or time, a mark earlier than MARK_SLACK_MS after the first row goes nowhere unless the
 * rows start at the session's start: a turn before them may hold it.
 */
function turnOfMark<T>(ix: RowIndex, m: PlacedMark<T>, place: PlaceRows): Turn | undefined {
  const { turns, turnAt, msAt } = ix;
  const holdingAll = (at: readonly number[], hit: (i: number) => boolean = () => true): Set<Turn> => {
    const found = new Set<Turn>();
    for (const i of at) { const t = turnAt[i]; if (t && hit(i)) found.add(t); }
    return found;
  };
  if (m.row) {
    const i = ix.byRow().get(m.row);
    return i === undefined ? undefined : turnAt[i];
  }
  if (!Number.isFinite(m.atMs)) return undefined;
  const firstMs = msAt[0]!;
  if (!place.fromStart && !(Number.isFinite(firstMs) && m.atMs >= firstMs + MARK_SLACK_MS)) return undefined;
  if (m.call) {
    // Only a row by the mark: a later turn's op_result or re-run shows an earlier call's id too.
    const found = holdingAll(ix.byCall().get(m.call) ?? [], (i) => msAt[i]! <= m.atMs + MARK_SLACK_MS);
    if (found.size) return found.size === 1 ? [...found][0] : undefined;
  }
  if (m.op) {
    const found = holdingAll(ix.byOp(m.op), (i) => msAt[i]! >= m.atMs - OP_ROW_SLACK_MS && msAt[i]! <= m.atMs + MARK_SLACK_MS);
    if (found.size !== 1) return undefined;
    const only = [...found][0]!;
    // A turn opened after the call row and by the mark may have written it (a script, a subagent or a background command of its own).
    const openedSince = turns.slice(turns.indexOf(only) + 1).some((t) => !(t.startMs > m.atMs));
    const spansOther = turns.some((t) => t !== only && Number.isFinite(t.startMs) && t.startMs <= m.atMs && m.atMs <= t.lastMs);
    return openedSince || spansOther ? undefined : only;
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
  const ix = rowIndex(rows);
  for (const m of marks) {
    const reply = turnOfMark(ix, m, place)?.reply ?? -1;
    if (reply < 0) continue;
    const list = out.get(reply) ?? [];
    if (!list.includes(m.value)) list.push(m.value);
    out.set(reply, list);
  }
  return out;
}
