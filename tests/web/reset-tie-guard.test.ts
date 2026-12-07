/**
 * A rule that weighs nothing never sets a margin or a padding outside the global stylesheets.
 *
 * The document reset (`*, *::before, *::after { margin: 0; padding: 0 }`, styles/globals.css) weighs
 * 0,0,0 on an element and 0,0,1 on a ::before or ::after. A rule written in `:where(...)` weighs the
 * same, so which of the two a browser applies is the order the stylesheets are linked in, and the
 * global stylesheets are linked last on purpose (styles/global-styles.ts). A component's stylesheet
 * therefore loses that tie: the shared fold chevron's room (`:where(summary)::before
 * { margin-inline-end }`, choice-controls.css) was dead on every page, and each fold's chevron sat
 * against its words (2026-12-07, Settings > General, "Went ahead without asking").
 *
 * So a margin or padding in a weightless rule is allowed only in a stylesheet that global-styles.ts
 * imports after globals.css (there the rule comes later in the same bundle and wins). Anywhere
 * else: put the declaration on the element or the class (`summary::before { ... }`).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const DIRS = ['web/src', 'plugin-store', 'examples/plugins'].map((d) => join(ROOT, d))
const RESET_HOME = 'web/src/styles/globals.css'
const GLOBAL_LIST = 'web/src/styles/global-styles.ts'

/**
 * Whether a selector weighs nothing but, at most, its ::before or ::after. It knows `:where(...)`
 * alone: a weightless selector written another way (`:is(:where(x))`, `:where(a):not(:where(b))`)
 * is not seen; none exists today.
 */
export function weighsNothing(selector: string): boolean {
  let s = selector.trim().replace(/::?(?:before|after)$/, '')
  if (!s.includes(':where(')) return false
  // Take every balanced :where(...) out; what is left may only be combinators and `*`.
  for (;;) {
    const at = s.indexOf(':where(')
    if (at < 0) break
    let depth = 0
    let end = -1
    for (let i = at + 6; i < s.length; i++) {
      if (s[i] === '(') depth++
      else if (s[i] === ')' && --depth === 0) { end = i; break }
    }
    if (end < 0) return false
    s = s.slice(0, at) + s.slice(end + 1)
  }
  return /^[\s>+~*]*$/.test(s)
}

const SPACING = /^(?:margin|padding)(?:-[a-z-]+)?$/

/** `selector { prop }` of every weightless rule in a stylesheet that sets a margin or a padding. */
export function findResetTies(file: string, css: string): string[] {
  const out = new Set<string>()
  for (const d of scanCss(file, css)) {
    if (!SPACING.test(d.prop)) continue
    for (const sel of d.selectors) if (weighsNothing(sel)) out.add(`${sel} { ${d.prop} }`)
  }
  return [...out]
}

/** The stylesheets global-styles.ts imports after globals.css: linked with the reset, later than it. */
function afterTheReset(): string[] {
  const names = [...readFileSync(join(ROOT, GLOBAL_LIST), 'utf8').matchAll(/^import '\.\/([\w.-]+\.css)';/gm)].map((m) => m[1]!)
  const at = names.indexOf('globals.css')
  expect(at, 'global-styles.ts imports globals.css').toBeGreaterThanOrEqual(0)
  return names.slice(at + 1).map((n) => `web/src/styles/${n}`)
}

describe('a weightless rule never sets a margin or padding where the reset wins the tie', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(weighsNothing(':where(summary)::before')).toBe(true)
    expect(weighsNothing(':where(.badge)')).toBe(true)
    expect(weighsNothing(':where(.a, .b) > :where(input:not([type="checkbox"]))')).toBe(true)
    expect(weighsNothing(':where(details[open] > summary)::after')).toBe(true)
    // Anything with a weight of its own beats the reset in any order.
    expect(weighsNothing('summary::before')).toBe(false)
    expect(weighsNothing('.x :where(summary)::before')).toBe(false)
    expect(weighsNothing(':where(summary):hover')).toBe(false)
    expect(weighsNothing(':is(summary)::before')).toBe(false)
    expect(weighsNothing('*::before')).toBe(false)
    expect(findResetTies('x.css', ':where(summary)::before { content: ""; margin-inline-end: 0.35em; }')).toEqual([':where(summary)::before { margin-inline-end }'])
    expect(findResetTies('x.css', '@media (max-width: 600px) { :where(.a), .b { padding: 4px 8px; } }')).toEqual([':where(.a) { padding }'])
    expect(findResetTies('x.css', ':where(summary)::before { width: 12px; vertical-align: -0.2em; }\nsummary::before { margin-inline-end: 0.35em; }')).toEqual([])
    expect(findResetTies('x.css', '/* :where(.a) { margin: 0; } */ .a { margin: 4px; }')).toEqual([])
  })

  it('the reset is the one in globals.css, and the global stylesheets are linked after it', () => {
    const reset = scanCss(RESET_HOME, readFileSync(join(ROOT, RESET_HOME), 'utf8'))
      .filter((d) => d.selectors.includes('*::before') && d.selectors.includes('*') && (d.prop === 'margin' || d.prop === 'padding'))
    expect(reset.map((d) => `${d.prop}: ${d.value}`).sort(), 'the reset this guard is about').toEqual(['margin: 0', 'padding: 0'])
    expect(afterTheReset().length, 'stylesheets linked after the reset').toBeGreaterThan(5)
  })

  it('no stylesheet outside the global ones sets a margin or padding in a weightless rule', () => {
    const files = DIRS.flatMap((d) => walk(d, ['.css']))
    expect(files.length, 'the scan sees the stylesheets it guards').toBeGreaterThan(100)
    const allowed = new Set(afterTheReset())
    const rel = (f: string) => relative(ROOT, f)
    const hits = files.filter((f) => !allowed.has(rel(f))).flatMap((f) => findResetTies(f, readFileSync(f, 'utf8')).map((h) => `${rel(f)}: ${h}`))
    expect(hits, 'the reset in globals.css weighs the same and is linked later, so it wins: set the margin or padding on the element or class instead of in :where()').toEqual([])
    // The global ones do hold such rules (a field's padding, a badge's margin): the allowance is used, not dead.
    const inGlobal = [...allowed].flatMap((f) => findResetTies(f, readFileSync(join(ROOT, f), 'utf8')))
    expect(inGlobal.length, 'weightless spacing rules in the global stylesheets').toBeGreaterThan(0)
  })
})
