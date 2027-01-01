/**
 * Cloud companion: does the Mac answer RIGHT NOW? Asked before something is handed to it that waits
 * for its answer.
 *
 * The Mac's heartbeat reads as gone only after three quiet beats (macAway, 45 s). In that stretch a
 * Mac that just fell asleep still looks connected: words sent to a session on another host waited on
 * it until it woke, and a dictation waited out its relay's 100 s though this box can hear it itself.
 * So a caller with another way asks here first: heard within MAC_RECENT_MS is a yes at once, else
 * one ping over the Mac's own bridge, answered within MAC_PROBE_MS or not at all.
 *
 * A silent Mac is remembered until its bridge brings anything again, so the next words do not wait
 * out a ping of their own. An answer here is no authority: the companion leads nothing by it.
 */
import { log } from '../../logging/index.js'

const MAC_ALIAS = '__local__'
/** Heard this lately: no ping. */
export const MAC_RECENT_MS = 1_500
/** How long the ping's answer is waited for. */
export const MAC_PROBE_MS = 3_000
let probeMs = MAC_PROBE_MS

/** The Mac's last inbound byte when a ping went unanswered: silent until it differs. */
let silentSince: number | null = null
let probing: Promise<boolean> | null = null

export async function macAnswersNow(): Promise<boolean> {
  return await macNow() === 'answers'
}

/** `silent`: linked, and a ping goes unanswered (asleep). `unlinked`: its bridge is gone, which a blip or a restart does too. */
export async function macNow(): Promise<'answers' | 'silent' | 'unlinked'> {
  try {
    const { bridgeForHost, bridgeLastInbound } = await import('../../web/ws/bridge-registry.js')
    if (!bridgeForHost(MAC_ALIAS).connected) return 'unlinked'
    const heard = bridgeLastInbound(MAC_ALIAS)
    if (heard === null) return 'unlinked'
    if (silentSince === heard) return 'silent'
    if (Date.now() - heard <= MAC_RECENT_MS) return 'answers'
    probing ??= probe(heard).finally(() => { probing = null })
    return await probing ? 'answers' : 'silent'
  } catch (err) {
    // Not known: the Mac is asked as before.
    log.web.warn('companion: could not tell whether the Mac answers', { error: err instanceof Error ? err.message : String(err) })
    return 'answers'
  }
}

/** Linked, and a ping went unanswered since it was last heard. Asks nothing itself. */
export async function macKnownSilent(): Promise<boolean> {
  try {
    return silentSince !== null && silentSince === (await import('../../web/ws/bridge-registry.js')).bridgeLastInbound(MAC_ALIAS)
  } catch { return false }
}

/** A restart it announced brings the Mac back within this; past it, a host that has no Mac behind it is believed. */
export const MAC_RESTART_TAKES_MS = 60_000

/** The Mac's last inbound byte when a relay went unanswered with its bridge gone: true for every send until the Mac is heard again. */
let relayDiedAt: number | null = null

/** When the Mac was last heard over its bridge, up or gone (0: never since this server started). */
async function macLastHeard(): Promise<number> {
  try { return (await import('../../web/ws/bridge-registry.js')).bridgeHeardAt(MAC_ALIAS) ?? 0 } catch { return 0 }
}

/** What a send itself showed of the Mac, beside its heartbeat and its bridge. */
export interface MacSigns {
  /** The session's host said no Mac is linked to it. */
  hostHasNoMac?: boolean
  /** The host handed a relay to a link it still holds for the Mac, and nothing came back in MAC_PROBE_AFTER_MS or longer. */
  relayUnanswered?: boolean
}

/**
 * Is there no way for the Mac to take a send for a session on another host now? `silent`, or its
 * bridge gone and it reads as away. A link that still looks up on the host is no sign of a Mac: one
 * that leaves a relay unanswered, the Mac's bridge gone too, is dead (`relayUnanswered`). With
 * `hostHasNoMac`, a Mac that announced it goes (a restart, or a shut down that looks the same) is not
 * waited for past MAC_RESTART_TAKES_MS. What a session on another host is sent then goes to that host, and the Mac
 * is neither asked nor waited for: the host is the witness of what it took (send-direct-gate.ts).
 */
