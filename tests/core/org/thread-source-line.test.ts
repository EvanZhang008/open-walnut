/**
 * The source line naming a thread's own replies (src/core/org/thread-compact-run.ts THREAD_SOURCE_LINE), which a
 * node may still write in its combined words (thread_compact): Walnut takes it off the words shown on the card
 * (src/core/org/thread-compact-run.ts withoutThreadSourceLine), since the replies it names stay in the
 * card's fold and the line would only repeat that. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { withoutThreadSourceLine } from '../../../src/core/org/thread-compact-run.js'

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
