/**
 * One place for how a leader's replication round reports a failure (copies, task
 * replica, search replica, device list, the host replica's kinds and pictures).
 *
 * A round whose target cannot be reached right now (its stream lane is not up,
 * the host is not connected, the companion's name does not resolve) fails with
 * nothing sent, and the next round sends it once the target is back: that is a
 * wait, not a fault. Rounds run on every store write, so a warn per kind per
 * round would flood the log for as long as a host stays away (for example while
 * its SSH key is refused). The link's own log
 * already says why it is down ("stream lane: dial failed"), so here an outage is
 * one info line when it starts and one when the target answers again, per round
 * kind and target. Any other failure is still a warn on every round.
 *
 * The same holds for a background push lane to the companion (cloud-ingest.ts):
 * while the leader's DNS is down, each push would otherwise write "cloud ingest: push failed".
 *
 * A refusal by the half rule (`manifest_removes_most_rows`) is not a fault either: the
 * target was reached and keeps its copy on purpose until the leader's list changes enough,
 * the target's build takes moves, or the user confirms on the Settings row. Its producer
 * (the host replica's removal guard, kind-leader.ts) writes the warn when the refusal
 * starts; here it is one info line per refusal, kind and target, until that kind's round
 * is taken again (2026-11-20: the one tree moved every note, the companion's build could
 * not take moves, and each round wrote "host replica: round failed", up to 178 an hour).
 *
 * A target whose disk takes no new file answers `disk_full` (disk-full.ts). That is a fault,
 * but one standing state of the target, not one per kind per round: a warn when it starts
 * (and once an hour while it lasts), the gauge `replica.disk_full{target=…}` the Health
 * alarm of that name reads, and an info line when the target takes a write again
 * (noteWriteTaken: only a write proves room; a read such as a status step answers on a full
 * disk too). The round skips that target's other kinds, which write to the same disk
 * (a host out of inodes would otherwise log "copies: round failed" for every kind).
 *
 * A target that did not answer in time (a deadline, or the connection closed before its
 * answer) is a fault, but also one standing state of that target, not one per round: the
 * round's own warn when it starts, a warn once an hour while it lasts, nothing between, and
 * an info line when the target answers again (noteRoundReached). A leader whose own network
 * goes bad meets it on every target at once (each host and the companion), and a warn per
 * push ("cloud ingest: push failed") would be enough to raise a health alarm. Unlike an unreachable target, the round does
 * not skip the target's other kinds: one slow kind must not hold back the rest.
 */

import { reportGauge } from '../health-monitor/gauges.js'
import { DISK_FULL_ERROR, DISK_FULL_METRIC, isDiskFullError } from './disk-full.js'

/**
 * The failures that mean "the target is not reachable now", each pinned to the
 * wording of its producer (tests/core/replication/round-outage.test.ts checks
 * the producers still say it). A timeout or a reset is not here: the target may
 * have been reached and something went wrong on the way (a timeout is a standing
 * fault instead, NO_ANSWER_SIGNATURES). Each one is anchored to the
 * whole sentence its producer writes, so a follower's own reply that merely
 * mentions such an error (its downstream call refused) stays a fault.
 */
