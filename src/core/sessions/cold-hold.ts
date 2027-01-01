/**
 * Messages that wait for a cold session's next wake. A message that can wait must
 * not wake a cold session by itself, because of what the wake costs: delivery is cache-aware, with one
 * shared classifier and a visible hold, and nothing is ever dropped.
 *
 * A wake of a session idle past its prompt cache's lifetime writes its whole context to the cache
 * again, which for a large context costs about ten times a warm turn, so cold wakes can make up a
 * large share of the total wake cost. A message that can wait
 * (wake-policy.ts waitsWhenCold: only an FYI, a task's note that asks nothing and reports up the org
 * (session-send-core.ts handsWorkReason) or a Walnut notice with no clock in it; never a message a
 * time brought, a trigger's fire, a wait clock, a re-check) to a session that is cold
 * (sessionIsCold) is stored in the session's queue parked under COLD_HOLD_REASON: on disk like
 * every queued row, so a restart loses nothing, and shown in the panel as a queued message that says
 * it is held and until when. No delivery path touches a parked row.
 *
 * What ends a hold, all of the session's held rows at once and in their order, so they go out as
 * ONE line (one turn):
 *  - a message that cannot wait (the user's words, an ask, a reply, an alert): the held rows are put
 *    back in line in front of it, in the same send (session-message-queue.ts sendMessageToSession);
 *  - any send while the session is warm or running, and the sweep finding it so (a turn it started by
 *    itself, a background job's notice): the cache is warm, so the rows cost a warm read;
 *  - the oldest held row reaching COLD_HOLD_MAX_MS, or COLD_HOLD_MAX_COUNT rows held (15 minutes or 10
 *    messages, whichever first, so no message waits unbounded; hold-limits.ts): the sweep, and a send
 *    that would be the 10th held goes at once with the others (holdIsFull); the same lap delivers the
 *    quiet notes held for a session's next message by the same rule (held-notices-sweep.ts);
 *  - a person's Send now on one of them, or an agent's (send-now.ts): every held row goes with it.
 * A Stop sets them aside like every row it stops (session-queue-park.ts setAsideHeld).
 *
 * What other senders write into a session a person stopped (person-stop.ts) is held beside them under
 * PERSON_STOP_REASON and goes out the same way, but no clock, count or warm cache ends that hold: only
 * a person's word does, and until then the session's cold holds wait with it.
 */
import { watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { demoAdmissionClosed } from './demo-admission.js';
import { COLD_HOLD_REASON, heldForNextSession, PERSON_STOP_REASON } from '../relay-fates.js';
import { isEditHold } from './edit-hold.js';
import { switchAhead } from './switch-flight.js';
import { leaveParked } from '../queue-held-spans.js';
import { mutateStore, readQueueFileFresh, type QueuedMessage } from '../session-queue-store.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { isAcpEngine } from '../agents/engine-registry.js';
import type { SessionRecord } from '../types.js';
import { COLD_HOLD_MAX_COUNT, COLD_HOLD_MAX_MS, HOLD_CAPPED_LAP_MS, HOLD_EARLY_MS, HOLD_FIRST_LAP_MS, HOLD_LAP_MS } from './hold-limits.js';

export { COLD_HOLD_REASON };

/**
 * The longest a message waits for a cold session's next wake (15 minutes), and how many held rows
 * send them all at once (10): hold-limits.ts, the same numbers as the quiet notes', so that no message
 * waits unbounded (the cost numbers behind the limits are kept there).
 */
export { COLD_HOLD_MAX_COUNT, COLD_HOLD_MAX_MS };
/** The sweep's lap while any session holds a row. */
const SWEEP_MS = HOLD_LAP_MS;

export function isColdHold(row: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean {
  return row.status === 'parked' && row.parkedReason === COLD_HOLD_REASON;
}

/** Held because a person stopped the session (person-stop.ts): no clock ends it, only a person's word. */
export function isPersonStopHold(row: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean {
  return row.status === 'parked' && row.parkedReason === PERSON_STOP_REASON;
}

/**
 * Held for its task's next session, whose move or switch runs now or again after a restart: it goes there by itself. One whose switch is over
 * with the row still here is no hold any more: its reader needs the Retry.
 */
export function waitsForNextSession(row: Pick<QueuedMessage, 'status' | 'parkedReason'> & { sessionId?: string }): boolean {
  return row.status === 'parked' && heldForNextSession(row.parkedReason) && !!row.sessionId && switchAhead(row.sessionId);
}

/** Every row that goes in with the session's next wake: the two holds are released together, in one line. */
const isWakeHold = (row: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean => isColdHold(row) || isPersonStopHold(row);

/** When a held row goes out at the latest (epoch ms): its own park time plus the max hold. */
export function coldHoldReleaseAt(row: Pick<QueuedMessage, 'parkedAt' | 'enqueuedAt'>): number {
  const at = Date.parse(row.parkedAt ?? row.enqueuedAt);
  return (Number.isFinite(at) ? at : Date.now()) + COLD_HOLD_MAX_MS;
}

/**
 * The queue as the panel reads it: a held row is a queued message that says why it waits and when
 * it goes out at the latest (the panel's held note, heldReason and heldRetryAt).
 */
export function presentColdHold<T extends Pick<QueuedMessage, 'status' | 'parkedReason' | 'parkedAt' | 'enqueuedAt'>>(
  row: T, heldFirst?: Pick<QueuedMessage, 'parkedAt' | 'enqueuedAt'>,
): T & { heldReason?: string; heldRetryAt?: string; coldHold?: true } {
  if (isPersonStopHold(row) || waitsForNextSession(row) || isEditHold(row)) {
    const { parkedAt: _at, parkedReason, ...waiting } = row;
    return { ...waiting, status: 'pending', heldReason: `${parkedReason}.` } as unknown as T & { heldReason?: string };
  }
  if (!isColdHold(row)) return row;
  const { parkedAt: _p, parkedReason: _r, ...rest } = row;
  // Every held row of the session goes when the oldest one does; the panel shows that time in the
  // reader's own clock (heldRetryAt), so the words carry none.
  const by = new Date(coldHoldReleaseAt(heldFirst ?? row));
  return {
    ...rest,
    status: 'pending',
    coldHold: true,
    heldReason: 'Held: the session is idle and its prompt cache has expired, so this goes with its next wake, or by itself at the next try.',
    heldRetryAt: by.toISOString(),
  } as unknown as T & { heldReason?: string; heldRetryAt?: string; coldHold?: true };
}

/** Present every row of one session's queue (presentColdHold with the oldest held row's time). */
export function presentColdHolds<T extends Pick<QueuedMessage, 'status' | 'parkedReason' | 'parkedAt' | 'enqueuedAt'>>(rows: T[]): Array<T & { heldReason?: string; heldRetryAt?: string; coldHold?: true }> {
  const first = rows.find(isColdHold);
  return rows.map((r) => presentColdHold(r, first));
}

/** How the panel shows one held row of a session (presentColdHolds over its queue), or undefined. */
export async function heldViewOf(sessionId: string, messageId: string): Promise<{ heldReason?: string; heldRetryAt?: string } | undefined> {
  const { getQueue } = await import('../session-message-queue.js');
  return presentColdHolds(await getQueue(sessionId)).find((m) => m.id === messageId);
}

/**
 * Does the session run a turn now (its record says so, or the runner does)? A record that reads
 * `running` only for background work between turns (a detached command, a subagent) runs no turn:
 * the CLI takes a line as a new turn (queue-after-turn.ts reads it the same way). 2026-12-12, the
 * Reflection VP's audit: two held notes waited 66 and 157 minutes behind a background command.
 */
export async function turnRunning(sessionId: string, processStatus: string | undefined): Promise<boolean> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // Asked first, as queue-after-turn.ts does: a withheld result keeps the runner's turn open
  // while the background work drains, though the CLI's turn is over.
  if (sessionRunner.onlyBackgroundRuns(sessionId)) return false;
  return processStatus === 'running' || sessionRunner.isTurnRunning(sessionId);
}

/**
 * May a message join the turn this session runs, starting no turn of its own ('now': it is inside a
 * tool, so the CLI reads the line at that tool's end; 'at-next-tool': once it is in one, tool-running.ts;
 * 'no': not this turn)? Not while a prompt is open (only a person's words go
 * past it), in a quiet turn (a normal line would end the quiet), for another engine or a lane (it takes
 * no line mid-turn), nor for a task held for the user: should the turn end first, the message would
 * start one that moves the task on his board (held-for-user.ts).
 */
export async function joinsTurn(rec: SessionRecord): Promise<'now' | 'at-next-tool' | 'no'> {
  const sid = rec.claudeSessionId;
  if (rec.lane || rec.provider === 'embedded' || isAcpEngine(rec.engine) || rec.pendingPermission) return 'no';
  if (!(await turnRunning(sid, rec.process_status))) return 'no';
  const [{ sessionRunner }, { quietTurnKind }, { heldForUserNow }, { toolRuns }] = await Promise.all([
    import('../../providers/claude-code-session.js'), import('./quiet-turn.js'), import('./held-for-user.js'), import('./tool-running.js'),
  ]);
  if (sessionRunner.hasPendingPermission(sid) || quietTurnKind(sid) || await heldForUserNow(sid)) return 'no';
  return toolRuns(sid) ? 'now' : 'at-next-tool';
}

/**
 * Is this session cold: no turn runs, and its prompt cache's lifetime has passed (its last request
 * plus the lifetime that request wrote, sessions/prompt-cache.ts). Not when that is unknown (a
 * session that never ran, another engine): a message is never held on a guess.
 */
export async function sessionIsCold(sessionId: string, now = Date.now()): Promise<boolean> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sessionId).catch(() => null);
  const expires = Date.parse(rec?.promptCache?.expiresAt ?? '');
  if (!rec || !Number.isFinite(expires) || expires > now) return false;
  return !(await turnRunning(sessionId, rec.process_status));
}

/**
 * Does the session hold COLD_HOLD_MAX_COUNT - 1 rows already, so a new one would be the last the hold
 * takes: that send is not held, and puts the others back in line in front of it (one line, one turn).
 */
export async function holdIsFull(sessionId: string): Promise<boolean> {
  const { getQueue } = await import('../session-message-queue.js');
  return (await getQueue(sessionId)).filter(isColdHold).length >= COLD_HOLD_MAX_COUNT - 1;
}

/** What a release put back in line: how many rows, and the send that delivers them. */
export interface ColdRelease {
  count: number;
  /** The source the delivery goes under: a held send's that ends the task's wait, else the first one's. */
  source?: string;
  /** A held send ends the task's wait (news a watcher sent with endsWait): the delivery does too. */
  endsWait?: true;
}

/**
 * Put every held row of the session back in line, in its place, in one write: fresh rows, so the
 * runner sends them together as one line. The caller asks for the delivery (a SESSION_SEND), or
 * its own send does.
 */
export async function releaseColdHolds(sessionId: string, why: string): Promise<ColdRelease> {
  // Read first: nearly every send finds nothing held, and then writes nothing.
  const { getQueue } = await import('../session-message-queue.js');
  if (!(await getQueue(sessionId)).some(isWakeHold)) return { count: 0 };
  const now = Date.now();
  const sends = await mutateStore((s) => {
    const out: Array<{ id: string; source: string; endsWait?: true }> = [];
    for (const row of s.queues[sessionId] ?? []) {
      if (!isWakeHold(row)) continue;
      out.push({ id: row.id, source: row.coldSend?.source ?? 'cold-hold', ...(row.coldSend?.endsWait ? { endsWait: true as const } : {}) });
      if (isPersonStopHold(row)) row.afterStop = true;
      leaveParked(row, now);
      row.status = 'pending';
    }
    return out;
  });
  if (!sends.length) return { count: 0 };
  const { waitExitCause } = await import('../task-wait-resume.js');
  const ending = sends.find((x) => x.endsWait || waitExitCause('session:input', x.source, false) === null);
  log.session.info('cold hold: held messages go out', { sessionId, why, count: sends.length, messageIds: sends.map((x) => x.id) });
  return { count: sends.length, source: (ending ?? sends[0]).source, ...(ending ? { endsWait: true as const } : {}) };
}

/** Ask the runner to send rows a release put back in line, under the source their own sends had. */
export function sendReleased(sessionId: string, r: ColdRelease): void {
  if (r.count === 0 || demoAdmissionClosed()) return;
  bus.emit(EventNames.SESSION_SEND, { sessionId, message: '', ...(r.endsWait ? { endsWait: true } : {}) }, ['session-runner'], { source: r.source ?? 'cold-hold' });
}

/** Release the session's held rows and ask the runner to send them, as their own sends would have. */
export async function releaseAndSend(sessionId: string, why: string): Promise<number> {
  const r = await releaseColdHolds(sessionId, why);
  sendReleased(sessionId, r);
  return r.count;
}

let sweep: ReturnType<typeof setInterval> | null = null;
/** One lap ahead of the interval's: the first after the sweep is armed, or the next of a capped one. */
let soonLap: ReturnType<typeof setTimeout> | null = null;
let beat: WatchLoop | null = null;
let lap: Promise<void> | null = null;
/** The queue file may hold a cold-held row: the next lap reads it (a lap that finds none stops reading). */
let queueMayHold = true;

/** A row was held: the sweep runs until no session holds one. */
export function noteColdHold(_sessionId: string): void {
  queueMayHold = true;
  armSweep();
}

/**
 * A quiet note was held (quiet-notes.ts), or a restart kept some: the same lap delivers every quiet
 * note held for a target once the oldest waited COLD_HOLD_MAX_MS or COLD_HOLD_MAX_COUNT wait
 * (hold-limits.ts QUIET_NOTE_BATCH; held-notices-sweep.ts
 * deliverDueQuietNotes), and runs while any is held. It reads the queue file only while that holds a row.
 */
export function noteQuietHold(): void {
  armSweep();
}

function armSweep(): void {
  if (sweep) return;
  beat = watchLoop('cold-hold', SWEEP_MS);
  sweep = setInterval(() => timedLap(), SWEEP_MS);
  sweep.unref?.();
  lapSoon(HOLD_FIRST_LAP_MS, true);
}

function timedLap(first = false): void {
  if (homeWritesStopped()) return;
  beat?.tick(async () => {
    if (first) await sessionsBack();
    if (sweep) await lapAhead();
  });
}

/** After a boot, a live session reads stopped until the runner has it back: the first lap waits for that, at most a lap. */
async function sessionsBack(): Promise<void> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([sessionRunner.startupRecoveryDone, new Promise<void>((r) => { timer = setTimeout(r, HOLD_LAP_MS); timer.unref?.(); })]);
  clearTimeout(timer);
}

