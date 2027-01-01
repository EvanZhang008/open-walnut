/**
 * `host_exec`: a task's session runs one command on ANOTHER host Walnut knows,
 * through the link (link.ts), and gets its exit code and output back, so a task
 * can use what only that host has. The way across
 * is the link's business; the run itself is the host's daemon's
 * (src/providers/host-exec-core.ts). This file is the gate, all server-side:
 *
 *   - only a task's session asks (the user runs commands in their own terminal);
 *   - never on the caller's own host (that is its own Bash tool);
 *   - only under the user's grant for this task on this host (exec-grants.ts),
 *     asked for once by letter, kept until revoked; looked at again right before the run is
 *     sent, so a revoke or the host's hard stop during the wait for a slot or the dial starts
 *     nothing; a call naming its grant (`grant_id`) runs under that grant only, and never makes
 *     a grant or asks the user;
 *   - at most 4 runs at once per task (on a pod, 4 on each) and 8 per host (64 on a cloud machine that stays on, or a pod), a run that only waits (resumable) in
 *     places of its own, 8 per task and 32 per host (host-exec-slots.ts); a call at a cap waits in a line for a
 *     slot (takeSlot, host-exec-line.ts), so a burst from parallel agents runs in the order it
 *     came, and one refused is told when its turn comes (retry_after_ms);
 *     a run with a short deadline (foreground or background) still finds a place beside runs no call waits on (placeFor);
 *   - a foreground run ends by 10 minutes (the host kills its process group), a
 *     background one by 2 hours; only the tail of the output comes back (256 KB),
 *     the whole log stays in the task's directory on that host;
 *   - a line of output that looks like a credential is replaced before it leaves
 *     this server (the git-sync scanner), which stops an accident, not a reader;
 *   - a command that would make sound there (speech, a player, a volume change or an
 *     unmute) never runs (sound-guard.ts, the same rule as every session's Bash hook);
 *   - on a Mac, a command that can show a password dialog on its screen (`security`
 *     on a keychain, host-exec-prompts.ts) runs only with `allow_prompts`;
 *   - a found ~/.ssh/config row of a machine that joined the host network is that
 *     machine (joined-twins.ts): the work goes to its joined row, and the answer
 *     says so (2026-11-03: host_exec on the found row of a joined Mac answered
 *     "Could not connect", the joined row worked).
 *
 * The line runs in bash after the login shell set up the environment, with
 * WALNUT_TASK_DIR set: the host's daemon does it (host-exec-v2), and for an older
 * daemon this server shapes the run so it does the same (host-exec-legacy.ts).
 *
 * Every run is logged here and in the host's own audit file, and counted on its grant.
 */
