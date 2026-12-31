/**
 * Calls from macOS power assertions: the two pmset parsers (on synthetic lines in
 * the exact shapes macOS prints), which assertions count as a call, the interval
 * math, and the live collector's state machine.
 */

import { describe, expect, it } from 'vitest'
import {
  callAppSet, callSessions, callSiteSet, coveredMs, createLogFolder, isCallAssertion, mergeCalls, mergeSpans, notACallHost,
  parseAssertionsNow, uncovered,
  MAX_CALL_MS,
} from '../../../src/core/time-tracking/calls.js'
import {
  applyLiveSample, emptyLiveState, flushLiveState, COVERAGE_BREAK_MS, PERSIST_EVERY_MS,
} from '../../../src/core/time-tracking/calls-collector.js'

const APPS = callAppSet()
const MIN = 60_000

// Shapes copied from `pmset -g log` (tabs and the trailing [System: ...] included).
const logLine = (stamp: string, pid: number, app: string, verb: string, type: string, name: string, age: string, id: string): string =>
  `${stamp} -0700 Assertions          \tPID ${pid}(${app}) ${verb} ${type} "${name}" ${age}  id:0x0x${id} [System: PrevIdle PrevDisp DeclUser kDisp]          `

describe('isCallAssertion', () => {
  it('a call app keeping the display awake is a call', () => {
    expect(isCallAssertion('zoom.us', 'NoDisplaySleepAssertion', 'Describe Activity Type', APPS)).toBe(true)
    expect(isCallAssertion('Microsoft Teams', 'PreventUserIdleDisplaySleep', 'Call in progress', APPS)).toBe(true)
  })
  it('housekeeping and media are not calls', () => {
    expect(isCallAssertion('Slack', 'PreventSystemSleep', 'Preparing update', APPS)).toBe(false)
    expect(isCallAssertion('zoom.us', 'NoDisplaySleepAssertion', 'Downloading update', APPS)).toBe(false)
    expect(isCallAssertion('Google Chrome', 'NoDisplaySleepAssertion', 'Video Wake Lock', APPS)).toBe(false)
    expect(isCallAssertion('Google Chrome', 'NoIdleSleepAssertion', 'Playing audio', APPS)).toBe(false)
    // A call app holding a SYSTEM (not display) assertion is background work.
    expect(isCallAssertion('zoom.us', 'PreventSystemSleep', 'Describe Activity Type', APPS)).toBe(false)
  })
  it('any process holding a WebRTC call counts (a browser call, a huddle)', () => {
    expect(isCallAssertion('Google Chrome', 'PreventUserIdleSystemSleep', 'WebRTC has active PeerConnections', APPS)).toBe(true)
  })
  it('the user can add a call app by process name, case-insensitively', () => {
    const apps = callAppSet(['MyCallApp', 42, '', 'x'.repeat(200)])
    expect(isCallAssertion('mycallapp', 'NoDisplaySleepAssertion', 'meeting', apps)).toBe(true)
    expect(apps.has('x'.repeat(200))).toBe(false)
  })
})

describe('parseAssertionsNow', () => {
  const NOW = Date.parse('2026-01-05T18:30:00.000Z')
  const text = [
    '2026-01-05 11:30:00 -0700 ',
    'Assertion status system-wide:',
    '   PreventUserIdleDisplaySleep    1',
    'Listed by owning process:',
    '   pid 101(powerd): [0x0000000100000001] 02:00:00 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  ',
    '   pid 40001(zoom.us): [0x0000000100000002] 00:30:00 PreventUserIdleDisplaySleep named: "Describe Activity Type"  ',
    '\tTimeout will fire in 3600 secs Action=TimeoutActionRelease',
    '   pid 40002(caffeinate): [0x0000000100000003] 02:00:00 PreventUserIdleDisplaySleep named: "caffeinate command-line tool"  ',
    '   pid 9(zoom.us): [0x1] 99:00:00 PreventUserIdleDisplaySleep named: "stuck"  ',
  ].join('\n')

  it('finds the open call and dates its start from its age', () => {
    expect(parseAssertionsNow(text, NOW, APPS)).toEqual([{ app: 'zoom.us', key: '40001:0x0000000100000002', startMs: NOW - 30 * MIN }])
  })
  it('an assertion held longer than a call can last is ignored', () => {
    expect(parseAssertionsNow(text, NOW, APPS).some((c) => c.startMs < NOW - MAX_CALL_MS)).toBe(false)
  })
})

