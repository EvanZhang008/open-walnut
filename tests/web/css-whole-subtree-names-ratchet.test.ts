/**
 * No new name makes Chromium style a whole subtree again each time it changes on an element
 * (css-subtree-names.ts says how Chromium reads a rule for that).
 *
 * Two rules of globals.css gave the first flow child of a panel's body its top margin while a view
 * is open beside the chat:
 *
 *   .session-panel-split.is-changed-open .session-panel-body > :first-child:not(...)
 *   .session-panel-split.is-changed-open .session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :not(:first-child):not(...)
 *
 * Their styled compound names no tag, id, class or attribute: it is whatever stands first in the
 * body. So for `is-changed-open` Chromium had nothing to look for under an element that gains or
 * loses the class, and marked the class "the whole subtree". The class is put on a session panel
 * and on its split each time a view opens or closes beside the chat, and each time every element
 * of the panel had its style computed again.
 *
 * The state is now a variable (`--sp-split-first-flow-top`) set on the body under an open split,
 * a styled compound with a class, and read by the one rule that gives the first flow child its
 * margin, which names no state. The variable is pinned at the rows like the panel's other ones
 * (panel-vars-stop-at-rows.test.ts).
 *
 * The ratchet: the names that stand left of a styled compound with nothing to look for are the
 * ones in css-whole-subtree-names-baseline.json. Most are classes an element keeps for its whole
 * life, and cost nothing; the list is the debt, not a verdict on each. A new name fails with the
 * rules that bring it; a name that is gone fails until the baseline is lowered
 * (`CSS_SUBTREE_NAMES_RECORD=1 bun run test:focus tests/web/css-whole-subtree-names-ratchet.test.ts`),
 * so the list only shrinks. A name taken out on purpose stays out (TAKEN_OUT), record run or not.
 *
 * Read on the sheets as written, as the build's own rewrite writes them (web/css-subject-keys.ts
 * keySubject), and as its minifier writes them (esbuild).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { transform } from 'esbuild'
import { declaresNamespace, keySubject, sheetSelectors } from '../../web/css-subject-keys'
import { walk } from './css-scan'
import { hasFeature, leavesNothingToLookFor, wholeSubtreeNames } from './css-subtree-names'

const SRC = path.resolve(__dirname, '../../web/src')
const BASELINE = path.join(__dirname, 'css-whole-subtree-names-baseline.json')

/** The two rules as they stood until 2026-12-18, and the rule that says the state now. */
const NOT = ':not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor]))'
const WERE = [
  `.session-panel-split.is-changed-open .session-panel-body > :first-child${NOT}`,
  `.session-panel-split.is-changed-open .session-panel-body:where([data-kept]) > :where([data-kept-anchor]:first-child) + :not(:first-child)${NOT}`,
]
const IS = '.session-panel-split.is-changed-open .session-panel-body'

/** Names that were taken out of the list on purpose: a state an element gains and loses while the page is used. They do not come back. */
const TAKEN_OUT = ['.is-changed-open']

const HOW = 'a change of this name on an element now restyles everything under it in Chromium: give the styled compound a class, a tag or an attribute of its own, or keep the name off its left side (say the state as a variable set on a box that has a class, read by a rule that names no state: globals.css, --sp-split-first-flow-top); see tests/web/css-subtree-names.ts'

const tight = (s: string) => s.replace(/\s*([>+~,])\s*/g, '$1').replace(/\s+/g, ' ').trim()
interface Sheet { file: string; css: string }
const sheets = (): Sheet[] => walk(SRC, ['.css']).sort().map((file) => ({ file: path.relative(SRC, file), css: fs.readFileSync(file, 'utf8') }))

/** Each name of `list` with the rules that bring it. */
function namesIn(list: Array<{ file: string; selector: string }>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const { file, selector } of list) {
    for (const name of wholeSubtreeNames(selector)) {
      if (!out.has(name)) out.set(name, [])
      out.get(name)!.push(`${file}: ${selector}`)
    }
  }
  return out
}
/** The names of `found` the baseline does not hold, each with up to three of its rules. */
const fresh = (found: Map<string, string[]>, baseline: string[]): string[] => {
  const known = new Set(baseline)
  return [...found].filter(([name]) => !known.has(name)).map(([name, rules]) => `${name}  <=  ${[...new Set(rules)].slice(0, 3).join('  |  ')}`).sort()
}

