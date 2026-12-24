/**
 * A sheet laid over the whole page casts the one deep shadow, `--sheet-shadow-full`
 * (overlay-family.css; standard.md, "Depth"). A dialog is no such sheet: it casts
 * `--overlay-shadow`, as `.wn-dialog` does.
 *
 * 2026-12-24, the UI audit, measured in the page: six rules wrote five deep shadows by hand, 40 to
 * 80 px wide, 20% to 40% strong. Three were sheets over the whole page (a pane gone full screen,
 * the file view gone full screen, Home's board sheet); two were dialogs drawn without `.wn-dialog`
 * (the phone's scratchpad sheet, the vault's unlock card), whose shadow was three times the
 * dialog's; one (the terminal's modal) was never drawn, the dialog's shadow winning over it.
 *
 * The class, by its shape: a `box-shadow` layer that is not inset and 40 px wide or more. No rule
 * writes one by hand: a full page sheet reads the token, anything smaller is a floating panel or a
 * dialog (tests/web/floating-shadow-guard.test.ts) or a pane at an edge
 * (tests/web/side-sheet-shadow-guard.test.ts). A rule with a deep shadow of its own is in OWN
 * with why.
 *
 * What it cannot see: a shadow drawn with `filter: drop-shadow()` and one set from script.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const TOKEN = 'var(--sheet-shadow-full)'
const HOME = 'styles/overlay-family.css'

/** `file: selectors` of a rule whose deep shadow is its own, and why. */
const OWN: Record<string, string> = {
  'styles/thread-card.css: [data-theme="dark"] .thread-card': 'the thread card over a dark page: a ring and a deeper lift, where a light shadow does not show',
  'styles/thread-card.css: :root:not([data-theme]) .thread-card': 'the same card when the system picks the dark theme',
}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

const layers = (value: string) => clean(value).split(/,(?![^(]*\))/).map((l) => l.trim())

/** A layer `x y blur ...` that is no inset and 40 px wide or more (its third length: a spread is the fourth). */
export function isDeep(value: string): boolean {
  return layers(value).some((l) => {
    if (/^inset\b/.test(l) || /\binset$/.test(l)) return false
    // The colour's own numbers are out of the way: the first run of lengths is x, y and the blur.
    const m = /(?:^|\s)-?[\d.]+(?:px)? -?[\d.]+(?:px)? ([\d.]+)(?:px)?(?=\s|$)/.exec(l.replace(/\([^)]*\)/g, ''))
    return !!m && parseFloat(m[1]!) >= 40
  })
}

/** `file: selectors { box-shadow }` of every rule that writes a deep shadow by hand. */
export function ownDeepShadows(sheets: [string, string][]): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'box-shadow' || !isDeep(d.value)) continue
      out.push({ key: `${rel}: ${d.selectors.map((s) => s.replace(/\s+/g, ' ').trim()).join(', ')}`, value: clean(d.value) })
    }
  }
  return out
}

describe('a sheet laid over the whole page casts one shadow', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = ownDeepShadows(sheets)

  it('reads a layer 40 px wide or more, and leaves a lift, a ring, an inset and a token out', () => {
    expect(isDeep('0 24px 80px rgba(0, 0, 0, 0.3)')).toBe(true)
    expect(isDeep('0 16px 60px #0003')).toBe(true)
    expect(isDeep('0 16px 64px rgb(0 0 0 / 28%)')).toBe(true)
    expect(isDeep('0 0 0 1px rgba(0, 0, 0, 0.5), 0 16px 40px rgba(0, 0, 0, 0.6)')).toBe(true)
    expect(isDeep('0 6px 20px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.06)')).toBe(false)
    expect(isDeep('0 14px 36px rgba(0, 0, 0, 0.16)')).toBe(false)
    expect(isDeep('0 0 0 400px var(--bg)')).toBe(false)
    expect(isDeep('rgba(0, 0, 0, 0.4) 0 20px 60px')).toBe(true)
    expect(isDeep('0 2px 6px rgba(40, 60, 80, 0.5)')).toBe(false)
    expect(isDeep('inset 0 0 60px red')).toBe(false)
    expect(isDeep('var(--sheet-shadow-full)')).toBe(false)
    expect(ownDeepShadows([['a.css', '.sheet { box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4); }\n.menu { box-shadow: var(--overlay-shadow); }']])).toEqual([{ key: 'a.css: .sheet', value: '0 20px 60px rgba(0, 0, 0, 0.4)' }])
  })

  it('no rule writes a deep shadow by hand, but the listed ones', () => {
    expect(found.filter((f) => !OWN[f.key]).map((f) => `${f.key} { box-shadow: ${f.value} }`), `a sheet over the whole page casts ${TOKEN}; a dialog casts var(--overlay-shadow)`).toEqual([])
    expect(Object.keys(OWN).filter((key) => !found.some((f) => f.key === key)), 'listed, and gone from the sheets').toEqual([])
  })

  it('the token is one deep layer, defined once, and the full screen sheets cast it', () => {
    const home = fs.readFileSync(path.join(WEB_SRC, HOME), 'utf8')
    const defs = [...home.matchAll(/--sheet-shadow-full:\s*([^;]+);/g)].map((m) => clean(m[1]!))
    expect(defs.length, 'one value in both themes').toBe(1)
    expect(isDeep(defs[0]!) && layers(defs[0]!).length === 1, `one deep layer: ${defs[0]}`).toBe(true)
    const casts = sheets.flatMap(([rel, text]) => scanCss(rel, text).filter((d) => d.prop === 'box-shadow' && clean(d.value) === TOKEN).flatMap((d) => d.selectors.map((s) => s.replace(/\s+/g, ' ').trim())))
    for (const sheet of ['.open-walnut-fullscreen', 'html .file-content-view.fv-fullscreen', '.home-board-sheet.open-walnut-fullscreen']) expect(casts, sheet).toContain(sheet)
  })
})
