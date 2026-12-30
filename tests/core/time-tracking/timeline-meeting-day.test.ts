/**
 * An invented meeting day, second by second, through the timeline sources and the
 * stores: a 14:00-14:45 meeting whose Zoom call runs to 15:20, with Chrome and
 * Walnut in front for part of it, leases whose 60 s tails run on into Zoom, and the
 * Mac idle at the end. A separate block of test data has a browser stream that is
 * not a call, whose WebRTC connection macOS logs like a call's.
 *
 * Three requirements: a meeting follows its call past the calendar end, so the
 * overrun is not an ad-hoc call; a lease's tail over Zoom does not count as Walnut,
 * so the time on the call with nothing else on screen is not too low; and a browser
 * stream is not an ad-hoc call.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-timeline-meeting-day'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { buildTimeline } from '../../../src/core/time-tracking/timeline/build.js'
import { registerCoreTimelineSources } from '../../../src/core/time-tracking/timeline/core-sources.js'
import { loadMeetingContext } from '../../../src/core/time-tracking/timeline/meeting-context.js'
import { registerTimelineSource } from '../../../src/core/time-tracking/timeline/registry.js'
import { WALNUT_DESKTOP_BUNDLE_ID } from '../../../src/core/time-tracking/outside-view.js'
import { DEFAULT_WORK_HOURS } from '../../../src/core/time-tracking/work-hours.js'
import { systemTz } from '../../../src/core/health/day-key.js'
import type { TimelineRange, TimelineSourceResult } from '../../../src/core/time-tracking/timeline/types.js'

const D = '2026-01-14'
const at = (h: number, m: number, s = 0): number => new Date(2026, 0, 14, h, m, s).getTime()
const iso = (ms: number): string => new Date(ms).toISOString()

/** Foreground samples every 5 s, as the sampler banks them. */
function front(from: number, to: number, app: string, bundleId: string, host?: string): string[] {
  const out: string[] = []
  for (let t = from; t < to; t += 5_000) out.push(JSON.stringify({ date: D, ts: iso(t), durationMs: 5_000, app, bundleId, ...(host ? { host } : {}) }))
  return out
}
const lease = (ms: number): string => JSON.stringify({ date: D, ts: iso(ms), durationMs: 60_000, kind: 'chat' })

/** A host whose WebRTC connection is a stream, not a call. */
const STREAM_HOST = 'remotedesktop.google.com'

const calendar = async (_r: TimelineRange): Promise<TimelineSourceResult> => ({
  segments: [
    { start: at(14, 0), end: at(14, 45), kind: 'meeting', label: 'Seed list review', confidence: 'planned', detail: { eventId: 'E-review' } },
    { start: at(17, 0), end: at(17, 30), kind: 'meeting', label: 'Later sync', confidence: 'planned', detail: { eventId: 'E-later' } },
  ],
})

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const tt = path.join(WALNUT_HOME, 'time-tracking')
  await fs.mkdir(path.join(tt, 'outside', 'calls'), { recursive: true })
  await fs.writeFile(path.join(tt, 'outside', 'calls', `${D}.jsonl`), [
    { t: 'cov', start: iso(at(0, 0)), end: iso(at(23, 59)), src: 'log' },
    { t: 'call', app: 'Google Chrome', start: iso(at(10, 0)), end: iso(at(11, 30)), src: 'log' },
    { t: 'call', app: 'zoom.us', start: iso(at(14, 0)), end: iso(at(15, 20)), src: 'log' },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n')
  await fs.writeFile(path.join(tt, 'outside', `${D}.jsonl`), [
    ...front(at(10, 0), at(10, 3), 'Google Chrome', 'com.google.Chrome', 'discord.com'),
    ...front(at(10, 3), at(11, 30), 'Google Chrome', 'com.google.Chrome', STREAM_HOST),
    ...front(at(14, 0), at(14, 5), 'zoom.us', 'us.zoom.xos'),
    ...front(at(14, 5), at(14, 30), 'Google Chrome', 'com.google.Chrome', 'example.org'),
    ...front(at(14, 30), at(14, 45), 'Walnut', WALNUT_DESKTOP_BUNDLE_ID),
    ...front(at(14, 45), at(15, 0), 'zoom.us', 'us.zoom.xos'),
    ...front(at(15, 0), at(15, 10), 'Walnut', WALNUT_DESKTOP_BUNDLE_ID),
    ...front(at(15, 10), at(15, 17), 'zoom.us', 'us.zoom.xos'),
    // 15:17-15:20: the Mac idle, the call still on.
  ].join('\n') + '\n')
  const clicks = [
    ...Array.from({ length: 14 }, (_, i) => at(14, 30 + i)), at(14, 44, 30), // the last tail runs 30 s into Zoom
    at(15, 0), at(15, 2), at(15, 4), at(15, 6), at(15, 8, 30), at(15, 9, 50), // the last tail runs 50 s into Zoom
  ]
  await fs.writeFile(path.join(tt, `${D}.jsonl`), clicks.map(lease).join('\n') + '\n')
  registerCoreTimelineSources()
  registerTimelineSource('testcal', { id: 'meetings', label: 'Test meetings', lane: 'activity', priority: 50, segments: calendar })
})

