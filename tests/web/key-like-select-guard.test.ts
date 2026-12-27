/**
 * A pick-one drawn as a quiet key looks like the quiet keys beside it: the round corner, their
 * words and their fill under the pointer.
 *
 * 2026-12-27, the UI audit: the file viewer's playback speed, a select with its box taken away
 * to sit beside the skip keys (btn btn-ghost btn-sm), had an 8 px corner, muted words and half
 * the keys' fill under the pointer, so one of four keys in the row answered the pointer with a
 * shape and a strength of its own.
 *
 * What this reads (web/src style sheets; css-scan.ts): every selector that ends in a select (the
 * element, or a class with `select` in its name) and takes the native box away (`appearance: none`
 * with `border: none`). A select that keeps the field's edge is a field and is not read.
 *
 * What it cannot see: a pick-one built from a button and a menu (those are family keys already),
 * and a look a script sets.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')

/** The selector's subject is a select at rest: the element, or a class with the word `select` in its name. */
const endsInSelect = (selector: string): boolean => {
  const last = selector.split(/[\s>+~]+/).pop() ?? ''
  if (last.includes(':') || last.includes('[')) return false
  return /^select(\.|$)/i.test(last) || last.split('.').slice(1).some((c) => /(^|-)select($|-)/.test(c))
}
const value =(decls: Decl[], selector: string, prop: RegExp) =>
  decls.filter((d) => prop.test(d.prop) && d.selectors.includes(selector)).map((d) => d.value)

/** The selectors that draw a select as a key: no native box and no edge. */
export function keyLikeSelects(decls: Decl[]): string[] {
  const selectors = new Set(decls.flatMap((d) => d.selectors).filter(endsInSelect))
  return [...selectors].filter((s) =>
    value(decls, s, /^(-webkit-)?appearance$/).includes('none') && value(decls, s, /^border$/).some((v) => /^(none|0)$/.test(v)))
}

export function keyLikeSelectFaults(decls: Decl[]): string[] {
  const out: string[] = []
  for (const s of keyLikeSelects(decls)) {
    const at = decls.find((d) => d.selectors.includes(s))!
    const where = `${at.file}:${at.line}: ${s}`
    if (!value(decls, s, /^border-radius$/).includes('var(--radius-full)')) out.push(`${where} is not round (--radius-full)`)
    if (!value(decls, s, /^color$/).includes('var(--fg-secondary)')) out.push(`${where} does not write its words in --fg-secondary`)
    const hover = value(decls, `${s}:hover`, /^background(-color)?$/)
    if (!hover.some((v) => v.includes('var(--btn-strength)') || v.includes('var(--btn-fill)'))) out.push(`${where}:hover does not take the quiet key's fill`)
  }
  return out
}

describe('a pick-one drawn as a quiet key looks like one', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    const read = (css: string) => keyLikeSelectFaults(scanCss('x.css', css))
    const key = '.bar .speed-select { appearance: none; border: none; background: none; '
    expect(read(`${key}border-radius: var(--radius-sm); color: var(--fg-muted); } .bar .speed-select:hover { background-color: var(--bg-hover); }`)).toHaveLength(3)
    expect(read(`${key}border-radius: var(--radius-full); color: var(--fg-secondary); } .bar .speed-select:hover { background-color: color-mix(in srgb, var(--fg) var(--btn-strength), transparent); }`)).toEqual([])
    expect(read(`${key}border-radius: var(--radius-full); color: var(--fg-secondary); }`)).toHaveLength(1)
    // A field keeps its edge, and a class that only has the word inside another is not a select.
    expect(read('select, input[list] { appearance: none; border: 1px solid transparent; border-radius: var(--field-radius); }')).toEqual([])
    expect(read('.row-selected { appearance: none; border: none; }')).toEqual([])
  })

  it('every such select in web/src has the quiet key\u2019s corner, words and fill', () => {
    const decls = walk(WEB, ['.css']).flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    expect(keyLikeSelects(decls).length, 'the scan sees the select it guards').toBeGreaterThanOrEqual(1)
    expect(keyLikeSelectFaults(decls)).toEqual([])
  })
})
