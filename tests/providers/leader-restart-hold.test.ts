/**
 * Which calls a leader's restart holds for its next run, and for how long
 * (src/providers/leader-restart-hold.ts; the daemon's use: leader-restart-hold-twins-e2e.test.ts).
 */
import { describe, it, expect } from 'vitest'
import {
  LEADER_RESTART_HOLD_MS, createLeaderStopMarks, heldCallStep, leaderLinksAtStart, leaderLinksText, leaderRestartHoldMs, leaderTakesCalls, needsLeaderAnswer, restartHoldUntil,
} from '../../src/providers/leader-restart-hold.js'

const needsMac = { ok: false, error: { code: 'needs_leader', message: 'This needs your Mac', detail: { final: true } } }
const base = {
  answer: needsMac, never: false, backupLeads: false, leaderTakes: false, markAt: 1_000,
  now: 2_000, deadline: 60_000, windowMs: 90_000, minRelayMs: 8_000,
}

describe('needsLeaderAnswer: the answers that ran nothing and need the leader', () => {
  it('the daemon\'s or the follower\'s needs_leader, its API\'s too, and no server connected', () => {
    expect(needsLeaderAnswer(needsMac)).toBe(true)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'api_error', api: { code: 'needs_leader' } } })).toBe(true)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'hub_unreachable' } })).toBe(true)
    // An older client's call with no server: held too (nothing was sent).
    expect(restartHoldUntil({ ...base, answer: { ok: false, error: { code: 'hub_unreachable', detail: { why: 'no_server' } } } })).toBe(60_000 - 8_000)
  })
  it('never a success, an answer that may have run, a daemon stopping or the host service starting', () => {
    expect(needsLeaderAnswer({ ok: true })).toBe(false)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'hub_timeout' } })).toBe(false)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'server_restarting' } })).toBe(false)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'hub_unreachable', detail: { stopping: true } } })).toBe(false)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'needs_leader', detail: { why: 'service_starting' } } })).toBe(false)
    expect(needsLeaderAnswer({ ok: false, error: { code: 'not_found' } })).toBe(false)
  })
})

describe('restartHoldUntil: held vs passed on', () => {
  it('holds a call that needs the leader after it said it stops, until the window or the call\'s last relay', () => {
    expect(restartHoldUntil(base)).toBe(60_000 - 8_000)
    expect(restartHoldUntil({ ...base, deadline: 500_000 })).toBe(1_000 + 90_000)
  })
  it('passes the answer on without a notice, once the window passed, or with no time left', () => {
    expect(restartHoldUntil({ ...base, markAt: undefined })).toBeNull()
    expect(restartHoldUntil({ ...base, now: 1_000 + 90_000, deadline: 500_000 })).toBeNull()
    expect(restartHoldUntil({ ...base, deadline: 2_000 + 8_000 })).toBeNull()
  })
  it('passes on a client that chose not to wait, a companion that leads, a leader that takes calls, another answer', () => {
    expect(restartHoldUntil({ ...base, never: true })).toBeNull()
    expect(restartHoldUntil({ ...base, backupLeads: true })).toBeNull()
    expect(restartHoldUntil({ ...base, leaderTakes: true })).toBeNull()
    expect(restartHoldUntil({ ...base, answer: { ok: false, error: { code: 'hub_timeout' } } })).toBeNull()
  })
})

describe('leaderTakesCalls: the next run takes calls only once its handover is over', () => {
  it('a target with no handover pending takes calls; one still taking this host\'s journal does not, nor no target', () => {
    expect(leaderTakesCalls({ target: true, pendingHandover: false })).toBe(true)
    expect(leaderTakesCalls({ target: true, pendingHandover: true })).toBe(false)
    expect(leaderTakesCalls({ target: false, pendingHandover: false })).toBe(false)
  })
  it('a call answered between the bind and the handover\'s end is still held', () => {
    const leaderTakes = leaderTakesCalls({ target: true, pendingHandover: true })
    expect(restartHoldUntil({ ...base, leaderTakes })).toBe(60_000 - 8_000)
    expect(heldCallStep({ leaderTakes, backupLeads: false, now: 5, until: 10 })).toBe('wait')
    expect(heldCallStep({ leaderTakes: leaderTakesCalls({ target: true, pendingHandover: false }), backupLeads: false, now: 5, until: 10 })).toBe('go')
  })
})

