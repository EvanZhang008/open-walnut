/**
 * A spec that counts the rows of the open mail groups counts them once no group is still reading
 * its pages.
 *
 * An open group reads every page of its mail one after another (web/src/apps/mail/MailGroupLine.tsx,
 * the `more` effect), so its rows grow for a while after the group appears. agent-text-mail-group
 * counted them the moment its group line showed and compared later counts with that one: alone it
 * passed, in the whole agent-text config on a loaded host it read 11 rows, then 89 (2026-12-08). The
 * group's rows region says it is still reading with aria-busy; a count waits for none to say it.
 *
 * The same holds for any read of the rows after a test opens the grouped list or a group: a
 * page.evaluate over every `mail-row` or an evaluateAll of a group's rows. mail-grouping's "one row
 * in every list" read the first 60 rows at once and passed only while the chain was short; once
 * every group had its pages in, those 60 were all group rows (2026-12-10, CI run 48504834143).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..', '..')
const SPECS = path.join(ROOT, 'tests', 'e2e', 'browser')
const ROWS_COUNT = /mail-group[^'"`]*['"`]?\]?\s*\[data-testid=["']mail-row["']\]['"`]\)\.count\(\)/
const BUSY_WAIT = /mail-group-kids[^\n]*aria-busy=["']true["'][^\n]*toHaveCount\(0/

/** Lines of `src` that count open-group rows with no wait for a busy group before them. */
export function countsTooSoon(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => (ROWS_COUNT.test(l) && !lines.slice(Math.max(0, i - 6), i).some((b) => BUSY_WAIT.test(b)) ? [i + 1] : []))
}

