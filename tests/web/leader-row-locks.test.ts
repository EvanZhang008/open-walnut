/**
 * A host row's keys a running leader switch holds (web/.../leader/row-locks.ts): Edit, Turn off and Remove say why,
 * by the host's part in the switch (it goes there, or it keeps a witness); nothing with the experiment off, no switch
 * named, or a host the switch does not need.
 */
import { describe, expect, it } from 'vitest'
import type { LeaderHostsFacts } from '@/api/leader-hosts'
import { rowLocks } from '@/components/settings/sections/leader/row-locks'
import type { Names } from '@/components/settings/sections/leader/leader-hosts-model'

const names = { host: (a: string) => (a === 'devbox' ? 'Alpha box' : a) } as unknown as Names
const facts = (over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
  on: true,
  switch: { host: 'devbox' } as LeaderHostsFacts['switch'],
  switchNeeds: { devbox: { target: true, witnesses: [] }, 'spare-box': { witnesses: ['w3'] } },
  ...over,
})

describe('rowLocks', () => {
  it('a host keeping a witness: Edit and the cutting keys, each with why', () => {
    expect(rowLocks(facts(), 'spare-box', names)).toEqual({
      edit: 'Its address and sign-in wait too: a change could cut the link to witness 3.',
      cut: 'Waits for the switch to Alpha box to end: spare-box keeps witness 3, which the switch needs.',
    })
  })

  it('the host the switch goes to, by its row name', () => {
    expect(rowLocks(facts(), 'devbox', names)).toEqual({
      edit: 'Its address and sign-in wait too: a change could cut the link to Alpha box.',
      cut: 'Waits for the switch to Alpha box to end: it is moving your main Walnut there.',
    })
  })

  it('nothing for another host, with no switch, or with the experiment off', () => {
    expect(rowLocks(facts(), 'home-pc', names)).toBeNull()
    expect(rowLocks(facts({ switchNeeds: null }), 'spare-box', names)).toBeNull()
    expect(rowLocks({ on: false }, 'spare-box', names)).toBeNull()
    expect(rowLocks(null, 'spare-box', names)).toBeNull()
  })
})
