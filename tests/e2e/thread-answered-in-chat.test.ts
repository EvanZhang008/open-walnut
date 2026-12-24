/**
 * He answers a decision card in the chat, not by its button, and the session's reply carries a state
 * line for that thread (2026-12-22, real use: the line was swallowed since the thread waited on him,
 * so the card kept asking and stayed under "Waiting on him"). The line moves it: the thread leaves
 * needs, its options are gone, the task's thread list no longer has it waiting on him, and his chat
 * answer is on it once the session files it with thread_file. For a working and a waiting line,
 * written by the thread's own session and by another task's.
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the
 * daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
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
  return /^Need you to decide[^\n]*\n((?:- [^\n]*\n?)*)/m.exec(text)?.[1] ?? ''
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Hang the garden gate', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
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
  for (const [writer, state] of [['its own', 'working'], ['its own', 'waiting'], ['another task\'s', 'working'], ['another task\'s', 'waiting']] as const) {
    it(`a ${state} line by ${writer} session ends the asking: no needs, no options, not listed as waiting on him, his answer on it`, async () => {
      const name = `Gate ${writer === 'its own' ? 'one' : 'two'} ${state}`
      // The turn that asks him ends before he answers: a card the line's own turn opened keeps what the op said (reply-card-op.ts).
      await say(`Look at ${name}.`)
      const asking = await cliTakesAndAnswers()
      const made = await op('thread_create', {
        title: `${name}: which way should it swing?`, from: 'task', text: 'Should the garden gate swing inward or outward? I recommend inward: the path stays clear.',
        reply: 'Should the garden gate swing inward or outward? I recommend inward, as the path outside stays clear. Once you pick, I hang it that way today.',
        options: [{ label: 'Inward', recommended: true }, { label: 'Outward' }], user_kind: 'user_own', user_kind_why: 'He asked to pick the way his own gate swings.',
      })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const id = (made as { result: { thread: { id: string } } }).result.thread.id
      expect(await thread(id)).toMatchObject({ state: 'needs', options: [{ label: 'Inward' }, { label: 'Outward' }] })
      await questionAfter(await turnEnds(asking, 'The card holds the choice.'))
      expect((await thread(id)).state).toBe('needs')
      expect(await waitingOnHim()).toContain(id)

      // He answers in the chat, with no tap on the card.
      const answer = `Inward please, for ${name}.`
      await say(answer)
      const rows = await cliTakesAndAnswers()
      const line = `<walnut-card open="${id}"/>\nHanging it to swing inward.\n<walnut-card thread="${id}" state="${state}" latest="Being hung to swing inward"/>`
      if (writer === 'its own') await questionAfter(await turnEnds(rows, line))
      else {
        await questionAfter(await turnEnds(rows, 'The pond task hangs it.'))
        const out = await applyReplyCards({ task: await getTask(otherId) as Task, sessionId: OTHER_SID, reply: line })
        expect(out.refused).toEqual([])
      }

      // The line is written. Which state it rests in is not this path's: his own chat message, joining the
      // card at the turn's end, wakes one just set waiting (thread-question.ts mergedState).
      await vi.waitFor(async () => expect((await thread(id)).latest).toBe('Being hung to swing inward'), { timeout: 20_000, interval: 100 })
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
