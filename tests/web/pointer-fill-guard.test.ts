/**
 * The pointer's fill is one grey (standard.md, "Tokens", the accent row: the pointer's fill is
 * `--bg-hover`).
 *
 * 2026-12-24, the UI audit: of 415 hover rules that set a fill, 209 read `--bg-hover`. On a row or key
 * with no fill of its own, 44 drew another grey under the pointer: `--bg-secondary` (near white on a
 * white ground, and no change at all on a grey one), `--bg-tertiary` (twice as dark as the rows
 * beside it), a tint of `--fg` mixed by hand at 4, 5, 6 or 8 %, or a raw black with a fork for the
 * dark theme.
 *
 * This reads every rule whose last compound ends in `:hover` and whose fill is one of those plain
 * greys. It fails when the element has no fill of its own at rest (it stands on its ground, where the
 * translucent `--bg-hover` works on every ground and in both themes). Left alone: an element with a
 * fill at rest (a card, a sticky head, a chip: a translucent fill would show what is under it), a
 * pseudo-element (a scrollbar thumb, a drag handle's line), and any fill that is a colour with a
 * meaning (an accent, an error tint). The rules not moved yet are listed; a listed rule that no longer
 * breaks fails, so the list only shrinks.
 *
 * What it cannot see: a hover drawn by a parent's rule (`.row:hover .x`), a fill at rest that another
 * sheet gives the element, and a grey written some other way (a hex, a named colour).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

/** `file: selector` of a rule still drawing another grey, and why it is not moved. */
const NOT_MOVED: Record<string, string> = {
  'styles/thread-card.css: .thread-card-quote:hover': 'a thread card\'s quote key: not moved yet',
  'styles/thread-card.css: .chat-input-thread-pill .pill-target:hover': 'the thread pill\'s target: not moved yet',
  'styles/thread-map.css: .thread-map-archive:hover': 'a thread map row\'s archive: not moved yet',
  'styles/top-thread.css: .top-thread-whole:hover': 'the top thread\'s whole line: not moved yet',
  'styles/tree-split.css: :is(.tree-path-seg-main, .tree-path-caret):hover': 'the tree path\'s segments: not moved yet',
}

/** A plain grey that is not the pointer's token. */
const OTHER_GREY = /^var\(--bg-(secondary|tertiary)\)$|^color-mix\(in srgb, var\(--fg\) \d+%, transparent\)$|^rgba?\(0,? ?0,? ?0,? ?\/? ?0?\.0\d+\)$/

const lastCompound = (selector: string) => selector.trim().split(/\s*[>+~]\s*|\s+/).pop() ?? ''
const fillOf = (decls: Decl[]) => {
  const d = decls.filter((x) => x.prop === 'background' || x.prop === 'background-color').pop()
  return d ? d.value.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim() : undefined
}
/** The selector of the element at rest: its hover, and the conditions written on the hover, taken off. */
const atRest = (selector: string) => selector.replace(/:hover/g, '').replace(/:not\([^()]*(\([^()]*\))?[^()]*\)/g, '').replace(/:focus-visible|:active|:enabled/g, '').trim()

export function otherGreyHovers(): string[] {
  const rules: { rel: string; decls: Decl[] }[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) byRule.set(d.selectors.join(', '), [...(byRule.get(d.selectors.join(', ')) ?? []), d])
    for (const decls of byRule.values()) rules.push({ rel, decls })
  }
  // What each element is filled with at rest, by its whole selector and by its last compound.
  const rest = new Map<string, string>()
  for (const { decls } of rules) {
    const fill = fillOf(decls)
    if (!fill) continue
    for (const s of decls[0]!.selectors) {
      if (s.includes(':hover')) continue
      if (!rest.has(s.trim())) rest.set(s.trim(), fill)
      if (!rest.has(lastCompound(s))) rest.set(lastCompound(s), fill)
    }
  }
  const out: string[] = []
  for (const { rel, decls } of rules) {
    const hovers = decls[0]!.selectors.filter((s) => /:hover[^\s>+~]*$/.test(s.trim()) && !lastCompound(s).includes('::'))
    const fill = fillOf(decls)
    if (!hovers.length || !fill || !OTHER_GREY.test(fill)) continue
    const own = hovers.map((s) => rest.get(atRest(s)) ?? rest.get(lastCompound(atRest(s)))).filter((v) => v && v !== 'none' && v !== 'transparent')
    if (own.length) continue
    out.push(`${rel}: ${hovers.map((s) => s.trim()).join(', ')}`)
  }
  return out
}

describe('the pointer\'s fill is --bg-hover on an element with no fill of its own', () => {
  const found = otherGreyHovers()

  it('no row or key draws another grey under the pointer', () => {
    expect(found.filter((k) => !(k in NOT_MOVED)), 'Fill with var(--bg-hover): it works on every ground and in both themes').toEqual([])
  })

  it.each(Object.keys(NOT_MOVED))('%s still draws another grey', (key) => {
    expect(found, `${key} reads the token now, or is gone: take it off the list`).toContain(key)
  })

  it('sees each shape it was written for', () => {
    expect(OTHER_GREY.test('var(--bg-tertiary)')).toBe(true)
    expect(OTHER_GREY.test('color-mix(in srgb, var(--fg) 6%, transparent)')).toBe(true)
    expect(OTHER_GREY.test('rgba(0, 0, 0, 0.02)')).toBe(true)
    expect(OTHER_GREY.test('var(--bg-hover)')).toBe(false)
    expect(OTHER_GREY.test('var(--accent-subtle)')).toBe(false)
    expect(atRest('.command-palette-refresh:hover:not(:disabled)')).toBe('.command-palette-refresh')
    expect(lastCompound('.tdp .tdp-row:hover')).toBe('.tdp-row:hover')
  })
})
