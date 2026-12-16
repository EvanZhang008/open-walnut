/**
 * A reply whose card lines all name other threads never answers his message on a thread it does not
 * name. Shape seen on a lead's own threads (invented garden words here): his message M was filed on
 * thread Y; the session's next reply held two parts, `<walnut-card open="X1"/>...` and
 * `<walnut-card open="X2"/>...`, none for Y; the words of the X2 part were stored as M's answer on Y.
 *
 * Rule: a card part's words go only to the thread it names; M gets an answer only from a part that
 * names Y (or a merge line into Y). A reply with no part for Y leaves M unanswered.
 *
 * The ends run through the turn-end hook on a real server; only the Claude CLI is mocked and the
 * local daemon's file reader is served from the test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-other-threads-answer'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { chat, peerNote, resultSaid, streams, threads, typeIntoChat, writeChat } from '../helpers/reply-turn-chat.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'

const SID = '77777777-6666-4777-8888-eeeeeeeeeeee'
chat.sid = SID

async function setFlags(stream: boolean): Promise<void> {
  const experimental = {
    reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true, threads_one_matter: true,
    threads_reply_is_card: true, threads_card_stream: stream, threads_reminder: true, threads_each_question: true,
  }
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect([replyIsCardNow(), cardStreamNow()]).toEqual([true, stream]) }, { timeout: 5000 })
}

/** The words of the X2 part every shape writes: the worst judge quotes them as the answer to any question. */
const X2_QUOTE = 'fence posts are set a third deep'
/** The answered check's two reads as the worst model gives them: every question answered, quoting the X2 part. */
const judged: string[] = []
const judge = async (input: string): Promise<string> => { judged.push(input); return 'ANSWERED: 1' }
const confirm = async (input: string): Promise<string> => { judged.push(input); return `"${X2_QUOTE}" => YES` }

/** A thread's words with its opening line and its own line, as a session writes them with the reply as the card. */
const part = (thread: string, words: string, latest: string) => `<walnut-card open="${thread}"/>\n${words}\n<walnut-card thread="${thread}" state="answered" latest="${latest}"/>`
/** The same words as the part above the thread's line, with no opening line (the reply as the card before the stream). */
const plain = (thread: string, words: string, latest: string) => `${words}\n<walnut-card thread="${thread}" state="answered" latest="${latest}"/>`

/** His words typed in the chat (on `on`'s card when given, else Walnut files them), taken by the CLI; answers the thread they are on. */
async function hisMessage(text: string, on?: string): Promise<string> {
  await writeChat([{ type: 'user', text: await typeIntoChat(text, on) }])
  await removeProcessed(SID, (await markProcessing(SID, undefined, { tracked: true })).map((r) => r.id))
  return (await threads()).find((t) => !t.closed && t.messages.some((m) => m.text.includes(text)))!.id
}

/** The turn's messages as the CLI writes and the runner streams them, then its end. */
async function replies(messages: string[]): Promise<void> {
  for (const text of messages) {
    const [id] = await writeChat([{ type: 'assistant', text }])
    streams(text, id)
  }
  resultSaid(messages.at(-1))
  await settleStatusQuestion(SID, 10_000)
}

/** The next turn (a peer's note and its reply), so the turn before it is settled and read as a whole turn. */
async function nextTurn(k: string): Promise<void> {
  const next = `The seed trays are watered, pass ${k}.`
  const [id] = await writeChat([{ type: 'user', text: peerNote(`Water the seed trays, pass ${k}.`) }, { type: 'assistant', text: next }])
  streams(next, id)
  resultSaid(next)
  await settleStatusQuestion(SID, 10_000)
}

