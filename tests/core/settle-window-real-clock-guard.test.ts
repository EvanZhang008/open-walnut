/**
 * No test shortens a settle window on the real clock: a wait that the NEXT event must land inside
 * (his next line joins the request, a file written a moment ago reads as changing).
 *
 * 2026-12-18: tests/core/org/thread-readable-store.test.ts gave the readable version's wait for his
 * next line 30 ms (`_resetReadableForTesting(30)`) and filed a second line that had to land inside
 * it; when that write took longer, the first line was made alone (red 2 of 8 by itself, on the JSON
 * store). A busy machine makes every step slower, so a short window fails on load, not on a bug
 * (the same rule for bounds: tests/core/wall-clock-bound-ratchet.test.ts).
 *
 * A settle seam is a `*ForTesting` export of src/ whose first parameter is named `settle...`. A test
 * gives it nothing (the real window, which no run outlasts), a window that outlasts the test
 * (60 s or more), or runs on fake timers; it ends the wait through the module's own seam that fires
 * it now (as the readable writer's _readableSettledForTesting did, before threads_request_readable
 * retired on 2026-12-20 and took its seams with it). A line that only ever waits the
 * window out before it asserts says so: `// settle-window-ok: <why>`.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SELF = 'tests/core/settle-window-real-clock-guard.test.ts'
/** A window at least this long outlasts any test. */
const OUTLASTS_MS = 60_000

const tracked = (dir: string, re: RegExp) => execFileSync('git', ['ls-files', '-z', dir], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter((f) => re.test(f))

/** The settle seams `src` exports: `export function _xForTesting(settle...` (or an arrow const). */
export function settleSeams(src: string): string[] {
  const out = new Set<string>()
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(\w+ForTesting)\s*\(\s*(\w+)/g)) if (/^settle/i.test(m[2]!)) out.add(m[1]!)
  for (const m of src.matchAll(/export\s+const\s+(\w+ForTesting)\s*=\s*(?:async\s*)?\(\s*(\w+)/g)) if (/^settle/i.test(m[2]!)) out.add(m[1]!)
  return [...out]
}

/** The value of a number written with digits, `_`, `*` and `+` (`10 * 60_000`), or of a file-level const of one. */
function msOf(arg: string, src: string): number | null {
  const num = (t: string): number | null => {
    const e = t.replace(/_/g, '').trim()
    if (!/^[\d\s*+.]+$/.test(e)) return null
    return e.split('+').reduce((sum, term) => sum + term.split('*').reduce((p, f) => p * Number(f.trim()), 1), 0)
  }
  const direct = num(arg)
  if (direct !== null) return direct
  const m = src.match(new RegExp(`^(?:export\\s+)?const\\s+${arg.trim()}\\s*(?::\\s*number\\s*)?=\\s*([\\d_\\s*+.]+)\\s*$`, 'm'))
  return m ? num(m[1]!) : null
}

/** The lines of a test file that give one of `seams` a window a slow run can miss. */
export function shortSettles(src: string, seams: readonly string[]): Array<{ line: number; text: string }> {
  if (!seams.length || /\buseFakeTimers\(/.test(src)) return []
  const out: Array<{ line: number; text: string }> = []
  const lines = src.split('\n')
  for (const m of src.matchAll(new RegExp(`\\b(${seams.join('|')})\\(\\s*([^,)]+?)\\s*[,)]`, 'g'))) {
    const line = src.slice(0, m.index).split('\n').length
    const text = lines[line - 1]!
    if (/\/\/\s*settle-window-ok:\s*\S/.test(text)) continue
    const ms = msOf(m[2]!, src)
    // An argument that is no number (null, undefined, a name of the module's own window) is the real one.
    if (ms !== null && ms > 0 && ms < OUTLASTS_MS) out.push({ line, text: text.trim() })
  }
  return out
}

describe('no test shortens a settle window on the real clock', () => {
  it('the check sees the seams and each form, and none of the cures', () => {
    expect(settleSeams('export function _resetReadableForTesting(settle = READABLE_SETTLE_MS): void {}')).toEqual(['_resetReadableForTesting'])
    expect(settleSeams('export function _resetDrainRecoveryForTesting(settleMs?: number): void {}\nexport function _setGapForTesting(ms: number) {}')).toEqual(['_resetDrainRecoveryForTesting'])
    const seams = ['_resetReadableForTesting']
    expect(shortSettles('beforeEach(() => { _resetReadableForTesting(30) })', seams)).toHaveLength(1)
    expect(shortSettles('const SETTLE_MS = 1_500\nbeforeEach(() => { _resetReadableForTesting(SETTLE_MS) })', seams)).toHaveLength(1)
    expect(shortSettles('_resetReadableForTesting(2 * 1_000)', seams)).toHaveLength(1)
    // The real window, one that outlasts the test, fake timers, and a line that says why.
    expect(shortSettles('_resetReadableForTesting()', seams)).toEqual([])
    expect(shortSettles('_resetReadableForTesting(READABLE_SETTLE_MS)', seams)).toEqual([])
    expect(shortSettles('_resetReadableForTesting(10 * 60_000)', seams)).toEqual([])
    expect(shortSettles('vi.useFakeTimers()\n_resetReadableForTesting(1_000)', seams)).toEqual([])
    expect(shortSettles('_resetReadableForTesting(300) // settle-window-ok: every test waits it out first', seams)).toEqual([])
  })

  it('no test file gives a settle seam a short window on the real clock', () => {
    const seams = tracked('src', /\.tsx?$/).flatMap((f) => settleSeams(readFileSync(path.join(ROOT, f), 'utf8')))
    // None today (the readable writer's went with threads_request_readable): the check waits for the next one.
    const found = tracked('tests', /\.(test|spec)\.[cm]?[jt]sx?$/).filter((f) => f !== SELF).flatMap((f) =>
      shortSettles(readFileSync(path.join(ROOT, f), 'utf8'), seams).map((s) => `${f}:${s.line}: ${s.text}`))
    expect(found, 'end the wait through the module\'s seam, or give a window that outlasts the test (see this file\'s header)').toEqual([])
  })
})
