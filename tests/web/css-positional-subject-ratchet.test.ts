/**
 * No rule tries a positional selector on every element (web/css-subject-keys.ts reads the styled compound).
 *
 * 2026-12-18: on the working heavy Home (20,000 elements, four columns; a chat of 4,605 elements,
 * 115 of them its children) Chromium styled 757 to 767 elements again each time one element was
 * added to a chat or taken out of it, among them every child of the chat box and every `td` under
 * them. One rule did it, `.session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) +
 * :nth-child(2):not(...)`, whose styled compound names no class and no tag and holds `:nth-child`.
 * Written `+ :not(:first-child):not(...)`, which matches the same elements with the same weight,
 * the count fell to 124 to 136, the style of one added row from 19.7 to 8.4 ms and a stream of
 * twenty rows from 436-695 to 205-289 ms. WebKit read the same before and after (1 to 2 ms a row).
 *
 * How the engines come to it, read in their sources (Chromium 145.0.7632.6, WebKit 69a6899e7cd9):
 *  - a rule whose styled compound has no id, class, attribute or tag is tried on every element under
 *    its ancestors (css/rule_set.cc, universal_rules_; style/RuleSet.cpp, m_universalRules);
 *  - `:nth-child`, `:nth-last-child`, `:nth-of-type`, `:nth-last-of-type`, `:first-of-type`,
 *    `:last-of-type` and `:only-of-type`, tried on an element, mark its parent as one whose children
 *    go by their place (css/selector_checker.cc), and Chromium keeps the mark until the parent leaves
 *    the document (dom/element.cc, Element::RemovedFrom);
 *  - at every child added or taken out under a marked parent, Chromium schedules the document's one
 *    nth set on the parent (dom/container_node.cc), and that set matches any child once some rule
 *    holds one of the seven before its styled compound (`tr:nth-child(2n) td`;
 *    css/invalidation/rule_invalidation_data_visitor.cc); WebKit invalidates every sibling after the
 *    change, or before it for the selectors counted from the end (style/ChildChangeInvalidation.cpp).
 * `:first-child`, `:last-child` and `:only-child` have marks of their own, which have the old first
 * or last child looked at and no other: `:first-child + :not(:first-child)` is the second child.
 *
 * So the shape kept out: one of the seven in a styled compound with no key of its own. With a key
 * (`li:nth-child(odd)`, `.row:nth-child(2n)`) only the parents of the elements that carry the key
 * are marked, which is what the rule is about. Inside a `:has()` the selector is tried where the
 * `:has()` looks, not on every element; before the styled compound (`tr:nth-child(2n) td`) it is
 * tried on the ancestors that carry that compound's key. Neither is this shape.
 *
 * Read as the other ratchets read: the sheets of web/src as written, as the build writes them
 * (keySubject), and as its minifier writes them (esbuild).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { transform } from 'esbuild'
import { declaresNamespace, keySubject, sheetSelectors, subjectKey, subjectOf } from '../../web/css-subject-keys'
import { walk } from './css-scan'

const SRC = path.resolve(__dirname, '../../web/src')

/** The positional selectors that mark the parent of an element they are tried on. */
const POSITIONAL = /:(?:nth-child|nth-last-child|nth-of-type|nth-last-of-type|first-of-type|last-of-type|only-of-type)(?![\w-])/i

/** `s` with every `:has( ... )` taken out: what is left is tried on the styled element itself. */
function withoutHas(s: string): string {
  let out = ''
  for (let i = 0; i < s.length;) {
    if (s.slice(i, i + 5).toLowerCase() !== ':has(') { out += s[i]; i++; continue }
    let depth = 0
    let j = i + 4
    for (; j < s.length; j++) {
      const c = s[j]!
      if (c === '\\') { j++; continue }
      if (c === '"' || c === '\'') { for (j++; j < s.length && s[j] !== c; j++) if (s[j] === '\\') j++; continue }
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) { j++; break }
    }
    i = j
  }
  return out
}

