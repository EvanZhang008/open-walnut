/**
 * Paced resumes: while a host has no room, a message no person sent does not start a stopped
 * session's process there. It stays in the session's durable queue, pending, and the waiting
 * sessions go on one by one, the one with the oldest message first, as the host gets room.
 * Behind the experiment `paced_resumes`; off, nothing here holds anything.
 *
 * Why: the limit on automatic starts (host-admission.ts) covers new starts only. A wave of messages
 * that each resume a stopped session passes it, and a machine that is already short of memory gets
 * every one of those processes at once.
 *
 * Room is host-admission.ts's: the same view, the same per-host lock and the same slots, so starts,
 * resumes and a restart's recovery (session-auto-recover.ts, which asks recoveryMayGo) share one
 * room and never add up. A resume that goes holds its slot until its session runs or its delivery
 * failed (settlePermits).
 *
 * A restart empties the map and frees the memory of every process it ended, so the host looks roomy
 * while a whole backlog asks at once. What waited before this server started (upSince) therefore goes
 * through the same clock even with room: one by one, the oldest first.
 *
 * Decided from records only, never from a message's words. At once, as with the switch off
 * (goesAtOnce): a person's message, Restart, Retry or Start now, and every held row of that session
 * with it (the person's words lead the line, person-words-first.ts, the held rows follow in order); a session of Main or a lead (a VP is one); a session that runs already; a
 * health alarm's word to its owner; Walnut's own moves; a row whose sender is not known. Work declared
 * to relieve that very host (Task.relief) goes at once too, through the host's one reserved slot
 * (host-relief.ts); while another task holds the reserve it waits in line.
 *
 * Nothing waits for ever: while the host stays full the oldest still goes every DRIP_MS, and a load
 * nobody can read is no reason to wait (host-admission.ts hasRoom).
 *
 * No second store: which sessions wait is read from the queue. The map here is an index of it, and
 * after a restart the runner's own pass over pending queues (processNext) asks for each session
 * again, which fills it. The task's `start_queue` entry (`paced`) only shows the wait.
 *
 * The runner asks at the two places every delivery passes (claude-code-session.ts SESSION_SEND and
 * processNextNow) and once more where a live-looking session turns out to have no process;
 * tests/core/sessions/resume-pace-guard.test.ts lists every way a stopped session can be started.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { experimentCache } from '../experimental-cache.js';
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { keepStoreWork } from '../../lib/kept-work.js';
import { BACKLOG_REASON, SPACED_REASON } from '../../lib/room-wait-words.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import type { SessionRecord, Task } from '../types.js';
import type { QueuedMessage } from '../session-queue-store.js';
import { admitHostStart, EARLIER_STARTS_REASON, fullReason, HostsFullError, isOwnMove, LOCAL_HOST, meansHost, queuedStartFirst, roomView, slotHoldersOn, type ReleaseSlot } from './host-admission.js';
import { _resetHostReliefForTesting, reserveIsFree, takeReliefSlot } from './host-relief.js';
import { cliHostOf, judgedByHost } from './session-row-owner.js';
import { heldByPersonStop } from './person-stop.js';
import { isPersonSource, releasedRowSource } from './send-sent-by.js';
import { hideResumeWait, showResumeWait, writeLine } from './resume-pace-view.js';

const paced = experimentCache('paced_resumes');

/** How often waiting sessions and the ones on their way are looked at. */
export const PACE_TICK_MS = 5_000;
/**
 * Between two resumes on one host while it has room. A process takes some seconds to show in the
 * host's load and memory: resumes closer together would all read the room the first one took.
 */
export const RESUME_STAGGER_MS = 15_000;
/**
 * On a host that stays full, the oldest waiting session goes this often anyway. Three minutes is
 * slow enough that a turn or two can end between resumes (so a full host does not get fuller), and
 * bounds the wait: 60 waiting sessions are all through in 3 hours.
 */
