/**
 * Many host links lost at once are one event of this machine (its CPU, its walnut-net, its network) or
 * of what those hosts share, not one broken link per host. 2026-12-31 20:44Z: a starved Mac's
 * walnut-net was ended and 59 links dropped in 9 seconds. Each host's own alarm rightly stayed quiet
 * (one loss each), and every line about it was told once per host, so a log alarm rang on the volume.
 *
 * TOGETHER_HOSTS different hosts lost within TOGETHER_WINDOW_MS are one cut: noteLinkLost says so once
 * (link-lost-metric.ts counts it under `host.links_cut{cause=together}`), and until
 * TOGETHER_LASTS_MS after the last of them, a warn about the link of a host it took is told once for all
 * of them (logging/outage-repeat.ts). Losses with a plan or a signal behind them never come here.
 *
 * The memory lives on globalThis, as outage-repeat.ts's does: a plugin bundle has its own copy of this
 * module. Leaf module: no imports.
 */

/** Different hosts lost close together that make one cut. Fewer are told host by host. */
export const TOGETHER_HOSTS = 5
/** How close together. The same as ONE_CUT_MS: each link is found dead at its own moment. */
export const TOGETHER_WINDOW_MS = 2 * 60_000
/** How long after its last loss a cut still explains a host link's failure (the redials under way). */
export const TOGETHER_LASTS_MS = 5 * 60_000

const KEY = Symbol.for('open-walnut.linksLostTogether')
/** `lost`: hosts lost within the window. `cut`: the latest cut, the hosts it took and its last loss. */
interface Memory { lost: Map<string, number>; cut: { startedAt: number; lastAt: number; hosts: Set<string> } | null }
type GlobalWithMemory = { [KEY]?: Memory }
function memory(): Memory {
  const g = globalThis as GlobalWithMemory
  return (g[KEY] ??= { lost: new Map(), cut: null })
}

/**
 * `host`'s link was lost with no plan behind it. How many hosts the cut took when this loss makes a new
 * one, else null. It goes on while that many hosts are lost within each TOGETHER_WINDOW_MS: an outage whose
 * links are found dead in batches is one cut, however long it lasts.
 */
export function noteLinkLost(host: string, now = Date.now()): number | null {
  const m = memory()
  for (const [h, at] of m.lost) if (now - at >= TOGETHER_WINDOW_MS) m.lost.delete(h)
  m.lost.set(host, now)
  // Also for a cut going on: one host that flaps after it never keeps it open.
  if (m.lost.size < TOGETHER_HOSTS) return null
  if (m.cut && now - m.cut.lastAt < TOGETHER_WINDOW_MS) {
    m.cut.lastAt = now
    m.cut.hosts.add(host)
    return null
  }
  m.cut = { startedAt: now, lastAt: now, hosts: new Set(m.lost.keys()) }
  return m.lost.size
}

/** When the cut that took `host` began, while it may still explain that link's failures; else null. */
export function cutOfHost(host: string, now = Date.now()): number | null {
  const { cut } = memory()
  return cut && cut.hosts.has(host) && now - cut.lastAt < TOGETHER_LASTS_MS ? cut.startedAt : null
}

/** Tests only. */
export function resetLinksLostTogetherForTest(): void {
  delete (globalThis as GlobalWithMemory)[KEY]
}
