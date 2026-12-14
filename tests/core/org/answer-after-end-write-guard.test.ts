/**
 * A turn end writes a thread's description first and the answer under his message after it, in two
 * writes of one queued card write (org/reply-card.ts applyReplyCards: applyThreadLines, then
 * filePartAnswers). A test that waits for the description and then reads the answer at once reads
 * between them on a busy host. It reads the answer only once the end's writes are over: the
 * session's card writes ended (`cardsWritten`, status-thread-carded.ts), or the end's status
 * question was asked (`questionAfter`, which waits for those writes).
 *
 * 2026-12-14: tests/e2e/reply-card-turn-end-once.test.ts S2 read the answer 821 ms into the test,
 * before it was filed (the same file's S1 had the same shape). A new test of this shape fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../../e2e')
const WAITS_DESCRIPTION = /vi\.waitFor\([^\n]*descriptionOf\(/
const READS_ANSWER = /^\s*expect\([^\n]*\.answer\b/
const WRITES_OVER = /\bcardsWritten\(|\bquestionAfter\(/

/** Each wait for a description followed by a read of an answer with no sign between that the end's writes are over. */
function readsBetweenWrites(text: string): number[] {
  const lines = text.split('\n')
  const out: number[] = []
  for (const [i, line] of lines.entries()) {
    if (!WAITS_DESCRIPTION.test(line)) continue
    // The statement before the wait may be the end's own question (questionAfter waits for its writes).
    const before = lines[i - 1] ?? ''
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!
      if (/^\s*\/\//.test(l)) continue
      if (WRITES_OVER.test(l)) break
      if (READS_ANSWER.test(l)) { if (!WRITES_OVER.test(before) && !WRITES_OVER.test(line)) out.push(i + 1); break }
      // Only the statements right after the wait: anything else ends the shape.
      break
    }
  }
  return out
}

describe('a test reads the answer under his message only once the end\'s writes are over', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.test.ts')).map((f) => ({ file: f, text: fs.readFileSync(path.join(DIR, f), 'utf8') }))

  it('the scan finds the shape, and the signals that end it', () => {
    const wait = "    await vi.waitFor(async () => { expect(descriptionOf(await thread(t))).toBe(A) }, { timeout: 10_000 })"
    const read = "    expect((await thread(t)).messages[0].answer?.text).toBe(A)"
    expect(readsBetweenWrites([wait, read].join('\n'))).toEqual([1])
    expect(readsBetweenWrites([wait, '    expect(await cardsWritten(SID)).toBe(true)', read].join('\n'))).toEqual([])
    expect(readsBetweenWrites(['    await questionAfter(await resultEnds([], A))', wait, read].join('\n'))).toEqual([])
    expect(files.filter(({ text }) => WAITS_DESCRIPTION.test(text)).length).toBeGreaterThan(0)
  })

  it('no test of the e2e folder reads it between the writes', () => {
    const found = files.flatMap(({ file, text }) => readsBetweenWrites(text).map((line) => `${file}:${line}`))
    expect(found, 'wait for the end\'s writes (cardsWritten or questionAfter) before reading the answer').toEqual([])
  })
})
