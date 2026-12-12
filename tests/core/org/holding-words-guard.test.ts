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
    expect(code('src/core/org/thread-summary-content.ts')).toMatch(/export function onlyHoldsWork\([\s\S]{0,1200}clausePromisesOnly\(c\)/)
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
  it('the turn\'s end waits for the read before it writes, and both line doors hold a line read handed', () => {
    const card = code('src/core/org/reply-card.ts')
    expect(card).toMatch(/await doneVerdictsFirst\(task\.id, sessionId, nowFile\.threads, doneRead\);\n    if \(cards\.length\) await writtenByTurn\(/)
    expect(card).toMatch(/doneReadKind\(file\.taskId, t\.id, doneWords\) === 'handed'/)
    expect(code('src/core/sessions/status-thread-line.ts')).toMatch(/const line = withDoneHeld\(file\.taskId, /)
  })

  it('the late telling never tells a handed verdict "written as given"', () => {
    expect(code('src/core/org/done-read.ts')).toMatch(/if \(v\.kind === 'handed' \|\| r\.atStop\.has\(thread\)/)
  })
})
