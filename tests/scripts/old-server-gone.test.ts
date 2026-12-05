/** The rehearsal reads the old home after the old server's exit, not in the milliseconds of its closing (scripts/leader-switch/old-server-gone.ts). */
import { describe, expect, it } from 'vitest'
import { waitOldServerGone, type OldLeaderStatus } from '../../scripts/leader-switch/old-server-gone.js'

const seq = (...answers: Array<OldLeaderStatus | Error>) => {
  let i = 0
  return async () => { const a = answers[Math.min(i++, answers.length - 1)]!; if (a instanceof Error) throw a; return a }
}
const fast = { everyMs: 1, sleep: async () => {} }

describe('waitOldServerGone', () => {
  it('waits while the server still answers as the stopping leader, and is done when nothing answers', async () => {
    const r = await waitOldServerGone(seq({ state: 'stopping' }, { state: 'stopping' }, new Error('ECONNREFUSED')), fast)
    expect(r).toMatchObject({ gone: true, via: 'down' })
  })

  it('is done when the handed-over home answers as a standby', async () => {
    const r = await waitOldServerGone(seq({ state: 'stopping' }, { state: 'standby' }), fast)
    expect(r).toMatchObject({ gone: true, via: 'standby' })
  })

  it('gives up at its bound and says so (the read then happens anyway, and the check names it)', async () => {
    const r = await waitOldServerGone(async () => ({ state: 'leading' }), { boundMs: 20, everyMs: 5 })
    expect(r).toMatchObject({ gone: false, via: 'timeout' })
  })

  it('reads the status first: a server that is already gone does not wait', async () => {
    let calls = 0
    const r = await waitOldServerGone(async () => { calls++; return null }, fast)
    expect(calls).toBe(1)
    expect(r.gone).toBe(true)
  })
})
