/**
 * The org's agents follow a new leader (docs/reference/leader-switch.md, "Org nodes follow the leader"; design:
 * leader switch, section 11). After a switch between machines the old leader is a host of the new one, and every
 * session of its own daemon stays on it (session-hosts.ts), except those in the data home, which follow the
 * switch itself (home-sessions.ts: Main, Ask Walnut). A VP or lead runs in its own task folder, so it stays on the
 * old machine. This job, on the new leader once the switch committed, moves each of them here, one at a time:
 *
 *   - which:  every lead (a VP is one) whose conversation is on the old machine's host key, as the promotion named
 *             it (PromotedRecord.oldMachineHost). A router's area conversation already runs on the leader's own
 *             daemon (session-hosts.ts) and is not moved; Main and every session in the data home moved with
 *             the switch; any other task stays where it runs (it may need that machine);
 *   - how:    the task move (task_move, engine-switch.ts), to this machine's own daemon, with Claude Code's own
 *             records (`carryRecords`, transfer/engine-records.ts). A move waits for the node's turn to end; a
 *             start whose answer is lost waits until its owner confirms, never back to the old session meanwhile
 *             (engine-switch-records.ts). It starts the new session with no message: the next message reads it;
 *   - order:  one new move at a time, never beside one that runs; idle nodes before one in a turn, whose move waits
 *             for the turn's end (never cut) and holds no other node up meanwhile, so it may run beside a later one
 *             once that turn ends; the old machine's link is waited for first (a Mac asleep), never a move from a
 *             "lost" host that would leave its work behind. After an automatic takeover (switch/takeover-job.ts) the
 *             old machine may never come back: once it is known gone (sessions/host-lost.ts hostGone), each node moves
 *             from Walnut's own copy of its conversation (engine-switch.ts from_host_lost), without Claude Code's own
 *             records, and its why says so. Its old CLI is stopped when that machine connects again (the lost
 *             host's stop); this job never moves it twice. The takeover names the old machine only when the new
 *             leader's config names it as a host (the reverse standby host): with none, this job does not run;
 *   - record: `local/leader-switch/agents-follow.json` (this machine's, never copied): each node's state, so a
 *             restart goes on where it was, and `walnut leader switch --status` and GET /api/leader/agents-follow
 *             show it. A node that could not move stays on the old machine, working as before, with why.
 *
 * Runs only with the switchable_leader experiment on (the server wires it beside the switch's own boot step) and
 * only for a switch that committed here (`led`). It starts no move once this server stops or a switch away from
 * this machine began its stop (homeWritesStopped, a gated writer in the leader's clock table).
 */
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import type { Task } from '../types.js';
import type { MissedPiece } from '../transfer/engine-records.js';

export type FollowState = 'queued' | 'waiting' | 'moving' | 'moved' | 'stayed';

/**
 * How a node that stayed ended (Settings' card reads it, never `why`): `not_moved` its move was refused or failed,
 * `no_move` there was nothing to move (no conversation any more, or it runs on another machine: `host`), `not_known`
 * its conversation could not be read, so where it runs is not known. A record written before it has none.
 */
export type FollowOutcome = 'not_moved' | 'no_move' | 'not_known';

/**
 * What a node still under way waits for: `link` the old machine to connect (after a takeover, or to be known gone),
 * `turn` its current turn to end, `retry` a try that may pass, again a minute later (`errorCode` says what the last
 * one answered), `read` its conversation, which could not be read yet (`reads` rounds failed).
 */
export type FollowWait = 'link' | 'turn' | 'retry' | 'read';

/** One piece of Claude Code's records that stayed on the old machine (transfer/engine-records.ts MissedPiece). */
export type StayedPiece = MissedPiece;

