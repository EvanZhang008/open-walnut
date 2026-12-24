/**
 * A seam between two panes draws one line under the pointer (standard.md, "A seam between two
 * panes").
 *
 * 2026-12-24, the UI audit, measured on every handle that resizes two panes side by side: seven
 * drew 3 px of the accent at half strength (Home's panels, the side bars). The others each had an
 * answer of their own: a 6 px band at 35 % (the Tasks page's rail), 2 px at full strength (the Org
 * panes), a 1 px hairline turned full blue (the notes chat, the file explorer), a 5 px band at full
 * strength (the diff's file tree), a tinted hairline with a 32 px pill (the diff and the chat), and
 * the same 3 px at 55 % (the mail page) or 70 % (a sheet's edge). The user, 2026-11-21, of controls
 * that each had a look: "why they are not even consistent".
 *
 * So the line is one rule in `globals.css`: a handle joins its two selector lists and, when it is
 * not a box of no width on the seam, says where the seam is in it with `--seam-line-left`. A handle
 * is found by its cursor (`col-resize` or `ew-resize` on an element), so a new one is seen the day
 * it is written. This fails on a handle that is not in the rule, on a rule that gives a handle in
 * it another fill, strength or width under the pointer, and on a line of its own (listed below)
 * that leaves the seam's numbers.
 *
 * What it cannot see: a handle with no resize cursor, a line drawn by an inline style or by a
 * border, a `--seam-line-left` that puts the line off the seam (measured in the browser when the
 * handle was added), and the handles that resize up and down (a bar with a grip: another look).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const FAMILY_SHEET = 'styles/globals.css'
const FAMILY_LEFT = 'var(--seam-line-left, -1px)'

/** A sideways handle that draws a line of its own, and why. */
const OWN_LINE: Record<string, string> = {
  'sheet-width-edge': 'a full-screen sheet\'s own edge: its line stops 12 px short of the corners',
  'column-resize-handle': 'the notes table\'s column handle is the editor\'s own element, not a pseudo-element',
  'dialog-resize-edge--e': 'a dialog\'s own edge: 2 px, at the strength of the outline it draws while dragged',
  'dialog-resize-edge--w': 'a dialog\'s own edge: 2 px, at the strength of the outline it draws while dragged',
  'session-reader-divider': 'the reader\'s divider is a bar with a grip, as the handles that resize up and down are',
  'thread-review-bar': 'the review column\'s bar: not moved yet',
  'tree-split-divider': 'the tree split\'s divider: not moved yet',
}
/** Of those, the ones that are a plain line of the accent: the seam's width and strength. */
const SEAM_NUMBERS = ['sheet-width-edge', 'column-resize-handle']
/** A class that carries the cursor while something is dragged: a state of a page, not a handle. */
const NOT_A_HANDLE = ['resize-cursor', 'walnut-col-resizing', 'is-reader-side']

const STATE = /:hover|:active|:focus-visible|\.dragging|\.resizing|\.active|\.is-dragging|\[data-dragging\]/
const names = (cls: string) => new RegExp(`\\.${cls}(?![\\w-])`)
const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

interface Rule { rel: string; selectors: string[]; decls: Decl[] }

function allRules(): Rule[] {
  const out: Rule[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
      const key = `${d.atRules.join('|')}|${d.selectors.join(', ')}`
      byRule.set(key, [...(byRule.get(key) ?? []), d])
    }
    for (const decls of byRule.values()) out.push({ rel, selectors: decls[0]!.selectors.map((s) => s.trim()), decls })
  }
  return out
}
const value = (r: Rule, prop: string) => { const d = r.decls.filter((x) => x.prop === prop).pop(); return d ? clean(d.value) : undefined }

/** The class of every element that carries a sideways resize cursor. */
export function sidewaysHandles(rules: Rule[]): string[] {
  const out = new Set<string>()
  for (const r of rules) {
    if (!/^(col|ew)-resize$/.test(value(r, 'cursor') ?? '')) continue
    for (const s of r.selectors) {
      if (s.includes('::')) continue
      const last = s.split(/\s*[>+~]\s*|\s+/).pop() ?? ''
      const cls = last.match(/\.[\w-]+/g)?.pop()?.slice(1)
      if (cls) out.add(cls)
    }
  }
  return [...out].sort()
}

