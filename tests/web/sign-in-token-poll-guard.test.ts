/**
 * A browser spec that polls for the device token a sign-in writes reads past the reload it causes.
 *
 * A right code (typed, or a #pair link) reloads the page with its new token. A page.evaluate that
 * lands mid-reload throws "Execution context was destroyed", and expect.poll stops at a throw, so
 * the poll failed instead of asking again (2026-12-13, browser-access-tunnel.spec.ts:195 on
 * clouddev; the #pair case at :254 of the same file already caught it). Every such poll catches
 * the read: `.evaluate(() => localStorage.getItem('walnut.deviceToken')).catch(() => null)`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')
const POLL = /expect\.poll\([^\n]*\.evaluate\(\s*\(\)\s*=>\s*localStorage\.getItem\('walnut\.deviceToken'\)\)(?!\.catch\()/

describe('a poll for a sign-in token reads past its reload', () => {
  it('the scan finds an uncaught poll and passes a caught one', () => {
    expect(POLL.test("await expect.poll(() => phone.evaluate(() => localStorage.getItem('walnut.deviceToken')), { timeout: 15_000 })")).toBe(true)
    expect(POLL.test("await expect.poll(() => phone.evaluate(() => localStorage.getItem('walnut.deviceToken')).catch(() => null), { timeout: 15_000 })")).toBe(false)
  })

  it('every spec catches the read in its token poll', () => {
    const found: string[] = []
    for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.ts')).sort()) {
      fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').forEach((line, i) => { if (POLL.test(line)) found.push(`${f}:${i + 1}`) })
    }
    expect(found, "add .catch(() => null) to the evaluate: a read mid-reload counts as not yet").toEqual([])
  })
})
