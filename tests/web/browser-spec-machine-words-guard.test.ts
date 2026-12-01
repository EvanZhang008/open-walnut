/**
 * Browser specs name the fixture's own machine only through tests/e2e/browser/machine-words.ts,
 * which holds its two names: the server's (its pinned platform: the draft's host crumb) and a host's
 * own reading (the real local daemon's platform: the Hosts page). 2026-12-01: specs computed the
 * words themselves, first all by `process.platform` (9 draft tests failed on a Linux dev host, where
 * the pinned server says "This Mac"), then all by the pin (3 Hosts page tests failed on the Linux
 * CI runner, where the daemon says "This computer").
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')
const OWNER = 'machine-words.ts'

function specFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? specFiles(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

describe('browser specs: the machine words come from machine-words.ts', () => {
  it('no spec picks "This Mac" or "This computer" by a platform of its own', () => {
    const bad: string[] = []
    for (const file of specFiles(DIR)) {
      if (path.relative(DIR, file) === OWNER) continue
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\/?\*)/.test(line)) return // a comment names them, computes nothing
        if (/process\.platform|WALNUT_LEADER_PLATFORM/.test(line) && /This (Mac|computer)/.test(line)) {
          bad.push(`${path.relative(DIR, file)}:${i + 1}`)
        }
      })
    }
    expect(bad, `import SERVER_MACHINE or HOST_MACHINE from ${OWNER}, the one its surface reads`).toEqual([])
  })
})
