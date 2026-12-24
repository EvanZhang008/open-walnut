/**
 * A pane laid over the page from one of its sides casts one shadow, toward the page it covers:
 * `--sheet-shadow-left`, `--sheet-shadow-right` or `--sheet-shadow-up` (overlay-family.css;
 * standard.md, "Depth").
 *
 * 2026-12-24, the UI audit, measured in the page: ten rules for a drawer, a side sheet or a bottom
 * sheet (Home's side column in a narrow window, the Org page's side strip, the Ask Walnut drawer,
 * a topic's Members sheet, the model picker's rail, the file history's drawer and its side panel,
 * the phone's calendar rail and its confirm sheet) wrote that shadow by hand, six ways: 8 or 10 px
 * off, 24, 28, 32 or 36 px wide, 10%, 12%, 14% or 18% strong.
 *
 * The class, by its shape: a `box-shadow` layer that is not inset, 16 px wide or more, and falls
 * to one side (an offset to the left or the right with none down, or an offset up). Its value is
 * one of the three tokens, or the rule is in OWN with why. The three tokens are one size and one
 * strength, turned three ways.
 *
 * What it cannot see: a pane whose shadow falls down or evenly (those are the floating panel's and
 * the dialog's), a shadow drawn with `filter: drop-shadow()`, and one set from script.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const TOKENS = ['var(--sheet-shadow-left)', 'var(--sheet-shadow-right)', 'var(--sheet-shadow-up)']
const HOME = 'styles/overlay-family.css'

/** `file: selectors` of a rule whose shadow falls to one side and is its own, and why. */
const OWN: Record<string, string> = {}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()
const px = (v: string) => (v === '0' ? 0 : parseFloat(v))

/** A layer `x y blur ...` that is no inset, 16 px wide or more, and falls left, right or up. */
export function fallsToOneSide(value: string): boolean {
  return clean(value).split(/,(?![^(]*\))/).some((layer) => {
    const l = layer.trim()
    if (/^inset\b/.test(l) || /\binset$/.test(l)) return false
    const m = /(?:^|\s)(-?[\d.]+(?:px)?) (-?[\d.]+(?:px)?) ([\d.]+)px\b/.exec(l)
    if (!m) return false
    const [x, y, blur] = [px(m[1]!), px(m[2]!), parseFloat(m[3]!)]
    return blur >= 16 && ((x !== 0 && y === 0) || (x === 0 && y < 0))
  })
}

/** `file: selectors { box-shadow }` of every rule that writes such a shadow by hand. */
export function ownSideShadows(sheets: [string, string][]): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'box-shadow' || !fallsToOneSide(d.value)) continue
      out.push({ key: `${rel}: ${d.selectors.map((s) => s.replace(/\s+/g, ' ').trim()).join(', ')}`, value: clean(d.value) })
    }
  }
  return out
}

describe('a pane laid over the page from a side casts one shadow', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = ownSideShadows(sheets)

  it('reads a shadow that falls left, right or up, and leaves a lift, a ring and a line out', () => {
    expect(fallsToOneSide('-10px 0 28px rgba(0, 0, 0, 0.14)')).toBe(true)
    expect(fallsToOneSide('8px 0 24px rgba(0, 0, 0, 0.18)')).toBe(true)
    expect(fallsToOneSide('0 -8px 32px rgb(0 0 0 / 18%)')).toBe(true)
    expect(fallsToOneSide('0 6px 20px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.06)')).toBe(false)
    expect(fallsToOneSide('0 -2px 10px rgba(0, 0, 0, 0.12)')).toBe(false)
    expect(fallsToOneSide('400px 0 0 var(--bg)')).toBe(false)
    expect(fallsToOneSide('inset 8px 0 24px red')).toBe(false)
    expect(fallsToOneSide('var(--sheet-shadow-left)')).toBe(false)
    expect(ownSideShadows([['a.css', '.drawer { box-shadow: 8px 0 28px rgba(0, 0, 0, 0.18); }\n.menu { box-shadow: var(--overlay-shadow); }']])).toEqual([{ key: 'a.css: .drawer', value: '8px 0 28px rgba(0, 0, 0, 0.18)' }])
  })

  it('no rule writes a side shadow by hand, but the listed ones', () => {
    expect(found.filter((f) => !OWN[f.key]).map((f) => `${f.key} { box-shadow: ${f.value} }`), `a pane at an edge casts ${TOKENS.join(', ')}`).toEqual([])
    expect(Object.keys(OWN).filter((key) => !found.some((f) => f.key === key)), 'listed, and gone from the sheets').toEqual([])
  })

  it('the three tokens are one size and strength, turned three ways, and each is used', () => {
    const home = fs.readFileSync(path.join(WEB_SRC, HOME), 'utf8')
    const value = (name: string) => clean(new RegExp(`${name}:\\s*([^;]+);`).exec(home)?.[1] ?? '')
    const left = value('--sheet-shadow-left')
    const m = /^-(\d+)px 0 (\d+px .+)$/.exec(left)
    expect(m, `--sheet-shadow-left reads "-<n>px 0 <blur> <colour>": ${left}`).toBeTruthy()
    expect(value('--sheet-shadow-right')).toBe(`${m![1]}px 0 ${m![2]}`)
    expect(value('--sheet-shadow-up')).toBe(`0 -${m![1]}px ${m![2]}`)
    const all = sheets.map(([, text]) => text).join('\n')
    expect(TOKENS.filter((t) => !all.includes(`box-shadow: ${t}`)), 'a token no rule casts').toEqual([])
  })
})
