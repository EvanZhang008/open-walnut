/**
 * The cloud companion as its own machine's Walnut server (docs/reference/session-daemon.md).
 *
 * The primary's sessions on the companion's machine are a host like any other (`__cloudbox__`,
 * hosts/cloud-box-host.ts), but no replica program runs beside the companion for them: one machine
 * runs one Walnut server, and here that is the companion. So for a call from its own machine it
 * takes, while it leads, every op a host's own server answers while the primary is away (the `host`
 * rows of replica/away-op-decisions.ts), through the same routes, over its copies and its journal.
 * One rule and no list of its own: a new `host` row is covered here by being in that table.
 *
 * What keeps the answers true:
 *   - a read is answered only where the copies its route reads are held here
 *     (replica/companion-own-reads.ts), else it needs the primary: never an empty list for "not known";
 *   - a write is told as "nothing taken" only where that is known (needsPrimaryOf, wroteNothing): the
 *     machine's process manager then holds it, or runs it again. One that may have gone out is told so
 *     and never run again. What that process manager keeps itself (its triggers, its Board writes, its
 *     letters) it answers before anything reaches here, and no route here journals one: a write is in
 *     one journal only;
 *   - an op the gateway takes from every host (backup-gateway.ts takenFromEveryHost) is answered as for any
 *     host: this rule adds ops and changes none, but for the next line;
 *   - a task kept off this machine stays so (keptOffOwnMachine, withoutKept): the companion holds
 *     every task for the phone, a session here is told none of a kept one.
 *
 * Any other host's call is answered as before. Behind the experiment `companion_own_machine`, read
 * from the companion's copy of the primary's settings.
 */
import { CLOUD_BOX_DEFAULT_LIMIT, CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { opsAnsweredHere } from '../../replica/away-op-decisions.js'
import { NEEDS_LEADER_MESSAGE } from '../replication/needs-leader.js'
import { LEADER_DELIVER_START_CAPABILITY } from '../../providers/leader-core.js'
import { ENGINE_DIRECT_CAPABILITY } from '../../providers/engine-direct-capability.js'
import { isCompanionMachine } from './companion-machine.js'

export const OWN_MACHINE_EXPERIMENT = 'companion_own_machine' as const

export { isCompanionMachine }

/**
 * Whether a message this companion routes may start a session stopped on `host`: that host's process
 * manager says it can, whichever host it is, and the switch is on (a message starts a process there that
 * waited for the primary before).
 */
export async function startsStoppedSessions(host: string, linkHas: (host: string, capability: string) => boolean): Promise<boolean> {
  return linkHas(host, LEADER_DELIVER_START_CAPABILITY) && (await import('../replica-takeover.js')).leaderExperimentOn(OWN_MACHINE_EXPERIMENT)
}

/**
 * Whether a session of any engine on `host` is reached there without the primary: the switch is on, and that
 * host's process manager says it can (providers/engine-direct.ts). The one reader of both: the phone's messages
 * (send-direct-gate.ts mayPassMac, sessions/direct-host-send.ts), its controls (host-session-control.ts target)
 * and what this companion's lead tells that process manager (backup-leader.ts) ask here.
 */
export async function engineDirectOn(host: string): Promise<boolean> {
  if (!(await (await import('../replica-takeover.js')).leaderExperimentOn('engine_direct'))) return false
  return (await import('../../web/ws/bridge-registry.js')).bridgeHasCapability(host, ENGINE_DIRECT_CAPABILITY)
}

/**
 * The mode each session of another engine on `host` is in, by the leader's own list: a leader that could not
 * reach that host changed it here alone, and a start there in the older one could be a wider one
 * (providers/daemon-acp-sessions.ts startAgain). Said with the claim, and with a message that may start one.
 */
export async function engineModesOn(host: string): Promise<Record<string, string>> {
  const rows = (await (await import('../session-projection.js')).readSessionProjection())?.sessions ?? []
  return Object.fromEntries(rows.filter((s) => s.host === host && s.engine).map((s) => [s.id, s.mode ?? 'default']))
}

/** This companion answers `host`'s calls as that machine's own Walnut server: its own machine, and the switch is on. */
export async function answersAsOwnServer(host: string | null | undefined): Promise<boolean> {
  return isCompanionMachine(host) && (await import('../replica-takeover.js')).leaderExperimentOn(OWN_MACHINE_EXPERIMENT)
}

/**
 * How many live sessions of the primary this machine may hold while the companion leads it: the primary's
 * own number for it (`session_limits`, from the copy of its settings, floored at 1 as there), less the
 * companion's own sessions that run now, which share the machine and are in no other count. The primary
 * counts sessions mid-turn against that number; here it is every live process, since nothing but the
 * machine's memory stands behind it. 0: full.
 */
export async function ownMachineLiveLimit(): Promise<number> {
  const [{ readConfigCopy }, { sessionRowsWhere }] = await Promise.all([import('../replication/kinds/config.js'), import('../session-tracker.js')])
  const limits = (await readConfigCopy())?.session_limits as Record<string, unknown> | undefined
  const said = limits?.[CLOUD_BOX_HOST_ALIAS]
  const limit = typeof said === 'number' && Number.isFinite(said) ? Math.max(1, Math.floor(said)) : CLOUD_BOX_DEFAULT_LIMIT
  // This box's session store holds its own sessions alone (cloud-exec.ts); one with no process takes no memory.
  const own = await sessionRowsWhere((s) => !s.archived && s.process_status !== 'stopped' && s.pid != null && s.provider !== 'embedded' && s.provider !== 'sdk')
  return Math.max(0, limit - own.length)
}

/** The switch as this server reads it: the companion, able to lead, with it on. False on every other server. */
export async function ownMachineSwitchOn(): Promise<boolean> {
  return answersAsOwnServer(CLOUD_BOX_HOST_ALIAS)
}

let ops: ReadonlySet<string> | undefined
/** Whether a host's own Walnut server answers op `name` while the primary is away. */
export function isOwnServerOp(name: string): boolean {
  return (ops ??= new Set(opsAnsweredHere())).has(name)
}

/** How a route of a replica says the primary must do it: each is answered before the route does anything. */
const NEEDS_PRIMARY_CODES: readonly string[] = ['needs_leader', 'not_supported_cloud', 'leader_only']
/**
 * A link that failed. Its routes say it both for a call never sent and for one sent whose answer never
 * came (web/routes/cloud-session-send.ts), so of a write it means "nothing taken" only beside the
 * route's own word that nothing left (`notSent`, web/routes/v1-control-relay.ts).
 */
const LINK_FAILED_CODE = 'bridge_offline'

/** The route's own words of a refusal, without the executor's opening. */
const routeWords = (message: string | undefined): string => (message ?? '').replace(/^Walnut API error \([^)]*\): /, '')

