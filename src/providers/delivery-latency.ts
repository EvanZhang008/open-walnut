/**
 * How long a delivered batch waited to reach its CLI: the number behind
 * `message delivered {deliveryMs}` and the send.delivery health alarms.
 *
 * Waits that are not the delivery path's are left out or counted apart
 * (each would otherwise read as a slow delivery and raise a false alarm):
 *
 *  - A line written earlier. A resend after a restart or an unanswered send
 *    (dedupe) that the daemon answers with the line's fate wrote nothing now:
 *    the line went in at its first write, which was measured then. Measuring
 *    it again from the row's enqueue time would count the whole gap. When the daemon
 *    says when it wrote the line (`writtenAt`), that is the wait; else the wait
 *    is unknown and nothing is counted.
 *  - Time this machine slept (sleep-ledger.ts), as far as any server of this
 *    Walnut saw it, and time no server ran at all (a restart, a deploy that
 *    stopped it in a dark wake and started the next one at the lid's opening,
 *    which would otherwise read as "slow to wake").
 *  - Time the machine spent in a dark wake (darkWakesOf): a closed laptop woken for a few
 *    seconds between two sleeps, throttled, with nobody at it.
 *  - Time the session's host link was down (host-link-ledger.ts): the rows wait
 *    for the host, which the host link's own alarm and banner report.
 *  - Time the row was held where no delivery could take it (its `heldSpans`,
 *    core/queue-held-spans.ts): parked while its task moved to another host,
 *    for a running turn's end, for start recovery or a Retry, or out of any
 *    queue during a move. 2026-11-12: a message held 1 h 55 min while a move to
 *    clouddev was cut short by four deploys read 6,926 s "slow to wake".
 *  - A resumed CLI's start on this machine while it was short of memory
 *    (resumeMachineShare): the process waited on paging, which no Walnut code
 *    path can make faster. It is counted under the machine's own
 *    metric, as the event loop's starved stalls are (stall-cause.ts).
 *  - Time the machine starved this server (machine-starved-ledger.ts: the loop's holds read
 *    `starved` or `paging`), on every path: counted apart as the machine's share
 *    (`starvedMs`), never left out. 2026-12-12: a Mac woken from hibernation at 1 % battery,
 *    load 490 on 14 cores and 57 MB free, read three live sends of 27 to 46 s as slow.
 */

import { serverDownIntervals, sleepIntervals } from '../lib/sleep-ledger.js'
import { machineStarvedIntervals } from '../core/machine-starved-ledger.js'

export interface DeliveredRow { id: string; enqueuedAt: string; heldSpans?: Array<Interval & { again?: true }> }

/** What the daemon said instead of writing the line (onFate). */
export interface KnownLineFate { fate: string; writtenAt?: number }

export interface Interval { start: number; end: number }

/** The parts of a wait that are not the delivery path's, each clipped to `[from, to]`. */
export interface OutOfPathWaits {
  slept: (from: number, to: number) => Interval[]
  /** The machine was in a dark wake (darkWakesOf `slept`). */
  darkWake?: (from: number, to: number) => Interval[]
  /** No server of this Walnut ran (sleep-ledger.ts serverDownIntervals). */
  serverDown?: (from: number, to: number) => Interval[]
  linkDown?: (from: number, to: number) => Interval[]
  /** The session's host is a pod that was not ready, asleep or starting (host-link-ledger.ts podWaitIntervals). */
  podWait?: (from: number, to: number) => Interval[]
}

/**
 * When the machine starved this server (machine-starved-ledger.ts). Not an out-of-path wait: it
 * is never left out, the part of it those do not cover is the wait's machine share (`starvedMs`).
 * In memory only: an episode lasts minutes, and a restart in one is left out as no server running.
 */
export type StarvedSpans = (from: number, to: number) => Interval[]

/**
 * The longest awake span between two sleeps that reads as a dark wake: macOS wakes a closed,
 * sleeping laptop for a few seconds (Power Nap, a network or timer maintenance wake, on battery
 * at reduced CPU) and puts it back to sleep. Nobody is at the machine and every process runs
 * throttled. 2026-12-09, the send.delivery alarm at 19.8 s: a row made in a 2 s dark wake waited
 * through a 9 s and a 7 s one (pmset: "DarkWake from Deep Idle ... 2 secs", "9 secs", "7 secs")
 * while the server's catch-up after each sleep held its loop 4 to 5 s. The maintenance window
 * macOS grants is at most 180 s; a minute holds every dark wake in that log, and a person who
 * opens the lid stays longer, which ends the span with no sleep after it.
 */
