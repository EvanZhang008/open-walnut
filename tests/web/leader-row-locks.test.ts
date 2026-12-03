/**
 * A host row's keys the switchable leader holds (web/.../leader/row-locks.ts): while a running switch needs the host
 * (it goes there, or it keeps a witness), Edit, Turn off, Remove and its Walnut say why; the standby copy's host holds
 * Turn off and its Walnut until the copy is stopped, and its Remove reads back first; nothing with the experiment off,
 * on a server that does not lead, or for a host neither holds.
 */
import { describe, expect, it } from 'vitest'
import type { LeaderHostsFacts } from '@/api/leader-hosts'
import { holdsStandby, rowLocks } from '@/components/settings/sections/leader/row-locks'
import type { Names } from '@/components/settings/sections/leader/leader-hosts-model'

const names = { host: (a: string) => (a === 'devbox' ? 'Alpha box' : a) } as unknown as Names
const facts = (over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
  on: true,
  here: { machine: 'm-a', name: 'home-mac', leads: true, permit: null },
  standby: { host: 'devbox', dir: '/srv/standby', behindS: 2 } as LeaderHostsFacts['standby'],
  switch: { host: 'devbox' } as LeaderHostsFacts['switch'],
  switchNeeds: { devbox: { target: true, witnesses: [] }, 'spare-box': { witnesses: ['w3'] } },
  ...over,
})

describe('rowLocks', () => {
  it('a host keeping a witness of a running switch: every cutting key, each with why', () => {
    const cut = 'Turn off and Remove wait for the switch to Alpha box to end: spare-box keeps witness 3, which the switch needs.'
    expect(rowLocks(facts(), 'spare-box', names)).toEqual({
      edit: 'Its address and sign-in wait too: a change could cut the link to witness 3.',
      off: cut, remove: cut,
      walnutOff: 'Turning it off waits for the switch to Alpha box to end: spare-box keeps witness 3, which the switch needs.',
      parts: 'Updating it and its tunnel wait too: a restart could cut the link to witness 3.',
    })
  })

  it('the host the switch goes to, by its row name: the switch, not the copy, holds it', () => {
    expect(rowLocks(facts(), 'devbox', names)).toMatchObject({
      edit: 'Its address and sign-in wait too: a change could cut the link to Alpha box.',
      remove: 'Turn off and Remove wait for the switch to Alpha box to end: it is moving your main Walnut there.',
      parts: 'Updating it and its tunnel wait too: a restart could cut the link to Alpha box.',
    })
    expect(holdsStandby(facts(), 'devbox')).toBe(false)
  })

  it('the standby copy\'s host with no switch: Turn off and its Walnut wait for a stop; Edit stays; Remove reads back first', () => {
    const f = facts({ switch: null, switchNeeds: null })
    expect(rowLocks(f, 'devbox', names)).toEqual({
      edit: null, remove: null,
      off: 'Holds your standby copy: stop the copy first, in its Details (Stop...).',
      walnutOff: 'Turning it off waits until the standby copy is stopped (Stop... below): it would end the copy too.',
      parts: null,
    })
    expect(holdsStandby(f, 'devbox')).toBe(true)
    expect(rowLocks(f, 'spare-box', names)).toBeNull()
  })

  it('nothing with the experiment off, on a server that does not lead, or before the first read', () => {
    expect(rowLocks({ on: false }, 'spare-box', names)).toBeNull()
    expect(rowLocks(facts({ switchNeeds: null, here: { machine: 'm-a', name: 'x', leads: false, permit: null } }), 'devbox', names)).toBeNull()
    expect(rowLocks(null, 'devbox', names)).toBeNull()
    expect(holdsStandby({ on: false }, 'devbox')).toBe(false)
  })
})
