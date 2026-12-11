/**
 * The reopen window (org/thread-closed-by.ts opensForLine: a thread Walnut closed by itself takes a line
 * again within the day) is judged at the time of the write that asks, passed in by its caller, never at
 * a clock the deciding code reads for itself. 2026-12-11: status-thread-line.ts lineOutcome asked
 * opensForLine(t, Date.now()), so a test (and any replay) writing at its own time saw every close as
 * older than a day, and main's CI went red. This scan fails when a call of opensForLine reads the clock
 * inline, in any file.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}

describe('the reopen window reads the caller\'s time', () => {
  it('no call of opensForLine reads the clock inline', () => {
    const calls = walk('src').flatMap((f) =>
      fs.readFileSync(f, 'utf8').split('\n').flatMap((line, i) =>
        /opensForLine\(/.test(line) && !/function opensForLine\(/.test(line) ? [{ at: `${f}:${i + 1}`, line: line.trim() }] : []))
    // Every call names a time its caller was given (now, at); the scan found the calls at all.
    expect(calls.length).toBeGreaterThan(3)
    const inline = calls.filter((c) => /opensForLine\([^)]*(Date\.now\(\)|new Date\(\))/.test(c.line))
    expect(inline).toEqual([])
  })

  it('the status line takes the write\'s time from its caller', () => {
    const src = fs.readFileSync('src/core/sessions/status-thread-line.ts', 'utf8')
    expect(src).toContain('opensForLine(t, now)')
    expect(src).toMatch(/export function lineOutcome\([^)]*now: number/)
    expect(src).toMatch(/export function patchForLine\([^)]*now: number/)
  })
})
