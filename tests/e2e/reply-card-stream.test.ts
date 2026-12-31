/**
 * Opening lines (experiment threads_card_stream; src/lib/card-tag.ts, src/lib/card-pairs.ts), on a
 * real server with only the CLI faked (tests/helpers/reply-card-flow.ts):
 *   1. one reply streamed in pieces speaks for two threads, each thread's words between its opening
 *      line and its end line, with words for him alone around them: each card holds exactly its own
 *      words, filed under his message there, and neither holds the words outside the pairs;
 *   2. what his clients read (the frozen /api/v1 history, which the phone in the field reads) never
 *      holds an opening line, nor does the stream's own replay of the turn;
 *   3. a pair with no end line is told to the session once, after the turn, and its thread gets no
 *      words at all: never the whole reply from the transcript (2026-12-05 review, M1);
 *   R1. three threads opened, every end line at the end: each card its own words (M1);
 *   R2. an unclosed pair, its line alone in the turn's next message (the Stop check's send-back):
 *      the line takes the pair's words, no fault told;
 *   a pair split by a tool call: one thread's words, from its opening to its line;
 *   5. the opening written inline (2026-12-05 14:37Z, the first real turn: the tag, then its first
 *      sentence on the same line; lib/card-open-inline.ts), streamed in pieces, beside one alone: each
 *      card holds its own words, no stored text or client read holds the tag, and the turn's row in
 *      the log counts the inline one;
 *   4. the switch decides only the rule: on, the prompt names the opening line; off, it is today's
 *      prompt, and the reader still hides and reads the line.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-stream'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { noteTurnCardsRead } from '../../src/core/org/turn-cards-read.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { defaultInstructions } from '../../src/core/sessions/session-context.js'
import { getTask } from '../../src/core/task-manager.js'
import { cardOpenLine, cardTagLine, CARD_OPEN_FORM } from '../../src/lib/card-tag.js'
import { SHORT_SETTLE_MS, cardOf, cliTakes, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamPieces, toolCall } from '../helpers/reply-card-flow.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'

const SID = '5e55104a-0000-4000-8000-0000000c57e4'
const BED = 'The raised bed takes 40 cm of soil: two parts topsoil, one part compost, over a layer of cardboard.'
const HOSE = 'A 15 m hose reaches the bed from the tap by the shed, with a metre to spare along the path.'
const HELLO = 'Here is where both stand.'
const BYE = 'Tell me if the shed tap moves.'
const SWITCHES = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true }

/** Cut a text into pieces of about `n` characters, as a stream delivers it (a tag split across pieces too). */
const piecesOf = (text: string, n = 17): string[] => Array.from({ length: Math.ceil(text.length / n) }, (_, i) => text.slice(i * n, (i + 1) * n))

