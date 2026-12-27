/**
 * A message lined up for AFTER the running turn ("queue it", as against "steer it").
 *
 * A message sent while a turn runs is normally written into the live CLI at once and
 * reaches the model at its next tool boundary: the person cannot edit or withdraw it
 * any more. A send that carries `afterTurn` is held in the durable queue instead
 * (parked under AFTER_TURN_REASON, so no delivery path touches it) and goes out as the
 * next turn, one row at a time, when the running turn ends. Until then it is an
 * ordinary queued row that can be edited, withdrawn or sent now.
 *
 * Three things end a hold: the turn ends (`session:result` / `session:turn-settled`, the
 * session leaving Running, or its CLI going quiet while only background work runs), a
 * person's Send now, or the sweep that finds the session idle (a crash, an idle reap, a
 * restart). A Stop that came after the row was held sets it aside the way it sets every row
 * aside, so a stopped session never starts its own backlog.
 *
 * The turn is the CLI's own: background work it started (a background command, subagent or
 * workflow) keeps the session Running after the turn's result, sometimes for hours, while the
 * CLI waits for input. 2026-11-30: a held line of such a session waited 11 hours through
 * dozens of turn ends, because the hold read Running as a turn (background commands kept
 * that session Running from 01:35 to 12:39 without a break).
 *
 * Who holds such rows is never remembered by hand: every lap of the sweep reads the durable
 * queue and watches each session it holds rows for that this server judges (judge-of.ts), so a
 * restart, a session taken back from its host, a row moved to another session id, or any new
 * writer of held rows is released by the same lap (tests/core/sessions/after-turn-holders-guard.test.ts).
 */
import { watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { hostStandsDown, judgedHere, judgedHereOnly } from './judge-of.js';
import { thisHostKey } from './session-row-owner.js';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { AFTER_TURN_REASON } from '../relay-fates.js';
import type { QueuedMessage } from '../session-queue-store.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { releasedRowSource } from './send-sent-by.js';

export { AFTER_TURN_REASON };

/** Quiet time after a turn-end event before the hold is looked at (the runner clears its own state in the same tick). */
const GRACE_MS = 400;
/** The sweep's lap while any hold exists. */
const SWEEP_MS = 30_000;
/** A sweep never releases a second row this soon after the first (its turn may not have registered yet). */
const RELEASE_GAP_MS = 20_000;

export function isAfterTurnHold(row: Pick<QueuedMessage, 'status' | 'parkedReason'>): boolean {
  return row.status === 'parked' && row.parkedReason === AFTER_TURN_REASON;
}

/** The queue as a person reads it: a row waiting for the turn to end is simply pending. */
export function presentAfterTurn<T extends Pick<QueuedMessage, 'status' | 'parkedReason' | 'parkedAt'>>(row: T): T & { afterTurn?: true } {
  if (!isAfterTurnHold(row)) return row;
  const { parkedAt: _parkedAt, parkedReason: _parkedReason, ...rest } = row;
  return { ...rest, status: 'pending', afterTurn: true } as unknown as T & { afterTurn?: true };
}

/**
 * Whether a turn runs. The runner knows the turns it delivered a queued row for; the turn a launch
 * prompt started, or one the CLI began by itself, is on the session record's status only (the
 * "Running" a person sees), so both are asked.
 */
async function turnRunning(sessionId: string): Promise<boolean> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // Running only for its background work: the CLI's turn is over (see the header). Asked before
  // the runner's own turn, which a withheld result keeps open until the background work drains
  // (activeProcessing, up to its 30 minute hold); the runner marks the foreground running again
  // the moment it writes a line (ClaudeCodeSession.writeMessage), so a released row is a turn.
  if (sessionRunner.onlyBackgroundRuns(sessionId)) return false;
  if (sessionRunner.isTurnRunning(sessionId)) return true;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  return (await getSessionByClaudeId(sessionId))?.process_status === 'running';
}

/**
 * Should a send that asked to wait for the turn's end be held? Only while a turn runs, and never
 * while the turn waits on a permission prompt: that turn cannot end until the person answers,
 * and their typed words are how they answer it.
 */
export async function holdsForRunningTurn(sessionId: string): Promise<boolean> {
  if (!(await turnRunning(sessionId))) return false;
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  return !sessionRunner.hasPendingPermission(sessionId);
}

/** Sessions this server judges whose queue holds an after-turn row: refreshed from the queue every lap. */
const watching = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const releasedAt = new Map<string, number>();
/** Sessions on this host whose held rows no server here releases: laps seen so far, -1 once said. */
const stranded = new Map<string, number>();
/** Laps in a row (about 10 min) a host sees such rows before it says so: its leader takes them back at a take-back and at each link. */
const STRANDED_LAPS = 20;
let sweep: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;
let lap: Promise<void> | null = null;
let subscribed = false;
/** Bumped by every stop: a lap that was running then arms nothing after it. */
let generation = 0;
/** Stopped (a host standing down, a test): a note arms no sweep until the next start. */
let stopped = false;

