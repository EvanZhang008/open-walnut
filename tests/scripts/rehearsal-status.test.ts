/**
 * The rehearsal's read of a machine's leader status (scripts/leader-switch/rehearsal.ts status). After a switch the old
 * machine's address answers as the new leader's console, with the new leader's own status: that says nothing of whether
 * the old machine acts, so it reads as not known (null) with the console named, never as "does not act" (review of
 * 2026-12-01); oneLeader then reads that machine's own may-act log (actsByItsLog).
 */
import { describe, expect, it } from 'vitest'
import { status } from '../../scripts/leader-switch/rehearsal.js'

const A = { id: 'machine-a', home: '/a/home' } as never
const answering = (json: unknown) => ({ api: async () => ({ status: 200, json }) }) as never

describe('status at a machine\'s address', () => {
  it('its own answer: whether it acts; a console of another machine: not known, the console named', async () => {
    expect(await status(answering({ machine: 'machine-a', permit: { mayAct: true, state: 'leading' } }), A)).toEqual({ mayAct: true, state: 'leading' })
    expect(await status(answering({ machine: 'machine-b', permit: { mayAct: true, state: 'leading' } }), A)).toEqual({ mayAct: null, state: 'console of machine-b', console: 'machine-b' })
    expect(await status(answering(null), A)).toBeNull()
  })
})
