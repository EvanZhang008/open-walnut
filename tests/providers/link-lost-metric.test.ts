/**
 * A host link's loss counts for the "Host link keeps dropping" alarm only when the link was
 * really lost, never when this server closed it on its own way out (a deploy or an update
 * stops the server, and every link it holds goes with it). 2026-11-24: deploys alone put
 * about one loss an hour on every host, and home-pc's alarm rang on them plus a flaky link.
 *   - L1: an ordinary loss counts once for its host;
 *   - L2: a loss while this server stops is not counted and says why;
 *   - L3 (ratchet): the metric is counted in one place only, so a new way of counting it
 *     cannot skip the planned-loss rules;
 *   - L4: a loss while the daemon is being updated (by any name that reaches it) is held, and
 *     counted on reconnect unless a new daemon process serves the link;
 *   - L5: a loss of a link silent since this Mac's wake or network change is not counted.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { countLinkLost, judgeHeldLoss, LINK_LOST_METRIC } from '../../src/providers/link-lost-metric.js'
import { resetMetrics, snapshot } from '../../src/core/observability/metrics.js'
import { markServerStopping, resetServerStopping } from '../../src/core/server-stopping.js'

const ROOT = join(__dirname, '..', '..')

function lostFor(host: string): number {
  return snapshot().series.find((s) => s.name === LINK_LOST_METRIC && s.labels?.host === host)?.count ?? 0
}

afterEach(() => { resetServerStopping(); resetMetrics() })

describe('countLinkLost', () => {
  it('L1: an ordinary loss counts once for its host', () => {
    expect(countLinkLost('home-pc')).toBeNull()
    expect(lostFor('home-pc')).toBe(1)
    expect(lostFor('clouddev')).toBe(0)
  })

  it('L2: a loss while this server stops is not counted', () => {
    markServerStopping()
    expect(countLinkLost('home-pc')).toBe('server-stopping')
    expect(lostFor('home-pc')).toBe(0)
  })

  // 2026-12-02: 7 of clouddev's 27 counted losses were swaps of its daemon (most started by newdev,
  // its SSH name), 9 the Mac's sleeps and network losses.
  it('L4: a loss while this daemon is being updated, by any of its names, is held: a new daemon process on reconnect was the swap; the same one counts', () => {
    expect(countLinkLost('clouddev', { updatedBy: 'newdev' })).toBe('held-for-update')
    expect(lostFor('clouddev')).toBe(0)
    expect(judgeHeldLoss('clouddev', { by: 'newdev', instance: 'd-1' }, 'd-2')).toBe(true)    // replaced
    expect(lostFor('clouddev')).toBe(0)
    expect(judgeHeldLoss('clouddev', { by: 'newdev', instance: 'd-1' }, 'd-1')).toBe(false)   // a cut upload, a refused try
    expect(lostFor('clouddev')).toBe(1)
    expect(judgeHeldLoss('clouddev', { by: 'clouddev', instance: 'd-1' }, null)).toBe(false)  // never came back
    expect(judgeHeldLoss('clouddev', { by: 'clouddev', instance: null }, 'd-2')).toBe(false)  // unknown process
    expect(lostFor('clouddev')).toBe(3)
    markServerStopping()                                                                      // a stop lets it go uncounted
    expect(judgeHeldLoss('clouddev', { by: 'clouddev', instance: 'd-1' }, null)).toBe(false)
    expect(lostFor('clouddev')).toBe(3)
  })

  it('L5: a loss of a link that had not answered since this Mac woke or its network changed is not counted', () => {
    expect(countLinkLost('clouddev', { afterSignal: true })).toBe('after-signal')
    expect(lostFor('clouddev')).toBe(0)
    // With neither fact (updatedBy null, answered since the signal) it counts.
    expect(countLinkLost('clouddev', { updatedBy: null, afterSignal: false })).toBeNull()
    expect(lostFor('clouddev')).toBe(1)
  })

  it('L3: only link-lost-metric.ts counts host.link.lost', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) { walk(p); continue }
        if (!/\.(ts|tsx)$/.test(name)) continue
        const rel = relative(ROOT, p)
        if (rel === join('src', 'providers', 'link-lost-metric.ts')) continue
        // The health monitor names the metric to read it; that is not a count.
        if (rel === join('src', 'core', 'health-monitor', 'collect.ts')) continue
        if (/['"`]host\.link\.lost['"`]/.test(readFileSync(p, 'utf8'))) offenders.push(rel)
      }
    }
    walk(join(ROOT, 'src'))
    expect(offenders).toEqual([])
  })
})
