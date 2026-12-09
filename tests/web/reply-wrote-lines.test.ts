/**
 * A reply's extra thread lines (web/src/components/sessions/reply-wrote-lines.ts, experiment
 * reply_turn_threads): never a second line for the thread the row already draws.
 */
import { describe, it, expect } from 'vitest'
import { wroteLinesBeside } from '../../web/src/components/sessions/reply-wrote-lines.js'

const beds = { id: 'th-0a1b2c3d4e5f', title: 'Raised beds' }
const hose = { id: 'th-1b2c3d4e5f60', title: 'Leaking hose' }

describe('wroteLinesBeside', () => {
  it('leaves out the thread whose line the row already draws', () => {
    expect(wroteLinesBeside([beds, hose], beds)).toEqual([hose])
    expect(wroteLinesBeside([beds], beds)).toBeUndefined()
  })
  it('keeps every line when the row draws none, and none when the turn wrote none', () => {
    expect(wroteLinesBeside([beds, hose], undefined)).toEqual([beds, hose])
    expect(wroteLinesBeside(undefined, beds)).toBeUndefined()
    expect(wroteLinesBeside([], undefined)).toBeUndefined()
  })
})
