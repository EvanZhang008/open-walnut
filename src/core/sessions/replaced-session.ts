/**
 * The session a switch or a move replaces, judged and ended by the daemon that owns its
 * CLI, never by its record (2026-11-08: a deploy restarted the Mac's daemon, the server
 * read the restarting daemon's error answer as the CLI's death and wrote the session
 * `stopped`; the new daemon adopted the live CLI, mid-turn. Hours later a move trusted
 * that record twice: it did not wait for the turn, and it sent no stop, because the
 * record said there was nothing to stop. The old CLI worked on beside the new session,
 * judged the new session's folder a leftover of the move and removed it).
 *
 * Two rules, both read from the owner:
 *  - ownerView: is the old CLI alive, and is it in a turn, between turns with work its
 *    turn left running, or idle. A switch or move waits on that, not on the record.
 *  - endReplacedSession: the old session is always stopped through its owner, whatever
 *    its record says, and the new session starts only once that stop is confirmed (or
 *    its host is lost, host-lost.ts: the stop then waits for the host, which ends the
 *    CLI before anything else when it returns). A stop the owner did not confirm while
 *    the CLI still runs refuses the switch: the task stays on the old session.
 * tests/core/sessions/replaced-session-guard.test.ts fails on a path that replaces a
 * task's session without going through endReplacedSession.
 */
import { log } from '../../logging/index.js';
import { thisMachine } from '../own-machine.js';
import type { SessionRecord } from '../types.js';
import { cliHostOf } from './session-row-owner.js';
import { refusedStop } from './stop-refusals.js';
import { awakeStopwatch, hostWasOutInJob } from '../transfer/link-wait.js';
import { isServerStopping } from '../server-stopping.js';

export type OwnerHold = 'turn' | 'background' | 'idle';

export interface OwnerView {
  /** The owner has the CLI and its process runs. */
  alive: boolean;
  /** What it is doing: in a turn (or a prompt waits on the person), between turns with work its turn left running, or idle. */
  hold: OwnerHold;
  /** The turn waits on a person (a question, a permission prompt): it does not end by itself. */
  asks?: boolean;
  /** `background` is only an armed wakeup: nothing runs until it is due. */
  wakeupOnly?: boolean;
}

const OWNER_VIEW_TIMEOUT_MS = 3_000;
/** How often, and for how long, a stop is asked again of a host whose server was replaced during this switch or move. */
const RESTARTED_HOST_STOP_MS = 1_000;
const RESTARTED_HOST_STOPS_MS = 15_000;

type Rec = Pick<SessionRecord, 'claudeSessionId' | 'host' | 'engine'>;

/** Tests: answer for the owner. */
let viewOverride: ((rec: Rec) => Promise<OwnerView | null>) | null = null;
export function __setOwnerViewForTesting(fn: ((rec: Rec) => Promise<OwnerView | null>) | null): void {
  viewOverride = fn;
}

/**
 * The owning daemon's view of a session's CLI, or null when there is no answer (no link,
 * an error reply, a timeout, an ACP engine whose worker is asked another way). An answer
 * that the daemon does not hold the session reads not alive.
 */
export async function ownerView(rec: Rec): Promise<OwnerView | null> {
  if (viewOverride) return viewOverride(rec);
  // A session its host runs and judges: the host's live state on the channel says (session-command-gate.ts).
  const { sessionCommandTarget } = await import('./session-command-gate.js');
  if (sessionCommandTarget(rec.claudeSessionId).to === 'host') {
    const { hostJudgedView } = await import('../../providers/host-judged-view.js');
    const view = await hostJudgedView(rec.claudeSessionId);
    return view?.live && view.alive !== null ? {
      alive: view.alive, hold: view.hold, ...(view.prompt ? { asks: true } : {}),
      ...(view.hold === 'background' && view.outliving.every((s) => s === 'wakeup' || s === 'loop') ? { wakeupOnly: true } : {}),
    } : null;
  }
  const { isAcpEngine } = await import('../agents/engine-registry.js');
  if (isAcpEngine(rec.engine)) return null;
  const host = cliHostOf(rec);
  try {
    const { getPooledSnapshotConnection, probeDaemonSession } = await import('../../providers/daemon-connection.js');
    const conn = getPooledSnapshotConnection(host);
    if (conn) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const r = await Promise.race([
        conn.send('getState', { sid: rec.claudeSessionId, memoryOnly: true }, OWNER_VIEW_TIMEOUT_MS).catch(() => null),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), OWNER_VIEW_TIMEOUT_MS); timer.unref?.(); }),
      ]).finally(() => clearTimeout(timer)) as {
        ok?: boolean; exists?: boolean; alive?: boolean;
        snapshot?: { cliState?: string; detachedBgCount?: number; wakeupAt?: number };
      } | null;
      // An error answer (a daemon shutting down) is no answer, never a death.
      if (!r || r.ok !== true) return null;
      if (r.exists !== true || r.alive !== true) return { alive: false, hold: 'idle' };
      const snap = r.snapshot;
      if (snap?.cliState === 'dead') return { alive: false, hold: 'idle' };
      if (snap?.cliState === 'running' || snap?.cliState === 'waiting') return { alive: true, hold: 'turn', ...(snap.cliState === 'waiting' ? { asks: true } : {}) };
      const { isWakeupArmed } = await import('../../providers/daemon-fold.js');
      if ((snap?.detachedBgCount ?? 0) > 0) return { alive: true, hold: 'background' };
      if (isWakeupArmed(snap?.wakeupAt)) return { alive: true, hold: 'background', wakeupOnly: true };
      return { alive: true, hold: 'idle' };
    }
    // A daemon without snapshots answers liveness only: the stop that follows ends it either way.
    const probe = await probeDaemonSession(host, rec.claudeSessionId);
    return probe ? { alive: probe.alive, hold: 'idle' } : null;
  } catch {
    return null;
  }
}

