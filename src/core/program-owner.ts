/**
 * A program outside every Walnut session that owns the tasks it created (2026-12-16).
 *
 * A long-running orchestrator on a host (a team runner that drives five sessions) creates its tasks
 * with task_create and then steers them with task_send. With no session behind it, every send of it
 * read as "unidentified process" (anonymous): any program on that host could have sent it, so the
 * session weighed it as data and the orchestrator could not steer its own sessions after the first
 * message.
 *
 * The rule: a program that names a sender key (`WALNUT_SENDER_KEY`, 32 to 256 characters of
 * [A-Za-z0-9_-], kept by the program like a password) is stamped as the owner of each task it creates
 * (`Task.program_owner`: its label, the host it called from and the key's SHA-256). Its later
 * messages into THAT task (task_send, a start of it, the start's first message) read as the owner's:
 * instructions for that task, not anonymous data. Any other caller stays as it was: a process without
 * the key, the same key from another host, the key into a task it did not create.
 *
 * Why no registration step: an outside program can already create a task and start it, and the
 * start's first message is framed as Walnut's own (send-frame.ts). Owning gives it nothing past that:
 * only its later messages into the very tasks it made read as its instructions, never a person's
 * words, never another task's, and no gate (a start's mode ceiling, an approval) reads it.
 *
 * Trust chain, each link where it is made:
 *   1. The CLI sends the key it read from its own env: on the Mac as the `x-walnut-sender-key` header
 *      (ops/executor.ts), from another host's CLI as `senderKey` in the gateway payload, which the
 *      relay (core/peers/capability-router.ts) passes to the executor as the same header.
 *   2. A route reads it only for an outside caller (callerSid `external`: no session, not the
 *      person, no vouched job, not an unproven session sid): sessions/request-caller.ts.
 *   3. Only the raw key proves it: the server hashes what it is given. A hash is never accepted,
 *      so the stored `key_hash` (which any reader of the task sees) opens nothing.
 *   4. The host is the request's origin (the relay's, never one the caller names): a key copied to
 *      another host owns nothing there.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { LOCAL_ORIGIN } from '../lib/caller-origin.js'
import { senderKeyOf, senderLabel } from '../lib/cli-sender.js'

/** The owner as a task stores it. `key_hash` is hex SHA-256 of the key; it proves nothing alone. */
export interface ProgramOwner {
  label: string
  host: string
  key_hash: string
  at: string
}

/** A caller that presented a well-formed key: who it says it is, where it called from, its key's hash. */
export interface ProgramCaller {
  label: string
  host: string
  keyHash: string
}

/** Sends a verified owner may make in a minute into the tasks it owns (a 5-session team, a few each). */
export const OWNER_SEND_MAX_PER_WINDOW = 30

/** The host an origin names: `__local__` for this machine, the host key for `host:<key>`, else none. */
export function originHost(origin: string | undefined): string | undefined {
  if (origin === LOCAL_ORIGIN) return LOCAL_ORIGIN
  if (typeof origin === 'string' && origin.startsWith('host:') && origin.length > 5) return origin.slice(5)
  return undefined
}

function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

/**
 * The caller a key names, or undefined: a well-formed key, from this machine or a host's link (a
 * paired device or an unknown origin owns nothing). `label`: the sender label the call carried.
 */
export function programCallerOf(rawKey: unknown, rawLabel: unknown, origin: string | undefined): ProgramCaller | undefined {
  const key = senderKeyOf(rawKey)
  const host = originHost(origin)
  if (!key || !host) return undefined
  return { label: senderLabel(typeof rawLabel === 'string' ? rawLabel : undefined), host, keyHash: hashKey(key) }
}

/** The stamp a create by this caller puts on the task. */
export function ownerStamp(caller: ProgramCaller, now = new Date()): ProgramOwner {
  return { label: caller.label, host: caller.host, key_hash: caller.keyHash, at: now.toISOString() }
}

/** Whether the caller owns this task: the same key's hash, from the same host. Constant-time on the hash. */
export function ownsTask(task: { program_owner?: ProgramOwner } | null | undefined, caller: ProgramCaller | undefined): boolean {
  const owner = task?.program_owner
  if (!owner || !caller || typeof owner.key_hash !== 'string' || owner.host !== caller.host) return false
  const a = Buffer.from(owner.key_hash, 'utf8')
  const b = Buffer.from(caller.keyHash, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The throttle bucket of a verified owner: its key, never its self-chosen label. */
export function ownerThrottleKey(caller: ProgramCaller): string {
  return `program:${caller.keyHash.slice(0, 32)}@${caller.host}`
}