export const DARK_WAKE_MAX_MS = 60_000

/**
 * The dark wakes in `[from, to]`: each awake span of at most DARK_WAKE_MAX_MS with a sleep on
 * both sides, read from the sleep intervals around the window. The span after the last sleep is
 * never one yet: whether it ends in sleep is not known.
 */
export function darkWakesOf(slept: (from: number, to: number) => Interval[]): (from: number, to: number) => Interval[] {
  return (from, to) => {
    if (!(to > from)) return []
    const around = slept(from - DARK_WAKE_MAX_MS, to + DARK_WAKE_MAX_MS)
      .filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
    const out: Interval[] = []
    // The latest sleep end so far: an interval inside an earlier one never opens a gap.
    let awakeFrom = around.length ? around[0].end : 0
    for (let k = 1; k < around.length; k++) {
      const end = around[k].start
      if (end > awakeFrom && end - awakeFrom <= DARK_WAKE_MAX_MS) out.push(...clip([{ start: awakeFrom, end }], from, to))
      awakeFrom = Math.max(awakeFrom, around[k].end)
    }
    return out
  }
}

export const REAL_WAITS: OutOfPathWaits = { slept: sleepIntervals, darkWake: darkWakesOf(sleepIntervals), serverDown: serverDownIntervals }

export interface DeliveryLatency {
  /** The longest wait among the rows that was the delivery path's, absent when no row's wait is known. */
  deliveryMs?: number
  /** That row. */
  messageId?: string
  /** Its wait on the wall clock, when sleep or a down link took part of it. */
  wallMs?: number
  /** The sleep left out of it. */
  sleptMs?: number
  /** The dark wakes left out of it (none of it asleep). */
  darkWakeMs?: number
  /** The time no server ran left out of it (none of it asleep or in a dark wake). */
  serverDownMs?: number
  /** The host link's downtime left out of it (none of it asleep, in a dark wake, or while its pod was not ready). */
  linkDownMs?: number
  /**
   * The longest a row of the batch waited for its pod to be ready (none of it asleep or without a
   * server, nor one that was over before it was queued again): the longest, not `messageId`'s own, for held rows go together and tie on `deliveryMs`.
   */
  podWaitMs?: number
  /** The row's time held out of delivery left out of it, a pod's wait that was over in it included (none of it asleep or link down). */
  heldMs?: number
  /** The part of `deliveryMs` the machine starved this server (none of it left out above). */
  starvedMs?: number
  /** The line was written before this delivery. */
  writtenEarlier?: true
}

/** Milliseconds of `[from, to]` that were not the delivery path's (sleep, a dark wake, no server, a down link, counted once). */
export function outOfPathBetween(waits: OutOfPathWaits, from: number, to: number): number {
  if (!(to > from)) return 0
  return Math.min(to - from, unionMs([
    ...waits.slept(from, to),
    ...(waits.darkWake ? waits.darkWake(from, to) : []),
    ...(waits.serverDown ? waits.serverDown(from, to) : []),
    ...(waits.linkDown ? waits.linkDown(from, to) : []),
    ...(waits.podWait ? waits.podWait(from, to) : []),
  ]))
}

/** The well-formed parts of `list` inside `[from, to]`. */
function clip(list: Interval[] | undefined, from: number, to: number): Interval[] {
  const out: Interval[] = []
  for (const i of Array.isArray(list) ? list : []) {
    const a = Math.max(from, Number(i?.start))
    const b = Math.min(to, Number(i?.end))
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) out.push({ start: a, end: b })
  }
  return out
}

/** Length of the union of the intervals. */
function unionMs(list: Interval[]): number {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
  let total = 0
  let curS = -Infinity
  let curE = -Infinity
  for (const i of sorted) {
    if (i.start > curE) {
      if (curE > curS) total += curE - curS
      curS = i.start
      curE = i.end
    } else if (i.end > curE) curE = i.end
  }
  if (curE > curS) total += curE - curS
  return total
}

