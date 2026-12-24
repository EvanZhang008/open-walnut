/**
 * A handle that resizes two panes one above the other answers the pointer one way (standard.md, "A
 * seam between two panes").
 *
 * 2026-12-24, the UI audit, measured on every such handle. Six are a bar with a grip, and under the
 * pointer each did something else: a tinted bar, a blue hairline and a blue grip (a tier of the task
 * panel), a bar filled at 30 % of the accent with a grey grip (the list and detail splitters, in
 * the same panel), a tinted bar with a blue grip (the notes), a blue grip at 80 % (the calendar's
 * all-day rows), nothing (the inbox's thread bar). The reader's divider, which its own sheet
 * (`reader-split.css`) records as a design the user picked on 2026-11-16, is one step darker under
 * the pointer and the accent while dragged, which is also what the standard says of the accent: a
 * state's, never the pointer's. Two more have no grip and drew a 6 px band at 30 % and a 2 px line at full
 * strength, where the seams side by side draw 3 px at half strength.
 *
 * So: a bar with a grip turns its grip `--fg-secondary` under the pointer and `--accent` while
 * dragged, by the two rules in `globals.css`, and gets no fill; a seam with no grip draws the
 * seam's line lying down, by the rule beside the sideways one. A handle is found by its cursor
 * (`row-resize` or `ns-resize` on an element), and a bar with a grip by an `::after` that has a
 * width and a height.
 *
 * At rest the six grips were five looks (measured the same day): 32 by 4 px at 0.55 (a tier), 32 by
 * 3 px at 0.3 (the two splitters), 40 by 3 px of `--border-strong` at 0.6 (the notes), 28 by 2 px at
 * 0.3 (the calendar), 32 by 3 px of `--border-strong` (the inbox). Now one rule in `globals.css`
 * draws every grip at rest, 32 by 3 px of `--fg-muted` at 0.3, and a bar's own rule only places it.
 *
 * What it cannot see: a handle with no resize cursor, and whether a component marks its bar while
 * dragged (`.dragging`) or leaves it to `:active`.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const FAMILY_SHEET = 'styles/globals.css'
const SEAM_TOP = 'var(--seam-line-top, -1px)'

/** An up and down handle with an answer of its own, and why. */
const OWN: Record<string, string> = {
  'session-reader-divider': 'the reader\'s divider, a band its sheet records as the user\'s pick (2026-11-16): the band too is one step darker under the pointer and tinted while dragged; its grip takes the same two colours',
  'cal-chip-resize-handle': 'an event\'s bottom edge: it draws nothing, the event itself stretches',
  'dialog-resize-edge--n': 'a dialog\'s own edge: 2 px, at the strength of the outline it draws while dragged',
  'dialog-resize-edge--s': 'a dialog\'s own edge: 2 px, at the strength of the outline it draws while dragged',
  'tree-sibling-divider': 'the tree\'s divider between siblings: not moved yet',
}
/** A class that carries the cursor while something is dragged: a state of a view, not a handle. */
const NOT_A_HANDLE = ['is-dragging', 'diff-gutter', 'diff-code', 'is-reader-stack']

const STATE = /:hover|:active|:focus-visible|\.dragging|\.resizing|\.is-resizing|\.active|\.is-dragging/
const names = (cls: string) => new RegExp(`\\.${cls}(?![\\w-])`)
const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

interface Rule { rel: string; line: number; selectors: string[]; decls: Decl[] }

function allRules(): Rule[] {
  const out: Rule[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
      const key = `${d.atRules.join('|')}|${d.selectors.join(', ')}`
      byRule.set(key, [...(byRule.get(key) ?? []), d])
    }
    for (const decls of byRule.values()) out.push({ rel, line: decls[0]!.line, selectors: decls[0]!.selectors.map((s) => s.trim()), decls })
  }
  return out
}
const value = (r: Rule, prop: string) => { const d = r.decls.filter((x) => x.prop === prop).pop(); return d ? clean(d.value) : undefined }
const look = (r: Rule | undefined) => (r ? r.decls.map((d) => `${d.prop}: ${clean(d.value)}`) : [])

function upDownHandles(rules: Rule[]): string[] {
  const out = new Set<string>()
  for (const r of rules) {
    if (!/^(row|ns)-resize$/.test(value(r, 'cursor') ?? '')) continue
    for (const s of r.selectors) {
      if (s.includes('::')) continue
      const last = s.split(/\s*[>+~]\s*|\s+/).pop() ?? ''
      const cls = last.match(/\.[\w-]+/g)?.pop()?.slice(1)
      if (cls) out.add(cls)
    }
  }
  return [...out].sort()
}