/** True when the styled element's own compound holds a positional selector and no id, class, attribute or tag: the engines try it on every element. */
function positionalWithoutKey(complex: string): boolean {
  if (!POSITIONAL.test(withoutHas(subjectOf(complex)))) return false
  const key = subjectKey(complex)
  // Blink also files under the key of a one-argument `:is()` or `:where()`; WebKit does not.
  return key.ownBucket === 'universal' || key.blinkBucket === 'universal'
}

/** The two rules as they stood until 2026-12-18, and as they are written now. */
const NOT = ':not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor]))'
const WERE = [
  `.session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :nth-child(2)${NOT}`,
  `.session-panel-split.is-changed-open .session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :nth-child(2)${NOT}`,
]
const ARE = WERE.map((s) => s.replace(':nth-child(2)', ':not(:first-child)'))
/**
 * The ones the sheets still hold. The second, the same rule under an open split, has since been
 * said as a variable on the body (css-whole-subtree-names-ratchet.test.ts): it is in no sheet in
 * either writing.
 */
const KEPT = [ARE[0]!]

/**
 * What is left of the shape, sheet by sheet: how many times, and why it stays. The list only
 * shrinks: one that is gone fails until it is taken out here, a new one fails with its name.
 */
const KNOWN: Record<string, Record<string, { times: number; why: string }>> = {
  'apps/mail/mail.css': {
    '.mail-row > :nth-child(n+3)': { times: 1, why: 'every line of a letter\'s row after its second: tried on the elements inside a row of the mail list only, where it marks the row and what stands in it; not measured' },
  },
}

const tight = (s: string) => s.replace(/\s*([>+~,])\s*/g, '$1').replace(/\s+/g, ' ').trim()
interface Sheet { file: string; css: string }
const sheets = (): Sheet[] => walk(SRC, ['.css']).sort().map((file) => ({ file: path.relative(SRC, file), css: fs.readFileSync(file, 'utf8') }))

/** The selectors of `list` that have the shape and are not known, each with its sheet; and the known ones that were met. */
function found(list: Array<{ file: string; selector: string }>): { fresh: string[]; met: Record<string, number> } {
  const fresh: string[] = []
  const met: Record<string, number> = {}
  for (const { file, selector } of list) {
    if (!positionalWithoutKey(selector)) continue
    const known = Object.keys(KNOWN[file] ?? {}).find((k) => tight(k) === tight(selector))
    if (!known) { fresh.push(`${file}: ${selector}`); continue }
    met[`${file}: ${known}`] = (met[`${file}: ${known}`] ?? 0) + 1
  }
  return { fresh: [...new Set(fresh)], met }
}
const knownTimes = (): Record<string, number> => Object.fromEntries(Object.entries(KNOWN).flatMap(([file, rules]) => Object.entries(rules).map(([selector, k]) => [`${file}: ${selector}`, k.times])))

const HOW = 'give the styled compound a class or a tag of its own (`.row:nth-child(2n)`), or say the place without an `:nth-` selector (`:first-child + :not(:first-child)` is the second child); see this file\'s header'