export function deliveryLatency(
  rows: DeliveredRow[],
  now: number,
  known?: KnownLineFate,
  waits: OutOfPathWaits = REAL_WAITS,
  starvedSpans: StarvedSpans = machineStarvedIntervals,
): DeliveryLatency {
  const writtenEarlier = known !== undefined
  // A known fate with no write time: when the line went in is not known.
  const end = writtenEarlier ? (typeof known!.writtenAt === 'number' && Number.isFinite(known!.writtenAt) ? known!.writtenAt : null) : now
  if (end === null) return { writtenEarlier: true }
  let best: DeliveryLatency | null = null
  let longestPodWait = 0
  for (const r of rows) {
    const enq = Date.parse(r.enqueuedAt)
    if (Number.isNaN(enq)) continue
    // The host's clock wrote `writtenAt`: a little skew must not read as a negative wait.
    const wall = Math.max(0, end - enq)
    const to = Math.max(enq, end)
    const asleep = wall > 0 ? waits.slept(enq, to) : []
    const dark = wall > 0 && waits.darkWake ? waits.darkWake(enq, to) : []
    // A dark wake is counted with the sleep around it, and named apart (darkWakeMs).
    const sleep = [...asleep, ...dark]
    const noServer = wall > 0 && waits.serverDown ? waits.serverDown(enq, to) : []
    const down = wall > 0 && waits.linkDown ? waits.linkDown(enq, to) : []
    const pod = wall > 0 && waits.podWait ? waits.podWait(enq, to) : []
    const held = wall > 0 ? clip(r.heldSpans, enq, to) : []
    // Sleep, no server, a down link and a hold overlap (a Mac asleep drops its links, a
    // restart drops them all, a move waits for its host): the union is left out once,
    // each part named for the time the ones before it did not cover.
    const sleptOnly = Math.min(wall, unionMs(asleep))
    const slept = Math.min(wall, unionMs(sleep))
    const darkWake = slept - sleptOnly
    const sleptOrNoServer = Math.min(wall, unionMs([...sleep, ...noServer]))
    // The pod before the link: a pod that is not ready often has its link down too, and that is the
    // pod's own wait (its alarm would not ring for the minute the link's outage left over).
    const sleptOrPod = Math.min(wall, unionMs([...sleep, ...noServer, ...pod]))
    const hostAway = Math.min(wall, unionMs([...sleep, ...noServer, ...down, ...pod]))
    const out = Math.min(wall, unionMs([...sleep, ...noServer, ...down, ...pod, ...held]))
    const serverDown = sleptOrNoServer - slept
    // Of a row that was delivered before and is back (its pod went down again), a wait that was over before
    // it came back was measured then: counted again, ten short ones read as one of a quarter of an hour.
    // The one it came back in is still open at that moment, and counts from its start.
    const back = wall > 0 ? clip(r.heldSpans?.filter((h) => h?.again), enq, to) : []
    const podNow = pod.filter((i) => !back.some((h) => i.start >= h.start && i.end <= h.end))
    const podWait = Math.min(wall, unionMs([...sleep, ...noServer, ...podNow])) - sleptOrNoServer
    const linkDown = hostAway - sleptOrPod
    longestPodWait = Math.max(longestPodWait, podWait)
    const heldOut = out - hostAway + (sleptOrPod - sleptOrNoServer - podWait)
    const ms = Math.max(0, wall - out)
    // The machine's share: starved time the parts left out above did not already cover.
    const starvedIn = wall > 0 ? starvedSpans(enq, to) : []
    const starved = starvedIn.length
      ? Math.min(ms, Math.max(0, Math.min(wall, unionMs([...sleep, ...noServer, ...down, ...pod, ...held, ...starvedIn])) - out))
      : 0
    if (!best || ms >= best.deliveryMs!) {
      best = {
        deliveryMs: ms,
        messageId: r.id,
        ...(out > 0 ? { wallMs: wall } : {}),
        ...(sleptOnly > 0 ? { sleptMs: Math.round(sleptOnly) } : {}),
        ...(darkWake > 0 ? { darkWakeMs: Math.round(darkWake) } : {}),
        ...(serverDown > 0 ? { serverDownMs: Math.round(serverDown) } : {}),
        ...(linkDown > 0 ? { linkDownMs: Math.round(linkDown) } : {}),
        ...(heldOut > 0 ? { heldMs: Math.round(heldOut) } : {}),
        ...(starved > 0 ? { starvedMs: Math.round(starved) } : {}),
      }
    }
  }
  if (!best) return writtenEarlier ? { writtenEarlier: true } : { deliveryMs: 0 }
  if (longestPodWait > 0) best.podWaitMs = Math.round(longestPodWait)
  return writtenEarlier ? { ...best, writtenEarlier: true } : best
}

