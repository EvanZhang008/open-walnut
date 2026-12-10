/**
 * Only a person's words cancel the turn-end status question (session-hooks/builtins.ts
 * messageSendTriageHook). The dispatcher skips only four automated sources before onMessageSend
 * (derive/session.ts), so every other send Walnut makes on its own (a nothing-wakes note, a
 * wait-until fire, a thread recheck, walnut-notify, ...) reaches the hook. Cancelling on them
 * dropped the report of the turn that just ended (2026-12-10: the reply-card e2e files went red
 * when the nothing-wakes note cancelled the question it raced).
 *
 * The guard is a sweep, not a list: every send source named in src is collected by reading the code
 * (tests/helpers/send-sources.ts), so a new automated source joins this test by existing. It must
 * keep the question armed, and the question must still be asked once the turn stays quiet. Every
 * person source still cancels it. The summary's side of the same rule is in
 * tests/core/session-hooks-triage-debounce.test.ts.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { sendSourcesInSrc } from '../../helpers/send-sources.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-question-automated-send'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { messageSendTriageHook, __resetTriageRateLimiter } from '../../../src/core/session-hooks/builtins.js'
import { armStatusQuestion, settleStatusQuestion, STATUS_SETTLE_MS, __resetStatusQuestion } from '../../../src/core/sessions/status-question.js'
import { isReportPending } from '../../../src/core/sessions/report-pending.js'
import { PERSON_ONLY_SOURCES, PERSON_SEND_SOURCES, sentByPerson } from '../../../src/core/sessions/send-sent-by.js'
import type { OnMessageSendPayload } from '../../../src/core/session-hooks/types.js'
import type { Task } from '../../../src/core/types.js'

const SID = 'status-q-automated-send'
const ANSWER = 'FOR_USER_STATE: working\nFOR_USER_NOW: The parser fix is under test.\nFOR_USER_NEXT: I land it once green.'
function fakeSession() {
  const fake = { sessionId: SID, askSideQuestion: vi.fn(async () => ANSWER), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(SID, fake)
  return fake
}

const send = (source: string | undefined) => messageSendTriageHook.handler({ sessionId: SID, message: 'hello', source } as unknown as OnMessageSendPayload)

let task: Task

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  task = (await addTask({ title: 'Fix the parser', project: 'Garden' })).task
  await updateTaskRaw(task.id, { phase: 'IN_PROGRESS' }, { source: 'test' })
})

afterAll(async () => {
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(SID)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

beforeEach(async () => { await settleStatusQuestion(SID, 10_000); __resetStatusQuestion(); __resetTriageRateLimiter() })

describe('a send Walnut makes on its own never cancels the turn-end status question', () => {
  const sources = sendSourcesInSrc()
  const automated = sources.filter((s) => !sentByPerson(s))

  it('the sweep reads the senders the code really has', () => {
    // The scan itself must work: these are senders the 2026-12-10 review counted.
    for (const s of ['nothing-wakes', 'wait-until', 'walnut-notify', 'thread-recheck', 'card-check', 'machine-recovered', 'brief-refresh', 'background-work-ended']) {
      expect(automated).toContain(s)
    }
    expect(automated.length).toBeGreaterThan(30)
  })

  it('every automated source (and none) keeps the question armed, and it is asked once the turn is quiet', async () => {
    const fake = fakeSession()
    expect(await armStatusQuestion(task.id, SID)).toBe(true)
    for (const s of [...automated, undefined]) {
      await send(s)
      expect({ source: s, pending: isReportPending(SID) }).toEqual({ source: s, pending: true })
    }
    await vi.waitFor(() => {
      expect(fake.askSideQuestion).toHaveBeenCalledTimes(1)
      expect(isReportPending(SID)).toBe(false)
    }, { timeout: STATUS_SETTLE_MS + 7_000, interval: 10 })
  }, 20_000)

  it('a person\'s words still cancel it', async () => {
    fakeSession()
    for (const s of [...PERSON_SEND_SOURCES, ...PERSON_ONLY_SOURCES]) {
      expect(await armStatusQuestion(task.id, SID)).toBe(true)
      expect(isReportPending(SID)).toBe(true)
      await send(s)
      expect({ source: s, pending: isReportPending(SID) }).toEqual({ source: s, pending: false })
    }
  })
})
