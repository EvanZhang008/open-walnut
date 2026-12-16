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
 * instructions for that task, named by the label and host of the stamp. Any other caller stays as it
 * was: a process without the key, the same key from another host, the key into a task it did not create.
 *
 * Why no registration step: an outside program can already create a task and start it, and the
 * start's first message is framed as Walnut's own (send-frame.ts). Owning gives it nothing past that:
 * only its later messages into the very tasks it made read as its instructions, never a person's
 * words, never another task's, and no gate (a start's mode ceiling, an approval) reads it.
 *
 * What the key does not stop: any process of the same user on the program's host can read the
 * program's environment (or its key file) and send as it. That includes a session the host runs; a
 * session gains nothing by it, since its own messages already read as the user's request. The key
 * keeps out the processes that do not hold it, nothing more, as a password does.
 *
 * Budget: a verified owner sends under its own key (OWNER_SEND_MAX_PER_WINDOW). A key that owns
 * nothing stays in its host's anonymous bucket, so a fresh key per send buys nothing; a fresh key per
 * created task does, bounded by how fast an anonymous caller may create tasks.
 *
 * Trust chain, each link where it is made:
 *   1. On the Mac, the CLI sends the key from its own env as the `x-walnut-sender-key` header
 *      (ops/executor.ts). Such a caller's host is this machine, whatever origin it names.
 *   2. From another host, the CLI puts `sender` and `senderKey` on its gateway payload; the relay
 *      (core/peers/capability-router.ts) hashes the key, holds {label, host of the link, hash} here
 *      and gives the op's self-calls a token only this process made (holdRelayProgram). The raw key
 *      never rides a self-call from the relay.
 *   3. A route reads it only for an outside caller (callerSid `external`: no session, not the
 *      person, no vouched job, not an unproven session sid): sessions/request-caller.ts.
 *   4. Only the raw key proves it: the server hashes what it is given. A hash is never accepted,
 *      so the stored `key_hash` (which any reader of the task sees) opens nothing.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createRelayHold } from '../lib/relay-hold.js'
import { hostOrigin, LOCAL_ORIGIN } from '../lib/caller-origin.js'
import { senderKeyOf, senderLabel } from '../lib/cli-sender.js'
import { log } from '../logging/index.js'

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

const HASH_RE = /^[0-9a-f]{64}$/
/** Names a program may not take: they would read as Walnut itself or the person. */
const RESERVED_LABEL = /^[\s._:/-]*(walnut|person|user|me|human|system|main|ceo|your user|the user)\b/i

function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

/** The label a program is stamped and named by: its own, unless it is a reserved one. */
export function programLabel(raw: unknown): string {
  const label = senderLabel(typeof raw === 'string' ? raw : undefined)
  return RESERVED_LABEL.test(label) ? 'program' : label
}

/** The program a raw key names on a host, or undefined when the key is no key. */
export function programCallerFor(rawKey: unknown, rawLabel: unknown, host: string): ProgramCaller | undefined {
  const key = senderKeyOf(rawKey)
  return key && host ? { label: programLabel(rawLabel), host, keyHash: hashKey(key) } : undefined
}

/** A caller on this machine that sent its raw key: only from this machine's own trusted origin. */
export function localProgramCallerOf(rawKey: unknown, rawLabel: unknown, origin: string | undefined): ProgramCaller | undefined {
  return origin === LOCAL_ORIGIN ? programCallerFor(rawKey, rawLabel, LOCAL_ORIGIN) : undefined
}

const holds = createRelayHold<ProgramCaller>({ ttlMs: 60_000, max: 500 })

/** Keep a relayed program for the op's self-calls (capability-router.ts); its token, or undefined. */
export function holdRelayProgram(caller: ProgramCaller | undefined, now = Date.now()): string | undefined {
  if (!caller) return undefined
  const token = holds.hold(caller, now)
  // Full of live ones: the call goes on as an anonymous caller (a create then stamps no owner), said here.
  if (!token) log.session.warn('program owner: the relay hold is full; this call goes on as an anonymous caller', { host: caller.host, label: caller.label })
  return token
}

export function releaseRelayProgram(token: string | undefined): void {
  if (token) holds.release(token)
}

/** The relayed program a self-call's token names, only on a call made through that program's own host link. */
export function relayedProgramOf(token: unknown, origin: string | undefined, now = Date.now()): ProgramCaller | undefined {
  const held = holds.get(token, now)
  return held && origin === hostOrigin(held.host) ? { ...held } : undefined
}

/** The stamp a create by this caller puts on the task. */
export function ownerStamp(caller: ProgramCaller, now = new Date()): ProgramOwner {
  return { label: caller.label, host: caller.host, key_hash: caller.keyHash, at: now.toISOString() }
}

/**
 * The owner this caller is of the task, named as the task's stamp names it (never the label on this
 * call), or undefined: the same key's hash, constant-time, from the same host. One box can be two
 * host aliases of one daemon (clouddev and newdev), so a host other than the stamp's is asked through
 * oneHost (core/hosts/session-host-origin.ts). `sameHost` is injectable for tests.
 */
export async function ownerOf(
  task: { program_owner?: ProgramOwner } | null | undefined, caller: ProgramCaller | undefined,
  sameHost: (via: string, host: string) => Promise<boolean> = defaultSameHost,
): Promise<ProgramCaller | undefined> {
  const owner = task?.program_owner
  if (!owner || !caller || typeof owner.key_hash !== 'string' || !HASH_RE.test(owner.key_hash) || typeof owner.host !== 'string') return undefined
  const a = Buffer.from(owner.key_hash, 'utf8')
  const b = Buffer.from(caller.keyHash, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined
  if (!(await sameHost(caller.host, owner.host))) return undefined
  return { label: programLabel(owner.label), host: owner.host, keyHash: owner.key_hash }
}

async function defaultSameHost(via: string, host: string): Promise<boolean> {
  return (await import('./hosts/session-host-origin.js')).oneHost(via, host)
}

/** Whether the caller owns this task. */
export async function ownsTask(task: { program_owner?: ProgramOwner } | null | undefined, caller: ProgramCaller | undefined, sameHost?: (via: string, host: string) => Promise<boolean>): Promise<boolean> {
  return (await ownerOf(task, caller, sameHost)) !== undefined
}

/** A program as a deferred start stored it (workspaces/launch.ts), or undefined when malformed. */
export function storedProgramCaller(raw: unknown): ProgramCaller | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const host = typeof r.host === 'string' && r.host.trim() ? r.host.trim() : undefined
  const keyHash = typeof r.key_hash === 'string' && HASH_RE.test(r.key_hash) ? r.key_hash : undefined
  return host && keyHash ? { label: programLabel(r.label), host, keyHash } : undefined
}

/** The throttle bucket of a verified owner: its key, never its self-chosen label. */
export function ownerThrottleKey(caller: ProgramCaller): string {
  return `program:${caller.keyHash.slice(0, 32)}@${caller.host}`
}

export function _heldRelayProgramsForTesting(now = Date.now()): number { return holds.size(now) }
