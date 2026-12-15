/**
 * Every place the session channel drops a record of a session (the leader's apply path, a host's
 * answer to a resync ask) says so here, with where and why, so a record lost on the way names the
 * place it went (2026-12-15: a host-run session's rows never reached the leader, and nothing on
 * either side said where they stopped; the session stayed invisible until it ended).
 *
 * One line per (where, reason, host) for the sessions not said in the last DROP_SAY_EVERY_MS, so a
 * host that repeats its records at every link, or a retry that asks again and again, says each
 * session once a window and never floods the log. A drop that names no session (a frame of another
 * log) is said per host. Nothing here throws.
 */
import { log } from '../../logging/index.js'

export type DropSay = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

/** A session's drop of one kind is said again only after this long. */
export const DROP_SAY_EVERY_MS = 10 * 60_000
const SAID_MAX = 5_000
/** `where\nreason\nhost\nsid` -> when it was last said. */
const said = new Map<string, number>()

const defaultSay: DropSay = (level, msg, data) => { log.session[level](msg, data) }

export interface DropNote {
  /** The place: 'leader-channel', 'leader-batch', 'leader-resync', 'host-channel', 'host-resync'. */
  where: string
  /** A short code of why (e.g. 'at_or_below_position', 'leader_deleted', 'no_own_row'). */
  reason: string
  hostId: string
  /** The sessions whose records were dropped ([] for a drop that names none). */
  sids: readonly string[]
  level?: 'info' | 'warn'
  /** The side's own logger (a host logs to its own file); default the leader's session log. */
  say?: DropSay
  /** Anything else worth reading with it (a count, a seq). */
  extra?: Record<string, unknown>
  now?: number
}

/** Say a drop, once per session and kind a window. */
export function noteDroppedRecords(n: DropNote): void {
  try {
    const at = n.now ?? Date.now()
    const ids = n.sids.length > 0 ? [...new Set(n.sids)] : ['']
    const fresh = ids.filter((sid) => {
      const key = `${n.where}\n${n.reason}\n${n.hostId}\n${sid}`
      const last = said.get(key)
      if (last !== undefined && at - last < DROP_SAY_EVERY_MS) return false
      if (said.size >= SAID_MAX) said.clear()
      said.set(key, at)
      return true
    })
    if (fresh.length === 0) return
    const sessionIds = fresh.filter((s) => s !== '')
    ;(n.say ?? defaultSay)(n.level ?? 'info', 'session channel: records of a session were dropped', {
      where: n.where, reason: n.reason, hostId: n.hostId,
      ...(sessionIds.length ? { sessionIds: sessionIds.slice(0, 20), count: sessionIds.length } : {}),
      ...(n.extra ?? {}),
    })
  } catch { /* a log line never breaks the apply */ }
}

/** Tests only. */
export function _resetDroppedRecordsForTesting(): void {
  said.clear()
}
