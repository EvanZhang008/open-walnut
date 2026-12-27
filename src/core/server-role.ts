/**
 * Which role this Walnut server plays (docs/plan/walnut-servers-everywhere.md):
 * the leader (the primary, the Mac) or a follower of it. Two kinds of follower:
 *
 *   companion  the cloud companion (WALNUT_CLOUD_MODE=1): reaches the leader over
 *              the bridge, its daemons dial in to it.
 *   host       a server on a host the user picked (WALNUT_HOST_SERVER=1): linked
 *              to that host's daemon only, and reaches the leader through it.
 *
 * `leaderAnswers()` is the one answer to "is the leader there right now" for every
 * route on a follower. The follower's presence source (the companion's forward,
 * the host server's daemon link) sets it; nothing else keeps its own view. On the
 * leader it is always true.
 */

import { CLOUD_MODE } from '../constants.js'
import { hasCapability } from './capabilities.js'

export type FollowerKind = 'companion' | 'host'

export function followerKind(): FollowerKind | null {
  if (CLOUD_MODE) return 'companion'
  // WALNUT_ROLE is trimmed as resolveServerRole() trims it, so both answers agree.
  if (process.env.WALNUT_HOST_SERVER === '1' || (process.env.WALNUT_ROLE ?? '').trim() === 'replica') return 'host'
  return null
}

/**
 * This server is the companion, the follower whose leader is reached over the
 * bridge: where a read means that (relay to the Mac, the twin pairing rules), not
 * a door or job a capability turns on (core/capabilities.ts). Live, as followerKind().
 */
export function isCompanion(): boolean {
  return followerKind() === 'companion'
}

/**
 * The role and placement of this server (docs/plan/walnut-replica-servers-impl.md,
 * section 2), read once from env and kept:
 *
 *   role       leader | replica     WALNUT_ROLE, else replica on the companion or a host server
 *   placement  mac | host | cloud   WALNUT_PLACEMENT, else cloud on the companion, host on a host server
 *
 * A contradiction (a leader that says it runs in the cloud, a replica on the
 * Mac, a cloud placement without WALNUT_CLOUD_MODE) throws: a server that
 * cannot tell what it is must not boot as the leader by default.
 */
export type ServerRole = 'leader' | 'replica'
export type Placement = 'mac' | 'host' | 'cloud'

export interface RoleFacts { role: ServerRole; placement: Placement }

export function resolveServerRole(env: NodeJS.ProcessEnv, cloudMode: boolean): RoleFacts {
  const rawRole = (env.WALNUT_ROLE ?? '').trim()
  const rawPlacement = (env.WALNUT_PLACEMENT ?? '').trim()
  const hostServer = env.WALNUT_HOST_SERVER === '1'
  if (rawRole && rawRole !== 'leader' && rawRole !== 'replica') throw new Error(`WALNUT_ROLE must be leader or replica, not "${rawRole}"`)
  if (rawPlacement && rawPlacement !== 'mac' && rawPlacement !== 'host' && rawPlacement !== 'cloud') {
    throw new Error(`WALNUT_PLACEMENT must be mac, host or cloud, not "${rawPlacement}"`)
  }
  const role: ServerRole = (rawRole as ServerRole) || (cloudMode || hostServer ? 'replica' : 'leader')
  const placement: Placement = (rawPlacement as Placement) || (cloudMode ? 'cloud' : role === 'replica' ? 'host' : 'mac')
  if (role === 'leader' && (cloudMode || hostServer)) throw new Error('WALNUT_ROLE=leader contradicts WALNUT_CLOUD_MODE=1 or WALNUT_HOST_SERVER=1: the leader is the Mac')
  if (role === 'leader' && placement !== 'mac') throw new Error(`a leader runs on the Mac, not placement ${placement}`)
  if (role === 'replica' && placement === 'mac') throw new Error('a replica never runs with placement mac')
  if (placement === 'cloud' && !cloudMode) throw new Error('placement cloud is the companion: it needs WALNUT_CLOUD_MODE=1')
  if (placement !== 'cloud' && cloudMode) throw new Error(`WALNUT_CLOUD_MODE=1 is placement cloud, not ${placement}`)
  return { role, placement }
}

let facts: RoleFacts | null = null

function current(): RoleFacts {
  facts ??= resolveServerRole(process.env, CLOUD_MODE)
  return facts
}

export function role(): ServerRole { return current().role }
export function placement(): Placement { return current().placement }
/** A server on a host the user picked, running the full program (`walnut web --replica`). */
export function isHostReplica(): boolean { return current().placement === 'host' }
let replicaProgram: boolean | null = null
/**
 * The full replica PROGRAM on a host (`walnut web --replica`, which sets
 * WALNUT_ROLE=replica), every host's default since D13. Not the plain host server
 * (`walnut host-server`, WALNUT_HOST_SERVER=1 alone, the rollback, an older
 * daemon's program and the daemon's crash-loop fallback): its role is replica and
 * its placement host by default, but it keeps none of the copies the Mac sends a replica.
 */