export async function macCannotTake(o: MacSigns = {}): Promise<boolean> {
  const now = await macNow()
  if (now !== 'unlinked') return now === 'silent'
  const heard = await macLastHeard()
  if (o.relayUnanswered) relayDiedAt = heard
  if (relayDiedAt === heard) return true
  try {
    const { macAway } = await import('../session-channel/companion-host-ops.js')
    if (await macAway()) return true
    if (!o.hostHasNoMac) return false
    const { getBackupLeader } = await import('./backup-leader.js')
    const seen = (await getBackupLeader())?.status().primaryLastSeenAt
    return typeof seen === 'number' && Date.now() - seen >= MAC_RESTART_TAKES_MS
  } catch (err) {
    // Not known: the words take the road they took before, never held on a question that failed.
    log.web.warn('companion: could not tell whether the Mac is away', { error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/**
 * Settles once a relay has waited MAC_PROBE_AFTER_MS or longer and the Mac has no way to take it any
 * more, whatever link to it the host still thinks it has; never once `over`.
 */
export async function macGoneMeanwhile(over: () => boolean): Promise<'mac-gone'> {
  while (!over()) {
    await new Promise((r) => { setTimeout(r, MAC_PROBE_AFTER_MS).unref?.() })
    if (over()) break
    if (await macCannotTake({ relayUnanswered: true }).catch(() => false) && !over()) return 'mac-gone'
  }
  return new Promise<never>(() => {})
}

/** How long something handed to the Mac waits for its answer before a ping asks whether the Mac sleeps. */
export const MAC_PROBE_AFTER_MS = 1_500

/**
 * What the Mac was handed settles as `work` does, or as null once the Mac leaves a ping unanswered: it fell asleep
 * with it, a moment after it was last heard. A Mac that is only slow answers the ping, and is waited for.
 */
export async function unlessMacSleeps<T>(work: Promise<T>): Promise<T | null> {
  let settled = false
  const done = work.finally(() => { settled = true })
  const asleep = (async () => {
    while (!settled) {
      await new Promise((r) => { setTimeout(r, MAC_PROBE_AFTER_MS).unref?.() })
      if (!settled && await macNow() === 'silent') return null
    }
    return done
  })()
  // The one that loses may still fail: nobody is there to hear it.
  done.catch(() => {})
  asleep.catch(() => {})
  return Promise.race([done, asleep])
}

/** A read asked of the Mac ended, or was not asked, because the Mac sleeps: it read nothing. */
export class MacAsleepError extends Error {
  constructor() { super('the Mac does not answer now: it is asleep or out of reach'); this.name = 'MacAsleepError' }
}

/**
 * Linked, and asleep by what is known already, with nothing asked: a ping went unanswered, or its
 * heartbeat is quiet for as long as macAway counts and no byte came since. A Mac heard again is
 * awake at once, also while this companion still leads a host.
 */
async function macKnownAsleep(): Promise<boolean> {
  try {
    const { bridgeForHost, bridgeLastInbound } = await import('../../web/ws/bridge-registry.js')
    const heard = bridgeForHost(MAC_ALIAS).connected ? bridgeLastInbound(MAC_ALIAS) : null
    if (heard === null) return false
    if (silentSince === heard) return true
    return (await import('../session-channel/companion-host-ops.js')).macQuiet(heard)
  } catch { return false }
}

/**
 * The one rule for a READ this companion makes of a host (a session's page, state, waiting messages,
 * files): one that goes to the Mac is not asked while the Mac is known to sleep, and ends once the Mac
 * leaves a ping unanswered, so its reader goes on to the machine the session runs on, or says at once
 * what is missing. Before it, a chat of a session another host ran waited the relay's whole 10 s on a
 * sleeping Mac at each opening, for a page that host gave in milliseconds. A Mac that is awake is asked as
 * ever, with nothing added. Only for a read: a write that ended so may have been made.
 */
export async function readUnlessMacSleeps<T extends object>(host: string, read: () => Promise<T>): Promise<T> {
  if (host !== MAC_ALIAS) return read()
  if (await macKnownAsleep()) throw new MacAsleepError()
  const got = await unlessMacSleeps(read())
  if (got === null) throw new MacAsleepError()
  return got
}

/** Under this, a byte after a relay went out says nothing of what a person did on the Mac since. */
const ACTED_MS = 3_000

/**
 * Could a person have removed or stopped on the Mac a message relayed to it at `relayedAt`? Only if
 * the Mac was up after that: one asleep since, whose copy waits unread on its socket, could not.
 * Bytes heard before this server started are not known, so a relay from before then counts as yes.
 */
export async function macUpSince(relayedAt: number): Promise<boolean> {
  const { bridgeHeardAt } = await import('../../web/ws/bridge-registry.js')
  const heard = bridgeHeardAt(MAC_ALIAS)
  return heard === null ? relayedAt < Date.now() - process.uptime() * 1_000 : heard > relayedAt + ACTED_MS
}

async function probe(heard: number): Promise<boolean> {
  const { bridgeRequest, bridgeLastInbound } = await import('../../web/ws/bridge-registry.js')
  const askedAt = Date.now()
  // `ackSeq: -1` confirms no uplink marker.
  await bridgeRequest(MAC_ALIAS, 'ping', { ackSeq: -1 }, probeMs).catch(() => undefined)
  const now = bridgeLastInbound(MAC_ALIAS)
  // Any byte since counts, the pong or a frame it was busy sending.
  if (now !== null && now !== heard) { silentSince = null; return true }
  silentSince = heard
  log.web.info('companion: the Mac does not answer a ping; it is passed by until it is heard again', { waitedMs: Date.now() - askedAt, quietMs: Date.now() - heard })
  return false
}

export function _resetMacHeardForTesting(ms: number | null = null): void {
  relayDiedAt = null
  silentSince = null
  probing = null
  probeMs = ms ?? MAC_PROBE_MS
}
