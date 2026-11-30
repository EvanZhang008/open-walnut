/**
 * The words for a send gate that is shut (plugins/send-gate-words.ts), each said by what the person can do about it
 * (review round 4, M1). The real steps of the leader switch come from docs/reference/leader-switch.md "Setting it up".
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LEADER_SWITCH_DOC_URL, sendGateMenuWords, sendGateWords } from '../../../src/core/plugins/send-gate-words.js'

describe('sendGateWords', () => {
  it('not set up: names the step and links the guide section', () => {
    const w = sendGateWords('not-set-up', 'Mail')
    expect(w.words).toBe('Mail can run on another machine once the leader switch is set up: it is what lets Walnut count each send once, so nothing is sent twice.')
    expect(w.link).toEqual({ label: 'How to set up the leader switch', href: LEADER_SWITCH_DOC_URL })
    // The link names a section that exists.
    const doc = fs.readFileSync(path.resolve(__dirname, '../../../docs/reference/leader-switch.md'), 'utf8')
    expect(doc).toMatch(/^## Setting it up$/m)
    expect(LEADER_SWITCH_DOC_URL).toMatch(/docs\/reference\/leader-switch\.md#setting-it-up$/)
  })

  it('set up but waiting for the permission: try again, no link', () => {
    expect(sendGateWords('waiting', 'Mail')).toEqual({ words: 'Waiting for Walnut to reach the machines that confirm it can send, then try again.' })
  })

  it('a trial: finish moving Walnut', () => {
    expect(sendGateWords('trial', 'Mail')).toEqual({ words: 'Finish moving Walnut, then try again.' })
  })

  it('the menu line is one short fact for every reason', () => {
    for (const why of ['not-set-up', 'waiting', 'trial'] as const) expect(sendGateMenuWords(why)).toBe("Unavailable: Walnut can't prevent duplicate sends from a second machine right now.")
  })
})