export function isHostReplicaProgram(): boolean {
  replicaProgram ??= isHostReplica() && (process.env.WALNUT_ROLE ?? '').trim() === 'replica'
  return replicaProgram
}
/**
 * The daemon runtime this process holds as a host's one Walnut service (src/binary/service-entry.ts,
 * set by its `--service` entry before the server's modules load): the runtime's own daemon dir,
 * the follower home it serves, and the env a daemon program would have had. Null everywhere else.
 */
export interface ServiceRuntime {
  dir: string
  home: string
  env: Record<string, string>
  /** A leading service (src/binary/service-entry.ts runLeaderService): the Walnut it leads, whose follower never runs here. */
  leads?: string
  /** Its mode file says its updates hand over (service-mode.ts `handover`): it serves through a front with a door. */
  handover?: true
}
let serviceRuntimeFact: ServiceRuntime | null = null
export function holdServiceRuntime(fact: ServiceRuntime): void { serviceRuntimeFact = fact }
export function serviceRuntime(): ServiceRuntime | null { return serviceRuntimeFact }
/** Tests only. */
export function _resetServiceRuntimeForTesting(): void { serviceRuntimeFact = null }
/**
 * The daemon install root of this machine (`WALNUT_DAEMON_STATE_DIR`, where service-mode.json lives),
 * absolute, or null: the runtime's env in a host's one Walnut service (either role; the server's own
 * env never has it), else this process's. The leader switch writes the role with it
 * (src/binary/service-mode.ts setServiceRole).
 */
export function serviceInstallRoot(): string | null {
  const dir = serviceRuntimeFact?.env.WALNUT_DAEMON_STATE_DIR ?? process.env.WALNUT_DAEMON_STATE_DIR ?? null
  return dir && dir.startsWith('/') ? dir : null
}
/**
 * This server may run a local session daemon: the Mac, the companion with cloud.exec on (checked by
 * its caller), or a host's one Walnut service, which holds the host's runtime in its own process.
 */
export function hasLocalDaemon(): boolean { return current().placement !== 'host' || serviceRuntimeFact !== null }
/** Sessions run where this server is: the Mac, or (WP12) the host. */
export function runsSessions(): boolean { return current().placement !== 'cloud' }
/**
 * This box is not one of the user's own machines (placement cloud): its disk holds the box's
 * own config and credentials, not the user's files, so the file routes confine reads and writes
 * to the safe folders and refuse secret paths. A fact of where the box runs, not a capability:
 * it holds whatever WALNUT_CAPABILITIES says. A host replica runs on the user's own host and
 * reads its files there by design.
 */
export function confinesLocalFiles(): boolean { return isCompanion() } // live, as followerKind(): placement cloud is CLOUD_MODE
/** A box with the backup-leader capability may stand in for the Mac when the user allowed it (backupAllowed). */
export function canStandIn(allowed: boolean): boolean { return hasCapability('backup-leader') && allowed }

export function _resetServerRoleForTesting(): void {
  facts = null
  replicaProgram = null
}

/** This server is a replica (role replica, docs/plan/walnut-companion-unified-replica.md): the companion or a host replica. */
export function isFollower(): boolean {
  return followerKind() !== null
}

/**
 * How a replica names itself in a sentence a person reads ("<name> could not reach your Mac"):
 * the companion, or the Walnut server on the host it runs on (WALNUT_HOST_LABEL, set by the Mac).
 */
export function followerName(): string {
  return followerNameOf(followerKind(), process.env)
}

export function followerNameOf(kind: FollowerKind | null, env: NodeJS.ProcessEnv): string {
  if (kind === 'companion') return 'The cloud companion'
  const label = (env.WALNUT_HOST_LABEL ?? '').trim()
  return label ? `The Walnut server on ${label}` : 'The Walnut server on this host'
}

let answers = false
let why = 'not-heard'
let since = 0
const listeners = new Set<(answers: boolean) => void>()

/** The leader answers right now. Always true on the leader itself. */
export function leaderAnswers(): boolean {
  return isFollower() ? answers : true
}

/** Why the leader does not answer (or 'answers'), and since when (ms epoch). */
export function leaderPresence(): { answers: boolean; why: string; since: number } {
  return isFollower() ? { answers, why: answers ? 'answers' : why, since } : { answers: true, why: 'leader', since: 0 }
}

/** The follower's presence source reports a change. */
export function setLeaderPresence(next: boolean, reason: string, now = Date.now()): void {
  why = reason
  if (next === answers) return
  answers = next
  since = now
  for (const cb of listeners) {
    try { cb(next) } catch { /* one listener never stops the others */ }
  }
}

export function onLeaderPresence(cb: (answers: boolean) => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function _resetLeaderPresenceForTesting(): void {
  answers = false
  why = 'not-heard'
  since = 0
  listeners.clear()
}
