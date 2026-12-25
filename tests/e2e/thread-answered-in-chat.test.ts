/**
 * He answers a decision card in the chat, not by its button, and the session's reply carries a state
 * line for that thread (2026-12-22, real use: the line was swallowed since the thread waited on him,
 * so the card kept asking and stayed under "Waiting on him"). The line moves it: the thread leaves
 * needs, its options are gone, the task's thread list no longer has it waiting on him (its question, the
 * thread's first post, is answered, so there is nothing of it left to read), and his chat
 * answer is on it once the session files it with thread_file. For a wip and a snoozed line,
 * written by the thread's own session and by another task's.
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the
 * daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-in-chat', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import type { Task } from '../../src/core/types.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { cliTakesAndAnswers, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000c4a7'
const OTHER_SID = '5e55104a-0000-4000-8000-00000000c4a8'
let otherId = ''

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
/** The rows under "Waiting on him" in the task's thread list, as its session is told it. */
const waitingOnHim = async (): Promise<string> => {
  const text = threadsHeldText((await threadsHeldFor(await getTask(flow.taskId)))!) ?? ''
  return /^Needs you[^\n]*\n((?:- [^\n]*\n?)*)/m.exec(text)?.[1] ?? ''
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Hang the garden gate', project: 'Garden' })
  await setTag(true, LIVE_THREADS_FLAGS)
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Hanging the gate.'
  otherId = (await addTask({ title: 'Pond care', project: 'Pond' })).task.id
  await updateTaskRaw(otherId, { phase: 'IN_PROGRESS', session_id: OTHER_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(OTHER_SID, otherId, 'Pond', WALNUT_HOME)
  await updateSessionRecord(OTHER_SID, { process_status: 'idle' })
}, 180_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('a decision he answers in the chat', () => {
  // A decision of its own each: one asked again before the one he ended has its answer is refused (threads_answer_before_ask).
  for (const { writer, state, title, ask, picks, answer } of [
    { writer: 'its own', state: 'wip', title: 'Garden gate', ask: 'Should the garden gate swing inward or outward?', picks: ['Inward', 'Outward'], answer: 'Inward please, for the garden gate.' },
    { writer: 'its own', state: 'snoozed', title: 'Pond pump', ask: 'Which pump goes in the pond, solar or mains?', picks: ['Solar', 'Mains'], answer: 'Solar please, for the pond pump.' },
    { writer: 'another task\'s', state: 'wip', title: 'Shed roof', ask: 'Felt or shingles on the shed roof?', picks: ['Felt', 'Shingles'], answer: 'Felt please, for the shed roof.' },
    { writer: 'another task\'s', state: 'snoozed', title: 'Bean seeds', ask: 'Are the beans sown in April or in May?', picks: ['April', 'May'], answer: 'April please, for the bean seeds.' },
  ]) {
    it(`a ${state} line by ${writer} session ends the asking: no needs, no options, not listed as waiting on him, his answer on it`, async () => {
      const latest = `${picks[0]} it is, started today`
      // The turn that asks him ends before he answers: a card the line's own turn opened keeps what the op said (reply-card-op.ts).
      await say(`Look at the ${title.toLowerCase()}.`)
      const asking = await cliTakesAndAnswers()
      const made = await op('thread_create', {
        title, from: 'task', text: `${ask} I recommend ${picks[0]}: it costs less.`,
        reply: `${ask} I recommend ${picks[0]}, as it costs less. Once you pick, I start on it today.`,
        options: [{ label: picks[0], recommended: true }, { label: picks[1] }], user_kind: 'user_own', user_kind_why: 'He asked to pick this himself for his own garden.',
      })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const id = (made as { result: { thread: { id: string } } }).result.thread.id
      expect(await thread(id)).toMatchObject({ state: 'needs', options: picks.map((label) => ({ label })) })
      await questionAfter(await turnEnds(asking, 'The card holds the choice.'))
      expect((await thread(id)).state).toBe('needs')
      expect(await waitingOnHim()).toContain(id)

      // He answers in the chat, with no tap on the card.
      await say(answer)
      const rows = await cliTakesAndAnswers()
      const line = `<walnut-card open="${id}"/>\nStarting on it.\n<walnut-card thread="${id}" state="${state}"${state === 'snoozed' ? ' until="2h"' : ''} latest="${latest}"/>`
      if (writer === 'its own') await questionAfter(await turnEnds(rows, line))
      else {
        await questionAfter(await turnEnds(rows, 'The pond task does it.'))
        const out = await applyReplyCards({ task: await getTask(otherId) as Task, sessionId: OTHER_SID, reply: line })
        expect(out.refused).toEqual([])
      }

      // The line is written. Which state it rests in is not this path's: his own chat message, joining the
      // card at the turn's end, wakes one just set waiting (thread-question.ts mergedState).
      await vi.waitFor(async () => expect((await thread(id)).latest).toBe(latest), { timeout: 20_000, interval: 100 })
      const t = await thread(id)
      expect(t.state).not.toBe('needs')
      expect(t.options, 'its buttons are gone').toBeUndefined()
      // The thread as every page reads it, and the list its session is told.
      const read = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`)).json() as { thread: { state: string; options?: unknown } }
      expect(read.thread.state).not.toBe('needs')
      expect(read.thread.options).toBeUndefined()
      expect(await waitingOnHim()).not.toContain(id)

      // Filed after the line, so it was the line that ended the asking (his words filed on a card end it too).
      const filed = await op('thread_file', { text: answer, thread: id })
      expect(filed.ok, JSON.stringify(filed)).toBe(true)
      const after = await thread(id)
      expect(after.messages.map((m) => m.text)).toContain(answer)
      expect(after.state).not.toBe('needs')
      expect(after.options).toBeUndefined()
    }, 120_000)
  }
})
