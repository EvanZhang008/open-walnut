/**
 * A floating panel casts the overlay family's shadow: `--overlay-shadow` (standard.md, "Depth").
 *
 * 2026-12-24, the UI audit: fourteen rules for what floats over the page (a popover, a flyout, a
 * floating bar, a pill, a key hint) wrote a shadow by hand, thirteen ways, from 0 3px 14px at
 * 0.16 to 0 10px 30px at 0.16, beside the menus' and popovers' `--overlay-shadow`
 * (0 6px 20px at 0.1 with 0 1px 3px at 0.06). Written by hand they were the same black in the dark
 * theme, where a light shadow does not show; one of them had two rules of its own to repair that.
 * The token is stronger in the dark theme by itself. Two dialogs drawn without `.wn-dialog` (the
 * phone's scratchpad sheet, the vault's unlock card) joined the same day: each wrote a deep
 * shadow, three times the dialog's (tests/web/deep-shadow-guard.test.ts).
 *
 * The class: the rules named in FLOATING. Each declares `box-shadow: var(--overlay-shadow)` (a
 * 1 px ring of the edge colour may follow), and no rule for the same element, under a theme's
 * selector either, gives it another shadow. A new shadow written by hand anywhere is held by the
 * UI standard ratchet's `shadowLiteral` count, which only falls.
 *
 * What it cannot see: a floating panel not named here, and a shadow a state of the element
 * (`:hover`) or script gives it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const TOKEN = 'var(--overlay-shadow)'
const WITH_RING = 'var(--overlay-shadow), 0 0 0 1px var(--border)'

/** A selector that draws a floating panel (a rule's selector is this, or ends with it after an ancestor). */
const FLOATING = [
  '.doc-comments-list',
  '.engine-settings-about-panel',
  '.session-toc-panel',
  '.session-servers-overlay',
  '.session-servers-notice',
  '.project-start-flyout',
  '.shortcut-hint',
  '.session-jump-badge kbd',
  '.task-selection-bar',
  '.page-find .fv-search-bar',
  '.page-find.page-find-has-note',
  '[data-peek-expanded][popover]',
  '.rail-item-pill',
  '.stale-build-pill',
  '.scratchpad-sheet',
  '.pw-unlock-sheet .pw-gate-card',
]

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

/** Every `box-shadow` a rule gives one of `names`: `name | file: selectors | value`. */
export function shadowsOf(sheets: [string, string][], names: string[]): { name: string; key: string; value: string }[] {
  const out: { name: string; key: string; value: string }[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'box-shadow') continue
      const selectors = d.selectors.map((s) => s.replace(/\s+/g, ' ').trim())
      for (const name of names) {
        if (selectors.some((s) => s === name || s.endsWith(` ${name}`))) out.push({ name, key: `${rel}: ${selectors.join(', ')}`, value: clean(d.value) })
      }
    }
  }
  return out
}

describe('a floating panel casts the overlay shadow', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = shadowsOf(sheets, FLOATING)

  it('reads a rule by its selector and by an ancestor before it, and leaves other rules out', () => {
    const css = '.pop { box-shadow: var(--overlay-shadow); }\n[data-theme="dark"] .pop { box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45); }\n.pop-title, .other { box-shadow: 0 1px 2px red; }\n.bar .pop:hover { box-shadow: none; }'
    expect(shadowsOf([['a.css', css]], ['.pop'])).toEqual([
      { name: '.pop', key: 'a.css: .pop', value: 'var(--overlay-shadow)' },
      { name: '.pop', key: 'a.css: [data-theme="dark"] .pop', value: '0 6px 20px rgba(0, 0, 0, 0.45)' },
    ])
  })

  it('every floating panel named here has a shadow rule', () => {
    expect(FLOATING.filter((name) => !found.some((f) => f.name === name)), 'the rule is gone or renamed: follow it in FLOATING').toEqual([])
  })

  it('no floating panel casts a shadow of its own', () => {
    expect(found.filter((f) => f.value !== TOKEN && f.value !== WITH_RING).map((f) => `${f.key} { box-shadow: ${f.value} }`), 'A floating panel casts var(--overlay-shadow), in every theme').toEqual([])
  })
})
