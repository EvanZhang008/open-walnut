/**
 * The words of what is on (the selected row, the current page, a pressed key, a picked option) read
 * in `--accent-text`, never in `--accent` as it comes (standard.md, "Choice controls": every on look
 * is `--accent-text`; "Tokens": `--accent-text` is the accent's text-safe twin, 5.4:1 where the fill
 * colour reads 3.7:1 to 4.0:1).
 *
 * 2026-12-11 UI audit: 23 on states drew their words in the raw accent, so "selected" had two blues:
 * the mailbox the list shows, a picked calendar, the open file of a tree, the Tasks page's sort and
 * completed toggles, a picked answer, beside every tab, chip, nav item and picked row in the darker
 * one.
 *
 * The class: a stylesheet rule whose selector names an on state (`.active`, `.selected`, `.current`,
 * `.is-on`, a class ending in one of those words, `aria-selected`, `aria-pressed`, `aria-checked`,
 * `aria-current`, `data-active`) and sets `color: var(--accent)`. A new one fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'
import { WEB_SRC, pluginStyles } from './ui-standard-scan'

/** A selector that names an on state, on its subject or on an ancestor of it. */
const ON = /\.(?:[\w-]+-)?(?:active|selected|current|on|picked|checked|pressed|chosen)(?![-\w])|\[aria-(?:selected|pressed|checked|current)(?:=['"]?(?:true|page)['"]?)?\]|\[data-(?:active|on|selected|current|picked)(?:=['"]?true['"]?)?\]/

export const namesOnState = (selector: string) => ON.test(selector)
const rawAccentWords = (d: Decl) => d.prop === 'color' && /^var\(--accent\)(?:\s*!important)?$/.test(d.value.trim())

/** `file:line selector` of every on-state rule whose words are the raw accent. */
export function onWordsInRawAccent(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (rawAccentWords(d) && d.selectors.some(namesOnState)) out.push(`${rel}:${d.line} ${d.selectors.join(', ')}`)
    }
  }
  return out
}

describe('the words of what is on read in --accent-text', () => {
  it('tells an on state from a name that only contains the word', () => {
    for (const s of ['.mail-mailbox.active', '.tree-item.selected .tree-name', '.qp-option-selected', '.x.is-on', ".tab[aria-selected='true']", '.nav[aria-current="page"]', '.row[data-active]'])
      expect(namesOnState(s), s).toBe(true)
    for (const s of ['.active-sessions-count', '.selected-count', '.onboarding-title', '.button', '.current-time-line', '.pressed-keys-hint'])
      expect(namesOnState(s), s).toBe(false)
  })

  it('finds an on-state rule in the raw accent and passes the text-safe one', () => {
    expect(onWordsInRawAccent([['a.css', '.row.active { color: var(--accent); }']])).toEqual(['a.css:1 .row.active'])
    expect(onWordsInRawAccent([['a.css', '.row.active { color: var(--accent-text); }\n.link { color: var(--accent); }']])).toEqual([])
  })

  it('no stylesheet draws the words of an on state in the raw accent', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
    ]
    expect(onWordsInRawAccent(sheets), 'write `color: var(--accent-text)`: the on look of every tab, chip, nav item and picked row').toEqual([])
  })
})
