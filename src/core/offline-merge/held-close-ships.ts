/**
 * What a session shipped while this Mac was away, recorded before its held close runs
 * (offline-merge/held-close.ts), so a close with nothing watching is recorded as one
 * (usage-watch/closed-unwatched.ts) as it is online. Online a ship is recorded by the session runner's hook when it reads a
 * command in the stream (usage-watch/session-hook.ts realUseHook): every Bash call that lands,
 * deploys or publishes, a subagent's too (the stream carries a subagent's tool calls with its
 * parent's id, and the hook records them for the session's task). While the Mac is away no box
 * runs that hook, and when it is back its runner may read the stream after this drain, or never.
 *
 * Read from the session's transcript, the whole stretch from when the Mac last confirmed the
 * host's copy (the held record's `since`, the Mac's clock; the session's start when absent) to the
 * close's call (round 1 review: a 4 MiB tail counted from the file's end missed an early land, a
 * subagent's land was never read, and a transcript or session record that could not be found passed
 * the gate). Not knowing is no pass: a session this Mac has no record of, a transcript not found or
 * not read whole back to `since`, a subagent's transcript not found, or a read past its deadline
 * throws ShipsUnknown. That is a WaitsApart (round 2 review, N1): the drain keeps the close apart
 * (the records after it drain on, and its host reads as away no more once the drain took it:
 * offline-host-core.ts pendingHandover), tries it again on its backoff, and past its tries does not
 * run it: the task stays open and its session alone is told to complete it again (no letter).
 *
 * One read per held close at a time (round 2 review, N2): a try of the drain waits for it a short
 * while (TRY_WAIT_MS); while it still runs the close waits apart and the read goes on, and the next
 * try waits for that same read or takes its answer. The daemon's file reader cannot be cancelled, so
 * a read past its deadline stops at its next step (a window, a subagent's file), and a try reads
 * anew only once it has stopped.
 *
 * Each ship is keyed by its tool call's id, as the hook keys it, so the runner's later read does not
 * record it twice; a key already recorded for another task (the session's work before) is left alone.
 * A result the transcript keeps cut short counts as failed only when its head says so (an exit code):
 * a land whose result cannot be read as failed counts as shipped (`usage_watch` exempt `not_shipped`
 * says otherwise).
 */
import { log } from '../../logging/index.js';
import type { SessionHistoryMessage, SessionHistoryTool } from '../history-parse.js';
import { withDeadline } from '../../lib/with-deadline.js';
import { WaitsApart } from './patch-check.js';
import { isHostAwayError } from '../hosts/remote-read-error.js';
import { HELD_CLOSE_UNCHECKED } from './conflict-log.js';
import { sameStreamEpoch } from '../../providers/stream-epoch-core.js';

/** What the ship check could not know: the close waits apart, then is not run and only its session is told. */
export class ShipsUnknown extends WaitsApart {
  override readonly callerOnly = HELD_CLOSE_UNCHECKED;
  /**
   * `notYet`: the read could not be made yet, as opposed to made and failed: its host answers no read
   * now, or the read is still under way. The drain takes no try for it (2026-12-09: a leader back after
   * 135 minutes spent the close's three tries in 31 s, while its host answered no read yet, and gave
   * the close up; a moment awake in the middle of that absence had spent the first).
   */
  constructor(why: string, opts: { notYet?: boolean } = {}) {
    super(`what this session shipped while the Walnut server was away could not be read (${why}), so its close was not run and the task stays open: complete it again now that the Walnut server answers (it runs every check of the close itself)`, opts);
    this.name = 'ShipsUnknown';
  }
}

/** How long one try of the drain waits for the read: past it the close waits apart and the read goes on. */
const TRY_WAIT_MS = 3_000;
/**
 * The whole read, subagents too: one bound for all its files (round 2 review, N3). It runs apart
 * from the drain, so it may span tries: a try that finds it under way takes none of the close's tries
 * (ShipsUnknown notYet). Past it the read stops at its next step.
 */
const SHIPS_READ_MS = 150_000;
/** A read whose answer no try took (its close given up meanwhile) is forgotten this long after it ended. */
const READ_KEPT_MS = 10 * 60_000;
/** Commands written this much after the close's call (host clock) still count: one line's clock skew. */
const AFTER_CALL_MS = 1_000;
/** A subagent called this long before `since` may have run on into the away stretch: its transcript is read too. */
const AGENT_RUN_MS = 3 * 60 * 60_000;
/** A window of an over-ceiling transcript read backward from its tail, and the most read that way. */
const WINDOW_BYTES = 4 * 1024 * 1024;
const MAX_BACK_BYTES = 256 * 1024 * 1024;

export interface ShipStretch {
  rows: SessionHistoryMessage[];
  /** The transcript was found (session-history.ts isSourceFoundHistory). */
  found: boolean;
  /** Its rows reach back to `fromHostMs` (a whole read, or tail windows read back far enough). */
  covers: boolean;
}

interface Where { sid: string; cwd?: string; host?: string; outputFile?: string }
type CatchUp = { sid: string; taskId: string; untilHostMs: number; sinceMs?: number; offsetMs: number; host?: string };

