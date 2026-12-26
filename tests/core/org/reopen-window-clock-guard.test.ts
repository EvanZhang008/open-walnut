/**
 * The day a card Walnut closed still counts as today's (org/thread-closed-by.ts closedToday) is judged at the time of the
 * write that asks, passed in by its caller, never at a clock the deciding code reads for itself. 2026-12-11:
 * status-thread-line.ts lineOutcome read the clock inline, so a test (and any replay) writing at its own time saw every
 * close as older than a day, and main's CI went red. Since 2026-12-26 news opens a closed card at any age, so a line asks
 * for no time. This scan fails when a call of closedToday reads the clock inline, in any file.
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

describe('the window of a day reads the caller\'s time', () => {
  it('no call of closedToday reads the clock inline', () => {
    const calls = walk('src').flatMap((f) =>
      fs.readFileSync(f, 'utf8').split('\n').flatMap((line, i) =>
        /closedToday\(/.test(line) && !/function closedToday\(/.test(line) ? [{ at: `${f}:${i + 1}`, line: line.trim() }] : []))
    // Every call names a time its caller was given (now, at); the scan found the calls at all.
    expect(calls.length).toBeGreaterThan(1)
    const inline = calls.filter((c) => /closedToday\([^)]*(Date\.now\(\)|new Date\(\))/.test(c.line))
    expect(inline).toEqual([])
  })
})
