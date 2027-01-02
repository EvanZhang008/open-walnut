/**
 * An icon that stands in a row beside words keeps its own width.
 *
 * A row shares the width it lacks between its parts, and a drawn icon (an svg) has no least width
 * of its own: when the words beside it wrap, the icon is drawn narrower than its shape. Measured in
 * a 320 px box, the 14 px warning mark of the changes view's refresh strip was 7.8 px wide beside
 * two lines of words, and 2.8 px beside a long reason. The written standard already says where
 * such an icon goes: in a span of its own (`wn-glyph`, `wn-text-icon`, `wn-dir-mark`), which the
 * row may not shrink.
 *
 * What this reads: every .tsx of web/src for an icon written as the first part of an element (an
 * `{ICON_…}` of Icons.tsx or an `<svg>` written in place) with something beside it, where a
 * stylesheet lays that element out as a row (`display: flex` or `inline-flex`, not a column) and
 * it is no key (a `.btn` keeps one line, so its parts are never short of room). It passes when the
 * icon is the element's only part (the element is its slot), when a rule holds the row's svg
 * (`… svg { flex: none }`), or when the svg carries a class whose rule holds it.
 * What it cannot see: an icon that is not the first part of its row, an icon drawn by a component
 * (`<SomeIcon />`: most draw a slot of their own), a class name built at run time, and a key whose
 * own width is fixed narrower than what it holds. Whether an icon is squeezed is measured in a
 * browser.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { blankComments } from '../helpers/source-literals'

const ROOT = join(__dirname, '..', '..')

/** Rows this scan finds that need no slot, each with its reason. */
const LISTED: Record<string, string> = {
  'web/src/components/sessions/chat-thread-card-foot.tsx: chat-thread-card-seat-word': 'a row of the thread sheets, kept by their own tests',
  'web/src/components/tasks/ViewDropdown.tsx: vd-search': 'a field stands beside it, not words; the field is the part that gives way',
}

const holdsWidth = (d: Decl) => (d.prop === 'flex' && /^(none|0 0\b)/.test(d.value)) || (d.prop === 'flex-shrink' && d.value === '0')
const lastPart = (selector: string) => selector.split(/[\s>+~]+/).pop() ?? ''
const classesOf = (part: string) => [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1])

/** What the sheets say: the classes laid out as a row, the classes whose svg a rule holds, the classes that hold themselves. */
export function rowsOf(decls: readonly Decl[]): { rows: Set<string>; svgHeld: Set<string>; selfHeld: Set<string> } {
  const rows = new Set<string>(); const columns = new Set<string>(); const svgHeld = new Set<string>(); const selfHeld = new Set<string>()
  for (const d of decls) {
    for (const s of d.selectors) {
      const part = lastPart(s)
      const own = classesOf(part).pop()
      if (own && d.prop === 'display' && /^(inline-)?flex$/.test(d.value)) rows.add(own)
      if (own && d.prop === 'flex-direction' && d.value.startsWith('column')) columns.add(own)
      if (!holdsWidth(d)) continue
      if (/^svg\b/.test(part)) for (const c of classesOf(s)) svgHeld.add(c)
      else if (own) selfHeld.add(own)
    }
  }
  for (const c of columns) rows.delete(c)
  return { rows, svgHeld, selfHeld }
}

const OPENING = /<([a-z][a-z0-9]*)\b[^<>]*?className=(?:"([^"]+)"|\{`([^`]+)`\})[^<>]*>\s*(\{ICON_\w+\}|<svg\b[^<>]*>)/g

