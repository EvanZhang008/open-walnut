/**
 * The answered check is gone with threads_each_question (removed 2026-12-19, its off behaviour for
 * everyone). It ran a model after every turn to judge whether the reply answered a question of his,
 * marked threads answered on that verdict and merged them as Walnut ('agent'). The first removal took
 * the switch's gate away and left the check running for every node (review 2026-12-20 A1). This guard
 * keeps it gone: no module of it, and nothing that starts it at a turn end.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Source without comment lines: a comment may name the past check. */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}

describe('no model check of a turn\'s answer runs, and Walnut merges nothing on one', () => {
  it('the check\'s module is gone', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/core/org/thread-answered-check.ts'))).toBe(false)
  })

  it('no source imports it or starts a turn check', () => {
    // An import of the module, never its name as a usage kind: old usage records still carry 'thread-answered-check'.
    const starts = /(?:\bfrom\s*|\bimport\(\s*)['"][^'"]*\/thread-answered-check(?:\.js)?['"]|\bcheckTurn(Verdict|Answers)\(|\bsettleQuotedAfterAnswers\(/
    expect(starts.test(`const { checkTurnVerdict } = await import('../org/thread-answered-check.js')`)).toBe(true)
    expect(starts.test(`  | 'thread-answered-check' // past kind`)).toBe(false)
    const found = walk('src').filter((f) => starts.test(code(read(f))))
    expect(found).toEqual([])
  })

  it('the status answer\'s save starts nothing after its lines but the phase and the promise', () => {
    const src = code(read('src/core/sessions/status-question.ts'))
    expect(src).not.toMatch(/answered-check/)
  })
})
