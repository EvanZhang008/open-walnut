/**
 * No test pays the session runner's first import inside its own timeout through the placement.
 *
 * hostLoads, choosePlacement and admitHostStart read the session runner
 * (src/providers/claude-code-session.ts, about 20,000 lines) through a lazy import, so in a unit
 * test the first test that calls them loads it and its whole graph: 6 to 8 s of the first hostLoads
 * test of tests/core/hosts/placement.test.ts, which timed out at 15 s at load 100 in five lands of
 * changes that never touched it (2026-12-20). A unit test file that calls them gives the runner a
 * stand-in (`vi.mock` of the module) or loads it with the file's imports (`import
 * '.../providers/claude-code-session.js'`), so the cost is never one test's. The e2e tier is left
 * out: its server loads the runner as it boots, before any test.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { blankCommentsAndLiterals } from '../../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../../..')
const ENTRIES = /\b(?:hostLoads|choosePlacement|admitHostStart)\(/
const RUNNER = /['"](?:\.\.\/)+src\/providers\/claude-code-session\.js['"]/

/** How a test file's text has the runner before its tests: a stand-in, an import with the file's, or neither. */
function runnerBeforeTests(text: string): 'stand-in' | 'imported' | null {
  if (new RegExp(`vi\\.mock\\(\\s*${RUNNER.source}`).test(text)) return 'stand-in'
  if (new RegExp(`^import\\s+(?:[^'"\\n]*\\s+from\\s+)?${RUNNER.source}`, 'm').test(text)) return 'imported'
  return null
}

function callers(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', 'tests'], { cwd: ROOT, encoding: 'utf8' }).split('\0')
    .filter((f) => /\.test\.ts$/.test(f) && !f.startsWith('tests/e2e/') && fs.existsSync(path.join(ROOT, f)))
    .filter((f) => {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      // The raw text first: only a file naming an entry is read as code.
      return ENTRIES.test(text) && ENTRIES.test(blankCommentsAndLiterals(text))
    })
}

describe('the session runner is never first loaded inside a placement test', () => {
  it('finds the files that call the placement', () => {
    expect(callers()).toContain('tests/core/hosts/placement.test.ts')
  })

  it('every unit test file that calls hostLoads, choosePlacement or admitHostStart has the runner before its tests', () => {
    const missing = callers().filter((f) => runnerBeforeTests(fs.readFileSync(path.join(ROOT, f), 'utf8')) === null)
    expect(missing, "vi.mock('.../providers/claude-code-session.js', ...) with a stand-in, or import it with the file's imports").toEqual([])
  })

  it('tells a stand-in and an import from a lazy import in a test', () => {
    expect(runnerBeforeTests("vi.mock('../../../src/providers/claude-code-session.js', () => ({}))")).toBe('stand-in')
    expect(runnerBeforeTests("import '../../../src/providers/claude-code-session.js'")).toBe('imported')
    expect(runnerBeforeTests("import { sessionRunner } from '../../src/providers/claude-code-session.js'")).toBe('imported')
    expect(runnerBeforeTests("  const { sessionRunner } = await import('../../../src/providers/claude-code-session.js')")).toBeNull()
  })
})
