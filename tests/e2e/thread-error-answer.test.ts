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
import { log } from '../../src/logging/index.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { resendNoteText } from '../../src/core/sessions/safeguard-stop.js'
import { composeHinted } from '../../src/core/hints/hint-format.js'
import { cardOf, cliTakes, errorTurnEnds, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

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
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Harbour trips helper', project: 'Harbour' })
  await setTag(true)
}, 40_000)

afterAll(stopFlow)

const threadNow = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
/** What the reply's card lines told the session about thread `id` (reply-card-told.ts). */
const toldAbout = (id: string) => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === 'reply card lines: refused')
  .flatMap(([, d]) => (d as { refused: Array<{ thread?: string; reason: string }> }).refused).filter((r) => r.thread === id)

describe('an error turn answers nothing on his thread', () => {
  it('the error line is not filed; the next real reply is', async () => {
    await say(QUESTION)
    const rows = await cliTakes()
    const thread = await cardOf(rows[0])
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

  it('the turn an error cut after a tool call ends there: a later turn\'s words are no answer, the resent turn\'s are (the error result not marked an error)', async () => {
    const question = 'Is the north pier open for the evening boats this week?'
    const real = 'The north pier is open every evening this week; only Thursday closes early, at six.'
    await say(question)
    const rows = await cliTakes()
    const thread = await cardOf(rows[0])
    // A refusal past any text cap, its result not flagged as an error: the turn-complete hooks and the card reader see it.
    const long = `${REFUSAL}\n\n${'Claude Code cannot continue this request with Lumen 3. '.repeat(8)}`
    expect(long.length).toBeGreaterThan(600)
    await questionAfter(await errorTurnEnds(rows, long, { isError: false, before: [{ text: 'Let me check the pier timetable.' }, { text: 'cat timetable.txt', tool: true }] }))
    // A teammate's notice wakes the node; its words are about that.
    await questionAfter(await noticeTurnEnds('<walnut-message kind="notification" from="Walnut" outcome="stopped" note="automated Walnut status notice">\nYour subtask stopped.\n</walnut-message>', 'Noted: the disk task finished and freed 40 GB.'))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    expect((await threadNow(thread)).messages[0].answer).toBeUndefined()
    expect((await threadNow(thread)).state).not.toBe('answered')
    // Walnut resends his message after the switch: that turn answers it, as its own turn.
    const note = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: question, at: new Date().toISOString(), sentBy: 'person' }])
    await questionAfter(await noticeTurnEnds(note, `${real}\n\n<walnut-card thread="${thread}" state="answered"/>`))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    await vi.waitFor(async () => { expect((await threadNow(thread)).messages[0].answer?.text).toContain(real) }, { timeout: 10_000, interval: 100 })
    expect((await threadNow(thread)).messages[0].answer?.text).not.toContain('disk task')
  }, 90_000)

  it('a short real reply that begins "API Error: 529" is the node\'s words: its card line is written', async () => {
    const question = 'Did the booking go through after the outage this morning?'
    await say(question)
    const rows = await cliTakes()
    const thread = await cardOf(rows[0])
    const reply = 'API Error: 529 was transient; the retry went through and both seats are booked.'
    await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${thread}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await threadNow(thread)).state).toBe('answered') }, { timeout: 10_000, interval: 100 })
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    await vi.waitFor(async () => { expect((await threadNow(thread)).messages[0].answer?.text).toContain(reply) }, { timeout: 10_000, interval: 100 })
    // Nothing refused; only the label note a written line gets on a thread with no description yet (reply-card-told.ts `described`).
    expect(toldAbout(thread).filter((r) => !/: your line was written; /.test(r.reason))).toEqual([])
  }, 60_000)

  it('a reply of its card line alone gives no words for the answers job to file: the answered line is nothing to read, and the thread keeps its state', async () => {
    const question = 'Is the evening crossing still running after the timetable change?'
    await say(question)
    const rows = await cliTakes()
    const thread = await cardOf(rows[0])
    await questionAfter(await turnEnds(rows, `<walnut-card thread="${thread}" state="answered"/>`))
    await vi.waitFor(() => { expect(toldAbout(thread).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/) }, { timeout: 10_000, interval: 100 })
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    const after = await threadNow(thread)
    expect(after.state).not.toBe('answered')
    expect(after.messages[0].answer).toBeUndefined()
  }, 60_000)

  it.each([
    ['his words with their hint block', (row: string) => row],
    ['a context block in front of them', (row: string) => `[Conversation context]\nEarlier lines of the chat.\n[/Conversation context]\n\n${row}`],
  ])('a resend of the queue row as it reached the session (%s) is answered under his message, once', async (_shape, owedOf) => {
    const question = _shape.startsWith('his') ? 'Can the tender take bicycles on the noon crossing?' : 'Does the noon crossing stop at the island pier?'
    const real = _shape.startsWith('his') ? 'Yes: the tender takes up to six bicycles at noon.' : 'It stops at the island pier only on weekdays.'
    await say(question)
    const rows = await cliTakes()
    const thread = await cardOf(rows[0])
    // The queued row carries his words and the threads hint Walnut added to them.
    expect(rows[0].message).toContain('system-reminder')
    await errorTurnEnds(rows, REFUSAL)
    await new Promise((r) => setTimeout(r, 2000))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    expect((await threadNow(thread)).messages[0].answer).toBeUndefined()
    // Walnut resends what got no answer: the queue's rows as they were, through the send path (escaped as every send is).
    const note = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: owedOf(rows[0].message), at: new Date().toISOString(), sentBy: 'person' }])
    await questionAfter(await noticeTurnEnds(composeHinted(note, { before: [], after: [] }), `${real}\n\n<walnut-card thread="${thread}" state="answered"/>`))
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    await vi.waitFor(async () => { expect((await threadNow(thread)).messages[0].answer?.text).toContain(real) }, { timeout: 10_000, interval: 100 })
    const all = (await readThreads(flow.taskId)).threads.flatMap((t) => t.messages)
    expect(all.filter((m) => m.answer?.text.includes(real))).toHaveLength(1)
  }, 90_000)
})