async function day() {
  const answer = await buildTimeline(D, D, {
    workHours: DEFAULT_WORK_HOURS, workHoursSource: 'default', tz: systemTz(), nowMs: at(23, 0),
    meetings: (range) => loadMeetingContext(range, calendar, []),
  })
  return answer.days[0]!
}

describe('a meeting whose call ran past its slot, second by second', () => {
  it('follows the call to its end, and counts the time with nothing else on screen', async () => {
    const d = await day()
    const review = d.plan.find((p) => p.title === 'Seed list review')!
    // On the call 14:00-15:20: 80 min, 35 of them past the calendar end.
    expect(review).toMatchObject({ attendance: 'attended', attendanceBasis: 'call', callMin: 80, attendedMin: 80, overrunMin: 35 })
    // Other work: Chrome 25 + Walnut 15 (14:30-14:45) + Walnut 10 (15:00-15:10) = 50.
    // The rest is Zoom in front (27) and the idle Mac (3): 30.
    expect(review).toMatchObject({ otherWorkMin: 50, meetingMin: 30 })
    expect(d.summary).toMatchObject({ callMin: 80, adHocCallMin: 0, attendedMeetingMin: 80, meetingMin: 30 })
  })

  it('a browser stream is not a call: the calls source names it, the site keeps the screen time', async () => {
    const answer = await buildTimeline(D, D, {
      workHours: DEFAULT_WORK_HOURS, workHoursSource: 'default', tz: systemTz(), nowMs: at(23, 59),
      meetings: (range) => loadMeetingContext(range, calendar, []),
    })
    const d = answer.days[0]!
    expect(d.summary).toMatchObject({ callMin: 80, adHocCallMin: 0 })
    expect(answer.sources.find((s) => s.id === 'calls')?.note).toContain(`${STREAM_HOST} 90 min`)
    const streamBlocks = d.blocks.filter((b) => b.kind === 'screen' && Date.parse(b.start) < at(12, 0))
    expect(streamBlocks.reduce((s, b) => s + (b.top ?? []).filter((t) => t.label.startsWith(STREAM_HOST)).reduce((x, t) => x + t.min, 0), 0)).toBeGreaterThanOrEqual(83)
  })

  it('a lease tail that ran on into Zoom is Zoom\'s, not Walnut\'s', async () => {
    const d = await day()
    const walnutMs = d.blocks.filter((b) => b.kind === 'screen')
      .flatMap((b) => b.top ?? []).filter((t) => t.kind === 'walnut').reduce((s, t) => s + t.min, 0)
    expect(walnutMs).toBe(25)
  })
})