/** What the timers run: a lap that also sends what would pass its limit before the lap after next. */
export function lapAhead(now = Date.now()): Promise<void> {
  return sweepColdHolds(now, HOLD_EARLY_MS);
}

function lapSoon(ms: number, first = false): void {
  if (soonLap || !sweep) return;
  soonLap = setTimeout(() => { soonLap = null; if (sweep) timedLap(first); }, ms);
  soonLap.unref?.();
}

function disarmSweep(): void {
  if (sweep) clearInterval(sweep);
  sweep = null;
  if (soonLap) clearTimeout(soonLap);
  soonLap = null;
  beat?.stop();
}

/**
 * One look at every session whose queue holds a row (read from the store each lap, so a queue an
 * engine switch or a move carried to a new session id is seen there): those whose oldest row
 * reached its max hold or that hold COLD_HOLD_MAX_COUNT rows, those holding a row the classifier no longer holds, and those no longer
 * cold (a turn runs, or one ran and the cache is warm), send them now. One lap at a time; the sweep stops when no row is held.
 * `early`: what falls due this soon after `now` goes too (lapAhead, HOLD_EARLY_MS).
 */
export async function sweepColdHolds(now = Date.now(), early = 0): Promise<void> {
  if (lap) await lap.catch(() => {});
  lap = (async () => {
    let holding = 0;
    // Quiet notes held past the same rule go out the same way (held-notices-sweep.ts).
    try {
      const { deliverDueQuietNotes } = await import('./held-notices-sweep.js');
      holding += await deliverDueQuietNotes(now, early, () => lapSoon(HOLD_CAPPED_LAP_MS));
    } catch (err) {
      log.session.warn('cold hold: held quiet notes could not be looked at', { error: err instanceof Error ? err.message : String(err) });
      holding++;
    }
    const readQueue = queueMayHold;
    queueMayHold = false;
    const store = readQueue ? await readQueueFileFresh() : { queues: {} as Record<string, QueuedMessage[]> };
    const { waitsWhenCold } = await import('./wake-policy.js');
    const { judgedHere } = await import('./judge-of.js');
    const { personStopNow } = await import('./person-stop.js');
    for (const [sid, rows] of Object.entries(store.queues)) {
      if (!rows.some(isWakeHold)) continue;
      holding++;
      queueMayHold = true;
      // Another server judges it (its host, or the leader that took it back from this host): that
      // one's hold sends it (handed-holds.ts, handed-holds-back.ts), never a second send from here.
      if (!judgedHere(sid)) continue;
      // A person stopped it: nothing held goes until they speak. Once they did (on another server, or
      // before a restart cut their send off), what waited for that goes.
      if (await personStopNow(sid)) continue;
      if (rows.some(isPersonStopHold)) {
        await releaseAndSend(sid, 'the person\'s stop is over').catch((err) => log.session.warn('person stop: held messages could not be sent', { sessionId: sid, error: err instanceof Error ? err.message : String(err) }));
        continue;
      }
      const held = rows.filter(isColdHold);
      try {
        const due = held.some((r) => coldHoldReleaseAt(r) <= now + early);
        if (due) await releaseAndSend(sid, 'the oldest held message reached its max hold');
        else if (held.length >= COLD_HOLD_MAX_COUNT) await releaseAndSend(sid, `${COLD_HOLD_MAX_COUNT} messages are held`);
        // Held under an older rule that no longer holds it (a restart onto a build where a clock's
        // message goes at once, 2026-11-18): it goes now.
        else if (held.some((r) => !waitsWhenCold(r.message, r.coldSend?.source))) await releaseAndSend(sid, 'a held message no longer waits');
        else if (!(await sessionIsCold(sid, now))) await releaseAndSend(sid, 'the session is warm or running');
      } catch (err) {
        log.session.warn('cold hold: sweep failed for a session', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (holding === 0) disarmSweep();
  })().finally(() => { lap = null; });
  return lap;
}

/** Sessions whose queue holds a cold-held row (a restart's leftovers). */
export async function sessionsWithColdHolds(): Promise<string[]> {
  const store = await readQueueFileFresh();
  return Object.entries(store.queues).filter(([, rows]) => rows.some(isWakeHold)).map(([sid]) => sid);
}

/** Boot: a restart's held rows are looked at now and by the sweep; a row past its max hold goes at once. */
export async function startColdHold(): Promise<void> {
  if ((await sessionsWithColdHolds()).length === 0) return;
  armSweep();
  await sweepColdHolds();
}

/** Test seam. */
export function stopColdHold(): void {
  disarmSweep();
  queueMayHold = true;
}
