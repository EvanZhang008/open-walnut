/**
 * A quiet hold that follows a state outside Walnut stops holding the phone's pushes
 * OPEN_HOLD_PUSH_MS after that state began.
 *
 * 2026-12-17: the person turned Do Not Disturb on from the Mac's Control Center on Dec 11 and
 * left it on. Rhythm mirrors a macOS Focus into Walnut's quiet (correctly: macOS really had it
 * on), and that hold has no end, so for six days not one push reached the phone and 171 waited.
 * Such a hold says when the outside state began (`outsideSince`, the Focus's own start), and with
 * no `until` it holds pushes for at most 12 hours from then: longer than a working day's Focus or
 * a night's Sleep, far shorter than a Focus left on by mistake. Then the one push after quiet goes
 * out (saying why) and pushes flow again; the hold itself stays, so this machine stays quiet, as
 * macOS is.
 *
 * Only that kind of hold lapses: one the person started in Walnut (their own toggle, a focus space,
 * a focus block, whatever its length) holds pushes for as long as it lasts. A focus block running
 * while the Focus is on carries no `outsideSince` (Rhythm leaves it out), so it holds too.
 */
import type { QuietHold, QuietState } from '../event-types.js'
import { quietStateOf } from '../quiet/quiet-state.js'
import { dayDate } from '../time-words.js'

export const OPEN_HOLD_PUSH_MS = 12 * 60 * 60_000

/** Does this hold no longer keep pushes off the phone at `now`? */
export function lapsedForPush(hold: QuietHold, now = Date.now()): boolean {
  return hold.until === undefined && hold.outsideSince !== undefined && now - hold.outsideSince >= OPEN_HOLD_PUSH_MS
}

/** The quiet a push obeys: `state` without the holds that lapsed for push. */
export function pushQuietOf(state: QuietState, now = Date.now()): QuietState {
  if (!state.active || !state.holds.some((h) => lapsedForPush(h, now))) return state
  return quietStateOf(state.holds.filter((h) => !lapsedForPush(h, now)), now)
}

/** The holds of `state` that lapsed for push at `now`. */
export function lapsedHolds(state: QuietState, now = Date.now()): QuietHold[] {
  return state.active ? state.holds.filter((h) => lapsedForPush(h, now)) : []
}

/** When the next hold of `state` lapses for push, or null when none will. */
export function nextLapseAt(state: QuietState, now = Date.now()): number | null {
  let next: number | null = null
  for (const h of state.active ? state.holds : []) {
    if (h.until !== undefined || h.outsideSince === undefined) continue
    const at = h.outsideSince + OPEN_HOLD_PUSH_MS
    if (at > now && (next === null || at < next)) next = at
  }
  return next
}

/** "macOS Focus: Do Not Disturb has been on since Dec 11" (or "since yesterday"): what the push after a lapse says first. */
export function lapseLine(lapsed: readonly QuietHold[]): string | null {
  const first = [...lapsed].sort((a, b) => a.outsideSince! - b.outsideSince!)[0]
  if (!first) return null
  const day = dayDate(first.outsideSince!)
  return `${first.reason || 'Quiet'} has been on since ${day}, so Walnut sends to your phone again.`
}
