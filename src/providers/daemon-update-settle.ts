/**
 * A background update of a host's Walnut server waits while this machine's network settles after a
 * wake or a network change (host-wake-signal.ts notes both, daemon-reconnect-cause.ts keeps the last;
 * the kernel's own wake time counts too, for a server started after the wake).
 *
 * 2026-12-09 01:41Z: the Mac woke on a weak network, a deploy restarted the server 23 s later, and the
 * new build's background update of the dev host's daemon pushed a 36 MB delta and then the whole
 * 88 MB file from 01:45 to 01:58. Each single stream ran into its 3 minute timeout instead of being
 * cut in seconds, as it is on a good network, and while one ran the other link to the same machine
 * carried nothing the Mac sent: the host saw the Mac's sockets silent for 2 minutes, every open to the
 * host's server timed out after 10 s, and four of the user's messages to sessions there waited 7 to 9
 * minutes. The lines went 26 s after the 88 MB stream was killed.
 *
 * No person waits on such an update (the running build keeps serving), so an automatic one is not
 * started until no wake or network change was seen for UPDATE_SETTLE_AFTER_SIGNAL_MS. It is asked
 * once, before anything is read or sent: an update already uploading is not stopped by it. What the
 * update gap lets go at once goes here too (daemon-update-gap.ts daemonUpdateGapHold): one asked
 * for, an overdue one, one for a capability this server needs, a due switch of the host's mode. A
 * host already on this build (its walnut file too) has nothing to upload and is never held. Network changes that keep
 * coming (a VPN re-addressing its interface) hold one build at most SETTLE_HOLD_MAX_MS in all.
 */
import { lastHostSignalAt } from './daemon-reconnect-cause.js'
import { onDaemonVersion, updateDue } from './one-service-file-build.js'
import { log } from '../logging/index.js'

/** How long after the last wake or network change an automatic update waits. */
export const UPDATE_SETTLE_AFTER_SIGNAL_MS = 10 * 60_000
/** The longest one host's update of one build is held by it, from its first hold. */
export const SETTLE_HOLD_MAX_MS = 45 * 60_000

/** One reason, the same each time it holds, so the postpone is said once (daemon-hold-news.ts). */
export const NETWORK_SETTLE_WHY = `this machine woke or changed network in the last ${UPDATE_SETTLE_AFTER_SIGNAL_MS / 60_000} minutes; the update waits until its links settle`

/**
 * On globalThis, so the test setup clears it without importing the app (tests/setup/outage-repeat-reset.ts
 * turns the kernel read off there: a test never reads the machine it runs on).
 */
interface SettleStore {
  /** The kernel's wake time, read once per process; null: not read yet. */
  wake: Promise<number | undefined> | null
  /** Reads it; null: none (tests). */
  readWake: (() => Promise<number | undefined>) | null
  /** host + build → when its first hold began, and whether its running out was said. */
  firstHeld: Map<string, { since: number; said: boolean }>
}
const SETTLE_KEY = Symbol.for('open-walnut.updateSettle')
const kernelWake = async (): Promise<number | undefined> => (await import('../core/leader/primary-leader.js')).machineWakeTime()
function store(): SettleStore {
  const g = globalThis as { [SETTLE_KEY]?: SettleStore }
  return (g[SETTLE_KEY] ??= { wake: null, readWake: kernelWake, firstHeld: new Map() })
}

/** Tests: the machine's wake time as `read` gives it (null: none), read again on the next check. */
export function _setSettleWakeReaderForTesting(read: (() => Promise<number | undefined>) | null): void {
  const s = store()
  s.readWake = read
  s.wake = null
}

async function machineWokeAt(): Promise<number> {
  const s = store()
  if (!s.readWake) return 0
  s.wake ??= s.readWake().catch(() => undefined)
  const at = await s.wake
  return typeof at === 'number' && Number.isFinite(at) ? at : 0
}

/**
 * How long the window still runs at `now` after a signal at `lastSignalAt` (0: settled). A signal
 * stamped after `now` (the clock was set back) reads as now, so one read never stretches it.
 */
export function networkSettleLeftMs(now: number = Date.now(), lastSignalAt: number = lastHostSignalAt()): number {
  if (!(lastSignalAt > 0)) return 0
  return Math.max(0, Math.min(lastSignalAt, now) + UPDATE_SETTLE_AFTER_SIGNAL_MS - now)
}

export interface SettleAsk {
  host: string
  /** The build this server would put there. */
  expected: string
  /** The build the host runs ('' or null when unknown). */
  running: string | null
  /** Asked for now (a request) or earlier (UpdateGapHold.asked). */
  asked: boolean
  overdue: boolean
  /** A capability this server needs that the running daemon lacks (UpdateGapHold.needs). */
  needs: boolean
  /**
   * The host runs another mode than this Walnut asks (one-service-mode.ts). A function is read only
   * when the window would hold the update: the read goes to disk, and a settled network needs none.
   */
  modeDue: boolean | (() => Promise<boolean>)
  /**
   * A walnut file is due on the daemon version the host runs (one-service-file-build.ts fileBuildDue):
   * the upload of a whole server, so held like another build. 2026-12-16 18:23Z: the Mac woke, and 28 s
   * on a file build of the dev host's current daemon version went up (35 MB) and took the host's
   * server down 18:25:01 to 18:25:12, as "a host already on this build" let it past the window. A
   * function is read only on that daemon version, when the window would hold; a failed read holds.
   */
  fileDue: boolean | (() => Promise<boolean>)
  now?: number
}

/** Whether a walnut file is due on the daemon version the host runs (SettleAsk.fileDue). */
async function fileDueNow(a: SettleAsk): Promise<boolean> {
  if (typeof a.fileDue === 'boolean') return a.fileDue
  if (!onDaemonVersion(a.running, a.expected)) return false
  return a.fileDue().catch(() => true)
}

/** How long an automatic update of `a.host` still waits for the network to settle; 0: it goes now. */
export async function networkSettleHoldMs(a: SettleAsk): Promise<number> {
  const s = store()
  const key = `${a.host}\n${a.expected}`
  const goes = a.asked || a.overdue || a.needs || a.modeDue === true
  const now = a.now ?? Date.now()
  let left = goes ? 0 : networkSettleLeftMs(now, Math.max(lastHostSignalAt(), await machineWokeAt()))
  // A host on this build, its walnut file too, has nothing to upload (one rule: updateDue).
  if (left > 0 && a.running && !updateDue(a.running, a.expected, await fileDueNow(a))) left = 0
  if (left > 0 && typeof a.modeDue === 'function' && await a.modeDue().catch(() => false)) left = 0
  if (left <= 0) { s.firstHeld.delete(key); return 0 }
  for (const k of s.firstHeld.keys()) if (k.startsWith(`${a.host}\n`) && k !== key) s.firstHeld.delete(k)
  const held = s.firstHeld.get(key) ?? { since: now, said: false }
  s.firstHeld.set(key, held)
  const capLeft = held.since + SETTLE_HOLD_MAX_MS - now
  if (capLeft <= 0) {
    if (!held.said) {
      held.said = true
      log.session.info('DaemonConnection: the network kept changing; the update waited its longest and goes now', { host: a.host, expected: a.expected, heldMs: now - held.since })
    }
    return 0
  }
  return Math.min(left, capLeft)
}
