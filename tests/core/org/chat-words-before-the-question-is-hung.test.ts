/**
 * The question of a task's report comes onto a card a moment after the report is written, and what the user wrote in the chat in between may be filed
 * there first. Those words name no question and answer none, whichever of the two was stored first: the card asks the question, and the
 * task's item points to it. What he wrote on the card itself, or to that very question, is still his answer. Through the report's own write, the
 * capture of a message and the pass that puts a report's question on a card. On both stores. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-words-before-hung'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca6b2'
const ASK = 'Which wood goes on the fence?'

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  let id = '', card = ''
  const task = async (): Promise<Any> => (await getTask(id))!
  const stored = async (): Promise<Any> => (await readThreads(id)).threads.find((t) => t.id === card)
  const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }
  /** The report asks, and the task's status says so: the question is on no card yet. */
  const report = async (more: object = {}) => {
    await later()
    await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: ['Larch', 'Oak'], user_kind: 'spending', user_kind_why: 'the oak fence uses twice the boards in the garden plan', ...more }, { taskId: id, title: 'Fence', sessionId: SID } as Any)
    const r = (await task()).status_report
    await updateTaskRaw(id, () => ({ user_status: { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, options: r.ask_options }] } } as Any), { push: false })
  }
  const hang = async () => { await later(); await keepAskOnThread(await task()) }
  const writes = async (text: string, more: object = {}) => { await later(); await fileThreadMessage(id, { text, via: 'chat', at: new Date().toISOString(), threadId: card, ...more } as Any) }
  const asked = async () => (withHeldAsk(await task(), (await readThreads(id)).threads as Any) as Any[]).filter((t) => t.heldAsk).map((t) => [t.id, t.heldAsk.ask])
  /** The question is on the card before these words come, or after them. */
  const ORDERS = [['before the question is on the card', true], ['after it', false]] as const
  const inOrder = async (wordsFirst: boolean, words: () => Promise<void>) => { await report(); if (!wordsFirst) await hang(); await words(); await hang() }

  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, ask_threads: true } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(true); setAskThreads(true)
    id = (await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)).task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    card = (await fileThreadMessage(id, { text: 'How is the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
    await later(); await patchThread(id, card, { state: 'answered', reply: 'Measured.' } as Any, `task:${id}` as Any)
  })
  afterEach(async () => { setAnswerBeforeAsk(false); setAskThreads(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it.each(ORDERS)('his chat words about something else, filed %s, leave the question on it', async (_when, wordsFirst) => {
    await inOrder(wordsFirst, () => writes('And how is the gate?'))
    expect((await stored()).reportAsk?.ask).toBe(ASK)
    expect(await asked()).toEqual([[card, ASK]])
    expect((await stored()).messages.map((m: Any) => [m.text, !!m.beside])).toEqual([['How is the fence?', false], ['And how is the gate?', true]])
    await hang()
    expect(await asked(), 'one more pass').toEqual([[card, ASK]])
  })

  it.each(ORDERS)('what he typed on the card itself, %s, is his answer as before', async (_when, wordsFirst) => {
    await inOrder(wordsFirst, () => writes('The cheap one', { via: 'follow-up' }))
    expect(await asked()).toEqual([])
    expect((await stored()).messages.at(-1).beside).toBe(undefined)
  })

  it('a question he answered stays answered as later passes look at its card, and as he writes in the chat', async () => {
    await report(); await hang()
    await writes('Oak', { via: 'follow-up' }); await hang()
    await writes('And how is the gate?'); await hang(); await hang()
    expect(await asked()).toEqual([])
  })
})