/** A hold exists on this session: look at it when the turn ends; the sweep finds it too, from the queue. */
export function noteAfterTurnHold(sessionId: string): void {
  // Never armed again after a stop (a host standing down): its next start arms it.
  if (!stopped) armSweep();
  // A session another server judges keeps its hold there: the leader hands a host-judged session's
  // held rows to its host (providers/host-judged-runner.ts), whose own copy of this module releases them.
  if (!judgedHere(sessionId)) return;
  watching.add(sessionId);
  // The turn may have ended between the check that held the row and the row being stored.
  scheduleAfterTurnRelease(sessionId, GRACE_MS, true);
}

/** Once armed the sweep runs until stopQueueAfterTurn: a hold nobody noted is found by its next lap. */
function armSweep(): void {
  if (sweep) return;
  beat = watchLoop('queue-after-turn', SWEEP_MS);
  sweep = setInterval(() => beat?.tick(() => sweepAfterTurnHolds()), SWEEP_MS);
  sweep.unref?.();
}

/**
 * One lap: every session whose durable queue holds an after-turn row and that this server judges
 * is watched and looked at (`delayMs` later); one it no longer judges is left to its judge. The
 * queue is the only record of who holds a row, so no path that stores one (a restart, a take-back,
 * a session id move, a writer added later) needs to tell this module.
 */
export async function sweepAfterTurnHolds(delayMs = 0): Promise<void> {
  if (lap) return lap;
  const gen = generation;
  lap = (async () => {
    if (homeWritesStopped()) return;
    const { sessionsWithHeld } = await import('../session-queue-park.js');
    const held = new Set(await sessionsWithHeld());
    if (gen !== generation) return;
    for (const sid of [...watching]) if (!held.has(sid)) watching.delete(sid);
    for (const sid of [...stranded.keys()]) if (!held.has(sid)) stranded.delete(sid);
    for (const sid of held) {
      if (!judgedHere(sid)) {
        watching.delete(sid);
        noteStranded(sid);
        continue;
      }
      stranded.delete(sid);
      watching.add(sid);
      scheduleAfterTurnRelease(sid, delayMs, false);
    }
  })().catch((err) => {
    log.session.warn('queue after turn: the sweep failed', { error: err instanceof Error ? err.message : String(err) });
  }).finally(() => { lap = null; });
  return lap;
}

/**
 * On a host, a held row of a session this host does not judge (and is not standing down for) is not
 * released here: its leader took the session back while the row was here, and takes the row back
 * itself (handed-holds-back.ts). One still here after STRANDED_LAPS is said once, loudly; a leader's
 * own copy of a host's rows waits for its hand (host-judged-send.ts).
 */
function noteStranded(sid: string): void {
  if (!thisHostKey() || hostStandsDown()) return;
  const laps = stranded.get(sid) ?? 0;
  if (laps < 0) return;
  if (laps + 1 < STRANDED_LAPS) { stranded.set(sid, laps + 1); return; }
  stranded.set(sid, -1);
  log.session.warn('queue after turn: rows held for the turn end of a session this host does not judge are still here; its leader has not taken them back', { sessionId: sid });
}

/** A turn-end event can arrive a tick before the runner lets go of the turn: look again a few times. */
const EVENT_RETRIES = 6;
const EVENT_RETRY_MS = 500;

