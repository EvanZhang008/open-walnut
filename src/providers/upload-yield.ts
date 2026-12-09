/**
 * An SSH upload (a host's Walnut server update, a host server install, a plugin's files) yields
 * this Mac's uplink to the host links, whose frames share it.
 *
 * 2026-12-09: after a wake on a weak network, a background update sent a 36 MB delta, then the
 * whole 88 MB file, each as one unpaced SSH stream. Each ran into its 3 minute timeout, and while
 * they ran the link to the same machine carried nothing this Mac sent: its sockets were silent for
 * 120 to 135 s, every stream open failed, messages waited 7 to 9 minutes. An upload on a
 * connection of its own costs no session if a relay cuts it (ssh-upload-budget.ts), but its bytes
 * still fill the one uplink queue every connection leaves through.
 *
 * So the upload's bytes go through a pacer whose rate follows the links' own round trip, the way a
 * background transfer protocol yields (delay based, like LEDBAT): every `intervalMs` each host link
 * is pinged; its quickest of its last QUIET_WINDOW_LOOKS answers is its quiet round trip, and what a ping
 * takes beyond that is queue. While the queue stays under the allowance the pace grows (doubling
 * at first, gently after the first slow-down); past twice the allowance it halves. A look waits
 * only for the links that answered in this upload (before any did, for every link up): one that
 * never answers never holds it open. A link that answered and then goes silent or down halves the
 * pace for LOST_LOOKS_MAX looks; one dialling again keeps the upload paced for up to DOWN_LOOKS_MAX
 * looks (the upload's queue may be why it dropped, and its reconnect needs the room). A look that
 * has not answered within `lateFactor` times (the slowest waited link's quiet round trip plus the
 * allowance) slows down at once, before its answer comes. With no host link up there is nothing to
 * yield to and the bytes go unpaced, as before.
 *
 * Every SSH upload of this process shares one controller and one pacer (sharedUploadYield): two
 * uploads at once split one pace instead of each ramping into the same queue.
 *
 * Pure policy and a small loop: the links are looked at through `probe`, the clock through timers
 * (fake in tests: tests/providers/upload-yield.test.ts drives it against a model of one uplink).
 */
import { createUploadPacer, type UploadPacer } from '../lib/upload-pacer.js'

/** What a ping on one link came back with: its round trip in ms, 'silent' (no answer by its deadline), or 'down' (refused at once: closing). */
export type LinkAnswer = number | 'silent' | 'down'
/**
 * One link at a look: 'down' (not connected), 'held' (in a state whose answers say nothing of the
 * uplink: its sessions moving, its socket being swapped), or the answer of the ping sent now.
 */
export type LinkLook = 'down' | 'held' | Promise<LinkAnswer>
/** One look at every host link of this process, each pinged at once. Empty: no host connection at all. */
export type LinkProbe = () => ReadonlyMap<string, LinkLook>

export interface YieldRules {
  /** The pace when a host link is first seen. Low: a weak uplink must not fill in the first look. */
  startBytesPerSec: number
  /** The lowest pace: a 256 KB chunk still goes within its connection's deadline. */
  floorBytesPerSec: number
  maxBytesPerSec: number
  /** Pause between one look's answer and the next look. */
  intervalMs: number
  /** The queue a link's frames may wait behind: at least this, or the link's quiet round trip when longer. */
  allowanceMinMs: number
  /** Growth per quiet look before the first slow-down, and after it. */
  rampFactor: number
  growFactor: number
  /** Slow-down per look that found a link's frames queued over twice the allowance, or a link lost. */
  backoffFactor: number
  /** A look not answered within this many times (slowest quiet round trip + allowance) slows down before its answer. */
  lateFactor: number
  /** The burst the pacer allows: this many ms of the pace. */
  burstMs: number
}

export const YIELD_RULES: YieldRules = {
  startBytesPerSec: 16 * 1024,
  floorBytesPerSec: 8 * 1024,
  maxBytesPerSec: 64 * 1024 * 1024,
  intervalMs: 2_000,
  allowanceMinMs: 400,
  rampFactor: 2,
  growFactor: 1.15,
  backoffFactor: 0.5,
  lateFactor: 2,
  burstMs: 250,
}