export const DRIP_MS = 3 * 60_000;
/** The next resume waits for the last one to be up, at most this long: a slow start holds nobody else longer. */
export const SETTLE_GAP_MS = 60_000;
/** A resume that came to nothing (no process, no error) gives its slot back after this. */
export const PERMIT_MAX_MS = 10 * 60_000;
/** A slot taken before its message is stored (recovery, Start now) is kept this long for it. */
const ROW_DUE_MS = 30_000;
/** A session that just came up is counted this long: its record may not say it is in a turn yet. */
const SLOT_HOLD_MS = 60_000;
/** How long a session's last go counts for its place in the line. */
const TRIED_KEEP_MS = 12 * 60 * 60_000;
/** The reason a wait shows is written again at most this often a host: it holds numbers that move all the time. */
export const REASON_EVERY_MS = 60_000;
/** Waiting sessions looked at in one pass: with more, each is looked at every few passes. */
const SIFT_PER_LAP = 60;
/** A restart's recovery that asked for room this recently is still waiting for it. */
const RECOVERY_ASK_MS = 45_000;

interface Waiting {
  sessionId: string;
  taskId?: string;
  host: string;
  /** Its oldest pending message (ms). */
  since: number;
  /** Its record looked live but no process took the write: the record is no sign that it runs. */
  refused: boolean;
}
interface Permit {
  host: string;
  at: number;
  release: ReleaseSlot;
  paced: boolean;
  /** As Waiting.refused: only its delivered rows say that it came up. */
  refused: boolean;
  /** Its message is not stored yet. */
  rowDue: boolean;
}
interface HostClock { next: number; released: number; last?: 'pace' | 'recovery'; reason: string; /** The reason the waits show, and since when. */ said: string; saidAt: number }

/** Sessions whose messages wait for room. An index of the queue, never the record of it. */
const waiting = new Map<string, Waiting>();
/** Sessions let go whose process is not up yet: every gate on their way passes. */
const permits = new Map<string, Permit>();
const clocks = new Map<string, HostClock>();
/** When a session last had its go. One that fails goes behind the others, or it would take every turn. */
const triedAt = new Map<string, number>();
const recoveryAsked = new Map<string, number>();
const gates = new Map<string, Promise<unknown>>();
/** When this server started (this module loads later, with the first message): one older than that is the backlog a restart left. */
let upSince = Date.now() - process.uptime() * 1_000;
/** Where the next pass over the waiting sessions starts (SIFT_PER_LAP). */
let siftFrom = 0;

/** One decision per session at a time: the sender's look and the runner's gate must agree. */
function inLine<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const run = (gates.get(sessionId) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(() => {}, () => {});
  gates.set(sessionId, tail);
  void tail.then(() => { if (gates.get(sessionId) === tail) gates.delete(sessionId); });
  return run;
}

function clockOf(host: string): HostClock {
  let c = clocks.get(host);
  if (!c) { c = { next: 0, released: Date.now(), reason: '', said: '', saidAt: 0 }; clocks.set(host, c); }
  return c;
}

/** Its process runs, or its first start is still on its way: a message starts nothing. */
function runsNow(rec: SessionRecord): boolean {
  if (rec.process_status === 'running' || rec.process_status === 'idle') return true;
  return !rec.pid && (rec.status_reason === 'awaiting_spawn' || rec.status_reason === 'spawn_outcome_unknown');
}

async function recordOf(sessionId: string): Promise<SessionRecord | null> {
  return (await import('../session-tracker.js')).getSessionByClaudeId(sessionId);
}

async function taskOf(rec: SessionRecord): Promise<Task | null> {
  if (!rec.taskId) return null;
  return (await import('../task-manager.js')).getTask(rec.taskId).catch(() => null);
}

async function openRows(sessionId: string): Promise<{ pending: QueuedMessage[]; writing: QueuedMessage[] }> {
  const rows = await (await import('../session-message-queue.js')).getQueue(sessionId);
  return { pending: rows.filter((r) => r.status === 'pending'), writing: rows.filter((r) => r.status === 'processing') };
}

