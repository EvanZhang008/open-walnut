/**
 * A turn that ends on the engine's own error line answers nothing on his thread
 * (src/core/sessions/engine-error-row.ts). 2026-12-01: a lead's session was refused by the model's
 * safeguards; the CLI's error line was filed under his question as the node's answer, the question
 * read answered for hours, and his card showed the error text.
 *
 * Walked as in use, only the engine mocked: he asks through the phone's send route, the CLI takes
 * the line and its turn ends on Claude Code's marked error reply (the runner's result an error);
 * the answers job reads the chat and files nothing, the thread is not answered and the phone's view
 * of it holds no answer. Walnut moves the session to another model and resends what got no answer;
 * that turn's real reply is filed under his message as usual.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-error-answer'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { resendNoteText } from '../../src/core/sessions/safeguard-stop.js'
import { cliTakes, errorTurnEnds, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000e4404'
const QUESTION = 'Which ferry leaves the harbour first on Sunday morning?'
const REAL = 'The 7:10 ferry leaves first; the 8:40 one is the backup if the wind is up.'
/** Claude Code's refusal as its transcript holds it (invented model name and ids). */
const REFUSAL = [
  "API Error: Lumen 3's safeguards flagged this session (https://example.com/policy). Claude Code can't respond to your last message with Lumen 3.",
  'Try rephrasing the request in a new session or change your model.',
  'Message ID: msg_00000000000000000000',
].join('\n\n')

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Harbour trips helper', project: 'Harbour' })
  await setTag(true)
}, 40_000)

afterAll(stopFlow)

const threadNow = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('an error turn answers nothing on his thread', () => {
  it('the error line is not filed; the next real reply is', async () => {
    await say(QUESTION)
    const rows = await cliTakes()
    const thread = filedUnder(rows[0])
    await errorTurnEnds(rows, REFUSAL)
    // The job the turn's result starts runs a moment later; then once more by hand, finished up to now.
    await new Promise((r) => setTimeout(r, 2500))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    const after = await threadNow(thread)
    expect(after.messages[0].text).toBe(QUESTION)
    expect(after.messages[0].answer).toBeUndefined()
    expect(after.state).not.toBe('answered')
    // The phone's view of the thread holds no answer either.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${thread}`)
    expect(res.status).toBe(200)
    const body = await res.json() as { thread: { messages: Array<{ answer?: { text: string } }> } }
    expect(body.thread.messages[0].answer).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('safeguards flagged')

    // Walnut moves the session to another model and resends what got no answer: the turn's real reply is his answer.
    const note = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: QUESTION, at: new Date().toISOString(), sentBy: 'person' }])
    await questionAfter(await noticeTurnEnds(note, `${REAL}\n\n<walnut-card thread="${thread}" state="answered"/>`))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    await vi.waitFor(async () => { expect((await threadNow(thread)).messages[0].answer?.text).toContain(REAL) }, { timeout: 10_000, interval: 100 })
    expect((await threadNow(thread)).messages[0].answer?.text).not.toContain('API Error')
  }, 60_000)
})