describe('createLogFolder', () => {
  const ms = (local: string): number => Date.parse(`${local}-07:00`)

  it('pairs Created and Released by assertion id, and ignores other apps', () => {
    const f = createLogFolder(APPS)
    f.push('PM ASL data store: /var/log/powermanagement')
    f.push(logLine('2026-01-05 09:00:00', 40001, 'zoom.us', 'Created', 'NoDisplaySleepAssertion', 'Describe Activity Type', '00:00:00', '500000001'))
    f.push(logLine('2026-01-05 09:15:00', 40001, 'zoom.us', 'Summary', 'NoDisplaySleepAssertion', 'Describe Activity Type', '00:15:00', '500000001'))
    f.push(logLine('2026-01-05 10:00:00', 40003, 'Slack', 'Created', 'PreventSystemSleep', 'Preparing update', '00:00:00', '700000002'))
    f.push(logLine('2026-01-05 10:30:00', 40001, 'zoom.us', 'Released', 'NoDisplaySleepAssertion', 'Describe Activity Type', '01:30:00', '500000001'))
    const out = f.finish(ms('2026-01-05T20:00:00'))
    expect(out.calls).toEqual([{ app: 'zoom.us', startMs: ms('2026-01-05T09:00:00'), endMs: ms('2026-01-05T10:30:00') }])
    expect(out.span).toEqual([ms('2026-01-05T09:00:00'), ms('2026-01-05T20:00:00')])
  })

  it('a Summary whose Created rotated out opens the call at its age; ClientDied closes it', () => {
    const f = createLogFolder(APPS)
    f.push(logLine('2026-01-03 10:45:00', 4001, 'zoom.us', 'Summary', 'NoDisplaySleepAssertion', 'Describe Activity Type', '00:45:00', '500000003'))
    f.push(logLine('2026-01-03 11:00:00', 4001, 'zoom.us', 'ClientDied', 'NoDisplaySleepAssertion', 'Describe Activity Type', '01:00:00', '500000003'))
    expect(f.finish(ms('2026-01-03T12:00:00')).calls).toEqual([{ app: 'zoom.us', startMs: ms('2026-01-03T10:00:00'), endMs: ms('2026-01-03T11:00:00') }])
  })

  it('a call still open at the end of the log runs to the end (it is running now)', () => {
    const f = createLogFolder(APPS)
    f.push(logLine('2026-01-09 14:00:00', 40004, 'zoom.us', 'Created', 'NoDisplaySleepAssertion', 'Describe Activity Type', '00:00:00', '500000004'))
    const end = ms('2026-01-09T14:10:00')
    expect(f.finish(end).calls).toEqual([{ app: 'zoom.us', startMs: ms('2026-01-09T14:00:00'), endMs: end }])
  })

  it('a Released with no Created and a torn line are ignored', () => {
    const f = createLogFolder(APPS)
    f.push(logLine('2000-01-01 01:00:00', 1, 'zoom.us', 'Released', 'NoDisplaySleepAssertion', 'Call in progress', '00:01:00', 'abc'))
    f.push(logLine('2000-01-01 01:01:00', 1, 'zoom.us', 'Created', 'NoDisplaySleepAssertion', 'Call in progress', '00:00:00', 'abc').slice(0, 66))
    expect(f.finish(ms('2000-01-01T02:00:00')).calls).toEqual([])
  })
})

