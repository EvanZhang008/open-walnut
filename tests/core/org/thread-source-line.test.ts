/**
 * The source line naming a thread's own replies (src/lib/readback-kinds.ts THREAD_SOURCE_LINE): the
 * readback hook takes it for an op written from those replies (thread_compact), and Walnut takes it off
 * the combined words he reads (src/core/org/thread-compact-run.ts withoutThreadSourceLine), since the
 * replies it names stay in the card's fold; each cause it covers must be one a reply gave
 * (causesNoReplyGave). 2026-12-17: such a line stayed on his card. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { causesNoReplyGave, withoutThreadSourceLine } from '../../../src/core/org/thread-compact-run.js'

const WORDS = 'The pump stopped because the filter clogged; it is clean now.'

describe('the thread source line', () => {
  it.each([
    ['a line of its own', `${WORDS}\n\nSource: this thread's replies; not checked by me.`],
    ['its own words for the replies, a note in brackets', `${WORDS}\nSource: this thread's own earlier replies (test data); not checked by me.`],
    ['a curly apostrophe and a comma', `${WORDS}\nSources: this thread\u2019s replies, not checked by me`],
  ])('%s is taken off, the rest kept whole', (_name, text) => {
    expect(withoutThreadSourceLine(text)).toEqual({ text: WORDS, named: true })
  })

  it.each([
    ['no such line', 'The pump runs again.'],
    ['a source line about something else', 'The pump runs again.\nSource: task 0f3a9c1e, its log; not checked by me.'],
    ['the thread by its id', 'The pump runs again.\nSource: th-0000000c0d01 replies; not checked by me.'],
    ['a line with a fact after it', 'The pump runs again.\nSource: this thread\'s replies, /garden/logs/pump.txt'],
    ['the words inside a sentence', 'The source of the leak is this thread of pipe.'],
  ])('%s stays as it is', (_name, text) => {
    expect(withoutThreadSourceLine(text)).toEqual({ text, named: false })
  })
})

describe('the causes the line covers', () => {
  const replies = [{ text: 'The pump stopped.' }, { text: 'It stopped because its filter was clogged with leaves.' }, { text: 'Cleaned; it runs.' }]
  it('a cause a reply gave, as it said it (case, spacing and punctuation aside), passes', () => {
    expect(causesNoReplyGave('The pump stopped Because its filter was  clogged with leaves. I cleaned it.', replies)).toEqual([])
    expect(causesNoReplyGave('The pump runs again.', replies)).toEqual([])
  })
  it('a cause no reply gave is named, each once', () => {
    expect(causesNoReplyGave('The pump stopped because the fuse blew. It runs.', replies)).toEqual(['because the fuse blew'])
    expect(causesNoReplyGave('It stopped due to a power cut; the filter was clogged because of leaves.', replies)).toEqual(['due to a power cut', 'because of leaves'])
  })
})
