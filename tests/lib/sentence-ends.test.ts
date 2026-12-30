/** Where a sentence ends (src/lib/sentence-ends.ts), and every reader of a card's line that asks it. Made-up garden words. */
import { describe, expect, it } from 'vitest'
import { firstSentenceIn, sentenceEnds } from '../../src/lib/sentence-ends'
import { firstSentence } from '../../src/core/org/ask-card'
import { firstSentenceLatest } from '../../src/lib/thread-latest'
import { bodyWithoutHead, headTldrOf } from '../../web/src/components/org/thread-tldr'

/** Each with its sentences. */
const LINES: ReadonlyArray<readonly string[]> = [
  ['Hello Mrs. Alice, the boards came.', 'They are dry.'],
  ['Ask Dr. Bob about the pears.', 'He knows.'],
  ['Mr. and Mrs. Alice came.', 'We cut the lid.'],
  ['St. Carol has No. 5 today.', 'The rest is shut.'],
  ['Use soft wood, e.g. larch or fir.', 'It lasts.'],
  ['**Hello Mrs. Alice.**', 'The boards came.'],
  ['The bed is for Bob.', 'It is dug.'], ['We take option B.', 'It is cheaper.'], ['I checked the DNS.', 'It is fine.'],
  ['It is version 1.2.', 'Take it.'], ['Is it dry?', 'Yes.', 'No rain came.'], ['Done!', 'Next is the lid.'],
  ['\u597d\u4e86\u3002', '\u660e\u5929\u6765\u3002'],
]
const spaced = (s: readonly string[]) => s.join(/[\u3002]/.test(s[0]!) ? '' : ' ')

describe('a sentence ends where it ends', () => {
  it.each(LINES.map((s) => [spaced(s), s] as const))('%s', (line, sentences) => {
    let from = 0
    expect(sentenceEnds(line).map((end) => { const s = line.slice(from, end).trim(); from = end; return s })).toEqual(sentences)
    expect(firstSentenceIn(line)).toBe(sentences[0])
  })
  it('words with no mark are one', () => { expect([sentenceEnds('the lid is cut'), firstSentenceIn('the lid is cut')]).toEqual([[], 'the lid is cut']) })
})

it.each(LINES.map((s) => [spaced(s), s] as const))('the readers of a card\'s line take it whole: %s', (line, sentences) => {
  const bare = sentences[0]!.replace(/\*/g, '')
  expect(firstSentence(line).replace(/\*/g, '')).toBe(bare)
  expect(firstSentenceLatest(line)).toBe(bare)
  expect(headTldrOf({ title: 'Raised bed', reply: line } as never)).toBe(bare)
  // The box under that line goes on with the next sentence, never from the middle of one.
  expect(bodyWithoutHead(line, bare).replace(/\*/g, '')).toBe(spaced(sentences.slice(1)))
})
it('a line an older reader cut in its middle takes nothing off the words', () => {
  expect(bodyWithoutHead('Hello Mrs. Alice, the boards came. They are dry.', 'Hello Mrs.')).toBe('Hello Mrs. Alice, the boards came. They are dry.')
})
