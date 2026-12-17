/**
 * A browser spec never finds a rail link of a section that remembers where the user was by
 * its bare address. The rail's link to Notes, Calendar, Tasks, Settings and the rest points at
 * the section's remembered location (web/src/utils/last-location.ts, linkTargetFor): after a
 * spec opens a note, the Notes link is `/notes?path=<note>`, and `a[href="/notes"]` matches
 * nothing, so the next click on it waits out the whole test (2026-12-16,
 * notes-scroll-memory.spec.ts:47 timed out on its way back from Home, on the dev server and
 * the built front end alike). A prefix match (`a[href^="/notes"]`) or the link's test id
 * (`sidebar-core-app-notes`) finds it at every remembered location.
 *
 * This reads every spec and helper under tests/e2e/browser and names each attribute selector
 * whose exact href is an address `sectionFor` remembers. Home (`/`) is never remembered, and a
 * deeper address (`/tasks/<id>`) is not a section's own, so both stay allowed.
 *
 * A prefix match finds more than the rail's link (`a[href^="/tasks"]` is also every
 * `/tasks/<id>` link, `a[href^="/notes"]` every note link), so it names the rail in the same
 * selector (`.sidebar-nav`, `.sidebar`, `#primary-sidebar`, `.sidebar-link`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sectionFor } from '../../web/src/utils/last-location'

const DIR = path.resolve(import.meta.dirname, '..', 'e2e', 'browser')

/** Links that are not the rail's: their exact address is what the spec checks. */
const ALLOWED: Record<string, string> = {
  // A link the agent's message text writes to the board, not the rail's Tasks entry.
  'external-links-new-tab.spec.ts': '/tasks',
}

/** `[href="/x"]` in a spec's source, with the quotes plain or escaped in a string. */
const EXACT_HREF = /\[href=\\?["'](\/[^"'\\]*)\\?["']\]/g
/** `[href^="/x"]`, the same way. */
const PREFIX_HREF = /\[href\^=\\?["'](\/[^"'\\]*)\\?["']\]/g
/** What names the rail inside a selector. */
const RAIL_SCOPE = /\.sidebar-nav\b|\.sidebar\b|#primary-sidebar\b|\.sidebar-link\b/

/** Prefix matches that are not the rail's: a dialog's own links, counted to be none. */
const PREFIX_ALLOWED: Record<string, RegExp> = {
  'engine-settings-popover.spec.ts': /dialog\.locator\('a\[href\^="\/settings"\]'\)/,
  'engine-settings-popover-groups.spec.ts': /dialog\.locator\('a\[href\^="\/settings"\]'\)/,
}

/** The selector text a match sits in: from the string's opening quote up to the match. */
function selectorBefore(text: string, at: number): string {
  const before = text.slice(0, at)
  return before.slice(Math.max(before.lastIndexOf("'"), before.lastIndexOf('"'), before.lastIndexOf('`')) + 1)
}

function findings(file: string, source: string): string[] {
  const out: string[] = []
  source.split('\n').forEach((text, i) => {
    for (const m of text.matchAll(EXACT_HREF)) {
      const href = m[1]!
      if (!sectionFor(href)) continue
      if (ALLOWED[path.basename(file)] === href) continue
      out.push(`${path.basename(file)}:${i + 1} ${m[0]}`)
    }
    for (const m of text.matchAll(PREFIX_HREF)) {
      const href = m[1]!
      if (!sectionFor(href)) continue
      if (RAIL_SCOPE.test(selectorBefore(text, m.index!))) continue
      if (PREFIX_ALLOWED[path.basename(file)]?.test(text)) continue
      out.push(`${path.basename(file)}:${i + 1} ${m[0]} outside the rail`)
    }
  })
  return out
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return sources(p)
    return e.name.endsWith('.ts') ? [p] : []
  })
}

describe('browser specs find a remembered section rail link at any address it remembers', () => {
  const files = sources(DIR)

  it('reads the specs and their helpers', () => {
    expect(files.filter((f) => f.endsWith('.spec.ts')).length).toBeGreaterThan(200)
  })

  it('no spec or helper finds such a link by its exact bare address, or by a prefix outside the rail', () => {
    expect(files.flatMap((f) => findings(f, fs.readFileSync(f, 'utf8')))).toEqual([])
  })

  it('catches the shape that timed out, and lets Home, deeper addresses and prefixes through', () => {
    const src = [
      "await page.locator('a[href=\"/notes\"]').first().click()",
      'await page.click("a[href=\\"/calendar\\"]")',
      "await page.locator('.sidebar a[href=\"/tasks\"]').click()",
      "await page.locator('.sidebar-nav a[href^=\"/notes\"]').click()",
      "await page.locator('a[href^=\"/tasks\"]').first().click()",
      "await page.locator('.sidebar-nav a[href^=\"/notes\"], a[href^=\"/notes\"]').first().click()",
      "await rail.locator('a.sidebar-link[href^=\"/passwords\"]').click()",
      "await page.locator('.sidebar-nav a[href=\"/\"]').click()",
      "await expect(box.locator('a[href=\"/tasks/mvx2abcd-9f3k\"]')).toBeVisible()",
      "await page.locator('a[href=\"/apps\"]').click()",
      "await page.locator('a[href=\"/apps/drawing\"]').click()",
    ].join('\n')
    expect(findings('x.spec.ts', src)).toEqual([
      'x.spec.ts:1 [href="/notes"]',
      'x.spec.ts:2 [href=\\"/calendar\\"]',
      'x.spec.ts:3 [href="/tasks"]',
      'x.spec.ts:5 [href^="/tasks"] outside the rail',
      'x.spec.ts:6 [href^="/notes"] outside the rail',
      'x.spec.ts:11 [href="/apps/drawing"]',
    ])
    // The allowance is for one link in one file, not the address everywhere.
    expect(findings('external-links-new-tab.spec.ts', "page.locator('a[href=\"/tasks\"]')")).toEqual([])
    expect(findings('other.spec.ts', "page.locator('a[href=\"/tasks\"]')")).toEqual(['other.spec.ts:1 [href="/tasks"]'])
  })
})
