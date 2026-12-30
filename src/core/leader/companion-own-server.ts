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
 *   - a write its route refuses for want of the primary took nothing (needsPrimaryOf), so the
 *     machine's process manager holds it, or waits, as it does with nobody to take it. What that
 *     process manager keeps itself (its triggers, its Board writes, its letters) it answers before
 *     anything reaches here, and no route here journals one: a write is in one journal only;
 *   - a task kept off this machine stays so (keptOffOwnMachine, withoutKept): the companion holds
 *     every task for the phone, a session here is told none of a kept one.
 *
 * Any other host's call is answered as before. Behind the experiment `companion_own_machine`, read
 * from the companion's copy of the primary's settings.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { opsAnsweredHere } from '../../replica/away-op-decisions.js'
import { NEEDS_LEADER_MESSAGE } from '../replication/needs-leader.js'
import { hasCapability } from '../capabilities.js'
import { isFollower } from '../server-role.js'

export const OWN_MACHINE_EXPERIMENT = 'companion_own_machine' as const

/** `host` is the primary's name for the machine this companion runs on: the follower that leads while the primary is away. False on every other server. */
export function isCompanionMachine(host: string | null | undefined): boolean {
  return host === CLOUD_BOX_HOST_ALIAS && isFollower() && hasCapability('backup-leader')
}

/** This companion answers `host`'s calls as that machine's own Walnut server: its own machine, and the switch is on. */
export async function answersAsOwnServer(host: string | null | undefined): Promise<boolean> {
  return isCompanionMachine(host) && (await import('../replica-takeover.js')).leaderExperimentOn(OWN_MACHINE_EXPERIMENT)
}

let ops: ReadonlySet<string> | undefined
/** Whether a host's own Walnut server answers op `name` while the primary is away. */
export function isOwnServerOp(name: string): boolean {
  return (ops ??= new Set(opsAnsweredHere())).has(name)
}

/** How a route of a replica says the primary must do it, nothing done here. */
const NEEDS_PRIMARY_CODES: readonly string[] = ['needs_leader', 'bridge_offline', 'not_supported_cloud', 'leader_only']

/** The words of an op's refusal that means "the primary's", nothing taken here; null: any other outcome. */
export function needsPrimaryOf(r: { ok: boolean; code?: string; message?: string; lost?: boolean }): string | null {
  if (r.ok || r.lost === true || !r.code || !NEEDS_PRIMARY_CODES.includes(r.code)) return null
  if (r.code === 'needs_leader' && r.message) return r.message
  // A failed relay's words name a link, which says nothing to the caller; a route's own say what is the primary's.
  const why = r.code === 'bridge_offline' ? '' : (r.message ?? '').replace(/^Walnut API error \([^)]*\): /, '')
  return why ? `${NEEDS_LEADER_MESSAGE} (${why})` : NEEDS_LEADER_MESSAGE
}

/** The tasks kept off this machine, and their sessions (replication/host-private.ts). */
export interface KeptOff { tasks: Set<string>; sessions: Set<string> }

/**
 * What is kept off this machine now. Whether a kept task lives here is read from the companion's
 * copy of the primary's sessions, never its own session store, which holds only its own.
 */
export async function keptOffOwnMachine(sessions: () => Promise<ReadonlyArray<{ id: string; host: string; task_id?: string }>>): Promise<KeptOff> {
  const [tm, { hostPrivacyOf, keptFromHosts, privacyForTarget }] = await Promise.all([import('../task-manager.js'), import('../replication/host-private.js')])
  const rows = (await tm.taskStoreForReplica()).tasks
  if (!rows.some((t) => keptFromHosts(t))) return { tasks: new Set(), sessions: new Set() }
  const [{ copyKindHeld }, { readCompanionSessions }] = await Promise.all([import('../replication/kinds/gate.js'), import('../replication/kinds/sessions.js')])
  const at = await copyKindHeld('sessions')
    ? await readCompanionSessions()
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

/**
 * An answer without the rows that name a kept task (its text or a path in it too, as a host's copies
 * leave such a file out: replication/host-private.ts textKeptFromHosts): each list loses those rows,
 * at any depth, and the answer says how many. Null: what is left still names one, so none is given.
 */
export function withoutKept(answer: Record<string, unknown>, kept: KeptOff): Record<string, unknown> | null {
  if (kept.tasks.size === 0 && kept.sessions.size === 0) return answer
  let left = 0
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      // A row is dropped for what it says itself; its own lists are stripped first.
      const rows = v.map(strip).filter((x) => !names(x, kept))
      left += v.length - rows.length
      return rows
    }
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]))
    return v
  }
  const out = strip(answer) as Record<string, unknown>
  if (names(out, kept)) return null
  return left ? { ...out, left_out_here: `${left} ${left === 1 ? 'row names' : 'rows name'} a task that is kept only on your Mac and ${left === 1 ? 'is' : 'are'} left out here; the counts may include ${left === 1 ? 'it' : 'them'}.` } : out
}
