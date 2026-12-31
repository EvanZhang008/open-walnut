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
 * at first, gently after the first slow-down); past twice the allowance it halves.
 *
 * The queue is one, so it holds up the links together: the pace slows only when at least half of the
 * links looked at are held up (queued, silent or down), and grows as soon as more than half answered
 * quietly, waiting for no other. A few links slow on their own are their hosts' trouble (a machine at
 * full CPU, one asleep or restarting). Half and not all: with two links nothing says whose trouble it
 * is, and the upload yields. A link as quick as a LAN's (LAN_QUIET_MS) says nothing of the uplink past
 * the router, so it has no say beside others (which leaves one troubled far host among them the only
 * say). 2026-12-31: with dozens of hosts linked, any one of them late halved the pace of every upload,
 * to 8 KB/s; a copy of 200 KB took 100 s, held its place all that time, and the small copies behind it
 * were refused (429).
 *
 * A look waits only for the links that answered in this upload (before any did, for every link up): one
 * that never answers never holds it open. A link that answered and then goes silent or down counts as
 * held up for LOST_LOOKS_MAX looks; one dialling again keeps the upload paced for up to DOWN_LOOKS_MAX
 * looks (the upload's queue may be why it dropped, and its reconnect needs the room). A look half of
 * the links have not answered within `lateFactor` times (the middle one of their quiet round trips plus
 * the allowance) slows down at once, before the answers come. With no host link up there is nothing to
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
  /** Slow-down per look that found half of the links or more with their frames queued over twice the allowance, or lost. */
  backoffFactor: number
  /** A look half of the links have not answered within this many times (their middle quiet round trip + allowance) slows down before the answers. */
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

/** A quiet round trip under this is a host on this Mac's own network: most likely its frames never cross the uplink. */
export const LAN_QUIET_MS = 10

/** The slice one write hands to ssh's stdin: the pacer's unit. */
export const UPLOAD_SLICE_BYTES = 16 * 1024

/** Links a slow-down names in the log. */
const NAMED_MAX = 5

interface KnownLink {
  /** Its last QUIET_WINDOW_LOOKS round trips, and the quickest of them. */
  recent: number[]
  quietMs: number
  /** Looks in a row it has been silent or down. */
  lost: number
  /** The latest look whose ping it answered, and the look its last loss was counted at. */
  answeredLook: number
  lostLook: number
}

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
  /** The links that answered in this upload, so the ones whose loss counts. */
  const known = new Map<string, KnownLink>()
  let lookNo = 0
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

  /** An answer to the ping of look `asked`. The quickest recent one is the link's quiet round trip (a path that got slower for good is the new quiet, not queue). */
  const noteAnswer = (link: string, ms: number, asked: number): KnownLink => {
    const k = known.get(link) ?? { recent: [], quietMs: ms, lost: 0, answeredLook: asked, lostLook: -1 }
    k.recent.push(ms)
    if (k.recent.length > QUIET_WINDOW_LOOKS) k.recent.shift()
    k.quietMs = Math.min(...k.recent)
    k.lost = 0
    k.answeredLook = Math.max(k.answeredLook, asked)
    known.set(link, k)
    return k
  }
  /**
   * No answer to the ping of look `asked`: true while the link counts as held up. Silent for long is a
   * stuck host, down for long is dialling for good: neither is this upload's queue. Pings overlap (a
   * silent one runs seconds past its look) and fail together when a socket closes: one loss a look, and
   * none from before the link's last answer.
   */
  const noteLost = (link: string, got: 'silent' | 'down', asked: number): boolean => {
    const k = known.get(link)
    if (!k) return false
    if (asked > k.answeredLook && k.lostLook !== lookNo) {
      k.lost++
      k.lostLook = lookNo
      if (k.lost > (got === 'silent' ? LOST_LOOKS_MAX : DOWN_LOOKS_MAX)) { known.delete(link); return false }
    }
    return k.lost <= LOST_LOOKS_MAX
  }

  const look = async (): Promise<void> => {
    const asked = ++lookNo
    let seen: ReadonlyMap<string, LinkLook>
    try { seen = opts.probe() } catch { seen = new Map() }
    // A link gone from the pool (its host removed) has nothing left to protect.
    for (const link of [...known.keys()]) if (!seen.has(link)) known.delete(link)
    const firstAnswers = known.size === 0
    const waiting = new Map<string, Promise<LinkAnswer>>()
    /** The links with a say at this look, and what each showed so far (null: not answered yet; 'between': queued between once and twice the allowance). */
    const say = new Map<string, 'quick' | 'between' | 'held up' | null>()
    let present = false
    for (const [link, got] of seen) {
      if (got === 'held') { present = true; continue }
      if (got === 'down') {
        if (noteLost(link, 'down', asked)) say.set(link, 'held up')
        // Dialling again: it needs the room, kept paced for it.
        if (known.has(link)) present = true
        continue
      }
      present = true
      // The look waits for the links that answered in this upload (before any did, for every link up).
      if (firstAnswers || known.has(link)) { waiting.set(link, got); say.set(link, null) }
      // Recorded when it comes: a link that answers is weighed from the next look on.
      else void got.then((v) => { if (!stopped && typeof v === 'number') noteAnswer(link, v, asked) }, () => {})
    }
    const onLan = (link: string) => (known.get(link)?.quietMs ?? Infinity) < LAN_QUIET_MS
    if ([...say.keys()].some((link) => !onLan(link))) for (const link of [...say.keys()]) if (onLan(link)) say.delete(link)
    const those = (...what: unknown[]) => [...say].filter(([, v]) => what.includes(v)).map(([link]) => link)
    const mostQuick = () => 2 * those('quick').length > say.size
    const halfHeldUp = (held: string[]) => held.length > 0 && 2 * held.length >= say.size
    const slowFor = (held: string[], what: string) => slowDown(`${held.length} of ${say.size} host links ${what}: ${held.slice(0, NAMED_MAX).join(', ')}`)
    const quietTrips = [...say.keys()].flatMap((link) => known.get(link)?.quietMs ?? []).sort((a, b) => a - b)
    let late = false
    await new Promise<void>((resolve) => {
      // Before any answer there is no round trip to be late against (a far link may take seconds).
      const lateTimer = quietTrips.length > 0 ? setTimeout(() => {
        const held = those('held up', null)
        if (stopped || rate === null || !halfHeldUp(held)) return
        late = true
        slowFor(held, 'are late')
      }, rules.lateFactor * (quietTrips[Math.floor(quietTrips.length / 2)] + rules.allowanceMinMs)) : null
      ;(lateTimer as { unref?: () => void } | null)?.unref?.()
      const settle = () => { if (lateTimer) clearTimeout(lateTimer); resolve() }
      const all = [...waiting].map(async ([link, p]) => {
        const got = await p.catch((): LinkAnswer => 'down')
        if (stopped) return
        // An answer after the look was settled still counts for its link.
        let shows: 'quick' | 'between' | 'held up' | undefined
        if (typeof got === 'number') {
          const q = noteAnswer(link, got, asked).quietMs
          const over = (got - q) / Math.max(rules.allowanceMinMs, q)
          shows = over > 2 ? 'held up' : over > 1 ? 'between' : 'quick'
        } else if (noteLost(link, got, asked)) shows = 'held up'
        if (!say.has(link)) return
        if (shows) say.set(link, shows)
        else say.delete(link)
        if (mostQuick() || halfHeldUp(those('held up'))) settle()
      })
      void Promise.all(all).then(settle)
    })
    if (stopped) return
    // No host link to yield to (none in the pool, none up, none lost in this upload).
    if (!present) { set(null, 'no host link is up'); return }
    // Unpaced until now: a link came up, start low again.
    if (rate === null) { set(rules.startBytesPerSec, 'a host link is up'); return }
    // A late look already slowed down for this queue.
    if (late) return
    const held = those('held up')
    if (mostQuick()) set(rate * (slowed ? rules.growFactor : rules.rampFactor), 'the host links are quiet')
    else if (halfHeldUp(held)) slowFor(held, 'are held up')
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
