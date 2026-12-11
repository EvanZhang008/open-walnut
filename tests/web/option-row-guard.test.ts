/**
 * The current value among a picker's options is the shared Picked row (standard.md, "Choice
 * controls": `.wn-pick-row`, styles/pick-and-nav.css): its name in --accent-text at weight 500, said by
 * ARIA alone, with no fill, no weight and no check mark of its own.
 *
 * 2026-12-11 UI audit: seven pickers drew it themselves. The event form's calendar list (a tint and
 * weight 600, and a solid accent fill with white words under the pointer), the phone's status sheet
 * (a grey fill and weight 600), the notes' block format menu (weight 600) and chat switcher (weight
 * 400), the mail rules' pickers (the accent tint), the question menu of a session's path bar (the
 * accent tint) and the quick bar's current person (a check drawn by the stylesheet after the name).
 *
 * In web/src and the plugins:
 *  - an element that is an option of a picker (role option, menuitemradio or menuitemcheckbox) and says
 *    its state (aria-selected, aria-checked) is a `wn-pick-row`, or its class is named below with why
 *    its state is not a current value;
 *  - such an element writes no on-class of its own (`active`, `is-current`, `x-selected`), but the
 *    ones named below, each a cursor or a browsed path, never the pick;
 *  - no stylesheet draws a check on a row that names an on state.
 * The kebab menus' rows have their own guard (menu-picked-row-guard.test.ts).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { classesWritten, openingTags } from './choice-controls-scan'
import { keyFiles, pluginStyles, WEB_SRC } from './ui-standard-scan'
import { scanCss, walk } from './css-scan'
import { namesOnState } from './on-words-guard.test'

const ROOT = path.join(__dirname, '..', '..')
const ROLE = /\brole=["'](?:option|menuitemradio|menuitemcheckbox)["']/
/** A state the element can be in; the literal `{false}` is a row that is never the pick. */
const STATE = /\baria-(?:selected|checked)=(?!\{false\})/
const ON_WORD = /(?:^|-)(?:active|on|selected|current|checked|picked|pressed)$/

/** Option rows whose ARIA state is not a current value, each with why. */
const NOT_A_PICK: Record<string, string> = {
  'chat-plus-menu-toggle': 'an on/off row of the plus menu: it holds a switch, which shows the state',
  'cal-cals-row': 'a calendar shown or hidden: it holds a checkbox, which shows the state',
  'trigger-picker-option': 'a suggestion of a combobox: aria-selected is the row the arrows are on',
  'org-channel': 'the open conversation of the Org list: a list selection (list-highlight-guard.test.ts)',
  'pw-row': "the open item of the vault's list: a list selection",
}
/** A wrapper that only carries the role: the row inside it is the `wn-pick-row`. */
const WRAPPER_OF: Record<string, string> = {
  'web/src/components/tasks/AdoptWorkerFlyout.tsx': 'adopt-worker-row wn-pick-row',
  'web/src/components/tasks/ReleaseWorkerFlyout.tsx': 'adopt-worker-row wn-pick-row',
}
/** On-classes a picked row may still write: a cursor or a browsed path, drawn as a fill, never as the pick. */
const OWN_OK: Record<string, string> = {
  'draft-v6-wm-row:is-active': 'the row the pointer or the arrows are on in the Where menu',
  'draft-v6-wc-item:is-on': 'a folder on the path being browsed in the folder columns',
  'org-channel:is-selected': 'the open conversation of the Org list',
  'pw-row:on': "the open item of the vault's list",
}

/** What one source's option rows break, as `line: why`. */
export function optionRowBreaks(src: string, rel = ''): string[] {
  const out: string[] = []
  for (const t of openingTags(src)) {
    if (!/^[a-z]/.test(t.tag) || !ROLE.test(t.attrs) || !STATE.test(t.attrs)) continue
    const line = src.slice(0, t.index).split('\n').length
    const classes = classesWritten(t.attrs)
    // A class list built from a nested template is not read whole: the words of the attribute are.
    const has = (c: string) => classes.includes(c) || new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(t.attrs)
    const own = classes.filter((c) => ON_WORD.test(c))
      .filter((c) => !Object.keys(OWN_OK).some((k) => { const [row, on] = k.split(':'); return on === c && has(row) }))
    if (own.length) out.push(`${line}: an on-class of its own (${own.join(', ')})`)
    if (has('wn-pick-row') || Object.keys(NOT_A_PICK).some(has)) continue
    if (!classes.length && WRAPPER_OF[rel] && src.includes(WRAPPER_OF[rel])) continue
    out.push(`${line}: says a state by ARIA and is not a wn-pick-row`)
  }
  return out
}

