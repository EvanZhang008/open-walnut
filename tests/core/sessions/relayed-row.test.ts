/**
 * The row a relayed Follow up's answer is delivered as (src/core/sessions/relayed-row.ts) takes the
 * relay's fate, and the phone's stop fence only in the session the phone sent to. Every delivery that
 * carries such a row spreads these options (tests/core/org/thread-follow-up-paths-guard.test.ts).
 */
import { describe, it, expect } from 'vitest'
import { relayedRowOpts } from '../../../src/core/sessions/relayed-row.js'

describe('relayedRowOpts', () => {
  const r = { messageId: 'qm-mobile-orchard01', sessionId: 'sess-orchard', stopFence: 'stop-3' }

  it('a row into the session the phone sent to takes the fate and the phone\'s stop fence', () => {
    expect(relayedRowOpts(r, 'sess-orchard')).toEqual({ relayTaken: true, stopFence: 'stop-3' })
    expect(relayedRowOpts({ ...r, stopFence: null }, 'sess-orchard')).toEqual({ relayTaken: true, stopFence: null })
  })

  it('a row into another session (the letter\'s origin) takes the fate, never that session\'s fence check', () => {
    expect(relayedRowOpts(r, 'sess-greenhouse')).toEqual({ relayTaken: true })
  })

  it('no relay: nothing', () => {
    expect(relayedRowOpts(undefined, 'sess-orchard')).toEqual({})
  })
})
