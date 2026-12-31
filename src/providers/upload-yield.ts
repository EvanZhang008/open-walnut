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
 * The queue is one, so it holds up the links together: the pace slows only when more than half of the
 * links looked at are held up (queued, silent or down), and grows as soon as more than half answered
 * quietly, waiting for no other. A few links slow on their own are their hosts' trouble (a machine at
 * full CPU, one asleep or restarting). At exactly half (one of two) one clear answer decides: it came
 * through the same queue within allowanceMinMs, so the uplink has room and the slow host keeps to its own
 * pace (below). With none the upload yields. A far link's quiet answer is not clear by itself: its
 * allowance is its own long round trip, more than a near link's frames may wait. A link as quick as a LAN's (LAN_QUIET_MS) says nothing of the uplink past
 * the router, so it has no say beside others (which leaves one troubled far host among them the only
 * say). 2026-12-31: with dozens of hosts linked, any one of them late halved the pace of every upload,
 * to 8 KB/s; a copy of 200 KB took 100 s, held its place all that time, and the small copies behind it
 * were refused (429).
 *
 * A look waits only for the links that answered in this upload (before any did, for every link up): one
 * that never answers never holds it open. A link that answered and then goes silent or down counts as
 * held up for LOST_LOOKS_MAX looks; one dialling again keeps the upload paced for up to DOWN_LOOKS_MAX
 * looks (the upload's queue may be why it dropped, and its reconnect needs the room). A host that is
 * usually at full CPU (`busy`: a test pod) has no say beside others, as one on the LAN.
 *
 * What the uplink carried while the links were quiet, it can carry: the pace goes no lower than a quarter
 * of that, at most PROVEN_FLOOR_MAX_BYTES_PER_SEC. An uplink that got weaker holds up every link, not most
 * of them: DOUBT_LOOKS such looks in a row halve what counts as carried, and every link lost at once forgets it.
 * 2026-12-31: links stayed late for minutes while the uplink had room, and at 8 KB/s a copy of 1 MB took two
 * minutes. A look more than half of
 * the links have not answered within `lateFactor` times (the middle one of their quiet round trips plus
 * the allowance) slows down at once, before the answers come. With no host link up there is nothing to
 * yield to and the bytes go unpaced, as before.
 *
 * Every SSH upload of this process shares one controller and one pacer (sharedUploadYield): two
 * uploads at once split one pace instead of each ramping into the same queue.
 *
 * A path that is narrow only at one host (a weak Wi-Fi there) is no say of that shared pace, and still an
 * upload would fill it and hold up that host's own frames. So an upload also passes a pace of the host it
 * goes to (forLink), which follows that host's link alone by the same rules. A `busy` host has none: it
 * answers late by itself, which says nothing of its path.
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
  /** Slow-down per look that found most of the links (or half, and no clear answer) with their frames queued over twice the allowance, or lost. */
  backoffFactor: number
  /** A look most of the links have not answered within this many times (their middle quiet round trip + allowance) slows down before the answers. */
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

/** The most the first upload to a host starts at, while others go faster: about two looks of it may queue on a narrow path. */
export const HOST_START_MAX_BYTES_PER_SEC = 256 * 1024

/** A host's pace was used when one part in this many of it was sent: a far link with two slices in flight sends less than its pace. */
const USED_SHARE = 8

/** The most that what the uplink carried raises the lowest pace to: a file of 1 MB still goes in seconds. */
export const PROVEN_FLOOR_MAX_BYTES_PER_SEC = 256 * 1024
/** What the uplink carried counts for the uploads that start within this long after it (a sleep between counts). */
export const PROVEN_KEEP_MS = 10 * 60_000
/** Looks in a row that speak against what a path carried before it counts for half. */
export const DOUBT_LOOKS = 5
/** A frame that waited this long on one host's link speaks of its path; less is what a busy host does by itself. */
export const DEEP_QUEUE_MS = 5_000
/** The most that went a second while the links were quiet, and when: kept over the uploads of one process. */
export interface ProvenUplink { bytesPerSec: number; at: number }

/** The slice one write hands to ssh's stdin: the pacer's unit. */
export const UPLOAD_SLICE_BYTES = 16 * 1024

/** Links a slow-down names in the log. */
const NAMED_MAX = 5

/** What a link showed at a look: 'between' is queued between once and twice the allowance. */
type Shows = 'quick' | 'between' | 'held up'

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

/** The pace of one host an upload went to. */
interface HostPace {
  /** Null: nothing to protect there (its link is down and never answered, or is down for good). */
  rate: number | null
  pacer: UploadPacer
  slowed: boolean
  answered: boolean
  /** Looks in a row its link was down. */
  downLooks: number
  /** The latest look it answered quickly, when, and what had gone to it by then. */
  quickLook: number
  quickAt: number
  sentAtQuick: number
  /** The look its pace last slowed at. */
  slowedLook: number
  /** The most that went to it a second while its link was quiet, until that link drops. */
  provenBytesPerSec: number
  /** Looks in a row its frames waited DEEP_QUEUE_MS or were lost. */
  doubts: number
  /** For the log: how many times it slowed, and its lowest pace. */
  slowDowns: number
  lowest: number
}

export interface UploadYield {
  /** Shared by every connection of the uploads using it: their bytes together keep the pace. */
  readonly pacer: UploadPacer
  /** The pace now in bytes per second, or null: unpaced (no host link). */
  readonly rate: number | null
  /** What an upload to the host of this link writes against: its bytes pass that host's own pace, then the shared one. */
  forLink(link: string): { readonly pacer: UploadPacer; readonly rate: number | null }
  /** Resolves once the first look answered (or the upload stopped). Tests. */
  readonly firstLook: Promise<void>
  stop(): void
}

export interface UploadYieldOptions {
  probe: LinkProbe
  rules?: Partial<YieldRules>
  /** What the uplink carried in the uploads before this one; this one goes on with it. */
  uplink?: ProvenUplink
  /** A link whose host is usually at full CPU: late by itself, so with no say beside others. */
  busy?: (link: string) => boolean
  /** Each change of pace, for the log. */
  onChange?: (change: { from: number | null; to: number | null; why: string }) => void
  /** Once, at the end, when any host's own pace slowed: how many times, and how low it went. */
  onSlowHosts?: (hosts: Record<string, { slowDowns: number; lowestBytesPerSec: number }>) => void
}

export function startUploadYield(opts: UploadYieldOptions): UploadYield {
  const rules: YieldRules = { ...YIELD_RULES, ...opts.rules }
  const limitsOf = (rate: number) => ({ bytesPerSec: rate, burstBytes: Math.max(UPLOAD_SLICE_BYTES, Math.round(rate * rules.burstMs / 1000)) })
  // Paced from the first byte: until the first look answers, nothing says the uplink has room.
  const uplink: ProvenUplink = opts.uplink ?? { bytesPerSec: 0, at: 0 }
  if (Math.abs(Date.now() - uplink.at) > PROVEN_KEEP_MS) uplink.bytesPerSec = 0
  const floorFrom = (proven: number) => Math.min(PROVEN_FLOOR_MAX_BYTES_PER_SEC, proven / 4)
  /** Half of what counts, from the most the lowest pace uses. */
  const doubted = (proven: number) => Math.min(proven, 4 * PROVEN_FLOOR_MAX_BYTES_PER_SEC) / 2
  /** Looks in a row at which every link with a say was held up. */
  let doubts = 0
  const provenFloor = () => floorFrom(uplink.bytesPerSec)
  let rate: number | null = Math.round(Math.max(rules.startBytesPerSec, provenFloor()))
  const pacer = createUploadPacer(limitsOf(rate))
  let stopped = false
  let slowed = false
  /** The links that answered in this upload, so the ones whose loss counts. */
  const known = new Map<string, KnownLink>()
  let lookNo = 0
  let wake: (() => void) | null = null

  const clamp = (n: number) => Math.round(Math.min(rules.maxBytesPerSec, Math.max(rules.floorBytesPerSec, n)))
  const set = (next: number | null, why: string) => {
    const to = next === null ? null : clamp(Math.max(next, provenFloor()))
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

  const hosts = new Map<string, HostPace>()
  const setHost = (h: HostPace, next: number | null) => {
    const to = next === null ? null : clamp(Math.max(next, floorFrom(h.provenBytesPerSec)))
    if (to === h.rate) return
    h.rate = to
    h.pacer.setLimits(to === null ? null : limitsOf(to))
  }
  /** What one link showed at look `asked`, for the pace of its host alone. */
  const hostSaw = (link: string, shows: Shows, asked: number, deep = true) => {
    const h = hosts.get(link)
    if (!h) return
    h.answered = true
    // Pings overlap: one lost before a later one was answered quickly tells of a queue that is gone.
    if (h.rate === null || asked < h.quickLook) return
    if (shows === 'held up') {
      // Several pings of one queue can fail at once: it slows once a look.
      if (h.slowedLook === lookNo) return
      h.slowedLook = lookNo
      h.slowed = true
      h.slowDowns++
      h.doubts = deep ? h.doubts + 1 : 0
      if (h.doubts >= DOUBT_LOOKS) { h.doubts = 0; h.provenBytesPerSec = doubted(h.provenBytesPerSec) }
      setHost(h, h.rate * rules.backoffFactor)
      h.lowest = Math.min(h.lowest, h.rate)
      return
    }
    if (shows !== 'quick') return
    // It grows only when its pace was used: a quiet link that got little says nothing of what its path takes.
    const used = h.pacer.queuedBytes > 0 || (h.pacer.sentBytes - h.sentAtQuick) * 1000 >= h.rate * (Date.now() - h.quickAt) / USED_SHARE
    h.quickLook = asked
    h.quickAt = Date.now()
    h.sentAtQuick = h.pacer.sentBytes
    h.doubts = 0
    h.provenBytesPerSec = Math.max(h.provenBytesPerSec, h.pacer.recentBytesPerSec())
    if (used) setHost(h, h.rate * (h.slowed ? rules.growFactor : rules.rampFactor))
  }
  /** At each look: a host dialling again keeps its slow pace, one down for good or never up has none, one up again starts low. */
  const hostsUpOrDown = (seen: ReadonlyMap<string, LinkLook>) => {
    for (const [link, h] of hosts) {
      const down = (seen.get(link) ?? 'down') === 'down'
      h.downLooks = down ? h.downLooks + 1 : 0
      if (down) h.provenBytesPerSec = 0
      if (down && (!h.answered || h.downLooks > DOWN_LOOKS_MAX)) setHost(h, null)
      else if (!down && h.rate === null) setHost(h, rules.startBytesPerSec)
    }
  }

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
    hostsUpOrDown(seen)
    const firstAnswers = known.size === 0
    const waiting = new Map<string, Promise<LinkAnswer>>()
    /** The links with a say at this look, and what each showed so far (null: not answered yet). */
    const say = new Map<string, Shows | null>()
    let present = false
    for (const [link, got] of seen) {
      if (got === 'held') { present = true; continue }
      if (got === 'down') {
        if (noteLost(link, 'down', asked)) { say.set(link, 'held up'); hostSaw(link, 'held up', asked) }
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
    const noSay = (link: string) => onLan(link) || opts.busy?.(link) === true
    if ([...say.keys()].some((link) => !noSay(link))) for (const link of [...say.keys()]) if (noSay(link)) say.delete(link)
    const voters = [...say.keys()]
    const lost = new Set(voters.filter((link) => seen.get(link) === 'down'))
    const slowOnes = new Set(lost)
    const those = (...what: unknown[]) => [...say].filter(([, v]) => what.includes(v)).map(([link]) => link)
    /** The links whose answer waited no longer than the shortest allowance: the queue all share is no longer than that. */
    const clear = new Set<string>()
    const oneClear = () => [...clear].some((link) => say.has(link))
    const most = (links: string[]) => 2 * links.length > say.size
    const half = (links: string[]) => links.length > 0 && 2 * links.length === say.size
    const hasRoom = () => { const quick = those('quick'); return most(quick) || (half(quick) && oneClear()) }
    const isFull = (held: string[]) => most(held) || (half(held) && !oneClear())
    const slowFor = (held: string[], what: string) => slowDown(`${held.length} of ${say.size} host links ${what}: ${held.slice(0, NAMED_MAX).join(', ')}`)
    const quietTrips = [...say.keys()].flatMap((link) => known.get(link)?.quietMs ?? []).sort((a, b) => a - b)
    let late = false
    await new Promise<void>((resolve) => {
      // Before any answer there is no round trip to be late against (a far link may take seconds).
      const lateTimer = quietTrips.length > 0 ? setTimeout(() => {
        const held = those('held up', null)
        if (stopped || rate === null || !isFull(held)) return
        late = true
        slowFor(held, 'are late')
      }, rules.lateFactor * (quietTrips[Math.floor(quietTrips.length / 2)] + rules.allowanceMinMs)) : null
      ;(lateTimer as { unref?: () => void } | null)?.unref?.()
      const settle = () => { if (lateTimer) clearTimeout(lateTimer); resolve() }
      const all = [...waiting].map(async ([link, p]) => {
        const got = await p.catch((): LinkAnswer => 'down')
        if (stopped) return
        // An answer after the look was settled still counts for its link.
        let shows: Shows | undefined
        let deep = true
        if (typeof got === 'number') {
          const q = noteAnswer(link, got, asked).quietMs
          const over = (got - q) / Math.max(rules.allowanceMinMs, q)
          deep = got - q >= DEEP_QUEUE_MS
          if (got - q <= rules.allowanceMinMs) clear.add(link)
          shows = over > 2 ? 'held up' : over > 1 ? 'between' : 'quick'
        } else {
          lost.add(link)
          if (noteLost(link, got, asked)) shows = 'held up'
        }
        if (shows === 'held up') slowOnes.add(link)
        if (shows) hostSaw(link, shows, asked, deep)
        if (!say.has(link)) return
        if (shows) say.set(link, shows)
        else say.delete(link)
        // At half held up, the links still to answer may show that the uplink has room.
        if (hasRoom() || most(those('held up'))) settle()
      })
      void Promise.all(all).then(() => {
        // Every link lost at once: another uplink most likely, which has shown nothing yet.
        if (voters.length > 0 && voters.every((link) => lost.has(link))) uplink.bytesPerSec = 0
        doubts = voters.length > 0 && voters.every((link) => slowOnes.has(link) || lost.has(link)) ? doubts + 1 : 0
        if (doubts >= DOUBT_LOOKS) { doubts = 0; uplink.bytesPerSec = doubted(uplink.bytesPerSec) }
        settle()
      })
    })
    if (stopped) return
    // No host link to yield to (none in the pool, none up, none lost in this upload).
    if (!present) { uplink.bytesPerSec = 0; set(null, 'no host link is up'); return }
    // Unpaced until now: a link came up, start low again.
    if (rate === null) { set(rules.startBytesPerSec, 'a host link is up'); return }
    // A late look already slowed down for this queue.
    if (late) return
    const held = those('held up')
    if (hasRoom()) {
      const went = pacer.recentBytesPerSec()
      if (went * 2 >= uplink.bytesPerSec) uplink.at = Date.now()
      uplink.bytesPerSec = Math.max(uplink.bytesPerSec, went)
    }
    if (hasRoom()) set(rate * (slowed ? rules.growFactor : rules.rampFactor), 'the host links are quiet')
    else if (isFull(held)) slowFor(held, 'are held up')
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
    forLink(link) {
      if (opts.busy?.(link)) return { pacer, get rate() { return rate } }
      let h = hosts.get(link)
      if (!h) {
        // Nothing is known of the path to this host yet: it starts at the uploads' pace, at most HOST_START_MAX_BYTES_PER_SEC.
        const start = rate === null ? null : Math.min(rate, HOST_START_MAX_BYTES_PER_SEC)
        h = {
          rate: start, pacer: createUploadPacer(start === null ? { bytesPerSec: null } : limitsOf(start)), slowed: false,
          answered: known.has(link), downLooks: 0, quickLook: 0, quickAt: Date.now(), sentAtQuick: 0, slowedLook: 0, provenBytesPerSec: 0, doubts: 0, slowDowns: 0, lowest: Infinity,
        }
        hosts.set(link, h)
      }
      const mine = h
      const both: UploadPacer = Object.create(mine.pacer, {
        take: { value: async (bytes: number, first?: boolean) => { await mine.pacer.take(bytes, first); await pacer.take(bytes, first) } },
      })
      return { pacer: both, get rate() { return mine.rate === null ? rate : rate === null ? mine.rate : Math.min(rate, mine.rate) } }
    },
    firstLook,
    stop() {
      if (stopped) return
      stopped = true
      wake?.()
      for (const h of hosts.values()) h.pacer.drop('the upload ended')
      pacer.drop('the upload ended')
      const slow = [...hosts].filter(([, h]) => h.slowDowns > 0)
      if (slow.length > 0) opts.onSlowHosts?.(Object.fromEntries(slow.map(([link, h]) => [link, { slowDowns: h.slowDowns, lowestBytesPerSec: h.lowest }])))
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