async function shownHistory(): Promise<string> {
  const res = await fetch(`${flow.base}/api/v1/sessions/${SID}/history`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { messages: Array<{ role: string; text?: string }> }
  return body.messages.filter((m) => m.role === 'assistant').map((m) => m.text ?? '').join('\n---\n')
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden bed helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  await setTag(true, { ...SWITCHES, threads_card_stream: true })
  await vi.waitFor(() => {; expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a reply that opens its threads', () => {
  it('streamed in pieces for two threads: each card holds exactly its own words, under his message there', async () => {
    await say('How deep should the raised bed be?')
    const first = await cliTakes()
    const bed = await cardOf(first[0])
    await say('Separately: how long a hose do I need to reach it?')
    const second = await cliTakes()
    const hose = await cardOf(second[0])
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
    const body = await stream.text()
    expect(body).not.toContain('open=')
    // The server's word that this turn's lines are written (review round 2, L2): the live card waits for it.
    const sid = (JSON.parse(body) as { threads: Array<{ cards_read?: Record<string, number> }> }).threads[0]?.cards_read
    expect(sid && Object.values(sid)[0]).toBeGreaterThanOrEqual(1)
    // The next turn end moves that count on every thread: the page is told the count, and is sent no thread again.
    type Delta = { digest: string; base?: string; threads: unknown[]; each?: { cards_read?: Record<string, number> } }
    const page = async (known: string) => await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?known=${known}&delta=1&each=1`)).json() as Delta
    const held = await page('')
    const [session, count] = Object.entries(sid!)[0]
    noteTurnCardsRead(flow.taskId, session)
    const next = await page(held.digest)
    expect(next).toMatchObject({ base: held.digest, threads: [], each: { cards_read: { [session]: count + 1 } } })
    // The page lays every other field of `each` on each thread, so one that moves draws all the node's cards (2026-12-28,
    // cards_read did). A new fact of the node is taken off the rows as that one is (web/src/components/org/cards-read.ts), then named here.
    expect(Object.keys(next.each!)).toEqual(['cards_read'])
  }, 90_000)

  it('R1: three threads opened, then every end line at the end: each card holds exactly its own words', async () => {
    const asks = ['How tall should the bean poles be?', 'Separately: when do the tulip bulbs go in?', 'And another thing: which mulch for the roses?']
    const ids: string[] = []
    const rows: Awaited<ReturnType<typeof cliTakes>> = []
    for (const ask of asks) { await say(ask); const r = await cliTakes(); rows.push(...r); ids.push(await cardOf(r[0])) }
    expect(new Set(ids).size).toBe(3)
    const WORDS = ['Bean poles: two metres, tied in threes.', 'Tulips go in during November, 15 cm deep.', 'Roses take bark mulch, 5 cm, clear of the stems.']
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
    const reply = [HELLO, ...ids.flatMap((id, i) => [cardOpenLine(id), WORDS[i]]), ...ids.map((id) => cardTagLine(id)), BYE].join('\n')
    await streamPieces(piecesOf(reply), rows)
    await questionAfter(await resultEnds(rows, reply))
    await vi.waitFor(async () => {
      const file = await readThreads(flow.taskId)
      ids.forEach((id, i) => expect(of(file.threads, id)!.messages.map((m) => m.answer?.text), id).toEqual([WORDS[i]]))
    }, { timeout: 10_000, interval: 200 })
    // The transcript read after the turn files nothing whole over them.
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    const file = await readThreads(flow.taskId)
    ids.forEach((id, i) => {
      const all = JSON.stringify(of(file.threads, id))
      for (const [k, other] of WORDS.entries()) if (k !== i) expect(all, `${id} holds no other thread's words`).not.toContain(other)
      expect(all).not.toContain(HELLO)
    })
    expect(ridingKeys(SID).filter((k) => k.includes(':opening'))).toEqual([])
  }, 90_000)

  it('R2: an unclosed pair, then its line alone in the turn\'s next message: the line takes the pair\'s words', async () => {
    await say('How far apart should the leek rows be?')
    const rows = await cliTakes()
    const leek = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
    const LEEK = 'Leek rows go 30 cm apart, the plants 15 cm within a row.'
    await streamPieces(piecesOf([cardOpenLine(leek), LEEK].join('\n')), rows)
    const line = cardTagLine(leek)
    await streamPieces([line])
    await questionAfter(await resultEnds(rows, line))
    await vi.waitFor(async () => {
      expect(of((await readThreads(flow.taskId)).threads, leek)!.messages.map((m) => m.answer?.text)).toEqual([LEEK])
    }, { timeout: 10_000, interval: 200 })
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${leek}:opening`))).toEqual([])
  }, 60_000)

  it('a pair split by a tool call: its words run from the opening to its line, across the messages', async () => {
    await say('Is the water butt full yet?')
    const rows = await cliTakes()
    const butt = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
    await streamPieces(piecesOf(['Checking the gauge.', cardOpenLine(butt), 'Reading the gauge now.'].join('\n')), rows)
    await toolCall('cat gauge.txt')
    const last = ['The butt is full: 200 litres.', cardTagLine(butt)].join('\n')
    await streamPieces(piecesOf(last))
    await questionAfter(await resultEnds(rows, last))
    await vi.waitFor(async () => {
      expect(of((await readThreads(flow.taskId)).threads, butt)!.messages.map((m) => m.answer?.text)).toEqual(['Reading the gauge now.\n\nThe butt is full: 200 litres.'])
    }, { timeout: 10_000, interval: 200 })
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${butt}:opening`))).toEqual([])
  }, 60_000)

  it('a pair with no end line is told once, after the turn, and its thread gets no words at all', async () => {
    await say('Should the bed get a net against the birds?')
    const rows = await cliTakes()
    const net = await cardOf(rows[0])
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
    // No line was read for it, and the transcript read after the turn files nothing whole under his
    // message: the reply held an opening line (thread-answer-rows.ts turnOpensCards).
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    const t = of((await readThreads(flow.taskId)).threads, net)!
    expect(t.messages.map((m) => m.answer)).toEqual([undefined])
    expect(t.reply).toBeUndefined()
    expect(t.state).toBe(JSON.parse(before).state)
    expect(await shownHistory()).not.toContain('walnut-card')
  }, 60_000)

  it('5. the opening written inline, its first sentence on its line, beside one alone: each card its own words, the tag nowhere', async () => {
    const { log } = await import('../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    try {
      await say('How much compost does the raised bed need?')
      const first = await cliTakes()
      const compost = await cardOf(first[0])
      await say('Separately: when should the onions go in?')
      const second = await cliTakes()
      const onion = await cardOf(second[0])
      expect(onion).not.toBe(compost)
      // "OK: one part compost to two of topsoil." in Chinese, right after the tag, as the first real turn wrote it.
      const COMPOST = '\u597d\u7684\uff1a\u4e00\u4efd\u5806\u80a5\u914d\u4e24\u4efd\u8868\u571f\u3002'
      const ONION = 'Onion sets go in during March, 10 cm apart.'
      flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
      const reply = [HELLO, `${cardOpenLine(compost)}${COMPOST}`, cardTagLine(compost), cardOpenLine(onion), ONION, cardTagLine(onion), BYE].join('\n')
      await streamPieces(piecesOf(reply, 7), [...first, ...second])
      await questionAfter(await resultEnds([...first, ...second], reply))
      await vi.waitFor(async () => {
        const file = await readThreads(flow.taskId)
        expect(of(file.threads, compost)!.messages.map((m) => m.answer?.text)).toEqual([COMPOST])
        expect(of(file.threads, onion)!.messages.map((m) => m.answer?.text)).toEqual([ONION])
      }, { timeout: 10_000, interval: 200 })
      const file = await readThreads(flow.taskId)
      for (const id of [compost, onion]) {
        const all = JSON.stringify(of(file.threads, id))
        expect(all, id).not.toContain('walnut-card')
        expect(all, id).not.toContain(HELLO)
      }
      expect(of(file.threads, compost)!.reply).toBe(COMPOST)
      const shown = await shownHistory()
      expect(shown).toContain(COMPOST)
      expect(shown).not.toContain('walnut-card')
      const body = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).text()
      expect(body).not.toContain('open=')
      const applied = info.mock.calls.filter((c) => c[0] === 'reply card lines applied').map((c) => c[1] as Record<string, unknown>)
      expect(applied.at(-1)).toMatchObject({ pairs: [compost, onion], inline: 1, errors: [] })
      expect(applied.at(-1)).not.toHaveProperty('unclosed')
      expect(ridingKeys(SID).filter((k) => k.includes(':opening'))).toEqual([])
    } finally {
      info.mockRestore()
    }
  }, 90_000)

  // Real use, 2026-12-05: one turn opened the same thread in an interim message before its tool calls
  // and again in its final reply, and was told "opened twice in one reply". The later message's
  // opening starts the thread over (lib/card-pairs.ts): the final reply is the answer.
  it('one thread opened in an interim message and again in the final reply: the card holds the final words, state from the final line, nothing told', async () => {
    const { log } = await import('../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    try {
      await say('Is the greenhouse warm enough for the tomatoes?')
      const rows = await cliTakes()
      const glass = await cardOf(rows[0])
      const INTERIM = 'Checking the greenhouse thermometer now.'
      const FINAL = 'It holds 14 degrees at night: warm enough for the tomatoes from next week.'
      flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
      await streamPieces(piecesOf([cardOpenLine(glass), INTERIM, cardTagLine(glass, 'working')].join('\n')), rows)
      await toolCall('cat thermometer.txt')
      const last = [cardOpenLine(glass), FINAL, `<walnut-card thread="${glass}" state="answered" latest="14 degrees at night: warm enough"/>`].join('\n')
      // The Stop check sees the final message's lines only: it sends nothing back for the two openings.
      expect((await stopHook(last)).reason ?? '').not.toMatch(/opened twice|open="/)
      await streamPieces(piecesOf(last))
      await questionAfter(await resultEnds(rows, last))
      await vi.waitFor(async () => {
        const t = of((await readThreads(flow.taskId)).threads, glass)!
        expect(t.messages.map((m) => m.answer?.text)).toEqual([`${INTERIM}\n\n${FINAL}`])
      }, { timeout: 10_000, interval: 200 })
      const t = of((await readThreads(flow.taskId)).threads, glass)!
      expect(t.reply).toBe(`${INTERIM}\n\n${FINAL}`)
      expect(t.messages[0]!.answer?.interim).toBeUndefined()
      expect(t.state).toBe('answered')
      expect(t.latest).toBe('14 degrees at night: warm enough')
      expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${glass}:opening`))).toEqual([])
      const applied = info.mock.calls.filter((c) => c[0] === 'reply card lines applied').map((c) => c[1] as Record<string, unknown>)
      expect(applied.at(-1)).toMatchObject({ pairs: [glass], refused: [] })
    } finally {
      info.mockRestore()
    }
  }, 60_000)

  // Review r5, F1: the final message gives its words and the thread's line with no opening of its own.
  it('the final reply with words and the line but no opening, after an interim pair: the card holds the words above the line, nothing told', async () => {
    await say('Has the compost heap warmed up?')
    const rows = await cliTakes()
    const heap = await cardOf(rows[0])
    const INTERIM = 'Reading the compost thermometer now.'
    const FINAL = 'The heap is at 55 degrees in the middle: it is working well.'
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
    await streamPieces(piecesOf([cardOpenLine(heap), INTERIM, cardTagLine(heap, 'working')].join('\n')), rows)
    await toolCall('cat compost.txt')
    const last = [FINAL, cardTagLine(heap, 'answered')].join('\n')
    await streamPieces(piecesOf(last))
    await questionAfter(await resultEnds(rows, last))
    await vi.waitFor(async () => {
      expect(of((await readThreads(flow.taskId)).threads, heap)!.messages.map((m) => m.answer?.text)).toEqual([`${INTERIM}\n\n${FINAL}`])
    }, { timeout: 10_000, interval: 200 })
    const t = of((await readThreads(flow.taskId)).threads, heap)!
    expect(t.reply).toBe(`${INTERIM}\n\n${FINAL}`)
    expect(t.state).toBe('answered')
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${heap}`))).toEqual([])
  }, 60_000)

  // 2026-12-24, real use: 17 of 19 answers written so were on no card, and nothing said why.
  it('each answer first, its opening and line right under it: every answer is on its card, nothing told; words inside another thread\'s are told in full', async () => {
    const texts = ['Which side of the shed gets the water butt?', 'What do I plant along the north fence?']
    const answers = ['The south side: the gutter there takes the whole roof.', 'Ferns and hostas: it is in shade until four.']
    const rows: string[][] = []
    const ids: string[] = []
    for (const text of texts) { await say(text); const r = await cliTakes(); rows.push(r); ids.push(await cardOf(r[0])) }
    expect(new Set(ids).size).toBe(2)
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden bed.'
    const under = (id: string) => [cardOpenLine(id), cardTagLine(id)]
    await questionAfter(await resultEnds(rows.flat(), [answers[0], '', ...under(ids[0]!), '', answers[1], '', ...under(ids[1]!)].join('\n')))
    await vi.waitFor(async () => {
      const file = await readThreads(flow.taskId)
      expect(ids.map((id) => of(file.threads, id)!.messages.map((m) => m.answer?.text))).toEqual(answers.map((x) => [x]))
    }, { timeout: 10_000, interval: 200 })
    const openingTold = (id: string) => ridingKeys(SID).filter((k) => k.startsWith(`card-line:${id}:opening`)).map((k) => ridingLine(SID, k))
    expect(ids.flatMap(openingTold)).toEqual([])

    // Written inside words that are another thread's, whose own line never comes: on no card, and the agent is told what to do.
    await say('And the gate, when is it painted?')
    const gate = await cliTakes()
    const third = await cardOf(gate[0])
    const lost = ['The gate is painted on Friday.', 'Two coats, a day apart.']
    await questionAfter(await resultEnds(gate, [cardOpenLine(ids[0]!), ...lost, ...under(third)].join('\n')))
    await vi.waitFor(() => { expect(openingTold(third).join('')).toContain('the opening line goes above the words, not under them; the 2 lines above it went on no card') }, { timeout: 10_000, interval: 200 })
    const after = of((await readThreads(flow.taskId)).threads, third)!
    expect(JSON.stringify(after)).not.toContain(lost[1])
  }, 90_000)

  it('the prompt names the opening line', async () => {
    expect(defaultInstructions((await getTask(flow.taskId))!)).toContain(CARD_OPEN_FORM)
  })
})