const oldestOf = (rows: QueuedMessage[]): number => Math.min(...rows.map((r) => Date.parse(r.enqueuedAt) || Date.now()));
const slotOf = (sessionId: string, taskId: string | undefined): string => taskId ?? `sid:${sessionId}`;

/** A source that never waits. Recovery is not one: it asks for room itself (recoveryMayGo). */
export async function sourceGoes(source: string | undefined): Promise<boolean> {
  if (!source || source === 'auto-recover') return false;
  if (isPersonSource(source) || source === 'web-ui-retry' || isOwnMove(source)) return true;
  return source === (await import('../health-monitor/fix-task.js')).FIX_SEND_SOURCE;
}

/** Why this session's messages go at once, or null (the header's list). */
async function goesAtOnce(rec: SessionRecord, source: string | undefined, rows: readonly Pick<QueuedMessage, 'sentBy' | 'sentAs'>[]): Promise<string | null> {
  if (await sourceGoes(source)) return `sent by ${source}`;
  for (const r of rows) {
    if (r.sentBy !== 'agent') return r.sentBy === 'person' ? 'a person\'s message' : 'its sender is not known';
    if (await sourceGoes(r.sentAs?.source)) return `sent by ${r.sentAs!.source}`;
  }
  if (!rec.taskId) return null;
  const task = await taskOf(rec);
  // A task this server holds no copy of may be a lead's.
  if (!task) return 'its task is not known here';
  if (task.org_role === 'main' || task.org_role === 'lead') return `the session of ${task.org_role === 'main' ? 'Main' : 'a lead'}`;
  return null;
}

/** This session's task when it is declared to relieve the very host the session runs on, else null. */
async function reliefOf(rec: SessionRecord): Promise<Task | null> {
  const task = await taskOf(rec);
  if (!task) return null;
  return task.phase !== 'COMPLETE' && meansHost(task.relief?.host, cliHostOf(rec)) ? task : null;
}

/** Would such work go at once now? Only asked; reliefSlot takes it. */
async function reliefGoes(rec: SessionRecord): Promise<boolean> {
  const task = await reliefOf(rec);
  return !!task && reserveIsFree(cliHostOf(rec), task.id);
}

/** Its slot: an ordinary one, else the host's one reserve. Null: it is no such work, or another task holds the reserve. */
async function reliefSlot(rec: SessionRecord): Promise<ReleaseSlot | null> {
  const task = await reliefOf(rec);
  if (!task) return null;
  try {
    return await takeReliefSlot(task.id, cliHostOf(rec), { automatic: true });
  } catch (err) {
    if (err instanceof HostsFullError) return null;
    throw err;
  }
}

/** A session its host runs and judges: that host's own server delivers to it, and asks this gate there. */
const onItsHost = (rec: SessionRecord): boolean => judgedByHost(rec) && cliHostOf(rec) !== LOCAL_HOST;

/** Held by something else, whose own rule ends it (a person's Stop, a wait for a Mac). */
async function heldElsewhere(rec: SessionRecord): Promise<boolean> {
  if (rec.archived || heldByPersonStop(rec)) return true;
  const entry = (await taskOf(rec))?.start_queue;
  return !!entry && entry.held_session === rec.claudeSessionId && !entry.paced;
}

/**
 * The runner's gate: true when this session's messages wait. `refused`: its record looked live and
 * the write found no process, so this delivery would start one. Any error lets the message go.
 */
export async function resumeWaits(sessionId: string, source: string | undefined, opts: { refused?: boolean } = {}): Promise<boolean> {
  if (!await pacedOn()) return false;
  return inLine(sessionId, () => decide(sessionId, source, opts.refused === true)).catch((err) => {
    log.session.warn('paced resume: the gate could not decide; the message goes', { sessionId, error: err instanceof Error ? err.message : String(err) });
    return false;
  });
}

