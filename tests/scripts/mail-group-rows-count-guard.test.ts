/**
 * A spec that counts the rows of the open mail groups counts them once no group is still reading
 * its pages.
 *
 * An open group reads every page of its mail one after another (web/src/apps/mail/MailGroupLine.tsx,
 * the `more` effect), so its rows grow for a while after the group appears. agent-text-mail-group
 * counted them the moment its group line showed and compared later counts with that one: alone it
 * passed, in the whole agent-text config on a loaded host it read 11 rows, then 89 (2026-12-08). The
 * group's rows region says it is still reading with aria-busy; a count waits for none to say it.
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

  it('the rows region says it is reading while a page is on its way', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web', 'src', 'apps', 'mail', 'MailGroupLine.tsx'), 'utf8')
    expect(src).toMatch(/const busy = \(!page\.loaded && page\.loading\) \|\| page\.olderLoading \|\| more;/)
    expect(src).toMatch(/data-testid="mail-group-kids" aria-busy=\{busy \|\| undefined\}/)
  })
})