export class ReplacedSessionLiveError extends Error {
  readonly status = 409;
  readonly code = 'old_session_live';
  constructor(message: string) {
    super(message);
    this.name = 'ReplacedSessionLiveError';
  }
}

/**
 * Stop the session a switch or a move replaces, through its owner, whatever its record says,
 * and return only once it is stopped (confirmed, its host lost, or the owner says no CLI of it
 * runs). Throws ReplacedSessionLiveError when its CLI still runs: the new session must not start.
 * Its host's copy lets go of it first (host-slice-sync.ts), so no moment is left where the host has it
 * stopped and, this server away, starts it again for a message to its task.
 */
export async function endReplacedSession(rec: Rec, opts: { by?: string; taskId?: string } = {}): Promise<{ confirmed: boolean; hostLost?: boolean }> {
  const sid = rec.claudeSessionId;
  const host = cliHostOf(rec);
  const { takeSessionFromHostCopy } = await import('../host-slice-sync.js');
  const told = await takeSessionFromHostCopy(sid);
  let why = '';
  let stopId: string | undefined;
  const { terminateSession } = await import('./session-lifecycle.js');
  const asking = awakeStopwatch();
  for (;;) {
    let refused = false;
    try {
      // He asked for the switch, not for a Stop: named as his, the stop would keep this session waiting for a word of his
      // (person-stop.ts) when the switch fails and the task goes on here (2026-12-28).
      const res = await terminateSession(sid, { force: true, by: !opts.by || opts.by === 'human' ? 'walnut' : opts.by, why: 'session_replaced' });
      // A host that answers its stop can be told now; the task's new session does not wait for it.
      if (res?.status === 'terminated' && !res.hostLost && !told) void takeSessionFromHostCopy(sid);
      if (res?.status === 'terminated') return { confirmed: true, ...(res.hostLost ? { hostLost: true } : {}) };
      stopId = res?.stopRequest?.state === 'pending' ? res.stopRequest.id : undefined;
      const no = refusedStop(res);
      refused = no !== null;
      why = no ?? 'its host did not confirm the stop yet';
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: unknown } | null)?.status;
      refused = typeof status === 'number' && status >= 400 && status < 500;
    }
    // A host whose server was just replaced answers before that server has its own link to the process it stops:
    // the same stop is asked again (session-stop.ts keeps one request), not given up on at its first answer.
    if (refused || asking.ms() >= RESTARTED_HOST_STOPS_MS || isServerStopping() || !hostWasOutInJob(rec.host ?? '')) break;
    await new Promise((r) => setTimeout(r, RESTARTED_HOST_STOP_MS));
  }
  // Not confirmed: the owner decides whether a CLI of it still runs.
  const view = await ownerView(rec);
  if (view && !view.alive) {
    log.session.info('replaced session: the stop was not confirmed, but its owner runs no CLI of it', { sessionId: sid, taskId: opts.taskId, host, why });
    return { confirmed: false };
  }
  // The task stays on this session: the stop asked for the switch is withdrawn, so its tries
  // do not end the session later and its fence does not hold the task's next messages.
  if (stopId) {
    const { onlySwitchStop, sessionStops } = await import('./session-stop.js');
    await sessionStops.withdraw(sid, stopId, 'the switch or move it was for did not go ahead', onlySwitchStop).catch(() => false);
  }
  log.session.warn('replaced session: its CLI may still run; the new session does not start', { sessionId: sid, taskId: opts.taskId, host, why, ownerAnswered: !!view });
  const where = host === '__local__' ? thisMachine() : host;
  throw new ReplacedSessionLiveError(`The task's current session on ${where} could not be stopped (${why}), and its process ${view ? 'still runs' : 'may still run (its host did not answer)'}, so no second session was started and the task stays on it. Stop that session, then try again.`);
}