async function decide(sessionId: string, source: string | undefined, refused: boolean): Promise<boolean> {
  if (permits.has(sessionId)) return false;
  const rec = await recordOf(sessionId);
  if (!rec || onItsHost(rec) || await heldElsewhere(rec)) { forget(sessionId); return false; }
  const known = waiting.get(sessionId);
  if (!refused && !known?.refused && runsNow(rec)) { forget(sessionId); return false; }
  const open = await openRows(sessionId);
  // A refused delivery holds its batch as 'processing' until the runner hands it back.
  const rows = refused || known ? [...open.writing, ...open.pending] : open.pending;
  // Nothing to say to it: whoever asked starts nothing here.
  if (rows.length === 0) { forget(sessionId); return false; }
  const host = cliHostOf(rec);
  const slot = slotOf(sessionId, rec.taskId);
  const atOnce = await goesAtOnce(rec, source, rows);
  // Admitted already: a start that continues this conversation took its slot before it sent.
  if (atOnce || slotHoldersOn(host).includes(slot)) {
    letGo(sessionId, host, await admitHostStart(slot, host, { automatic: false }), { refused });
    if (known) log.session.info('paced resume: held messages go at once', { sessionId, host, why: atOnce ?? 'its start was admitted' });
    return false;
  }
  const relief = await reliefSlot(rec);
  if (relief) { letGo(sessionId, host, relief, { refused }); return false; }
  if (!known && ![...waiting.values()].some((w) => w.host === host)) {
    const c = clockOf(host);
    let reason = oldestOf(rows) < upSince ? BACKLOG_REASON : Date.now() < c.next ? c.reason || SPACED_REASON : null;
    if (reason === null) {
      const got = await roomOn(slot, host);
      if (typeof got === 'function') { letGo(sessionId, host, got, { refused }); return false; }
      reason = got.reason;
    }
    // Its first wait here: the drip counts from now, not from a wait of hours ago.
    Object.assign(c, { released: Date.now(), reason, said: reason, saidAt: Date.now() });
  }
  hold({ sessionId, host, since: oldestOf(rows), refused: refused || known?.refused === true, ...(rec.taskId ? { taskId: rec.taskId } : {}) }, rows);
  return true;
}

/** A slot on `host`, or why it has none. */
async function roomOn(slot: string, host: string): Promise<ReleaseSlot | { reason: string }> {
  try {
    return await admitHostStart(slot, host, { automatic: true });
  } catch (err) {
    if (!(err instanceof HostsFullError)) throw err;
    return { reason: err.detail.reason };
  }
}

function hold(w: Waiting, rows: QueuedMessage[]): void {
  const fresh = !waiting.has(w.sessionId);
  waiting.set(w.sessionId, w);
  arm();
  const reason = clockOf(w.host).reason;
  if (fresh) log.session.info('paced resume: a message waits for room on its host', { sessionId: w.sessionId, taskId: w.taskId, host: w.host, reason, rows: rows.length, waiting: waiting.size });
  void keepStoreWork(showResumeWait({ ...w, reason, rowIds: rows.map((r) => r.id) }, () => waiting.has(w.sessionId)));
}

function forget(sessionId: string): void {
  const w = waiting.get(sessionId);
  if (!w) return;
  waiting.delete(sessionId);
  void keepStoreWork(hideResumeWait(sessionId, w.taskId, () => !waiting.has(sessionId)));
}

/** From here every gate on its way passes, and its slot is held until its session is up (settlePermits). */
function letGo(sessionId: string, host: string, release: ReleaseSlot, how: Partial<Pick<Permit, 'paced' | 'refused' | 'rowDue'>> = {}): void {
  permits.get(sessionId)?.release(0);
  permits.set(sessionId, { host, at: Date.now(), release, paced: how.paced === true, refused: how.refused ?? waiting.get(sessionId)?.refused === true, rowDue: how.rowDue === true });
  forget(sessionId);
  arm();
}

