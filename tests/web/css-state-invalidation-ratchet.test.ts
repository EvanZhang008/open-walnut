/**
 * No rule makes WebKit check whole subtrees again when the focus or the pointer moves
 * (css-state-keys.ts says how WebKit files a rule that reads a state).
 *
 * 2026-12-18, Home at the user's weight (20,100 elements, four columns) in Playwright's WebKit: a
 * change of focus between two columns' composers took 350 to 410 ms where Chromium took 4, and a
 * press into another column's composer waited 257 to 620 ms between its mousedown and its focusin.
 * With every `:focus-within` rule of the page made to match nothing a change took 33 to 39 ms.
 * The cost followed the page's size and nothing else: the other columns hidden changed nothing,
 * a move inside one column cost as much as a move between two, half the rules off cost as much
 * as all of them on.
 *
 * Four rules had the shape `.row:is(:hover, :focus-within) .actions` (the letters' rows of the
 * inbox, the rows of a question map), two more the same with `:focus-visible` (a thread tree's
 * rows). Inside the brackets the state stands in a compound of its own, with no class to file the
 * rule under, so WebKit takes the rule for every element whose state flips; `:focus-within` flips
 * on every ancestor of the focused element, and for each of them WebKit checked everything below
 * it: the whole page, once per ancestor, when the focus left and again when it landed.
 *
 * Written out as two selectors (`.row:hover .actions, .row:focus-within .actions`) the rule
 * matches the same elements with the same weight and is filed under `.row`: only a `.row` whose
 * state flips has its subtree checked. So: no state pseudo-class in a compound that names no id,
 * attribute, class or tag, before a descendant part. Nothing is listed as kept.
 *
 * Read on the sheets as written, as the build's own rewrite writes them (web/css-subject-keys.ts
 * keySubject), and as its minifier writes them (esbuild); the page itself is asked in
 * tests/e2e/browser/focus-change-main-thread.spec.ts, with what a change of focus costs.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { transform } from 'esbuild'
import { declaresNamespace, keySubject, sheetSelectors } from '../../web/css-subject-keys'
import { walk } from './css-scan'
import { STATE_PSEUDO_CLASSES, checksWholeSubtree, compoundsOf, stateUses, wholeSubtreeStates } from './css-state-keys'

const SRC = path.resolve(__dirname, '../../web/src')

const use = (selector: string, state: string) => {
  const found = stateUses(selector).filter((u) => u.state === state)
  expect(found, `${selector} reads ${state} once`).toHaveLength(1)
  return `${found[0]!.key} ${found[0]!.keyName}, ${found[0]!.relation}${found[0]!.inHas ? ', in :has()' : ''}`
}

describe('stateUses: the key and the relation WebKit files a state under', () => {
  it('takes the key from the compound the state is written in: id, attribute, class, tag, or none', () => {
    expect(use('.row:hover .actions', 'hover')).toBe('class row, ancestor')
    expect(use('#list.row:focus-within .actions', 'focus-within')).toBe('id list, ancestor')
    expect(use('li.row[data-open]:focus .actions', 'focus')).toBe('attribute data-open, ancestor')
    expect(use('li:active .actions', 'active')).toBe('tag li, ancestor')
    expect(use('.box :focus-visible .actions', 'focus-visible')).toBe('universal *, ancestor')
    expect(use('.box *:hover .actions', 'hover')).toBe('universal *, ancestor')
    // class, id and style are attributes WebKit never files under.
    expect(use('[class="row"]:hover .actions', 'hover')).toBe('universal *, ancestor')
    expect(use('[style]:hover .actions', 'hover')).toBe('universal *, ancestor')
  })

  it('looks inside :is(), :where() and :not() for the compound, not beside them', () => {
    expect(use('.row:is(:hover, .open) .actions', 'hover')).toBe('universal *, ancestor')
    expect(use('.row:where(:focus-within) .actions', 'focus-within')).toBe('universal *, ancestor')
    expect(use('.row:not(:focus-within) .actions', 'focus-within')).toBe('universal *, ancestor')
    expect(use('.row:is(.open:hover, .pinned) .actions', 'hover')).toBe('class open, ancestor')
    expect(use('.box :is(.a:focus .b) .c', 'focus')).toBe('class a, ancestor')
  })

  it('says what the element that flips is to the styled one', () => {
    expect(use('.row:hover', 'hover')).toBe('class row, subject')
    expect(use('.row:hover::after', 'hover')).toBe('class row, subject')
    expect(use('.row:hover > .actions', 'hover')).toBe('class row, parent')
    expect(use('.row:hover > .head > .actions', 'hover')).toBe('class row, ancestor')
    expect(use('.row:hover + .next', 'hover')).toBe('class row, direct-sibling')
    expect(use('.row:hover ~ .next', 'hover')).toBe('class row, indirect-sibling')
    expect(use('.row:hover + .next > .actions', 'hover')).toBe('class row, parent-sibling')
    expect(use('.row:hover ~ .next .actions', 'hover')).toBe('class row, ancestor-sibling')
    expect(use('.row:hover\n\t.actions', 'hover')).toBe('class row, ancestor')
    expect(use('.list > :nth-child(2n of :hover) .actions', 'hover')).toBe('universal *, ancestor-sibling')
  })

  it('marks a state read inside :has(), which WebKit files another way', () => {
    expect(use('.row:has(:focus-visible) .actions', 'focus-visible')).toBe('universal *, ancestor, in :has()')
    expect(use('.row:not(:has(> .menu:hover)) .actions', 'hover')).toBe('class menu, ancestor, in :has()')
    expect(stateUses('.row:has(:focus-visible) .actions').some(checksWholeSubtree)).toBe(false)
  })

  it('reads every state at once, and none where there is none', () => {
    expect(stateUses('.row:is(:hover, :focus-within) .actions').map((u) => u.state).sort()).toEqual(['focus-within', 'hover'])
    expect(stateUses('.row .actions:not(.hover)')).toEqual([])
    expect(stateUses('.a\\:hover .b')).toEqual([])
    expect(compoundsOf('.a > .b:is(.c .d)  ~ e[f="g h"]')).toEqual([{ compound: '.a', before: '' }, { compound: '.b:is(.c .d)', before: '>' }, { compound: 'e[f="g h"]', before: '~' }])
  })
})

/** The six rules as they stood until 2026-12-18, and as they were written out. */
const WERE = [
  '.hib-index-row:is(:hover, :focus-within) .hib-row-actions',
  '.hib-inbox-pane[data-density="compact"] .hib-row:is(:hover, :focus-within) .hib-row-actions',
  '.thread-map-item:is(:hover, :focus-within) .thread-map-archive',
  '.thread-map-item:is(:hover, :focus-within) .thread-map-status',
  '.thread-tree-row:is(:hover, :focus-visible) .thread-tree-actions',
  '.thread-tree-row:is(:hover, :focus-visible) .thread-tree-pill',
]
const ARE = [
  '.hib-index-row:hover .hib-row-actions', '.hib-index-row:focus-within .hib-row-actions',
  '.hib-inbox-pane[data-density="compact"] .hib-row:hover .hib-row-actions', '.hib-inbox-pane[data-density="compact"] .hib-row:focus-within .hib-row-actions',
  '.thread-map-item:hover .thread-map-archive', '.thread-map-item:focus-within .thread-map-archive',
  '.thread-map-item:hover .thread-map-status', '.thread-map-item:focus-within .thread-map-status',
  '.thread-tree-row:hover .thread-tree-actions', '.thread-tree-row:focus-visible .thread-tree-actions',
  '.thread-tree-row:hover .thread-tree-pill', '.thread-tree-row:focus-visible .thread-tree-pill',
]

