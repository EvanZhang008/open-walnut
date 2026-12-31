/**
 * Many host links lost at once are one cut: counted once, told once, and alarmed on when it keeps
 * happening. 2026-12-31 20:44Z: 59 links closed within 9 s, each host's own alarm stayed quiet (one
 * loss each), and the log spike alarm rang on the volume of one line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOGETHER_HOSTS, TOGETHER_LASTS_MS, TOGETHER_WINDOW_MS, cutOfHost, noteLinkLost, resetLinksLostTogetherForTest } from '../../../src/core/hosts/links-lost-together.js'
import { LINKS_CUT_METRIC, ONE_CUT_MS } from '../../../src/core/hosts/links-cut-count.js'
import { resetMetrics, snapshot } from '../../../src/core/observability/metrics.js'
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js'
import { MINUTE_MS, evaluateAlarm, indexRows } from '../../../src/core/health-monitor/evaluate.js'
import { countLinkLost, LINK_CLOSED_LOG_LINE, LINK_LOST_METRIC, LOST_TOGETHER_LOG_LINE } from '../../../src/providers/link-lost-metric.js'
import { linkFailureFields, markLinkFailure } from '../../../src/providers/link-failure.js'
import { createSubsystemLogger, setLogLevelTap } from '../../../src/logging/subsystem.js'
import { resetOutageRepeatsForTests } from '../../../src/logging/outage-repeat.js'

const T = Date.parse('2026-12-31T20:44:15Z')
const box = (i: number) => `box-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`
const together = () => snapshot().series.find((s) => s.name === LINKS_CUT_METRIC && s.labels?.cause === 'together')?.count ?? 0
const warns: string[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T })
  warns.length = 0
  setLogLevelTap((level, _subsystem, message) => { if (level === 'warn') warns.push(message) })
})
afterEach(() => { setLogLevelTap(null); resetMetrics(); resetLinksLostTogetherForTest(); resetOutageRepeatsForTests(); vi.useRealTimers() })

describe('noteLinkLost', () => {
  it('says a cut once, at the host that makes it one, and again only past the window', () => {
    for (let i = 0; i < TOGETHER_HOSTS - 1; i++) expect(noteLinkLost(box(i), T + i)).toBeNull()
    expect(cutOfHost(box(0), T + 10)).toBeNull()
    expect(noteLinkLost(box(TOGETHER_HOSTS - 1), T + 10)).toBe(TOGETHER_HOSTS)
    expect(noteLinkLost(box(20), T + 11)).toBeNull()
    expect([cutOfHost(box(20), T + 11), cutOfHost(box(20), T + 11 + TOGETHER_LASTS_MS), cutOfHost('box-elsewhere', T + 11)]).toEqual([T + 10, null, null])
    const later = T + 11 + TOGETHER_WINDOW_MS
    const said = Array.from({ length: TOGETHER_HOSTS }, (_, i) => noteLinkLost(box(i), later + i))
    expect(said.filter((n) => n !== null)).toHaveLength(1)
  })

  it('an outage whose links are found dead in batches, each within the window of the last, is one cut', () => {
    const said: Array<number | null> = []
    for (let batch = 0; batch < 6; batch++) for (let i = 0; i < 8; i++) said.push(noteLinkLost(box(batch * 8 + i), T + batch * (TOGETHER_WINDOW_MS - 10_000)))
    expect(said.filter((n) => n !== null)).toHaveLength(1)
  })

  it('one host that goes on flapping after a cut does not keep it open: the next cuts count', () => {
    let cuts = 0
    for (let minute = 0; minute < 30; minute++) {
      if (noteLinkLost('box-flapping', T + minute * MINUTE_MS) !== null) cuts++
      if (minute % 10 === 0) for (let i = 0; i < 8; i++) if (noteLinkLost(box(i), T + minute * MINUTE_MS + i) !== null) cuts++
    }
    expect(cuts).toBe(3)
  })

  it('one flapping host, or hosts lost far apart, are no cut', () => {
    for (let i = 0; i < 40; i++) expect(noteLinkLost('box-a', T + i * 1_000)).toBeNull()
    for (let i = 0; i < 10; i++) expect(noteLinkLost(box(i), T + (i + 1) * TOGETHER_WINDOW_MS)).toBeNull()
  })

  it('is as wide as a cut by a sleep or a network change', () => {
    expect(TOGETHER_WINDOW_MS).toBe(ONE_CUT_MS)
  })
})

describe('59 links lost in 9 seconds', () => {
  it('count one cut beside one loss per host, and each kind of line about them is told a handful of times', () => {
    const log = createSubsystemLogger('session')
    for (let i = 0; i < 59; i++) {
      vi.setSystemTime(T + i * 150)
      expect(countLinkLost(box(i))).toBeNull()
    }
    expect(together()).toBe(1)
    expect(snapshot().series.filter((s) => s.name === LINK_LOST_METRIC).map((s) => s.count)).toEqual(Array(59).fill(1))
    expect(warns).toEqual([LOST_TOGETHER_LOG_LINE])

    for (let i = 0; i < 59; i++) {
      const host = box(i)
      const down = `Connection to ${host} failed 0s ago: WebSocket connection timeout`
      log.warn('DaemonConnection: reconnect failed, will retry', { host, linkFailure: down, error: down })
      log.warn('task dir sweep failed', { host, error: `DaemonConnection not connected to ${host}` })
      log.warn('DaemonConnection: triggers push failed', { host, ...linkFailureFields(markLinkFailure(new Error(`not connected to ${host}`), 'no-link')) })
    }
    expect(warns.slice(1).sort()).toEqual(['DaemonConnection: reconnect failed, will retry', 'DaemonConnection: triggers push failed', 'task dir sweep failed'])
  })

  it('a host the cut did not take is told as its own, and the next cut is told again', () => {
    const log = createSubsystemLogger('session')
    const fail = (host: string) => log.warn('task dir sweep failed', { host, error: `DaemonConnection not connected to ${host}` })
    const cut = () => { for (let i = 0; i < 8; i++) countLinkLost(box(i)) }
    cut(); fail(box(0)); fail(box(1)); fail('box-elsewhere')
    expect(warns).toEqual([LOST_TOGETHER_LOG_LINE, 'task dir sweep failed', 'task dir sweep failed'])
    vi.setSystemTime(T + 10 * MINUTE_MS)
    cut(); fail(box(0)); fail(box(1))
    expect(warns.slice(3)).toEqual([LOST_TOGETHER_LOG_LINE, 'task dir sweep failed'])
  })

  it('a host whose link fails with no cut under way is told as its own', () => {
    const log = createSubsystemLogger('session')
    for (let i = 0; i < 3; i++) log.warn('task dir sweep failed', { host: box(i), error: `DaemonConnection not connected to ${box(i)}` })
    expect(warns).toHaveLength(3)
  })
})

describe('the alarms', () => {
  const state = (minutesAgo: number[]) => {
    const key = `${LINKS_CUT_METRIC}{cause=together}`
    const now = T - (T % MINUTE_MS)
    const rows = Array.from({ length: 120 }, (_, i) => 120 - i).map((ago) => ({ t: now - ago * MINUTE_MS, v: minutesAgo.includes(ago) ? { [key]: 1 } : {} }))
    return evaluateAlarm(builtinAlarm('host.links_together')!, indexRows(rows as never), key, T).state
  }

  it('ring on the third cut in an hour, not on one or two, and file a fix task', () => {
    expect(state([50, 30, 5])).toBe('ALARM')
    expect(state([50, 5])).toBe('OK')
    expect(state([100, 90, 80])).toBe('OK')
    expect(builtinAlarm('host.links_together')!.action.then).toBe('fix-task')
  })

  it('own the lines their counts are logged with, so no log alarm counts them again', () => {
    expect(builtinAlarm('host.link')!.logLines).toContain(`session: ${LINK_CLOSED_LOG_LINE}`)
    expect(builtinAlarm('host.links_together')!.logLines).toContain(`session: ${LOST_TOGETHER_LOG_LINE}`)
  })
})
