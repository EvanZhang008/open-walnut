/**
 * A browser spec that searches a log of renders it records for steps in order drives a source that
 * holds each step until the spec has seen it (tests/e2e/browser/held-steps.ts).
 *
 * A state on screen for less than a second is not something a spec can require of a run on a real
 * clock: under load the page hears the run late and in bursts and draws only the newest state, as
 * it should. 2026-12-09: workflow-live-run.spec.ts recorded every render with a MutationObserver
 * and searched the log for seven steps in order; it failed about 2 runs in 5 on a loaded machine,
 * at whichever step was shortest. This reads every spec and fails on one that records renders and
 * searches them for ordered steps without seeEachStepHeld, and on one that starts the mock's live
 * workflow without a gate.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../e2e/browser')
const specs = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts'))

/** The code of a spec, comment lines left out. */
function code(file: string): string {
  return fs.readFileSync(path.join(DIR, file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
}

/** An ordered search over a log: a find that starts at the previous step's match. */
const ORDERED_SEARCH = /findIndex\(\(\s*\w+\s*,\s*(\w+)\s*\)\s*=>\s*\1\s*>=\s*\w+|function\s+expect\w*InOrder\b/

const recordsRenders = (src: string) => /new MutationObserver\(/.test(src)
const ordered = specs.filter((f) => { const src = code(f); return recordsRenders(src) && (ORDERED_SEARCH.test(src) || /\bseeEachStepHeld\(/.test(src)) })

describe('ordered render-log steps are held, never raced', () => {
  it('finds the specs it knows of (the matcher still matches)', () => {
    expect(ordered).toContain('workflow-live-run.spec.ts')
    // The matcher catches the shape the flaky spec had.
    expect(ORDERED_SEARCH.test('const at = log.findIndex((s, i) => i >= from && holds(s))')).toBe(true)
    expect(ORDERED_SEARCH.test('function expectInOrder(log, steps) {')).toBe(true)
  })

  it('every spec that records renders and searches them for ordered steps uses seeEachStepHeld', () => {
    const racing = ordered.filter((f) => ORDERED_SEARCH.test(code(f)) || !/from '\.\/held-steps'/.test(code(f)))
    expect(racing, 'search the steps with seeEachStepHeld from ./held-steps, on a mock run started with a gate').toEqual([])
  })

  it('every spec that starts the live workflow run passes it a gate', () => {
    const ungated = specs.filter((f) => {
      const src = code(f)
      return /workflow-test-live/.test(src) && !/workflow-test-live:\$\{[^}]+\} gate:\$\{/.test(src)
    })
    expect(ungated, 'start it as `workflow-test-live:<unit> gate:<heldRunGate prefix>`').toEqual([])
  })
})
