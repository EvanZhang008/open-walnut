/**
 * A question of a task's report that stands on a card, one Walnut opened for it or one of the user's own, and words of the user's typed in the chat
 * with that card named and nothing said of the question: no press, no box, no id. When the task asks the same again it waits on that card, whether those words ask
 * something back or not, and whether the task gives a reason or was told the words first. Words it was never told keep their refusal.
 * Through the report's own write, the capture of a message and the pass that keeps a report's question on a card. On both stores.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-again-after-chat'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { isAskThread } from '../../../src/core/org/ask-threads.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca6a1'
const ASK = 'Which wood goes on the fence?'
const SAYS = { user_kind: 'spending', user_kind_why: 'the oak fence uses twice the boards in the garden plan' }
const WORDS = { 'plain words': 'Some other words.', 'words that ask back': 'Is there a third one?' } as const

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  describe.each([['a task that keeps Threads', true], ['a task with no Threads of its own', false]] as const)('%s', (_task, keeps) => {
    let id = '', n = 0
    const task = async (): Promise<Any> => (await getTask(id))!
    const asking = async (): Promise<Any[]> => (withHeldAsk(await task(), (await readThreads(id)).threads as Any) as Any[]).filter((t) => !t.closed && t.state === 'needs')
    const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }
    /** The task's row as its report says it, then the pass that keeps its question on a card. */
    const settles = async () => {
      const r = (await task()).status_report, asks = r?.state === 'needs' && r.ask
      const user_status = asks
        ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, options: r.ask_options }] }
        : { state: 'working', source: 'session', at: new Date().toISOString() }
      await updateTaskRaw(id, () => ({ user_status } as Any), { push: false })
      await keepAskOnThread(await task())
    }
    const report = async (more: object = {}) => {
      await later()
      await setTaskReport(id, { state: 'needs', ask: ASK, ask_kind: 'single', ask_options: ['Larch', 'Oak'], ask_more: 'A word on each choice.', ...SAYS, ...more }, { taskId: id, title: 'Fence', sessionId: SID } as Any)
      await settles()
    }
    const writes = async (card: string, message: string, pass = true) => {
      await later()
      const sent = await prepareThreadCapture({ task: await task(), message, inChat: true, threadId: card, key: `qm-${n += 1}`, sid: SID } as Any)
      await sent!.commit({} as Any); if (pass) await settles()
    }

    beforeEach(async () => {
      closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
      await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, ask_threads: true } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(true); setAskThreads(true)
      id = (await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)).task.id
      await updateTaskRaw(id, () => ({ threads_on: keeps, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    })
    afterEach(async () => { setAnswerBeforeAsk(false); setAskThreads(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

    const ON = keeps ? ['a card Walnut opened', 'a card of his own'] as const : ['a card Walnut opened'] as const
    const ORDERS = ON.flatMap((on) => (Object.keys(WORDS) as (keyof typeof WORDS)[]).flatMap((w) => [true, false].flatMap((reason) => [true, false].map((pass) => [on, w, reason ? 'with its reason' : 'once it was told them', pass ? 'after a pass' : 'before any pass', reason, pass] as const))))
    it.each(ORDERS)('on %s, %s, and the task asks the same again %s, %s over its cards: it waits on that card alone', async (on, words, _how, _when, reason, pass) => {
      if (on === 'a card of his own') {
        const own = (await fileThreadMessage(id, { text: 'How is the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
        await later(); await patchThread(id, own, { state: 'answered', reply: 'Measured.' } as Any, `task:${id}` as Any)
      }
      await report()
      const [card, ...more] = await asking()
      expect([isAskThread(card), more]).toEqual([on === 'a card Walnut opened', []])
      await writes(card.id, WORDS[words], pass)
      if (reason) await report({ same_ask_reason: 'Terms changed.' })
      else await report().catch(async (e: Error) => { expect(e.message).toContain(WORDS[words]); await report() })
      const waits = async () => (await asking()).map((t) => [t.id, t.ask])
      expect(await waits(), 'asked again').toEqual([[card.id, ASK]])
      await settles(); await settles()
      expect(await waits(), 'two passes later').toEqual([[card.id, ASK]])
      // One more line there names no question: it is no answer to this one.
      await writes(card.id, 'One more line.'); await settles()
      expect(await waits(), 'after one more line').toEqual([[card.id, ASK]])
      // A choice typed there ends it, on the card and on the report.
      await writes(card.id, 'Oak'); await settles()
      expect([await waits(), (await task()).status_report.ask], 'after a choice').toEqual([[], undefined])
    })
  })
})
