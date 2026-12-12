/**
 * Guard, the class (2026-12-12, QA on a served build): reworded holding words became an answered card's
 * description, and a line the Done check read `handed` was still written "as given". One reader of
 * holding words (src/core/org/holding-words.ts, asked only through thread-summary-content.ts
 * onlyHoldsWork), asked by every door that writes a card's description or marks it answered, and the
 * Done check's `handed` verdict held by both line doors. A new door, a second reader, or a door that
 * skips the reader or the verdict fails here. Every writer of state answered is listed by
 * tests/core/org/answered-readable-guard.test.ts (b); this checks each listed door asks this reader.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('holding words: one reader, at every door', () => {
  it('the meaning reader is asked only through onlyHoldsWork', () => {
    const importers = walk('src').filter((f) => /from '\.{1,2}\/(?:[\w-]+\/)*holding-words\.js'/.test(code(f)))
    expect(importers).toEqual([path.join('src', 'core', 'org', 'thread-summary-content.ts')])
    expect(code('src/core/org/thread-summary-content.ts')).toMatch(/export function onlyHoldsWork\([\s\S]{0,1200}clausePromisesOnly\(c, held\)/)
  })

  it('every door that writes a description or marks a card answered asks onlyHoldsWork', () => {
    // answeredReadable and readableOn (updateThread, the open route, thread_update), the line plan, a reply's part under his message.
    const doors: Record<string, RegExp> = {
      'src/core/org/thread-answered-readable.ts': /export function readableOn\([\s\S]{0,400}onlyHoldsWork\([\s\S]*export function answeredReadable\([\s\S]{0,800}onlyHoldsWork\(/,
      'src/core/sessions/status-thread-line.ts': /export function readablePlan\([^\n]*\n  const holds = \(w: string\): boolean => !!line\.doneHeld \|\| onlyHoldsWork\(w\);/,
      'src/core/org/reply-part-answers.ts': /onlyHoldsWork\(kept\)/,
      'src/core/org/threads-model.ts': /'refuse' in answeredReadable\(cur, next, undefined\)\) throw new ThreadError\('nothing_to_read'/,
    }
    for (const [f, re] of Object.entries(doors)) expect(code(f), f).toMatch(re)
  })
})

describe('the Done check\'s handed verdict wins at both line doors', () => {
  it('the turn\'s end waits for the read, at most inside the write queue\'s hold, before it writes, and both line doors hold a line read handed', async () => {
    const card = code('src/core/org/reply-card.ts')
    expect(card).toMatch(/stopTold = await writeUnderDoneCheck\(\{[^\n]*write: async \(held, made\) => \{ await writtenByTurn\(/)
    expect(card).toMatch(/const doneBy = Date\.now\(\) \+ doneReadTimes\(\)\.turnWaitMs;/)
    expect(card).toMatch(/doneHeldLine\(file\.taskId, t\.id, /)
    expect(code('src/core/org/done-turn-end.ts')).toMatch(/await doneVerdictsFirst\(x\.taskId, x\.sessionId, x\.threads, x\.lines, x\.byMs\);[\s\S]{0,400}await x\.write\(held, made\);[\s\S]{0,200}lateUndos\(late, made\)/)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/const line = withDoneHeld\(file\.taskId, /)
    // The wait ends inside the queue's hold (review r1 of the fix, B1): a later turn's write never starts beside it.
    const { DONE_TURN_WAIT_MS } = await import('../../../src/core/org/done-has-result.js')
    const { CARD_WRITE_HOLD_MS } = await import('../../../src/core/sessions/status-thread-carded.js')
    expect(DONE_TURN_WAIT_MS).toBeLessThanOrEqual(CARD_WRITE_HOLD_MS - 4_000)
  })

  it('a reply\'s part under his message and a close line honour the verdict (review r1 of the fix, M1, M2)', () => {
    const parts = code('src/core/org/reply-part-answers.ts')
    expect(parts).toMatch(/const holds = unsure \|\| doneHeld \|\| /)
    expect(parts.match(/doneHeldLine\(file\.taskId, t\.id, words\)/g)?.length).toBe(2)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/if \(plan\.patch\?\.close && endsMatter\(line\.state\) && \(held \|\| !!line\.doneHeld\)\) return 'nothing_to_read';/)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/const fallback = patch\.close && !line\.doneHeld && /)
  })

  it('the late telling skips only the lines the write held, and undoes a late handed line', () => {
    const read = code('src/core/org/done-read.ts')
    expect(read).toMatch(/if \(input\.held\?\.has\(thread\) \|\| r\.atStop\.has\(thread\)/)
    expect(read).toMatch(/v\.kind === 'handed' \? input\.undo\?\.get\(thread\)/)
  })
})