/** One held close's read: under way until `ended`; `stopped` once past its deadline (it ends at its next step). */
interface Read { done: Promise<void>; ended?: number; found?: number; err?: unknown; stopped?: string }
/** The reads under way, or ended and not taken yet, by held close (its session, task and call time). */
const reads = new Map<string, Read>();

/**
 * Test seam: the readers catchUpShips uses (a session's stretch, and one subagent's rows: null when
 * not found), the read's deadline and how long a try waits for it. Setting it forgets every read.
 */
let readers: {
  stretch?: (w: Where, fromHostMs: number, halt: () => void) => Promise<ShipStretch>;
  subagent?: (w: Where, agentId: string) => Promise<SessionHistoryMessage[] | null>;
  deadlineMs?: number;
  waitMs?: number;
} = {};
export function _setHeldCloseReadersForTesting(r: typeof readers | null): void {
  readers = r ?? {};
  reads.clear();
}

const stampOf = (m: SessionHistoryMessage): number => Date.parse(m.timestamp);
/** The time of the first row that has one (Infinity: none). */
const firstStamp = (rows: readonly SessionHistoryMessage[]): number => rows.map(stampOf).find(Number.isFinite) ?? Infinity;

/**
 * The session's transcript rows from `fromHostMs` on: the whole file when it is under the read
 * ceiling, else its tail window and the windows before it, read back until one starts at or before
 * `fromHostMs` (session-history.ts readSessionHistoryRange tiles a file by line starts). `halt`
 * throws once the read is past its deadline: checked before each window.
 */
async function readStretch(w: Where, fromHostMs: number, halt: () => void): Promise<ShipStretch> {
  const [h, { DaemonFileReader }] = await Promise.all([import('../session-history.js'), import('../daemon-file-reader.js')]);
  const rows = await h.readSessionHistory(w.sid, w.cwd, w.host, w.outputFile, { skipSubagents: true });
  const found = h.isSourceFoundHistory(rows);
  if (!h.isWindowedHistory(rows)) return { rows, found, covers: true };
  const start = h.historyWindowStart(rows);
  // Laid on the same bounds as older pages (session-history-pages.ts), and at most half what the reader
  // takes in one read: a window owns the lines that start in it, so its last line runs past its end.
  const size = Math.max(1, Math.min(WINDOW_BYTES, Math.floor(DaemonFileReader.maxReadBytes() / 2)));
  let earliest = firstStamp(rows);
  let at = start?.byte;
  let all = rows;
  let back = 0;
  while (!(earliest <= fromHostMs) && at !== undefined && at > 0 && back < MAX_BACK_BYTES) {
    halt();
    const begin = Math.floor((at - 1) / size) * size;
    const range = await h.readSessionHistoryRange(w.sid, w.cwd, w.host, begin, at);
    // Unreadable, or the file was replaced since its tail was read: the stretch is not known.
    if (!range || (start?.epoch !== undefined && range.epoch !== undefined && !sameStreamEpoch(range.epoch, start.epoch))) return { rows: all, found, covers: false };
    if (range.messages.length) { all = [...range.messages, ...all]; earliest = Math.min(earliest, firstStamp(range.messages)); }
    back += at - begin;
    at = begin;
  }
  return { rows: all, found, covers: earliest <= fromHostMs || at === 0 };
}

/** One subagent's rows (its flat transcript, else a dynamic workflow's), or null when neither is found. */
async function readSubagent(w: Where, agentId: string): Promise<SessionHistoryMessage[] | null> {
  const { readSingleSubagentHistory } = await import('../session-history.js');
  const flat = await readSingleSubagentHistory(w.sid, agentId, w.cwd, w.host);
  if (flat.length) return flat;
  const workflow = await readSingleSubagentHistory(w.sid, agentId, w.cwd, w.host, true);
  return workflow.length ? workflow : null;
}

/** A subagent's call (Task or Agent) whose transcript is its own file: a team agent (`name@team`) runs as its own session. */
const agentOf = (t: SessionHistoryTool): string | null =>
  (t.name === 'Task' || t.name === 'Agent') && t.agentId && !t.agentId.includes('@') ? t.agentId : null;

/**
 * Record each command of session `sid` that shipped from `sinceMs` (the Mac's clock; absent: the
 * session's start) to `untilHostMs` (the close's call, host clock), as `taskId`'s ships. Only with the
 * real-use watch on (the record that reads ships). Throws ShipsUnknown when that cannot be known, or
 * not yet (`notYet`: its host answers no read now, or the read is under way): one read per held close,
 * which this try waits for TRY_WAIT_MS and a later try takes on.
 */
