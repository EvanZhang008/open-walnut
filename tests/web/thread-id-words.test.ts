/**
 * The rule a thread card's face reads its words through (web/src/components/org/thread-id-words.ts),
 * review r1 of QA round 2 (2026-12-20):
 *
 *  3. One id shape, the links' own (src/lib/thread-id-shape.ts THREAD_ID_SRC: 12 or 24 hex): a word
 *     like `th-facade` is no id; a link's destination, an href, a code span and a fenced block are
 *     never touched.
 *  4. Backticks go only as a pair around a whole id; "thread th-..." reads "another thread" once.
 *  5. The card's own id reads "this thread".
 *  6. A line that only points at a thread goes whole, so a caller asks the stripped words whether
 *     they say anything.
 *
 * Invented garden words. Pure.
 */
import { describe, expect, it } from 'vitest'
import { withoutThreadIds } from '../../web/src/components/org/thread-id-words'
import { THREAD_ID_SRC } from '../../src/lib/thread-id-shape'
import fs from 'node:fs'

const OTHER = 'th-5e6f7a8b9c0d'
const OWN = 'th-0c1d2e3f4a01'
const LONG = 'th-0a1b2c3d4e5f60718293a4b5'

describe('3. the shared id shape, and what is never touched', () => {
  it('builds on THREAD_ID_SRC: no second id shape of its own', () => {
    const src = fs.readFileSync('web/src/components/org/thread-id-words.ts', 'utf8')
    expect(src).toContain('THREAD_ID_SRC')
    expect(src).not.toMatch(/th-\[0-9a-f\]/)
    expect(THREAD_ID_SRC).toBeTruthy()
  })
  it('a word of hex is no id; a 12 or 24 hex id is', () => {
    expect(withoutThreadIds('Paint the th-facade trellis.')).toBe('Paint the th-facade trellis.')
    expect(withoutThreadIds('Sow th-c0ffee seeds.')).toBe('Sow th-c0ffee seeds.')
    expect(withoutThreadIds(`It waits on ${OTHER}.`)).toBe('It waits on another thread.')
    expect(withoutThreadIds(`It waits on ${LONG}.`)).toBe('It waits on another thread.')
  })
  it('a link destination, an href, an autolink and a thread: target keep their id', () => {
    expect(withoutThreadIds(`See [the card](thread:${OTHER}) first.`)).toBe(`See [the card](thread:${OTHER}) first.`)
    expect(withoutThreadIds(`See <a href="thread:${OTHER}">the card</a>.`)).toBe(`See <a href="thread:${OTHER}">the card</a>.`)
    expect(withoutThreadIds(`Open thread:${OTHER} now.`)).toBe(`Open thread:${OTHER} now.`)
    expect(withoutThreadIds(`See /tmp/${OTHER}.json and https://x.test/${OTHER}`)).toBe(`See /tmp/${OTHER}.json and https://x.test/${OTHER}`)
  })
  it('code is code: a span with more than the id, and a fenced block, are kept whole', () => {
    expect(withoutThreadIds(`Run \`walnut thread ${OTHER} --dry-run\` first.`)).toBe(`Run \`walnut thread ${OTHER} --dry-run\` first.`)
    const fenced = `Before:\n\`\`\`\nwalnut thread ${OTHER}\n${OTHER}\n\`\`\`\nThen water it in.`
    expect(withoutThreadIds(fenced)).toBe(fenced)
    const tilde = `~~~sh\necho ${OTHER}\n~~~\nIt waits on ${OTHER}.`
    expect(withoutThreadIds(tilde)).toBe(`~~~sh\necho ${OTHER}\n~~~\nIt waits on another thread.`)
  })
})

describe('4. ticks in pairs, "thread" said once', () => {
  it('a pair of backticks around the whole id goes with it; a lone tick is never left behind', () => {
    expect(withoutThreadIds(`It waits on \`${OTHER}\`.`)).toBe('It waits on another thread.')
    const out = withoutThreadIds(`Run \`${OTHER} --dry-run\` and \`${OTHER}\`.`)
    expect(out).toBe(`Run \`${OTHER} --dry-run\` and another thread.`)
    expect((out.match(/`/g) ?? []).length % 2).toBe(0)
  })
  it('"thread th-..." and "the thread th-..." read "another thread" once', () => {
    expect(withoutThreadIds(`The bark waits on thread ${OTHER}.`)).toBe('The bark waits on another thread.')
    expect(withoutThreadIds(`The bark waits on the thread ${OTHER}.`)).toBe('The bark waits on another thread.')
    expect(withoutThreadIds(`Thread ${OTHER} has the order.`)).toBe('Another thread has the order.')
    expect(withoutThreadIds(`Asked now in "Bark order" (thread ${OTHER}).`)).toBe('Asked now in "Bark order".')
    expect(withoutThreadIds(`Asked now in "Bark order" (${OTHER}).`)).toBe('Asked now in "Bark order".')
    expect(withoutThreadIds(`It waits on thread ${OTHER}.`)).not.toMatch(/thread another thread/)
  })
})

describe('5. the card\'s own id', () => {
  it('reads "this thread"; another id on the same line "another thread"', () => {
    expect(withoutThreadIds(`Kept on ${OWN} for now.`, OWN)).toBe('Kept on this thread for now.')
    expect(withoutThreadIds(`Moved from ${OTHER} to ${OWN}.`, OWN)).toBe('Moved from another thread to this thread.')
  })
})

describe('6. a line that only points goes whole', () => {
  it('a pointer-only line says nothing; the others stay', () => {
    expect(withoutThreadIds(`Thread: ${OTHER}`)).toBe('')
    expect(withoutThreadIds(`- \`${OTHER}\``)).toBe('')
    expect(withoutThreadIds(`Spread the bark.\n\`${OTHER}\`\nWater it in.`)).toBe('Spread the bark.\nWater it in.')
    expect(withoutThreadIds('Three centimetres under the hedge.')).toBe('Three centimetres under the hedge.')
  })
})

describe('review r2, L6: only the gaps an id left', () => {
  it('a nested list line keeps its indentation; a two-space hard break stays', () => {
    expect(withoutThreadIds('    - the hedge part waits on th-0123456789ab')).toBe('    - the hedge part waits on another thread')
    expect(withoutThreadIds('Ask th-0123456789ab first.  \nThen water.')).toBe('Ask another thread first.  \nThen water.')
    expect(withoutThreadIds('Waits on th-0123456789ab .')).toBe('Waits on another thread.')
  })
})