export function scheduleAfterTurnRelease(sessionId: string, delayMs = GRACE_MS, viaEvent = true, attempt = 0): void {
  if (timers.has(sessionId)) return;
  const timer = setTimeout(() => {
    timers.delete(sessionId);
    if (homeWritesStopped()) return;
    // Handed to its host since this was armed: the host releases it now.
    if (!judgedHere(sessionId)) { watching.delete(sessionId); return; }
    releaseAfterTurn(sessionId, { viaEvent }).then((outcome) => {
      // 'busy' too: the row of the turn that just ended leaves the queue a moment after its result.
      if ((outcome === 'running' || outcome === 'busy') && viaEvent && attempt < EVENT_RETRIES) {
        scheduleAfterTurnRelease(sessionId, EVENT_RETRY_MS, true, attempt + 1);
      }
    }).catch((err) => {
      log.session.warn('queue after turn: release failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
    });
  }, delayMs);
  timer.unref?.();
  timers.set(sessionId, timer);
}

export type ReleaseOutcome = 'none' | 'running' | 'busy' | 'stopping' | 'stopped' | 'released';

/**
 * Send the oldest held row of this session as the next turn, if its turn has ended.
 * Never while a turn runs, never beside another row already on its way in (an Interrupt &
 * send, a Send now), never over a Stop that came after the row was held.
 */
export async function releaseAfterTurn(sessionId: string, opts?: { viaEvent?: boolean }): Promise<ReleaseOutcome> {
  const { getQueue } = await import('../session-message-queue.js');
  const queue = await getQueue(sessionId);
  const held = queue.filter(isAfterTurnHold);
  if (held.length === 0) {
    watching.delete(sessionId);
    return 'none';
  }
  if (await turnRunning(sessionId)) return 'running';
  // A prompt waits for an answer (a background agent's, while the CLI's own turn is over): a person's
  // held line would answer it no (its closesPrompt), so it waits until the prompt is answered.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  if (sessionRunner.hasPendingPermission(sessionId)) return 'running';
  if (queue.some((row) => row.status === 'pending' || row.status === 'processing')) return 'busy';
  if (!opts?.viaEvent && Date.now() - (releasedAt.get(sessionId) ?? 0) < RELEASE_GAP_MS) return 'busy';

  const { sessionStops } = await import('./session-stop.js');
  let fence: string | null;
  try {
    fence = await sessionStops.fence(sessionId);
  } catch {
    return 'stopping';
  }
  // A person stopped it: the turn's end is no word of theirs (person-stop.ts).
  if (await (await import('./person-stop.js')).personStopNow(sessionId)) {
    await setAsideAfterTurnHolds(sessionId, true);
    return 'stopped';
  }
  const { setAsideHeld } = await import('../session-queue-park.js');
  await setAsideHeld(sessionId, fence);
  const next = held.find((row) => (row.stopFence ?? null) === fence);
  if (!next) return 'stopped';

  const { sendQueuedNow } = await import('./send-now.js');
  const sent = await sendQueuedNow({
    messageId: next.id,
    sessionId,
    // Whoever sent the words sent them: the delivery keeps that provenance, a stand-in's too
    // (send-sent-by.ts releasedRowSource).
    source: releasedRowSource(next),
    ...(next.sentAs?.endsWait ? { endsWait: true } : {}),
    unpark: true,
    atTurnEnd: true,
  });
  // Stopped while this row was on its way out: held with the rest.
  if (!sent.sent && await (await import('./person-stop.js')).personStopNow(sessionId)) {
    await setAsideAfterTurnHolds(sessionId, true);
    return 'stopped';
  }
  releasedAt.set(sessionId, Date.now());
  if (sent.sent) log.session.info('queue after turn: held message released', { sessionId, messageId: next.id });
  return 'released';
}

/** A person's Stop came: every row held for the turn's end is set aside like the rest. */
export async function setAsideAfterTurnHolds(sessionId: string, byPerson = false): Promise<number> {
  const { setAsideHeld } = await import('../session-queue-park.js');
  return setAsideHeld(sessionId, undefined, byPerson);
}

function onTurnEnd(event: BusEvent): void {
  const data = event.data as { sessionId?: string; process_status?: string; foregroundActive?: boolean } | undefined;
  const sessionId = data?.sessionId;
  if (!sessionId || !watching.has(sessionId)) return;
  // The status feed also reports every tool the turn runs: only a session that is no longer running ends a hold.
  if (event.name === EventNames.SESSION_STATUS_CHANGED && data?.process_status === 'running') return;
  // The background ledger: only its word that the CLI's own turn is over (background work runs on).
  if (event.name === EventNames.SESSION_BACKGROUND_TASKS && data?.foregroundActive !== false) return;
  scheduleAfterTurnRelease(sessionId, GRACE_MS, true);
}

const SUBSCRIBER = 'queue-after-turn';

/** Boot: look for holds a restart left behind (their turn is gone), and listen for turn ends. */
export async function startQueueAfterTurn(): Promise<void> {
  stopped = false;
  if (!subscribed) {
    subscribed = true;
    bus.subscribe(SUBSCRIBER, judgedHereOnly(onTurnEnd), {
      global: true,
      interest: [EventNames.SESSION_RESULT, EventNames.SESSION_TURN_SETTLED, EventNames.SESSION_ERROR, EventNames.SESSION_STATUS_CHANGED, EventNames.SESSION_BACKGROUND_TASKS],
    });
  }
  armSweep();
  // The first lap: the holds a restart left behind (their turn is gone), a moment after the runner attached.
  await sweepAfterTurnHolds(2_000);
}

export function stopQueueAfterTurn(): void {
  bus.unsubscribe(SUBSCRIBER);
  subscribed = false;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  watching.clear();
  releasedAt.clear();
  stranded.clear();
  generation++;
  stopped = true;
  if (sweep) clearInterval(sweep);
  beat?.stop();
  sweep = null;
}