describe('a seam between two panes draws one line under the pointer', () => {
  const rules = allRules()
  const handles = sidewaysHandles(rules)
  const line = rules.find((r) => r.rel === FAMILY_SHEET && value(r, 'left') === FAMILY_LEFT)
  const shown = rules.find((r) => r.rel === FAMILY_SHEET && r.selectors.includes('.todo-resize-handle:hover::after'))
  const inFamily = handles.filter((h) => !(h in OWN_LINE) && !NOT_A_HANDLE.includes(h))

  it('the line is 3 px of the accent, not drawn at rest, at half strength under the pointer', () => {
    expect(line, `no rule in ${FAMILY_SHEET} places a line at ${FAMILY_LEFT}`).toBeDefined()
    expect({ width: value(line!, 'width'), background: value(line!, 'background'), opacity: value(line!, 'opacity') })
      .toEqual({ width: '3px', background: 'var(--accent)', opacity: '0' })
    expect(shown, 'no rule shows the line under the pointer').toBeDefined()
    expect(shown!.decls.map((d) => `${d.prop}: ${clean(d.value)}`)).toEqual(['opacity: 0.5'])
    expect(shown!.selectors.filter((s) => !s.endsWith('::after'))).toEqual([])
  })

  it('finds the handles (the scan itself works)', () => {
    expect(handles).toEqual(expect.arrayContaining(['session-resize-handle', 'side-bar-pane-resize', 'org-pane-handle', 'sheet-width-edge']))
    expect(inFamily.length).toBeGreaterThanOrEqual(14)
  })

  it.each(inFamily)('.%s draws the seam\'s line', (h) => {
    expect(line?.selectors ?? [], `.${h} carries a sideways resize cursor: add .${h}::after to the seam's line in ${FAMILY_SHEET}, or list it in OWN_LINE with why`).toContain(`.${h}::after`)
    expect((shown?.selectors ?? []).some((s) => names(h).test(s) && /:hover/.test(s)), `.${h}:hover::after is not in the rule that shows the line`).toBe(true)
  })

  it('no other rule gives a handle in the family a fill, a strength or a width under the pointer or on its line', () => {
    const bad: string[] = []
    for (const r of rules) {
      if (r === line || r === shown) continue
      for (const s of r.selectors) {
        const h = inFamily.find((x) => names(x).test(s))
        if (!h) continue
        const lineOrState = s.endsWith('::after') || (STATE.test(s) && !s.includes('::'))
        if (!lineOrState) continue
        for (const prop of ['background', 'background-color', 'opacity', 'width']) {
          if (value(r, prop) !== undefined) bad.push(`${r.rel}: ${s} { ${prop}: ${value(r, prop)} }`)
        }
      }
    }
    expect(bad, 'The seam\'s line is the one rule in globals.css: a handle sets only --seam-line-left').toEqual([])
  })

  it.each(SEAM_NUMBERS)('.%s, a line of its own, keeps the seam\'s width and strength', (h) => {
    const mine = rules.filter((r) => r.selectors.some((s) => names(h).test(s)))
    const strengths = mine.map((r) => value(r, 'opacity')).filter((v): v is string => v !== undefined)
    expect(strengths.filter((v) => !['0', '0.5', '.5'].includes(v)), `.${h}: a strength other than half`).toEqual([])
    expect(strengths).toContain('0.5')
    const lines = mine.filter((r) => value(r, 'background') === 'var(--accent)')
    expect(lines.map((r) => value(r, 'width'))).toEqual(lines.map(() => '3px'))
    expect(lines.length).toBeGreaterThan(0)
  })

  it('the lists name only what is there', () => {
    expect([...Object.keys(OWN_LINE), ...NOT_A_HANDLE].filter((h) => !handles.includes(h)), 'no longer carries a sideways resize cursor: take it off the list').toEqual([])
  })
})
