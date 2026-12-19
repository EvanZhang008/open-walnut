/**
 * A browser spec never waits a fixed number of ms and then asserts what the page did in that time:
 * the quick tier's rule (fixed-sleep-wait-guard.test.ts) for the specs under tests/e2e/browser.
 *
 * A page does its work when its main thread gets to it, and a loaded CI runner puts that past any
 * fixed wait. 2026-12-19, CI: sheet-width-edges.spec.ts read the full-screen sheet 150 ms after a
 * drag and after the review column opened, before the sheet's edges had measured it, and two of
 * its tests failed beside the specs of their leg. Wait on what the step changes (expect.poll on the
 * state, a toBe... on the element, the page's own signal) instead.
 *
 * The scan: `await <x>.waitForTimeout(<number or CONSTANT>)` followed within 3 code lines by an
 * expect (tests/core/fixed-sleep-detect.ts browserFixedWaitSites). The sites that exist today are
 * counted per file in browser-fixed-wait-pinned.json and may only fall: replace a wait, then lower
 * (or drop) its file's count. A file not in it has none, and a new site anywhere fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { browserFixedWaitSites } from './fixed-sleep-detect.js'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')
const PINNED: Record<string, number> = JSON.parse(fs.readFileSync(path.join(__dirname, 'browser-fixed-wait-pinned.json'), 'utf8'))

function specFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) specFiles(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('a browser spec never asserts after a fixed wait', () => {
  it('reads the shapes', () => {
    expect(browserFixedWaitSites("  await page.waitForTimeout(150);\n  const g = await geometry(panel);\n  expect(g.width).toBe(1)")).toEqual([{ line: 1, sleep: 'await page.waitForTimeout(150);' }])
    expect(browserFixedWaitSites('  await page.waitForTimeout(SETTLE_MS)\n  // a comment does not hide the pair\n\n  expect(x).toBe(1)')).toHaveLength(1)
    // A wait read off a clock is browser-own-clock-wait-guard.test.ts's; one with no expect after it is no site.
    expect(browserFixedWaitSites('  await page.waitForTimeout(Math.max(0, end - Date.now()))\n  expect(x).toBe(1)')).toEqual([])
    expect(browserFixedWaitSites('  await page.waitForTimeout(150)\n  await a()\n  await b()\n  await c()\n  expect(x).toBe(1)')).toEqual([])
  })

  it('no spec gains a site (the pinned counts only fall)', () => {
    const over: string[] = []
    const counts: Record<string, number> = {}
    for (const file of specFiles(DIR)) {
      const sites = browserFixedWaitSites(fs.readFileSync(file, 'utf8'))
      if (!sites.length) continue
      const rel = path.relative(REPO, file).split(path.sep).join('/')
      counts[rel] = sites.length
      if (sites.length > (PINNED[rel] ?? 0)) over.push(`${rel}: ${sites.length} (pinned ${PINNED[rel] ?? 0}): ${sites.map((s) => `${s.line} ${s.sleep}`).join(' | ')}`)
    }
    expect(over, 'wait on what the step changes, not a fixed time').toEqual([])
    const fell = Object.entries(PINNED).filter(([rel, n]) => (counts[rel] ?? 0) < n).map(([rel, n]) => `${rel}: ${counts[rel] ?? 0} (pinned ${n})`)
    expect(fell, 'lower these counts in browser-fixed-wait-pinned.json (drop a file at 0)').toEqual([])
  })
})
