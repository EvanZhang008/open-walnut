/**
 * Ratchet: nobody new asks "do these two texts say the same?" (AGENTS.md, "What takes judgement is said to the AI in a
 * prompt, never judged for it"). The sibling guard, no-word-judging-ratchet, lists the functions that compare words; this
 * one lists who calls them from elsewhere, since the caller is the one that hides, files or settles something by the answer.
 *
 * tests/setup/word-judge-calls.json holds the comparisons and, under `callers`, every function that asks one today. The list
 * only gets shorter: a caller goes by an id, a state, a time or a mark the agent wrote, or shows both texts. A comparison
 * nobody calls any more goes itself.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { wordJudgeCallsIn } from '../helpers/word-judge-calls.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/setup/word-judge-calls.json'), 'utf8')) as { comparisons: string[]; callers: string[] }
/** How many callers are left. Lower it with each one removed. */
const CALLERS_MAX = 240

const found: string[] = []
for (const file of execFileSync('git', ['ls-files', 'src', 'web/src'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')) {
  if (!/\.tsx?$/.test(file) || /\.test\.|\.d\.ts$/.test(file) || !fs.existsSync(path.join(ROOT, file))) continue
  found.push(...wordJudgeCallsIn(file, fs.readFileSync(path.join(ROOT, file), 'utf8'), new Set(listed.comparisons)))
}

describe('nobody new compares two texts through a shared helper', () => {
  it('no new caller', () => {
    expect(found.filter((key) => !listed.callers.includes(key)), 'These ask whether two texts say the same. Go by a record (an id, a state, a time), '
      + 'let the AI say it in a field, or show both.').toEqual([])
  })

  it('a caller that is gone leaves the list, and the list only gets shorter', () => {
    expect(listed.callers.filter((key) => !found.includes(key))).toEqual([])
    expect(new Set(listed.callers).size).toBe(listed.callers.length)
    expect(listed.callers.length).toBeLessThanOrEqual(CALLERS_MAX)
  })

  it('a comparison nobody calls leaves the list', () => {
    expect(listed.comparisons.filter((name) => !found.some((key) => key.endsWith(` ${name}`)))).toEqual([])
  })

  it('the scan sees a call, a comparison handed on, and one under another name; a word of the file\'s own is none', () => {
    const calls = (code: string): string[] => wordJudgeCallsIn('x.ts', code, new Set(['says']))
    const from = 'import { says } from "./words.js"\n'
    expect(calls(`${from}export function keep(a: string, b: string) { return says(a, b) ? [] : [a] }`)).toEqual(['x.ts#keep says'])
    expect(calls(`${from}const first = 1, any = (l: string[]) => l.some((x) => says(x, 'a'))`)).toEqual(['x.ts#any says'])
    expect(calls(`${from}const any = (l: string[]) => l.some(says)`)).toEqual(['x.ts#any says'])
    expect(calls('import { says as alike } from "./words.js"\nclass Card { same() { return alike("a", "b") } }')).toEqual(['x.ts#Card says'])
    expect(calls('export function says(a: string) { return says(a) }\nconst near = () => says("a")')).toEqual(['x.ts#near says'])
    expect(calls('function f(t: string) { const says = cardSays(t); return says(t) }')).toEqual([])
    expect(calls(from)).toEqual([])
  })
})
