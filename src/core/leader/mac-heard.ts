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
  silentSince = null
  probing = null
  probeMs = ms ?? MAC_PROBE_MS
}