/**
 * The baseline a record run writes: a name that is gone leaves it; a name the sheets hold and the
 * baseline does not stays out unless `add` says so on purpose, and a name of TAKEN_OUT stays out
 * whatever is said.
 */
function recorded(baseline: string[], found: string[], add: boolean): { next: string[]; added: string[]; dropped: string[]; refused: string[] } {
  const have = new Set(found)
  const known = new Set(baseline)
  const dropped = baseline.filter((name) => !have.has(name))
  const candidates = found.filter((name) => !known.has(name))
  const refused = candidates.filter((name) => !add || TAKEN_OUT.includes(name))
  const added = candidates.filter((name) => add && !TAKEN_OUT.includes(name))
  return { next: [...baseline.filter((name) => have.has(name)), ...added].sort(), added, dropped, refused }
}

describe('wholeSubtreeNames: the names left of a styled compound with nothing to look for', () => {
  it('takes every class, id, attribute and tracked pseudo-class on the left of a compound with no feature', () => {
    expect(wholeSubtreeNames('.box.is-open > *')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('#list .row[data-open] > :first-child')).toEqual(['#list', '.row', '[data-open]'])
    expect(wholeSubtreeNames('.box:hover > :not(.x)')).toEqual(['.box', ':hover'])
    expect(wholeSubtreeNames('.a + :not(:first-child):not(.b, .c)')).toEqual(['.a'])
    expect(wholeSubtreeNames('.a ~ * > :last-child')).toEqual(['.a'])
    expect(wholeSubtreeNames('.box > :first-child > :has(.x)')).toEqual(['.box', ':first-child'])
    expect(wholeSubtreeNames('.box > *::before')).toEqual(['.box'])
    expect(wholeSubtreeNames('.box ::selection')).toEqual(['.box'])
  })

  it('reads the names inside :is(), :where() and :not() on the left, and leaves those inside :has()', () => {
    expect(wholeSubtreeNames('.box:is(.a, .b) > *')).toEqual(['.a', '.b', '.box'])
    expect(wholeSubtreeNames('.box:where([data-kept]) > :where([data-anchor]:first-child) + :not(:first-child)')).toEqual(['.box', ':first-child', '[data-anchor]', '[data-kept]'])
    expect(wholeSubtreeNames('.box:not(.closed) > *')).toEqual(['.box', '.closed'])
    expect(wholeSubtreeNames('.box:has(> .inner) > *')).toEqual(['.box'])
  })

  it('takes none where the styled compound has a feature: a tag, an id, a class, an attribute', () => {
    for (const selector of [
      '.box.is-open > .row', '.box.is-open > li', '.box.is-open > #a', '.box.is-open > [data-row]', '.box.is-open > .row:first-child',
      '.box.is-open > :is(.a, .b)', '.box.is-open > :where(li)', '.box.is-open > :nth-child(2n of .row)', '.box.is-open > .row::before',
      '.box.is-open ::part(label)', '.box.is-open ::-webkit-slider-thumb', '.box.is-open', '*', ':first-child',
    ]) expect(wholeSubtreeNames(selector), selector).toEqual([])
  })

  it('counts a list as a feature only when every branch has one, and never a :not() or a :has()', () => {
    expect(hasFeature(':is(.a, .b)')).toBe(true)
    expect(hasFeature(':is(.a, *)')).toBe(false)
    expect(hasFeature(':is(.a, :first-child)')).toBe(false)
    expect(hasFeature(':where(.a .b)')).toBe(true)
    expect(hasFeature(':not(.a)')).toBe(false)
    expect(hasFeature(':has(.a)')).toBe(false)
    expect(hasFeature(':nth-child(2n of .a)')).toBe(true)
    expect(hasFeature(':nth-child(2n)')).toBe(false)
    expect(wholeSubtreeNames('.box.is-open > :is(.a, :first-child)')).toEqual(['.box', '.is-open'])
  })

  it('takes a ::first-line or a ::first-letter whatever the compound names, and no scrollbar part as a feature', () => {
    expect(leavesNothingToLookFor('p::first-line')).toBe(true)
    expect(wholeSubtreeNames('.box.is-open p::first-letter')).toEqual(['.box', '.is-open'])
    expect(wholeSubtreeNames('.box.is-open ::-webkit-scrollbar-thumb')).toEqual(['.box', '.is-open'])
  })
})

