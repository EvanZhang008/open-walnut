/**
 * The standby copy's own part in its host's Details (web/.../leader/standby-part-model.ts): shown on the host that
 * keeps it, to a window that may act, on the main Walnut; once a stop went through, when it stopped; the stop's
 * confirm says what stopping loses, or why the read back could not show it safe.
 */
import { describe, expect, it } from 'vitest'
import type { LeaderHostsFacts } from '@/api/leader-hosts'
import { holdsHere, keptLine, readBackWords, refusalLine, STOP_HELP, stoppedLine, takeoverOffUnconfirmed } from '@/components/settings/sections/leader/standby-part-model'

const at = new Date(2026, 11, 3, 21, 52).getTime()
const facts = (over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
  on: true, canAct: true,
  here: { machine: 'm-a', name: 'home-mac', leads: true, permit: null },
  standby: { host: 'devbox', dir: '/srv/standby', behindS: 2 } as LeaderHostsFacts['standby'],
  ...over,
})

describe('the standby copy\'s part', () => {
  it('on the host that keeps it, for a window that acts on the main Walnut only', () => {
    expect(holdsHere(facts(), 'devbox')).toBe(true)
    expect(holdsHere(facts(), 'spare-box')).toBe(false)
    expect(holdsHere(facts({ canAct: false }), 'devbox')).toBe(false)
    expect(holdsHere(facts({ here: { machine: 'm-a', name: 'x', leads: false, permit: null } }), 'devbox')).toBe(false)
    expect(holdsHere({ on: false }, 'devbox')).toBe(false)
  })

  it('after a stop: when, on that host only, and only while it keeps no copy', () => {
    const stopped = facts({ standby: null, standbyStop: { stopped: true, host: 'devbox', at, readBack: null } })
    expect(stoppedLine(stopped, 'devbox')).toBe('Stopped at 9:52 PM: no takeover will start from it. The copy stays here until you delete it. To keep a copy again, set standby in config.yaml.')
    expect(stoppedLine(stopped, 'spare-box')).toBeNull()
    expect(stoppedLine(facts({ standbyStop: { stopped: true, host: 'devbox', at, readBack: null } }), 'devbox')).toBeNull()
    expect(stoppedLine(facts({ standby: null, standbyStop: { stopped: false, host: 'devbox', at, code: 'active', why: 'x', takeoverTurnedOff: false } }), 'devbox')).toBeNull()
  })

  it('a stop that did not go through: what still runs, the takeover off by now, a refusal as it is, no answer as not known', () => {
    const why = "no witness answered the read back of Alpha box's watch"
    expect(refusalLine({ kind: 'read-back', why, takeoverOff: false }, 'Alpha box')).toBe(`Not stopped: Alpha box has not confirmed it won't take over (${why}). The copy still runs.`)
    // Off here is not off there: what this server did is said apart from what the standby has not confirmed.
    expect(refusalLine({ kind: 'read-back', why, takeoverOff: true }, 'Alpha box')).toBe(`Not stopped: Alpha box has not confirmed it won't take over (${why}). Your main Walnut turned the automatic takeover off for it. The copy still runs.`)
    expect(refusalLine({ kind: 'refused', why: 'A stop of the standby copy is running now: wait for it to end.' }, 'Alpha box')).toBe('A stop of the standby copy is running now: wait for it to end.')
    expect(refusalLine({ kind: 'unknown', why: 'Failed to fetch' }, 'Alpha box')).toBe("Can't tell whether the stop went through: Failed to fetch. Stop the copy again to find out.")
  })

  it('the takeover row while a stop waits on the standby: off here, not confirmed there (the hook\'s refusal or the server\'s last stop)', () => {
    const waiting = { stopped: false, host: 'devbox', at, code: 'no-note', why: 'x', takeoverTurnedOff: true } as LeaderHostsFacts['standbyStop']
    expect(takeoverOffUnconfirmed(facts({ standbyStop: waiting }), 'devbox', 'Alpha box', null)).toBe('Turned off here for the stop. Not confirmed by Alpha box yet.')
    expect(takeoverOffUnconfirmed(facts(), 'devbox', 'Alpha box', { kind: 'read-back', why: 'x', takeoverOff: true })).toBe('Turned off here for the stop. Not confirmed by Alpha box yet.')
    // It was off before the stop, the stop was for another host, or it went through: the row says its own words.
    expect(takeoverOffUnconfirmed(facts({ standbyStop: { ...waiting!, takeoverTurnedOff: false } as LeaderHostsFacts['standbyStop'] }), 'devbox', 'Alpha box', null)).toBeNull()
    expect(takeoverOffUnconfirmed(facts({ standbyStop: { ...waiting!, host: 'spare-box' } as LeaderHostsFacts['standbyStop'] }), 'devbox', 'Alpha box', null)).toBeNull()
    expect(takeoverOffUnconfirmed(facts(), 'devbox', 'Alpha box', { kind: 'unknown', why: 'x' })).toBeNull()
  })

  it('the stop row\'s help fits a help line (ui-words HELP_MAX, 120)', () => {
    expect(STOP_HELP.length).toBeLessThanOrEqual(120)
  })

  it('the copy kept here: how far behind, and where', () => {
    expect(keptLine(facts())).toBe('Kept here: 2 s behind, in /srv/standby.')
    expect(keptLine(facts({ standby: { host: 'devbox', dir: '/srv/standby', behindS: null } as LeaderHostsFacts['standby'] }))).toBe('Kept here: no copy landed yet, in /srv/standby.')
  })

  it('each read back the server could not show safe, in the page\'s name of the host', () => {
    const name = 'Alpha box'
    expect(readBackWords({ code: 'active', step: 'watching' }, name)).toBe("at its last check, Alpha box's watch still watches to take over")
    expect(readBackWords({ code: 'active', step: 'started' }, name)).toBe("at its last check, Alpha box's watch was taking over")
    for (const code of ['unknown-machine', 'unreached', 'no-note', 'stale', 'ahead', 'not-yet']) expect(readBackWords({ code }, name), code).toContain('Alpha box')
    expect(readBackWords({ code: 'new-one', why: 'as the server says' }, name)).toBe('as the server says')
  })
})

