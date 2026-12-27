/**
 * A target nobody used in the week before its watch is armed: refused, with what was used instead.
 *
 * 2026-12-27, the lead: 41 watches of three days ended Too little use on the user's Walnut. 27 of them
 * held a target of 0 uses, and 20 a tool or route nobody had used the week before either. `set` had
 * named such targets since 11-28 and armed them all the same, so the watch judged nothing. A target new
 * in the ship has no week behind it: the setter names it in `new_targets` and it is armed.
 */
import { targetOfVisitKey } from '../page-places.js'
import { routeShape } from './route-target.js'
import { placeUseOf } from './page-uses.js'
import { readHourNames, readPageUseKeys } from './store.js'
import type { QuietTarget } from './watches.js'

const HOUR_MS = 3_600_000
const WEEK_MS = 7 * 24 * HOUR_MS
/** The most names a refusal suggests, shared out between its targets. */
const NEAR = 8

const weekFrom = (now: number): number => Math.floor((now - WEEK_MS) / HOUR_MS) * HOUR_MS

/** A route's parts with its parameters' names and the `v1` left out: `/api/v1/search` and `/api/search` are one area. */
const partsOf = (path: string): string[] => routeShape(path).split('/').filter((p) => p && p !== 'v1')

/** The routes real use recorded in the last week that share the most leading parts with `METHOD /path`, its own method first, as targets. */
export function nearRoutes(want: string, now: number, most = NEAR): string[] {
  const [method, path = ''] = want.includes(' ') ? want.split(' ') : ['', want]
  const parts = partsOf(path)
  const near = new Map<string, number>()
  // The names only: no request's sums are read for a refusal's words.
  for (const name of readHourNames(weekFrom(now), 'http')) {
    if (name === want) continue
    const theirs = partsOf(name.slice(name.indexOf(' ') + 1))
    let n = 0
    while (n < parts.length && n < theirs.length && parts[n] === theirs[n]) n++
    // More than `api`: a route of the same area.
    if (n > 1) near.set(name, n)
  }
  const own = (name: string): number => (method && name.startsWith(`${method} `) ? 1 : 0)
  return [...near].sort((a, b) => b[1] - a[1] || own(b[0]) - own(a[0]) || a[0].localeCompare(b[0])).slice(0, most).map(([name]) => `route:${name}`)
}

/** What was used in the last week that is most like an unused target: routes of its area, tools sharing a word of its name, the places opened most. */
export function usedInstead(target: string, now: number, most = NEAR): string[] {
  if (target.startsWith('route:')) return nearRoutes(target.slice(6), now, most)
  if (target.startsWith('page:')) {
    return readPageUseKeys(weekFrom(now)).map((k) => ({ t: targetOfVisitKey(k), visits: placeUseOf(k, weekFrom(now), now).visits }))
      .filter((p) => p.t !== target && p.visits > 0).sort((a, b) => b.visits - a.visits || a.t.localeCompare(b.t)).slice(0, most).map((p) => p.t)
  }
  const words = new Set(target.slice(3).split('_'))
  const shared = (name: string): number => name.split('_').filter((w) => words.has(w)).length
  return readHourNames(weekFrom(now), 'op').filter((n) => `op:${n}` !== target && shared(n) > 0)
    .sort((a, b) => shared(b) - shared(a) || a.localeCompare(b)).slice(0, most).map((n) => `op:${n}`)
}

/** Why a watch on targets nobody used is not armed, and what to send instead. */
export function unusedTargetsProblem(unused: readonly QuietTarget[], now: number): string {
  const days = unused[0]!.days
  // Each target gets its share: one with many near names never leaves the others with none.
  const near = [...new Set(unused.flatMap((q) => usedInstead(q.target, now, Math.max(1, Math.floor(NEAR / unused.length)))))]
  const names = unused.map((q) => q.target)
  return `Not armed: nobody used ${names.join(', ')} in the last ${days} day${days === 1 ? '' : 's'}, so a watch there would judge nothing. `
    + `Name where the change is really used instead (the route the page calls, the op:<tool> agents call)${near.length ? `; used lately: ${near.join(', ')}` : ''}. `
    + `Only a target that is new in this ship, or seldom used by its nature, stays: send the call again with "new_targets":${JSON.stringify(names)}.`
}