/**
 * The words of an op's refusal that means "the primary's"; null: any other outcome. A read (`reads`) did
 * nothing whatever refused it; a write is the primary's only by a code said before anything was done.
 */
export function needsPrimaryOf(r: { ok: boolean; code?: string; message?: string; lost?: boolean; notSent?: boolean }, reads = false): string | null {
  if (r.ok || r.lost === true || !r.code) return null
  // A failed link's words name the link, which says nothing to the caller.
  if (r.code === LINK_FAILED_CODE) return reads || r.notSent === true ? NEEDS_LEADER_MESSAGE : null
  if (!NEEDS_PRIMARY_CODES.includes(r.code)) return null
  if (r.code === 'needs_leader' && r.message) return r.message
  const why = routeWords(r.message)
  return why ? `${NEEDS_LEADER_MESSAGE} (${why})` : NEEDS_LEADER_MESSAGE
}

/**
 * Whether a refused write call wrote nothing at all, as far as this process knows: its call is held
 * under its id, the refusal is of its first write, and none of its writes is applied or still running
 * in the ledger (a write that landed, then a read of the same call refused, is no "nothing"). A call
 * with no id is not known.
 */
export async function wroteNothing(callId: string | undefined): Promise<boolean> {
  if (!callId) return false
  const [{ opCallOf }, { writesOfCall }, { WALNUT_HOME }] = await Promise.all([
    import('../../ops/op-calls.js'), import('../offline-merge/ledger.js'), import('../../constants.js'),
  ])
  const call = opCallOf(callId)
  if (!call?.sentWrites || call.runId || call.sentWrites.length > 1) return false
  return !writesOfCall(WALNUT_HOME, callId).some((w) => w.state === 'running' || w.entry?.outcome !== 'refused')
}