describe('callSessions', () => {
  it('keeps back-to-back calls apart and joins the records of one call', () => {
    const at = (m: number, sec = 0) => m * MIN + sec * 1_000
    const sessions = callSessions([
      // Three calls back to back, with gaps of only a few seconds between the app's assertions.
      { app: 'zoom.us', startMs: at(0), endMs: at(30) },
      { app: 'zoom.us', startMs: at(30, 7), endMs: at(60) },
      { app: 'zoom.us', startMs: at(60, 5), endMs: at(90) },
      // The live sampler's record of the first call: its start a second off, persisted twice.
      { app: 'zoom.us', startMs: at(0, 1), endMs: at(20) },
      { app: 'zoom.us', startMs: at(0, 1), endMs: at(30, 1) },
      { app: 'FaceTime', startMs: at(10), endMs: at(11) },
    ])
    expect(sessions).toEqual([
      { app: 'zoom.us', startMs: at(0), endMs: at(30, 1) },
      { app: 'FaceTime', startMs: at(10), endMs: at(11) },
      { app: 'zoom.us', startMs: at(30, 7), endMs: at(60) },
      { app: 'zoom.us', startMs: at(60, 5), endMs: at(90) },
    ])
    // mergeCalls welds them into one, which is right for "time on calls" and wrong for "which meeting".
    expect(mergeCalls(sessions).filter((c) => c.app === 'zoom.us')).toHaveLength(1)
  })
})

describe('notACallHost', () => {
  const SITES = callSiteSet()
  const conn = { app: 'Google Chrome', startMs: 0, endMs: 100 * MIN }
  const tab = (from: number, to: number, host?: string, app = 'Google Chrome') => ({ app, startMs: from * MIN, endMs: to * MIN, ...(host ? { host } : {}) })

  it('a known real-time streaming site in front for most of the connection is not a call, even with a call site briefly in front', () => {
    expect(notACallHost(conn, [tab(0, 5, 'meet.google.com'), tab(5, 95, 'play.geforcenow.com'), tab(95, 100, 'example.org')], SITES)).toBe('play.geforcenow.com')
  })
  it('a call joined from its page and then left for a doc is still a call', () => {
    expect(notACallHost(conn, [tab(-1, 2, 'meet.google.com'), tab(2, 90, 'docs.example.org')], SITES)).toBeNull()
  })
  it('with no call site in front, the site seen most is what it was for, the Mac idle after it included', () => {
    expect(notACallHost(conn, [tab(0, 60, 'board.example.org')], SITES)).toBe('board.example.org')
    // A video site that streams peer to peer, its tab left playing while the Mac sat idle.
    expect(notACallHost(conn, [tab(-2, 1, 'video.example.org'), tab(1, 2, 'other.example.org')], SITES)).toBe('video.example.org')
  })
  it('a call site in front, an unreadable tab, another browser, or a real-time site under half: a call', () => {
    expect(notACallHost(conn, [tab(0, 100, 'app.zoom.us')], SITES)).toBeNull()
    expect(notACallHost(conn, [tab(0, 100)], SITES)).toBeNull()
    expect(notACallHost(conn, [tab(0, 100, 'play.geforcenow.com', 'Safari')], SITES)).toBeNull()
    expect(notACallHost(conn, [tab(-1, 1, 'meet.google.com'), tab(1, 49, 'play.geforcenow.com')], SITES)).toBeNull()
    // Samples from before the lead are not this connection's.
    expect(notACallHost(conn, [tab(-10, -3, 'video.example.org')], SITES)).toBeNull()
  })
  it('a user\'s own call site counts, subdomains included', () => {
    const own = callSiteSet(['*.meet.example.org', 42])
    expect(notACallHost(conn, [tab(0, 100, 'room1.meet.example.org')], SITES)).toBe('room1.meet.example.org')
    expect(notACallHost(conn, [tab(0, 100, 'room1.meet.example.org')], own)).toBeNull()
  })
})

