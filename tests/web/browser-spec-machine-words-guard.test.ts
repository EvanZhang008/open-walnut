/**
 * A browser spec names the server's own machine by the platform the test server is pinned to
 * (tests/e2e/browser/test-server.ts sets WALNUT_LEADER_PLATFORM, a Mac unless set), never by the
 * platform the spec itself runs on. 2026-12-01: two specs read `process.platform`, so on a Linux
 * dev host they expected "This computer" while the pinned server said "This Mac", and 9 tests failed
 * in both Chromium and WebKit with nothing wrong in the app.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')

function specFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? specFiles(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

describe('browser specs: the machine words follow the test server', () => {
  it('no spec picks "This Mac" or "This computer" by process.platform', () => {
    const bad: string[] = []
    for (const file of specFiles(DIR)) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/process\.platform/.test(line) && /This (Mac|computer)/.test(line)) {
          bad.push(`${path.relative(DIR, file)}:${i + 1}`)
        }
      })
    }
    expect(bad, 'read process.env.WALNUT_LEADER_PLATFORM (a Mac unless set), as test-server.ts pins it').toEqual([])
  })
})
