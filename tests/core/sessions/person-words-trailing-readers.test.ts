/**
 * Since a person's words lead their line (sessions/person-words-first.ts), Walnut's notices on his
 * message come AFTER his words. Every reader that splits his words from Walnut's notes reads both
 * sides: an edit keeps the notices (they were told when the row was stored, so one dropped would
 * never be told), the queue card's words and a team's ask line are his alone, and the whole-session
 * find still finds the notice. Guard: no new reader takes only the notes in front.
 *
 * What's real: the queue, its store, the riding status store, the session tracker. Mocked: constants.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-person-words-trailing') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { editMessage, getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { clearRiding, rideLine } from '../../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY } from '../../../src/core/org/thread-answered-notes.js'
import { NO_LINE_WORDS, queueRowView } from '../../../src/core/sessions/queue-row-view.js'
import { askWords } from '../../../src/core/org/team-asks.js'
import { findableText } from '../../../src/core/sessions/session-find.js'
import { keepWalnutFrame } from '../../../src/core/sessions/queue-edit-frame.js'

const SID = 'dddddddd-1111-4222-8333-444444444444'
const WORDS = 'Which account does the gamma deploy use?'
const NOTE = 'He answered threads of tasks below you; each reply went straight to its task (nothing to forward):\n- "Plan the gamma deploy" (t-gamma): he answered its thread th-1.'
const notice = '<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes of tasks you follow, not a work request">\nA task you follow changed its status.\n</walnut-message>'

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  clearRiding()
  await createSessionRecord(SID, 't-lead', 'Acme', '/tmp')
})

afterEach(async () => {
  clearRiding()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function hisRowWithNote(): Promise<string> {
  rideLine(SID, ANSWERED_KEY, NOTE)
  const row = await sendMessageToSession(SID, WORDS, { source: 'mobile', messageId: 'qm-mobile-cccccccccccc', afterTurn: false })
  expect(row.message.startsWith(WORDS)).toBe(true)
  expect(row.message).toContain('He answered threads')
  return row.id
}

describe('an edit of his queued row', () => {
  it('keeps the notices after his words when the editor sends only words', async () => {
    const id = await hisRowWithNote()
    expect(await editMessage(SID, id, 'Which account does the beta deploy use?')).toBe(true)
    const text = (await getQueue(SID)).find((m) => m.id === id)!.message
    expect(text.startsWith('Which account does the beta deploy use?')).toBe(true)
    expect(text.split('He answered threads')).toHaveLength(2)
    expect(text).not.toContain(WORDS)
  })

  it('keeps them once when the editor sent the notices back itself', () => {
    const previous = `${WORDS}\n\n${notice}`
    expect(keepWalnutFrame(previous, `New words.\n\n${notice}`)).toBe(`New words.\n\n${notice}`)
    expect(keepWalnutFrame(previous, 'New words.')).toBe(`New words.\n\n${notice}`)
    // Notes in front (an agent's row) still go back in front.
    expect(keepWalnutFrame(`${notice}\n\nOld words.`, 'New words.')).toBe(`${notice}\n\nNew words.`)
  })
})

describe('readers of his words', () => {
  it('the v1 queue row\'s words are his alone', async () => {
    const id = await hisRowWithNote()
    const row = (await getQueue(SID)).find((m) => m.id === id)!
    expect(queueRowView(row, SID, NO_LINE_WORDS).words).toBe(WORDS)
  })

  it('a team\'s ask line is his words, never the notice', () => {
    expect(askWords(`${WORDS}\n\n${notice}`).words).toBe(WORDS)
  })

  it('the whole-session find finds his words and the notice after them', () => {
    const text = findableText({ role: 'user', text: `${WORDS}\n\n${notice}` })
    expect(text).toContain('Which account does the gamma deploy use?')
    expect(text).toContain('A task you follow changed its status.')
  })

  it('no reader outside the rider module takes only the notes in front (a new one is listed with why)', () => {
    // Each reads what Walnut put IN FRONT only, on purpose.
    const FRONT_ONLY: Record<string, string> = {
      'src/core/sessions/queue-edit-frame.ts': 'reads the frame in front with it; the notices after the words through splitTrailingRiders',
      'src/lib/walnut-added.ts': 'the context blocks Walnut put first; notes after the words are no context and stay in the text',
      'web/src/components/sessions/row-riders.ts': 'the history walk\'s remembered reads: the notes in front (folded into the fold above), and the ones after the words through splitRiders(...).trailing',
    }
    const root = path.resolve(import.meta.dirname, '../../..')
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); continue }
        if (!/\.tsx?$/.test(e.name) || rel === 'src/lib/history-walnut-riders.ts') continue
        if (/\b(?:withoutLeadingRiders|splitLeadingRiders)\(/.test(fs.readFileSync(path.join(root, rel), 'utf8'))) found.push(rel)
      }
    }
    walk('src')
    walk('web/src')
    expect(found.sort()).toEqual(Object.keys(FRONT_ONLY).sort())
  })
})
