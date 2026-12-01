/**
 * The words for a send gate that is shut (plugins/send-gate-words.ts), each said by what the person can do about it
 * (review round 4, M1). A leader with no leader switch counts the sends itself (leader/switch/local-sends.ts), so no
 * reason asks for the switch to be set up.
 */
import { describe, expect, it } from 'vitest'
import { sendGateMenuWords, sendGateWords } from '../../../src/core/plugins/send-gate-words.js'

describe('sendGateWords', () => {
  it('no reason asks for the leader switch to be set up, and none carries a link', () => {
    for (const why of ['waiting', 'trial', 'isolated'] as const) {
      const w = sendGateWords(why, 'Mail')
      expect(w).not.toHaveProperty('link')
      expect(w.words).not.toMatch(/set up|leader switch/i)
    }
  })

  it('a copy of the data: it never changes the real accounts', () => {
    expect(sendGateWords('isolated', 'Mail')).toEqual({ words: 'This Walnut is a test copy of your data and never changes your real accounts, so it cannot count a send from another machine.' })
  })

  it('the leader switch is set up but the permission is not held: try again', () => {
    expect(sendGateWords('waiting', 'Mail')).toEqual({ words: 'Waiting for Walnut to reach the machines that confirm it can send, then try again.' })
  })

  it('a trial: finish moving Walnut', () => {
    expect(sendGateWords('trial', 'Mail')).toEqual({ words: 'Finish moving Walnut, then try again.' })
  })

  it('the menu line is one short fact for every reason', () => {
    for (const why of ['waiting', 'trial', 'isolated'] as const) expect(sendGateMenuWords(why)).toBe("Unavailable: Walnut can't prevent duplicate sends from a second machine right now.")
  })
})