describe('a handle that resizes two panes one above the other answers the pointer one way', () => {
  const rules = allRules()
  const handles = upDownHandles(rules).filter((h) => !(h in OWN) && !NOT_A_HANDLE.includes(h))
  const hasGrip = (h: string) => rules.some((r) => r.selectors.some((s) => s.endsWith(`.${h}::after`)) && value(r, 'width') !== undefined && value(r, 'height') !== undefined)
  const gripBars = handles.filter(hasGrip)
  const seams = handles.filter((h) => !hasGrip(h))
  const under = rules.find((r) => r.rel === FAMILY_SHEET && r.selectors.includes('.todo-tier-resize-handle:hover::after'))
  const dragged = rules.find((r) => r.rel === FAMILY_SHEET && r.selectors.includes('.todo-tier-resize-handle.dragging::after'))
  const line = rules.find((r) => r.rel === FAMILY_SHEET && value(r, 'top') === SEAM_TOP)
  const shown = rules.find((r) => r.rel === FAMILY_SHEET && r.selectors.includes('.dock-resize-handle:hover::after'))
  const family = [under, dragged, line, shown]

  it('finds the handles (the scan itself works)', () => {
    expect(gripBars).toEqual(expect.arrayContaining(['todo-tier-resize-handle', 'todo-detail-splitter', 'cal-allday-resize-handle', 'hib-thread-bar']))
    expect(seams).toEqual(expect.arrayContaining(['dock-resize-handle', 'session-terminal-dock-resize']))
  })

  it('a grip is one step darker under the pointer and the accent while dragged', () => {
    expect(look(under)).toEqual(['background: var(--fg-secondary)', 'opacity: 1'])
    expect(look(dragged)).toEqual(['background: var(--accent)', 'opacity: 1'])
    // Both rules weigh the same, so the dragged one stands after the pointer's.
    expect(dragged!.line).toBeGreaterThan(under!.line)
    expect([...under!.selectors, ...dragged!.selectors].filter((s) => !s.endsWith('::after'))).toEqual([])
  })

  const REST = ['width: 32px', 'height: 3px', 'border-radius: 2px', 'background: var(--fg-muted)', 'opacity: 0.3', 'transition: background 0.15s, opacity 0.15s']
  const rest = rules.find((r) => r.rel === FAMILY_SHEET && r.selectors.includes('.todo-tier-resize-handle::after') && value(r, 'width') !== undefined)

  it('a grip at rest is one bar: 32 by 3 px of --fg-muted at 0.3', () => {
    expect(look(rest)).toEqual(REST)
    // The pointer's and the dragged rules stand after it.
    expect(rest!.line).toBeLessThan(under!.line)
  })

  it.each(gripBars)('.%s draws the one grip at rest and nothing of its own', (h) => {
    expect(rest?.selectors ?? [], `.${h}::after has a size of its own: add it to the rule that draws a grip at rest (${FAMILY_SHEET}) and leave its own rule to place it`).toContain(`.${h}::after`)
    const drawn: string[] = []
    for (const r of rules) {
      if (r === rest || !r.selectors.some((s) => s.endsWith(`.${h}::after`) && !STATE.test(s))) continue
      for (const prop of ['width', 'height', 'border-radius', 'background', 'background-color', 'opacity']) {
        if (value(r, prop) !== undefined) drawn.push(`${r.rel}: .${h}::after { ${prop}: ${value(r, prop)} }`)
      }
    }
    expect(drawn, 'a bar\'s own rule only places its grip').toEqual([])
  })

  it.each(gripBars)('.%s, a bar with a grip, is in both rules', (h) => {
    expect((under?.selectors ?? []).some((s) => names(h).test(s) && s.includes(':hover')), `.${h}:hover::after is not in the rule that darkens a grip under the pointer (${FAMILY_SHEET})`).toBe(true)
    expect((dragged?.selectors ?? []).some((s) => names(h).test(s)), `.${h} is not in the rule that turns a dragged grip accent (${FAMILY_SHEET})`).toBe(true)
  })

  it('the seam\'s line lying down is 3 px of the accent, not drawn at rest, at half strength under the pointer', () => {
    expect(line, `no rule in ${FAMILY_SHEET} places a line at ${SEAM_TOP}`).toBeDefined()
    expect({ height: value(line!, 'height'), background: value(line!, 'background'), opacity: value(line!, 'opacity') })
      .toEqual({ height: '3px', background: 'var(--accent)', opacity: '0' })
    expect(look(shown)).toEqual(['opacity: 0.5'])
  })

  it.each(seams)('.%s, a seam with no grip, draws the seam\'s line', (h) => {
    expect(line?.selectors ?? [], `.${h} carries an up and down resize cursor and has no grip: add .${h}::after to the seam's line lying down in ${FAMILY_SHEET}, give it a grip, or list it in OWN with why`).toContain(`.${h}::after`)
    expect((shown?.selectors ?? []).some((s) => names(h).test(s) && s.includes(':hover'))).toBe(true)
  })

  it('no other rule gives one of these handles a fill or a strength under the pointer or while dragged', () => {
    const bad: string[] = []
    for (const r of rules) {
      if (family.includes(r)) continue
      for (const s of r.selectors) {
        if (!STATE.test(s) || !handles.some((h) => names(h).test(s))) continue
        for (const prop of ['background', 'background-color', 'background-image', 'opacity']) {
          if (value(r, prop) !== undefined) bad.push(`${r.rel}: ${s} { ${prop}: ${value(r, prop)} }`)
        }
      }
    }
    expect(bad, 'A grip bar and a seam answer the pointer by the rules in globals.css alone').toEqual([])
  })

  it('the lists name only what is there', () => {
    const all = upDownHandles(rules)
    expect([...Object.keys(OWN), ...NOT_A_HANDLE].filter((h) => !all.includes(h)), 'no longer carries an up and down resize cursor: take it off the list').toEqual([])
  })
})