const OPENS = /\bopenGrouped\(|\bopenGroupLine\(/
const EVERY_ROW = /querySelectorAll\(\s*'\[data-testid="mail-row"\]'\s*\)/
const GROUP_ROWS_READ = /\.locator\(\s*'\[data-testid="mail-row"\]'\s*\)\.(?:evaluateAll|count|allTextContents)\(/

/** The place of the Important section, which every open group above it pushes down as its pages come. */
const BELOW_GROUPS_PLACE = /'mail-important-head'\)\.boundingBox\(\)\)!\.y/

/**
 * Lines of `src` that read mail rows, or note where the Important section stands, after the test opened the grouped list or a group (the
 * `test(` block's last openGrouped / openGroupLine before it) with no busy wait between the two: a
 * page.evaluate over every row, a call of a closure that does one, or a read of a locator's rows.
 */
export function readsTooSoon(src: string): number[] {
  const lines = src.split('\n')
  const starts = lines.flatMap((l, i) => (/^\s*test(?:\.\w+)?\(/.test(l) ? [i] : []))
  const bad: number[] = []
  starts.forEach((start, k) => {
    const end = starts[k + 1] ?? lines.length
    const block = lines.slice(start, end)
    // Closures in the block that read every row: `const measure = () => page.evaluate(...)`.
    const readers = new Set<string>()
    block.forEach((l, i) => {
      const m = /^\s*const (\w+) = (?:async )?\([^)]*\) => page\.evaluate\(/.exec(l)
      if (m && block.slice(i, i + 12).some((b) => EVERY_ROW.test(b))) readers.add(m[1])
    })
    let opened = -1
    block.forEach((l, i) => {
      if (OPENS.test(l)) { opened = i; return }
      if (opened < 0) return
      const declares = /^\s*const \w+ = (?:async )?\([^)]*\) => page\.evaluate\(/.test(l)
      const calls = [...readers].some((name) => new RegExp(`\\bawait ${name}\\(\\)`).test(l))
      const reads = calls || GROUP_ROWS_READ.test(l) || BELOW_GROUPS_PLACE.test(l) || (!declares && EVERY_ROW.test(l) && /page\.evaluate\(/.test(l))
      if (reads && !block.slice(opened + 1, i).some((b) => BUSY_WAIT.test(b))) bad.push(start + i + 1)
    })
  })
  return bad
}

describe('open mail groups are counted once they stop reading pages', () => {
  it('finds a count with no wait before it, and passes one after the wait', () => {
    const count = `const n = await page.locator('[data-testid="mail-group"] [data-testid="mail-row"]').count()`
    expect(countsTooSoon(count)).toEqual([1])
    const waited = [`await expect(page.locator('[data-testid="mail-group-kids"][aria-busy="true"]')).toHaveCount(0, { timeout: 60_000 })`, count].join('\n')
    expect(countsTooSoon(waited)).toEqual([])
  })

  it('no browser spec counts open-group rows before the groups stop reading', () => {
    const found = fs.readdirSync(SPECS).filter((f) => f.endsWith('.ts')).flatMap((f) =>
      countsTooSoon(fs.readFileSync(path.join(SPECS, f), 'utf8')).map((line) => `${f}:${line}`))
    expect(found, 'wait for [data-testid="mail-group-kids"][aria-busy="true"] to be gone before counting').toEqual([])
  })

  it('finds a read of the rows right after the list or a group opened, and passes one after the wait', () => {
    const wait = `    await expect(page.locator('[data-testid="mail-group-kids"][aria-busy="true"]')).toHaveCount(0, { timeout: 60_000 })`
    const measure = [
      `    const measure = () => page.evaluate(() => {`,
      `      const rows = [...document.querySelectorAll('[data-testid="mail-row"]')].slice(0, 60)`,
      `      return rows.length`,
      `    })`,
    ]
    const early = [`test('rows', async ({ page }) => {`, `    await openGrouped(page, fixture)`, ...measure, `    const n = await measure()`, `})`].join('\n')
    expect(readsTooSoon(early)).toEqual([7])
    const settled = [`test('rows', async ({ page }) => {`, `    await openGrouped(page, fixture)`, wait, ...measure, `    const n = await measure()`, `})`].join('\n')
    expect(readsTooSoon(settled)).toEqual([])
    const group = [`test('a group', async ({ page }) => {`, `    const group = await openGroupLine(page, id)`, `    const shown = await group.locator('[data-testid="mail-row"]').evaluateAll((rows) => rows.length)`, `})`].join('\n')
    expect(readsTooSoon(group)).toEqual([3])
    // Where Important stands: noted at 594 px, read again at 1251 once the groups had their pages (2026-12-24).
    const place = [`test('place', async ({ page }) => {`, `    await openGrouped(page, fixture)`, `    const headY = (await page.getByTestId('mail-important-head').boundingBox())!.y`, `})`]
    expect(readsTooSoon(place.join('\n'))).toEqual([3])
    expect(readsTooSoon([...place.slice(0, 2), wait, ...place.slice(2)].join('\n'))).toEqual([])
    // A group opened after the wait starts a new chain: it needs its own wait.
    const again = [`test('two', async ({ page }) => {`, `    await openGrouped(page, fixture)`, wait, `    await openGroupLine(page, id)`, `    const shown = await group.locator('[data-testid="mail-row"]').evaluateAll((rows) => rows.length)`, `})`].join('\n')
    expect(readsTooSoon(again)).toEqual([5])
  })

  it('no browser spec reads the rows of the grouped list before the groups stop reading', () => {
    const found = fs.readdirSync(SPECS).filter((f) => f.endsWith('.spec.ts')).flatMap((f) =>
      readsTooSoon(fs.readFileSync(path.join(SPECS, f), 'utf8')).map((line) => `${f}:${line}`))
    expect(found, 'wait for [data-testid="mail-group-kids"][aria-busy="true"] to be gone after the open, before the read').toEqual([])
  })

  it('the rows region says it is reading while a page is on its way', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web', 'src', 'apps', 'mail', 'MailGroupLine.tsx'), 'utf8')
    expect(src).toMatch(/const busy = \(!page\.loaded && page\.loading\) \|\| page\.olderLoading \|\| more;/)
    expect(src).toMatch(/data-testid="mail-group-kids" aria-busy=\{busy \|\| undefined\}/)
  })
})
