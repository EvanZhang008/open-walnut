/**
 * CI's browser legs take their spec files from scripts/ci/browser-shard.mjs (split by measured
 * time), never from Playwright's --shard (an equal count in project order, which put every
 * one-at-a-time spec of a group in one leg: 2026-11-27, run 45945821701), and the script is told
 * as many legs as the matrix has.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ci = fs.readFileSync(path.join(__dirname, '..', '..', '.github/workflows/ci.yml'), 'utf8')

function browserJob(): string {
  const start = ci.indexOf('\n  browser:\n')
  expect(start).toBeGreaterThan(0)
  const next = ci.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/)
  return ci.slice(start, next > 0 ? start + 1 + next : undefined)
}

describe('the browser legs in ci.yml', () => {
  it('run the files browser-shard.mjs gives their leg, never --shard', () => {
    const job = browserJob()
    const legs = job.match(/shard: \[([\d, ]+)\]/)![1].split(',').length
    expect(job).toContain(`bun scripts/ci/browser-shard.mjs \${{ matrix.shard }} ${legs} `)
    expect(job).toMatch(/bun x playwright test [^\n]*"\$\{specs\[@\]\}"/)
    expect(job).not.toMatch(/playwright test [^\n]*--shard/)
  })

  it('stop a leg the script gave no files, rather than running every spec', () => {
    expect(browserJob()).toMatch(/\[ "\$\{#specs\[@\]\}" -gt 0 \] \|\| \{[^\n]*exit 1; \}/)
  })
})