/** Looks in a row a link that answered earlier may stay silent or down and still slow the upload. */
export const LOST_LOOKS_MAX = 5
/** Looks in a row a link that answered earlier may stay down (dialling again) and still keep the upload paced. */
export const DOWN_LOOKS_MAX = 30
/** A link's quiet round trip is the quickest of this many of its last answers (about two minutes of looks). */
export const QUIET_WINDOW_LOOKS = 60

/** The slice one write hands to ssh's stdin: the pacer's unit. */
export const UPLOAD_SLICE_BYTES = 16 * 1024

export interface UploadYield {
  /** Shared by every connection of the uploads using it: their bytes together keep the pace. */
  readonly pacer: UploadPacer
  /** The pace now in bytes per second, or null: unpaced (no host link). */
  readonly rate: number | null
  /** Resolves once the first look answered (or the upload stopped). Tests. */
  readonly firstLook: Promise<void>
  stop(): void
}

export interface UploadYieldOptions {
  probe: LinkProbe
  rules?: Partial<YieldRules>
  /** Each change of pace, for the log. */
  onChange?: (change: { from: number | null; to: number | null; why: string }) => void
}

export function startUploadYield(opts: UploadYieldOptions): UploadYield {
  const rules: YieldRules = { ...YIELD_RULES, ...opts.rules }
  const limitsOf = (rate: number) => ({ bytesPerSec: rate, burstBytes: Math.max(UPLOAD_SLICE_BYTES, Math.round(rate * rules.burstMs / 1000)) })
  // Paced from the first byte: until the first look answers, nothing says the uplink has room.
  let rate: number | null = rules.startBytesPerSec
  const pacer = createUploadPacer(limitsOf(rate))
  let stopped = false
  let slowed = false
  /** Each link's quickest round trip in this upload: the ones that answered, so the ones whose loss counts. */
  const quiet = new Map<string, number>()
  /** Looks in a row each answered link has been silent or down. */
  const lost = new Map<string, number>()
  let wake: (() => void) | null = null

  const set = (next: number | null, why: string) => {
    const to = next === null ? null : Math.round(Math.min(rules.maxBytesPerSec, Math.max(rules.floorBytesPerSec, next)))
    if (to === rate) return
    const from = rate
    rate = to
    pacer.setLimits(to === null ? null : limitsOf(to))
    opts.onChange?.({ from, to, why })
  }
  const slowDown = (why: string) => { slowed = true; set((rate ?? rules.startBytesPerSec) * rules.backoffFactor, why) }
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(() => { wake = null; resolve() }, ms)
    ;(t as { unref?: () => void }).unref?.()
    wake = () => { clearTimeout(t); wake = null; resolve() }
  })

  let firstDone: () => void = () => {}
  const firstLook = new Promise<void>((resolve) => { firstDone = resolve })

  /** Each link's last QUIET_WINDOW_LOOKS answers. */
  const recent = new Map<string, number[]>()
  /** A link's quiet round trip: the quickest of its recent answers (a path that got slower for good is the new quiet, not queue). */
  const noteQuiet = (link: string, ms: number) => {
    const seenMs = recent.get(link) ?? []
    seenMs.push(ms)
    if (seenMs.length > QUIET_WINDOW_LOOKS) seenMs.shift()
    recent.set(link, seenMs)
    quiet.set(link, Math.min(...seenMs))
  }
  const forget = (link: string) => { quiet.delete(link); lost.delete(link); recent.delete(link) }

  const look = async (): Promise<void> => {
    let seen: ReadonlyMap<string, LinkLook>
    try { seen = opts.probe() } catch { seen = new Map() }
    // A link gone from the pool (its host removed) has nothing left to protect.
    for (const link of [...quiet.keys()]) if (!seen.has(link)) forget(link)
    // The look waits for the links that answered in this upload (before any did, for every link
    // up): one that never answered, or answers only at its deadline, never holds it open or late.
    const firstAnswers = quiet.size === 0
    const waiting: Array<[string, Promise<LinkAnswer>]> = []
    let present = false
    for (const [link, got] of seen) {
      if (got === 'held') { present = true; continue }
      if (got === 'down') continue
      present = true
      if (firstAnswers || quiet.has(link)) waiting.push([link, got])
      // Recorded when it comes: a link that answers is weighed from the next look on.
      else void got.then((v) => { if (!stopped && typeof v === 'number') noteQuiet(link, v) }, () => {})
    }
    let slowest = -1
    for (const [link] of waiting) slowest = Math.max(slowest, quiet.get(link) ?? -1)
    let late = false
    // Late against the slowest waited link's quiet round trip: before any answer there is none (a far link may take seconds).
    const lateTimer = slowest >= 0 ? setTimeout(() => {
      late = true
      if (rate !== null) slowDown('a look at the host links is late')
    }, rules.lateFactor * (slowest + rules.allowanceMinMs)) : null
    ;(lateTimer as { unref?: () => void } | null)?.unref?.()
    let answers: Array<[string, LinkAnswer]>
    try {
      answers = await Promise.all(waiting.map(async ([link, p]): Promise<[string, LinkAnswer]> => [link, await p.catch((): LinkAnswer => 'down')]))
    } finally { if (lateTimer) clearTimeout(lateTimer) }
    if (stopped) return
    const states = new Map<string, LinkAnswer | 'down'>(answers)
    for (const [link, got] of seen) if (got === 'down' && quiet.has(link)) states.set(link, 'down')
    let answered = false
    let missing = false
    let worst = 0
    for (const [link, got] of states) {
      if (typeof got === 'number') {
        answered = true
        lost.delete(link)
        noteQuiet(link, got)
        const q = quiet.get(link)!
        worst = Math.max(worst, (got - q) / Math.max(rules.allowanceMinMs, q))
        continue
      }
      // Only a link that answered in this upload slows it: one silent or down before it is not its doing.
      if (!quiet.has(link)) continue
      const n = (lost.get(link) ?? 0) + 1
      lost.set(link, n)
      // Silent that long on a link that is up: a stuck host. Down that long: dialling for good. Not this upload's queue.
      if (n > (got === 'silent' ? LOST_LOOKS_MAX : DOWN_LOOKS_MAX)) { forget(link); continue }
      // A link dialling again needs the room: kept paced for it, slowed only for its first looks.
      present = true
      if (n <= LOST_LOOKS_MAX) missing = true
    }
    // No host link to yield to (none in the pool, none up, none lost in this upload).
    if (!present) { set(null, 'no host link is up'); return }
    // Unpaced until now: a link came up, start low again.
    if (rate === null) { set(rules.startBytesPerSec, 'a host link is up'); return }
    // A late look already slowed down for this queue.
    if (late) return
    if (missing) slowDown('a host link that answered went quiet')
    else if (worst > 2) slowDown('a host link\'s frames are queued')
    else if (answered && worst <= 1) set(rate * (slowed ? rules.growFactor : rules.rampFactor), 'the host links are quiet')
  }

  void (async () => {
    try {
      await look()
    } finally { firstDone() }
    while (!stopped) {
      await sleep(rules.intervalMs)
      if (stopped) return
      await look()
    }
  })()

  return {
    pacer,
    get rate() { return rate },
    firstLook,
    stop() {
      if (stopped) return
      stopped = true
      wake?.()
      pacer.drop('the upload ended')
    },
  }
}

let shared: { flow: UploadYield; users: number } | null = null

/**
 * The one controller every SSH upload of this process uses at a time: made by `make` for the first
 * upload, stopped when the last one releases it. `release` is idempotent.
 */
export function sharedUploadYield(make: () => UploadYield): { flow: UploadYield; release(): void } {
  if (!shared) shared = { flow: make(), users: 0 }
  const mine = shared
  mine.users++
  let released = false
  return {
    flow: mine.flow,
    release() {
      if (released) return
      released = true
      if (--mine.users > 0) return
      mine.flow.stop()
      if (shared === mine) shared = null
    },
  }
}
