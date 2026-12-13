/**
 * A mic inside a field is a circle: as wide as it is tall (standard.md, the input box: "the mic,
 * send and clear keys are circles"; input-box.css `--input-key-radius: 50%`).
 *
 * 2026-12-13, a sweep of every control's shape on real data: the small mic was 26 x 22 px in a
 * compact field (Home's inline add, the Tasks page's filter) and in Settings' fields. A field
 * gives its mic a `min-width` and a `height`; the small mic's own side padding (6 px each side of
 * a 14 px icon) was wider than the smaller keys, so the key grew sideways and its 50 % corner drew
 * an oval. In a session note's heading the mic was 24 px wide and 34 px tall: the mic is a `.btn`,
 * whose 34 px `min-height` beat the 22 px `height` written for it.
 *
 * The class, read from the stylesheets:
 *  - the mic's own rule takes the button family's floor off (`min-height: 0`), so the `height` a
 *    field writes is the height it gets;
 *  - a rule that sizes `.mic-btn` at rest gives it one size: its `height` and its `min-width` and
 *    `width` are the same value;
 *  - the icon and the side padding fit that size: the rule's own padding when it sets one, else
 *    the small mic's (`.mic-btn-sm`), around the small mic's icon. A size written as one of the
 *    input box's tokens is read from input-box.css.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC, lastCompoundClasses } from './ui-standard-scan'

const px = (v: string | undefined) => { const m = /^(-?[\d.]+)px$/.exec((v ?? '').replace(/\s*!important$/, '').trim()); return m ? Number(m[1]) : undefined }
/** The left and right padding of a `padding` value, when both are px and equal. */
function sidePadding(v: string | undefined): number | undefined {
  const parts = (v ?? '').replace(/\s*!important$/, '').trim().split(/\s+/)
  if (parts.length === 1) return px(parts[0] === '0' ? '0px' : parts[0])
  if (parts.length === 2 || parts.length === 3) return px(parts[1] === '0' ? '0px' : parts[1])
  return undefined
}
const STATE = /:(hover|active|focus|focus-visible|disabled)\b|::|\.mic-(starting|recording|transcribing)|\[aria-busy/

/** One rule's declarations by property, for the rules that draw `.mic-btn` itself at rest. */
function micRules(sheets: [string, string][]): { where: string; decls: Map<string, string> }[] {
  const out: { where: string; decls: Map<string, string> }[] = []
  for (const [file, text] of sheets) {
    const rules = new Map<string, Decl[]>()
    for (const d of scanCss(file, text)) {
      const own = d.selectors.filter((s) => !STATE.test(s) && lastCompoundClasses(s).includes('mic-btn'))
      if (!own.length) continue
      const id = `${d.atRules.join('|')}|${d.selectors.join(', ')}`
      rules.set(id, [...(rules.get(id) ?? []), d])
    }
    for (const decls of rules.values()) out.push({ where: `${file}:${decls[0]!.line} ${decls[0]!.selectors.join(', ')}`, decls: new Map(decls.map((d) => [d.prop, d.value.trim()])) })
  }
  return out
}

/** Rules that size the mic so that it is not a circle, each with why. `small` is the small mic's side padding and icon; `tokens` the px of the input box's size tokens. */
export function ovalMics(sheets: [string, string][], small: { side: number; icon: number }, tokens: Record<string, number> = {}): string[] {
  const out: string[] = []
  for (const { where, decls } of micRules(sheets)) {
    // A phone's finger target is a floor both ways (`min-width` with `min-height`): the same pair.
    // A `min-height` alone is a floor or a reset (`min-height: 0`), not a size.
    const w = decls.get('min-width') ?? decls.get('width')
    const h = decls.get('height') ?? (w !== undefined ? decls.get('min-height') : undefined)
    if (decls.has('width') && decls.has('min-width') && decls.get('width') !== decls.get('min-width')) { out.push(`${where}: width ${decls.get('width')} beside min-width ${decls.get('min-width')}`); continue }
    if (h === undefined && w === undefined) continue
    if (h === undefined || w === undefined) { out.push(`${where}: sizes one side only (height ${h ?? 'unset'}, min-width ${w ?? 'unset'})`); continue }
    if (h !== w) { out.push(`${where}: ${w} wide, ${h} tall`); continue }
    const side = decls.has('padding') ? sidePadding(decls.get('padding')) : small.side
    const token = /^var\((--[\w-]+)\)$/.exec(h)?.[1]
    const size = px(h) ?? (token ? tokens[token] : undefined)
    if (size === undefined) { if (side !== 0) out.push(`${where}: a size this guard cannot read (${h}) with padding at its sides`); continue }
    if (side === undefined) { out.push(`${where}: a padding this guard cannot read (${decls.get('padding')})`); continue }
    if (small.icon + 2 * side > size + 0.01) out.push(`${where}: a ${small.icon} px icon with ${side} px at each side is ${small.icon + 2 * side} px wide in a ${size} px key`)
  }
  return out
}

function shipped(): [string, string][] {
  return walk(WEB_SRC, ['.css']).sort().map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')])
}
/** The px of the input box's key sizes, as input-box.css first writes them (the desktop values). */
function keyTokens(sheets: [string, string][]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const d of sheets.filter(([f]) => f === 'styles/input-box.css').flatMap(([f, text]) => scanCss(f, text))) {
    if (/^--input-key(-sm)?$/.test(d.prop) && !(d.prop in out) && px(d.value) !== undefined) out[d.prop] = px(d.value)!
  }
  return out
}
/** The small mic's side padding and icon, as globals.css writes them. */
function smallMic(sheets: [string, string][]): { side: number; icon: number } {
  const decls = sheets.flatMap(([file, text]) => scanCss(file, text))
  const pad = decls.find((d) => d.prop === 'padding' && d.selectors.length === 1 && d.selectors[0] === '.mic-btn-sm')
  const icon = decls.find((d) => d.prop === 'width' && d.selectors.length === 1 && d.selectors[0] === '.mic-btn-sm svg')
  return { side: sidePadding(pad?.value) ?? Number.NaN, icon: px(icon?.value) ?? Number.NaN }
}