describe('heldCallStep', () => {
  it('goes once a leader takes calls, waits until its hold ends, then goes as before', () => {
    expect(heldCallStep({ leaderTakes: true, backupLeads: false, now: 5, until: 10 })).toBe('go')
    expect(heldCallStep({ leaderTakes: true, backupLeads: false, now: 50, until: 10 })).toBe('go')
    expect(heldCallStep({ leaderTakes: false, backupLeads: false, now: 5, until: 10 })).toBe('wait')
    expect(heldCallStep({ leaderTakes: false, backupLeads: false, now: 10, until: 10 })).toBe('over')
  })
  it('the companion taking the lead sends a held call on at once, never after the window', () => {
    expect(heldCallStep({ leaderTakes: false, backupLeads: true, now: 5, until: 10 })).toBe('go')
    expect(restartHoldUntil({ ...base, backupLeads: true })).toBeNull()
  })
})

describe('leaderRestartHoldMs', () => {
  it('is 90 s, or a test\'s shorter window, never under 500 ms or over 90 s', () => {
    expect(leaderRestartHoldMs(undefined)).toBe(LEADER_RESTART_HOLD_MS)
    expect(leaderRestartHoldMs('3000')).toBe(3_000)
    expect(leaderRestartHoldMs('100')).toBe(LEADER_RESTART_HOLD_MS)
    expect(leaderRestartHoldMs('900000')).toBe(LEADER_RESTART_HOLD_MS)
    expect(leaderRestartHoldMs('junk')).toBe(LEADER_RESTART_HOLD_MS)
  })
})

describe('createLeaderStopMarks', () => {
  const marks = () => createLeaderStopMarks({ windowMs: () => 1_000, sameWalnut: (a, b) => !!a && !!b && a.replace(/\/+$/, '') === b.replace(/\/+$/, '') })
  it('a mark is its Walnut\'s only, by the latest notice or drop, within the window', () => {
    const m = marks()
    m.note('/w/a', 100)
    m.note('/w/a/', 400)
    expect(m.size()).toBe(1)
    expect(m.latest('/w/a', 500)).toBe(400)
    expect(m.latest('/w/b', 500)).toBeUndefined()
    expect(m.latest(undefined, 500)).toBeUndefined()
    expect(m.latest('/w/a', 1_400)).toBeUndefined()
    expect(m.size()).toBe(0)
  })
  it('a leader of the Walnut taking calls again clears its mark', () => {
    const m = marks()
    m.note('/w/a', 100)
    m.note('/w/b', 100)
    m.clear('/w/a')
    expect(m.latest('/w/a', 200)).toBeUndefined()
    expect(m.latest('/w/b', 200)).toBe(100)
  })
})

describe('leaderLinksText / leaderLinksAtStart: the daemon\'s own restart', () => {
  it('the next daemon, starting within the window, holds the Walnuts whose leaders were linked', () => {
    const text = leaderLinksText(10_000, ['/w/a', '/w/b', '/w/a'])
    expect(leaderLinksAtStart(text, 12_000, 90_000)).toEqual(['/w/a', '/w/b'])
  })
  it('none for a file older than the window, a missing, unreadable or foreign one, or one from the future', () => {
    const text = leaderLinksText(10_000, ['/w/a'])
    expect(leaderLinksAtStart(text, 100_000, 90_000)).toEqual([])
    expect(leaderLinksAtStart(null, 12_000, 90_000)).toEqual([])
    expect(leaderLinksAtStart('{not json', 12_000, 90_000)).toEqual([])
    expect(leaderLinksAtStart(JSON.stringify({ v: 2, at: 10_000, walnuts: ['/w/a'] }), 12_000, 90_000)).toEqual([])
    expect(leaderLinksAtStart(JSON.stringify({ v: 1, at: 10_000, walnuts: ['/w/a', 3, ''] }), 12_000, 90_000)).toEqual(['/w/a'])
    expect(leaderLinksAtStart(text, 1_000, 90_000)).toEqual([])
    // The window's end is out.
    expect(leaderLinksAtStart(text, 100_000, 90_000)).toEqual([])
    expect(leaderLinksAtStart(text, 99_999, 90_000)).toEqual(['/w/a'])
  })
  it('at most 64 Walnuts, written or read', () => {
    const many = Array.from({ length: 80 }, (_, i) => `/w/${i}`)
    expect(leaderLinksAtStart(leaderLinksText(10_000, many), 12_000, 90_000)).toHaveLength(64)
    expect(leaderLinksAtStart(JSON.stringify({ v: 1, at: 10_000, walnuts: many }), 12_000, 90_000)).toHaveLength(64)
  })
  it('the marks hand on the Walnuts still marked, pruned by age', () => {
    const m = createLeaderStopMarks({ windowMs: () => 1_000, sameWalnut: (a, b) => a === b })
    m.note('/w/a', 100)
    m.note('/w/b', 900)
    expect(m.walnuts(1_200)).toEqual(['/w/b'])
  })
})
