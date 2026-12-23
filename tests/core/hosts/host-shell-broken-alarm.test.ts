/**
 * A host that can run no command fails every trigger check on it, and none of those triggers' tasks is
 * told (fault host_shell). So the health monitor must hear of the host: the server counts each such
 * failure under it (core/hosts/shell-broken-count.ts) and the built-in alarm `host.shell_broken` files
 * one fix task for the host (2026-12-22: 22 triggers failed on one dev host in five minutes).
 *
 * Covered: the counter is collected and the alarm reads it per host; the incident's five minutes ring it;
 * one failed start does not; it clears once the host runs commands. That the server counts a real event
 * is tests/e2e/trigger-health.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { HOST_SHELL_BROKEN_METRIC, countHostShellBroken } from '../../../src/core/hosts/shell-broken-count.js'
import { resetMetrics, snapshot } from '../../../src/core/observability/metrics.js'
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js'
import { healthSeriesNamesOf } from '../../../src/core/health-monitor/collect.js'
import { MINUTE_MS, evaluateAlarm, indexRows, parseSeriesKey, seriesKeyOf } from '../../../src/core/health-monitor/evaluate.js'

const T0 = Date.parse('2026-12-22T22:45:00Z')
const KEY = seriesKeyOf(HOST_SHELL_BROKEN_METRIC, { host: 'clouddev' })
const def = builtinAlarm('host.shell_broken')!

/** The state at T0 with `n` failures in the minute `minutesAgo` before it. */
function stateWith(failures: Record<number, number>): string {
  const rows = Array.from({ length: 30 }, (_, i) => 30 - i).map((ago) => ({ t: T0 - ago * MINUTE_MS, v: failures[ago] ? { [KEY]: failures[ago] } : {} }))
  return evaluateAlarm(def, indexRows(rows as never), KEY, T0).state
}

afterEach(() => resetMetrics())

describe('host.shell_broken', () => {
  it('is counted per host, collected, and read by a built-in alarm that files a fix task', () => {
    countHostShellBroken('clouddev')
    countHostShellBroken('clouddev')
    countHostShellBroken('olddev')
    const of = (host: string) => snapshot().series.find((s) => s.name === HOST_SHELL_BROKEN_METRIC && s.labels?.host === host)?.count
    expect([of('clouddev'), of('olddev')]).toEqual([2, 1])
    expect(healthSeriesNamesOf(HOST_SHELL_BROKEN_METRIC)).toContain(HOST_SHELL_BROKEN_METRIC)
    expect(parseSeriesKey(def.metric)).toEqual({ name: HOST_SHELL_BROKEN_METRIC, labels: { host: '*' } })
    expect(def).toMatchObject({ kind: 'counter', action: { then: 'fix-task' } })
  })

  it('rings on failures in two of three periods, never on one failed start, and clears when they stop', () => {
    expect(stateWith({ 7: 11, 6: 7, 4: 6, 3: 6 })).toBe('ALARM')
    expect(stateWith({ 3: 1 })).toBe('OK')
    expect(stateWith({ 25: 11, 21: 6 })).toBe('OK')
  })
})
