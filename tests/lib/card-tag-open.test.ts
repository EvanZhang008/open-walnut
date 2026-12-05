/**
 * The opening line (src/lib/card-tag.ts; experiment threads_card_stream): `<walnut-card open="th-..."/>`
 * before a thread's words names the thread, and the thread's end line closes them. Between the pair
 * is that thread's card, whole; text outside every pair is no card's. The parser reads and hides an
 * opening line whatever the switch says. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { cardOpenLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { cardStreamParts } from '../../src/lib/card-stream.js'
import { stripInternalLines } from '../../src/lib/internal-lines.js'

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const C = 'th-cccccccccccc'
const end = (id: string, state = 'answered', more = '') => `<walnut-card thread="${id}" state="${state}"${more}/>`
const reply = (...lines: string[]) => lines.join('\n')
const parts = (text: string) => readCardTags(text, { reply: true }).cards.map((c) => [c.thread, c.part])

describe('the opening line is a card tag every reader hides', () => {
  it('is written as a self-closing walnut-card tag with only open', () => {
    expect(cardOpenLine(A)).toBe(`<walnut-card open="${A}"/>`)
  })

  it('is no card, no error, and is gone from the text, with the switch read or not', () => {
    const text = reply('Hello.', cardOpenLine(A), 'The fence is up.', end(A))
    for (const opts of [{}, { reply: true }, { reply: true, under: true }]) {
      const read = readCardTags(text, opts)
      expect(read.errors).toEqual([])
      expect(read.cards.map((c) => c.thread)).toEqual([A])
      expect(read.opens ?? []).toEqual([A])
      expect(read.text).not.toContain('walnut-card')
      expect(read.text).toContain('The fence is up.')
    }
    // As an end line in the middle does: the lines around it stay as written.
    expect(stripInternalLines(text)).toBe('Hello.\nThe fence is up.')
  })

  it('never counts as a card line: six pairs are six cards, and an opening far up is not misplaced', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `th-${x.repeat(12)}`)
    const text = ids.map((id) => reply(cardOpenLine(id), `Words for ${id}.`, end(id))).join('\n')
    const read = readCardTags(text, { reply: true })
    expect(read.errors).toEqual([])
    expect(read.cards).toHaveLength(6)
    // Off (no reply option): an opening at the top is no misplaced card line.
    expect(readCardTags(reply(cardOpenLine(A), 'One.', 'Two.', 'Three.', 'Four.', 'Five.', end(A))).errors).toEqual([])
  })

  it('in a code fence or inside a sentence it stays text', () => {
    const fenced = reply('The opening looks like this:', '```', cardOpenLine(A), '```', 'Done.', end(A))
    expect(readCardTags(fenced, { reply: true }).opens ?? []).toEqual([])
    expect(stripCardTags(fenced)).toContain(cardOpenLine(A))
    const quoted = `Write ${cardOpenLine(A)} before the words.\n${end(A)}`
    expect(readCardTags(quoted, { reply: true }).opens ?? []).toEqual([])
    expect(stripCardTags(quoted)).toContain(cardOpenLine(A))
  })

  it('may run over several lines, as any card tag', () => {
    const text = reply('<walnut-card', `  open="${A}"`, '/>', 'The gate is hung.', end(A))
    const read = readCardTags(text, { reply: true })
    expect(read.opens ?? []).toEqual([A])
    expect(parts(text)).toEqual([[A, 'The gate is hung.']])
    expect(read.text).toBe('The gate is hung.')
  })

  it('while it streams, no step of it shows', () => {
    const text = reply('Here is where things stand.', cardOpenLine(A), 'The fence')
    for (let n = 1; n <= text.length; n++) expect(stripInternalLines(text.slice(0, n), true), `after ${n}`).not.toMatch(/<walnut-c/)
  })
})

describe('the bounds: the text between a pair is the card, outside every pair no card', () => {
  it('one thread', () => {
    expect(parts(reply('Hi, quick update.', cardOpenLine(A), 'The fence is up.', '', end(A), 'Anything else?'))).toEqual([[A, 'The fence is up.']])
  })

  it('two threads, each its own words, the words between pairs on neither', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), 'Meanwhile, the weather turned.', cardOpenLine(B), 'Seeds arrive Friday.', end(B, 'working'))
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds arrive Friday.']])
  })

  it('three threads with their end lines grouped at the end: each card holds only its own words', () => {
    // Without openings this is the 2026-12-04 failure: every line takes the whole reply.
    const bare = reply('Fence: two metres.', 'Seeds: Friday.', 'Hedge: trimmed.', end(A), end(B), end(C))
    expect(parts(bare).map(([, p]) => p)).toEqual(Array(3).fill('Fence: two metres.\nSeeds: Friday.\nHedge: trimmed.'))
    // With openings, a thread whose end line comes later keeps the words after its opening only.
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), cardOpenLine(B), 'Seeds: Friday.', end(B), cardOpenLine(C), 'Hedge: trimmed.', end(C))
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds: Friday.'], [C, 'Hedge: trimmed.']])
  })

  it('a lone end line in a reply with pairs takes no words (its state and latest only), and is no fault', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), 'Words for him alone.', end(B, 'working', ' latest="On the seeds"'))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, 'Fence: two metres.'], [B, '']])
    expect(read.faults ?? []).toEqual([])
  })

  it('a reply with no opening line reads exactly as before', () => {
    const text = reply('Fence: two metres.', end(A), 'Seeds: Friday.', end(B))
    const read = readCardTags(text, { reply: true })
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds: Friday.']])
    expect(read.opens ?? []).toEqual([])
    expect(read.faults ?? []).toEqual([])
  })
})

describe('faults: one clear behaviour each, told once, his card never guessed', () => {
  const faultsOf = (text: string) => readCardTags(text, { reply: true }).faults ?? []

  it('an opening with no end line by the end of the message: its words go on no card', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.')
    const read = readCardTags(text, { reply: true })
    expect(read.cards).toEqual([])
    expect(read.errors).toEqual([])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringMatching(new RegExp(`${A}.*no end line`)) }])
    expect(read.text).toBe('Fence: two metres.')
  })

  it('an end line of another thread than the open one: the words go on no card, that line has none', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(B))
    expect(parts(text)).toEqual([[B, '']])
    expect(faultsOf(text)).toEqual([{ thread: A, error: expect.stringMatching(new RegExp(`${A}.*${B}`)) }])
  })

  it('a second opening before the first closed: the first one\'s words go on no card, the second pair stands', () => {
    const text = reply(cardOpenLine(A), 'Fence words.', cardOpenLine(B), 'Seed words.', end(B), end(A))
    expect(parts(text)).toEqual([[B, 'Seed words.'], [A, '']])
    expect(faultsOf(text)).toEqual([{ thread: A, error: expect.stringMatching(new RegExp(`${A}.*${B}`)) }])
  })

  it('the same thread opened twice: the first pair is the card, the second pair is not read', () => {
    const text = reply(cardOpenLine(A), 'Fence first.', end(A), cardOpenLine(A), 'Fence again.', end(A, 'working'))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.state, c.part])).toEqual([[A, 'answered', 'Fence first.']])
    // Not "two card lines name it": that would drop the right card too.
    expect(read.errors).toEqual([])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringMatching(/opened twice/) }])
    expect(read.text).not.toContain('walnut-card')
  })

  it('an opening that names no thread id: ignored as an opening, told, its words on no card', () => {
    for (const value of ['none', 'th-...']) {
      const text = reply(`<walnut-card open="${value}"/>`, 'Fence words.', end(A))
      const read = readCardTags(text, { reply: true })
      expect(read.opens ?? []).toEqual([])
      expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, '']])
      expect(read.faults ?? []).toEqual([{ error: expect.stringContaining(JSON.stringify(value)) }])
      expect(read.text).not.toContain('walnut-card')
    }
  })

  it('an opening with other attributes is told, and its end line takes no words', () => {
    const text = reply(`<walnut-card open="${A}" state="working"/>`, 'Fence words.', end(A))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, '']])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringContaining('alone') }])
  })

  it('faults are no read errors: the check before the turn\'s end never holds a turn for them', () => {
    const text = reply(cardOpenLine(A), 'Fence words.', cardOpenLine(B), 'More.')
    expect(readCardTags(text, { reply: true }).errors).toEqual([])
  })

  it('with the reply switch off the opening is only hidden: no bounds, no faults', () => {
    const read = readCardTags(reply(cardOpenLine(A), 'Fence words.'))
    expect(read.faults ?? []).toEqual([])
    expect(read.text).toBe('Fence words.')
  })
})

describe('the live reader: the pairs of a reply as it streams', () => {
  it('names the open thread and its words so far, then closed with the same words as the card', () => {
    const head = reply('Quick update.', cardOpenLine(A), 'The fence is')
    expect(cardStreamParts(head)).toEqual([{ thread: A, words: 'The fence is', closed: false }])
    const full = reply('Quick update.', cardOpenLine(A), 'The fence is up.', end(A), cardOpenLine(B), 'Seeds')
    expect(cardStreamParts(full)).toEqual([{ thread: A, words: 'The fence is up.', closed: true }, { thread: B, words: 'Seeds', closed: false }])
    // The words of a closed pair are exactly the card's part.
    expect(cardStreamParts(full)[0].words).toBe(readCardTags(full, { reply: true }).cards[0].part)
  })

  it('a half-written end line or opening never shows among the words', () => {
    const text = reply(cardOpenLine(A), 'The fence is up.', '<walnut-card thread="th-aaa')
    expect(cardStreamParts(text)).toEqual([{ thread: A, words: 'The fence is up.', closed: false }])
    expect(cardStreamParts(reply('Hi.', '<walnut-card open="th-aa'))).toEqual([])
  })

  it('a reply with no opening line streams no card, and a duplicate or unclosed pair gives no words to the wrong card', () => {
    expect(cardStreamParts(reply('Fence: two metres.', end(A)))).toEqual([])
    const dup = reply(cardOpenLine(A), 'First.', end(A), cardOpenLine(A), 'Again.')
    expect(cardStreamParts(dup)).toEqual([{ thread: A, words: 'First.', closed: true }])
    const crossed = reply(cardOpenLine(A), 'Fence.', cardOpenLine(B), 'Seeds.')
    expect(cardStreamParts(crossed)).toEqual([{ thread: B, words: 'Seeds.', closed: false }])
  })
})
