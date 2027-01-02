/**
 * A page whose own parts scroll keeps no scrollbar gutter on the page area.
 *
 * The page area (`.app-content-area`) keeps a gutter for its scrollbar (`scrollbar-gutter: stable`),
 * so a page that grows long enough to scroll there does not get narrower. A page that fills the
 * area and scrolls in its own parts (a list, a grid, a pane) never shows that scrollbar: for it the
 * gutter is 6 px of room lost on one side alone, and the page stands off-centre. Measured in a
 * browser with classic scrollbars: the calendar stood 24 px from the area's left edge and 30 px
 * from its right one, and in the phone layout the search field of the memory page stood 16 px from
 * the left and 22 px from the right, where every other page's field stands 16 px from both.
 *
 * So a page that has a rule of its own for the area (`.app-content-area:has(> .page, ...)`) says
 * `scrollbar-gutter: auto` there, at every width (in a rule inside no `@media`), or is listed below
 * as a page that scrolls in the area and keeps the gutter for that scrollbar.
 *
 * What this reads: every stylesheet of web/src for the pages named in such a rule, and whether one
 * of those rules, outside every at-rule, gives the gutter back. What it cannot see: a page that
 * fills the area with no rule for the area at all, and whether the page is really centred: that is
 * measured in a browser.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const AREA_PAGE = /\.app-content-area:has\(\s*>\s*\.([\w-]+)/

/** Pages that scroll in the area itself: its scrollbar is theirs, and so is its gutter. */
const LISTED: Record<string, string> = {
  'card-page': 'a column of cards that scrolls with the area',
  'plugin-native-page': 'a plugin page scrolls with the area (plugin-bounds.css)',
}

/** The pages with a rule of their own for the page area: page class -> `file:line` of the first. */
export function pagesWithAreaRule(decls: readonly Decl[]): Map<string, string> {
  const pages = new Map<string, string>()
  for (const d of decls) for (const s of d.selectors) {
    const page = AREA_PAGE.exec(s)?.[1]
    if (page && !pages.has(page)) pages.set(page, `${d.file}:${d.line}`)
  }
  return pages
}

/** Does a rule for the area of this page, inside no at-rule, give the scrollbar gutter back? */
export function givesGutterBack(decls: readonly Decl[], page: string): boolean {
  return decls.some((d) => d.prop === 'scrollbar-gutter' && d.value === 'auto' && d.atRules.length === 0
    && d.selectors.some((s) => AREA_PAGE.exec(s)?.[1] === page))
}

describe('a page whose own parts scroll keeps no gutter on the page area', () => {
  it('reads made-up sheets', () => {
    const sheet = scanCss('a.css', `
      .app-content-area { overflow-y: auto; scrollbar-gutter: stable; }
      .app-content-area:has(> .made-up-board, > .app-routed-page > .made-up-board) { padding: 0; scrollbar-gutter: auto; }
      .app-content-area:has(> .made-up-atlas, > .app-routed-page > .made-up-atlas) { padding-bottom: 24px; }
      @media (min-width: 769px) {
        .app-content-area:has(> .made-up-ledger, > .app-routed-page > .made-up-ledger) { padding: 0; scrollbar-gutter: auto; }
      }
      .made-up-shell .app-content-area:has(> .made-up-index) { padding-top: 0; }
      .app-content-area:has(> .made-up-index) { scrollbar-gutter: auto; }
      .app-content-area > .made-up-plain { height: 100%; }`)
    const pages = pagesWithAreaRule(sheet)
    expect([...pages.keys()]).toEqual(['made-up-board', 'made-up-atlas', 'made-up-ledger', 'made-up-index'])
    expect(pages.get('made-up-atlas')).toBe('a.css:4')
    // A rule inside a media block gives the gutter back at some widths only.
    expect([...pages.keys()].filter((p) => !givesGutterBack(sheet, p))).toEqual(['made-up-atlas', 'made-up-ledger'])
  })

  it('every page with a rule for the area gives the gutter back, or is listed as scrolling there', () => {
    const sheets = walk(join(ROOT, 'web', 'src'), ['.css'])
    expect(sheets.length).toBeGreaterThan(200)
    const decls = sheets.flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    const pages = pagesWithAreaRule(decls)
    expect(pages.size).toBeGreaterThan(5)
    const open = [...pages].filter(([page]) => !(page in LISTED) && !givesGutterBack(decls, page)).map(([page, at]) => `${at}: .${page}`)
    expect(open, 'these pages have a rule for the page area and keep its scrollbar gutter: a page whose own parts scroll says scrollbar-gutter: auto in that rule, outside any @media; a page that scrolls in the area is listed with its reason').toEqual([])
    expect(Object.keys(LISTED).filter((page) => !pages.has(page)), 'listed pages that no sheet names in a rule for the area any more: take them off the list').toEqual([])
    expect(Object.keys(LISTED).filter((page) => givesGutterBack(decls, page)), 'listed pages that give the gutter back after all: take them off the list').toEqual([])
  })
})