/** `file:line selector` of every rule that draws the check on a row that names an on state. */
export function checksOnAnOnRow(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!/^(?:-webkit-)?mask(?:-image)?$/.test(d.prop) || !d.value.includes('--wn-draw-check')) continue
      const on = d.selectors.filter((s) => /::?(?:before|after)\b/.test(s) && namesOnState(s))
      if (on.length) out.push(`${rel}:${d.line} ${on.join(', ')}`)
    }
  }
  return [...new Set(out)]
}

describe("a picker's current value is the shared picked row", () => {
  it('reads each shape of an option', () => {
    expect(optionRowBreaks('<button role="option" aria-selected={c.id === value} className="cal-cal-option">')).toEqual(['1: says a state by ARIA and is not a wn-pick-row'])
    expect(optionRowBreaks('<button role="menuitemradio" aria-checked={on} className={`fmt-item${on ? \' active\' : \'\'}`}>')).toEqual([
      '1: an on-class of its own (active)', '1: says a state by ARIA and is not a wn-pick-row'])
    expect(optionRowBreaks('<div role="option" aria-selected={cur} className={`sheet-option wn-pick-row${cur ? \' is-current\' : \'\'}`}>')).toEqual(['1: an on-class of its own (is-current)'])
    expect(optionRowBreaks('<button role="option" aria-selected={c.id === value} className="cal-cal-option wn-pick-row">')).toEqual([])
    // A row that is never the pick, a row with no state, a shared component and a plain button are not read.
    expect(optionRowBreaks('<button role="option" aria-selected={false} className="topic-candidate">')).toEqual([])
    expect(optionRowBreaks('<button role="menuitem" className="menu-row">')).toEqual([])
    expect(optionRowBreaks('<Chip role="menuitemradio" pressed={on} className="pill">')).toEqual([])
    expect(optionRowBreaks('<button aria-pressed={on} className={on ? "tab active" : "tab"}>')).toEqual([])
    // The cursor of a picked row is a fill of its own, named above.
    expect(optionRowBreaks('<div role="option" aria-selected={cur} className={`draft-v6-wm-row wn-pick-row${at ? \' is-active\' : \'\'}`}>')).toEqual([])
    // A row that holds a switch shows its state there.
    expect(optionRowBreaks('<button role="menuitemcheckbox" aria-checked={on} className="chat-plus-menu-item chat-plus-menu-toggle">')).toEqual([])
  })

  it('no option of a picker draws its own on state', () => {
    const files = keyFiles(['.tsx'])
    expect(files.length).toBeGreaterThan(400)
    const bad = files.flatMap((f) => {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      return optionRowBreaks(fs.readFileSync(f, 'utf8'), rel).map((b) => `${rel}:${b}`)
    })
    expect(bad, 'An option with a state: give it `wn-pick-row` and say the state by ARIA alone (aria-selected, aria-checked; in a browse list the current value is aria-current). A cursor is data-active.').toEqual([])
  })

  it('every row named as an exception is still written', () => {
    const all = keyFiles(['.tsx']).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    for (const c of [...Object.keys(NOT_A_PICK), ...Object.keys(OWN_OK).map((k) => k.split(':')[0])]) expect(all, c).toContain(c)
    for (const [rel, row] of Object.entries(WRAPPER_OF)) expect(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel).toContain(row)
  })

  it('finds a check drawn on a current row and passes a check that marks a finished step', () => {
    const mask = '-webkit-mask: var(--wn-draw-check) center / contain no-repeat; mask: var(--wn-draw-check) center / contain no-repeat;'
    expect(checksOnAnOnRow([['a.css', `.person-current .person-name::after { content: ''; ${mask} }`]])).toEqual(['a.css:1 .person-current .person-name::after'])
    expect(checksOnAnOnRow([['a.css', `.row[aria-selected='true']::before { ${mask} }`]])).toEqual(["a.css:1 .row[aria-selected='true']::before"])
    expect(checksOnAnOnRow([['a.css', `.unsub-done::before { ${mask} }\n.pill-mark[data-i='check']::before { ${mask} }`]])).toEqual([])
  })

  it('no stylesheet draws a check on a row that names an on state', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
    ]
    expect(checksOnAnOnRow(sheets), 'the current row is coloured (wn-pick-row, aria-current in a browse list), never given a check').toEqual([])
  })
})
