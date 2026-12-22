/**
 * One open letter per matter (letter-fold.ts; 2026-12-21: an agent wrote "the Mac's battery is at
 * 5%, change the charger", and 17 minutes later the battery alert wrote "the Mac's battery is at 6%,
 * plug it in" as a letter of its own).
 *
 * Guard over every kind of letter Walnut writes itself (walnut-letters/registry.ts): each says what
 * "the same thing" is (kind.ts `matter`), and fails here until it does. A `same` kind proves that
 * another sender's words about it are recognised and that its send goes into that open letter as a
 * turn, once; a `signIn` kind sends with its machine (credentialAsk), so the sign-in fold takes it;
 * and every alert of either closes its letters only through archiveAlertLetter, which keeps another
 * sender's letter it joined.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-letter-matter', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { WALNUT_LETTER_KINDS } from '../../src/core/human-inbox/walnut-letters/registry.js'
import { LETTER_LANGUAGES } from '../../src/core/human-inbox/walnut-letters/languages.js'
import { letterOpKey } from '../../src/core/human-inbox/walnut-letters/kind.js'
import { kindOfOp } from '../../src/core/human-inbox/letter-fold.js'
import { sendLetterOnce, listLetters, getLetter, archiveAlertLetter, findLetterByOp } from '../../src/core/human-inbox/store.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')

beforeEach(async () => {
  // A write the last test's events started (a reply's delivery) can land after the wipe and put that
  // test's letters back: wipe until a read finds none.
  for (let i = 0; i < 5; i++) {
    await listLetters().catch(() => {})
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const [open, closed] = await Promise.all([listLetters(), listLetters({ archived: true })])
    if (!open.letters.length && !closed.letters.length) break
  }
})

describe('every kind of Walnut letter says what the same matter is', () => {
  for (const kind of WALNUT_LETTER_KINDS) {
    it(`${kind.id}`, () => {
      const m = kind.matter
      expect(m, `${kind.id}: declare matter in its kind file (kind.ts MatterRule)`).toBeTruthy()
      if ('same' in m) {
        expect(kind.marked, `${kind.id}: a kind that folds by matter is found by its op key (marked)`).toBe(true)
        expect(m.samples.length).toBeGreaterThan(0)
      } else {
        const why = 'signIn' in m ? m.signIn : m.none
        expect(why.trim().length, `${kind.id}: say why in a sentence`).toBeGreaterThanOrEqual(20)
      }
    })
  }
})

const SAME = WALNUT_LETTER_KINDS.filter((k) => 'same' in k.matter)
const SIGN_IN = WALNUT_LETTER_KINDS.filter((k) => 'signIn' in k.matter)

describe('a kind that folds by matter: another sender\'s open letter about it takes its send, once', () => {
  for (const kind of SAME) {
    const m = kind.matter as Extract<typeof kind.matter, { same: unknown }>
    it(`${kind.id}: recognises another sender's words and its own, in every language`, () => {
      for (const text of m.samples) expect(m.same(text), text).toBe(true)
      for (const lang of LETTER_LANGUAGES) {
        for (const p of kind.samples) {
          const r = kind.render(lang, p)
          expect(m.same(r.subject), `${lang}: ${r.subject}`).toBe(true)
        }
      }
      // Words that name its subject but not its matter now.
      for (const subject of ['Weekly report: the deploy finished', 'Mac battery health report: cycle count 312, condition normal',
        'Fixed local network discovery in the iOS app']) {
        expect(m.same(subject), `${kind.id} folds an unrelated letter: ${subject}`).toBe(false)
      }
    })
    it(`${kind.id}: its send goes into an agent's open letter about it as a turn, once; its close keeps that letter`, async () => {
      const agent = await sendLetterOnce({ subject: m.samples[0]!, type: 'review', markdown: 'Details below.',
        sender: { sessionId: 'session-agent', taskId: 'task-agent' } })
      const r = kind.render('en', kind.samples[0])
      const opKey = letterOpKey(kind.id, 'episode-1')
      expect(kindOfOp(opKey)?.id).toBe(kind.id)
      const sent = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey, quiet: true })
      expect(sent.letter.id).toBe(agent.letter.id)
      expect(sent.joined?.why).toBe('same_matter')
      expect(sent.joined?.turnAdded).toBe(true)
      const again = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey, quiet: true })
      expect(again.letter.id).toBe(agent.letter.id)
      expect(again.joined?.turnAdded).toBe(false)
      expect((await listLetters()).letters).toHaveLength(1)
      const detail = await getLetter(agent.letter.id)
      expect(detail?.thread).toHaveLength(1)
      expect(detail?.read).toBe(false)
      // Its matter over, the alert says so in that letter once, and leaves it to its sender.
      expect(await archiveAlertLetter({ letterId: agent.letter.id, opKey }, { reason: 'Nothing waits on it.', joinedNote: 'Its matter is over.' })).toBe('kept')
      const after = await getLetter(agent.letter.id)
      expect(after?.archived).toBe(false)
      expect(after?.thread.map((t) => t.text).at(-1)).toBe('Its matter is over.')
    })
    it(`${kind.id}: its close never settles another sender's letter it joined, one that also asks a sign-in included`, async () => {
      const agent = await sendLetterOnce({ subject: m.samples[0]!, type: 'review', markdown: 'Details below.', sender: { sessionId: 'session-agent', taskId: 'task-agent' },
        credentialAsk: { host: '__local__', kind: 'login' } })
      const r = kind.render('en', kind.samples[0])
      const opKey = letterOpKey(kind.id, 'episode-4')
      const sent = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey, quiet: true })
      expect(sent.letter.id).toBe(agent.letter.id)
      expect(await archiveAlertLetter({ letterId: agent.letter.id, opKey }, { reason: 'Nothing waits on it.' })).toBe('kept')
      const after = await getLetter(agent.letter.id)
      expect(after?.archived).toBe(false)
      expect(after?.settled).toBeUndefined()
    })
    it(`${kind.id}: once the letter it joined is closed by its sender, its retry is a letter of its own`, async () => {
      const agent = await sendLetterOnce({ subject: m.samples[0]!, type: 'review', markdown: 'Details below.', sender: { sessionId: 'session-agent', taskId: 'task-agent' } })
      const r = kind.render('en', kind.samples[0])
      const opKey = letterOpKey(kind.id, 'episode-3')
      const send = () => sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey, quiet: true })
      expect((await send()).letter.id).toBe(agent.letter.id)
      const { settleLetter } = await import('../../src/core/human-inbox/store.js')
      await settleLetter(agent.letter.id, { reason: 'Done by its sender.' })
      const own = await send()
      expect(own.letter.id).not.toBe(agent.letter.id)
      expect(own.duplicate).toBe(false)
      expect((await send()).letter.id).toBe(own.letter.id)
    })
    it(`${kind.id}: the other way round, an agent's letter about it goes into its open letter, which keeps its id (its push still opens it) and becomes the agent's ask`, async () => {
      const r = kind.render('en', kind.samples[0])
      const opKey = letterOpKey(kind.id, 'episode-5')
      const send = (key = opKey) => sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: key, quiet: true })
      const alert = await send()
      expect(alert.duplicate).toBe(false)
      const agentSender = { sessionId: 'session-agent', taskId: 'task-agent' }
      const agentLetter = { subject: m.samples[0]!, type: 'action_required' as const, markdown: 'Details below.', sender: agentSender,
        actions: [{ id: 'swapped', label: 'Done' }, { id: 'later', label: 'Not now' }] }
      const agent = await sendLetterOnce(agentLetter, { quiet: true, opKey: 'oc-agent-op-1' })
      // One letter about the matter: the alert's, by its id, now the agent's ask with its buttons.
      expect(agent.letter.id).toBe(alert.letter.id)
      expect(agent.joined).toMatchObject({ why: 'same_matter', yours: true, turnAdded: true, answerHere: true })
      expect((await listLetters()).letters.map((l) => l.id)).toEqual([alert.letter.id])
      const took = await getLetter(alert.letter.id)
      expect(took?.type).toBe('action_required')
      expect(took?.actions?.map((a) => a.id)).toEqual(['swapped', 'later'])
      expect(took?.sender).toMatchObject(agentSender)
      expect(took?.thread).toHaveLength(1)
      expect(took?.subject).toBe(m.samples[0])
      expect(took?.thread[0]!.text).toContain(r.subject)
      // The agent's op is that letter (a journal replay sends nothing again), and a resend of its subject is its duplicate.
      expect((await findLetterByOp('oc-agent-op-1'))?.id).toBe(alert.letter.id)
      expect((await sendLetterOnce(agentLetter, { quiet: true, opKey: 'oc-agent-op-1' })).sameOp).toBe(true)
      await expect(sendLetterOnce(agentLetter, { quiet: true, refuseDuplicate: true })).rejects.toMatchObject({ code: 'duplicate_letter' })
      // The alert's retry adds nothing; its next send goes in as a turn.
      expect((await send()).letter.id).toBe(alert.letter.id)
      expect((await getLetter(alert.letter.id))?.thread).toHaveLength(1)
      expect((await send(letterOpKey(kind.id, 'episode-5b'))).letter.id).toBe(alert.letter.id)
      expect((await getLetter(alert.letter.id))?.thread).toHaveLength(2)
      // Its close keeps the letter, now the agent's, and says its part is over.
      expect(await archiveAlertLetter({ letterId: alert.letter.id, opKey }, { reason: 'Nothing waits on it.', joinedNote: 'Its matter is over.' })).toBe('kept')
      const after = await getLetter(alert.letter.id)
      expect(after?.archived).toBe(false)
      expect(after?.thread.at(-1)?.text).toBe('Its matter is over.')
    })
    it(`${kind.id}: a letter that names it only in its body is not about it, in either order`, async () => {
      const r = kind.render('en', kind.samples[0])
      const report = () => sendLetterOnce({ subject: 'Weekly report: the deploy finished', type: 'review', markdown: m.samples[0]!, sender: { sessionId: 'session-agent', taskId: 'task-agent' } }, { quiet: true })
      const alert = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: letterOpKey(kind.id, 'episode-6'), quiet: true })
      expect((await report()).letter.thread).toHaveLength(0)
      expect((await getLetter(alert.letter.id))?.archived).toBe(false)
      const later = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: letterOpKey(kind.id, 'episode-7'), quiet: true })
      expect(later.duplicate).toBe(false)
    })
    it(`${kind.id}: a closed letter about it takes nothing`, async () => {
      const agent = await sendLetterOnce({ subject: m.samples[0]!, type: 'review', markdown: 'Details below.', sender: { sessionId: 'session-agent', taskId: 'task-agent' } })
      const { setArchived } = await import('../../src/core/human-inbox/store.js')
      await setArchived(agent.letter.id, true)
      const r = kind.render('en', kind.samples[0])
      const sent = await sendLetterOnce({ subject: r.subject, type: kind.type, markdown: r.markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: letterOpKey(kind.id, 'episode-2'), quiet: true })
      expect(sent.letter.id).not.toBe(agent.letter.id)
      expect(sent.duplicate).toBe(false)
    })
  }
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
  for (const kind of [...SAME, ...SIGN_IN]) {
    it(`${kind.id}`, () => {
      for (const caller of kind.callers) {
        const src = read(caller)
        expect(src, `${caller}: close through archiveAlertLetter (store.ts), never setArchived or settleLetter`).not.toMatch(/\b(?:setArchived|settleLetter|archiveLettersWhere)\(/)
        expect(src).toMatch(/archiveAlertLetter\(/)
      }
    })
  }
})
