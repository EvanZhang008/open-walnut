/**
 * A write a host replica must not make itself (docs/plan/walnut-replica-servers-impl.md,
 * sections 3 and 4, WP5): the store it would write is a copy of the Mac's
 * (config.yaml, ui prefs, favorites, routines, the Ask conversation list), so
 * the write waits for the Mac. The web error handler answers it as the
 * dispatcher answers a `needs-leader` row: `503 {error:{code:'needs_leader', why, retryAfter}}`.
 */
import { leaderOnMacOf, leaderWordsFor, leaderWordsInBody } from './leader-words.js'
import { setFollowerLeaderPlatform } from '../own-machine.js'

export const NEEDS_LEADER_MESSAGE = 'This needs your Mac, which is not answering right now.'

/**
 * Whether this replica's leader runs on a Mac, as its config copy last said (leader-words.ts):
 * set at every read of the copy (config-manager.ts replicaConfig). A Mac until it says otherwise.
 */
let onMac = true

/**
 * The leader's machine as a follower learns it: a host replica's config copy `leader_machine`
 * (config-manager.ts replicaConfig), the platform the companion's leader names on the answers it
 * carries (web/v1-forward/proxy.ts). Its words for the leader, and for the server's own machine
 * (core/own-machine.ts ownPlatform: `__local__` in a follower's data is the leader's), follow it.
 */
export function noteLeaderMachine(m: unknown): void {
  onMac = leaderOnMacOf(m)
  setFollowerLeaderPlatform(onMac ? 'darwin' : String((m as { platform: string }).platform))
}

export function leaderOnMac(): boolean {
  return onMac
}

/** `text` in the words for this replica's leader: "your Mac" says "Walnut's leader" where it is not a Mac. */
export function leaderWords(text: string): string {
  return leaderWordsFor(text, onMac)
}

/** An answer body in the words for this replica's leader (leader-words.ts leaderWordsInBody). */
export function leaderWordsIn<T>(status: number, body: T): T {
  return leaderWordsInBody(status, body, onMac)
}

/**
 * A host's Walnut service that keeps no copy of the leader's data (WALNUT_COPIES=none), asked
 * while the leader is away for a row that is not in its slice: the caller's final answer.
 */
export const NO_COPY_MESSAGE = 'The leader is away and this host keeps no copy of your data, so this cannot be read now. What you write is saved here and applied when the leader is back. Go on with what you have; do not retry.'

export class NeedsLeaderError extends Error {
  readonly code = 'needs_leader'
  readonly status = 503
  constructor(readonly why: string, message = NEEDS_LEADER_MESSAGE) {
    super(leaderWords(message))
    this.name = 'NeedsLeaderError'
  }
}

export function isNeedsLeaderError(err: unknown): err is NeedsLeaderError {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'needs_leader' && typeof (err as { why?: unknown }).why === 'string'
}

/** The 503 body, the same shape the replica dispatcher sends (replica/dispatch.ts); `message` is the refusal's own sentence. */
export function needsLeaderBody(why: string, message = NEEDS_LEADER_MESSAGE): { error: { code: 'needs_leader'; why: string; retryAfter: number; message: string } } {
  return { error: { code: 'needs_leader', why, retryAfter: 5, message: leaderWords(message || NEEDS_LEADER_MESSAGE) } }
}

/**
 * The headers the dispatcher sends with its needs-leader 503 (replica/dispatch.ts
 * ANSWERED_VIA_HEADER, `retry-after`), so a client tells this 503 from the
 * dispatcher's by nothing (the offline header needs the dispatcher's device check).
 */
export const NEEDS_LEADER_HEADERS: Readonly<Record<string, string>> = Object.freeze({ 'retry-after': '5', 'x-walnut-answered-via': 'replica' })

const lastLogged = new Map<string, number>()

/** At most one log line per why a minute: a tab whose sync retries must not flood the replica log. */
export function shouldLogNeedsLeader(why: string, now = Date.now()): boolean {
  const at = lastLogged.get(why)
  if (at !== undefined && now - at < 60_000) return false
  lastLogged.set(why, now)
  return true
}