export interface FollowNode {
  taskId: string;
  title: string;
  state: FollowState;
  at: string;
  /** The session it had on the old machine, and the one it has here once moved. */
  fromSession?: string;
  /** Rounds of looks at its conversation that could not read it (a short outage of the session store). */
  reads?: number;
  toSession?: string;
  /** The task move that runs it (Task.engine_switch.id). */
  moveId?: string;
  tries: number;
  /** Why it waits, or why it stayed. */
  why?: string;
  wait?: FollowWait;
  outcome?: FollowOutcome;
  /** The last try's refusal (Task.engine_switch.error_code, or the code a refusal answered with). */
  errorCode?: string;
  /** That try had stopped the old session before it failed, and put it back (engine-switch.ts old_stopped); unset:
   *  it was refused before the old session was touched. */
  oldStopped?: boolean;
  /** Where its session runs now, when that is known: a host key, `__local__` for this machine. */
  host?: string;
  /** A moved node: the new session continues the old one (`continued`, the move's second tier) or has it as text. */
  session?: 'continued' | 'text';
  /** Claude Code's records came: memory files there, what did not come in words, and each piece that stayed (`stayed`;
   *  absent on a record written before it). */
  records?: { memory: number; missed: string[]; stayed?: StayedPiece[] };
  /** None of Claude Code's records came, and why: `host_lost`, the old machine could not be reached (from_host_lost). */
  recordsNotCarried?: 'host_lost';
}

export interface FollowRecord {
  switchId: string;
  oldMachine: string;
  /** The switch was an automatic takeover: a node waits for the old machine to connect, or to be known gone. */
  takeover?: boolean;
  startedAt: string;
  doneAt?: string;
  nodes: FollowNode[];
}

export function followFile(home: string): string {
  return path.join(home, 'local', 'leader-switch', 'agents-follow.json');
}

export function readFollow(home: string): FollowRecord | null {
  try { return JSON.parse(fs.readFileSync(followFile(home), 'utf8')) as FollowRecord; } catch { return null; }
}