describe('recorded: what a record run writes', () => {
  it('takes out a name that is gone and puts none in', () => {
    expect(recorded(['.a', '.b', '.gone'], ['.a', '.b', '.new'], false)).toEqual({ next: ['.a', '.b'], added: [], dropped: ['.gone'], refused: ['.new'] })
  })
  it('puts a name in only when that is said, and never one that was taken out on purpose', () => {
    expect(recorded(['.a'], ['.a', '.new', TAKEN_OUT[0]!], true)).toEqual({ next: ['.a', '.new'], added: ['.new'], dropped: [], refused: [TAKEN_OUT[0]] })
  })
  it('writes back the baseline it was given when nothing changed', () => {
    expect(recorded(['.a', '.b'], ['.b', '.a'], false)).toEqual({ next: ['.a', '.b'], added: [], dropped: [], refused: [] })
  })
})

describe('the names that restyle a whole subtree are the ones the baseline lists', () => {
  const all = sheets()
  const written = all.flatMap(({ file, css }) => sheetSelectors(css).map((s) => ({ file, selector: s.selector })))
  const found = namesIn(written)

  if (process.env.CSS_SUBTREE_NAMES_RECORD === '1') {
    const before = fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { names: string[] }).names : []
    const { next, added, dropped, refused } = recorded(before, [...found.keys()], process.env.CSS_SUBTREE_NAMES_RECORD_ADD === '1')
    fs.writeFileSync(BASELINE, JSON.stringify({ names: next }, null, 2) + '\n')
    console.warn(`css-whole-subtree-names-baseline.json: ${dropped.length} taken out${dropped.length ? `: ${dropped.join(' ')}` : ''}; ${added.length} PUT IN${added.length ? ` (CSS_SUBTREE_NAMES_RECORD_ADD=1): ${added.join(' ')}` : ''}; ${refused.length} NOT put in${refused.length ? `: ${refused.join(' ')}` : ''}`)
  }
  const baseline = (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { names: string[] }).names

  it('flags the two rules that were, and not the rule that says the state now', () => {
    for (const selector of WERE) expect(wholeSubtreeNames(selector), selector).toEqual(expect.arrayContaining(['.is-changed-open', '.session-panel-split', '.session-panel-body']))
    expect(wholeSubtreeNames(IS)).toEqual([])
    // The state is said in the sheets, and the two rules are gone from them.
    const have = new Set(written.map((s) => tight(s.selector)))
    expect(have.has(tight(IS))).toBe(true)
    expect(WERE.filter((selector) => have.has(tight(selector)))).toEqual([])
  })

  it('reads the sheets of web/src: some names, most selectors with none', () => {
    expect(written.length).toBeGreaterThan(10_000)
    expect(found.size).toBeGreaterThan(20)
    expect(written.filter((s) => wholeSubtreeNames(s.selector).length === 0).length).toBeGreaterThan(written.length * 0.9)
  })

  it('gains no name, as written', () => {
    expect(fresh(found, baseline), HOW).toEqual([])
  })

  it('keeps no name that is gone: the baseline only shrinks', () => {
    const gone = baseline.filter((name) => !found.has(name))
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_SUBTREE_NAMES_RECORD=1 bun run test:focus tests/web/css-whole-subtree-names-ratchet.test.ts').toEqual([])
    expect([...baseline].sort()).toEqual(baseline)
  })

  it('keeps out the names that were taken out on purpose', () => {
    expect(TAKEN_OUT.filter((name) => found.has(name) || baseline.includes(name)), HOW).toEqual([])
  })

  it('gains none as the build writes its sheets: its own rewrite of list subjects, then its minifier', async () => {
    const rewritten = all.flatMap(({ file, css }) => {
      const taken = !declaresNamespace(css)
      return sheetSelectors(css).flatMap((s) => (taken ? keySubject(s.selector) : [s.selector]).map((selector) => ({ file, selector })))
    })
    expect(rewritten.length).toBeGreaterThan(written.length)
    expect(fresh(namesIn(rewritten), baseline), HOW).toEqual([])
    const minified = (await Promise.all(all.map(async ({ file, css }) => {
      const out = await transform(css, { loader: 'css', minify: true, target: ['chrome87', 'edge88', 'firefox78', 'safari14'], logLevel: 'silent' })
      return sheetSelectors(out.code).map((s) => ({ file, selector: s.selector }))
    }))).flat()
    expect(minified.length).toBeGreaterThan(10_000)
    const small = namesIn(minified)
    expect(fresh(small, baseline), HOW).toEqual([])
    expect(TAKEN_OUT.filter((name) => small.has(name))).toEqual([])
  })
})
