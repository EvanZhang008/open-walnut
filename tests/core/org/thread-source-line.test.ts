/**
 * The source line naming a thread's own replies (src/lib/readback-kinds.ts THREAD_SOURCE_LINE): the
 * readback hook takes it for an op written from those replies (thread_compact), and Walnut takes it off
 * the combined words he reads (src/core/org/thread-compact-run.ts withoutThreadSourceLine), since the
 * replies it names stay in the card's fold. 2026-12-17: such a line stayed on his card. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { withoutThreadSourceLine } from '../../../src/core/org/thread-compact-run.js'

describe('the thread source line', () => {
  it.each([
    ['a line of its own', 'The pump stopped because the filter clogged; it is clean now.\n\nSource: this thread\'s replies; not checked by me.'],
    ['its own words for it', 'The pump stopped because the filter clogged; it is clean now.\nSource: this thread\'s own earlier replies (test data); not checked by me.'],
    ['the thread by its id', 'The pump stopped because the filter clogged; it is clean now.\n- Sources: th-0000000c0d01 replies, not checked by me'],
  ])('%s is taken off, the rest kept whole', (_name, text) => {
    expect(withoutThreadSourceLine(text)).toBe('The pump stopped because the filter clogged; it is clean now.')
  })

  it('leaves words with no such line, and a source line about something else, as they are', () => {
    expect(withoutThreadSourceLine('The pump runs again.')).toBe('The pump runs again.')
    const other = 'The pump runs again.\nSource: task 0f3a9c1e, its log; not checked by me.'
    expect(withoutThreadSourceLine(other)).toBe(other)
    // A sentence that only mentions the word inside the text is no line.
    expect(withoutThreadSourceLine('The source of the leak is this thread of pipe.')).toBe('The source of the leak is this thread of pipe.')
  })
})
