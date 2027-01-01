/**
 * A word of any length stays inside its box, on every page.
 *
 * The browser's default breaks a line only between words, so a path, an address or an id runs
 * past the box it stands in. The sheets of the web app said otherwise one rule at a time (about
 * 400 rules do), and what had no such rule still ran out: drawn alone in a 320 px box with a
 * made-up word of 178 letters, 103 of the 129 lines whose class names an error let it run past.
 * One declaration in the global sheet now says it for the page: `body { overflow-wrap: break-word }`.
 * That value leaves the least width of a box alone, so nothing moves where the words fit, and a
 * row that keeps one line (`white-space: nowrap`) still cuts there.
 *
 * What this reads: that declaration in globals.css, outside any at-rule, with that value (the
 * other breaking value, `anywhere`, also lets a flex child or a table column shrink to a letter
 * or two, which is for one box to ask, never the page); every stylesheet of web/src for a rule on
 * the page's own roots (html, body, :root, #root, `*`) that says anything else.
 * What it cannot see: a rule that says `overflow-wrap: normal` for a box of its own (a few do,
 * to keep a command, a code word or a count whole), a flex or grid child or a table cell that may
 * not shrink below its longest word, a row kept on one line with nothing that cuts it, and a
 * framed document, which has a body of its own.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const GLOBAL_SHEET = 'web/src/styles/globals.css'
const PAGE_ROOTS = new Set(['html', 'body', ':root', '#root', '*'])

/** Does this sheet say, at its top level, that the page breaks a word of any length? */
export function pageBreaksLongWords(decls: readonly Decl[]): boolean {
  return decls.some((d) => d.prop === 'overflow-wrap' && d.value === 'break-word' && d.atRules.length === 0 && d.selectors.includes('body'))
}

/** A selector made only of the page's own roots: `body`, `html body`, `:root > *`. */
const namesThePage = (selector: string) => selector.split(/[\s>+~]+/).filter(Boolean).every((part) => PAGE_ROOTS.has(part))

/** The rules that say something else for the whole page: `file:line: selector`. */
export function takesItBackForThePage(decls: readonly Decl[]): string[] {
  const hits: string[] = []
  for (const d of decls) {
    const undoes = ((d.prop === 'overflow-wrap' || d.prop === 'word-wrap') && d.value !== 'break-word') || (d.prop === 'word-break' && d.value === 'keep-all')
    if (!undoes) continue
    for (const s of d.selectors) if (namesThePage(s)) hits.push(`${d.file}:${d.line}: ${s}`)
  }
  return hits
}

describe('the page breaks a long word instead of letting it leave its box', () => {
  it('reads made-up sheets', () => {
    const says = scanCss('a.css', `
      body { color: black; overflow-wrap: break-word; }
      .made-up-command { overflow-wrap: normal; }`)
    expect(pageBreaksLongWords(says)).toBe(true)
    expect(takesItBackForThePage(says)).toEqual([])
    expect(pageBreaksLongWords(scanCss('b.css', '@media (max-width: 500px) { body { overflow-wrap: break-word; } }'))).toBe(false)
    expect(pageBreaksLongWords(scanCss('c.css', '.made-up-page body.is-wide { overflow-wrap: break-word; }'))).toBe(false)
    expect(pageBreaksLongWords(scanCss('e.css', 'body { overflow-wrap: anywhere; }'))).toBe(false)
    const undone = scanCss('d.css', `
      html, body { overflow-wrap: normal; }
      #root { word-break: keep-all; }
      .made-up-card #root { overflow-wrap: normal; }
      html body { overflow-wrap: initial; }
      * { word-wrap: normal; }
      body { overflow-wrap: anywhere; }
      :root > * { overflow-wrap: break-word; }`)
    expect(takesItBackForThePage(undone)).toEqual(['d.css:2: html', 'd.css:2: body', 'd.css:3: #root', 'd.css:5: html body', 'd.css:6: *', 'd.css:7: body'])
  })

  it('the global sheet says it, and no sheet takes it back for the page', () => {
    const sheets = walk(join(ROOT, 'web', 'src'), ['.css'])
    expect(sheets.length).toBeGreaterThan(200)
    const decls = sheets.flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    expect(pageBreaksLongWords(decls.filter((d) => d.file === GLOBAL_SHEET)), `${GLOBAL_SHEET} must hold, outside any at-rule, in its body rule: overflow-wrap: break-word;`).toBe(true)
    expect(takesItBackForThePage(decls), 'these rules say something else than break-word for the whole page: say it for the one box that needs it, not for the page').toEqual([])
  })
})
