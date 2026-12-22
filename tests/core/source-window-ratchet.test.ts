/**
 * A guard over source text reads the block it means, never "within N characters": main CI went red on
 * 2026-12-22 because a comment grew inside a handler whose guard said `onAlarm.addListener[\s\S]{0,600}
 * releaseIdle()`, while the handler still called it. The reverse is worse: a window wide enough to pass
 * reaches the next function, and the guard holds on a call that is not there.
 * tests/helpers/source-calls.ts reads a call whole. The windows of 100 characters or more that were
 * here that day may only go down.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { callsOf } from '../helpers/source-calls'

const TESTS = path.resolve(__dirname, '..')
/** `[\s\S]{0,600}` and `.{0,600}` in a regular expression. */
const WINDOW = /(?:\[\\s\\S\]|\.)\{0,\d{3,}\}/g
const MOST = 285

function windows(): number {
  let total = 0
  const own = [path.relative(TESTS, __filename), path.join('helpers', 'source-calls.ts')]
  for (const f of fs.readdirSync(TESTS, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(f) || own.includes(f) || f.includes('node_modules')) continue
    total += fs.readFileSync(path.join(TESTS, f), 'utf8').match(WINDOW)?.length ?? 0
  }
  return total
}

describe('source guards read a block, not a window of characters', () => {
  it('no new window of 100 characters or more', () => {
    const total = windows()
    expect(total, `${total} windows, at most ${MOST}: read the block itself (tests/helpers/source-calls.ts). When you took some out, lower MOST.`).toBeLessThanOrEqual(MOST)
  })

  it('callsOf reads a whole call, its comments left out, and nothing after it', () => {
    const src = `on.add((a) => {\n  // later()\n  go(')') // ${'long '.repeat(300)}\n  done()\n})\non.add(() => other())\nafter()`
    const [first, second, ...rest] = callsOf(src, 'on.add')
    expect(rest).toEqual([])
    expect(first).toContain('done()')
    expect(first).not.toMatch(/later|other|after/)
    expect(second).toContain('other()')
    expect(callsOf(src, 'on.remove')).toEqual([])
  })
})
