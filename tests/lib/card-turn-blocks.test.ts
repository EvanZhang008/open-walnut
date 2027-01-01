/**
 * One message that opens the same thread again is read as blocks (card-turn-blocks.ts), each as a message of its own is:
 * three answers to three Requests of one card, each with its own line, kept only the first (2026-12-26). Made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import { cardOpenLine } from '../../src/lib/card-tag.js'
import { messageBlocks, readTurnBlocks } from '../../src/lib/card-turn-blocks.js'

const A = 'th-aaaaaaaaaaaa', B = 'th-bbbbbbbbbbbb'
const end = (id: string, more = 'state="done"') => `<walnut-card thread="${id}" ${more}/>`
const block = (id: string, words: string, more?: string) => [cardOpenLine(id), words, end(id, more)].join('\n')
const READ = { reply: true, said: true }
/** Each block's lines: thread, words, the Requests it names. */
const lines = (...messages: string[]) => readTurnBlocks(messages, READ).reads.map((r) => r.cards.map((c) => [c.thread, c.part, c.continues]))
const told = (...messages: string[]) => readTurnBlocks(messages, READ).reads.flatMap((r) => [...r.errors, ...(r.faults ?? []).map((f) => f.error)])

describe('the blocks of one message', () => {
  it('each block of one thread has its words and its line, and nothing is told', () => {
    const text = ['Two things.', block(A, 'The pump runs.', 'state="done" continues="#1"'), block(A, 'The filter is clean.', 'state="done" continues="#2"')].join('\n\n')
    expect(lines(text)).toEqual([[[A, 'The pump runs.', [1]]], [[A, 'The filter is clean.', [2]]]])
    expect(told(text)).toEqual([])
    expect(readTurnBlocks(['Before.', text], READ).of).toEqual([0, 1, 1])
  })

  it('a message that opens each thread once is itself, letter for letter', () => {
    for (const text of ['No card here.', block(A, 'The pump runs.'), [block(A, 'The pump runs.'), block(B, 'Ten pots.')].join('\n\n'), `Write \`${cardOpenLine(A)}\` twice: \`${cardOpenLine(A)}\``]) expect(messageBlocks(text)).toEqual([text])
  })

  it('an opening in a code fence, or one written inline, is read as the reader reads it', () => {
    expect(messageBlocks([block(A, 'The pump runs.'), '```', block(A, 'An example.'), '```'].join('\n'))).toHaveLength(1)
    expect(lines(`${block(A, 'The pump runs.')}\n${cardOpenLine(A)} The filter is clean.\n${end(A)}`)).toEqual([[[A, 'The pump runs.', undefined]], [[A, 'The filter is clean.', undefined]]])
  })

  it('words above an opening right over its own line go with that line', () => {
    expect(lines([block(A, 'The pump runs.'), 'The filter is clean.', cardOpenLine(A), end(A)].join('\n'))).toEqual([[[A, 'The pump runs.', undefined]], [[A, 'The filter is clean.', undefined]]])
  })

  it('a block left open, then the same thread opened again: its words stay above the later ones', () => {
    expect(lines([cardOpenLine(A), 'The pump runs.', block(A, 'The filter is clean.')].join('\n')).at(-1)).toEqual([[A, 'The pump runs.\n\nThe filter is clean.', undefined]])
  })

  it('lines at the end of the reply, after blocks of other threads, take their own words', () => {
    expect(lines([block(A, 'The pump runs.'), cardOpenLine(B), 'Ten pots.', cardOpenLine(A), 'The filter is clean.', end(A), end(B)].join('\n'))).toEqual([[[A, 'The pump runs.', undefined]], [[A, 'The filter is clean.', undefined], [B, 'Ten pots.', undefined]]])
  })

  const ASKS = 'needs="you" options="Order it; Wait" kind="user_own" why="His garden" latest="Which seal to order"', CLOSES = 'state="done" words="That is all"'

  it.each([['a decision', ASKS], ['a close on his words', CLOSES]])('a block below %s of its thread is read, and that line stays the last of its thread', (_what, line) => {
    const text = [block(A, 'Order a seal?', line), block(B, 'Ten pots.'), block(A, 'The pump runs.', 'state="done" continues="#1"')].join('\n')
    expect(lines(text)).toEqual([[[B, 'Ten pots.', undefined]], [[A, 'The pump runs.', [1]]], [[A, 'Order a seal?', undefined]]])
    expect(told(text)).toEqual([])
    expect(readTurnBlocks(['Before.', text, 'After.'], READ).of).toEqual([0, 1, 1, 1, 2])
  })

  it('two lines that each say how the card ends: the first is read, the other is told, and an answer between them is kept', () => {
    const text = [block(A, 'Order a seal?', ASKS), block(A, 'The pump runs.', 'state="done" continues="#1"'), end(A, CLOSES)].join('\n')
    expect(lines(text).flat()).toEqual([[A, 'The pump runs.', [1]], [A, 'Order a seal?', undefined]])
    expect(told(text)).toEqual([`two lines of one reply say how ${A} ends, a decision or a close on his words each: the first was read, the later one was not`])
  })

  it('a block below a merge of its thread is on no card, and told', () => {
    const text = [block(A, 'Order a seal?', `merge="${B}"`), block(A, 'The pump runs.')].join('\n')
    expect(messageBlocks(text)).toEqual([text])
    expect(told(text)).toEqual([expect.stringContaining(`${A} was opened twice in one reply, the second time below its merge line`)])
  })

  it('a line with no opening starts a block when its thread had its line: with words above it or with none', () => {
    expect(lines([block(A, 'The pump runs.', 'state="done" continues="#1"'), end(A, CLOSES)].join('\n'))).toEqual([[[A, 'The pump runs.', [1]]], [[A, '', undefined]]])
    expect(lines(['The pump runs.', end(A), 'The filter is clean.', end(A)].join('\n'))).toEqual([[[A, 'The pump runs.', undefined]], [[A, 'The filter is clean.', undefined]]])
  })

  it('a line of another card inside a card\'s words cuts nothing: the words stay whole, and the line is told', () => {
    const text = [block(A, 'The pump runs.'), cardOpenLine(B), 'Ten pots.', end(A), 'And two trays.', end(B)].join('\n')
    expect(messageBlocks(text)).toEqual([text])
    expect(told(text).join(' ')).toContain(`2 card lines name ${A}`)
  })

  it('words above the lines of two cards are the nearest one\'s where the message says others of the other card below; else no card\'s', () => {
    expect(lines(['Ten pots.', end(B), end(A), 'The pump runs.', end(A)].join('\n'))).toEqual([[[B, 'Ten pots.', undefined], [A, '', undefined]], [[A, 'The pump runs.', undefined]]])
    expect(lines(['Ten pots.', end(B), end(A), end(A, 'state="wip"')].join('\n')).flat().slice(0, 2)).toEqual([[B, '', undefined], [A, '', undefined]])
    expect(readTurnBlocks([['Ten pots.', end(B), end(A)].join('\n')], READ).reads[0]!.shared).toEqual([{ text: 'Ten pots.', threads: [B, A] }])
  })

  it('what a line of any block got wrong is told with the message\'s last', () => {
    const { reads } = readTurnBlocks([[block(B, 'Ten pots.', 'state="soon"'), block(A, 'The pump runs.'), block(A, 'The filter is clean.')].join('\n')], READ)
    expect(reads).toHaveLength(2)
    expect(reads[0]!.errors).toEqual([])
    // Read without it, as wip: told once, with the message's last block, and sent back for nothing.
    expect(reads[0]!.cards.map((c) => [c.thread, c.state])).toEqual([[B, 'working'], [A, 'answered']])
    expect([reads[0]!.left, reads[1]!.errors, reads[1]!.unread]).toEqual([undefined, [], []])
    expect(reads[1]!.left?.map((x) => x.thread)).toEqual([B])
  })
})