export const UNREACHABLE_SIGNATURES: ReadonlyArray<{ re: RegExp; producer: string; literal: string }> = [
  // DaemonConnection.openStream: a background stream never takes the session link.
  { re: /^the stream lane to \S+ is not up; a background copy waits for it$/, producer: 'src/providers/daemon-connection.ts', literal: 'a background copy waits for it' },
  // host-server/manager.ts: the copy target's post before it opens a stream.
  { re: /^the host is not connected$/, producer: 'src/core/host-server/manager.ts', literal: "'the host is not connected'" },
  // stream-lane.ts: the lane closed under a stream, or a stream asked while it was down.
  { re: /^the lane was closed$/, producer: 'src/providers/stream-lane.ts', literal: "'the lane was closed'" },
  { re: /^the stream lane to \S+ (?:closed|is not up)$/, producer: 'src/providers/stream-lane.ts', literal: 'the stream lane to ${this.opts.hostKey}' },
  // DaemonConnection: the session link's streams when the link itself closed.
  { re: /^the link to \S+ closed$/, producer: 'src/providers/daemon-connection.ts', literal: 'the link to ${this.hostKey} closed' },
  // DaemonConnection: a new session link that has not said which Walnut it speaks for (link-named-gate.ts).
  { re: /^the link to \S+ has not named this Walnut yet; nothing was sent, try again$/, producer: 'src/providers/daemon-connection.ts', literal: 'the link to ${this.hostKey} has not named this Walnut yet' },
  // DaemonConnection: the host replica's upload channel (its own SSH connection) is down.
  { re: /^[\w.]+: the upload channel to \S+ is not up\b.*; nothing was sent, try again$/, producer: 'src/providers/daemon-connection.ts', literal: 'the upload channel to ${this.hostKey} is not up' },
  // The daemon twins: nothing on the host follows this Walnut (its server is restarting).
  { re: /^no server on this host follows that Walnut$/, producer: 'src/providers/daemon-standalone.ts', literal: 'no server on this host follows that Walnut' },
  // DaemonConnection's stream endpoint: a stream frame sent while the link's socket is not open.
  { re: /^not connected to [\w.-]+$/, producer: 'src/providers/daemon-connection.ts', literal: 'not connected to ${this.hostKey}' },
  // DaemonConnection.send on a link that is down.
  { re: /^DaemonConnection not connected to [\w.-]+(?::.*)?$/, producer: 'src/providers/daemon-connection.ts', literal: 'DaemonConnection not connected to ' },
  // The companion over the network: no name, no route, nothing listening.
  { re: /^(?:getaddrinfo E(?:NOTFOUND|AI_AGAIN)|connect E(?:CONNREFUSED|HOSTUNREACH|NETUNREACH)) \S+$/, producer: 'node:net', literal: '' },
  // The same under bun's fetch, which words a refused or unroutable connection its own way.
  { re: /^E(?:CONNREFUSED|HOSTUNREACH|NETUNREACH): Unable to connect\. Is the computer able to access the url\?$/, producer: 'bun:fetch', literal: '' },
]

/**
 * The failures that mean "the target did not answer in time", each pinned to its producer
 * (tests/core/replication/round-outage.test.ts). Anchored to the whole sentence, as above.
 */
export const NO_ANSWER_SIGNATURES: ReadonlyArray<{ re: RegExp; producer: string; literal: string }> = [
  // AbortSignal.timeout under fetch: bun's words, then Node's.
  { re: /^The operation timed out\.$/, producer: 'bun:fetch', literal: '' },
  { re: /^The operation was aborted due to timeout$/, producer: 'node:fetch', literal: '' },
  // awake-deadline.ts: a deadline counted awake.
  { re: /^The operation timed out after \d+ms$/, producer: 'src/lib/awake-deadline.ts', literal: 'The operation timed out after ${ms}ms' },
  // DaemonConnection: a command's deadline, and a link that closed before the answer.
  { re: /^daemon command timeout: \S+ \(\d+ms\)(?: \[traceId=\S+\])?$/, producer: 'src/providers/daemon-connection.ts', literal: 'command timeout: ${cmd} (' },
  { re: /^daemon command lost: \S+: connection closed before \S+ answered(?: \[traceId=\S+\])?$/, producer: 'src/providers/daemon-connection.ts', literal: 'connection closed before ${this.hostKey} answered${trace}' },
  // DaemonConnection's connect and hello: the socket opened, nothing answered behind it in time.
  { re: /^Cloud companion tunnel failed: the Walnut server on the box did not answer$/, producer: 'src/providers/daemon-connection.ts', literal: "'Cloud companion tunnel failed: the Walnut server on the box did not answer'" },
  { re: /^WebSocket connection timeout$/, producer: 'src/providers/daemon-connection.ts', literal: "'WebSocket connection timeout'" },
  { re: /^bulk hello timeout$/, producer: 'src/providers/daemon-connection.ts', literal: "'bulk hello timeout'" },
  // DaemonConnection's connect: the host answered on the network, its server not in time.
  { re: /^Host network: the Walnut server on \S+ did not answer in time$/, producer: 'src/providers/daemon-connection.ts', literal: 'Host network: the Walnut server on ${this.hostKey} did not answer in time' },
  // link-stream.ts: a stream's open the far side did not answer in time, with what the link heard meanwhile (heardNote).
  { re: /^no answer from (?:the (?:follower|primary|companion|terminal on the host)|port \d+ on the host) within \d+s(?:; the link (?:had heard nothing for \d+s|was still hearing frames \(last \d+s ago\)))?$/, producer: 'src/lib/link-stream.ts', literal: 'no answer from ${what} within ${' },
  // stream-lane.ts: the lane's own connection opened, and its hello was not answered.
  { re: /^\S+: no answer in \d+s$/, producer: 'src/providers/stream-lane.ts', literal: ': no answer in ' },
  // host-server/request-over.ts: a host server's request that went quiet.
  { re: /^the host server did not answer within \d+(?: ms|s)$/, producer: 'src/core/host-server/request-over.ts', literal: 'the host server did not answer within ${say(timeoutMs)}' },
  // The same: its stream was gone before the request went out.
  { re: /^the stream to the host server closed before the request was written$/, producer: 'src/core/host-server/request-over.ts', literal: "'the stream to the host server closed before the request was written'" },
]

