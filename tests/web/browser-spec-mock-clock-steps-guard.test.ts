/**
 * No browser spec orders its checks by a mock CLI turn's clock.
 *
 * A slow mock turn can send its first words (`MOCK_SPEAK_AT`) or move to another question
 * (`MOCK_TAG_SWITCH`) partway through. On the clock, a spec that checks the state before such a
 * step (waiting, the first question answering) has only that many milliseconds for its checks, and
 * a loaded machine takes longer. Each step is written `gate` and opened by the spec once its checks
 * are done (`MOCK_GATES:<prefix>`, tests/providers/mock-claude-turn-gates.mjs; the spec's side is
 * turnGates in tests/e2e/browser/gate-files.ts), and so is the result of that turn (`slow:gate`):
 * the checks of the state before the answer must not race it either.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
/** A mid-turn step on the clock. */
const CLOCK_STEP = /MOCK_SPEAK_AT:\d|MOCK_TAG_SWITCH:\d+:\d/
/** A gated mid-turn step: its turn must be `slow:gate` in the same message (a clock result races
 *  the checks before it, and a turn with no `slow:` answers before the step is opened). */
const GATED_STEP = /MOCK_SPEAK_AT:gate|MOCK_TAG_SWITCH:\d+:gate/
const GATED_RESULT = /slow:gate/

/** Lines (1-based) where a spec writes a mid-turn step on the clock, or a gated step whose result is not gated. */
function clockSteps(src: string): number[] {
  const out: number[] = []
  src.split('\n').forEach((line, i) => {
    // A comment names the tokens; only code sends them.
    if (/^\s*(?:\*|\/\/|\/\*)/.test(line)) return
    if (CLOCK_STEP.test(line) || (GATED_STEP.test(line) && !GATED_RESULT.test(line))) out.push(i + 1)
  })
  return out
}

describe('no browser spec orders its checks by a mock turn\'s clock', () => {
  it('every mid-turn step of a mock turn, and its result, waits for the spec', () => {
    const found = fs.readdirSync(DIR).filter((f) => /\.ts$/.test(f))
      .map((f) => ({ f, lines: clockSteps(fs.readFileSync(path.join(DIR, f), 'utf8')) }))
      .filter((x) => x.lines.length > 0)
      .map((x) => `${x.f}:${x.lines.join(',')}`)
    expect(found, 'write the step `gate` beside `slow:gate` and open it when its checks are done (turnGates in tests/e2e/browser/gate-files.ts)').toEqual([])
  })

  it('catches the shapes that raced, and leaves the gated form alone', () => {
    expect(clockSteps("fill('slow:14000 MOCK_SPEAK_AT:6000 What drains first?')")).toEqual([1])
    expect(clockSteps("fill('slow:12000 MOCK_TAG_SWITCH:1:4000 Which copy is that?')")).toEqual([1])
    expect(clockSteps('fill(`slow:9000 MOCK_SPEAK_AT:gate ${g.words} What?`)')).toEqual([1])
    expect(clockSteps('fill(`slow:gate MOCK_SPEAK_AT:gate ${g.words} What drains first?`)')).toEqual([])
    expect(clockSteps('fill(`slow:gate MOCK_TAG_SWITCH:1:gate ${g.words} Which copy?`)')).toEqual([])
    expect(clockSteps('fill(`MOCK_SPEAK_AT:gate ${g.words} What?`)')).toEqual([1])
    expect(clockSteps("fill('slow:25000 Keep going on the main thread.')")).toEqual([])
    expect(clockSteps(' * the mock holds `MOCK_SPEAK_AT:gate` until the spec opens it')).toEqual([])
  })
})
