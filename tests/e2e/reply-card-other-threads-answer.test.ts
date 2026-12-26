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
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { mergeThread, patchThread } from '../../src/core/org/threads-store.js'

const SID = '77777777-6666-4777-8888-eeeeeeeeeeee'
chat.sid = SID

async function setFlags(stream: boolean, extra: Record<string, boolean> = {}): Promise<void> {
  const experimental = {
    reply_thread_line: true, reply_turn_threads: true, threads_reply_tag: true, threads_kept_by_walnut: true, threads_one_matter: true,
    threads_reply_is_card: true, threads_card_stream: stream, ...extra,
  }
  const put = await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect([replyIsCardNow(), cardStreamNow()]).toEqual([true, stream]) }, { timeout: 5000 })
}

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

/**
 * The turn's end has filed its parts: its own write queue runs after the end returns (status-thread-carded.ts
 * queueCardWrite), so "no answer" read before it proves nothing. `thread`'s line of this turn wrote its
 * `latest` (`latest`) in that write, before the parts; then the rest of the write is waited for.
 */
async function turnFiled(thread: string, latest: string): Promise<void> {
  await vi.waitFor(async () => { expect((await threads()).find((t) => t.id === thread)?.latest).toBe(latest) }, { timeout: 15_000 })
  expect(await cardsWritten(SID, 30_000), 'the turn\'s card write ended').toBe(true)
}

const answerOn = async (thread: string, words: string) => (await threads()).find((t) => t.id === thread)?.messages.find((m) => m.text.includes(words))?.answer

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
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

    // His message M on Y (`new`: no thread named, so Walnut holds it as chat on a thread of its own until the
    // turn's end; lines that write two other threads leave it chat, src/core/org/thread-chat-first.ts).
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
    // The two parts' turn filed everything it files before M is read (its X2 line is its last write's mark).
    await turnFiled(x2, 'Posts set')
    expect(await answerOn(yM, mWords), 'M right after the parts\' turn filed').toBeUndefined()
    await nextTurn(`${k} d`)
    // Every read of the chat has had its turn: the turn-end pass, the next turn's write and a page read.
    expect(await cardsWritten(SID, 30_000)).toBe(true)
    await resolveThreadAnswers(chat.leadId)
    // The answered check runs only after a status answer is stored, which this chat's session gives none
    // of: its door is held by answerOfRow, its only source of a whole reply (tests/core/org/answer-names-its-thread-guard.test.ts).
    const stored = await answerOn(yM, mWords)
    expect(stored, `M on Y: ${JSON.stringify(stored)}`).toBeUndefined()
    // X1 and X2 keep their own words.
    expect((await answerOn(x1, `which seeds go in the order this spring, ${k}?`))?.text).toBeDefined()
  }, 120_000)
})

