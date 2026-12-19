/**
 * A browser spec opens a session header's view tool at a narrow window the way the header offers it.
 *
 * The header's tool row folds its view keys into its "..." menu as the column narrows
 * (web/src/components/sessions/useSessionHeaderFit.ts: Threads leaves after Terminal and Board,
 * before Files). A key the row folded stays mounted under `data-hidden="true"`, so a spec that waits
 * for it to be visible at a narrow window waits out its timeout. 2026-12-16: Minimize became a key
 * that stays on the row, the row's chips had about 30 px less, and thread-holding-ack.spec.ts, which
 * waited for the Threads key at an 800 px window, failed on main from that commit on.
 *
 * The rule: inside a test, after the window is set narrower than 1280 px or to a width handed in, a
 * spec never waits for a foldable header key (Threads, Board, Changed, App, or a `data-header-id` of
 * a view tool) to be visible; it opens the tool with `pressHeaderTool`
 * (tests/e2e/browser/header-tool-helpers.ts), which uses the key on the row or its row in the menu.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
/** The width under which a spec may not count on a view key being on the row. */
const NARROW = 1280
/** Playwright's own window when a spec sets none. */
const DEFAULT_WIDTH = 1280
const KEY = /getByTestId\('session-(?:threads|board|changed|app)-chip'\)|\[data-header-id="(?:threads|board|changed|files|terminal|app|plan)"\]/

/** The width a `setViewportSize` line sets: its number, a variable's `?? <number>` fallback, or unknown (-1). */
function widthSet(line: string): number | null {
  const m = /setViewportSize\(\{\s*width(?::\s*([\w.]+))?/.exec(line)
  if (!m) return null
  if (m[1] && /^\d+$/.test(m[1])) return Number(m[1])
  const fallback = /\?\?\s*(\d+)/.exec(line)
  return fallback ? Number(fallback[1]) : -1
}

/** Lines (1-based) where a spec waits for a foldable header key to be visible at a narrow or unknown width. */
function narrowKeyWaits(src: string): number[] {
  const use = /test\.use\(\{[^\n]*viewport:\s*\{\s*width:\s*(\d+)/.exec(src)
  const start = use ? Number(use[1]) : DEFAULT_WIDTH
  let width = start
  const names = new Set<string>()
  const hits: number[] = []
  src.split('\n').forEach((line, i) => {
    // Each test starts at the window the file sets (also one indented in a describe).
    if (/^\s*test(?:\.(?:only|skip|fixme|fail))?\(/.test(line)) { width = start; names.clear() }
    const set = widthSet(line)
    if (set !== null) width = set
    const named = /const (\w+) = /.exec(line)
    if (named && KEY.test(line)) names.add(named[1])
    const waits = (/expect\(/.test(line) && KEY.test(line) && /\)\.toBeVisible\(/.test(line))
      || [...names].some((n) => new RegExp(`expect\\(${n}\\)\\.toBeVisible\\(`).test(line))
    if (waits && width < NARROW) hits.push(i + 1)
  })
  return hits
}

describe('a browser spec opens a header view tool at a narrow window the way the header offers it', () => {
  it('no spec waits for a foldable header key on the row at a narrow or handed-in width', () => {
    const found = fs.readdirSync(DIR).filter((f) => /\.ts$/.test(f))
      .map((f) => ({ f, lines: narrowKeyWaits(fs.readFileSync(path.join(DIR, f), 'utf8')) }))
      .filter((x) => x.lines.length > 0)
      .map((x) => `${x.f}:${x.lines.join(',')}`)
    expect(found, 'open the tool with pressHeaderTool (tests/e2e/browser/header-tool-helpers.ts): a narrow row folds it into "..."').toEqual([])
  })

  it('catches the shape that failed, and leaves a wide wait alone', () => {
    const failed = [
      "test('beside the chat', async ({ page }) => {",
      '  const openPane = async (p: Page, width: number) => {',
      '    await p.setViewportSize({ width, height: 900 })',
      "    const chip = panel.getByTestId('session-threads-chip')",
      '    await expect(chip).toBeVisible({ timeout: 30_000 })',
    ].join('\n')
    expect(narrowKeyWaits(failed)).toEqual([5])
    expect(narrowKeyWaits(failed.replace('{ width, height: 900 }', '{ width: 800, height: 900 }'))).toEqual([5])
    expect(narrowKeyWaits(failed.replace('{ width, height: 900 }', '{ width: 1440, height: 900 }'))).toEqual([])
    expect(narrowKeyWaits(failed.replace('{ width, height: 900 }', '{ width: opts.width ?? 1440, height: 900 }'))).toEqual([])
    expect(narrowKeyWaits("  await page.setViewportSize({ width: 800, height: 600 })\n  await expect(panel.locator('[data-header-id=\"files\"]')).toBeVisible()")).toEqual([2])
    // A new test starts at the file's own window again, also inside a describe.
    expect(narrowKeyWaits("test.describe('d', () => {\n  test('a', async () => {\n    await page.setViewportSize({ width: 390, height: 844 })\n  })\n  test('b', async () => {\n    await expect(panel.getByTestId('session-threads-chip')).toBeVisible()\n  })\n})")).toEqual([])
    expect(narrowKeyWaits("test.use({ viewport: { width: 1440, height: 900 } })\ntest('a', async () => {\n  await page.setViewportSize({ width: 390, height: 844 })\n})\ntest('b', async () => {\n  await expect(panel.getByTestId('session-threads-chip')).toBeVisible()\n})")).toEqual([])
  })
})
