/**
 * Two guards on how offline merge tests state the times a drain compares.
 *
 * 1. A drain shifts a queued write's time by the host's measured clock offset, and against a
 * fake daemon on this clock that offset is the rounding of rtt/2: 0 or 1 ms, read again on
 * every drain page. A test that compares a stored time to the write's `at` exactly passes
 * or fails on that rounding (2026-11-01, CI run 41315324674: a wait_until 1 ms late; before
 * it, task-fields field_at in runs 39562756085 and 39572152613). Such a test pins the link
 * with `_setHostClockForTesting(host, 0)`: a zero round trip no measurement replaces.
 *
 * 2. A write with no base ('unknown') is taken only when it is newer than the Mac's field time,
 * and a tie keeps the Mac's (task-fields.ts resolveOne). A record whose time a helper takes from
 * Date.now() right after the write that stamped the Mac's field lands in the same millisecond
 * now and then, and the Mac keeps its value (2026-12-19, main CI run 50451906740: a session's
 * note with no base, `kept:"mac"`). Such a record states its `at`, made from the stamp it is
 * compared with (`fieldTimeOf(task, field) + 1`) or plainly later than any write before it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = __dirname
const EXACT_AT = /toBe\(new Date\(at\b/
const files = (): string[] => fs.readdirSync(DIR).filter((f) => f.endsWith('.test.ts') && f !== path.basename(__filename))
const read = (f: string): string => fs.readFileSync(path.join(DIR, f), 'utf8')

const NO_BASE = /base: ?(?:'unknown'|"unknown"|UNKNOWN_BASE)/
/** An `at` the call states itself; a bare Date.now() states nothing. */
const STATED_AT = /\bat: (?!Date\.now\(\)\s*[,}])/

/** Helpers that build a journal record whose `at` is Date.now() unless the call passes one. */
function nowHelpers(src: string): string[] {
  const lines = src.split('\n')
  const names = new Set<string>()
  lines.forEach((line, i) => {
    if (!/\bat: Date\.now\(\)\s*[,}]/.test(line) || !/\bv: 2\b/.test(line)) return
    for (let j = i; j >= Math.max(0, i - 2); j--) {
      const m = /(?:const|function)\s+(\w+)/.exec(lines[j])
      if (m) { names.add(m[1]); return }
    }
  })
  return [...names]
}

/** The argument text of every call of `name`, quotes skipped when matching the parentheses. */
function callArgs(src: string, name: string): Array<{ line: number; args: string }> {
  const out: Array<{ line: number; args: string }> = []
  const re = new RegExp(`(?<!\\w)(?<!\\w\\.)${name}\\(`, 'g')
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const before = src.slice(Math.max(0, m.index - 10), m.index)
    if (/function\s*$/.test(before)) continue
    let depth = 1
    let i = m.index + m[0].length
    let quote: string | null = null
    for (; i < src.length && depth > 0; i++) {
      const c = src[i]
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
      if (c === '\'' || c === '"' || c === '`') quote = c
      else if (c === '(') depth++
      else if (c === ')') depth--
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, args: src.slice(m.index + m[0].length, i - 1) })
  }
  return out
}

/** `file:line` of each record with no base whose time is the helper's Date.now(). */
function unstatedNoBaseTimes(name: string, src: string): string[] {
  return nowHelpers(src).flatMap((h) => callArgs(src, h)
    .filter((c) => NO_BASE.test(c.args) && !STATED_AT.test(c.args))
    .map((c) => `${name}:${c.line}`))
}

describe('offline merge tests that compare a stored time to the write time exactly', () => {
  it('every one pins the host clock', () => {
    const exact = files().filter((f) => EXACT_AT.test(read(f)))
    expect(exact).toEqual(expect.arrayContaining(['drain-correctness.test.ts', 'task-fields.test.ts']))
    expect(exact.filter((f) => !read(f).includes('_setHostClockForTesting('))).toEqual([])
  })
})

describe('offline merge tests that drain a write with no base', () => {
  it('every such record states its time against the Mac\'s stamp, never a helper\'s Date.now()', () => {
    // The scan sees the helpers it guards, or it passes on nothing.
    expect(nowHelpers(read('drain-correctness.test.ts'))).toContain('fieldsRec')
    expect(files().flatMap((f) => unstatedNoBaseTimes(f, read(f)))).toEqual([])
  })

  it('names a record that leaves its time to the helper, and passes one that states it', () => {
    const helper = "const fieldsRec = (taskId: string, fields: Record<string, unknown>, over = {}) => ({\n  v: 2, seq: 1, at: Date.now(), kind: 'task-fields', taskId, fields, ...over,\n})\n"
    expect(unstatedNoBaseTimes('x.test.ts', `${helper}drained(fieldsRec(c, { note: { base: 'unknown', value: '(a)' } }))\n`)).toEqual(['x.test.ts:4'])
    expect(unstatedNoBaseTimes('x.test.ts', `${helper}drained(fieldsRec(c, { note: { base: 'unknown', value: 'a' } }, { at: Date.now() }))\n`)).toEqual(['x.test.ts:4'])
    expect(unstatedNoBaseTimes('x.test.ts', `${helper}drained(fieldsRec(c, { note: { base: 'unknown', value: 'a' } }, { at: macAt + 1 }))\n`)).toEqual([])
    expect(unstatedNoBaseTimes('x.test.ts', `${helper}drained(fieldsRec(c, { note: { base: 'Base', value: 'a' } }))\n`)).toEqual([])
  })
})