// Review of the fix: text outside every part (after the last line) may still answer M; a part of another thread never does.
describe('the words after the last line, outside every part', () => {
  /** A thread's plain line alone (no words above it): the reply as the card. */
  const line = (thread: string, state: string, latest: string) => `<walnut-card thread="${thread}" state="${state}" latest="${latest}"/>`

  it.each([{ stream: true }, { stream: false }])('stream $stream: Y\'s line first, the answer below it: M on Y is answered with those words', async ({ stream }) => {
    await setFlags(stream)
    const k = `below-${stream ? 'on' : 'off'}`
    const y = await hisMessage(`when does the compost get turned, ${k}?`)
    await replies([part(y, 'Every second week in summer.', 'Every second week')])
    await nextTurn(`${k} a`)
    const mWords = `and does the compost need water in a dry spell, ${k}?`
    expect(await hisMessage(mWords, y)).toBe(y)
    const below = `Yes, once a week, ${k}.`
    await replies([`${line(y, 'answered', 'Once a week')}\n\n${below}`])
    await nextTurn(`${k} b`)
    await resolveThreadAnswers(chat.leadId)
    // The turn's end files its parts in its own write queue, after the end returns: waited for. The
    // chat's read may file the same words whole first (its lines name Y alone); the part goes over
    // that whole reply of its own turn (thread-answer-write.ts earlierTurnAnswer).
    await vi.waitFor(async () => { expect(await answerOn(y, mWords)).toMatchObject({ text: below, part: true }) }, { timeout: 15_000 })
  }, 120_000)

  it.each([{ stream: true }, { stream: false }])('stream $stream: Y\'s progress and line, then M\'s answer below the last line: M takes no words of Y\'s part', async ({ stream }) => {
    await setFlags(stream)
    const k = `after-${stream ? 'on' : 'off'}`
    const y = await hisMessage(`when does the compost get turned, ${k}?`)
    await replies([part(y, 'Every second week in summer.', 'Every second week')])
    await nextTurn(`${k} a`)
    // M on a thread of its own, which no line of the reply names.
    const mWords = `and does the rain barrel need a lid, ${k}?`
    const z = await hisMessage(mWords)
    expect(z).not.toBe(y)
    // The session titles Z while the turn runs: a session's write makes his held chat a card of its own
    // (thread-chat-only-write.ts), so the reply's one line for Y does not take it onto Y at the turn's end.
    // Written as the session ('task:<id>'): Walnut's own write ('agent') keeps it held (threads-store.ts patchThread).
    await patchThread(chat.leadId, z, { title: 'Rain barrel lid' }, `task:${chat.leadId}`)
    expect((await threads()).find((t) => t.id === z)?.chatOnly).toBeUndefined()
    const progress = `The compost is turned halfway, ${k}.`
    const below = `Yes, a lid keeps the mosquitoes out, ${k}.`
    const reply = `${progress}\n${line(y, 'working', 'Turning')}\n\n${below}`
    await replies([reply])
    // The words below the last line are no card's, and M is the one message of the turn no line gave words to: they stand
    // under it as holding words (reply-part-answers.ts outsideAnswer), never Y's part.
    await vi.waitFor(async () => { expect(await answerOn(z, mWords)).toMatchObject({ text: below, part: true, interim: true }) }, { timeout: 15_000 })
    await resolveThreadAnswers(chat.leadId)
    expect((await answerOn(z, mWords))?.text).toBe(below)
    await nextTurn(`${k} b`)
    await resolveThreadAnswers(chat.leadId)
    expect((await answerOn(z, mWords))?.text ?? '').not.toContain(progress)
  }, 120_000)

  it.each(['its own card', 'merged into another card in the turn'] as const)('M\'s answer above another card\'s opening, M on %s: the answer stands under M, after a merge too', async (where) => {
    await setFlags(true)
    const k = where.slice(0, 6)
    const x = await hisMessage(`what do the fence posts cost, ${k}?`)
    await replies([part(x, 'Twelve each at the yard.', 'Twelve each')])
    await nextTurn(`${k} a`)
    const y = await hisMessage(`how is the big bed laid out, ${k}?`)
    await replies([part(y, 'In four rows.', 'Four rows')])
    await nextTurn(`${k} b`)
    const mWords = `and does row four get enough sun, ${k}?`
    const z = await hisMessage(mWords)
    const mergeIt = () => mergeThread(chat.leadId, z, y, `task:${chat.leadId}`)
    if (where === 'its own card') await patchThread(chat.leadId, z, { title: 'Sun on row four' }, `task:${chat.leadId}`)
    else await mergeIt()
    const answer = `Six hours a day, so the tomatoes go there, ${k}.`, other = `The posts are ordered, ${k}.`
    await replies([`${answer}\n\n${part(x, other, 'Posts ordered')}`])
    await turnFiled(x, 'Posts ordered')
    await nextTurn(`${k} c`)
    if (where === 'its own card') await mergeIt()
    expect(await answerOn(y, mWords)).toMatchObject({ text: answer, part: true, interim: true })
    expect(JSON.stringify((await threads()).find((t) => t.id === x))).not.toContain(answer)
  }, 120_000)
})