describe('positionalWithoutKey: a positional selector in a styled compound with no key', () => {
  it('takes each of the seven, alone or beside a pseudo-class, an `*` or a pseudo-element', () => {
    for (const selector of [
      '.box > :nth-child(2)', '.box :nth-last-child(1)', '.box > :nth-of-type(odd)', '.box > :nth-last-of-type(2n+1)',
      '.box > :first-of-type', '.box > :last-of-type', '.box > :only-of-type',
      '.box > *:nth-child(odd)', '.box > :nth-child(2):hover', '.box > :nth-child(2)::before', '.box > :NTH-CHILD(2)',
      '.a + :nth-child(2):not(.b, .c)', '.box > :not(:nth-child(2))', '.box > :is(:nth-child(2), :nth-child(3))', ':nth-child(2)',
    ]) expect(positionalWithoutKey(selector), selector).toBe(true)
  })

  it('takes a key written only inside a one-argument :where(): one engine files the rule under none', () => {
    expect(positionalWithoutKey('.box > :where(.a):nth-child(2)')).toBe(true)
  })

  it('leaves a styled compound that has a key, and the three with marks of their own', () => {
    for (const selector of [
      '.row:nth-child(2n)', 'li:nth-child(odd)', '#a:nth-last-child(1)', '[data-row]:nth-of-type(2)', '.box > .a:first-of-type',
      '.box > :first-child', '.box > :last-child:not(.x)', '.box > :only-child', '.box > :not(:first-child)', '.box > *',
      '.a\\:nth-child(2) > *',
    ]) expect(positionalWithoutKey(selector), selector).toBe(false)
  })

  it('leaves one that stands before the styled compound, or only inside a :has()', () => {
    for (const selector of [
      '.t tr:nth-child(2n) td', '.box > :nth-child(2) > .a', '.box > :nth-child(2) > *', '.box :nth-child(2) + *',
      '.box:has(> :nth-child(2)) .y', '.box > :has(> :nth-child(2))', '.box > :not(:has(:first-of-type))',
    ]) expect(positionalWithoutKey(selector), selector).toBe(false)
    // Beside a :has(), on the styled element itself, it is the shape.
    expect(positionalWithoutKey('.box > :nth-child(2):has(.y)')).toBe(true)
  })
})

describe('no positional selector stands in a styled compound with no key', () => {
  const all = sheets()
  const written = all.flatMap(({ file, css }) => sheetSelectors(css).map((s) => ({ file, selector: s.selector })))

  it('flags the two rules that were, and not what they are written as', () => {
    expect(WERE.filter((selector) => !positionalWithoutKey(selector))).toEqual([])
    expect(ARE.filter((selector) => positionalWithoutKey(selector))).toEqual([])
    // As it is, the one that is kept is in the sheets: it was rewritten, not dropped.
    const have = new Set(written.map((s) => tight(s.selector)))
    expect(KEPT.filter((selector) => !have.has(tight(selector)))).toEqual([])
    expect(WERE.filter((selector) => have.has(tight(selector)))).toEqual([])
  })

  it('reads the positional selectors of web/src\'s sheets, with a key and without', () => {
    expect(written.length).toBeGreaterThan(10_000)
    const positional = written.filter((s) => POSITIONAL.test(withoutHas(subjectOf(s.selector))))
    expect(positional.length).toBeGreaterThan(20)
    expect(positional.filter((s) => !positionalWithoutKey(s.selector)).length).toBeGreaterThan(20)
  })

  it('web/src has none but the known ones, as written', () => {
    const { fresh, met } = found(written)
    expect(fresh, HOW).toEqual([])
    expect(met, 'a known one that is gone from its sheet, or there once more: KNOWN says how many times each stands').toEqual(knownTimes())
  })

  it('nor as the build writes its sheets: its own rewrite of list subjects, then its minifier', async () => {
    const rewritten = all.flatMap(({ file, css }) => {
      const taken = !declaresNamespace(css)
      return sheetSelectors(css).flatMap((s) => (taken ? keySubject(s.selector) : [s.selector]).map((selector) => ({ file, selector })))
    })
    expect(rewritten.length).toBeGreaterThan(written.length)
    expect(found(rewritten).fresh, HOW).toEqual([])
    const minified = (await Promise.all(all.map(async ({ file, css }) => {
      const out = await transform(css, { loader: 'css', minify: true, target: ['chrome87', 'edge88', 'firefox78', 'safari14'], logLevel: 'silent' })
      return sheetSelectors(out.code).map((s) => ({ file, selector: s.selector }))
    }))).flat()
    expect(minified.length).toBeGreaterThan(10_000)
    expect(found(minified).fresh, HOW).toEqual([])
    // The minifier keeps the rewritten rule as it is written: it does not turn it back into an `:nth-` form.
    const small = new Set(minified.map((s) => tight(s.selector)))
    expect(KEPT.filter((selector) => !small.has(tight(selector)))).toEqual([])
  })
})
