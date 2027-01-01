/**
 * Which calls a leader's restart holds for its next run, and for how long
 * (src/providers/leader-restart-hold.ts; the daemon's use: leader-restart-hold-twins-e2e.test.ts).
 */
import { describe, it, expect } from 'vitest'
import {
  LEADER_DROP_GRACE_MS, LEADER_RESTART_HOLD_MS, createLeaderStopMarks, heldCallStep, leaderDropGraceMs, linkDropHoldMs, leaderLinksAtStart, leaderLinksText, leaderRestartHoldMs, leaderTakesCalls, needsLeaderAnswer, restartHoldUntil,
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
  it('says until when an announced restart is waited for, and nothing of a drop nobody announced', () => {
    const m = marks()
    m.note('/w/a', 100, 300)
    expect(m.announcedUntil('/w/a', 200)).toBeUndefined()
    m.note('/w/b', 100)
    expect([m.announcedUntil('/w/b/', 200), m.announcedUntil('/w/b', 1_100), m.announcedUntil(undefined, 200)]).toEqual([1_100, undefined, undefined])
  })
})

/**
 * 2026-12-06: at a deploy the server's links closed 1 to 10 ms after the stop's signal, so the
 * notice reached a host only by luck (none for 21 hours of deploys on one host), and a call made in
 * such a restart came back `needs_leader`. A link that drops with no notice while its leader took
 * calls is held for a short grace.
 */
describe('a leader\'s link that drops with no notice', () => {
  const drop = { saidStops: false, tookCalls: true, leaderTakes: false, windowMs: 90_000, graceMs: 30_000 }
  it('holds its Walnut\'s calls for the grace when the close is what ended the leader taking calls', () => {
    expect(linkDropHoldMs(drop)).toBe(30_000)
  })
  it('holds for the whole window after a notice, whether or not it still took calls', () => {
    expect(linkDropHoldMs({ ...drop, saidStops: true })).toBe(90_000)
    expect(linkDropHoldMs({ ...drop, saidStops: true, tookCalls: false })).toBe(90_000)
  })
  it('holds nothing when a leader of the Walnut still takes calls (another link of the run, the next run)', () => {
    expect(linkDropHoldMs({ ...drop, leaderTakes: true })).toBeNull()
    expect(linkDropHoldMs({ ...drop, saidStops: true, leaderTakes: true })).toBeNull()
  })
  it('holds nothing for a leader that took no calls before the close (silent already, never bound), or with the grace off', () => {
    expect(linkDropHoldMs({ ...drop, tookCalls: false })).toBeNull()
    expect(linkDropHoldMs({ ...drop, graceMs: 0 })).toBeNull()
  })
  it('the grace is 30 s, a test may set its own (0 turns it off), and it never outlasts the window', () => {
    expect(LEADER_DROP_GRACE_MS).toBe(30_000)
    expect(leaderDropGraceMs(undefined, 90_000)).toBe(30_000)
    expect(leaderDropGraceMs('', 90_000)).toBe(30_000)
    expect(leaderDropGraceMs('junk', 90_000)).toBe(30_000)
    expect(leaderDropGraceMs('-5', 90_000)).toBe(30_000)
    expect(leaderDropGraceMs('2000', 90_000)).toBe(2_000)
    expect(leaderDropGraceMs('0', 90_000)).toBe(0)
    expect(leaderDropGraceMs('600000', 90_000)).toBe(90_000)
    expect(leaderDropGraceMs(undefined, 3_000)).toBe(3_000)
  })
  it('a grace mark ends at the grace, a later shorter note never cuts a window already running, and the call is held to the mark\'s end', () => {
    const m = createLeaderStopMarks({ windowMs: () => 90_000, sameWalnut: (a, b) => a === b })
    m.note('/w/a', 1_000, 30_000)
    expect(m.until('/w/a', 2_000)).toBe(31_000)
    expect(m.latest('/w/a', 30_999)).toBe(1_000)
    expect(m.latest('/w/a', 31_000)).toBeUndefined()
    expect(m.until('/w/a', 31_000)).toBeUndefined()
    // A notice, then the link's drop judged as one with no notice (it never is, but the order must not matter).
    m.note('/w/b', 1_000)
    m.note('/w/b', 1_500, 30_000)
    expect(m.until('/w/b', 2_000)).toBe(91_000)
    expect(m.latest('/w/b', 2_000)).toBe(1_500)
    // A stopping daemon hands on the Walnuts held for the window, never one held only for a grace.
    expect(m.walnuts(2_000)).toEqual(['/w/b'])
    // The hold of a call follows the mark's own end, not the window from the mark.
    expect(restartHoldUntil({ ...base, markAt: 1_000, markUntil: 31_000, deadline: 500_000 })).toBe(31_000)
    expect(restartHoldUntil({ ...base, markAt: 1_000, markUntil: 31_000, now: 31_000, deadline: 500_000 })).toBeNull()
    expect(restartHoldUntil({ ...base, markAt: 1_000, deadline: 500_000 })).toBe(91_000)
  })
})

describe('an announced restart whose time is over', () => {
  it('is known until a leader takes calls again or announces the next one; a drop nobody announced never is one', () => {
    const m = createLeaderStopMarks({ windowMs: () => 90_000, sameWalnut: (a, b) => a === b })
    m.note('/w/a', 1_000)
    m.note('/w/b', 1_000, 30_000)
    expect([m.announcedOver('/w/a', 90_999), m.announcedOver('/w/a', 91_000), m.announcedOver('/w/b', 91_000)]).toEqual([false, true, false])
    m.note('/w/a', 100_000)
    expect([m.announcedUntil('/w/a', 100_001), m.announcedOver('/w/a', 100_001), m.announcedOver('/w/a', 190_000)]).toEqual([190_000, false, true])
    m.clear('/w/a')
    expect(m.announcedOver('/w/a', 190_001)).toBe(false)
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