/** Send a released session's rows, as their own sends would have. */
async function kick(sessionId: string, rows: QueuedMessage[]): Promise<void> {
  const { waitExitCause } = await import('../task-wait-resume.js');
  const rec = await recordOf(sessionId);
  const task = rec ? await taskOf(rec) : null;
  // A task completed while its message waited stays complete: only a message sent after that reopens it.
  const doneAt = task?.phase === 'COMPLETE' ? Date.parse(task.completed_at ?? '') || 0 : 0;
  const sends = rows.map((r) => (Date.parse(r.enqueuedAt) < doneAt ? { source: 'delivery-retry', endsWait: false }
    : { source: releasedRowSource(r), endsWait: r.sentAs?.endsWait === true }));
  const ending = sends.find((s) => s.endsWait || waitExitCause('session:input', s.source, false) === null);
  const pick = ending ?? sends[0] ?? { source: 'api-agent', endsWait: false };
  bus.emit(EventNames.SESSION_SEND, { sessionId, message: '', ...(ending ? { endsWait: true } : {}) }, ['session-runner'], { source: pick.source });
}

/** Give back the slot of every resume that came up, failed or came to nothing. */
async function settlePermits(now: number): Promise<void> {
  for (const [sid, p] of [...permits]) {
    const rec = await recordOf(sid);
    const { pending, writing } = await openRows(sid);
    const failed = rec?.process_status === 'error' && Date.parse(rec.last_status_change ?? '') > p.at;
    const rows = pending.length + writing.length > 0;
    if (rows) p.rowDue = false;
    const up = !!rec && runsNow(rec) && !(p.refused && rows);
    const due = rows || (p.rowDue && now - p.at < ROW_DUE_MS);
    if (!up && !failed && rec && !rec.archived && due && now - p.at < PERMIT_MAX_MS) continue;
    if (permits.get(sid) !== p) continue;
    permits.delete(sid);
    p.release(up ? SLOT_HOLD_MS : 0);
  }
}

/** Drop what no longer waits and let go at once what may: a person spoke, it runs, it is held elsewhere. */
async function sift(sessionId: string): Promise<void> {
  const w = waiting.get(sessionId);
  if (!w) return;
  const rec = await recordOf(sessionId);
  const { pending, writing } = await openRows(sessionId);
  if (!rec || pending.length + writing.length === 0) { forget(sessionId); return; }
  // Nothing starts an archived session: its messages are set aside with their Retry, and say why.
  // (An engine switch archives the old session first and then moves its messages to the new one.)
  if (rec.archived) {
    const sw = (await taskOf(rec))?.engine_switch?.state;
    if (sw !== 'pending' && sw !== 'switching') await setAside(sessionId);
    return;
  }
  // It moved: that host's own server delivers it, or its line here is another host's.
  if (onItsHost(rec)) { forget(sessionId); await kick(sessionId, pending); return; }
  w.host = cliHostOf(rec);
  const runs = !w.refused && runsNow(rec);
  if (pending.length === 0) {
    // It runs and has its batch, so nothing waits. Else the runner is handing the batch back (decide).
    if (runs) forget(sessionId);
    return;
  }
  const slot = runs || await heldElsewhere(rec) || await goesAtOnce(rec, undefined, pending)
    ? await admitHostStart(slotOf(sessionId, w.taskId), w.host, { automatic: false }) : await reliefSlot(rec);
  if (!slot) { w.since = oldestOf(pending); return; }
  letGo(sessionId, w.host, slot);
  await kick(sessionId, pending);
}

/** The waiting sessions of a host, next first: the oldest message, one that had its go behind the others. */
function lineOn(host: string): Waiting[] {
  const key = (w: Waiting) => Math.max(w.since, triedAt.get(w.sessionId) ?? 0);
  return [...waiting.values()].filter((w) => w.host === host).sort((a, b) => key(a) - key(b) || a.since - b.since);
}

/**
 * One slot for a resume on `host` now, by its clock: spaced, in turn, with room or by the drip. Null: not yet.
 */