import { answersLateOften, noteHeldRead } from './host-answer-margin.js'
import { randomUUID } from 'node:crypto'
import { armAwake, awakeBudgetLeftMs, setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'
import { sleepLedgerNow, sleptBetween } from '../../lib/sleep-ledger.js'
import { log } from '../../logging/index.js'
import { markLinkFailure } from '../../providers/link-failure.js'
import { ambientAnswerBy } from '../../lib/answer-by.js'
import { isServerStopping, serverStopNote } from '../server-stopping.js'
import { JOB_ID_RE, shellQuote } from '../../providers/host-exec-core.js'
import type { RunShape } from './host-exec-legacy.js'
import { redact } from './host-exec-redact.js'
import { HOST_EXEC_DETACH_CAPABILITY, workSurvives } from './work-survives.js'
import { judgeLine, soundGuardOn } from '../../providers/sound-guard.js'
import { SCREEN_REFUSED, SCREEN_REFUSED_EXIT, gatedLine, screenAwaySeconds, screenGateOn, type ScreenGateOptions } from '../../providers/screen-gate.js'
import { INPUT_PREFIX, refusalAdvice } from '../../providers/sound-rules.js'
import { killBypassRefusal } from './host-exec-kill.js'

export { redact }
import { GRANT_ID_RE, assertStillGranted, grantFor, isOwnHost, pinnedGrant } from './host-exec-grant.js'
import { isDaemonDrainRefusal, markNeverTaken, neverTaken } from '../../providers/daemon-drain-resend.js'
import { HostExecError, callRanOut, callerOf, hostAwayError, hostLostError, hostName, markExpectedRefusal, normHost, sayHostUpdating, targetHost, type Caller } from './host-exec-target.js'
import { needCapability } from '../../providers/daemon-capability-need.js'
import { getReconnectCause } from '../../providers/daemon-reconnect-cause.js'
import { clause } from '../../utils/format.js'
import type { DaemonConnection } from '../../providers/daemon-connection.js'
import { DoorDaemonLink, DoorDaemonRefusal } from './door-daemon-link.js'
import { requestNotSent } from '../session-channel/leader-links.js'

// Who asks and where it goes (host-exec-target.ts), for every host_exec-family call.
export { HostExecError, callerOf, hostAwayError, hostLostError, hostName, sameMachineAs, sameMachineNote, targetHost, type Caller } from './host-exec-target.js'

// The user's grant for a task on a host (host-exec-grant.ts), for host_mcp and host_http too.
export { assertStillGranted, grantFor, isOwnHost }

// The places the caps count (host-exec-slots.ts): a run that only waits takes none of its host's.
import { callerScope, maxRunningOn, noteCloudHost, notePodHost, MAX_RUNNING_PER_HOST, MAX_RUNNING_PER_TASK, MAX_WAITING_PER_HOST, MAX_WAITING_PER_TASK, BESIDE_MAX_MS, besideMarks, besideSaid, capPlaces, ownPace, type Place, holdersOf, holdersSaid, ownerSaid, placeOwner, lookGeneration, noteSeen, refreshHostOnce, release, resetRefreshesForTest, running, sendBegins, adoptRun, confirmPlace, wakeWaiters, type Slot } from './host-exec-slots.js'
// The calls waiting at a full cap, served in the order they came (host-exec-line.ts).
import { resetLineForTest, waitInLine, type LineAnswer } from './host-exec-line.js'
export { MAX_RUNNING_PER_HOST, MAX_RUNNING_PER_TASK, MAX_WAITING_PER_HOST }
/** The longest a call that names no deadline of its own waits at a cap for a slot (an older client). */
const SLOT_WAIT_MAX_MS = 20_000
/**
 * The longest a call with a deadline waits in the line at a cap (less for a relayed call, budgetLeft;
 * a foreground run keeps half of what is left). 2026-12-18: 20 s, then a refusal and the agent's
 * resend, for every call of one task's subagents at its full four: 810 refusals in a day.
 */
const LINE_WAIT_MAX_MS = 4 * 60_000
/** While it waits: a look at the count this often, and at the hosts' own lists this often. */
const SLOT_POLL_MS = 1_000
const SLOT_REFRESH_MS = 2_000
/** A look at a host's list that ended this recently serves another waiting call (less than SLOT_REFRESH_MS, so each still gets a new one). */
const LOOK_FRESH_MS = 1_000
/** One shared look's own bounds: its dial, and how long it may hold the others back. */
const LOOK_DIAL_MS = 5_000
/** A background run's slot wait leaves this much above START_MIN_LEFT_MS, for the dial and the start's answer. */
const BACKGROUND_START_MARGIN_MS = 2_000
/** A link quiet this long (the ping loop hears every 15 s) is asked whether it answers, QUIET_PROBE_MS or its round trip's need, before work goes on it. */
const QUIET_LINK_MS = 20_000
const QUIET_PROBE_MS = 3_000
const DIAL_MS = 15_000
export const REPLY_MARGIN_MS = 30_000
export const LIST_MS = 5_000
const KILL_GRACE_MS = 3_000
/**
 * The longest a call from a session on another host holds its answer, from the start of the
 * call here, when its deadline is not known (its gateway gives up at 20 s).
 */
export const RELAYED_HOLD_MS = 12_000
/**
 * What a hold leaves before the caller's deadline (src/lib/answer-by.ts) for the answer to get
 * back: the route, the op executor's loopback, the relay frame, the tunnel, the host's gateway.
 * 2026-11-03, load ~150 on the Mac: the way in and back together took about 6 s.
 */
export const ANSWER_RETURN_MS = 8_000
const FOREGROUND_MAX_MS = 10 * 60_000
const BACKGROUND_MAX_MS = 2 * 60 * 60_000
const LOCAL = '__local__'
/**
 * The host stops what a run's shell left running in its process group when the server asks
 * (exec.run `endGroup`, src/providers/host-exec-group.ts): this server asks on every run, so the
 * help is true for it, and a daemon that updates under an older server keeps what that one says.
 */
export const GROUP_CAPABILITY = 'host-exec-group-v1'

export interface ExecParams {
  host: string
  command?: string
  argv?: string[]
  cwd?: string
  timeout_ms?: number
  background?: boolean
  /**
   * The user agreed that this command may show a dialog on that host's screen: a password one
   * (host-exec-prompts.ts) or a macOS permission one (host-exec-guards.ts permissionRisk).
   */
  allow_prompts?: boolean
  /** Stop at the first failing command, pipes included, and name it in the answer (host-exec-strict.ts). */
  strict?: boolean
  /**
   * The run only waits or reads, and the caller runs it again if it ends: a daemon update there
   * does not wait for it (src/providers/exec-runs-hold.ts). An older daemon ignores it.
   */
  resumable?: boolean
  /**
   * The run usually ends in seconds, though its deadline is longer (a poll a loaded host can make
   * slow): it may take a place beside a full cap, for 2 minutes at most (host-exec-slots.ts placeFor).
   */
  quick?: boolean
  /** Start where this task's last keep call on this host ended, and carry this one's end to the next (host-exec-keep.ts). */
  keep?: boolean
  /**
   * The run's id, chosen by the caller before the call leaves (the walnut CLI does): an answer
   * lost on the way back (2026-11-03: `hub_timeout` from a loaded Mac, the run started there)
   * still leaves an id to read. The same id again answers that run, never a second one.
   */
  job_id?: string
  /**
   * Run only under this grant (an id host_exec_list names, or GET /api/v1/host-exec/grants): no other grant counts,
   * none is made (not even a task on the user's own host gets one), and no letter asks the user.
   * The grant must be this task's on this host and live, and the host open, at the start and
   * again right before the run is sent; otherwise nothing runs (host-exec-grant.ts pinnedGrant).
   */
  grant_id?: string
  /** Return as soon as the output matches, a port listens or a file exists there (host-exec-wait.ts). */
  wait_for?: unknown
  /** How long the call waits for wait_for (default: a foreground run's deadline; 2 minutes with background); timeout_ms stays the run's deadline. */
  wait_ms?: number
}

/** A job the host has not confirmed (`at` set, not 0) may not have reached it yet: a refresh drops it only after this long. */
const REFRESH_GRACE_MS = 10_000

/**
 * The link host_exec, host_http and host_mcp send on, by `within` ms, with the daemon capability the
 * call needs: the daemon link, or, for a host reached only through its door with the experiment
 * door_daemon_calls on, the door (door-daemon-link.ts linkOrDoor), which carries only their commands.
 * Every caller has passed its own gate (the grant) before it dials.
 */
export async function dial(host: string, within = DIAL_MS, capability = 'host-exec-v1', what = 'run commands', waitBackMs = 0): Promise<HostLink> {
  const { doorWhenNoDaemonLink, linkOrDoor } = await import('./door-daemon-link.js')
  return dialOn(linkOrDoor, host, within, capability, what, doorWhenNoDaemonLink, waitBackMs)
}

/**
 * The daemon link itself, dialled and checked as `dial` does, for a feature that needs more than a
 * door carries (a terminal stream, a plugin's script).
 */
export async function dialDaemon(host: string, within = DIAL_MS, capability = 'host-exec-v1', what = 'run commands'): Promise<DaemonConnection> {
  const { link } = await import('./link.js')
  return dialOn(link, host, within, capability, what)
}

/** What dial gives: the daemon link, or a host's door (door-daemon-link.ts DoorDaemonLink). */
export type HostLink = DaemonConnection | DoorDaemonLink

/** dialOnce until the link is up or the time is out. Nothing is sent before it returns, so a host away for its update says so (sayHostUpdating). */
async function dialOn<T extends HostLink>(open: (host: string) => Promise<T>, host: string, within: number, capability: string, what: string, door?: (host: string) => Promise<T | null>, waitBackMs = 0): Promise<T> {
  try {
    return await dialWaiting(open, host, within, capability, what, door, waitBackMs)
  } catch (err) {
    throw await sayHostUpdating(err, host)
  }
}

/** `door`: the host's door while its daemon link is down (linkOrDoor's first choice), tried before any wait. */
async function dialWaiting<T extends HostLink>(open: (host: string) => Promise<T>, host: string, within: number, capability: string, what: string, door?: (host: string) => Promise<T | null>, waitBackMs = 0): Promise<T> {
  // Awake time, as dialOnce's own timer counts it (lib/awake-deadline.ts): a dial that spans a sleep
  // still has its time after the wake.
  const mark = armAwake()
  // A wait for the link may go on past DIAL_MS up to `waitBackMs` (a job read waits its caller's wait_ms).
  const budget = Math.max(1, Math.min(within, Math.max(DIAL_MS, waitBackMs)))
  // One deadline with the dial's own timer: a budget the machine slept in has the grace after the wake.
  const left = () => awakeBudgetLeftMs(mark, budget)
  const remote = normHost(host) !== LOCAL
  const { dialLinkBackStep, waitForLinkBack, LINK_BACK_MIN_LEFT_MS, LINK_BACK_PACE_MS } = await import('./dial-wait.js')
  // A link the reconnect loop brings back within this call's time is waited for, not dialled: the
  // call's own dial would run an attempt now, outside the loop's backoff (dial-wait.ts).
  let first: HostExecError | null = null
  if (!remote || await dialLinkBackStep(host, budget) !== 'wait') {
    try {
      return await dialOnce(open, host, budget, capability, what)
    } catch (err) {
      // A link on its way back (a reconnect after a wake or a drop) is waited for within this dial's
      // time, instead of the first failed reconnect being the answer. A link still up that did not
      // answer its check ('silent') is refused as before; one a check still judges after a wake or a
      // network change ('judging'), or a host network link held after one while walnut-net keeps its
      // connection ('holding', for a bounded part of the hold), answers or closes within seconds and
      // is waited for.
      if (!remote || !stillComing(err)) throw err
      first = err
    }
  }
  let logged = false
  for (;;) {
    const step = await dialLinkBackStep(host, left())
    if (step === 'no') throw first ?? await notBackError(host)
    if (step === 'up') {
      // The link is up again: the pool's fast path hands it out, nothing is dialled.
      try {
        return await dialOnce(open, host, left(), capability, what)
      } catch (err) {
        // A refusal of another kind, or a silent link, is the answer itself; still away, the first refusal's words stand.
        if (!stillComing(err)) throw err
      }
    } else if (door) {
      // A host with a door answers there while its link comes back, as linkOrDoor does (door_daemon_calls).
      const viaDoor = await door(host)
      if (viaDoor) return await dialOnce(async () => viaDoor, host, left(), capability, what)
    }
    if (!logged) { logged = true; log.session.info('host dial: the link is on its way back; the call waits for it within its time', { host, leftMs: left(), ...(first ? { error: first.message } : {}) }) }
    // Joins the loop's attempt, or waits for the one it scheduled: never a dial of this call's own.
    await waitForLinkBack(host, Math.min(LINK_BACK_PACE_MS, left() - LINK_BACK_MIN_LEFT_MS / 2))
  }
}

/** A dial's refusal a link coming back may change: away now (503 host_offline), and not a link up that answered no check. */
function stillComing(err: unknown): err is HostExecError {
  return err instanceof HostExecError && awayNow(err) && err.data?.quietLink !== 'silent'
}

/** A link that did not come back in the call's time: its standing cause (a login, a host key) when it has one. */
async function notBackError(host: string): Promise<HostExecError> {
  const name = await hostName(host)
  const cause = getReconnectCause(host)
  if (cause?.standing) return hostAwayError(`Walnut cannot reach ${name} right now (its last connect failed: ${cause.summary}). Nothing was sent there.`, { nothingSent: true })
  return hostAwayError(`Walnut cannot reach ${name} right now: its link is reconnecting and did not come back within this call's time, so nothing was sent there.`, { nothingSent: true })
}

/** The refusal of a host that is away now (503 host_offline): what a link coming back may change. */
function awayNow(err: HostExecError): boolean {
  return err.code === 'host_offline'
}

/** One try of dialOn, by `within` ms. */
async function dialOnce<T extends HostLink>(open: (host: string) => Promise<T>, host: string, within: number, capability: string, what: string): Promise<T> {
  const t0 = Date.now()
  let timer: AwakeTimer | undefined
  try {
    const conn = await Promise.race([
      open(host),
      // Counted awake (lib/awake-deadline.ts): a dial that began before this machine slept still has
      // its time after the wake, for the link to come back (2026-11-28: `dial timeout` at a dark wake).
      new Promise<never>((_, reject) => { timer = setAwakeTimeout(() => reject(markLinkFailure(new Error('dial timeout'), 'no-link')), Math.max(1, Math.min(within, DIAL_MS))) }),
    ])
    if (!needCapability(conn, capability)) {
      throw new HostExecError(`The Walnut server on ${await hostName(host)} needs an update before it can ${what} for other hosts (it updates on its next connect).`, 409, 'daemon_upgrade')
    }
    // A link that has said nothing for a while is asked first: it may have died where this side
    // cannot see it (this machine slept, its network changed), and work sent on it would be lost
    // (2026-11-04: a pinned run sent 11 s after the Mac woke went into a link that never answered
    // again). The check stays inside the dial's time: one that does not answer by then is silent.
    // Never this machine's own daemon: a loopback socket survives a sleep, and a starved daemon's
    // late pong is no dead link (work sent there waits in its socket, it is not lost). Never a door
    // either: its socket is pinged by the host, which closes one that answers no ping (host-dialer.ts).
    if (normHost(host) !== LOCAL && !(conn instanceof DoorDaemonLink)) {
      const daemon = conn as DaemonConnection
      const left = Math.max(250, Math.min(within, DIAL_MS) - (Date.now() - t0))
      // As long as this link's round trip needs (review 4: a healthy link with a 3.4 s round trip
      // was refused at 3 s, its pong 0.4 s later), within the dial's time.
      const needs = Math.max(QUIET_PROBE_MS, daemon.probeDeadlineMs?.(QUIET_PROBE_MS) ?? QUIET_PROBE_MS)
      const quiet = await quietCheck(daemon, Math.min(left, needs))
      if (quiet !== null) throw hostAwayError(quietRefusal(await hostName(host), quiet), { quietLink: quiet })
    }
    return conn
  } catch (err) {
    if (err instanceof HostExecError) throw err
    throw (await nothingSent(err, host)) ?? hostAwayError(`Walnut cannot reach ${await hostName(host)} right now (${err instanceof Error ? err.message : String(err)}).`)
  } finally {
    timer?.clear()
  }
}

/**
 * A failure that left nothing on the host, as the answer (`nothingSent`: a run's slot is free, and no
 * job is named): this machine's standing may not use the host's door (door-daemon-link.ts
 * DoorDaemonRefusal: handing over, or a newer leader stands there), or the request never left
 * (HostRequestNotSent: a door that carried nothing, then no daemon link in the time left either).
 */
async function nothingSent(err: unknown, host: string): Promise<HostExecError | null> {
  if (err instanceof DoorDaemonRefusal) return new HostExecError(`${clause(err.message)}. Nothing was sent to ${await hostName(host)}.`, 503, 'not_permitted', { nothingSent: true })
  if (neverTaken(err)) return await sayHostUpdating(hostAwayError(`Walnut cannot reach ${await hostName(host)} right now (${err instanceof Error ? err.message : String(err)}). Nothing ran there.`, { nothingSent: true }), host) as HostExecError
  if (requestNotSent(err)) return hostAwayError(`Walnut cannot reach ${await hostName(host)} right now (${err instanceof Error ? err.message : String(err)}). Nothing was sent there.`, { nothingSent: true })
  return null
}

type QuietVerdict = 'heard' | 'alive' | 'dropped' | 'silent' | 'judging' | 'holding' | 'down'

/**
 * A quiet link's check, answered within `ms` on the probe's own clock (recheckQuiet `withinMs`: judged
 * after this loop read what came in, one more round when its timer fired late). No second timer
 * here: one fired after a held loop called a link silent while its pong was already in (review 3).
 * Null when it may carry work.
 */
async function quietCheck(conn: { recheckQuiet?: (o: { quietMs: number; deadlineMs: number; withinMs?: number }) => Promise<QuietVerdict> }, ms: number): Promise<'dropped' | 'silent' | 'judging' | 'holding' | 'down' | null> {
  if (!conn.recheckQuiet) return null
  const v = await conn.recheckQuiet({ quietMs: QUIET_LINK_MS, deadlineMs: ms, withinMs: ms })
  return v === 'heard' || v === 'alive' ? null : v
}

/** Said of this call only: what an earlier call started there runs on (a retry of a job is no new run). */
function quietRefusal(name: string, v: 'dropped' | 'silent' | 'judging' | 'holding' | 'down'): string {
  const kept = 'what an earlier call started there keeps running'
  if (v === 'down') return `Walnut cannot reach ${name} right now: its link went down just now, so this call sent nothing there (${kept}). Walnut reconnects by itself: call again in a moment.`
  if (v === 'holding') return `Walnut cannot reach ${name} right now: its link went quiet after this machine's network changed or it woke, and Walnut is holding it while the host network keeps its connection, so this call sent nothing there (${kept}). Call again in a moment.`
  if (v === 'judging') return `Walnut cannot reach ${name} right now: its link has not answered since this machine woke or its network changed, so this call sent nothing there (${kept}). Walnut closes and redials it within a few seconds: call again in a moment.`
  if (v === 'dropped') return `Walnut cannot reach ${name} right now: its link had been quiet and did not answer a check, so Walnut closed it and this call sent nothing there (${kept}). Walnut is reconnecting to it: call again in a moment.`
  return `Walnut cannot reach ${name} right now: its link had been quiet and did not answer a check just now, so this call sent nothing there (${kept}). Call again in a moment.`
}

/** What a failed step names that looks like a credential (its command, line, the `return` it ran), hidden like the output's lines. */
const HIDDEN_STEP = '[hidden by Walnut: it looks like a credential]'
async function hideStepSecrets<T extends { command: string; text?: string; returned?: string }>(step: T): Promise<T> {
  const out = { ...step }
  for (const k of ['command', 'text', 'returned'] as const) {
    const v = out[k]
    if (typeof v === 'string' && v && (await redact(v)).redacted) out[k] = HIDDEN_STEP
  }
  return out
}

/** The host's refusal as an answer: its words, and a status by its code. */
const DAEMON_STATUS: Record<string, number> = { cwd_missing: 400, bad_request: 400, unknown_job: 404, task_dir_unset: 409, may_prompt: 409, job_exists: 409, host_guard: 409, host_guard_silent: 409, stopped_first: 409, busy: 429, HOME_HANDED_OVER: 409 }

export function daemonError(reply: Record<string, unknown>, fallback: string): HostExecError {
  const code = typeof reply.code === 'string' ? reply.code : 'host_failed'
  const msg = typeof reply.error === 'string' ? reply.error.replace(/^exec\.\w+ failed: /, '') : fallback
  const never = neverStartedOf(reply)
  // A host's own busy (its wait caps, host-exec-core.ts) names its cap for the host.busy count.
  return new HostExecError(msg, Object.hasOwn(DAEMON_STATUS, code) ? DAEMON_STATUS[code] : 502, code, { ...(code === 'busy' ? { cap: 'host-side' } : {}), ...(never !== undefined ? { neverStarted: never } : {}) })
}

/**
 * Why the host says a run of the asking task's never started (host-exec-core.ts noJob, beside its
 * `unknown_job`: its process manager ended before it told the run's wrapper to go, or its start
 * failed there), read from the host's reply or from the data of the error made of it; undefined
 * for any other answer. Such a run is no run: nothing ran, and its id may run again. 2026-12-18:
 * the server knew only `unknown_job`, so the same job_id sent again was answered "already ran ...
 * Nothing ran again", and its caller took the command for run.
 */
export function neverStartedOf(from: Record<string, unknown>): string | undefined {
  return typeof from.neverStarted === 'string' && from.neverStarted !== '' ? from.neverStarted : undefined
}

/** A failed or timed-out send to the host: the host is away or slow (hostLostError), never a server error. */
export async function ask(conn: HostLink, host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const heard = heardMark(conn)
  try {
    const reply = await conn.send(cmd, params, timeoutMs) as Record<string, unknown>
    // Its old Walnut server still drains for the update and the call's time is out: the host is away.
    if (isDaemonDrainRefusal(reply)) {
      const away = new Error(String(reply.error ?? 'the Walnut server there is shutting down'))
      throw neverTaken(reply) ? markNeverTaken(away) : away
    }
    return reply
  } catch (err) {
    throw (await nothingSent(err, host)) ?? hostLostError(await hostName(host), err, { linked: heardSince(conn, heard) })
  }
}

/**
 * What the link has heard from its host so far (DaemonConnection.heardBytes), or null on a link that
 * does not count it (a door link). With heardSince: the host was heard while a call waited, so a call
 * that ran out of time met a slow host, not a dead link. `connected` alone says only that nothing has
 * noticed a drop yet (a half-open socket, a door link's constant true): review, 2026-12-10.
 */
export function heardMark(conn: unknown): number | null {
  const n = (conn as { heardBytes?: unknown } | null)?.heardBytes
  return typeof n === 'number' && n >= 0 ? n : null
}

/** True only when the link is still up and heard its host since `mark`; undefined when it cannot tell. */
export function heardSince(conn: unknown, mark: number | null): boolean | undefined {
  if (mark === null) return undefined
  const now = heardMark(conn)
  return (conn as { connected?: unknown }).connected === true && now !== null && now > mark
}

/**
 * Every read of a job's output on the server goes through here (ratchet:
 * tests/core/hosts/grant-recheck-ratchet.test.ts): the task's grant is read right before the read
 * is sent and again when its answer comes back, so nothing a job printed after a revoke is shown.
 */
export async function readJob(conn: HostLink, host: string, taskId: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const { assertMayRead, readStopWatch } = await import('./host-exec-grant.js')
  await assertMayRead(taskId, host, params.jobId)
  // A revoke while the host holds the read ends the call then; the host's answer, when it comes, is dropped.
  const watch = await readStopWatch(taskId, host, params.jobId)
  // A plain held read (no `until`: a wait_for read answers by its own `by`) tells how long this host's
  // answers take to come back after a wait (host-answer-margin.ts), timed around the send alone.
  const wait = typeof params.wait === 'number' && params.wait > 0 && params.until === undefined ? params.wait : 0
  const sentAt = Date.now()
  try {
    const reply = await Promise.race([ask(conn, host, 'exec.read', params, timeoutMs), watch.stopped])
    if (wait) noteHeldRead(host, wait, sentAt, { held: heldWholeWait(params, reply) })
    await assertMayRead(taskId, host, params.jobId)
    return reply
  } catch (err) {
    if (wait && callRanOut(err)) {
      noteHeldRead(host, wait, sentAt, { ranOutAfterMs: timeoutMs })
      if (err instanceof HostExecError && err.data.answerLate === true && !answersLateOften(host)) markExpectedRefusal(err)
    }
    throw err
  } finally {
    watch.off()
  }
}

/** The read held to the end of its wait: the run still goes and nothing new came past its offset. */
function heldWholeWait(params: Record<string, unknown>, reply: Record<string, unknown>): boolean {
  return reply.running === true && typeof params.offset === 'number' && reply.nextOffset === params.offset
}

/** How long one call may hold its answer: a session on another host reaches us through its gateway, which gives up at 20 s. */
function holdBudget(caller: Caller, wanted: number, since: number): number {
  return Math.max(0, Math.min(wanted, budgetLeft(caller, since)))
}

/**
 * What is left of a call's answer time. A call relayed by a host's gateway carries its deadline (the
 * relay sets it, src/lib/answer-by.ts): to it less the way back, and for a session on another host
 * at most RELAYED_HOLD_MS from `since`, since the way in is not counted. A call with no deadline
 * reached this server on its own (the CLI over HTTP, the browser) and waits as long as it asks,
 * whichever host its session runs on (2026-11-05 review: a session that called the server
 * directly from the server's own machine was held 10 s a read, as if a gateway stood between).
 */
export function budgetLeft(caller: Caller, since: number): number {
  const now = sleepLedgerNow()
  const by = ambientAnswerBy()
  if (by === undefined) return Number.POSITIVE_INFINITY
  // A caller on this machine slept with it, and its daemon moves the relay's deadline by that sleep
  // (daemon-standalone.ts relayAttemptEnded): so does this budget, or every dial after a wake gets
  // about 1 ms (lib/sleep-ledger.ts). A caller on another host did not sleep: its deadline stands.
  if (caller.host === LOCAL) return by + sleptBetween(since, now) - ANSWER_RETURN_MS - now
  return Math.min(RELAYED_HOLD_MS - (now - since), by - ANSWER_RETURN_MS - now)
}

/** Below this much time left, a relayed call starts nothing: its answer could not get back. */
const START_MIN_LEFT_MS = 4_000

export const HOST_WAIT_MAX_MS = 60_000 // the host holds one read at most this long

/**
 * At a cap, ask the hosts which of our jobs still run: a background job nobody read again may have
 * ended. One list per host at a time, shared by every call waiting there (refreshHostOnce); what
 * it says of a run that still goes (its start, its output's size) is kept for the refusal.
 */
async function refreshRunning(pred: (r: Slot) => boolean, within: number): Promise<void> {
  if (within < 2_000) return
  const hosts = new Set([...running.values()].filter(pred).map((r) => r.host))
  // The look has bounds of its own, not the first waiter's: each waiter waits for it at most `within`.
  await Promise.all([...hosts].map((h) => refreshHostOnce(h, within, LOOK_FRESH_MS, LOOK_DIAL_MS + LIST_MS + 1_000, async () => {
    const asked = Date.now()
    const gen = lookGeneration()
    // The host away throws: the look failed, its count stands until the jobs' own deadlines.
    const conn = await dial(h, LOOK_DIAL_MS)
    const reply = await conn.send('exec.list', { running: true }, LIST_MS) as { ok?: boolean; jobs?: Array<{ jobId: string; running: boolean; ms?: number; outputBytes?: number; detached?: boolean }> }
    if (!reply.ok || !Array.isArray(reply.jobs)) throw new Error('no list')
    if (gen !== lookGeneration()) return
    const live = new Map(reply.jobs.filter((j) => j.running).map((j) => [j.jobId, j]))
    for (const [id, r] of running) {
      if (r.host !== h || r.pending) continue
      const seen = live.get(id)
      if (seen) noteSeen(r, seen)
      else if (r.at < asked - REFRESH_GRACE_MS) release(id)
    }
  })))
}

/**
 * Reads what kind of machine a host is, for its places: a pod, or another nobody sits at (one in a cloud
 * that stays on; a desktop left on for a week stays on too, and is a person's). Not known now: it stays
 * what it was last read as.
 */
async function noteHostKind(host: string): Promise<void> {
  try {
    const kind = await hostKind(host)
    notePodHost(host, kind === 'pod')
    noteCloudHost(host, kind !== 'person')
  } catch { /* as last read */ }
}

async function hostKind(host: string): Promise<'pod' | 'cloud' | 'person'> {
  const [{ hostStaysOn, readHostCapabilities }, { isPodHost }, { getConfig }] = await Promise.all([import('./capability-reader.js'), import('../pods/rows.js'), import('../config-manager.js')])
  if (isPodHost(host, (await getConfig()).hosts ?? {})) return 'pod'
  return await hostStaysOn(host) && ((await readHostCapabilities(host))?.tags.includes('cloud') ?? false) ? 'cloud' : 'person'
}

/**
 * A slot for `jobId` under both caps, taken in the line (host-exec-line.ts waitInLine: in the same
 * step as the count, and in the order the calls came). At a cap the call waits in the line, at most
 * LINE_WAIT_MAX_MS (SLOT_WAIT_MAX_MS for a caller with no deadline) and half of what its answer time
 * leaves, asking the hosts now and then which runs still go (a background job nobody read again may
 * have ended). Refused, it says when its turn comes (retry_after_ms).
 * A run that only waits (`waitOnly`, resumable) takes its caller's and its host's places for waits, never one for work (host-exec-slots.ts).
 * A short run (`short`: its deadline is at most BESIDE_MAX_MS, foreground or background; placeFor),
 * or a quick one (`quick`: the caller's word that it usually ends in seconds; for BESIDE_MAX_MS), may take one of the places beside a full cap, once a look at the hosts found the cap still full (a
 * background job nobody read may have ended), so long runs never refuse short commands.
 */
async function takeSlot(caller: Caller, host: string, jobId: string, since: number, waitOnly: boolean, background: boolean, short: boolean, quick: boolean, runMs: number, line: ExecCall, recheck: () => Promise<unknown>): Promise<{ ms: number; place: Place }> {
  const t0 = Date.now()
  await noteHostKind(host)
  // A refresh may use at most half of what is left, so the run itself still fits.
  const share = () => Math.min(DIAL_MS + LIST_MS, (budgetLeft(caller, since) - START_MIN_LEFT_MS) / 2)
  // A foreground run keeps half of what is left for its own output; a background run only needs
  // its start, so it waits for a slot until just enough is left for that (a relayed call, about
  // 6 s of its 12, not 4: fewer of the gateway's asks again, 2026-12-09).
  const left0 = budgetLeft(caller, since) - START_MIN_LEFT_MS
  const slotShare = background ? left0 - BACKGROUND_START_MARGIN_MS : left0 / 2
  // A caller that said when it stops waiting waits in the line for most of it; one that did not
  // (an older client) as long as before (host-exec-line.ts).
  const most = Number.isFinite(left0) ? LINE_WAIT_MAX_MS : SLOT_WAIT_MAX_MS
  const waitUntil = Date.now() + Math.max(0, Math.min(most, slotShare))
  const owner = placeOwner(caller)
  const got: LineAnswer = await waitInLine({
    jobId, taskId: caller.taskId, owner, host, waitOnly, short, quick, inCall: !background && !waitOnly, runMs, waitUntil,
    pendingMs: DIAL_MS + 2 * REPLY_MARGIN_MS,
    // The caller left (its request closed): out of the line, nothing runs. A call through a host's
    // gateway is asked again under its op id, and keeps its turn for that ask.
    ...(line.signal ? { signal: line.signal } : {}), relayed: caller.host !== LOCAL, ...(line.callId ? { callId: line.callId } : {}),
  }, {
    // A revoke or the host's hard stop while it waits answers as that at once (403), never as a
    // full host after the whole wait, and asks the host nothing more. This server's stop is told too,
    // while the links are open: nothing ran, and the caller's gateway sends the call to the next server.
    recheck: async () => {
      if (isServerStopping()) throw new HostExecError(`The Walnut server is restarting${serverStopNote()} while this call waited for a free place; nothing ran. Send it again once Walnut is back, in a few seconds.`, 503, 'server_restarting', { nothingSent: true })
      return await recheck()
    },
    look: (full) => refreshRunning(capPlaces(full, owner, host), share()),
    lookEveryMs: SLOT_REFRESH_MS, pollMs: SLOT_POLL_MS,
  })
  if ('left' in got) {
    log.session.info('host exec: the caller left while its call waited for a place, nothing ran', { taskId: caller.taskId, host, jobId, waitedMs: got.waitedMs })
    throw new HostExecError('The call was gone before a place came free; nothing ran.', 499, 'caller_gone')
  }
  if ('place' in got) return { ms: got.waitedMs, place: got.place }
  const { full, retryAfterMs, firstRetryMs } = got
  // Worded for both callers: one that hears this at once, and one whose host's gateway
  // asked again until its call's time ran out (gateway-core.ts busyRelayAgainMs).
  const late = `and no slot came free in time for this call${got.ahead ? ` (${got.ahead} earlier ${got.ahead === 1 ? 'call waits' : 'calls wait'} for it in line ahead of this one)` : ''}; nothing ran`
  // The caps count host_exec runs, wherever they run (2026-11-05 review: "on other hosts" for four runs on __local__).
  // Every cap names the runs that hold it, whose they are, how long they ran and were silent,
  // and how to free one (2026-12-09: 471 refusals of a full clouddev named none, and three of
  // its eight places were held for two hours by test runs that had hung).
  const holders = holdersOf(capPlaces(full, owner, host), jobId)
  // A long run at its caller's own full places or at its host's, all live, is told so (ownPace): the alarm counts it apart.
  const paced = ownPace(full, waitOnly, short, quick, holders) ? { ownPace: true } : undefined
  // retry_after_ms: when this call's turn comes at the latest (every run ahead to its deadline,
  // host-exec-line.ts turnAt); retry_first_ms: a realistic first try (recent runs' median hold).
  // So its caller sends it again once or twice, not in rounds (2026-12-18: 810 refusals in a day).
  const data: Record<string, unknown> = { cap: full, ...paced, ...(holders.length ? { running: holders } : {}), retry_after_ms: retryAfterMs, retry_first_ms: firstRetryMs }
  // The request log's 429 line names neither the caller's task nor who held the places, and
  // its repeats log at info (handled-failure.ts busyKey): this line keeps both for the
  // investigation (2026-12-11: a full clouddev's refusals could not be traced to their holders).
  const ownerField = owner !== caller.taskId ? { owner } : undefined
  // `run`: the kind of run the caller asked for, the one that decides a place beside a full cap
  // (placeFor). 2026-12-15: a relay dropped the land queue's quick on the way, its one-second
  // polls arrived as long runs and waited at clouddev's full cap, and no line said so.
  const run = waitOnly ? 'wait' : short ? 'short' : quick ? 'quick' : 'long'
  log.session.info('host exec: cap full, nothing ran', {
    taskId: caller.taskId, ...ownerField, host, jobId, cap: full, ...paced, run, background, waitedMs: Date.now() - t0, retryAfterMs, firstRetryMs, ahead: got.ahead,
    holders: holders.slice(0, 12).map((h) => `${h.jobId} ${h.taskId} on ${h.host}${h.waitOnly ? ' waits' : ''}${h.ranMs !== undefined ? ` ${Math.round(h.ranMs / 1000)}s` : ''}`),
    ...(holders.length > 12 ? { moreHolders: holders.length - 12 } : {}),
  })
  const again = retrySaid(firstRetryMs, retryAfterMs, got.retryCapped)
  const together = callerScope(host) ? 'on one pod' : 'on all hosts together'
  if (full === 'task') {
    const beside = short || quick ? besideSaid('task', owner, host) : ''
    const how = holdersSaid(holders, caller.taskId, 8, owner) || ' Wait for one (host_exec_read) or stop one (host_exec_stop), then run it again.'
    throw new HostExecError(`${ownerSaid(caller)} already runs ${MAX_RUNNING_PER_TASK} host_exec commands${beside}, the most it may run at once ${together}, ${late}.${how}${again}`, 429, 'busy', data)
  }
  if (full === 'task-waits') throw new HostExecError(`${ownerSaid(caller)} already runs ${MAX_WAITING_PER_TASK} host_exec commands that only wait (resumable), the most it may run at once ${together}, ${late}.${holdersSaid(holders, caller.taskId, 8, owner)}${again}`, 429, 'busy', data)
  if (full === 'host-waits') throw new HostExecError(`${await hostName(host)} already runs ${MAX_WAITING_PER_HOST} host_exec commands that only wait (resumable), the most it runs at once for all tasks, ${late}.${holdersSaid(holders, caller.taskId, 8, owner)}${again}`, 429, 'busy', data)
  const beside = short || quick ? besideSaid('host', owner, host) : ''
  throw new HostExecError(`${await hostName(host)} already runs ${maxRunningOn(host)} host_exec commands${beside}, the most it runs at once for all tasks, ${late}.${holdersSaid(holders, caller.taskId, 8, owner)}${again}`, 429, 'busy', data)
}

/**
 * The refusal's last sentence: when to try the call again (retry_first_ms, the recent runs' median
 * hold), and by when its turn comes at the latest (retry_after_ms, every run ahead to its deadline).
 */
function retrySaid(firstMs: number, latestMs: number, capped: boolean): string {
  const first = firstMs < latestMs ? ` Try it again in about ${waitSaid(firstMs)} (retry_first_ms: recent runs held their places about that long), not sooner;` : ` Try it again in ${waitSaid(firstMs)}, not sooner;`
  return capped
    ? `${first} the runs ahead of it have long deadlines, so no turn is sure within ${waitSaid(latestMs)} (retry_after_ms).`
    : `${first} its turn comes at the latest by ${waitSaid(latestMs)} from now (retry_after_ms: when the runs ahead of it reach their deadlines; they usually end sooner).`
}

/** A wait as a refusal names it, never shorter than it is: whole seconds under two minutes, else whole minutes. */
function waitSaid(ms: number): string {
  return ms < 120_000 ? `${Math.max(1, Math.ceil(ms / 1000))} s` : `${Math.ceil(ms / 60_000)} min`
}

/**
 * The answer an agent reads: the run's state and its output, credential-looking lines hidden.
 * `truncated` says output BEFORE this answer's is missing: a tail that starts past the log's
 * start. A read from an offset the reader chose has everything from there (2026-11-03: a read at
 * the log's very end said truncated and sent the reader back to offset 0); `more` says output
 * AFTER it is waiting (read again from nextOffset). `blocked` is a run the host stopped at a dialog.
 */
export async function jobAnswer(host: string, jobId: string, reply: Record<string, unknown>, opts: { known?: RunShape; fromOffset?: boolean; bashLine?: boolean } = {}): Promise<Record<string, unknown> & { redactedLines?: number }> {
  const { shapeOf } = await import('./host-exec-legacy.js')
  if (reply.running !== true) release(jobId)
  const raw = typeof reply.output === 'string' ? reply.output : ''
  const keepMod = await import('./host-exec-keep.js')
  const redacted0 = await redact(raw)
  const { redacted, keyToEnd } = redacted0
  // keep's could-not-save mark, said as a sentence on its own line (host-exec-keep.ts).
  const text = keepMod.withKeepMarkSaid(redacted0.text, jobId)
  const strict = await import('./host-exec-strict.js')
  // Read from the output as it came: a step whose command looks like a credential had its whole
  // line hidden, and the step with it (2026-11-05 review sol13: `test password=… = x` named none).
  // keep's mark, printed after the line ended, is not part of the line's output for this.
  const failedStep = reply.running !== true ? strict.failedStepOf(keepMod.withoutKeepMark(raw, jobId), jobId, reply.exitCode) : null
  // bash's own line number serves only the run's lookup of the step (functionCall); never shown.
  if (failedStep && !opts.bashLine) { delete failedStep.bashLine; delete failedStep.inner }
  // A strict run's own lines say the failing step once, and name what failedStep names. The run's
  // lookup (bashLine) still reads the command as it is, and hides it after.
  const hidden = failedStep ? await hideStepSecrets(failedStep) : null
  const named = opts.bashLine ? failedStep : hidden
  // The run names it once, after its own lookup (the line's sealed marker is still there for it).
  const shown = !hidden ? text : opts.bashLine ? strict.withoutInnerMarks(text, jobId) : strict.withStepNamed(strict.withoutInnerMarks(text, jobId), hidden, jobId)
  const offset = typeof reply.offset === 'number' ? reply.offset : undefined
  // What it left running that was stopped, named by ps on the host: hidden like the output (an
  // argument may carry a token the line took from the environment).
  const left = Array.isArray(reply.leftCommands) ? (await redact(reply.leftCommands.filter((c) => typeof c === 'string').join('\n'))).text.split('\n').filter(Boolean) : []
  // The log is at least as long as where this read ended: a host from before 2026-12-15 answers a
  // running detached run's outputBytes as 0 (providers/host-exec-core.ts view), and a reader
  // told to go on from it went back to the log's start.
  const outputBytes = typeof reply.outputBytes === 'number' && typeof reply.nextOffset === 'number' ? Math.max(reply.outputBytes, reply.nextOffset) : reply.outputBytes
  const more = opts.fromOffset === true && typeof reply.nextOffset === 'number' && typeof outputBytes === 'number' && reply.nextOffset < outputBytes
  const blocked = reply.blocked && typeof reply.blocked === 'object' ? reply.blocked : null
  return {
    host, jobId, running: reply.running === true, exitCode: reply.exitCode ?? null, signal: reply.signal ?? null,
    timedOut: reply.timedOut === true, ms: reply.ms, cwd: reply.cwd, ...shapeOf(reply, opts.known), output: shown,
    // The screen gate on that host refused the line before any of it ran (providers/screen-gate.ts): its output says why.
    ...(reply.exitCode === SCREEN_REFUSED_EXIT && raw.startsWith(SCREEN_REFUSED) ? { refused: 'screen_in_use' } : {}),
    truncated: opts.fromOffset === true ? false : offset !== undefined ? offset > 0 : reply.truncated === true,
    ...(more ? { more: true } : {}),
    offset: reply.offset, nextOffset: reply.nextOffset,
    outputBytes, logFile: reply.logFile, ...(blocked ? { blocked } : {}), ...(redacted ? { redactedLines: redacted } : {}), ...(keyToEnd ? { redactedToEnd: true } : {}),
    // Processes it left running in the background were stopped when the shell exited (host-exec-group.ts);
    // `outputCut`: one outside its group held its output, and still runs.
    ...(reply.leftBehind === true ? { leftBehind: true, ...(left.length ? { leftCommands: left } : {}) } : {}),
    ...(reply.outputCut === true ? { outputCut: true } : {}),
    // While it runs: its shell has exited (what it left is being stopped), or how long to its
    // deadline on the host (0: the host is stopping it there).
    ...(reply.running === true && reply.shellExited === true ? { shellExited: true } : {}),
    // host_exec_stop asked, and the host is stopping it (its 3 s before SIGKILL).
    ...(reply.running === true && reply.killed === true ? { stopAsked: true } : {}),
    // It ended because host_exec_stop asked (the only sender of exec.kill).
    ...(reply.running !== true && reply.killed === true ? { stoppedByCall: true } : {}),
    // The daemon that ran it stopped first (an update or a crash): no exit was kept (host-exec-recall.ts).
    ...(reply.running !== true && reply.daemonEnded === true ? { daemonEnded: true } : {}),
    // Who ended it that way: a rollback to a version that cannot follow a run that outlives its daemon (detached-registry.ts).
    ...(reply.running !== true && reply.endedBy === 'rollback' ? { endedBy: 'rollback' } : {}),
    // Its deadline passed while the host could not check its pid: no longer followed, never signalled, it may still run there.
    ...(reply.running !== true && reply.endedBy === 'let-go' ? { endedBy: 'let-go', note: 'Walnut on the host could not confirm this process is still the run, so it stopped following it at its deadline without signalling it; it may still run: check for it there and stop it by hand.' } : {}),
    // Still running, but a stop from Walnut cannot reach it now (the host could not yet confirm the process is the run).
    ...(reply.running === true && reply.unsignalled === true ? { unsignalled: true, note: 'Walnut on the host could not confirm this process is still the run, so it will not signal it: host_exec_stop cannot end it now; stop it by hand there if needed.' } : {}),
    // It runs so it outlives the host's daemon: a restart there neither ends nor loses it (work-survives.ts).
    ...(reply.detached === true ? { detached: true } : {}),
    // The host took exec.run `resumable`: an update there does not wait for it (an older daemon never says so).
    ...(reply.resumable === true ? { resumable: true } : {}),
    ...(reply.running === true && typeof reply.deadlineInMs === 'number' ? { deadlineInMs: reply.deadlineInMs } : {}),
    // Stopped at its deadline, the signal a second or more late (the host wrote why first, slowly): it ran that much past timeoutMs.
    ...(reply.timedOut === true && typeof reply.timeoutLateMs === 'number' ? { timeoutLateMs: reply.timeoutLateMs } : {}),
    ...(named ? { failedStep: named } : {}),
  }
}

/**
 * A command that would make sound on that machine (speech, a player, a volume change or an unmute) never
 * runs, with no override: the same rule the Bash hook holds every session to (src/providers/sound-guard.ts).
 * Nor one that sends real input to its screen (cliclick, System Events keys, an accessibility action),
 * unless its own line names why (WALNUT_INPUT_REASON): then the answer is that input, which the screen
 * gate on that host decides when the line runs there (providers/screen-gate.ts), or null where the gate is off.
 */
function refuseSound(line: string): string | null {
  if (!soundGuardOn()) return null
  if (screenGateOn() && writesScreenGateFiles(line)) {
    throw new HostExecError("Walnut refused this command: it would write the screen gate's files, which hold the person's yes to an agent acting on the screen they are using. Only their own yes writes one (walnut approve --screen-pass). Nothing ran.", 409, 'screen_gate_files')
  }
  const { hit: what, gated } = judgeLine(line)
  if (!what) return screenGateOn() ? gated : null
  if (what.startsWith(INPUT_PREFIX)) {
    throw new HostExecError(`Walnut refused this command: ${refusalAdvice(what)} Nothing ran.`, 409, 'foreground_input', { input: what.slice(INPUT_PREFIX.length) })
  }
  throw new HostExecError(`Walnut refused this command: ${refusalAdvice(what)} Nothing ran.`, 409, 'makes_sound', { sound: what })
}

/**
 * A line that names the screen gate's folder and writes: the rule of every session's own hook
 * (approvals-guard-hook.ts), held here for a command sent to another machine. Reading stays open.
 */
function writesScreenGateFiles(line: string): boolean {
  if (!/open-walnut\/screen-gate|cd [^;&|]*tmp\/open-walnut[\s\S]*screen-gate/i.test(line)) return false
  const c = line.replace(/[0-9]?>(&[0-9]|\/dev\/null)/g, '')
  return />|(sed|perl|ruby|yq)[^;&|]* -[a-z]*i|(^|[ ;&|("':])(tee|mv|cp|rm|truncate|dd|ln|install|rsync|chmod|chown|python3?|node|bun|deno|osascript) /i.test(c)
}

/** A test's machine for the screen gate (its idle time and lease directory as files): the real gate reads the host's own keyboard and mouse. */
let screenGateForTesting: ScreenGateOptions = {}
export function setScreenGateForTest(o: ScreenGateOptions | null): void { screenGateForTesting = o ?? {} }

/** A command that can show a dialog on a Mac's screen runs only with `allow_prompts` (host-exec-prompts.ts). */
async function screenForPrompts(host: string, line: string, allowed: boolean, cwd: string | undefined, taskId: string): Promise<void> {
  if (allowed) return
  const { promptRefusal } = await import('./host-exec-prompts.js')
  const refusal = await promptRefusal(host, line, cwd, taskId)
  if (refusal) throw new HostExecError(refusal.message, 409, 'may_prompt', { prompt: refusal.what })
}

/**
 * Run one command on another host for the caller's task. The host always runs it as a
 * job; a foreground call then waits for it to end, at most until its deadline, or, for a
 * call that crossed a host's gateway (it gives up at 20 s), until ANSWER_RETURN_MS before
 * that (budgetLeft): a retry after a lost answer would run the command twice. A run still
 * going comes back `running` with its jobId.
 */
export async function execOnHost(params: ExecParams, callerSid: string | undefined, line: ExecCall = {}): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  // A call whose job_id this server already sent to a host is a resend (a lost answer, a restart between):
  // that host may hold its run, so a refusal that could not ask it never says "nothing ran" (host-exec-resend.ts).
  // Decided on entry: this call's own send writes the id down, and must not make it a resend.
  const asked = typeof params.job_id === 'string' && JOB_ID_RE.test(params.job_id) ? params.job_id : ''
  // The same job_id while its first call still waits for a place or its start: that call's answer, never a second run.
  const first = asked ? inFlight.get(asked) : undefined
  if (first) return sameCallAgain(first, asked, params, callerSid, t0)
  const call: Call = {}
  const answer = (async () => {
    const resend = asked ? !!((await import('./host-exec-jobs.js')).startedRun(asked) ?? await (await import('./host-exec-sent-ids.js')).sentIdOf(asked)) : false
    try {
      return await execOnHostOnce(params, callerSid, t0, call, line)
    } catch (err) {
      // The earlier send's run never started, the host said (call.first): there is none it may still hold.
      if (!resend || call.first || !(err instanceof HostExecError)) throw err
      throw (await import('./host-exec-resend.js')).withHeldJobLineIfRefused(err, asked, String(params.host ?? ''))
    }
  })()
  // Set before anything here awaits, so a second call with this id finds it.
  if (asked) inFlight.set(asked, { taskId: callerOf(callerSid).then((c) => c.taskId, () => null), host: String(params.host ?? ''), answer })
  try {
    return await answer
  } finally {
    if (asked && inFlight.get(asked)?.answer === answer) inFlight.delete(asked)
    // The call answered, or failed: a run of it that goes on is no longer one a call waits on. A
    // place beside a full cap stays taken until the run ends, so those places stay bounded (host-exec-slots.ts).
    const slot = call.jobId ? running.get(call.jobId) : undefined
    if (slot) slot.inCall = false
    call.over?.()
  }
}

/**
 * What execOnHost keeps of one call.
 * `jobId`: the run this call sent, once sent, so execOnHost marks it as no longer waited on.
 * `first`: the id was sent before, and the host said that run never started, so this call is its first run.
 * `over`: the call is sending its id (host-exec-slots.ts sendBegins); called when the call is over.
 */
interface Call { jobId?: string; first?: true; over?: () => void }

/** What the route knows of a call beyond its arguments: its caller left (`signal`), and the id its gateway resends it under (`callId`). */
export interface ExecCall { signal?: AbortSignal; callId?: string }

/**
 * The calls in flight under a job_id their caller chose. A place is counted only once a call has one
 * (host-exec-line.ts), so before this a resend with the same job_id while the first still waited in
 * the line joined it too, and both ran under one id: the cap counted one, and either one's end freed
 * the other's place (2026-12-18 review).
 */
const inFlight = new Map<string, { taskId: Promise<string | null>; host: string; answer: Promise<Record<string, unknown>> }>()

/** The same job_id again while its first call is in flight: that call's answer, within this call's own time. */
async function sameCallAgain(first: { taskId: Promise<string | null>; host: string; answer: Promise<Record<string, unknown>> }, jobId: string, params: ExecParams, callerSid: string | undefined, t0: number): Promise<Record<string, unknown>> {
  const caller = await callerOf(callerSid)
  if (await first.taskId !== caller.taskId || first.host !== String(params.host ?? '')) throw jobTaken(jobId)
  const left = budgetLeft(caller, t0) - START_MIN_LEFT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = await Promise.race([
    first.answer.then((v) => ({ v }), (e: unknown) => ({ e })),
    ...(Number.isFinite(left) ? [new Promise<null>((r) => { timer = setTimeout(() => r(null), Math.max(1, left)) })] : []),
  ]).finally(() => clearTimeout(timer))
  if (out === null) {
    throw new HostExecError(`An earlier call with job_id ${jobId} still waits for a place or its start; this one ran nothing. Read that run with host_exec_read once it started (host_exec_list names it).`, 409, 'job_starting', { jobId })
  }
  if ('e' in out) throw out.e
  return { ...out.v, sameJob: true }
}


async function execOnHostOnce(params: ExecParams, callerSid: string | undefined, t0: number, call: Call, lineCall: ExecCall): Promise<Record<string, unknown>> {
  const hasCommand = typeof params.command === 'string' && params.command.trim() !== ''
  const hasArgv = Array.isArray(params.argv) && params.argv.length > 0
  if (hasCommand === hasArgv) throw new HostExecError('Give exactly one of command (a shell line) or argv (a program and its arguments)', 400, 'bad_request')
  const waits = await import('./host-exec-wait.js')
  const waitFor = waits.checkWaitFor(params.wait_for)
  // Every refusal of the call's own arguments comes before the grant, so a bad call never asks the user.
  if (params.wait_ms !== undefined && !waitFor) throw new HostExecError('wait_ms is how long the call waits for wait_for: give wait_for too, or leave wait_ms out (host_exec_read with wait_ms waits for a run to end). Nothing ran.', 400, 'bad_request')
  const keepMod = await import('./host-exec-keep.js')
  keepMod.checkKeep(params.keep, hasCommand)
  const keep = params.keep === true
  const asked = typeof params.job_id === 'string' && params.job_id !== '' ? params.job_id : null
  if (asked !== null && !JOB_ID_RE.test(asked)) throw new HostExecError('job_id must be hx- and 4 to 64 letters, digits, - or _ (the walnut CLI picks one)', 400, 'bad_request')
  // Any grant_id at all is the pinned mode: an empty or malformed one is refused, never read as none.
  const pinned = params.grant_id !== undefined ? String(params.grant_id) : null
  if (pinned !== null && !GRANT_ID_RE.test(pinned)) throw new HostExecError('grant_id must be a grant\'s id (xg-...; host_exec_list on the host names this task\'s as grantId)', 400, 'bad_request')
  const caller = await callerOf(callerSid)
  const host = await targetHost(String(params.host ?? ''), caller)
  const preview = hasCommand ? params.command! : params.argv!.join(' ')
  // The line the host runs (host-exec-core.ts commandLine): argv too may start a dialog.
  const line = hasCommand ? params.command! : 'exec ' + params.argv!.map(shellQuote).join(' ')
  // Before the grant: a command it would refuse asks nothing of the user.
  const unchecked = await killBypassRefusal(line)
  if (unchecked) throw new HostExecError(`${unchecked} Nothing ran.`, 409, 'kill_unchecked')
  const gated = refuseSound(line)
  // Nor one that sends the user's data to another machine, or saves Walnut's answers on one without it (403 user_data_export).
  ;(await import('./user-data-copy.js')).refuseUserDataExport(line, normHost(host) === LOCAL)
  await screenForPrompts(host, line, params.allow_prompts === true, params.cwd, caller.taskId)
  const grantId = pinned !== null ? await pinnedGrant(caller, host, pinned) : await grantFor(caller, host, preview)
  const jobId = asked ?? `hx-${randomUUID()}`
  // The same call again (a retry after a lost answer): its run, never a second one.
  const known = running.get(jobId)
  if (known && (known.taskId !== caller.taskId || known.host !== host)) throw jobTaken(jobId)
  const jobs = await import('./host-exec-jobs.js')
  // Or sent by an earlier run of this server to a daemon that forgets its jobs (host-exec-sent-ids.ts).
  const ran = asked ? jobs.startedRun(jobId) ?? await (await import('./host-exec-sent-ids.js')).sentIdOf(jobId) : undefined
  // The same id with another command: its run all the same, and the answer says so (2026-11-05
  // review: a reused job_id with a new command answered the old run without a word).
  const other = ran && ran.taskId === caller.taskId && ran.command !== preview.slice(0, 200) ? ran.command : undefined
  const again = { background: params.background === true, waitFor, asked: params.timeout_ms, waitMs: params.wait_ms, ...(other !== undefined ? { other } : {}) }
  // An id Walnut already ran (it may have ended, and the host forgotten it since): never again.
  if (!known && ran && (ran.taskId !== caller.taskId || ran.host !== host)) throw jobTaken(jobId)
  // Why the run an earlier call sent under this id never started, when the host says so (sameJob).
  let neverStarted: string | undefined
  if (known || ran) {
    const askedAt = Date.now()
    const same = await sameJob(caller, host, jobId, t0, known ? again : { ...again, ranAt: ran!.startedAt })
    if (!(same instanceof NeverStarted)) return same
    // Nothing ran, so there is no run to keep from running twice: what Walnut wrote down of that send
    // goes, and this call runs the command under the id, as the host runs an id whose run never started.
    await jobs.forgetNeverStarted(jobId, { taskId: caller.taskId, host }, askedAt)
    neverStarted = same.why
    call.first = true
  }
  // From here this call is a send of the id: what it writes down under it (its place, the id, the run)
  // is its own, whatever an answer asked before it says of an earlier run of the id.
  call.over = sendBegins(jobId)
  const waitOnly = params.resumable === true
  const background = params.background === true
  const cap = background ? BACKGROUND_MAX_MS : FOREGROUND_MAX_MS
  const timeoutMs = Math.min(typeof params.timeout_ms === 'number' && params.timeout_ms > 0 ? params.timeout_ms : (background ? cap : 2 * 60_000), cap)
  // A run whose deadline is short, or one its caller calls quick, may go beside a full cap (host-exec-slots.ts placeFor).
  const { ms: slotMs, place } = await takeSlot(caller, host, jobId, t0, waitOnly, background, timeoutMs <= BESIDE_MAX_MS, params.quick === true, timeoutMs + REPLY_MARGIN_MS, lineCall, () => assertStillGranted(caller.taskId, host, grantId, pinned !== null))
  // Too little time left to start it and get the answer back before the caller gives up: start nothing.
  const tooLate = async () => new HostExecError(`There was not time to start the command on ${await hostName(host)} and answer before your call gives up; nothing ran. Try again.`, 503, 'host_offline')
  let conn: HostLink
  let send: Record<string, unknown>
  let shape: RunShape | undefined
  let before: (() => void) | undefined
  // The grant the run counts on: a revoked one the user gave again while this call waited counts the new one.
  let used = grantId
  // keep: the snapshot this task's last keep call there saved, and with no cwd its directory, the run's cwd (host-exec-keep.ts).
  let kept: import('./host-exec-keep.js').Kept | null = null
  let keptDir: string | null = null
  let detach = false
  let sentShaped = false
  try {
    // Each wait (the slot, the dial) is followed by a look at the grant and the host's stop,
    // before the time check, so a revoke answers as a revoke.
    await assertStillGranted(caller.taskId, host, grantId, pinned !== null)
    if (budgetLeft(caller, t0) < START_MIN_LEFT_MS) throw await tooLate()
    conn = await dial(host, budgetLeft(caller, t0) - START_MIN_LEFT_MS)
    await assertStillGranted(caller.taskId, host, grantId, pinned !== null)
    if (budgetLeft(caller, t0) < START_MIN_LEFT_MS) throw await tooLate()
    await waits.assertWaitSupported(conn, host, waitFor)
    // The run outlives the host's daemon (work-survives.ts): a restart there neither ends nor loses it.
    detach = conn.hasCapability(GROUP_CAPABILITY) && await workSurvives(conn, HOST_EXEC_DETACH_CAPABILITY)
    if (keep) {
      // One read of the task's keep.current there, within the dial's time; a lost answer ends the call (nothing ran).
      const c = conn
      kept = await keepMod.keptState(c, caller.taskId, (p) => ask(c, host, 'fs.readRange', p, Math.max(1, Math.min(DIAL_MS, budgetLeft(caller, t0) - START_MIN_LEFT_MS))))
      keptDir = 'dir' in kept && !keepMod.named(params.cwd) ? kept.dir : null
      // The run starts there: the dialog guards read the line from there, as the host will, and a
      // place macOS guards is a risk itself (said as keep's start, host-exec-keep.ts keepRefusal).
      if (keptDir) await screenForPrompts(host, `cd ${shellQuote(keptDir)}\n${line}`, params.allow_prompts === true, undefined, caller.taskId)
    }
    // Strict and keep shape the line here, after the dialog guards read the user's own text.
    const shaped = keepMod.shapedLine(params, jobId, kept && 'gen' in kept ? { gen: kept.gen } : { shellCd: kept !== null })
    // Input whose line named its reason: the screen gate goes in front, on the host whose screen it is.
    // A kept shell and a strict run go as they are, in the gate's shell (a subshell would lose what keep
    // carries, and hide strict's failing step): their end is guessed there.
    const behindGate = gated === null ? null
      : gatedLine(shaped ?? (hasCommand ? params.command! : params.argv!.map(shellQuote).join(' ')), caller.taskId, gated, { away: screenAwaySeconds(), ...screenGateForTesting, stampEnd: !keep && params.strict !== true, token: jobId })
    const sent = behindGate ?? shaped
    sentShaped = sent !== null
    const runParams = sent !== null ? { ...params, argv: undefined, command: sent } : params
    ;({ send, known: shape, before } = await (await import('./host-exec-legacy.js')).runRequest(conn, host, caller, runParams, sent ?? line))
    // Last look before anything reaches the host: from here to the send nothing waits.
    used = await assertStillGranted(caller.taskId, host, grantId, pinned !== null)
    if (kept && budgetLeft(caller, t0) < START_MIN_LEFT_MS) throw await tooLate()
  } catch (err) {
    release(jobId) // nothing was sent: the slot is free
    throw keep ? keepMod.keepRefusal(err, await hostName(host), keptDir) : err
  }
  confirmPlace(jobId, { taskId: caller.taskId, owner: placeOwner(caller), host, until: Date.now() + timeoutMs + REPLY_MARGIN_MS, at: Date.now(), waitOnly, startedAt: Date.now(), inCall: !background && !waitOnly, runMs: timeoutMs + REPLY_MARGIN_MS, ...besideMarks(place) })
  call.jobId = jobId
  // This task's runs there, for host_exec_list (an older host does not say whose a job is).
  const noteRun = () => {
    jobs.noteStarted({ jobId, taskId: caller.taskId, host, command: preview, startedAt: Date.now() })
    void import('../browser-control/agent-actions.js').then((a) => a.noteHostAction(caller.taskId, preview)).catch(() => {})
  }
  const startWait = () => Math.min(REPLY_MARGIN_MS, budgetLeft(caller, t0))
  const runIn = (cwd: string | null | undefined, wait = startWait()) => ask(conn, host, 'exec.run', {
    jobId, taskId: caller.taskId, ...send,
    // What the caller wrote, for that machine's own guards (providers/host-guards-core.ts): `send` may hold it inside a wrapper.
    asked: { ...(hasArgv ? { argv: params.argv } : sentShaped ? { command: params.command } : {}), ...(sentShaped ? { wrapped: true } : {}), host, guardsMs: Math.max(1_000, wait - GUARDS_BEFORE_REPLY_MS) },
    ...(cwd ? { cwd } : {}),
    // The user agreed to a dialog there: the host neither refuses the line nor stops it at one.
    ...(params.allow_prompts === true ? { allowPrompts: true } : {}),
    // It only waits: a daemon update there does not wait for it, and ends it (the answer says resumable).
    ...(params.resumable === true ? { resumable: true } : {}),
    // A foreground run keeps its own deadline on the host; only our wait for it is bounded.
    timeoutMs, background: true, caller: { task: caller.taskId, host: caller.host },
    // The host refuses a wait_for that could never hold there before it runs anything.
    ...(waitFor && conn.hasCapability(waits.WAIT_CAPABILITY) ? { until: waitFor } : {}),
    // What its shell leaves in its process group is stopped when it exits (the help says so).
    ...(conn.hasCapability(GROUP_CAPABILITY) ? { endGroup: true } : {}),
    ...(detach ? { detach: true } : {}),
  }, wait)
  // The host may have started it: the job keeps its slot until its deadline, and the
  // answer names it, so the session reads it instead of running the command again.
  const mayHaveStarted = async (err: unknown) => {
    // Nothing reached the host (ask's nothingSent): its slot is free, and no job is named.
    if (err instanceof HostExecError && err.data.nothingSent === true) {
      release(jobId)
      if (asked) await (await import('./host-exec-sent-ids.js')).forgetSentId(jobId)
      return err
    }
    if (err instanceof HostExecError) {
      err.message += ` It may have started there as job ${jobId}: read it with host_exec_read before running it again.`
      err.data = { ...err.data, jobId, mayHaveStarted: true }
      noteRun()
    }
    return err
  }
  let reply: Record<string, unknown>
  // The kept directory, when the host no longer has it: the run started in the fresh cwd.
  let gone: string | undefined
  // Every client picks a job_id: the id on record is what tells a resend (after a lost answer, a restart) from
  // a first call, and a daemon that forgets its jobs when it restarts is told apart by it (host-exec-sent-ids.ts).
  if (asked) await (await import('./host-exec-sent-ids.js')).noteSentId({ jobId, taskId: caller.taskId, host, command: preview, startedAt: Date.now() })
  // The cwd the run is sent with: the kept directory, until the host says it is gone.
  let sentCwd = keptDir ? keepMod.daemonCwd(keptDir) : params.cwd
  try {
    before?.() // an older daemon's task directory marker, then the run
    reply = await runIn(sentCwd)
  } catch (err) {
    throw await mayHaveStarted(err)
  }
  // The host refuses a cwd that is missing or not a directory before it records or starts anything
  // (host-exec-core.ts run: resolveCwd, then the job), so nothing ran: the same job again, in the fresh cwd.
  if (keptDir && reply.ok !== true && reply.code === 'cwd_missing') {
    gone = keptDir
    try {
      used = await assertStillGranted(caller.taskId, host, grantId, pinned !== null)
    } catch (err) {
      release(jobId)
      // The retry never went out, and the first try was refused before it started anything: the id was never sent.
      if (asked) await (await import('./host-exec-sent-ids.js')).forgetSentId(jobId)
      throw err
    }
    sentCwd = undefined
    try {
      reply = await runIn(sentCwd)
    } catch (err) {
      throw await mayHaveStarted(err)
    }
  }
  // The host has a job by this id: this task's own run (its answer was lost, or a call with the
  // same id at once holds the slot), or another task's.
  const existsThere = (r: Record<string, unknown>) => !r.ok && (r.code === 'job_exists' || (typeof r.error === 'string' && / already exists$/.test(r.error)))
  if (existsThere(reply)) {
    const same = await sameJob(caller, host, jobId, t0, again)
    if (!(same instanceof NeverStarted)) return same
    // The job the host had by this id never started, and its read of it ended it there
    // (host-exec-core.ts endNeverStarted), so the id is free: this call's run goes now, once more.
    neverStarted = same.why
    call.first = true
    try {
      reply = await runIn(sentCwd)
    } catch (err) {
      throw await mayHaveStarted(err)
    }
  }
  if (!reply.ok) {
    // The host started nothing: the place is free and the id was never sent, as far as a resend is
    // concerned. (A job it still has by this id, after the look above, is one a call at the same
    // moment started: its id stays, and so does the place, which goes by the job id and is that
    // run's too. Freed here, that run would count in no cap.)
    if (!existsThere(reply)) {
      release(jobId)
      if (asked) await (await import('./host-exec-sent-ids.js')).forgetSentId(jobId)
    }
    const refused = daemonError(reply, 'the host refused the command')
    throw keep ? keepMod.keepRefusal(refused, await hostName(host), gone ? null : keptDir) : refused
  }
  // The host has it now: a refresh may judge it by the host's list from here on.
  const entry = running.get(jobId)
  if (entry) entry.at = 0
  noteRun()
  void import('./exec-grants.js').then((g) => g.noteRun(used, preview))
  let last = reply
  // Cut short by the call's own answer time (a session on another host): the answer says so.
  let cut = false
  // wait_for: the host waits for it, as long as a foreground run is held (host-exec-wait.ts).
  if (waitFor) cut = waits.execWaitWanted(background, timeoutMs, params.wait_ms) > budgetLeft(caller, t0)
  const waited = waitFor ? await waits.waitOnJob(conn, host, caller, jobId, waitFor, { since: t0, within: waits.execWaitWindow(caller, t0, background, timeoutMs, params.wait_ms), started: reply, scanFrom: 0 }) : null
  if (waited) last = { ...waited.reply, cwd: reply.cwd }
  else if (!background) {
    cut = timeoutMs + KILL_GRACE_MS + 2_000 > budgetLeft(caller, t0)
    const until = Date.now() + holdBudget(caller, timeoutMs + KILL_GRACE_MS + 2_000, t0)
    while (last.running === true && Date.now() < until) {
      const wait = Math.min(until - Date.now(), HOST_WAIT_MAX_MS)
      // A read that fails leaves the run as it was: running, with its jobId to read later; a
      // revoke while it waited ends the call (the run keeps going).
      const read = await readJob(conn, host, caller.taskId, { jobId, taskId: caller.taskId, wait }, wait + Math.min(REPLY_MARGIN_MS, Math.max(1_000, budgetLeft(caller, t0) - wait)))
        .catch(async (err) => { if ((await import('./host-exec-grant.js')).isReadStop(err)) throw err; return null })
      if (!read?.ok) break
      last = { ...read, cwd: reply.cwd }
    }
  }
  const out = await jobAnswer(host, jobId, last, { known: shape, bashLine: true })
  // An older daemon there leaves a child that sent its output elsewhere running: the answer says so.
  if (!conn.hasCapability(GROUP_CAPABILITY)) out.groupKept = true
  const unguarded = unguardedSaid(caller.taskId, host, conn, reply)
  if (unguarded) out.hostGuards = unguarded
  if (waited) out.waitedFor = await waits.shownWait(last, out, waited.waitedFor, waits.readAtOf(conn, host, caller, jobId, t0))
  if (cut && out.running === true && waits.ranOut(waited?.waitedFor)) out.heldMs = Date.now() - t0
  // It waited for a slot under a cap first: the answer says how long (2026-11-05 review).
  if (slotMs >= 1_000) out.slotWaitMs = slotMs
  // The id was sent before, and that run never started: the answer says this call is the one that ran it, and why the first did not.
  if (neverStarted !== undefined) out.earlierNeverStarted = neverStarted
  // What keep did: where it started, and whether this run's end carries (host-exec-keep.ts keepAnswer):
  // a foreground run that ended has keep.current read again, the one place its save is told; a read that
  // fails or finds no time leaves it unconfirmed.
  if (keep) {
    const shellCd = kept !== null && 'shellCd' in kept && !keepMod.named(params.cwd)
    const readAfter = !background && out.running !== true && kept !== null && 'gen' in kept && budgetLeft(caller, t0) > 500
    const after = readAfter
      ? await keepMod.keptState(conn, caller.taskId, (p) => ask(conn, host, 'fs.readRange', p, Math.max(1, Math.min(DIAL_MS, budgetLeft(caller, t0) - 500)))).catch(() => null)
      : null
    out.keep = keepMod.keepAnswer({ background, out, output: typeof last.output === 'string' ? last.output : '', jobId, keptDir, shellCd, gone, before: kept, after })
  }
  // A deadline over the most a run of its kind may have ran with that most: the answer says so (2026-11-05 review 12).
  if (typeof params.timeout_ms === 'number' && params.timeout_ms > cap) out.timeoutCappedMs = cap
  const step = out.failedStep as import('./host-exec-strict.js').FailedStep | undefined
  if (step && hasCommand) {
    const strict = await import('./host-exec-strict.js')
    const called = strict.functionCall(step, params.command!)
    const at = called === step ? strict.lineOf(step, params.command!) : undefined
    if (called !== step) out.failedStep = called
    else if (at) {
      step.line = at
      step.text = params.command!.split('\n')[at - 1].trim().slice(0, 200)
      out.failedStep = strict.pipeMember(step)
    }
  }
  if (step) {
    const strict = await import('./host-exec-strict.js')
    out.failedStep = await hideStepSecrets(out.failedStep as typeof step)
    if (typeof out.output === 'string') out.output = strict.withStepNamed(out.output, out.failedStep as typeof step, jobId)
  }
  // bash's own line number only serves the lookup above.
  if (out.failedStep && typeof out.failedStep === 'object') { delete (out.failedStep as { bashLine?: number }).bashLine; delete (out.failedStep as { inner?: true }).inner }
  log.session.info('host exec', {
    taskId: caller.taskId, fromHost: caller.host, host, jobId, cwd: reply.cwd, background, running: out.running, shell: out.shell, legacy: !conn.hasCapability('host-exec-v2'),
    exitCode: out.exitCode, timedOut: out.timedOut, ms: Date.now() - t0, bytes: out.outputBytes, redacted: out.redactedLines ?? 0, waitedFor: waited?.waitedFor.matched, ...(keep ? { keep: out.keep } : {}),
    command: preview.slice(0, 200), ...besideMarks(place),
  })
  return out
}

function jobTaken(jobId: string): HostExecError {
  return new HostExecError(`Job ${jobId} is another run's; leave job_id out and Walnut picks a new one.`, 409, 'job_id_taken')
}

/** That machine's own guards are asked before the line runs there (providers/host-guards-core.ts). */
const HOST_GUARDS_CAPABILITY = 'host-guards-v1'
/** They must be done this long before the server stops waiting for the start, or a slow one reads as "may have started". */
const GUARDS_BEFORE_REPLY_MS = 3_000
/** Who was told that a host checks nothing, by task and host: once each. */
const toldUnguarded = new Set<string>()

/** Said once per task and host: the line ran and no guard of that machine read it, and why. Null where one did, or it was said. */
function unguardedSaid(taskId: string, host: string, conn: HostLink, reply: Record<string, unknown>): string | null {
  const old = !conn.hasCapability(HOST_GUARDS_CAPABILITY)
  if (!old && reply.guards !== 0 && reply.guards !== 'off') return null
  const key = `${taskId} ${host}`
  if (toldUnguarded.has(key)) return null
  if (toldUnguarded.size >= 5_000) toldUnguarded.clear()
  toldUnguarded.add(key)
  return old ? 'not asked: the Walnut server on that machine is from before it asked its own guards (it updates by itself)'
    : reply.guards === 'off' ? 'off: the person turned these checks off, so no guard of that machine read this command'
    : 'none: no guard installed on that machine read this command, so nothing there stops a wrong one'
}

/** sameJob's answer for a run the host says never started (neverStartedOf): why. Its caller runs the command. */
class NeverStarted {
  constructor(readonly why: string) {}
}

/**
 * A job_id this task already started on this host: its run as it is now (a foreground
 * call waits for it as the first one would have, a wait_for waits again), marked `sameJob`,
 * so nothing runs twice. Only a run that started is kept from running again: one the host
 * says never started is answered as NeverStarted.
 */
async function sameJob(caller: Caller, host: string, jobId: string, t0: number, o: Parameters<typeof import('./host-exec-wait.js').readAgain>[5] & { ranAt?: number; other?: string }): Promise<Record<string, unknown> | NeverStarted> {
  const { ranAt, other } = o
  const conn = await dial(host, budgetLeft(caller, t0) - 2_000)
  const waits = await import('./host-exec-wait.js')
  const { reply, waitedFor } = await waits.readAgain(conn, host, caller, jobId, t0, o)
  const never = reply.ok ? undefined : neverStartedOf(reply)
  if (never !== undefined) {
    log.session.info('host exec: the same job id again, and its run never started on the host', { taskId: caller.taskId, host, jobId, why: never })
    return new NeverStarted(never)
  }
  // A loop that calls host_exec again with the same job_id reads it too (host-exec-stale-reads.ts).
  const { noteJobRead, readStateOf } = await import('./host-exec-stale-reads.js')
  const state = readStateOf(reply)
  if (state) noteJobRead({ sid: caller.sid, taskId: caller.taskId, host, jobId, state, readTo: typeof reply.nextOffset === 'number' ? reply.nextOffset : null, exitCode: typeof reply.exitCode === 'number' ? reply.exitCode : null })
  if (!reply.ok) {
    if (reply.code === 'unknown_job' && ranAt !== undefined) {
      throw new HostExecError(`Job ${jobId} already ran for this task on ${await hostName(host)} (started ${new Date(ranAt).toISOString()}), and that host no longer holds it `
        + '(it answers a finished job for up to a day after it ended; its log stays in your task\'s directory there). Nothing ran again. Leave job_id out to run the command anew.', 409, 'job_gone', { jobId })
    }
    if (reply.code === 'unknown_job') throw jobTaken(jobId)
    throw daemonError(reply, 'the host could not read the job')
  }
  // Still running: it holds a slot here too (a call with the same id at once, or the server restarted).
  if (reply.running === true) {
    adoptRun(jobId, { taskId: caller.taskId, owner: placeOwner(caller), host, until: Date.now() + BACKGROUND_MAX_MS + REPLY_MARGIN_MS, at: 0, waitOnly: reply.resumable === true, ...(typeof reply.ms === 'number' ? { startedAt: Date.now() - reply.ms } : {}) })
    await noteHostKind(host)
  }
  log.session.info('host exec: the same job id again, answered with its run', { taskId: caller.taskId, host, jobId })
  const out = { ...await jobAnswer(host, jobId, reply), sameJob: true, ...(other !== undefined ? { sameJobCommand: (await redact(other)).text } : {}) }
  return waitedFor ? { ...out, waitedFor: await waits.shownWait(reply, out, waitedFor, waits.readAtOf(conn, host, caller, jobId, t0)) } : out
}

/** Tests: how many runs hold a slot now. */
export function hostExecSlotsForTest(): number {
  return running.size
}

/** Tests: forget the in-flight runs. */
export function resetHostExecForTest(): void {
  running.clear()
  resetLineForTest()
  resetRefreshesForTest()
  wakeWaiters()
  inFlight.clear()
}
