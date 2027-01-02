/**
 * A message that waits for its task's pod to be ready (asleep and being woken, opened, restoring
 * what was kept) leaves that wait out of its delivery time (src/providers/host-link-ledger.ts
 * notePodWaiting, src/providers/delivery-latency.ts podWait).
 *
 * The case below (invented times): a message reaches a pod just after it went to sleep, waking it
 * times out twice, a new pod is opened and restored, and it is ready 35 minutes later. The pod's
 * start is not the resume path's. What comes after it, a send held before the resume, stays
 * counted: that one is the delivery's own.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { healthSeriesNamesOf, MinuteCollector } from '../../../src/core/health-monitor/collect.js'
import { OPEN_DEADLINE_MS } from '../../../src/core/pods/manager.js'
import { isPodTrial, POD_TRIAL_TAG, POD_WAIT_METRIC } from '../../../src/core/pods/pod-wait-metric.js'
import { deliveryLatency, type OutOfPathWaits } from '../../../src/providers/delivery-latency.js'
import {
  __resetHostLinkLedgerForTest, flushHostLinkLedger, linkDownIntervals, loadHostLinkLedger,
  noteHostLinkDown, noteHostLinkUp, notePodReady, notePodWaiting, podWaitIntervals,
} from '../../../src/providers/host-link-ledger.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const at = (iso: string) => Date.parse(iso)
const total = (list: Array<{ start: number; end: number }>) => list.reduce((n, i) => n + i.end - i.start, 0)
const POD = 'pod-00000000-1111-2222-3333-444444444444'

const dirs: string[] = []
afterEach(() => {
  __resetHostLinkLedgerForTest()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('a pod that is not ready', () => {
  it('waits from the first held message to its ready, and its link coming up does not end it', () => {
    notePodWaiting(POD, at('2030-05-14T09:05:00.000Z'))
    notePodWaiting(POD, at('2030-05-14T09:11:00.000Z')) // asked again: the first start stays
    // The new pod's link is up while it still restores what was kept.
    noteHostLinkDown(POD, at('2030-05-14T09:36:00.000Z'))
    noteHostLinkUp(POD, at('2030-05-14T09:36:50.000Z'))
    notePodReady(POD, at('2030-05-14T09:40:00.000Z'))
    const from = at('2030-05-14T09:00:00Z')
    const to = at('2030-05-14T10:00:00Z')
    expect(podWaitIntervals(POD, from, to, to)).toEqual([{ start: at('2030-05-14T09:05:00.000Z'), end: at('2030-05-14T09:40:00.000Z') }])
    expect(total(linkDownIntervals(POD, from, to, to))).toBe(50_000)
    // Another host's pod is its own.
    expect(podWaitIntervals('pod-other', from, to, to)).toEqual([])
  })

  it('a wait still open when the server stopped is read back and ends at the ready', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-wait-'))
    dirs.push(d)
    const file = path.join(d, 'cache', 'host-link-ledger.json')
    await loadHostLinkLedger(file, at('2030-05-14T09:00:00Z'))
    notePodWaiting(POD, at('2030-05-14T09:05:00.000Z'))
    await flushHostLinkLedger(at('2030-05-14T09:30:00Z'))
    __resetHostLinkLedgerForTest() // the next server
    await loadHostLinkLedger(file, at('2030-05-14T09:31:00Z'))
    notePodReady(POD, at('2030-05-14T09:40:00.000Z'))
    expect(total(podWaitIntervals(POD, 0, at('2030-05-14T10:00:00Z')))).toBe(at('2030-05-14T09:40:00.000Z') - at('2030-05-14T09:05:00.000Z'))
  })

  it('a message held for a pod for 35 of its 44 minutes reads the delivery\'s own 9, not all of them', () => {
    const enqueuedAt = at('2030-05-14T09:05:00.000Z')
    const deliveredAt = at('2030-05-14T09:49:00.000Z')
    const span = (s: number, e: number) => (from: number, to: number) =>
      Math.min(to, e) > Math.max(from, s) ? [{ start: Math.max(from, s), end: Math.min(to, e) }] : []
    const waits: OutOfPathWaits = {
      slept: () => [],
      serverDown: span(at('2030-05-14T09:48:50.000Z'), at('2030-05-14T09:48:55.000Z')),
      podWait: span(at('2030-05-14T09:05:00.000Z'), at('2030-05-14T09:40:00.000Z')),
    }
    const lat = deliveryLatency([{ id: 'qm-host-pod-wait', enqueuedAt: new Date(enqueuedAt).toISOString() }], deliveredAt, undefined, waits)
    expect(lat.wallMs).toBe(2_640_000)
    expect(lat.podWaitMs).toBe(2_100_000)
    expect(lat.serverDownMs).toBe(5_000)
    // The held send from the ready to the resume is still the delivery's: it is a bug of its own.
    expect(lat.deliveryMs).toBe(2_640_000 - 2_100_000 - 5_000)
    expect(lat.deliveryMs).toBeGreaterThan(8 * 60_000)
  })
})

describe('what the pod wait covers', () => {
  const T = at('2030-05-14T09:00:00Z')
  const MIN = 60_000
  const iso = (t: number) => new Date(t).toISOString()
  const span = (s: number, e: number) => (from: number, to: number) =>
    Math.min(to, e) > Math.max(from, s) ? [{ start: Math.max(from, s), end: Math.min(to, e) }] : []

  it('a link that is down while the pod is not ready is the pod\'s wait', () => {
    const waits: OutOfPathWaits = { slept: () => [], podWait: span(T, T + 34 * MIN), linkDown: span(T + MIN, T + 36 * MIN) }
    expect(deliveryLatency([{ id: 'a', enqueuedAt: iso(T) }], T + 37 * MIN, undefined, waits))
      .toEqual({ deliveryMs: MIN, messageId: 'a', wallMs: 37 * MIN, podWaitMs: 34 * MIN, linkDownMs: 2 * MIN })
  })

  it('a message sent again after each of ten losses waits for the last one, not for all of them', () => {
    // Down for 2 minutes in every 10; each time it is queued again just before the pod is ready.
    const downs = Array.from({ length: 10 }, (_, k) => ({ start: T + k * 10 * MIN, end: T + (k * 10 + 2) * MIN }))
    const podWait = (from: number, to: number) => downs.flatMap((d) => span(d.start, d.end)(from, to))
    const row = { id: 'again', enqueuedAt: iso(T), heldSpans: [{ start: T, end: T + 91 * MIN, again: true as const }] }
    const lat = deliveryLatency([row], T + 92 * MIN, undefined, { slept: () => [], podWait })
    expect(lat).toEqual({ deliveryMs: 0, messageId: 'again', wallMs: 92 * MIN, podWaitMs: 2 * MIN, heldMs: 90 * MIN })
    // One long loss still reads whole, though the row was queued again at its end.
    const long = deliveryLatency([{ ...row, heldSpans: [{ start: T, end: T + 39 * MIN, again: true as const }] }], T + 40 * MIN, undefined, { slept: () => [], podWait: span(T + 5 * MIN, T + 40 * MIN) })
    expect(long.podWaitMs).toBe(35 * MIN)
    // Held for another reason (the person was editing it) is no earlier delivery: the pod's wait in it counts.
    const first = deliveryLatency([{ ...row, heldSpans: [{ start: T, end: T + 39 * MIN }] }], T + 40 * MIN, undefined, { slept: () => [], podWait: span(T + 5 * MIN, T + 25 * MIN) })
    expect(first.podWaitMs).toBe(20 * MIN)
  })

  it('a batch reports its longest pod wait, whichever row is its slowest', () => {
    const waits: OutOfPathWaits = { slept: () => [], podWait: span(T - MIN, T + 34 * MIN) }
    const rows = [{ id: 'old', enqueuedAt: iso(T) }, { id: 'new', enqueuedAt: iso(T + 30 * MIN) }]
    expect(deliveryLatency(rows, T + 34 * MIN + 2_000, undefined, waits)).toMatchObject({ deliveryMs: 2_000, podWaitMs: 34 * MIN })
  })
})

describe('the pod wait is still watched', () => {
  it('a delivery observes it, and the 35 minute wait rings pods.slow_wake while a normal wake does not', () => {
    expect(read('src/providers/claude-code-session.ts')).toMatch(/if \(podWaitMs !== undefined\) void taskOrNull\(target\?\.taskId\)\.then\(\(task\) => \{ if \(!isPodTrial\(task\)\) observe\(POD_WAIT_METRIC, podWaitMs\) \}\)/)
    expect(healthSeriesNamesOf(POD_WAIT_METRIC)).toEqual([POD_WAIT_METRIC])
    const c = new MinuteCollector({ dataDir: os.tmpdir() })
    c.observe(POD_WAIT_METRIC, 140_000, undefined)
    c.observe(POD_WAIT_METRIC, 2_100_000, undefined)
    expect((c as unknown as { maxes: Map<string, number> }).maxes.get(POD_WAIT_METRIC)).toBe(2_100_000)
    const alarm = BUILTIN_ALARMS.find((a) => a.metric === POD_WAIT_METRIC)!
    expect(alarm.id).toBe('pods.slow_wake')
    expect(alarm.threshold).toBe(OPEN_DEADLINE_MS)
    expect(2_100_000).toBeGreaterThan(alarm.threshold)
    expect(280_000).toBeLessThan(alarm.threshold)
  })
})

describe('a trial that breaks its pod on purpose', () => {
  it('is told by its tag alone, and a task that has none or could not be read still counts', () => {
    expect(isPodTrial({ tags: ['team:a', POD_TRIAL_TAG] })).toBe(true)
    expect(isPodTrial({ tags: ['team:a'] })).toBe(false)
    expect(isPodTrial({})).toBe(false)
    expect(isPodTrial(null)).toBe(false)
    expect(BUILTIN_ALARMS.find((x) => x.metric === POD_WAIT_METRIC)!.description).toContain(POD_TRIAL_TAG)
    expect(read('docs/reference/kubernetes-pods.md')).toContain(`"${POD_TRIAL_TAG}"`)
  })
})

describe('every pod hold opens a wait, and a pod that takes messages ends it', () => {
  it('a pod made ready ends its wait before its held messages go', () => {
    const src = read('src/core/pods/manager.ts')
    const sends = [...src.matchAll(/await sendPending\(pod\.name\)/g)]
    expect(sends.length).toBeGreaterThanOrEqual(2)
    for (const m of sends) {
      const before = src.slice(Math.max(0, m.index! - 400), m.index!)
      expect(before, `a ready pod must call notePodReady before sendPending (at offset ${m.index})`).toMatch(/notePodReady\(pod\.name\)/)
    }
  })

  it('the delivery holds for a pod only through wakeForHost, and reads the pod wait', () => {
    const session = read('src/providers/claude-code-session.ts')
    for (const m of session.matchAll(/its pod is asleep/g)) {
      expect(session.slice(Math.max(0, m.index! - 400), m.index!)).toMatch(/wakeForHost\(/)
    }
    expect(session).toMatch(/const waits: OutOfPathWaits = \{[^\n]*podWait: \(from, to\) => podWaitIntervals\(hostKey, from, to, now\)/)
  })
})
