/**
 * A browser spec that enters Walnut through a real link waits for the page to load before its
 * first check.
 *
 * A link click waits only for the navigation to start. On the dev server the page's load is held
 * until the console's modules are in (web/src/boot-shell.ts, holdLoadForApp), and that cold load
 * grew with the console: about 2,400 modules when permission-mode-menu.spec.ts was last green
 * (2026-11-22), about 2,800 on 2026-12-08, when the spec showed the boot splash at the end of its
 * 20 s composer check on every run, in CI and on a dev host. A first check right after the click
 * pays for that load inside its own timeout, so each such spec breaks once the console outgrows
 * it. Specs that enter with page.goto already wait for the load; a link entry waits for it too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '..', 'e2e', 'browser')
const ENTRY = /getByRole\('link',\s*\{\s*name:\s*'Open Walnut'[^\n]*\.click\(/
const WAITED = /waitForLoadState|waitForURL|toHaveURL|waitForNavigation/

/** Lines of `src` that click the Open Walnut link with no wait for the load in the next 3 lines. */
export function entriesWithoutLoad(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => (ENTRY.test(l) && !WAITED.test(lines.slice(i + 1, i + 4).join('\n')) ? [i + 1] : []))
}

describe('a link entry into Walnut waits for the page to load', () => {
  it('finds an entry with no load wait, and passes one that waits', () => {
    const click = "  await page.getByRole('link', { name: 'Open Walnut' }).click()"
    expect(entriesWithoutLoad([click, "  await expect(page.locator('.sidebar')).toBeVisible({ timeout: 20_000 })"].join('\n'))).toEqual([1])
    expect(entriesWithoutLoad([click, "  await page.waitForLoadState('load')"].join('\n'))).toEqual([])
  })

  it('no browser spec or helper checks the page before a link entry has loaded', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(100)
    const found = files.flatMap((f) => entriesWithoutLoad(fs.readFileSync(path.join(DIR, f), 'utf8')).map((line) => `${f}:${line}`))
    expect(found, "after the click: await page.waitForLoadState('load')").toEqual([])
  })
})
