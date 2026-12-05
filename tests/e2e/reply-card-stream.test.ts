/**
 * Opening lines (experiment threads_card_stream; src/lib/card-tag.ts, src/lib/card-pairs.ts), on a
 * real server with only the CLI faked (tests/helpers/reply-card-flow.ts):
 *   1. one reply streamed in pieces speaks for two threads, each thread's words between its opening
 *      line and its end line, with words for him alone around them: each card holds exactly its own
 *      words, filed under his message there, and neither holds the words outside the pairs;
 *   2. what his clients read (the frozen /api/v1 history, which the phone in the field reads) never
 *      holds an opening line, nor does the stream's own replay of the turn;
 *   3. a pair with no end line is told to the session once, after the turn: no line was read for
 *      that thread, so it is what a reply with no line for it makes today;
 *   4. the switch decides only the rule: on, the prompt names the opening line; off, it is today's
 *      prompt, and the reader still hides and reads the line.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-stream'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { defaultInstructions } from '../../src/core/sessions/session-context.js'
import { getTask } from '../../src/core/task-manager.js'
import { cardOpenLine, cardTagLine, CARD_OPEN_FORM } from '../../src/lib/card-tag.js'
import { cliTakes, filedUnder, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, streamPieces } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000c57e4'
const BED = 'The raised bed takes 40 cm of soil: two parts topsoil, one part compost, over a layer of cardboard.'
const HOSE = 'A 15 m hose reaches the bed from the tap by the shed, with a metre to spare along the path.'
const HELLO = 'Here is where both stand.'
const BYE = 'Tell me if the shed tap moves.'
const SWITCHES = { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true }

/** Cut a text into pieces of about `n` characters, as a stream delivers it (a tag split across pieces too). */
const piecesOf = (text: string, n = 17): string[] => Array.from({ length: Math.ceil(text.length / n) }, (_, i) => text.slice(i * n, (i + 1) * n))

async function shownHistory(): Promise<string> {
  const res = await fetch(`${flow.base}/api/v1/sessions/${SID}/history`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { messages: Array<{ role: string; text?: string }> }
  return body.messages.filter((m) => m.role === 'assistant').map((m) => m.text ?? '').join('\n---\n')
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden bed helper', project: 'Garden' })
  await setTag(true, { ...SWITCHES, threads_card_stream: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a reply that opens its threads', () => {
  it('streamed in pieces for two threads: each card holds exactly its own words, under his message there', async () => {
    await say('How deep should the raised bed be?')
    const first = await cliTakes()
    const bed = filedUnder(first[0])
    await say('Separately: how long a hose do I need to reach it?')
    const second = await cliTakes()
    const hose = filedUnder(second[0])
    expect(hose).not.toBe(bed)
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden bed.'
    const reply = [
      HELLO, '',
      cardOpenLine(bed), BED, cardTagLine(bed),
      cardOpenLine(hose), HOSE, `<walnut-card thread="${hose}" state="answered" title="Hose length" apart="the hose is its own errand"/>`,
      '', BYE,
    ].join('\n')
    await streamPieces(piecesOf(reply), [...first, ...second])
    await questionAfter(await resultEnds([...first, ...second], reply))
    await vi.waitFor(async () => {
      const file = await readThreads(flow.taskId)
      expect(of(file.threads, bed)!.messages.map((m) => m.answer?.text)).toEqual([BED])
      expect(of(file.threads, hose)!.messages.map((m) => m.answer?.text)).toEqual([HOSE])
    }, { timeout: 10_000, interval: 200 })
    const file = await readThreads(flow.taskId)
    for (const id of [bed, hose]) {
      const t = of(file.threads, id)!
      const all = JSON.stringify(t)
      expect(all, id).not.toContain(HELLO)
      expect(all, id).not.toContain(BYE)
      expect(all, id).not.toContain('walnut-card')
    }
    // What his clients read, the phone's frozen route included: the words, never a line.
    const shown = await shownHistory()
    for (const words of [HELLO, BED, HOSE, BYE]) expect(shown).toContain(words)
    expect(shown).not.toContain('walnut-card')
    const stream = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
    expect(stream.status).toBe(200)
    expect(await stream.text()).not.toContain('open=')
  }, 90_000)

  it('a pair with no end line is told once, after the turn, and its thread is as a reply with no line leaves it', async () => {
    await say('Should the bed get a net against the birds?')
    const rows = await cliTakes()
    const net = filedUnder(rows[0])
    const before = JSON.stringify(of((await readThreads(flow.taskId)).threads, net))
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden bed.'
    const reply = [cardOpenLine(net), 'A fine net keeps the birds off the seedlings.'].join('\n')
    await streamPieces(piecesOf(reply), rows)
    await questionAfter(await resultEnds(rows, reply))
    await vi.waitFor(() => {
      const key = ridingKeys(SID).find((k) => k.startsWith(`card-line:${net}:opening`))
      expect(key).toBeDefined()
      expect(ridingLine(SID, key!)).toContain('no end line')
    }, { timeout: 10_000, interval: 200 })
    // No line was read for it: the thread is what a reply with no line for it makes today (the chat's
    // reply under his message, read from the transcript, no part and no description of the line's).
    const t = of((await readThreads(flow.taskId)).threads, net)!
    expect(t.messages.every((m) => !m.answer?.part)).toBe(true)
    expect(t.reply).toBeUndefined()
    expect(t.state).toBe(JSON.parse(before).state)
    expect(await shownHistory()).not.toContain('walnut-card')
  }, 60_000)

  it('the switch decides the rule only: on, the prompt names the opening line; off, today\'s prompt', async () => {
    const task = (await getTask(flow.taskId))!
    expect(defaultInstructions(task)).toContain(CARD_OPEN_FORM)
    await setTag(true, { ...SWITCHES, threads_card_stream: false })
    await vi.waitFor(() => { expect(cardStreamNow()).toBe(false) }, { timeout: 5000 })
    expect(replyIsCardNow()).toBe(true)
    const off = defaultInstructions((await getTask(flow.taskId))!)
    expect(off).not.toContain('open="')
    expect(off).toContain('Each thread\'s words, then its line (one thread: the reply, then its line)')
  }, 30_000)
})