describe('interval math', () => {
  it('mergeCalls joins one app\'s pieces a few seconds apart, never across apps', () => {
    const merged = mergeCalls([
      { app: 'zoom.us', startMs: 0, endMs: 10 * MIN },
      { app: 'zoom.us', startMs: 10 * MIN + 7_000, endMs: 20 * MIN },
      { app: 'FaceTime', startMs: 5 * MIN, endMs: 6 * MIN },
      { app: 'zoom.us', startMs: 30 * MIN, endMs: 30 * MIN }, // empty
    ])
    expect(merged).toEqual([
      { app: 'zoom.us', startMs: 0, endMs: 20 * MIN },
      { app: 'FaceTime', startMs: 5 * MIN, endMs: 6 * MIN },
    ])
  })

  it('coveredMs and uncovered agree and add up to the span', () => {
    const merged = mergeSpans([[10, 20], [15, 30], [40, 50], [60, 70]])
    expect(merged).toEqual([[10, 30], [40, 50], [60, 70]])
    expect(coveredMs(0, 100, merged)).toBe(40)
    expect(uncovered(0, 100, merged)).toEqual([[0, 10], [30, 40], [50, 60], [70, 100]])
    expect(coveredMs(45, 65, merged)).toBe(10)
    expect(uncovered(45, 65, merged)).toEqual([[50, 60]])
    expect(uncovered(12, 18, merged)).toEqual([])
  })
})

describe('applyLiveSample', () => {
  const T = 1_800_000_000_000
  const seen = (startMs: number) => [{ app: 'zoom.us', key: '1:0xa', startMs }]
  const parse = (lines: Array<{ line: string }>) => lines.map((l) => JSON.parse(l.line) as Record<string, string>)

  it('writes a call when it appears, again every few minutes, and at its last sighting when it ends', () => {
    const st = emptyLiveState()
    let lines = parse(applyLiveSample(st, seen(T - 10 * MIN), T))
    expect(lines).toEqual([{ t: 'call', app: 'zoom.us', start: new Date(T - 10 * MIN).toISOString(), end: new Date(T).toISOString(), src: 'live' }])
    expect(parse(applyLiveSample(st, seen(T - 10 * MIN), T + 30_000))).toEqual([])
    lines = parse(applyLiveSample(st, seen(T - 10 * MIN), T + PERSIST_EVERY_MS))
    expect(lines.filter((l) => l.t === 'call')).toEqual([expect.objectContaining({ end: new Date(T + PERSIST_EVERY_MS).toISOString() })])
    lines = parse(applyLiveSample(st, [], T + PERSIST_EVERY_MS + 30_000))
    expect(lines.filter((l) => l.t === 'call')).toEqual([expect.objectContaining({ end: new Date(T + PERSIST_EVERY_MS).toISOString() })])
    expect(st.open.size).toBe(0)
  })

  it('a failed sample closes the coverage stretch and the open calls', () => {
    const st = emptyLiveState()
    applyLiveSample(st, seen(T), T)
    applyLiveSample(st, seen(T), T + 30_000)
    const lines = parse(applyLiveSample(st, null, T + 60_000))
    expect(lines).toEqual([
      { t: 'cov', start: new Date(T).toISOString(), end: new Date(T + 30_000).toISOString(), src: 'live' },
      expect.objectContaining({ t: 'call', end: new Date(T + 30_000).toISOString() }),
    ])
    expect(st.cov).toBeNull()
  })

  it('ticks far apart (the Mac slept) start a new coverage stretch', () => {
    const st = emptyLiveState()
    applyLiveSample(st, [], T)
    applyLiveSample(st, [], T + 30_000)
    const lines = parse(applyLiveSample(st, [], T + 30_000 + COVERAGE_BREAK_MS + 1))
    expect(lines).toEqual([{ t: 'cov', start: new Date(T).toISOString(), end: new Date(T + 30_000).toISOString(), src: 'live' }])
    expect(st.cov?.startMs).toBe(T + 30_000 + COVERAGE_BREAK_MS + 1)
  })

  it('flush at stop writes what is open, ending at the last sighting', () => {
    const st = emptyLiveState()
    applyLiveSample(st, seen(T), T)
    applyLiveSample(st, seen(T), T + 30_000)
    const lines = parse(flushLiveState(st))
    expect(lines.map((l) => [l.t, l.end])).toEqual([
      ['cov', new Date(T + 30_000).toISOString()],
      ['call', new Date(T + 30_000).toISOString()],
    ])
  })
})
