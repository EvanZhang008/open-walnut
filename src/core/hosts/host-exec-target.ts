/**
 * Who asks a host_exec-family call and where it goes (host-exec.ts): the caller's task session,
 * the host it names (a selector picks one, a found ~/.ssh/config twin of a joined machine is that
 * machine, never the caller's own host), the host's name in an answer, and the error every one of
 * these calls refuses with. Kept apart from host-exec.ts, which re-exports all of it.
 */
import { log } from '../../logging/index.js'
import { thisMachine } from '../own-machine.js'
import { isServerStopping, serverStopNote } from '../server-stopping.js'
import { linkFailureKind } from '../../providers/link-failure.js'

const LOCAL = '__local__'

export class HostExecError extends Error {
  constructor(message: string, public status: number, public code: string, public data: Record<string, unknown> = {}) {
    super(message)
    this.name = 'HostExecError'
  }
}

/**
 * The answer for a host Walnut cannot reach or lost under a call (503 `host_offline`), unless this
 * server has begun its own stop: it closes every daemon link then, so a link failing says nothing
 * about the host, and the answer says what happened (503 `server_restarting`). The caller's daemon
 * then holds a call the next server may run again and sends it there (gateway-core.ts
 * relayWaitsOutServerStop). 2026-11-30: at each of the morning's deploys, every read of a clouddev
 * job in flight came back "Walnut lost clouddev while it answered", 34 in 7 deploys, clouddev up
 * throughout. Every host_offline of this folder is made here (tests/core/hosts/host-away-error.test.ts).
 * The advice is the caller's (a run that may have started says to read it first); only a call that
 * sent nothing is told to ask again.
 */
export function hostAwayError(message: string, data: Record<string, unknown> = {}): HostExecError {
  if (!isServerStopping()) return new HostExecError(message, 503, 'host_offline', data)
  const again = data.nothingSent === true ? ' Nothing was sent to the host: ask again once Walnut is back, in a few seconds.' : ''
  return new HostExecError(`The Walnut server is restarting${serverStopNote()} and cut this call short, so this says nothing about the host (${message.replace(/[.\s]+$/, '')}).${again}`, 503, 'server_restarting', data)
}

/**
 * `err` as the answer of a call that may go again as it is (nothing of it reached the host, or it is
 * the same done twice), when `host` is away for its own Walnut update: `hostUpdating: true` beside the
 * code. The caller's side then asks again once the host is back, within its own time, instead of
 * passing the 503 on (gateway-core.ts hostUpdateAgainMs, ops/restart-ride.ts). Never set on a call
 * that may have changed something: that one is answered as it was.
 */
export async function sayHostUpdating(err: unknown, host: string): Promise<unknown> {
  if (!(err instanceof HostExecError) || err.code !== 'host_offline' || err.data.hostUpdating === true) return err
  const { peekDaemonConnection } = await import('../../providers/daemon-connection.js')
  if (peekDaemonConnection(host)?.hostUpdating !== true) return err
  err.data = { ...err.data, hostUpdating: true }
  err.message += ` ${await hostName(host)} is updating its Walnut server and is back within seconds.`
  return err
}

/**
 * A command sent to `host` that failed before its answer came: the link closed under it ("Walnut lost
 * <host>"), or the call's own timer ran out first (link-failure.ts `no-answer`), which says so. When
 * the caller also saw the link still up after it (`linked`), the host was slow, not lost:
 * `answerLate: true`, which the request log counts as one condition per host each clock
 * hour (web/middleware/handled-failure.ts markHostRefusalRepeat), whatever answered in between.
 * 2026-12-10: clouddev at load 110 on 48 cores answered held job reads 2 to 8 s after their wait; 36 an
 * hour came back "Walnut lost clouddev while it answered", each a warn line since the reads between
 * them succeeded, and the log-spike alarm rang. Both stay 503 host_offline (a caller asks again either
 * way), and during this server's stop both are the stop (hostAwayError). `tail` is the caller's own
 * advice, `during` what was under way (else "while it answered"). Every "Walnut lost" message of src/
 * is made here (tests/core/hosts/host-answer-late.test.ts).
 */
export function hostLostError(host: string, err: unknown, opts: { during?: string; tail?: string; data?: Record<string, unknown>; linked?: boolean } = {}): HostExecError {
  const why = err instanceof Error ? err.message : String(err)
  const { during, tail = '.', data = {}, linked } = opts
  if (linkFailureKind(err) === 'no-answer') {
    const late = linked === true && !isServerStopping()
    return ranOut(hostAwayError(`Walnut got no answer in time from ${host}${during ? ` ${during}` : ''} (${why})${linked === true ? ', though the link to it is up' : ''}${tail}`, late ? { ...data, answerLate: true } : data))
  }
  return hostAwayError(`Walnut lost ${host} ${during ?? 'while it answered'} (${why})${tail}`, data)
}

/** The refusals hostLostError made of a call whose own time ran out (whatever the link), for its caller's bookkeeping. */
const ranOutCalls = new WeakSet<HostExecError>()
function ranOut(e: HostExecError): HostExecError { ranOutCalls.add(e); return e }
export function callRanOut(err: unknown): boolean {
  return err instanceof HostExecError && ranOutCalls.has(err)
}

