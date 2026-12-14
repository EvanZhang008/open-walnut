/**
 * A browser spec never times the product by its own clock: a wait whose length comes from the
 * test's `Date.now()` (when the runner saw something, or when it asked for it) is late by however
 * long the runner took to look, and on a loaded host that is most of a second. 2026-12-13: the
 * Undo toast test in keyboard-triage.spec.ts saw its toast come back 0.8 s after it came, waited
 * "the time it had left less 800 ms" from there, and found the toast gone (CI three times, clouddev
 * at load 80); the product's own clock was exact. Read the time from the page instead (what the
 * page recorded, or the time the product drew), as that test does now (recordToastTimes).
 *
 * The scan: every `waitForTimeout(...)` in tests/e2e/browser whose length reads `Date.now()`, itself
 * or through a variable the file sets from it. The few that only wait at least until a time has
 * passed (a late runner waits longer, never shorter, and what follows waits on the outcome) or that
 * pace a sampling loop are listed below with why. The list only shrinks: an entry that no longer
 * matches a site must go.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')

/** file (repo path) + the wait's argument, as the scan prints it. */
const ALLOWED: Record<string, string> = {
  'tests/e2e/browser/extension-autofill.spec.ts|Math.max(0, copiedAt + 32_000 - Date.now())':
    'waits at least 32 s after the copy (copiedAt is taken after it), then polls the clipboard: a late runner only waits longer',
  'tests/e2e/browser/filter-bar-board-entry.spec.ts|Math.max(0, 3_600 - (Date.now() - doneAt))':
    'waits at least until the done row is out of its 3.15 s grace (doneAt is taken after the seed), before the page loads: a late runner only waits longer',
  'tests/e2e/browser/session-stream-memory.spec.ts|Math.min(SAMPLE_MS, Math.max(0, end - Date.now()))':
    'paces a memory sampling loop to its end time; nothing about a product timer is asserted after it',
  'tests/e2e/browser/stt-take-memory.spec.ts|Math.min(SAMPLE_MS, Math.max(0, end - Date.now()))':
    'paces a memory sampling loop to its end time; nothing about a product timer is asserted after it',
}

/** The argument of each `waitForTimeout(` call in `src`, matched to its closing paren. */
function waitArgs(src: string): string[] {
  const out: string[] = []
  const re = /waitForTimeout\(/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1
    let i = m.index + m[0].length
    const start = i
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    out.push(src.slice(start, i - 1).replace(/\s+/g, ' ').trim())
  }
  return out
}

/** The variable names an expression reads: not a property after a dot (`CANES.length`), not a word in a string. */
const stripStrings = (code: string): string => code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
const names = (expr: string): string[] => [...stripStrings(expr).matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((w) => w[0])

/** The waits in `src` whose length reads the test's own clock. */
function ownClockWaits(src: string): string[] {
  const code = stripStrings(src)
  const fromClock = new Set<string>()
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^\n;]*)/g)) {
    if (m[2].includes('Date.now()')) fromClock.add(m[1])
  }
  // A variable set from one that reads the clock reads it too (leftAtHide = 5_000 - (Date.now() - firstAt)).
  for (let grew = true; grew;) {
    grew = false
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^\n;]*)/g)) {
      if (fromClock.has(m[1])) continue
      if (names(m[2]).some((w) => fromClock.has(w))) { fromClock.add(m[1]); grew = true }
    }
  }
  return waitArgs(src).filter((arg) => arg.includes('Date.now()') || names(arg).some((w) => fromClock.has(w)))
}

function specFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...specFiles(full))
    else if (/\.(ts|mts)$/.test(e.name)) out.push(full)
  }
  return out.sort()
}

