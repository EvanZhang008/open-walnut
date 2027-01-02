/**
 * The primary's link to its cloud companion, as the answers to its own frames tell it: every frame for the
 * companion (the heartbeat each 15 s, events-v1.ts) goes through this machine's process manager, which holds
 * the bridge and says with each answer how long ago the companion was last heard on it (`heardMsAgo`).
 *
 * A bridge that lost its network takes frames for up to a minute before it is given up, so "the frame was
 * relayed" alone says the companion hears this Mac when it no longer does. An older process manager says only that.
 * And a frame that did not go out is one the companion did not hear, however lately it spoke itself.
 *
 * Read beside the link to the companion's own machine (offline-merge/companion-start-wait.ts mayHaveGivenSince).
 * In memory, from this server's start on: what was read before a start is forgotten with it. The same when the clock
 * is set back (heard at a time later than now): times of before it can be compared with none after it (clockSetBacks).
 */
import { SHORT_BREAK_MS } from './protocol.js'

/** When a link was up and down, as a connection to a host says it (providers/daemon-connection.ts). */
export interface LinkTimes {
  readonly connected: boolean
  readonly connectPhaseSince: number
  readonly disconnectedSince: number | null
  readonly lastLongBreak: { from: number; to: number } | null
  /** Down since a moment that is not known exactly: it was lost by then. Absent: `disconnectedSince` is that moment. */
  readonly lostBy?: number
}

let heardAt = Date.now()
let lastLongBreak: { from: number; to: number } | null = null
let setBacks = 0
/** How often the clock was set back behind what was noted here: a journal read before the last time counts as not read. */
export const clockSetBacks = (): number => setBacks

function startAgainIfSetBack(now: number): void {
  if (heardAt <= now) return
  setBacks++
  heardAt = now
  lastLongBreak = null
}

/** What the process manager answered to one frame for the companion. */
export function noteCompanionHeard(reply: object | null | undefined, now = Date.now()): void {
  startAgainIfSetBack(now)
  const { relayed, heardMsAgo: ago } = (reply ?? {}) as { relayed?: unknown; heardMsAgo?: unknown }
  if (relayed !== true) return
  const at = typeof ago === 'number' && ago >= 0 ? now - ago : now
  if (at <= heardAt) return
  if (at - heardAt >= SHORT_BREAK_MS) lastLongBreak = { from: heardAt, to: at }
  heardAt = at
}

/** Down: not heard for longer than a short break. It may have been lost at any time since it was heard. */
export function companionLinkTimes(now = Date.now()): LinkTimes {
  startAgainIfSetBack(now)
  const down = now - heardAt >= SHORT_BREAK_MS
  return {
    connected: !down, connectPhaseSince: down ? 0 : lastLongBreak?.to ?? 0, lastLongBreak,
    disconnectedSince: down ? heardAt : null, ...(down ? { lostBy: heardAt + SHORT_BREAK_MS } : {}),
  }
}

/** Tests only: as if this server started, and heard the companion, `at`. */
export function _resetCompanionHeardForTesting(at = Date.now()): void { heardAt = at; lastLongBreak = null }