/** True when a round's error says the target did not answer in time (NO_ANSWER_SIGNATURES). */
export function targetNoAnswer(error: string): boolean {
  return NO_ANSWER_SIGNATURES.some((s) => s.re.test(error))
}

/** The half rule's refusal (replication/kind.ts REFUSAL_ERROR), as an error message words it. */
const REFUSAL_RE = /^(?:[\w.]+: )?manifest_removes_most_rows\b/

/** The follower's disk-full answer (disk-full.ts DISK_FULL_ERROR), as an error message words it. */
const DISK_FULL_RE = new RegExp(`^(?:[\\w.]+: )?${DISK_FULL_ERROR}\\b`)

/**
 * True when a round's error is the target saying its disk takes no new file: the follower's
 * word, a 507 whose body a proxy dropped, or the system's own words a daemon passed on (the
 * host replica's sends: `ENOSPC: no space left on device`).
 */
export function targetDiskFull(error: string): boolean {
  return DISK_FULL_RE.test(error) || /^HTTP 507$/.test(error) || isDiskFullError(error)
}

/** True when a round's error is the target's half-rule refusal: it answered and keeps its copy. */
export function targetRefused(error: string): boolean {
  return REFUSAL_RE.test(error)
}

/** True when a round's error says the target is not reachable now (UNREACHABLE_SIGNATURES). */
export function targetUnreachable(error: string): boolean {
  return UNREACHABLE_SIGNATURES.some((s) => s.re.test(error))
}

interface RoundLog {
  warn(message: string, data?: Record<string, unknown>): void
  info(message: string, data?: Record<string, unknown>): void
}

interface Outage { since: number; error: string; rounds: number; noted: number }
/** A long outage says so again this often, so a host that never comes back is not silent. */
export const OUTAGE_RENOTE_MS = 60 * 60_000
/** `<scope>\0<target>` → the outage that scope's rounds have seen on that target since its last answer. */
const outages = new Map<string, Outage>()
/** `<scope>\0<target>` → the no-answer state that scope's rounds have met there since its last answer. */
const noAnswers = new Map<string, Outage>()
/**
 * `<scope>\0<target>` → when a no-answer there last warned, kept after the target answers: on a slow
 * link one kind's round is answered and the next one's is not, all day, and each of those would
 * otherwise start a state of its own with a warn of its own.
 */
const noAnswerWarnedAt = new Map<string, number>()
const keyOf = (scope: string, target: string): string => `${scope}\0${target}`
/** `<scope>\0<target>\0<kind>` → the refusal that kind's rounds have met there since it was last taken. */
const refusals = new Map<string, Outage>()
const refusalKeyOf = (scope: string, target: string, kind: unknown): string => `${keyOf(scope, target)}\0${typeof kind === 'string' ? kind : ''}`
/**
 * `<target>` → its disk-full state since it last took a write, whichever round met it: the
 * disk is the target's, so any round's write ends it (the copies, task replica, search, ...).
 */
const diskFull = new Map<string, Outage>()
/** Targets whose gauge this process has set: a first write taken after a restart still reads 0. */
const diskGauged = new Set<string>()

function reportDiskFull(target: string): void {
  diskGauged.add(target)
  reportGauge(`${DISK_FULL_METRIC}{target=${target}}`, diskFull.has(target) ? 1 : 0)
}

/**
 * A round of `scope` (the line's prefix: 'copies', 'task replica') failed on
 * `target`. Unreachable: an info line at the start of the outage, nothing after.
 * No answer in time: the round's warn when it starts, then once an hour, also across answers in between.
 * `opts.answered`: the target's own reply carried the error, so it is a fault every round.
 * A half-rule refusal: an info line when it starts (per `fields.kind`), nothing after
 * until noteRefusalEnded names that kind. Anything else: `<scope>: round failed`, a
 * warn every time. Returns whether the target was unreachable, so a round can skip its
 * other kinds for that target (a refusal is the target answering: false).
 */