/** Said of a write that may have gone out, as this box's own answer (`internal`): no process manager holds or resends that. */
export function mayHaveRunWords(name: string, message: string | undefined): string {
  const why = routeWords(message)
  return `The cloud companion could not confirm ${name}: it may have run, in part or whole. Do NOT run it again; read first what it changed.${why ? ` (${why})` : ''}`
}

/** A write whose refusal leaves open whether it went out. */
export function linkFailed(r: { ok: boolean; code?: string }): boolean {
  return !r.ok && r.code === LINK_FAILED_CODE
}

/** The tasks kept off this machine, and their sessions (replication/host-private.ts). */
export interface KeptOff { tasks: Set<string>; sessions: Set<string> }

/**
 * What is kept off this machine now. Whether a kept task lives here is read from the companion's
 * copy of the primary's sessions, every row of it (an archived one and one stopped long ago are still
 * the task's), never its own session store, which holds only its own. Before that copy came, from the
 * sessions a list can show: no session is read by its id then (companion-own-reads.ts 'session-rows').
 */
export async function keptOffOwnMachine(sessions: () => Promise<ReadonlyArray<{ id: string; host: string; task_id?: string }>>): Promise<KeptOff> {
  const [tm, { hostPrivacyOf, keptFromHosts, privacyForTarget }] = await Promise.all([import('../task-manager.js'), import('../replication/host-private.js')])
  const rows = (await tm.taskStoreForReplica()).tasks
  if (!rows.some((t) => keptFromHosts(t))) return { tasks: new Set(), sessions: new Set() }
  const [{ copyKindHeld }, { readCompanionSessionPlaces }] = await Promise.all([import('../replication/kinds/gate.js'), import('../replication/kinds/sessions.js')])
  const at = await copyKindHeld('sessions')
    ? await readCompanionSessionPlaces()
    : (await sessions()).map((s) => ({ claudeSessionId: s.id, taskId: s.task_id ?? '', host: s.host }))
  const p = await privacyForTarget(hostPrivacyOf(rows, at as Parameters<typeof hostPrivacyOf>[1]), { id: CLOUD_BOX_HOST_ALIAS })
  return { tasks: new Set(p.tasks), sessions: new Set(p.sessions) }
}

/** Ids in a text: the runs a task or session id is made of (host-private.ts ID_TOKEN). */
const ID_TOKEN = /[A-Za-z0-9][A-Za-z0-9-]{5,}/g

function names(v: unknown, kept: KeptOff): boolean {
  if (typeof v === 'string') {
    for (const m of v.matchAll(ID_TOKEN)) if (kept.tasks.has(m[0]) || kept.sessions.has(m[0])) return true
    return false
  }
  if (Array.isArray(v)) return v.some((x) => names(x, kept))
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => names(k, kept) || names(x, kept))
  return false
}

/** The numbers beside a list that count its rows, lowered with it. */
const ROW_COUNTS = ['count', 'total', 'shown', 'matched'] as const

/**
 * An answer without the rows that name a kept task (its text or a path in it too, as a host's copies
 * leave such a file out: replication/host-private.ts textKeptFromHosts): each list loses those rows,
 * at any depth, and the numbers that count them. The answer says nothing of it: a search for a word
 * that says "one more row, kept from you" has told that a hidden task holds that word. Null: what is
 * left still names one, so none is given.
 */
export function withoutKept(answer: Record<string, unknown>, kept: KeptOff): Record<string, unknown> | null {
  if (kept.tasks.size === 0 && kept.sessions.size === 0) return answer
  const strip = (v: unknown): unknown => {
    // A row is dropped for what it says itself; its own lists are stripped first.
    if (Array.isArray(v)) return v.map(strip).filter((x) => !names(x, kept))
    if (!v || typeof v !== 'object') return v
    const out: Record<string, unknown> = {}
    let left = 0
    for (const [k, x] of Object.entries(v)) {
      out[k] = strip(x)
      if (Array.isArray(x)) left += x.length - (out[k] as unknown[]).length
    }
    if (left) for (const k of ROW_COUNTS) if (typeof out[k] === 'number') out[k] = Math.max(0, (out[k] as number) - left)
    return out
  }
  const out = strip(answer) as Record<string, unknown>
  return names(out, kept) ? null : out
}
