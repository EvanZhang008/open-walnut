/**
 * The stay-look guard's blank-list check (tests/e2e/browser/stay-look-guard.ts) counts as a card in view
 * every row a Threads screen draws. A row kind it does not count reads a list showing only that kind as
 * blank: on 2026-12-17 the new Threads screen's request cards, once its root clipped and its pane's
 * scroller became the list read, failed the old-cards walk with "list shows no card" while three cards
 * stood in view. The product's own reading of a list's rows (threads-search-place.ts LIST_PLACE_ROWS:
 * the Threads list's cards and the new screen's threads) is the class; each row it names, and each group
 * both screens draw, must be in the guard's lists.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LIST_PLACE_ROWS } from '../../web/src/components/org/threads-search-place'

const ROOT = path.resolve(__dirname, '../..')
const guard = fs.readFileSync(path.join(ROOT, 'tests/e2e/browser/stay-look-guard.ts'), 'utf8')
const constOf = (name: string): string[] => {
  const m = guard.match(new RegExp(`export const ${name} = '([^']+)'`))
  if (!m) throw new Error(`stay-look-guard.ts exports no ${name}`)
  return m[1]!.split(',').map((s) => s.trim())
}
const parts = (sel: string) => sel.split(',').map((s) => s.trim()).filter(Boolean)

describe('the stay-look guard counts every row a Threads list draws', () => {
  it('every row the product reads a list\'s place by is a card in view for the blank check', () => {
    const rows = constOf('LIST_ROWS')
    for (const sel of parts(LIST_PLACE_ROWS)) expect(rows, sel).toContain(sel)
  })

  it('every group either screen draws ends the list\'s content', () => {
    const groups = constOf('LIST_GROUPS')
    const web = path.join(ROOT, 'web/src/components/org')
    const drawn = new Set<string>()
    for (const f of fs.readdirSync(web).filter((x) => x.endsWith('.tsx'))) {
      for (const m of fs.readFileSync(path.join(web, f), 'utf8').matchAll(/data-testid="(org-(?:thread|request)-group)"/g)) drawn.add(`[data-testid="${m[1]}"]`)
    }
    expect(drawn.size).toBeGreaterThan(1)
    for (const sel of drawn) expect(groups, sel).toContain(sel)
  })

  it('the page function reads the lists it is given, never a list of its own', () => {
    expect(guard).toMatch(/rows: LIST_ROWS, groups: LIST_GROUPS/)
    expect(guard).toContain('list.querySelectorAll(rows)')
    expect(guard).toContain('list.querySelectorAll(groups)')
    expect(guard).not.toMatch(/const ROWS = /)
  })
})