async function takeTurn(kind: 'pace' | 'recovery', host: string, slot: string, since: number): Promise<ReleaseSlot | null> {
  const now = Date.now();
  const c = clockOf(host);
  if (now < c.next) return null;
  if ([...permits.values()].some((p) => p.host === host && p.paced && now - p.at < SETTLE_GAP_MS)) return null;
  // Recovery and the waiting messages take turns, so neither keeps the other out.
  const otherWaits = kind === 'pace' ? now - (recoveryAsked.get(host) ?? -Infinity) < RECOVERY_ASK_MS : lineOn(host).length > 0;
  if (c.last === kind && otherWaits) return null;
  // A start that waits for this host since before this message has the next slot.
  let got: ReleaseSlot | { reason: string } = await queuedStartFirst(host, (t) => Date.parse(t.start_queue!.at) < since)
    ? { reason: EARLIER_STARTS_REASON } : await roomOn(slot, host);
  if (typeof got !== 'function') {
    const { isServerStopping } = await import('../server-stopping.js');
    c.reason = got.reason;
    if (now - c.released < DRIP_MS || isServerStopping()) return null;
    log.session.info('paced resume: the host stays full; the oldest goes anyway', { host, slot, reason: got.reason, kind });
    got = await admitHostStart(slot, host, { automatic: false });
  }
  Object.assign(c, { next: now + RESUME_STAGGER_MS, released: now, last: kind });
  if (kind === 'recovery') recoveryAsked.delete(host);
  return got;
}

async function releaseNext(host: string): Promise<void> {
  for (const head of lineOn(host)) {
    const turnOver = await inLine(head.sessionId, async () => {
      if (!waiting.has(head.sessionId)) return false;
      const { pending } = await openRows(head.sessionId);
      // Nothing to send now (its batch is on its way back to the queue): the turn is the next one's.
      // Asked before the turn is taken, or a session in that state would use up every turn of the host.
      if (pending.length === 0) return false;
      const slot = await takeTurn('pace', host, slotOf(head.sessionId, head.taskId), head.since);
      if (!slot) return true;
      triedAt.set(head.sessionId, Date.now());
      log.session.info('paced resume: goes on', { sessionId: head.sessionId, taskId: head.taskId, host, waitedMs: Date.now() - head.since, rows: pending.length, left: waiting.size - 1 });
      letGo(head.sessionId, host, slot, { paced: true });
      await kick(head.sessionId, pending);
      return true;
    });
    if (turnOver) return;
  }
  // Nobody here could use this host's turn: it is the recovery's, which waits for a message's turn to pass.
  clockOf(host).last = 'pace';
}

