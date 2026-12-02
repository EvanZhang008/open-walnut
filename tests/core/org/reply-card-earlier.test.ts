/**
 * A final message made of card lines only speaks for the reply before it in the same turn
 * (threads_reply_is_card, fix pass 1 F2; src/core/org/reply-card-earlier.ts). After a Stop hold the
 * turn ends on a message of lines only: each card with no part takes its part from the turn's last
 * message with words, and the reply-part rule decides what is written. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { earlierParts, earlierWords, lastWords, linesOnly, READ_MS, setEarlierRowsForTest, withEarlierParts } from '../../../src/core/org/reply-card-earlier.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import type { AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const FENCE = 'th-aaaaaaaaaaaa'
const SEEDS = 'th-bbbbbbbbbbbb'
const WIRE = 'th-cccccccccccc'
afterEach(() => { setEarlierRowsForTest(null); setReplyIsCard(false); setReplyTag(false); setOneMatter(false) })

const fencePart = 'Fence: the posts are in, two metres all round.'
const seedsPart = 'Seeds: Larch Seeds delivers on Friday.'
const EARLIER = `${fencePart}\n<walnut-card thread="${FENCE}" state="answered"/>\n\n${seedsPart}\n<walnut-card thread="${SEEDS}" state="answered"/>`
const row = (text: string, min: number, over: Partial<AnswerRow> = {}): AnswerRow => ({ role: 'assistant', text, timestamp: at(min), ...over })

describe('a reply of lines only', () => {
  it('is known by the answers\' own test: lines and Walnut\'s own markup, no words', () => {
    expect(linesOnly(`<walnut-card thread="${FENCE}" state="answered"/>`)).toBe(true)
    expect(linesOnly(`<walnut-card thread="${FENCE}" state="answered"/>\n<walnut-turn status="agent-ack"/>`)).toBe(true)
    expect(linesOnly(`Done.\n<walnut-card thread="${FENCE}" state="answered"/>`)).toBe(false)
    expect(linesOnly('No lines at all.')).toBe(false)
    expect(linesOnly(undefined)).toBe(false)
  })
})

describe('the parts taken from the turn\'s last message with words', () => {
  const cards = (text: string): CardTag[] => readCardTags(text, { reply: true }).cards

  it('a card for a thread that message has a line for gets that line\'s part; any other gets its whole text, lines out', () => {
    const out = earlierParts(cards(`<walnut-card thread="${FENCE}" state="answered"/>\n<walnut-card thread="${SEEDS}" state="answered"/>\n<walnut-card thread="${WIRE}" state="working"/>`), EARLIER)
    expect(out.map((c) => [c.thread, c.part?.trim()])).toEqual([[FENCE, fencePart], [SEEDS, seedsPart], [WIRE, `${fencePart}\n\n${seedsPart}`]])
  })

  it('a line of that message naming an id a merge put under another thread speaks for that thread', () => {
    const OLD = 'th-dddddddddddd'
    const file = { version: 1, taskId: 'lead-1', threads: [{ id: FENCE, title: 'Orchard fence', state: 'working', was: [OLD], messages: [], createdAt: at(0), updatedAt: at(0), by: 'task:lead-1' }] } as never
    const out = earlierParts(cards(`<walnut-card thread="${FENCE}" state="answered"/>`), `${fencePart}\n<walnut-card thread="${OLD}" state="answered"/>\n\n${seedsPart}`, file)
    expect(out[0].part?.trim()).toBe(fencePart)
  })

  it('a card with a part of its own keeps it', () => {
    const own = { thread: FENCE, state: 'answered', part: 'Posts in.' } as CardTag
    expect(earlierParts([own], EARLIER)).toEqual([own])
  })

  it('a card with a summary of its own takes no part: an older line keeps its summary as its words', () => {
    const older = { thread: FENCE, state: 'answered', summary: 'Posts are in; the gate hangs Friday.' } as CardTag
    const newer = { thread: SEEDS, state: 'answered' } as CardTag
    const out = earlierParts([older, newer], EARLIER)
    expect(out[0]).toEqual(older)
    expect(out[1].part?.trim()).toBe(seedsPart)
  })

  it('the newest row of words before the turn\'s end: tool rows, the lines-only row, rows after the end and engine errors are no words', () => {
    const rows = [
      row('Looking at the plan.', 1), row(EARLIER, 2), row('tool output', 3, { kind: 'tool' }),
      row(`<walnut-card thread="${FENCE}" state="answered"/>`, 4), row('A later turn\'s words.', 9),
    ]
    expect(lastWords(rows, at(5))?.text).toBe(EARLIER)
  })
})

describe('the read is bounded and never on the Stop hook\'s path', () => {
  it('reads from the previous turn\'s end; a slow or failed read leaves the cards as they are', async () => {
    let since = ''
    setEarlierRowsForTest(async (_sid, from) => { since = from; return [row(EARLIER, 2)] })
    expect(await earlierWords('s-1', at(5), at(0))).toBe(EARLIER)
    expect(since).toBe(at(0))
    // No earlier end known: a bounded look back.
    await earlierWords('s-1', at(40))
    expect(since).toBe(at(10))
    setEarlierRowsForTest(async () => { throw new Error('transcript gone') })
    expect(await earlierWords('s-1', at(5), at(0))).toBeUndefined()
    setEarlierRowsForTest(() => new Promise(() => {}))
    const t0 = Date.now()
    const lines = readCardTags(`<walnut-card thread="${FENCE}" state="answered"/>`, { reply: true }).cards
    expect(await withEarlierParts(lines, { sessionId: 's-1', reply: `<walnut-card thread="${FENCE}" state="answered"/>`, endedAt: at(5), since: at(0) })).toEqual(lines)
    expect(Date.now() - t0).toBeLessThan(READ_MS + 1000)
  }, 10_000)

  it('a reply with words of its own is read as it is', async () => {
    let read = false
    setEarlierRowsForTest(async () => { read = true; return [row(EARLIER, 2)] })
    const reply = `Posts in.\n<walnut-card thread="${FENCE}" state="answered"/>`
    const lines = readCardTags(reply, { reply: true }).cards
    expect(await withEarlierParts(lines, { sessionId: 's-1', reply, endedAt: at(5) })).toEqual(lines)
    expect(read).toBe(false)
  })
})

describe('a decision line held from the Stop check', () => {
  it('takes the earlier reply\'s part as its description', async () => {
    setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    const ask = 'Which wire for the fence?'
    const words = 'Two wires fit the posts: welded mesh lasts twenty years, chicken wire costs half. I pick welded mesh.'
    const decision = `<walnut-card thread="${WIRE}" state="needs" ask="${ask}" options="Welded mesh; Chicken wire" kind="spending" why="it is over the budget"/>`
    setEarlierRowsForTest(async () => [row(`${words}\n${decision}`, 2)])
    // Held at the Stop check with no part (the shape holds no words); the final message is a state line only.
    const held = readCardTags(decision, { reply: true }).cards.map(({ part: _p, ...c }) => c as CardTag)
    const final = `<walnut-card thread="${FENCE}" state="working"/>`
    const out = await withEarlierParts([...held, ...readCardTags(final, { reply: true }).cards], { sessionId: 's-1', reply: final, endedAt: at(5), since: at(0) })
    const t = { title: 'Fence wire', titled: true, state: 'working', messages: [] } as unknown as OrgThread
    expect(needsPatch(t, out[0])).toMatchObject({ state: 'needs', ask, reply: words, reply_is: 'reply' })
  })
})
