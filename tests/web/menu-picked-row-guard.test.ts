/**
 * The on row of a menu is the shared Picked row (standard.md, "Choice controls": `.wn-pick-row`,
 * styles/pick-and-nav.css): its name in --accent-text at weight 500, said by ARIA alone.
 *
 * 2026-12-10 UI audit: the kebab menus drew it three ways. `.task-kebab-item-active` (the raw accent at
 * weight 400, 600 on a phone) on the session menu's view rows, the draft menu's unread row, a project's
 * Favorite and a task's Details; `.task-kebab-project-opt.active` (weight 600) on the current project and
 * the pin choices; and the shared row in the pickers. The same class also marked a keyboard cursor
 * (the topic composer's mentions) and a row whose flyout is open (Adopt, Release a worker).
 *
 * In web/src and the plugins:
 *  - no element writes an on-class of the family (`task-kebab-item-active`), whatever draws the row (a row
 *    component that adds `task-kebab-item` itself took one through its `className`);
 *  - a row of the family (`task-kebab-item`, `task-kebab-project-opt`) writes no on-class of its own, and when it says
 *    a state (aria-pressed, aria-current, aria-checked, aria-selected) it is a `wn-pick-row`;
 *  - no stylesheet draws an on state for the family, by a class or by an ARIA state of its own.
 * A row whose flyout is open, or that the arrows are on, is `data-active`: a fill, never the picked look.
 * The other menus' own on rows are counted by choice-controls-ratchet.test.ts (pressed, pick).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { classesWritten, openingTags } from './choice-controls-scan'
import { keyFiles, pluginStyles, WEB_SRC } from './ui-standard-scan'
import { scanCss, walk } from './css-scan'

const ROOT = path.join(__dirname, '..', '..')
const FAMILY = new Set(['task-kebab-item', 'task-kebab-project-opt'])
const ON = 'active|on|selected|current|checked|picked|pressed'
const ON_WORD = new RegExp(`(?:^|-)(?:${ON})$`)
const FAMILY_ON_CLASS = new RegExp(`^task-kebab-(?:item|project-opt)-(?:${ON})$`)
const STATE = /\baria-(?:pressed|current|checked|selected)\b/
const ON_RULE = new RegExp(`\\.task-kebab-(?:item|project-opt)(?:-(?:${ON})\\b|[^\\s>+~,]*\\.(?:is-)?(?:${ON})\\b)`)
/** A row of the family picked out by an ARIA state: such a rule may not paint it (the kanban menu's sets a cursor only). */
const STATE_RULE = /\.task-kebab-(?:item|project-opt)\b[^\s>+~,]*\[aria-(?:pressed|current|checked|selected)/
const PAINTS = /^(?:color|font-weight|background|background-color)$/

/** What one source's kebab rows break, as `line: why`. */
function rowBreaks(src: string): string[] {
  const out: string[] = []
  for (const t of openingTags(src)) {
    const classes = classesWritten(t.attrs)
    const line = src.slice(0, t.index).split('\n').length
    if (!classes.some((c) => FAMILY.has(c))) {
      const named = classes.filter((c) => FAMILY_ON_CLASS.test(c))
      if (named.length) out.push(`${line}: an on-class of the family (${named.join(', ')})`)
      continue
    }
    const own = classes.filter((c) => ON_WORD.test(c))
    if (own.length) out.push(`${line}: an on-class of its own (${own.join(', ')})`)
    if (STATE.test(t.attrs) && !classes.includes('wn-pick-row')) out.push(`${line}: says a state by ARIA and is not a wn-pick-row`)
  }
  return out
}

describe('the on row of a kebab menu is the shared picked row', () => {
  it('reads each shape of a row', () => {
    expect(rowBreaks('<button className={`task-kebab-item${on ? \' task-kebab-item-active\' : \'\'}`} aria-pressed={on}>')).toEqual([
      '1: an on-class of its own (task-kebab-item-active)', '1: says a state by ARIA and is not a wn-pick-row'])
    expect(rowBreaks('<button className={`task-kebab-project-opt${cur ? \' active\' : \'\'}`}>')).toEqual(['1: an on-class of its own (active)'])
    expect(rowBreaks('<button className="task-kebab-item" aria-pressed={on}>')).toEqual(['1: says a state by ARIA and is not a wn-pick-row'])
    expect(rowBreaks('<button className="task-kebab-item wn-pick-row" aria-pressed={on}>')).toEqual([])
    expect(rowBreaks('<button className="task-kebab-project-opt wn-pick-row" aria-current={cur ? \'true\' : undefined}>')).toEqual([])
    // A plain row, a row that opens its sub-rows, and the family's other parts are not a state.
    expect(rowBreaks('<button className="task-kebab-item task-kebab-date-toggle" aria-expanded={open}>')).toEqual([])
    expect(rowBreaks('<span className="task-kebab-item-note">')).toEqual([])
    expect(rowBreaks('<button className={active ? "tab" : ""} aria-pressed={active}>')).toEqual([])
    // A row component that adds the family's class itself: the on-class handed to it is still read.
    expect(rowBreaks('<Item icon={x} className={open ? \'task-kebab-item-active\' : undefined}>')).toEqual(['1: an on-class of the family (task-kebab-item-active)'])
  })

  it('no row of the family draws its own on state', () => {
    const files = keyFiles(['.tsx'])
    expect(files.length).toBeGreaterThan(400)
    const bad = files.flatMap((f) => rowBreaks(fs.readFileSync(f, 'utf8')).map((b) => `${path.relative(ROOT, f)}:${b}`))
    expect(bad, 'A kebab row with an on state: give it `wn-pick-row` and say the state by ARIA alone (aria-pressed for an on/off row, aria-current for the current value; a keyboard cursor or an open flyout is data-active)').toEqual([])
  })

  it('no stylesheet draws an on state for the family', () => {
    expect(ON_RULE.test('.task-kebab-item-active')).toBe(true)
    expect(ON_RULE.test('.task-kebab-project-opt.active')).toBe(true)
    expect(ON_RULE.test('.phone-session-row.task-kebab-item-active')).toBe(true)
    expect(ON_RULE.test('.task-kebab-item:hover')).toBe(false)
    expect(ON_RULE.test('.task-kebab-item-unavailable')).toBe(false)
    expect(STATE_RULE.test(".kanban-menu .task-kebab-item[aria-checked='true']")).toBe(true)
    expect(STATE_RULE.test(".task-kebab-item.wn-pick-row[data-active='true']")).toBe(false)
    const bad: string[] = []
    const sheets: Array<[string, string]> = [...walk(WEB_SRC, ['.css']).map((f): [string, string] => [path.relative(ROOT, f), fs.readFileSync(f, 'utf8')]), ...pluginStyles()]
    expect(sheets.length).toBeGreaterThan(200)
    for (const [rel, text] of sheets) {
      for (const d of scanCss(rel, text)) for (const sel of d.selectors) {
        if (ON_RULE.test(sel)) bad.push(`${rel}: ${sel}`)
        // A rule for the rows that are NOT in a state (`:not([aria-checked="true"])`: an off row's look) draws no on state.
        else if (STATE_RULE.test(sel.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')) && PAINTS.test(d.prop)) bad.push(`${rel}: ${sel} { ${d.prop} }`)
      }
    }
    expect([...new Set(bad)], 'The on row is drawn by .wn-pick-row (styles/pick-and-nav.css) alone').toEqual([])
  })
})
