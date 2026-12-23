/**
 * A task that shipped a change (ships.ts) and completes with nothing naming what real use should show
 * (a usage_watch watch, or an exemption saying why nothing can) is recorded as closed unwatched. No
 * close is refused for it, whoever closes: until 2026-12-23 the task's own close was, which cost every
 * small land a form to fill. On only with the `real_use_watch` experiment (runtime.ts startRealUse).
 */
import { lastShipOf } from './ships.js'
import { listWatches, newWatch, putWatch, type Watch } from './watches.js'

const HOUR_MS = 3_600_000

/** Whether a watch covers the ship: set after it (or just before, in the same work) and checking at least an hour past it. */
function coversShip(w: Watch, shipAt: number): boolean {
  if (w.state === 'exempt') return w.createdAt >= shipAt - 24 * HOUR_MS
  if (w.state === 'dropped' || w.state === 'unwatched') return false
  return w.checkAt >= shipAt + HOUR_MS && w.createdAt >= shipAt - 24 * HOUR_MS
}

/** One `unwatched` row per ship, so the Real Use page shows the gap. Null when nothing was recorded. */
export function noteClosedUnwatched(taskId: string, now = Date.now()): Watch | null {
  const ship = lastShipOf(taskId)
  if (!ship) return null
  const mine = listWatches({ taskId })
  if (mine.some((w) => (w.state === 'unwatched' && w.createdAt >= ship.at) || coversShip(w, ship.at))) return null
  const w = newWatch({ taskId, targets: [], checks: {}, who: 'this task', shipAt: ship.at, checkAt: now, createdAt: now, state: 'unwatched', by: 'closed' })
  putWatch(w)
  return w
}