/**
 * The part of a resume's wait that was its CLI starting on a machine short of
 * memory: from the spawn to the delivery (less sleep and a down link), when the
 * session runs on this machine, the CLI's start is most of the wait, and the
 * kernel's memory pressure read warn or critical while it started
 * (memory-pressure.ts: the level behind the stall recorder's `paging`, which
 * slow starts follow). The load average is no sign of it: background processes
 * can keep it high while much of the CPU is idle
 * (tests/scripts/load-gate-free-cpu-ratchet.test.ts). Zero otherwise: a remote
 * host's memory is not known here, and a wait Walnut spent before the spawn (its
 * queue, its pre-spawn steps) stays the resume path's.
 */
export function resumeMachineShare(input: {
  /** The session runs on this machine (no host, or `__local__`). */
  local: boolean
  /** When the CLI start went to the host (ms), 0 when unknown. */
  spawnedAtMs: number
  /** When the oldest row of the batch was enqueued (ms): a spawn before it is another wait's. */
  enqueuedAtMs: number
  /** Sleep, dark wakes and link downtime between the spawn and now (outOfPathBetween). */
  outOfPathSinceSpawnMs: number
  now: number
  /** The delivery's own wait (deliveryLatency). */
  deliveryMs: number
  /** Memory pressure read warn or critical since the spawn (memoryPressureSeenSince). */
  pressuredSinceSpawn: boolean
}): number {
  const { local, spawnedAtMs, enqueuedAtMs, outOfPathSinceSpawnMs, now, deliveryMs, pressuredSinceSpawn } = input
  if (!local || !pressuredSinceSpawn || !(spawnedAtMs > 0) || !(deliveryMs > 0)) return 0
  if (!(spawnedAtMs >= enqueuedAtMs)) return 0
  const cliStart = Math.min(deliveryMs, Math.max(0, now - spawnedAtMs - outOfPathSinceSpawnMs))
  return cliStart * 2 >= deliveryMs ? Math.round(cliStart) : 0
}

/** The delivery series a wait is counted under (core/health-monitor/collect.ts). */
export type DeliverySeries = 'stdin' | 'mid-turn' | 'resume'

/**
 * The series a delivered batch's wait belongs to: the path that wrote it, except
 * that a row which arrived before the path it went through was up counts under
 * `resume` however its line went in at the end. Such a row waited for that path
 * to come up: the session's CLI to start, this server to attach to it, or the
 * host's link to come back. A send into a live session is one whose whole wait ran
 * on a path that was already up.
 *
 * 2026-11-22 the send.delivery alarm (sends into a live session) fired on 87 s and
 * 67 s that were waits on a start: the Mac woke from sleep on 3 % battery, the VP's
 * CLI died on its first write, and the messages that came in while its --resume
 * started (routed with no pid) went in through stdin and mid-turn once it was up,
 * so they read as slow live sends.
 *
 * 2026-11-23 the same alarm fired on 22 s and 60 s that were the other two: a
 * deploy restarted the server at 07:49:29 and its reattach of 64 sessions reached
 * a clouddev session only at 07:52:56, so a send at 07:52:13 waited for its own
 * attach (22 s on a slow link); at 07:54:19 the clouddev link stopped answering,
 * was dropped at 07:54:49 and came back at 07:54:58, and the send went in at
 * 07:55:27 once the link carried it again (60 s, of which only the 8.8 s the link
 * was marked down was left out).
 */
export function deliverySeries(path: DeliverySeries, input: {
  /** When the batch's oldest row was enqueued (ms). */
  enqueuedAtMs: number
  /** A start of the session's CLI is in flight now. */
  startInFlight: boolean
  /** When this server's hold on the CLI was last made (ms): a start settled or an attach finished; 0 when neither. */
  startSettledAtMs: number
  /** The host's link was down at some time during the wait (host-link-ledger.ts). */
  linkDownDuringWait?: boolean
}): DeliverySeries {
  if (path === 'resume') return path
  if (input.startInFlight) return 'resume'
  if (input.linkDownDuringWait) return 'resume'
  return input.enqueuedAtMs < input.startSettledAtMs ? 'resume' : path
}
