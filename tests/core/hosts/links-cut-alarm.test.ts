/**
 * A machine that keeps cutting its own host links is told about, though no single host's alarm counts
 * those losses. 2026-12-23 14:42Z to 16:09Z: a plugged-in Mac slept nine times, every loss read
 * 'after-signal', no alarm rang.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LINKS_CUT_METRIC, ONE_CUT_MS, noteLinksCut, resetLinksCutForTest } from '../../../src/core/hosts/links-cut-count.js'
import { resetMetrics, snapshot } from '../../../src/core/observability/metrics.js'
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js'
import { healthSeriesNamesOf } from '../../../src/core/health-monitor/collect.js'
import { MINUTE_MS, evaluateAlarm, indexRows } from '../../../src/core/health-monitor/evaluate.js'
import { countLinkLost } from '../../../src/providers/link-lost-metric.js'
import { clearThawReader, hostWokeWithin, noteHostSignal, setThawReader } from '../../../src/providers/daemon-reconnect-cause.js'

const counted = (cause: string) => snapshot().series.find((s) => s.name === LINKS_CUT_METRIC && s.labels?.cause === cause)?.count ?? 0
const against = { onAc: true, neverSleepsOnPower: true, lidSleeps: false }
const open = async () => against
const T = Date.parse('2026-12-23T14:42:34Z')

afterEach(() => { resetMetrics(); resetLinksCutForTest(); vi.useRealTimers() })

describe('noteLinksCut', () => {
  it('counts one cut for all the links of one wake, and the next wake again', async () => {
    expect(await noteLinksCut(true, T + 1_000, open)).toBe('sleep')
    expect(await noteLinksCut(true, T + 6_000, open)).toBeNull()    // the next hosts, and the network signal after the wake
    expect(await noteLinksCut(true, T + 606_000, open)).toBe('sleep')
    expect(counted('sleep')).toBe(2)
  })

  it.each([
    ['the Mac runs on battery', { onAc: false }],
    ['its own setting lets it sleep on power', { neverSleepsOnPower: false }],
    ['the closed lid put it to sleep', { lidSleeps: true }],
    ['nothing can be read (another system)', { onAc: null, neverSleepsOnPower: null, lidSleeps: null }],
  ])('leaves out a sleep when %s', async (_why, set) => {
    expect(await noteLinksCut(true, T, async () => ({ ...against, ...set }))).toBeNull()
    expect(counted('sleep')).toBe(0)
  })

  it('counts a network change apart, whatever the power settings say', async () => {
    expect(await noteLinksCut(false, T, async () => { throw new Error('not read') })).toBe('network')
    expect([counted('sleep'), counted('network')]).toEqual([0, 1])
  })

  it('a wake its tick has not noted yet is a wake, and an old one is not', () => {
    const thawed = () => true
    expect(hostWokeWithin(ONE_CUT_MS)).toBe(false)
    setThawReader(thawed)
    expect(hostWokeWithin(ONE_CUT_MS)).toBe(true)
    clearThawReader(thawed)
    noteHostSignal(T, 'wake')
    expect([hostWokeWithin(ONE_CUT_MS, T + 5_000), hostWokeWithin(ONE_CUT_MS, T + ONE_CUT_MS)]).toEqual([true, false])
  })

  it('every loss countLinkLost leaves out as after-signal reaches it', async () => {
    noteHostSignal(Date.now() - ONE_CUT_MS * 2, 'network')
    expect(countLinkLost('clouddev', { afterSignal: true })).toBe('after-signal')
    expect(countLinkLost('olddev', { afterSignal: true })).toBe('after-signal')
    await vi.waitFor(() => expect(counted('network')).toBe(1))
  })
})

describe('the alarms', () => {
  const state = (id: string, cause: string, minutesAgo: number[]) => {
    const key = `${LINKS_CUT_METRIC}{cause=${cause}}`
    const rows = Array.from({ length: 120 }, (_, i) => 120 - i).map((ago) => ({ t: T - (T % MINUTE_MS) - ago * MINUTE_MS, v: minutesAgo.includes(ago) ? { [key]: 1 } : {} }))
    return evaluateAlarm(builtinAlarm(id)!, indexRows(rows as never), key, T).state
  }

  it('ring on the morning of 2026-12-23 by its fourth sleep, not on three, and not on old ones', () => {
    expect(healthSeriesNamesOf(LINKS_CUT_METRIC)).toContain(LINKS_CUT_METRIC)
    expect(state('host.asleep', 'sleep', [23, 13, 8, 1])).toBe('ALARM')
    expect(state('host.asleep', 'sleep', [23, 13, 8])).toBe('OK')
    expect(state('host.asleep', 'sleep', [100, 90, 80, 70])).toBe('OK')
    const hour = [50, 40, 30, 20, 10, 5, 1]
    expect(state('host.network_flaps', 'network', [...hour, ...hour.map((m) => m + 60)])).toBe('ALARM')
    expect(state('host.network_flaps', 'network', hour)).toBe('OK') // one bad hour is a bad network, as for host.link
  })

  it('file a fix task: somebody hears of it', () => {
    for (const id of ['host.asleep', 'host.network_flaps']) expect(builtinAlarm(id)!.action.then).toBe('fix-task')
  })
})