const answerOn = async (thread: string, words: string) => (await threads()).find((t) => t.id === thread)?.messages.find((m) => m.text.includes(words))?.answer

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  process.env.WALNUT_THREAD_REOPEN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  setAnsweredJudgeOverride(judge, confirm)
}, 60_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his message on Y gets no answer from a reply whose parts name only X1 and X2', () => {
  it.each([
    { stream: true, lines: 'open', rows: 'one', when: 'own' },
    { stream: true, lines: 'open', rows: 'two', when: 'own' },
    { stream: true, lines: 'open', rows: 'two', when: 'earlier' },
    { stream: true, lines: 'plain', rows: 'one', when: 'own' },
    { stream: false, lines: 'open', rows: 'one', when: 'own' },
    { stream: false, lines: 'open', rows: 'two', when: 'own' },
    { stream: false, lines: 'open', rows: 'two', when: 'earlier' },
    { stream: false, lines: 'plain', rows: 'one', when: 'own' },
    { stream: false, lines: 'plain', rows: 'two', when: 'own' },
    { stream: true, lines: 'open', rows: 'one', when: 'new' },
    { stream: true, lines: 'plain', rows: 'two', when: 'new' },
    { stream: false, lines: 'open', rows: 'two', when: 'new' },
  ] as const)('stream $stream, $lines lines, parts in $rows row(s), his message in the $when turn', async ({ stream, lines, rows, when }) => {
    await setFlags(stream)
    const k = `${stream ? 'on' : 'off'}-${lines}-${rows}-${when}`
    judged.length = 0
    // The three subject threads, each answered by a turn of its own.
    const x1 = await hisMessage(`which seeds go in the order this spring, ${k}?`)
    await replies([part(x1, 'Beans, peas and two kinds of lettuce.', 'Beans, peas, lettuce')])
    await nextTurn(`${k} a`)
    const x2 = await hisMessage(`how deep do the new fence posts go, ${k}?`)
    await replies([part(x2, 'A third of the post goes below ground.', 'A third below ground')])
    await nextTurn(`${k} b`)
    const y = await hisMessage(`when does the compost get turned, ${k}?`)
    await replies([part(y, 'Every second week in summer.', 'Every second week')])
    await nextTurn(`${k} c`)

    // His message M on Y (`new`: Walnut opens Y for it, so it is Y's own question and the answered check reads it).
    const mWords = `and does the compost need water in a dry spell, ${k}?`
    const yM = when === 'new' ? await hisMessage(mWords) : await hisMessage(mWords, y)
    if (when === 'new') expect([x1, x2, y]).not.toContain(yM)
    else expect(yM).toBe(y)
    const x1Words = `The seed order is in, ${k}.`
    const x2Words = `The fence posts are set a third deep, ${k}.`
    if (when === 'earlier') {
      // The turn M started ends on words for X1 alone, and a later turn (a peer's note) writes the two parts.
      await replies([part(x1, `The order goes out today, ${k}.`, 'Order goes out')])
      expect(await answerOn(y, mWords), 'a part for X1 answers nothing on Y').toBeUndefined()
      await writeChat([{ type: 'user', text: peerNote(`Check the seed order and the posts, ${k}.`) }])
    }
    const line = lines === 'open' ? part : plain
    const both = [line(x1, x1Words, 'Order in'), line(x2, x2Words, 'Posts set')]
    await replies(rows === 'one' ? [both.join('\n')] : both)
    await nextTurn(`${k} d`)
    // Every read of the chat has had its turn: the turn-end pass and a page read.
    await resolveThreadAnswers(chat.leadId)
    // The answered check judged M on this very reply (the worst judge said yes), and still filed nothing.
    if (when === 'new') expect(judged.some((j) => j.includes(mWords)), 'the answered check read M').toBe(true)
    const stored = await answerOn(yM, mWords)
    expect(stored, `M on Y: ${JSON.stringify(stored)}`).toBeUndefined()
    // X1 and X2 keep their own words.
    expect((await answerOn(x1, `which seeds go in the order this spring, ${k}?`))?.text).toBeDefined()
  }, 120_000)
})