interface Sheet { file: string; css: string }
const sheets = (): Sheet[] => walk(SRC, ['.css']).sort().map((file) => ({ file: path.relative(SRC, file), css: fs.readFileSync(file, 'utf8') }))

/** The selectors of `list` that are the costly pair, each with its sheet and the states that are. */
function costly(list: Array<{ file: string; selector: string }>): string[] {
  const out: string[] = []
  for (const { file, selector } of list) {
    const states = wholeSubtreeStates(selector)
    if (states.length) out.push(`${file}: ${selector} (${states.join(', ')})`)
  }
  return [...new Set(out)]
}

const HOW = 'write the states out as selectors of their own (`.row:hover .x, .row:focus-within .x`), or name a class in the compound that reads the state (see this file\'s header)'

describe('no state pseudo-class is filed under no key before a descendant part', () => {
  const all = sheets()
  const written = all.flatMap(({ file, css }) => sheetSelectors(css).map((s) => ({ file, selector: s.selector })))

  it('flags the six rules that were, with both their states, and not what they were written out as', () => {
    expect(costly(WERE.map((selector) => ({ file: 'was', selector })))).toEqual([
      'was: .hib-index-row:is(:hover, :focus-within) .hib-row-actions (hover, focus-within)',
      'was: .hib-inbox-pane[data-density="compact"] .hib-row:is(:hover, :focus-within) .hib-row-actions (hover, focus-within)',
      'was: .thread-map-item:is(:hover, :focus-within) .thread-map-archive (hover, focus-within)',
      'was: .thread-map-item:is(:hover, :focus-within) .thread-map-status (hover, focus-within)',
      'was: .thread-tree-row:is(:hover, :focus-visible) .thread-tree-actions (hover, focus-visible)',
      'was: .thread-tree-row:is(:hover, :focus-visible) .thread-tree-pill (hover, focus-visible)',
    ])
    expect(costly(ARE.map((selector) => ({ file: 'is', selector })))).toEqual([])
    // Written out, each is in the sheets: the rules were rewritten, not dropped.
    const have = new Set(written.map((s) => s.selector.replace(/\s+/g, ' ')))
    expect(ARE.filter((selector) => !have.has(selector))).toEqual([])
  })

  it('reads the states of web/src\'s sheets, every one of the five', () => {
    expect(written.length).toBeGreaterThan(10_000)
    const read = written.flatMap((s) => stateUses(s.selector))
    for (const state of STATE_PSEUDO_CLASSES) expect(read.filter((u) => u.state === state).length, state).toBeGreaterThan(20)
    expect(read.filter((u) => u.relation === 'ancestor' && u.key === 'class').length).toBeGreaterThan(100)
  })

  it('web/src has none, as written', () => {
    expect(costly(written), HOW).toEqual([])
  })

  it('nor as the build writes its sheets: its own rewrite of list subjects, then its minifier', async () => {
    // The build's PostCSS plugin (vite.config.ts keyedSubjects) writes a list subject out per argument.
    const rewritten = all.flatMap(({ file, css }) => {
      const taken = !declaresNamespace(css)
      return sheetSelectors(css).flatMap((s) => (taken ? keySubject(s.selector) : [s.selector]).map((selector) => ({ file, selector })))
    })
    expect(rewritten.length).toBeGreaterThan(written.length)
    expect(costly(rewritten), HOW).toEqual([])
    // esbuild minifies the build's CSS: it must not fold two selectors back into one `:is()`.
    const minified = (await Promise.all(all.map(async ({ file, css }) => {
      const out = await transform(css, { loader: 'css', minify: true, target: ['chrome87', 'edge88', 'firefox78', 'safari14'], logLevel: 'silent' })
      return sheetSelectors(out.code).map((s) => ({ file, selector: s.selector }))
    }))).flat()
    expect(minified.length).toBeGreaterThan(10_000)
    expect(costly(minified), HOW).toEqual([])
    const small = new Set(minified.map((s) => s.selector))
    expect(['.thread-map-item:hover .thread-map-archive', '.thread-map-item:focus-within .thread-map-archive'].filter((selector) => !small.has(selector))).toEqual([])
  })
})