/**
 * Refusals that say nothing is wrong: one held read of many that ran out on a linked host whose others
 * come back in time (host-answer-margin.ts answersLateOften), a pod that rests (core/pods/resting.ts).
 */
const expected = new WeakSet<object>()
export function markExpectedRefusal(err: HostExecError): void { expected.add(err) }
export function isExpectedRefusal(err: unknown): boolean {
  return typeof err === 'object' && err !== null && expected.has(err)
}

export interface Caller { sid: string; taskId: string; taskTitle: string; host: string }

export function normHost(h: string | undefined | null): string {
  return !h || h === 'local' ? LOCAL : h
}

export async function callerOf(sid: string | undefined): Promise<Caller> {
  const { resolveCaller } = await import('../sessions/session-send-core.js')
  const c = await resolveCaller(sid)
  if (c.kind !== 'session' || !c.record.taskId) {
    // A trigger check's call acts for its trigger's task (trigger-caller.ts); a person's never does.
    const { triggerCallerInScope } = await import('./trigger-caller.js')
    const check = c.kind === 'human' ? null : await triggerCallerInScope()
    if (check) return check
    throw new HostExecError('host_exec runs for a task\'s session; a person runs commands in their own terminal', 403, 'session_only')
  }
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(c.record.taskId).catch(() => undefined)
  return { sid: c.record.claudeSessionId, taskId: c.record.taskId, taskTitle: task?.title ?? c.record.taskId, host: normHost(c.record.host) }
}

/**
 * The joined row of the machine whose found ~/.ssh/config row `alias` is, or null:
 * one machine, and the joined row is the one that works (joined-twins.ts).
 */
export async function sameMachineAs(alias: string): Promise<string | null> {
  const name = alias.trim()
  if (!name || normHost(name) === LOCAL) return null
  const [{ getConfig }, { foundTwinAliasOf }] = await Promise.all([import('../config-manager.js'), import('./joined-twins.js')])
  const config = await getConfig({ view: true })
  const to = foundTwinAliasOf(config.hosts ?? {}, config.net)(name)
  return to && to !== name ? to : null
}

/** What an answer for a call on a found twin says (`refused`: nothing ran there), or null for any other host. */
export async function sameMachineNote(alias: string, refused = false): Promise<string | null> {
  const to = await sameMachineAs(alias).catch(() => null)
  if (!to) return null
  const name = await hostName(to)
  return `${alias.trim()} is the same machine as ${name === to ? to : `${name} (host ${to})`}, which joined over the host network; `
    + `${refused ? `this answer is ${to}'s` : `Walnut used ${to}`}. Name ${to} from now on.`
}

/** `sameHostHint`: what a session does instead on its own host; null = its own host is a fine target. */
export async function targetHost(raw: string, caller: Caller, sameHostHint: string | null = 'run the command with your own Bash tool'): Promise<string> {
  const { parseHostSelector, pickHost, HostSelectorError } = await import('./host-select.js')
  let host: string
  try {
    const tags = parseHostSelector(raw)
    host = normHost(tags ? (await pickHost(tags)).host : raw.trim())
  } catch (err) {
    if (err instanceof HostSelectorError) throw new HostExecError(err.message, err.code === 'bad_selector' ? 400 : 409, err.code)
    throw err
  }
  // A selector already picks the joined row (pickHost); a named found twin goes there too.
  const joined = await sameMachineAs(host)
  if (joined) {
    log.session.info('host exec: a found twin is its joined machine', { asked: host, host: joined, taskId: caller.taskId })
    host = joined
  }
  // Another alias of the session's own daemon is still this machine (daemon-twins.ts): its own Bash runs it.
  if (sameHostHint !== null && (host === caller.host || (host !== LOCAL && caller.host !== LOCAL && await oneMachine(host, caller.host)))) {
    throw new HostExecError(`This session already runs on ${host === LOCAL ? thisMachine() : host}: ${sameHostHint}`, 400, 'same_host')
  }
  if (host !== LOCAL) {
    const { getConfig } = await import('../config-manager.js')
    const hosts = (await getConfig({ view: true })).hosts ?? {}
    if (!Object.hasOwn(hosts, host)) throw new HostExecError(`Unknown host: ${host} (host_list names them)`, 404, 'unknown_host')
  }
  return host
}

/** Whether two aliases are one machine as every list reads them (joined-twins.ts). */
async function oneMachine(a: string, b: string): Promise<boolean> {
  const [{ getConfig }, { joinedAliasOf }] = await Promise.all([import('../config-manager.js'), import('./joined-twins.js')])
  const config = await getConfig({ view: true })
  const machineOf = joinedAliasOf(config.hosts ?? {}, config.net)
  return (machineOf(a) || a) === (machineOf(b) || b)
}

export async function hostName(host: string): Promise<string> {
  // The server's own machine: a Mac for most, a Linux box for a server run there (2026-11-04 review).
  if (host === LOCAL) return process.platform === 'darwin' ? 'the Mac' : 'the Walnut server\'s machine'
  const { hostDisplayNameFor } = await import('./host-display-name.js')
  return hostDisplayNameFor(host)
}