describe('a mic inside a field is a circle', () => {
  it('finds a mic sized wider than tall, and one whose padding outgrows its size', () => {
    const small = { side: 4, icon: 14 }
    expect(ovalMics([['a.css', '.notes-head .mic-btn { min-width: 24px; height: 22px; padding: 0 5px; }']], small)).toHaveLength(1)
    expect(ovalMics([['a.css', '.field-sm .mic-btn { min-width: 22px; height: 22px; }']], { side: 6, icon: 14 })).toEqual(['a.css:1 .field-sm .mic-btn: a 14 px icon with 6 px at each side is 26 px wide in a 22 px key'])
    expect(ovalMics([['a.css', '.field .mic-btn { height: 24px; }']], small)).toHaveLength(1)
    expect(ovalMics([['a.css', '.phone .mic-btn { min-width: 44px; min-height: 44px; }']], small)).toEqual([])
    expect(ovalMics([['a.css', '.bare .mic-btn { min-height: 0; border-radius: 50%; }']], small)).toEqual([])
    // The same size both ways, the padding inside it; a token size; a state; an icon's own rule.
    expect(ovalMics([['a.css', '.field-sm .mic-btn { min-width: 22px; height: 22px; }']], small)).toEqual([])
    expect(ovalMics([['a.css', '.field .mic-btn { min-width: 28px; height: 28px; padding: 0 6px; }']], small)).toEqual([])
    expect(ovalMics([['a.css', '.box .mic-btn { width: var(--input-key); min-width: var(--input-key); height: var(--input-key); padding: 0; }']], small)).toEqual([])
    // A token size is read: 22 px holds the small mic's 4 px sides, not 6 px ones; an unread size needs `padding: 0`.
    expect(ovalMics([['a.css', '.set .mic-btn { min-width: var(--input-key-sm); height: var(--input-key-sm); }']], small, { '--input-key-sm': 22 })).toEqual([])
    expect(ovalMics([['a.css', '.set .mic-btn { min-width: var(--input-key-sm); height: var(--input-key-sm); }']], { side: 6, icon: 14 }, { '--input-key-sm': 22 })).toHaveLength(1)
    expect(ovalMics([['a.css', '.set .mic-btn { min-width: var(--other); height: var(--other); }']], small)).toHaveLength(1)
    expect(ovalMics([['a.css', '.wide .mic-btn { width: 30px; min-width: 22px; height: 22px; }']], small)).toHaveLength(1)
    expect(ovalMics([['a.css', '.field .mic-btn.mic-recording { min-width: 60px; height: 22px; }\n.field .mic-btn svg { width: 13px; height: 13px; }']], small)).toEqual([])
  })

  it('reads the small mic and the rules that size a mic', () => {
    const sheets = shipped()
    const small = smallMic(sheets)
    expect(small.icon).toBe(14)
    expect(small.side).toBeLessThanOrEqual(4)
    expect(micRules(sheets).filter((r) => r.decls.has('height')).length).toBeGreaterThanOrEqual(5)
    expect(keyTokens(sheets)).toEqual({ '--input-key': 28, '--input-key-sm': 22 })
  })

  it("the mic's own rule takes the button family's 34 px floor off", () => {
    const base = micRules(shipped()).filter((r) => /^styles\/globals\.css:\d+ \.mic-btn$/.test(r.where))
    expect(base).toHaveLength(1)
    expect(base[0]!.decls.get('min-height'), 'a `.btn` is at least 34 px tall: without this a 22 px mic is 34 px tall').toBe('0')
  })

  it('no stylesheet sizes a mic into an oval', () => {
    const sheets = shipped()
    expect(ovalMics(sheets, smallMic(sheets), keyTokens(sheets)), 'give the mic one size (the same `min-width` and `height`) and side padding that fits it').toEqual([])
  })
})