/** The reason a host's waits show follows its clock's, one task at a time so no pass holds the loop. */
async function sayReason(host: string): Promise<void> {
  const c = clockOf(host);
  if (c.reason === c.said || Date.now() - c.saidAt < REASON_EVERY_MS) return;
  Object.assign(c, { said: c.reason, saidAt: Date.now() });
  for (const w of lineOn(host)) {
    await showResumeWait({ ...w, reason: c.reason }, () => waiting.has(w.sessionId));
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
}

/** One look: settle what is on its way, then at most one resume per host. The switch off lets all go. */
export function paceLap(): Promise<void> {
  return (lap ??= runLap().finally(() => { lap = null; }));
}

async function runLap(): Promise<void> {
  const { demoAdmissionClosed } = await import('./demo-admission.js');
  if (demoAdmissionClosed()) return;
  await settlePermits(Date.now());
  if (!await paced.on()) {
    for (const w of [...waiting.values()]) {
      const { pending } = await openRows(w.sessionId);
      forget(w.sessionId);
      if (pending.length) await kick(w.sessionId, pending);
    }
  }
  const all = [...waiting.keys()];
  if (siftFrom >= all.length) siftFrom = 0;
  for (const sid of all.slice(siftFrom, siftFrom + SIFT_PER_LAP)) await inLine(sid, () => sift(sid));
  siftFrom += SIFT_PER_LAP;
  for (const host of new Set([...waiting.values()].map((w) => w.host))) {
    await releaseNext(host);
    await sayReason(host);
  }
  for (const [sid, at] of triedAt) if (Date.now() - at > TRIED_KEEP_MS) triedAt.delete(sid);
  if (waiting.size === 0 && permits.size === 0) disarm();
}

let timer: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;
let lap: Promise<void> | null = null;

/** The clock runs only while something waits or is on its way. */
function arm(): void {
  if (timer) return;
  beat = watchLoop('resume-pace', PACE_TICK_MS);
  timer = setInterval(() => {
    // A leader switch stops this server: who waits is in the queue, and the next server lets them go.
    if (homeWritesStopped()) return;
    beat?.tick(() => paceLap().catch((err) => {
      loopFailed('resume-pace', err);
      log.session.warn('paced resume: a pass failed', { error: err instanceof Error ? err.message : String(err) });
    }));
  }, PACE_TICK_MS);
  timer.unref?.();
}

function disarm(): void {
  if (timer) clearInterval(timer);
  beat?.stop();
  timer = null;
  beat = null;
}

/**
 * A restart's recovery asks before it resumes a session (session-auto-recover.ts): false, not yet,
 * and it asks again; no attempt of its budget is spent. True holds the slot for the send that follows.
 */
export async function recoveryMayGo(sessionId: string): Promise<boolean> {
  if (!await pacedOn()) return true;
  return inLine(sessionId, async () => {
    if (permits.has(sessionId)) return true;
    const rec = await recordOf(sessionId);
    if (!rec || onItsHost(rec)) return true;
    const host = cliHostOf(rec);
    const slot = slotOf(sessionId, rec.taskId);
    const { pending } = await openRows(sessionId);
    if (await goesAtOnce(rec, undefined, pending)) {
      letGo(sessionId, host, await admitHostStart(slot, host, { automatic: false }), { rowDue: true });
      return true;
    }
    const relief = await reliefSlot(rec);
    if (relief) { letGo(sessionId, host, relief, { rowDue: true }); return true; }
    recoveryAsked.set(host, Date.now());
    // The last one may be up already: its turn is over then.
    await settlePermits(Date.now());
    const got = await takeTurn('recovery', host, slot, Date.parse(rec.restartLoss?.at ?? '') || Date.now());
    if (!got) return false;
    letGo(sessionId, host, got, { paced: true, rowDue: true });
    return true;
  }).catch((err) => {
    log.session.warn('paced resume: recovery\'s room could not be read; it goes', { sessionId, error: err instanceof Error ? err.message : String(err) });
    return true;
  });
}

/**
 * A person lets this session go now whatever the room (Start now, a start that quotes the user's
 * words): the send that follows passes the gate, with what it held in front.
 */
export async function personLetsGo(sessionId: string): Promise<void> {
  if (!await pacedOn()) return;
  await inLine(sessionId, async () => {
    const rec = await recordOf(sessionId);
    if (!rec || permits.has(sessionId) || onItsHost(rec) || (runsNow(rec) && !waiting.has(sessionId))) return;
    const host = cliHostOf(rec);
    letGo(sessionId, host, await admitHostStart(slotOf(sessionId, rec.taskId), host, { automatic: false }), { rowDue: true });
  });
}

/** Start now on a waiting session's line: its messages go at once, in order. */
export async function resumeNow(sessionId: string): Promise<boolean> {
  await personLetsGo(sessionId);
  const { pending } = await openRows(sessionId);
  if (pending.length) await kick(sessionId, pending);
  return pending.length > 0;
}

/** A person's Cancel: its messages are set aside with Retry, as a Stop sets them aside. Returns how many. */
export async function cancelResumeWait(sessionId: string): Promise<number> {
  return inLine(sessionId, () => setAside(sessionId));
}

async function setAside(sessionId: string): Promise<number> {
  const { pending } = await openRows(sessionId);
  const { parkIfQueued } = await import('../session-message-queue.js');
  const { STOP_PARKED_REASON } = await import('../relay-fates.js');
  const parked = pending.length ? await parkIfQueued(pending, STOP_PARKED_REASON, { onlyPending: true }) : [];
  forget(sessionId);
  return parked.length;
}

/**
 * May Walnut start the process of a session with nothing to say to it now (a leader switch settling many,
 * home-session-runtime.ts startIdle)? False: its host has no room, ask again later.
 */
export async function idleStartFits(sessionId: string): Promise<boolean> {
  if (!await pacedOn()) return true;
  const rec = await recordOf(sessionId);
  if (!rec || onItsHost(rec) || await goesAtOnce(rec, undefined, [])) return true;
  const got = await roomOn(slotOf(sessionId, rec.taskId), cliHostOf(rec));
  if (typeof got !== 'function') return false;
  // Counted until the process shows in the host's own numbers.
  got(SLOT_HOLD_MS);
  return true;
}

export async function pacedOn(): Promise<boolean> { return paced.on(); }

export interface ResumeWait { since: string; host: string; reason: string; ahead: number }
/** The same for the one who sent it: a session its host delivers to has no `ahead` known here. */
export type SentWait = Omit<ResumeWait, 'ahead'> & { ahead?: number };

/** What a session's messages wait for here, or null. */
export function resumeWaitOf(sessionId: string): ResumeWait | null {
  const w = waiting.get(sessionId);
  if (!w) return null;
  return { since: new Date(w.since).toISOString(), host: w.host, reason: clockOf(w.host).reason, ahead: Math.max(0, lineOn(w.host).findIndex((x) => x.sessionId === sessionId)) };
}

/** Do this session's pending rows wait here, so no other clock may try, count or give up on them? */
export function waitsForRoom(sessionId: string): boolean { return waiting.has(sessionId); }

/**
 * The same before the index is filled (a boot parks old rows before it delivers any): a stopped
 * session's agent rows are this wait's to deliver, however old they grew while the server was down.
 */
export async function wouldPace(sessionId: string): Promise<boolean> {
  if (waiting.has(sessionId)) return true;
  if (!await pacedOn()) return false;
  const rec = await recordOf(sessionId).catch(() => null);
  if (!rec || onItsHost(rec) || runsNow(rec) || await heldElsewhere(rec)) return false;
  const { pending } = await openRows(sessionId);
  if (pending.length === 0 || await goesAtOnce(rec, undefined, pending) || await reliefGoes(rec)) return false;
  // Rows that waited for something else (a host out of reach) age as before.
  if ((await taskOf(rec))?.start_queue?.paced) return true;
  return (await roomView(cliHostOf(rec)).catch(() => undefined))?.full === true;
}

/**
 * What a send of `source` just stored will wait for, for its sender (session-send-core.ts). A session
 * this server delivers is decided here and now, as the runner will find it. One its host delivers is
 * judged by the same rules on this server's records; the host decides again, and `ahead` is its own.
 */
export async function waitAfterSend(sessionId: string, source: string | undefined): Promise<SentWait | null> {
  if (!await pacedOn()) return null;
  const rec = await recordOf(sessionId);
  if (!rec) return null;
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // Through the runner: a record can say stopped while the runner still holds the live process.
  if (!onItsHost(rec)) return await sessionRunner.resumeWaits(sessionId, source) ? resumeWaitOf(sessionId) : null;
  if (runsNow(rec) || sessionRunner.holdsLiveSession(sessionId) || await heldElsewhere(rec) || await goesAtOnce(rec, source, []) || await reliefGoes(rec)) return null;
  const v = await roomView(cliHostOf(rec));
  if (!v?.full) return null;
  const wait = { host: cliHostOf(rec), reason: fullReason(v) };
  void keepStoreWork(writeLine({ sessionId, ...wait, ...(rec.taskId ? { taskId: rec.taskId } : {}) }).catch(() => {}));
  return { since: new Date().toISOString(), ...wait };
}

/** For tests: who waits, next first, and who is on its way. */
export function _paceStateForTesting(): { waiting: string[]; flying: string[] } {
  return { waiting: [...new Set([...waiting.values()].map((w) => w.host))].flatMap((h) => lineOn(h).map((w) => w.sessionId)), flying: [...permits.keys()] };
}

/** For tests: forget every wait and slot, as a server that stopped does. */
export function _resetResumePaceForTesting(): void {
  disarm();
  for (const m of [waiting, permits, clocks, triedAt, recoveryAsked, gates]) m.clear();
  _resetHostReliefForTesting();
  upSince = Date.now();
  siftFrom = 0;
}