export function noteRoundFailure(
  log: RoundLog, scope: string, target: string, error: string,
  fields: Record<string, unknown> = {}, opts: { now?: number; message?: string; answered?: boolean } = {},
): boolean {
  if (targetRefused(error)) {
    noteStanding(refusals, refusalKeyOf(scope, target, fields.kind), opts.now ?? Date.now(), error, (known, at) => {
      if (!known) log.info(`${scope}: a target refused a manifest that removes most of its copy, its rounds keep it until that changes`, { target, ...fields, error })
      else log.info(`${scope}: a target still refuses a manifest that removes most of its copy`, { target, ...fields, error, waitedS: Math.round((at - known.since) / 1000), rounds: known.rounds })
    })
    return false
  }
  if (targetDiskFull(error)) {
    noteStanding(diskFull, target, opts.now ?? Date.now(), error, (known, at) => {
      if (!known) log.warn(`${scope}: a target's disk takes no new file, its rounds wait until it has room`, { target, ...fields, error })
      else log.warn(`${scope}: a target's disk still takes no new file`, { target, ...fields, error, waitedS: Math.round((at - known.since) / 1000), rounds: known.rounds })
      reportDiskFull(target)
    })
    // Every kind writes to the same disk: the round skips the target's other writes (a purge,
    // which frees files, still runs: copy-kind.ts).
    return true
  }
  // The target's own answer carried this error (its downstream call failed): a fault every round,
  // whatever its words say about reaching anything.
  if (opts.answered) {
    log.warn(opts.message ?? `${scope}: round failed`, { target, ...fields, error })
    return false
  }
  if (targetNoAnswer(error)) {
    const key = keyOf(scope, target)
    noteStanding(noAnswers, key, opts.now ?? Date.now(), error, (known, at) => {
      const warned = noAnswerWarnedAt.get(key)
      if (!known && warned !== undefined && at - warned < OUTAGE_RENOTE_MS) {
        log.info(`${scope}: a target did not answer in time again`, { target, ...fields, error })
        return
      }
      for (const [k, t] of noAnswerWarnedAt) if (at - t >= OUTAGE_RENOTE_MS) noAnswerWarnedAt.delete(k)
      noAnswerWarnedAt.set(key, at)
      if (!known) log.warn(opts.message ?? `${scope}: round failed`, { target, ...fields, error })
      else log.warn(opts.message ?? `${scope}: round failed`, { target, ...fields, error, still: true, waitedS: Math.round((at - known.since) / 1000), rounds: known.rounds })
    })
    return false
  }
  if (!targetUnreachable(error)) {
    log.warn(opts.message ?? `${scope}: round failed`, { target, ...fields, error })
    return false
  }
  noteStanding(outages, keyOf(scope, target), opts.now ?? Date.now(), error, (known, at) => {
    if (!known) log.info(`${scope}: a target is not reachable, its rounds wait for it`, { target, ...fields, error })
    else log.info(`${scope}: a target is still not reachable, its rounds wait for it`, { target, ...fields, error, waitedS: Math.round((at - known.since) / 1000), rounds: known.rounds })
  })
  return true
}

/** `<scope>` → this machine's own fault that fails every round of that scope, whatever the target. */
const localFaults = new Map<string, Outage>()

/**
 * A round of `scope` failed on this machine, not on its target (the search copy's export: this
 * machine's export worker could not read the docs). One fault for the scope: a warn when it
 * starts, then once an hour, until noteLocalFaultEnded; no target is blamed (`fields` may name the
 * one whose read failed, for a fault of that target's reads only).
 */
export function noteLocalFault(log: RoundLog, scope: string, error: string, opts: { now?: number; message?: string; fields?: Record<string, unknown> } = {}): void {
  noteStanding(localFaults, scope, opts.now ?? Date.now(), error, (known, at) => {
    const message = opts.message ?? `${scope}: this machine cannot run its rounds, they wait for it`
    if (!known) log.warn(message, { ...opts.fields, error })
    else log.warn(message, { ...opts.fields, error, still: true, waitedS: Math.round((at - known.since) / 1000), rounds: known.rounds })
  })
}

/** When the fault of `scope` noted by noteLocalFault began; null when none stands. */
export function localFaultSince(scope: string): number | null {
  return localFaults.get(scope)?.since ?? null
}