describe('a browser spec never times the product by its own clock', () => {
  it('the scan finds the shape that failed', () => {
    const old = [
      'const firstAt = Date.now()',
      'const leftAtHide = 5_000 - (Date.now() - firstAt)',
      'await page.waitForTimeout(leftAtHide - 800)',
      'await page.waitForTimeout(Math.max(0, end - Date.now()))',
      'await page.waitForTimeout(2_000)',
      'const n = rows.length',
      'await page.waitForTimeout(n * 10)',
      'const length = Date.now() - t0',
      "const TEXT = 'the length of it'",
      'await page.waitForTimeout(TEXT.length * 10)',
    ].join('\n')
    expect(ownClockWaits(old)).toEqual(['leftAtHide - 800', 'Math.max(0, end - Date.now())'])
  })

  const sites: string[] = []
  for (const file of specFiles(DIR)) {
    const rel = path.relative(REPO, file).split(path.sep).join('/')
    for (const arg of ownClockWaits(fs.readFileSync(file, 'utf8'))) sites.push(`${rel}|${arg}`)
  }

  it('every wait on the test\'s own clock is one listed with why', () => {
    expect(sites.filter((s) => !ALLOWED[s]), 'read the time from the page instead, or list it with why it only waits longer').toEqual([])
  })

  it('the list holds only waits still there', () => {
    expect(Object.keys(ALLOWED).filter((k) => !sites.includes(k)), 'gone: drop it from the list').toEqual([])
  })
})

/**
 * The same class with no clock read: a key pressed again after the runner's own sleep times a
 * product window (a double tap, a rest after a key) by how fast the runner goes. 2026-12-14,
 * keyboard-triage.spec.ts "Cmd+Shift+D pressed again": its waits of 150 and 60 ms took 0.9 s each
 * on a loaded host, the caret had been at the next task for 1.04 s by the page's clock when the
 * last press came, and the page rightly took it as a look and completed the task. A test that
 * paces presses stands the page's clock (page.clock.install) and moves it itself.
 */
function pacedRepeats(src: string): string[] {
  const tests = [...src.matchAll(/(?:^|\n)\s*test(?:\.\w+)?\(/g)].map((m) => m.index!)
  const re = /keyboard\.press\(('[^']*'|"[^"]*")\)\s*\n\s*await page\.waitForTimeout\(([^)\n]*)\)\s*\n\s*await page\.keyboard\.press\(\1\)/g
  const out: string[] = []
  for (const m of src.matchAll(re)) {
    const start = Math.max(0, ...tests.filter((t) => t <= m.index!))
    const next = tests.find((t) => t > m.index!)
    if (/page\.clock\.install\(/.test(src.slice(start, next ?? src.length))) continue
    out.push(`${m[1]} after waitForTimeout(${m[2]})`)
  }
  return out
}

describe('a browser spec never paces a repeated key by the runner\'s own sleeps', () => {
  it('the scan finds the shape that failed, and not one under the page\'s clock', () => {
    const old = [
      "test('paced', async ({ page }) => {",
      "  await page.keyboard.press('Meta+Shift+D')",
      '  await page.waitForTimeout(150)',
      "  await page.keyboard.press('Meta+Shift+D')",
      '})',
      "test('other keys', async ({ page }) => {",
      "  await page.keyboard.press('Meta+1')",
      '  await page.waitForTimeout(150)',
      "  await page.keyboard.press('Meta+2')",
      '})',
      "test('clocked', async ({ page }) => {",
      '  await page.clock.install()',
      "  await page.keyboard.press('Escape')",
      '  await page.waitForTimeout(100)',
      "  await page.keyboard.press('Escape')",
      '})',
    ].join('\n')
    expect(pacedRepeats(old)).toEqual(["'Meta+Shift+D' after waitForTimeout(150)"])
  })

  it('no spec has one', () => {
    const found: string[] = []
    for (const file of specFiles(DIR)) {
      const rel = path.relative(REPO, file).split(path.sep).join('/')
      for (const site of pacedRepeats(fs.readFileSync(file, 'utf8'))) found.push(`${rel}: ${site}`)
    }
    expect(found, 'stand the page\'s clock (page.clock.install) and move it with runFor between the presses').toEqual([])
  })
})