/** The record for a reader that must tell "none yet" from "one that could not be read" (the route, a status card). */
export async function readFollowState(home: string): Promise<{ follow: FollowRecord | null; error?: string }> {
  let text: string;
  try { text = await fs.promises.readFile(followFile(home), 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { follow: null };
    return { follow: null, error: `the record could not be read: ${err instanceof Error ? err.message : String(err)}` };
  }
  try { return { follow: JSON.parse(text) as FollowRecord }; } catch (err) {
    return { follow: null, error: `the record could not be parsed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function writeFollow(home: string, r: FollowRecord): void {
  const file = followFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  fs.renameSync(tmp, file);
}

/** What the job reads and does (the real ones by default; tests give their own). */
export interface FollowDeps {
  /** `takeover`: the lead was taken over automatically (its id has the takeover prefix), not handed over. */
  promoted(home: string): { switchId: string; state?: string; oldMachineHost?: string; takeover?: boolean } | null;
  committed(home: string, switchId: string): Promise<boolean | 'wait'>;
  /** The org's leads (VPs included), not routers, not Main. */
  leads(): Promise<Task[]>;
  conversation(taskId: string): Promise<{ claudeSessionId: string; host?: string | null; engine?: string } | undefined>;
  linked(host: string): boolean;
  /** Whether the host is gone, so its work may go on here without it (sessions/host-lost.ts hostGone). */
  gone(host: string): Promise<{ gone: true } | { gone: false; why: string }>;
  /** The node's session runs a turn (or has a message waiting): its move would wait for it. */
  busy(taskId: string): Promise<boolean>;
  move(taskId: string, engine: string): Promise<{ state: string; switchId: string; sessionId?: string }>;
  switchOf(taskId: string): Promise<Task['engine_switch'] | undefined>;
  sleep(ms: number): Promise<void>;
  stopping(): boolean;
}

const LOCAL = new Set(['', '__local__']);
const norm = (h: string | null | undefined) => (h && !LOCAL.has(h) ? h : '__local__');
/** Failures a later try may get past (a start that failed, a cut run, a move already under way, an old session whose host did not confirm its stop yet). */
const RETRY_CODES = new Set(['start_failed', 'move_failed', 'server_restarting', 'switch_in_progress', 'switch_pending', 'host_unreachable', 'queue_not_stored', 'old_session_live', 'disk_full']);
const MAX_TRIES = 3;
const LINK_WAIT_MS = 30_000;
const POLL_MS = 5_000;
const COMMIT_POLL_MS = 5_000;

const running = new Map<string, Promise<FollowRecord | null>>();

/** Between two rounds of looks at a conversation that could not be read (a short outage of the session store). */
const READ_RETRY_MS = 60_000;

/**
 * A node's conversation, read again on a failed read (a failed read is never "no conversation"): undefined when it has
 * none, `{ error }` when it still could not be read after MAX_TRIES looks, or `{ stopping }` when this server stops
 * meanwhile (the caller writes nothing: the next boot looks again).
 */
async function readConversation(d: FollowDeps, taskId: string): Promise<Awaited<ReturnType<FollowDeps['conversation']>> | { error: string } | { stopping: true }> {
  for (let n = 1; ; n++) {
    try { return await d.conversation(taskId); } catch (err) {
      if (d.stopping()) return { stopping: true };
      if (n >= MAX_TRIES) return { error: err instanceof Error ? err.message : String(err) };
      await d.sleep(POLL_MS);
    }
  }
}
/** Why a node whose conversation could not be read after every round stays (it is not known where it runs). */
const unreadable = (error: string, rounds: number) => `Its conversation could not be read (${error}; ${rounds} rounds of looks), so it was not moved; it is not known where it runs.`;

/** Start the job for `home` in the background when a switch committed here and its nodes have not all settled. */
export function startAgentsFollow(home: string, deps?: Partial<FollowDeps>): Promise<FollowRecord | null> {
  const on = running.get(home);
  if (on) return on;
  const run = followAgents(home, deps).catch((err: unknown) => {
    log.session.warn('leader switch: the org nodes\' move to this machine failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }).finally(() => running.delete(home));
  running.set(home, run);
  return run;
}

export async function followAgents(home: string, partial: Partial<FollowDeps> = {}): Promise<FollowRecord | null> {
  const d: FollowDeps = { ...(await defaultDeps()), ...partial };
  const p = d.promoted(home);
  // Promoted here (the server runs from then on) or led: the commit decides; never while promoting.
  if (!p || (p.state !== 'led' && p.state !== 'promoted') || !p.oldMachineHost) return null;
  let rec = readFollow(home);
  if (rec?.switchId === p.switchId && rec.doneAt) return rec;
  // The commit may land after this boot's look: waited for, as the moved sessions' records are (placeAfterCommit),
  // and then for the target job's `led` (its steps after the commit set the old machine up as a host of this one).
  for (let n = 0; ; n++) {
    const v = await d.committed(home, p.switchId);
    const now = d.promoted(home);
    if (v === true && now?.switchId === p.switchId && now.state === 'led') break;
    if (v === false || d.stopping() || now?.switchId !== p.switchId) {
      log.session.info('leader switch: the org nodes stay on the old machine: this process will not lead above the switch', { switchId: p.switchId });
      return null;
    }
    if (n === 12) log.session.info('leader switch: the org nodes wait for this switch to be known committed here', { switchId: p.switchId });
    await d.sleep(COMMIT_POLL_MS);
  }
  const oldMachine = p.oldMachineHost;
  if (rec?.switchId !== p.switchId) {
    // Chosen once per switch: the nodes whose conversation is on the old machine now.
    const nodes: FollowNode[] = [];
    for (const t of await d.leads()) {
      const conv = await readConversation(d, t.id);
      // A stop mid-choice writes nothing: the next boot chooses again.
      if (conv && 'stopping' in conv) return null;
      // One that could not be read is listed, never left out unseen: it is looked at again (followOne), and says why.
      if (conv && 'error' in conv) {
        nodes.push({ taskId: t.id, title: t.title, state: 'queued', at: new Date().toISOString(), tries: 0, wait: 'read', why: `its conversation could not be read yet (${conv.error})` });
        continue;
      }
      if (!conv || norm(conv.host) !== oldMachine) continue;
      nodes.push({ taskId: t.id, title: t.title, state: 'queued', at: new Date().toISOString(), fromSession: conv.claudeSessionId, tries: 0 });
    }
    rec = { switchId: p.switchId, oldMachine, ...(p.takeover ? { takeover: true } : {}), startedAt: new Date().toISOString(), nodes };
    writeFollow(home, rec);
    log.session.info('leader switch: the org nodes on the old machine move here, one at a time', { switchId: p.switchId, oldMachine, nodes: nodes.length });
  }
  const save = () => writeFollow(home, rec!);
  const isOpen = (n: FollowNode) => n.state !== 'moved' && n.state !== 'stayed';
  for (;;) {
    if (!rec.nodes.some(isOpen)) break;
    // A move under way is looked at, never waited on here: one that waits for its node's turn holds nobody up.
    let running = false;
    let pending = false;
    for (const n of rec.nodes.filter((x) => isOpen(x) && x.moveId)) {
      const s = await settled(n, d, set(n, save), oldMachine);
      running ||= s === 'running';
      pending ||= s === 'pending';
    }
    // Then one new move at a time, none beside one that works now: a node with no turn running first; one whose
    // move must wait for its turn (it waits, never cut) only when none is idle and no move waits already.
    const fresh = rec.nodes.filter((x) => isOpen(x) && !x.moveId);
    let next: FollowNode | undefined;
    if (!running) for (const n of fresh) if (!await d.busy(n.taskId).catch(() => false)) { next = n; break; }
    if (!next && !running && !pending) next = fresh[0];
    if (next) await followOne(next, { oldMachine, takeover: !!p.takeover }, d, save);
    else if (rec.nodes.some(isOpen)) await d.sleep(POLL_MS);
    if (d.stopping()) return rec;
  }
  rec.doneAt = new Date().toISOString();
  save();
  log.session.info('leader switch: the org nodes settled', { switchId: rec.switchId, moved: rec.nodes.filter((n) => n.state === 'moved').length, stayed: rec.nodes.filter((n) => n.state === 'stayed').length });
  return rec;
}

type SetNode = (state: FollowState, extra?: Partial<FollowNode>) => void;
/** A refusal's words, then where the node works now, as two sentences (a refusal may end without its period). */
const staysOn = (why: string, where: string): string => `${why.trim().replace(/[.!?]*$/, '.')} It works on ${where} as before.`;
/** A new state: what it waited for is over unless `extra` says it waits again. */
const set = (n: FollowNode, save: () => void): SetNode => (state, extra = {}) => { Object.assign(n, { state, at: new Date().toISOString(), wait: undefined, ...extra }); save(); };
/** How a node that stayed after a try ended: refused or failed, on the old machine, the try's code and whether it had stopped the old session. */
const notMoved = (oldMachine: string, code: string | undefined, oldStopped: boolean | undefined): Partial<FollowNode> =>
  ({ outcome: 'not_moved', host: oldMachine, errorCode: code, oldStopped: oldStopped || undefined });

/** Start one node's move (or settle why it does not move); a move that waits for its turn is left to the loop. */
async function followOne(n: FollowNode, at: { oldMachine: string; takeover: boolean }, d: FollowDeps, save: () => void): Promise<void> {
  const { oldMachine } = at;
  const setN = set(n, save);
  for (;;) {
    if (d.stopping()) return;
    const conv = await readConversation(d, n.taskId);
    if (conv && 'stopping' in conv) return;
    if (conv && 'error' in conv) {
      // A short outage of the store is looked at again a few rounds later; only then does the node stay.
      n.reads = (n.reads ?? 0) + 1;
      if (n.reads >= MAX_TRIES) return setN('stayed', { why: unreadable(conv.error, n.reads), outcome: 'not_known' });
      setN('queued', { why: `its conversation could not be read yet (${conv.error}); looked at again`, wait: 'read' });
      await d.sleep(READ_RETRY_MS);
      continue;
    }
    if (!conv) return setN('stayed', { why: 'it has no conversation any more', outcome: 'no_move' });
    // Chosen while its conversation could not be read: the one it has now is the one that moves.
    if (!n.fromSession && norm(conv.host) === oldMachine) { n.fromSession = conv.claudeSessionId; save(); }
    if (norm(conv.host) !== oldMachine) {
      // Moved by hand: how its conversation and records came is in that move's own record, not this one's.
      return !!n.fromSession && conv.claudeSessionId !== n.fromSession && norm(conv.host) === '__local__'
        ? setN('moved', { toSession: conv.claudeSessionId, why: 'it was already moved here', host: '__local__' })
        : setN('stayed', { why: `its conversation is on ${norm(conv.host) === '__local__' ? 'this machine' : conv.host} now, not the old machine`, outcome: 'no_move', host: norm(conv.host) });
    }
    // A switch's old machine comes back (a Mac asleep): waited for. A takeover's may not: once it is gone, the move
    // goes on without it (engine-switch.ts checks the same verdict again and records from_host_lost).
    const g = d.linked(oldMachine) ? null : at.takeover ? await d.gone(oldMachine).catch((err: unknown) => ({ gone: false as const, why: String(err) })) : { gone: false as const, why: '' };
    if (g && !g.gone) {
      if (n.state !== 'waiting') setN('waiting', { why: at.takeover ? `waiting for ${oldMachine} to connect, or to be known gone (${g.why})` : `waiting for ${oldMachine} to connect`, wait: 'link' });
      await d.sleep(LINK_WAIT_MS);
      continue;
    }
    if (n.tries >= MAX_TRIES) return setN('stayed', { why: `${n.why ?? 'the move did not go through'} (tried ${n.tries} times); it works on ${oldMachine} as before`, ...notMoved(oldMachine, n.errorCode, n.oldStopped) });
    setN('moving', { tries: n.tries + 1, why: undefined });
    try {
      const r = await d.move(n.taskId, conv.engine ?? 'claude');
      n.moveId = r.switchId;
      save();
      if (r.state === 'done') { await settled(n, d, setN, oldMachine); return; }
      // Pending: its turn is running; the move goes at the turn's end (the loop looks at it, settled()).
      return setN('waiting', { why: 'waiting for its turn to end', wait: 'turn' });
    } catch (err) {
      const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : undefined;
      // A refusal of the move's own run says whether it had stopped the old session (engine-switch.ts fail()).
      const stopped = (err as { oldStopped?: unknown }).oldStopped === true;
      const why = err instanceof Error ? err.message : String(err);
      if (code && RETRY_CODES.has(code)) { setN('moving', { why, wait: 'retry', errorCode: code, oldStopped: stopped || undefined }); await d.sleep(60_000); continue; }
      return setN('stayed', { why: staysOn(why, oldMachine), ...notMoved(oldMachine, code, stopped) });
    }
  }
}

/**
 * One look at the node's move (its own record, Task.engine_switch): done (moved), failed (tried again only when its
 * refusal may pass, else it stays), or still under way: 'running' (it works now) or 'pending' (it waits for its turn).
 */
async function settled(n: FollowNode, d: FollowDeps, setN: SetNode, oldMachine: string): Promise<'settled' | 'running' | 'pending'> {
  const sw = await d.switchOf(n.taskId);
  if (!sw || sw.id !== n.moveId) {
    // Its record is gone or another move replaced it: asked again, from the node's conversation.
    n.moveId = undefined;
    return 'settled';
  }
  if (sw.state === 'done') {
    const r = sw.records;
    setN('moved', {
      ...(sw.session_id ? { toSession: sw.session_id } : {}),
      host: '__local__', errorCode: undefined, oldStopped: undefined,
      // The second tier placed the old transcript, so the new session continues it; else it has it as text.
      session: r?.resumed ? 'continued' : 'text',
      why: sw.from_host_lost
        ? r ? `${oldMachine} was lost, so it moved from this machine's standby copy of its conversation and of Claude Code's own records` : `${oldMachine} was lost, so it moved from Walnut's own copy of its conversation: Claude Code's own records (its memory, subagents and task list) did not come`
        : undefined,
      // Memory files there: the ones placed and the ones already there the same. Each piece that stayed, by kind
      // (an engine record from before pieces were kept, with sentences only, leaves them unknown).
      ...(r ? { records: { memory: (r.memory?.placed ?? 0) + (r.memory?.same ?? 0), missed: r.missed.slice(0, 20), ...(r.missedPieces || !r.missed.length ? { stayed: (r.missedPieces ?? []).slice(0, 20) } : {}) } } : {}),
      ...(!r && sw.from_host_lost ? { recordsNotCarried: 'host_lost' as const } : {}),
    });
    return 'settled';
  }
  if (sw.state === 'failed') {
    n.moveId = undefined;
    const why = sw.error ?? 'the move failed';
    if (sw.error_code && !RETRY_CODES.has(sw.error_code)) setN('stayed', { why: staysOn(why, 'the old machine'), ...notMoved(oldMachine, sw.error_code, sw.old_stopped) });
    else setN('queued', { why, wait: 'retry', errorCode: sw.error_code, oldStopped: sw.old_stopped || undefined });
    return 'settled';
  }
  return sw.state === 'pending' ? 'pending' : 'running';
}

async function defaultDeps(): Promise<FollowDeps> {
  const [{ getConnectedDaemonConnection }, { isServerStopping }, { readPromoted }, { TAKEOVER_ID_PREFIX }] = await Promise.all([
    import('../../providers/daemon-connection.js'), import('../server-stopping.js'), import('../leader/switch/records.js'), import('../leader/switch/ticket.js'),
  ]);
  return {
    promoted: (home) => {
      const p = readPromoted(home);
      return p ? { switchId: p.switchId, ...(p.state ? { state: p.state } : {}), ...(p.oldMachineHost ? { oldMachineHost: p.oldMachineHost } : {}), ...(p.switchId.startsWith(TAKEOVER_ID_PREFIX) ? { takeover: true } : {}) } : null;
    },
    committed: async (home, id) => (await import('../leader/switch/home-session-runtime.js')).committedHere(home, id),
    leads: async () => {
      const { orgTasks } = await import('./org-store.js');
      return (await orgTasks()).filter((t) => t.org_role === 'lead');
    },
    conversation: async (taskId) => (await import('../sessions/task-session-claim.js')).taskConversation(taskId),
    // The old machine's daemon answers this server (it is a host of this leader now).
    linked: (host) => !!getConnectedDaemonConnection(host),
    gone: async (host) => {
      const v = await (await import('../sessions/host-lost.js')).hostGone(host, { target: '__local__' });
      return v.gone ? { gone: true } : { gone: false, why: v.why };
    },
    busy: async (taskId) => {
      const [{ taskConversation }, { sessionBusy }] = await Promise.all([import('../sessions/task-session-claim.js'), import('../sessions/engine-switch.js')]);
      const conv = await taskConversation(taskId);
      return !!conv && sessionBusy(conv);
    },
    move: async (taskId, engine) => {
      const { requestEngineSwitch } = await import('../sessions/engine-switch.js');
      return requestEngineSwitch({
        taskId, engine: engine as never, host: '__local__', source: 'leader-follow', carryRecords: true,
        reason: 'the leader moved to this machine',
      });
    },
    switchOf: async (taskId) => (await (await import('../task-manager.js')).getTask(taskId).catch(() => null))?.engine_switch,
    sleep: (ms) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); }),
    // A switch away from this machine began its stop: no move starts (the next leader runs its own follow).
    stopping: () => isServerStopping() || homeWritesStopped(),
  };
}