/** The part of a round of `scope` that failed on this machine worked: a fault noted before ends, with one info line. */
export function noteLocalFaultEnded(log: RoundLog, scope: string, opts: { now?: number } = {}): void {
  const known = localFaults.get(scope)
  if (!known) return
  localFaults.delete(scope)
  log.info(`${scope}: this machine runs its rounds again`, { waitedS: Math.round(((opts.now ?? Date.now()) - known.since) / 1000), rounds: known.rounds, error: known.error })
}

/** A standing state (an outage, a refusal) met again: `say` runs when it starts and once an hour after. */
function noteStanding(map: Map<string, Outage>, key: string, at: number, error: string, say: (known: Outage | null, at: number) => void): void {
  const known = map.get(key)
  if (!known) {
    map.set(key, { since: at, error, rounds: 1, noted: at })
    say(null, at)
    return
  }
  known.rounds++
  if (at - known.noted >= OUTAGE_RENOTE_MS) {
    known.noted = at
    say(known, at)
  }
}

/**
 * A round of `scope` wrote to `target` (a step that stores, answered ok): a disk-full state
 * any round noted there ends, with one info line and the gauge at 0. Every round driver that
 * reports failures calls it on a taken write (the class guard in tests/core/replication/disk-full.test.ts).
 * Name the target as every round does ('companion', `host:<hostKey>`): one gauge per box.
 */
export function noteWriteTaken(log: RoundLog, scope: string, target: string, opts: { now?: number } = {}): void {
  const full = diskFull.get(target)
  if (full) {
    diskFull.delete(target)
    log.info(`${scope}: a target's disk takes files again`, {
      target, waitedS: Math.round(((opts.now ?? Date.now()) - full.since) / 1000), rounds: full.rounds,
    })
    reportDiskFull(target)
  } else if (!diskGauged.has(target)) {
    // A restart forgot the state: its first write says the disk has room, so an alarm from before clears.
    reportDiskFull(target)
  }
}

/** A round of `scope` reached `target` (it answered): an outage or a no-answer state noted before ends, with one info line each. */
export function noteRoundReached(log: RoundLog, scope: string, target: string, opts: { now?: number } = {}): void {
  const key = keyOf(scope, target)
  const slow = noAnswers.get(key)
  if (slow) {
    noAnswers.delete(key)
    log.info(`${scope}: a target answers in time again`, {
      target, waitedS: Math.round(((opts.now ?? Date.now()) - slow.since) / 1000), rounds: slow.rounds, error: slow.error,
    })
  }
  const known = outages.get(key)
  if (!known) return
  outages.delete(key)
  log.info(`${scope}: a target is reachable again`, {
    target, waitedS: Math.round(((opts.now ?? Date.now()) - known.since) / 1000), rounds: known.rounds, error: known.error,
  })
}

/**
 * `target` holds `kind`'s current manifest (its round was taken, or it already held it:
 * a memo or digest `unchanged`, never a refusal the leader holds back): a refusal noted
 * for that kind ends, with one info line.
 */
export function noteRefusalEnded(log: RoundLog, scope: string, target: string, kind: string, opts: { now?: number } = {}): void {
  const key = refusalKeyOf(scope, target, kind)
  const refused = refusals.get(key)
  if (!refused) return
  refusals.delete(key)
  log.info(`${scope}: a target took a manifest it had refused`, {
    target, kind, waitedS: Math.round(((opts.now ?? Date.now()) - refused.since) / 1000), rounds: refused.rounds,
  })
}

/** The target itself answered this post (a gateway's 502/503/504 is not the target). */
export function answered(r: { ok: boolean; status?: number }): boolean {
  return r.ok || (r.status !== undefined && r.status !== 502 && r.status !== 503 && r.status !== 504)
}

/**
 * `target` with its post watched: any answer of the target (a reply, or an HTTP
 * status other than a proxy's 502/503/504 for it) ends the outage `scope` noted on it. Only an answer proves the target
 * is back; a round can end `unchanged` from the leader's memo without asking it.
 */
export function answeredBy<T extends { id: string; post(payload: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<{ ok: boolean; status?: number }> }>(
  log: RoundLog, scope: string, target: T,
): T {
  return {
    ...target,
    post: async (payload: Record<string, unknown>, opts?: { timeoutMs?: number }) => {
      const r = await target.post(payload, opts)
      if (answered(r)) noteRoundReached(log, scope, target.id)
      return r
    },
  }
}

/** Tests only. */
export function _resetRoundOutagesForTesting(): void {
  outages.clear()
  localFaults.clear()
  noAnswers.clear()
  noAnswerWarnedAt.clear()
  refusals.clear()
  diskFull.clear()
  diskGauged.clear()
}
