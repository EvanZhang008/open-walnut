/**
 * Guard over every kind of letter Walnut writes itself (walnut-letters/registry.ts): each says whether
 * its send may join another open letter (kind.ts `matter`), and fails here until it does. Only a sign-in
 * kind does, by its machine (credentialAsk), and it closes its letters only through archiveAlertLetter,
 * which keeps another sender's letter it joined. A letter's words never fold it into another.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-letter-matter', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { WALNUT_LETTER_KINDS } from '../../src/core/human-inbox/walnut-letters/registry.js'
import { MAC_BATTERY_LOW } from '../../src/core/human-inbox/walnut-letters/mac-battery-low.js'
import { letterOpKey } from '../../src/core/human-inbox/walnut-letters/kind.js'
import { sendLetterOnce, getLetter, archiveAlertLetter } from '../../src/core/human-inbox/store.js'
import { wipeInbox } from '../helpers/wipe-inbox.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')

beforeEach(async () => {
  await wipeInbox(WALNUT_HOME)
})

describe('every kind of Walnut letter says whether it may join another', () => {
  for (const kind of WALNUT_LETTER_KINDS) {
    it(`${kind.id}`, () => {
      const m = kind.matter
      expect(m, `${kind.id}: declare matter in its kind file (kind.ts MatterRule)`).toBeTruthy()
      expect(('signIn' in m ? m.signIn : m.none).trim(), `${kind.id}: say why in a sentence`).toBeTruthy()
    })
  }
})

const SIGN_IN = WALNUT_LETTER_KINDS.filter((k) => 'signIn' in k.matter)

describe('letters that only sound alike stay two letters', () => {
  it('an agent\'s letter about the battery and the battery alert\'s own, in either order', async () => {
    const r = MAC_BATTERY_LOW.render('en', MAC_BATTERY_LOW.samples[0]!)
    const alert = (n: number) => sendLetterOnce({ subject: r.subject, type: MAC_BATTERY_LOW.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: letterOpKey(MAC_BATTERY_LOW.id, `episode-${n}`), quiet: true })
    const agent = (n: number) => sendLetterOnce({ subject: `The battery of box-one is low and its charger is too weak: please plug in another charger (${n})`, type: 'review', markdown: 'Details below.', sender: { sessionId: 'session-agent', taskId: 'task-agent' } }, { quiet: true })
    const sent = [await agent(1), await alert(1), await agent(2)]
    expect(sent.map((s) => s.duplicate)).toEqual([false, false, false])
    expect(new Set(sent.map((s) => s.letter.id)).size).toBe(3)
    // Its retry is its own letter again, and its close leaves the agent's alone.
    expect((await alert(1)).letter.id).toBe(sent[1]!.letter.id)
    expect(await archiveAlertLetter({ opKey: letterOpKey(MAC_BATTERY_LOW.id, 'episode-1') }, { reason: 'Nothing waits on it.' })).toBe('archived')
    expect((await getLetter(sent[0]!.letter.id))?.archived).toBe(false)
  })
})

/** The send sites of a kind's callers: `sendLetterOnce({ ... }` up to its options. */
function sendCalls(src: string): string[] {
  return [...src.matchAll(/sendLetterOnce\(\{[\s\S]*?\}, \{/g)].map((m) => m[0])
}

describe('a sign-in kind sends with its machine, so the sign-in fold takes it', () => {
  for (const kind of SIGN_IN) {
    it(`${kind.id}`, () => {
      for (const caller of kind.callers) {
        const calls = sendCalls(read(caller))
        expect(calls.length, `${caller}: no sendLetterOnce call found`).toBeGreaterThan(0)
        for (const call of calls) expect(call, `${caller}: pass credentialAsk (its machine and kind)`).toMatch(/credentialAsk:/)
      }
    })
  }
})

describe('an alert closes the letters it sent or joined only through archiveAlertLetter', () => {
  for (const kind of SIGN_IN) {
    it(`${kind.id}`, () => {
      for (const caller of kind.callers) {
        const src = read(caller)
        expect(src, `${caller}: close through archiveAlertLetter (store.ts), never setArchived or settleLetter`).not.toMatch(/\b(?:setArchived|settleLetter|archiveLettersWhere)\(/)
        expect(src).toMatch(/archiveAlertLetter\(/)
      }
    })
  }
})
