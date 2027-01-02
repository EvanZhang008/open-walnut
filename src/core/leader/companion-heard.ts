/**
 * The primary's link to its cloud companion, as the answers to its own frames tell it: every frame for the
 * companion (the heartbeat each 15 s, events-v1.ts) goes through this machine's process manager, which holds
 * the bridge and says with each answer how long ago the companion was last heard on it (`heardMsAgo`).
 *
 * A bridge that lost its network takes frames for up to a minute before it is given up, so "the frame was
 * relayed" alone says the companion hears this Mac when it no longer does. An older process manager says only that.
 *
 * Read where the companion has no machine linked here whose link would tell the same (offline-merge/companion-start-wait.ts).
 * In memory, from this server's start on: what was read before a start is forgotten with it.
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

/** What the process manager answered to one frame for the companion. */
export function noteCompanionHeard(reply: object | null | undefined, now = Date.now()): void {
  const { relayed, heardMsAgo: ago } = (reply ?? {}) as { relayed?: unknown; heardMsAgo?: unknown }
  const at = typeof ago === 'number' && ago >= 0 ? now - ago : relayed === true ? now : 0
  if (at <= heardAt) return
  if (at - heardAt >= SHORT_BREAK_MS) lastLongBreak = { from: heardAt, to: at }
  heardAt = at
}

/** Down: not heard for longer than a short break. It may have been lost at any time since it was heard. */
export function companionLinkTimes(now = Date.now()): LinkTimes {
  const down = now - heardAt >= SHORT_BREAK_MS
  return {
    connected: !down, connectPhaseSince: down ? 0 : lastLongBreak?.to ?? 0, lastLongBreak,
    disconnectedSince: down ? heardAt : null, ...(down ? { lostBy: heardAt + SHORT_BREAK_MS } : {}),
  }
}

/** Tests only: as if this server started, and heard the companion, `at`. */
export function _resetCompanionHeardForTesting(at = Date.now()): void { heardAt = at; lastLongBreak = null }
