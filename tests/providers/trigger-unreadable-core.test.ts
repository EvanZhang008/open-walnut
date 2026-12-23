/**
 * A check run that could not read its source reads as "could not read", never as a quiet run
 * (trigger-unreadable-core.ts, trigger-check-core.ts unreadableOfRun).
 *
 * 2026-12-20: a sign-in on a dev host expired at 04:00 UTC; for twelve hours the checks that read
 * code reviews and a prod dashboard there printed `{"fire": false}` and each read as "no change".
 * The script says it (`unreadable`); what it prints beside that is never read for it.
 */
import { describe, it, expect } from 'vitest'
import {
  parseCheckStdout, templateCheckGap, templateCheckInput, unreadableOfRun, type TriggerCheckOutput,
} from '../../src/providers/trigger-check-core.js'
import { UNREADABLE_ERROR_PREFIX, UNREADABLE_REASON_MAX } from '../../src/providers/trigger-unreadable-core.js'

const QUIET = '{"fire": false}'
const on = { takesUnreadable: true as const }
const out = (stdout: string): TriggerCheckOutput => {
  const p = parseCheckStdout(stdout)
  if (!p.ok) throw new Error(p.error)
  return p.output
}
const run = (stdout: string, def: { takesUnreadable?: true } = on) => unreadableOfRun(def, out(stdout))

describe('a check run that could not read', () => {
  it('a quiet run is quiet, whatever words it printed', () => {
    expect(run(QUIET)).toBeUndefined()
    expect(run(`PR #42: Return 401 Unauthorized when the session expired\n${QUIET}`)).toBeUndefined()
    expect(run('{"fire": false, "note": "the issue says users are logged out"}')).toBeUndefined()
  })

  it('the script says it itself: a reason, or true', () => {
    expect(run('{"fire": false, "unreadable": "the review service answered 401"}')).toBe(`${UNREADABLE_ERROR_PREFIX}the review service answered 401`)
    expect(run('{"fire": false, "unreadable": true}')).toBe(`${UNREADABLE_ERROR_PREFIX}the check said it could not read its source`)
    expect(run('signed out\n{"fire": false, "unreadable": "the dashboard is down"}')).toBe(`${UNREADABLE_ERROR_PREFIX}the dashboard is down`)
  })

  it('a run that fires read something: unreadable is ignored, with a warning', () => {
    const o = out('{"fire": true, "unreadable": "half the reads failed"}')
    expect(o.unreadable).toBeUndefined()
    expect(o.warnings?.join(' ')).toContain('"unreadable" was ignored')
    expect(run('{"fire": true, "unreadable": "x"}')).toBeUndefined()
  })

  it('a wrong type is dropped with a warning and never fails the run', () => {
    const p = parseCheckStdout('{"fire": false, "unreadable": 7}')
    expect(p.ok).toBe(true)
    expect(p.ok && p.output.unreadable).toBeFalsy()
    expect(p.ok && p.output.warnings?.join(' ')).toContain('"unreadable" must be a reason')
    expect(parseCheckStdout('{"fire": false, "unreadable": false}').ok).toBe(true)
  })

  it('only a def whose server reads it reports it: otherwise the quiet run it always was', () => {
    expect(run('{"fire": false, "unreadable": "x"}', {})).toBeUndefined()
  })

  it('the reason is one line, clipped, with credentials blotted out', () => {
    const long = run(JSON.stringify({ fire: false, unreadable: 'x'.repeat(2_000) }))!
    expect(long.length).toBeLessThanOrEqual(UNREADABLE_ERROR_PREFIX.length + UNREADABLE_REASON_MAX)
    const error = run('{"fire": false, "unreadable": "HTTP 401, Authorization: Bearer abcdefghijklmnopqrstuvwxyz"}')!
    expect(error).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(error).toContain('[redacted]')
    expect(run('{"fire": false, "unreadable": "line one\\nline two"}')).toBe(`${UNREADABLE_ERROR_PREFIX}line one line two`)
  })
})

describe("Walnut's own template gap", () => {
  it('a template check Walnut could not run says so, keeping its pending mark', () => {
    const now = Date.UTC(2026, 11, 20, 12)
    const gap = templateCheckGap(templateCheckInput('{"state":{"c":1}}', new Date(now).toISOString()), 'unreachable', 'Walnut server not running', now)
    expect('line' in gap).toBe(true)
    const o = out((gap as { line: string }).line)
    expect(o.fire).toBe(false)
    expect(o.unreadable).toContain('Walnut could not run this check')
    expect(o.hasState).toBe(true)
  })
})