export async function catchUpShips(o: CatchUp): Promise<number> {
  const { realUseOn } = await import('../usage-watch/runtime.js');
  if (!(await realUseOn())) return 0;
  const now = Date.now();
  for (const [k, r] of reads) if (r.ended !== undefined && now - r.ended > READ_KEPT_MS) reads.delete(k);
  // No host name in it: a daemon reached under two names drains one journal, and each name started its own read.
  const key = `${o.sid}|${o.taskId}|${o.untilHostMs}`;
  let read = reads.get(key);
  if (!read) reads.set(key, (read = startRead(o)));
  await withDeadline(read.done, readers.waitMs ?? TRY_WAIT_MS, () => undefined);
  // Not ended: its answer is not here yet (no try), also past its deadline, where it stops only at its
  // next step and the host call it waits in may still end as a link failure. Its end says which it was.
  if (read.ended === undefined) throw new ShipsUnknown(read.stopped ?? 'its transcript was still being read', { notYet: true });
  // Its answer is this try's: a try after it reads anew.
  reads.delete(key);
  if (read.err !== undefined) throw read.err;
  return read.found ?? 0;
}

/** Start the read of one held close, bounded by its deadline: past it, it stops at its next step. */
function startRead(o: CatchUp): Read {
  const ms = readers.deadlineMs ?? SHIPS_READ_MS;
  const read: Read = { done: Promise.resolve() };
  const cap = setTimeout(() => { read.stopped = `the read did not answer within ${Math.ceil(ms / 1000)} s`; }, ms);
  cap.unref?.();
  const halt = (): void => { if (read.stopped) throw new ShipsUnknown(read.stopped); };
  read.done = record(o, halt).then(
    (found) => { read.found = found; },
    // Any failure of the read is not knowing: the close waits apart (never an error line), as above.
    // Its host away now (a link failure, a host that answers no read yet) is not the read failing for itself.
    (err: unknown) => { read.err = err instanceof ShipsUnknown ? err : new ShipsUnknown(err instanceof Error ? err.message : String(err), { notYet: isHostAwayError(err) }); },
  ).finally(() => {
    clearTimeout(cap);
    read.ended = Date.now();
  });
  return read;
}

async function record(o: CatchUp, halt: () => void): Promise<number> {
  const [{ getSessionByClaudeId }, ships] = await Promise.all([import('../session-tracker.js'), import('../usage-watch/ships.js')]);
  const session = await getSessionByClaudeId(o.sid);
  if (!session) throw new ShipsUnknown(`the Walnut server has no record of session ${o.sid}`);
  const where: Where = { sid: o.sid, ...(session.cwd ? { cwd: session.cwd } : {}), host: session.host || o.host, ...(session.outputFile ? { outputFile: session.outputFile } : {}) };
  // The Mac's `since` on the host's clock, as every transcript time is.
  const fromHostMs = typeof o.sinceMs === 'number' ? o.sinceMs - o.offsetMs : -Infinity;
  const untilMs = o.untilHostMs + AFTER_CALL_MS;
  const stretch = await (readers.stretch ?? readStretch)(where, fromHostMs, halt);
  if (!stretch.found) throw new ShipsUnknown('its transcript was not found');
  if (!stretch.covers) throw new ShipsUnknown('its transcript could not be read back to when the server went away');
  let found = 0;
  const take = (t: SessionHistoryTool, at: number): void => {
    const command = t.name === 'Bash' && typeof t.input?.command === 'string' ? t.input.command : '';
    const how = command && t.toolUseId ? ships.shipOfCommand(command) : null;
    if (!how) return;
    // The session's work for another task before (its key recorded there online) stays that task's.
    const owner = ships.shipTaskOf(t.toolUseId!);
    if (owner && owner !== o.taskId) return;
    const cut = typeof t.resultChars === 'number' && typeof t.result === 'string' && t.resultChars > t.result.length;
    const state = t.result === undefined ? 'started' : ships.shipFailed(t.result, { whole: !cut }) ? 'failed' : 'done';
    ships.recordShip({ taskId: o.taskId, key: t.toolUseId!, at: at + o.offsetMs, how, state });
    // A land the runner saw start before the Mac went away, its result read only now.
    if (state !== 'started') ships.settleStartedShip(o.taskId, t.toolUseId!, state);
    found++;
  };
  const walk = async (rows: readonly SessionHistoryMessage[], depth: number): Promise<void> => {
    for (const m of rows) {
      const at = stampOf(m);
      if (!Number.isFinite(at) || at > untilMs) continue;
      for (const t of m.tools ?? []) {
        if (at >= fromHostMs) take(t, at);
        // A subagent's own calls: inline (an older transcript), else its own transcript.
        if (depth >= 2 || at < fromHostMs - AGENT_RUN_MS) continue;
        if (t.childMessages?.length) { await walk(t.childMessages, depth + 1); continue; }
        const agentId = agentOf(t);
        if (!agentId) continue;
        halt();
        const sub = await (readers.subagent ?? readSubagent)(where, agentId);
        if (!sub) throw new ShipsUnknown(`the transcript of its subagent ${agentId} was not found`);
        await walk(sub, depth + 1);
      }
    }
  };
  await walk(stretch.rows, 0);
  if (found) log.task.info('held close: ships of the session while the Mac was away recorded', { taskId: o.taskId, sessionId: o.sid, ships: found });
  return found;
}
