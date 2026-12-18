/**
 * A browser spec that counts rows of a session's history reads it after the rows it counts are there.
 *
 * A message sent from the page reaches the transcript when the CLI takes it, and nothing else the
 * page waits for (its anchor stored, its card idle, its echo drawn) waits on that. 2026-12-18:
 * session-thread-anchor-write-retry.spec.ts waited for the question's anchor to be stored, read the
 * history once and counted the follow-up's rows: the row came about 0.5 s after the anchor, the
 * count was 0, and the spec was red on main.
 *
 * The rule: a spec that reads a session's history once (the read's answer taken where it is asked,
 * not a reader handed to expect.poll or called again) does not count its rows exactly within the
 * next lines. It waits for the rows with expect.poll first and reads them after, or counts in a poll.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
/** A read of a session's history: `request.get(`…/history…`)`. */
const HISTORY_READ = /request\.get\(`[^`]*\/history/
/** An exact count of rows: `.length).toBe(` (a bound such as toBeGreaterThan is not exact). */
const EXACT_COUNT = /\.length[^)]*\)\.toBe\(/
/** How far below the read a count still reads that one answer. */
const NEAR = 4

/** The lines (1-based) of a history read taken once whose rows are counted exactly right after. */
function countsAReadOnce(src: string): number[] {
  const lines = src.split('\n')
  const found: number[] = []
  let read = -1
  lines.forEach((line, i) => {
    // A reader (`async () => …`) or a poll reads again until its rows are there: not a read taken once.
    if (HISTORY_READ.test(line) && !/expect\.poll|=>/.test(line)) read = i
    else if (read >= 0 && i - read <= NEAR && EXACT_COUNT.test(line)) { found.push(read + 1); read = -1 }
  })
  return found
}

describe('a browser spec counts history rows after they are there', () => {
  it('no spec counts the rows of a history read taken once', () => {
    const found = fs.readdirSync(DIR).filter((f) => /\.ts$/.test(f))
      .flatMap((f) => countsAReadOnce(fs.readFileSync(path.join(DIR, f), 'utf8')).map((line) => `${f}:${line}`))
    expect(found, 'wait for the rows with expect.poll, then read them: a sent row reaches the transcript when the CLI takes it').toEqual([])
  })

  it('catches the shape that failed, and passes its fix', () => {
    const failed = [
      'const history = await (await page.request.get(`/api/sessions/${SID}/history`)).json() as { messages: Row[] }',
      'const second = history.messages.filter((m) => m.role === \'user\')',
      'expect(second.length).toBe(1)',
    ].join('\n')
    expect(countsAReadOnce(failed)).toEqual([1])
    const fixed = [
      'const rows = async () => ((await (await page.request.get(`/api/sessions/${SID}/history`)).json()) as { messages: Row[] }).messages',
      '  .filter((m) => m.role === \'user\')',
      'await expect.poll(async () => (await rows()).length).toBeGreaterThan(0)',
      'const second = await rows()',
      'expect(second.length).toBe(1)',
    ].join('\n')
    expect(countsAReadOnce(fixed)).toEqual([])
    // A count in the poll itself reads again each time.
    expect(countsAReadOnce('await expect.poll(async () => (await (await request.get(`/api/sessions/${SID}/history`)).json()).messages.length).toBe(2)')).toEqual([])
    // A bound on one read is not an exact count.
    expect(countsAReadOnce('const h = await (await request.get(`/api/sessions/${SID}/history`)).json()\nexpect(h.messages.length).toBeGreaterThan(0)')).toEqual([])
  })
})
