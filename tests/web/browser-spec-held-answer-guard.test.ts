/**
 * A browser spec that fakes a slow server never says "before the server answers" by a clock.
 *
 * 2026-12-12, main's deep test: boot-server-slow.spec.ts answered every request LATE_MS (8 s) late
 * and awaited the shell with `timeout: LATE_MS`. On a CI runner one load of the dev mode fixture
 * takes 12 to 14 s by itself, so five tests failed with the product right. The shape: one constant
 * is both the fake server's delay (`setTimeout(..., NAME)`) and an assertion's whole timeout
 * (`timeout: NAME`) or the bound of a time read in the page (`toBeLessThan(NAME)`), so the host's
 * speed decides the result.
 *
 * The form that does not depend on the host: the spec holds the answers on a gate it opens itself
 * and asserts the order (boot-server-slow.spec.ts `serverAs`: `answered()` is 0 when the page shows).
 * A longer wait for the held answer itself (`timeout: HOLD_MS * 3`) is not this shape.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const FAKES = /\b(?:page|context)\.route\(|\.routeWebSocket\(/
const DELAY = /setTimeout\(.*,\s*([A-Z][A-Z0-9_]*)\s*\)/

/** Specs written before this guard, with how many such lines each has: a count only goes down. */
const BEFORE: Record<string, number> = {
  'tests/e2e/browser/project-store-same-browser-instant.spec.ts': 2,
}

/** The lines of `text` where a fake server's delay constant is an assertion's clock. */
export function clockRaces(text: string): string[] {
  if (!FAKES.test(text)) return []
  const lines = text.split('\n')
  const code = (line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line)
  const delays = new Set<string>()
  for (const line of lines) {
    const name = code(line) ? DELAY.exec(line)?.[1] : undefined
    if (name) delays.add(name)
  }
  const found: string[] = []
  for (const name of delays) {
    const race = new RegExp(`timeout:\\s*${name}\\s*[,})]|toBeLessThan(?:OrEqual)?\\(\\s*${name}\\s*[,)]`)
    lines.forEach((line, i) => { if (code(line) && race.test(line)) found.push(`${i + 1}: ${line.trim()}`) })
  }
  return found
}

function specs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : specs(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}

describe('a faked slow server is held, never timed', () => {
  it('no spec uses its fake server\'s delay as an assertion\'s clock', () => {
    const found: Record<string, number> = {}
    const where: string[] = []
    for (const file of specs(DIR)) {
      const text = fs.readFileSync(file, 'utf8')
      // Every such spec waits with setTimeout: the others are not parsed line by line.
      if (!text.includes('setTimeout(')) continue
      const races = clockRaces(text)
      if (!races.length) continue
      const rel = path.relative(ROOT, file)
      found[rel] = races.length
      where.push(...races.map((r) => `${rel}:${r}`))
    }
    expect(found, `hold the answers on a gate the spec opens and assert the order:\n${where.join('\n')}`).toEqual(BEFORE)
  })

  it('catches the shape that failed, and not its fix', () => {
    const fake = "await page.route('**/api/**', async (route) => {\n  await new Promise((r) => setTimeout(r, LATE_MS))\n  await route.fallback()\n})\n"
    expect(clockRaces(`${fake}await expect(shell).toBeVisible({ timeout: LATE_MS })`)).toHaveLength(1)
    expect(clockRaces(`${fake}expect(boot.shell).toBeLessThan(LATE_MS)`)).toHaveLength(1)
    expect(clockRaces(`${fake}await page.waitForResponse(match, {\n  timeout: LATE_MS,\n})`)).toHaveLength(1)
    // Waiting for the held answer itself, and a comment that names the constant.
    expect(clockRaces(`${fake}await expect.poll(() => answered, { timeout: LATE_MS * 3 }).toBe(1)`)).toEqual([])
    expect(clockRaces(`${fake}// toBeVisible({ timeout: LATE_MS }) raced the host`)).toEqual([])
    // No fake server: a plain wait is not a race with one.
    expect(clockRaces('setTimeout(tick, WAIT_MS)\nawait expect(row).toBeVisible({ timeout: WAIT_MS })')).toEqual([])
    // The held form.
    expect(clockRaces("await page.route('**/api/**', async (route) => { await gate.opened; answered++; await route.fallback() })\nawait expect(shell).toBeVisible({ timeout: SHOWN_MS })\nexpect(answered).toBe(0)")).toEqual([])
  })
})
