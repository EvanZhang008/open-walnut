/**
 * A session stopped on this host, started by its daemon with a message or an answer while the leader
 * is away (offline-host-core.ts startForMessage): what away-sends.ts and away-replies.ts share of
 * asking for it. The daemon picks the session and keeps the limits; this server only says a stopped
 * one may be started (`follower.peer {resume: true}`).
 */
import { holdsQuietly, ruleInputOf } from '../core/sessions/send-rules.js'
import type { ReplicaWriteResult } from './dispatch.js'

/** The daemon starts a stopped session here with a message; an older one holds the message as before. */
export const PEER_RESUME_CAP = 'follower-peer-resume-v1'
/** A try that may start a session waits this long, as a trigger fire's does (away-trigger-delivery.ts). */
export const RESUME_TIMEOUT_MS = 60_000

/** Whether this call may start a session stopped on this host: away, a daemon that does it, and no quiet note (wake false, not forced). */
export function startsStopped(deps: { capabilities(): readonly string[] | null | undefined }, online: boolean, b: Record<string, unknown>): boolean {
  return !online && deps.capabilities()?.includes(PEER_RESUME_CAP) === true && !holdsQuietly(ruleInputOf(b))
}

/** Why nothing was written into a session that runs here, for a sender who is told so: `it` names the session. */
export function notTakenWords(it: string, r: ReplicaWriteResult | 'user_stopped'): string {
  if (r === 'user_stopped') return `The user stopped ${it}`
  const code = r.kind === 'refused' ? (r.detail as { code?: unknown } | undefined)?.code : undefined
  if (code === 'turn_active') return `A turn is running in ${it}, and it takes no message before that ends`
  return `Nothing was written into ${it} now`
}

/** The daemon started no session for it and wrote nothing (`not_started`): the call is held as before. */
export function notStarted(r: ReplicaWriteResult): boolean {
  return r.kind === 'refused' && r.code === 'needs_leader' && (r.detail as { why?: unknown } | undefined)?.why === 'not_started'
}