/** The rows of this source whose first part is a bare icon with something beside it: `row class`, once each. */
export function bareIconsBesideWords(source: string, sheets: ReturnType<typeof rowsOf>): string[] {
  const src = blankComments(source)
  const out = new Set<string>()
  for (const m of src.matchAll(OPENING)) {
    const tag = m[1]
    const classes = (m[2] ?? m[3] ?? '').split('${')[0].split(/\s+/).filter(Boolean)
    const row = classes.find((c) => sheets.rows.has(c))
    if (!row || tag === 'button' || classes.includes('btn')) continue
    if (classes.some((c) => sheets.svgHeld.has(c))) continue
    const icon = m[4]
    let end = m.index + m[0].length
    if (icon.startsWith('<svg')) {
      const own = /className=(?:"([^"]+)"|\{`([^`]+)`\})/.exec(icon)
      if (own && (own[1] ?? own[2] ?? '').split('${')[0].split(/\s+/).some((c) => sheets.selfHeld.has(c))) continue
      if (!icon.endsWith('/>')) {
        const close = src.indexOf('</svg>', end)
        if (close < 0) continue
        end = close + '</svg>'.length
      }
    }
    if (src.slice(end).trimStart().startsWith(`</${tag}`)) continue
    out.add(row)
  }
  return [...out]
}

describe('an icon beside words stands in a slot of its own', () => {
  it('reads made-up sheets and elements', () => {
    const sheets = rowsOf(scanCss('a.css', `
      .made-up-strip { display: flex; gap: 8px; }
      .made-up-stack { display: flex; flex-direction: column; }
      .made-up-line { display: inline-flex; }
      .made-up-line svg { flex: none; }
      .made-up-ring { flex-shrink: 0; }
      .made-up-slot { display: inline-flex; }
      .made-up-note { color: red; }`))
    expect([...sheets.rows]).toEqual(['made-up-strip', 'made-up-line', 'made-up-slot'])
    const bare = [
      '<div className="made-up-strip">{ICON_WARNING} <span>{why}</span></div>',
      '<p className={`made-up-strip${on ? \' is-on\' : \'\'}`}><svg width="14" height="14"><path d="M1 1" /></svg> words</p>',
    ]
    const fine = [
      '{/* <div className="made-up-strip">{ICON_WARNING} in a comment</div> */}',
      '<div className="made-up-strip"><span className="made-up-slot">{ICON_WARNING}</span> <span>{why}</span></div>',
      '<span className="made-up-slot">{ICON_CHECK}</span>',
      '<div className="made-up-stack">{ICON_WARNING} <span>{why}</span></div>',
      '<div className="made-up-line">{ICON_WARNING} held by a rule</div>',
      '<div className="made-up-note">{ICON_WARNING} no row</div>',
      '<button className="made-up-strip">{ICON_PLUS} New</button>',
      '<div className="made-up-strip"><svg className="made-up-ring" width="28" height="28"><circle r="9" /></svg><b>9</b></div>',
      '<div className="made-up-strip"><svg width="14" height="14" /></div>',
    ]
    for (const line of bare) expect(bareIconsBesideWords(line, sheets), line).toEqual(['made-up-strip'])
    expect(bareIconsBesideWords(fine.join('\n'), sheets)).toEqual([])
    expect(bareIconsBesideWords([...fine, ...bare].join('\n'), sheets)).toEqual(['made-up-strip'])
  })

  it('no row of the web app holds a bare icon beside words', () => {
    const sheetFiles = walk(join(ROOT, 'web', 'src'), ['.css'])
    const pages = walk(join(ROOT, 'web', 'src'), ['.tsx'])
    expect(sheetFiles.length).toBeGreaterThan(200)
    expect(pages.length).toBeGreaterThan(500)
    const sheets = rowsOf(sheetFiles.flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8'))))
    expect(sheets.rows.size).toBeGreaterThan(500)
    const found = pages.flatMap((f) => bareIconsBesideWords(readFileSync(f, 'utf8'), sheets).map((row) => `${relative(ROOT, f)}: ${row}`))
    expect(found.filter((k) => !(k in LISTED)), 'these rows draw an icon as a part of the row itself, so the row takes width from it when the words beside it wrap: put the icon in a span of its own (<span className="wn-glyph" aria-hidden="true">)').toEqual([])
    expect(Object.keys(LISTED).filter((k) => !found.includes(k)), 'listed rows the scan no longer finds: take them off the list').toEqual([])
  })
})
