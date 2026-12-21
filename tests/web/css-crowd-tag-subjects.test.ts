/**
 * Two more kinds of rule that cost a page by its size, beside the rules filed under no key
 * (css-subject-keys.test.ts). Both lists only shrink.
 *
 * 1. A rule whose styled compound names a `span` or a `div` and nothing else (`.wave span`,
 *    `.box > div:first-child`). An engine files such a rule under the tag, and tries it on every
 *    element of that tag it styles, anywhere on the page (web/css-subject-keys.ts). For most tags
 *    that is a few elements: a rule on `td` is tried on the cells. `span` and `div` are what the
 *    page is made of: a large part of the elements of a chat's rows is one or the other, so a rule of
 *    something that is not on the page at all, `.qb-wave span` as it was, is tried on every span
 *    of every row that enters a chat. A rule on a span or a div names it by a class or an
 *    attribute of its own (`.wave-bar`, `span.wave-bar` where the weight must stay).
 *    The ones the sheets still hold are in css-crowd-tag-subjects-baseline.json, sheet by sheet,
 *    as the build ships them. A new one fails with its name; one that is gone fails until the
 *    baseline is lowered (`CSS_CROWD_TAG_RECORD=1 bun run test:focus tests/web/css-crowd-tag-subjects.test.ts`,
 *    which takes entries out and puts none in).
 *
 * 2. A `:has()` on one of the page's big boxes that looks through all of the box
 *    (`.app-content-area:has(.settings-container)`). The rule is tried on one element, but to
 *    answer it the engine looks at every element under that one, and it asks again each time the
 *    box is styled: a box around a chat is styled again whenever a row enters the chat, because a
 *    row that enters can change what a `:has()` sees. Where the thing looked for stands is known:
 *    say so (`:has(> .settings-container)`, which looks at the children only), or have the
 *    component that draws it mark the box (hooks/useSheetMark.ts). The ones left are named in
 *    css-big-box-has-known.json with why each stays.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { simplesOf, splitTop, subjectKey, subjectOf } from '../../web/css-subject-keys'
import { compoundsOf } from './css-state-keys'
import { BUILD_REWRITES, RUNTIME_SHEETS, recorded, shipped, without, type Debt } from './css-subject-debt'

const SRC = path.resolve(__dirname, '../../web/src')
const BASELINE = path.join(__dirname, 'css-crowd-tag-subjects-baseline.json')

/** The tags a page is mostly made of: a rule filed under one of them is tried on a large part of every element styled. */
const CROWD_TAGS: ReadonlySet<string> = new Set(['span', 'div'])

/** The crowd tag a selector is filed under when a tag is the only key of its styled compound, else null. */
function crowdTagOf(complex: string): string | null {
  if (subjectKey(complex).ownBucket !== 'tag') return null
  const tag = simplesOf(subjectOf(complex)).find((s) => s.kind === 'tag')?.name ?? ''
  return CROWD_TAGS.has(tag) ? tag : null
}

describe('crowdTagOf: a styled compound keyed by a span or a div alone', () => {
  it('takes a span or a div with nothing else to file the rule under', () => {
    for (const s of ['.a span', '.a > div', 'span', '.a + div:first-child', '.a span:not(.b)', '.a div::before', '.a SPAN', '.a span:hover', '.a ~ div:nth-child(2)', '.a span:is(*, ._)']) {
      expect(crowdTagOf(s), s).not.toBeNull()
    }
    expect(crowdTagOf('.a span')).toBe('span')
    expect(crowdTagOf('.a > DIV:last-child')).toBe('div')
  })
  it('leaves one with a class, an id or an attribute of its own, and every other tag', () => {
    for (const s of ['.a span.b', '.a div#i', '.a span[data-x]', 'span.b', '.a td', '.a p', '.a svg', '.a li > a', '.span', '.a .div', '.a > *', '.a :is(span, div)', '.a :where(span)']) {
      expect(crowdTagOf(s), s).toBeNull()
    }
  })
  it('leaves a span that only stands before the styled compound', () => {
    for (const s of ['.a span .b', 'div > .b', 'span + .b', 'div .b:hover']) expect(crowdTagOf(s), s).toBeNull()
  })
})

describe('rules filed under span or div alone', () => {
  // As the build ships them: its rewrite writes `.box :is(span, br)` out as `.box span, .box br`.
  const owed: Debt = {}
  for (const s of shipped(BUILD_REWRITES)) {
    if (RUNTIME_SHEETS.has(s.file) || !crowdTagOf(s.selector)) continue
    ;(owed[s.file] ??= []).push(s.selector)
  }
  for (const list of Object.values(owed)) list.sort()

  if (process.env.CSS_CROWD_TAG_RECORD === '1') {
    const add = process.env.CSS_CROWD_TAG_RECORD_ADD === '1'
    const was = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Debt : {}
    const { next, added, dropped } = recorded(was, owed, add)
    fs.writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n')
    console.warn(`css-crowd-tag-subjects-baseline.json: ${dropped.length} taken out${dropped.length ? `:\n  ${dropped.join('\n  ')}` : ''}`)
    if (added.length) console.warn(add
      ? `css-crowd-tag-subjects-baseline.json: ${added.length} PUT IN (CSS_CROWD_TAG_RECORD_ADD=1), each tried on every span or div from now on:\n  ${added.join('\n  ')}`
      : `css-crowd-tag-subjects-baseline.json: ${added.length} NOT put in (a record run only takes out; name the element by a class instead):\n  ${added.join('\n  ')}`)
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Debt
  const count = (d: Debt) => Object.values(d).reduce((n, l) => n + l.length, 0)

  it('reads the sheets: both tags, in more than one sheet', () => {
    const tags = Object.values(owed).flat().map((s) => crowdTagOf(s))
    expect(tags.filter((t) => t === 'span').length).toBeGreaterThan(20)
    expect(tags.filter((t) => t === 'div').length).toBeGreaterThan(2)
    expect(Object.keys(owed).length).toBeGreaterThan(10)
  })

  it('gains none: a new rule on a span or a div names it by a class or an attribute of its own', () => {
    const added = Object.entries(owed).flatMap(([file, list]) => without(list, baseline[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(added, 'these selectors are tried on EVERY span (or div) the page styles, whatever it stands in: nothing but the tag files them. Give the element a class and name it (`.wave-bar`; `span.wave-bar` keeps the weight `.wave span` had). See this file\'s header').toEqual([])
  })

  it('keeps no entry for a selector that is gone: the baseline only shrinks', () => {
    const gone = Object.entries(baseline).flatMap(([file, list]) => without(list, owed[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_CROWD_TAG_RECORD=1 bun run test:focus tests/web/css-crowd-tag-subjects.test.ts').toEqual([])
  })

  it('holds the count the baseline says', () => {
    expect(count(owed)).toBe(count(baseline))
  })

  it('no longer holds the wave of the quick bar, named by its class since 2026-12-21', () => {
    const all = Object.values(owed).flat()
    expect(all.filter((s) => /\.qb-wave\b/.test(s))).toEqual([])
    expect(shipped(BUILD_REWRITES).map((s) => s.selector)).toContain('span.qb-wave-bar')
    expect(crowdTagOf('.qb-wave span')).toBe('span')
    expect(crowdTagOf('span.qb-wave-bar')).toBeNull()
  })
})

// ── A `:has()` on a big box that looks through all of it ─────────────────────────────────────

/**
 * The boxes that hold a whole page, a whole column or a whole chat: a compound that names one of
 * these classes (or the document's root) stands on thousands of elements.
 */
const BIG_BOXES = [
  'html', 'body', ':root', '#root', '.app-shell', '.main-content', '.main-content-row', '.app-content-area', '.main-page-wrapper', '.app-routed-page',
  '.main-page', '.main-page-content-row', '.main-page-sessions-area', '.main-page-session-column', '.popout-root',
  '.open-walnut-fullscreen', '.session-panel', '.session-panel-split', '.session-panel-chat-col', '.session-panel-body', '.session-history',
] as const

/** The names a compound carries, outside every pair of brackets: `.a`, `#b`, `:root`, a tag. */
function namesOf(compound: string): string[] {
  let depth = 0
  let bare = ''
  for (const c of compound) {
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0) bare += c
    if (depth === 0 && (c === ')' || c === ']')) bare += ' '
  }
  return bare.match(/[.#:]?[\w-]+/g) ?? []
}

/**
 * The arguments of each `:has()` that speaks of the element `compound` stands on: one written in the
 * compound itself, or in the last compound of an argument of its `:not()`, `:is()` or `:where()`
 * (`.box:not(:has(.x))` looks through the box as `.box:has(.x)` does).
 */
function hasArguments(compound: string, depth = 0): string[] {
  const out: string[] = []
  for (const s of simplesOf(compound)) {
    if (s.kind !== 'pseudo-class' || s.arg === undefined) continue
    if (s.name === 'has') out.push(...splitTop(s.arg, ','))
    else if ((s.name === 'not' || s.name === 'is' || s.name === 'where') && depth < 8) for (const inner of splitTop(s.arg, ',')) out.push(...hasArguments(subjectOf(inner), depth + 1))
  }
  return out
}

/** True when a `:has()` argument reaches further than a fixed number of steps: it holds a descendant combinator, written or implied at its start. */
function looksThroughAll(argument: string): boolean {
  const parts = compoundsOf(argument.trim())
  if (parts.length === 0) return false
  // The first compound stands under the box unless a combinator opens the argument (`> .x`, `+ .x`).
  const lead = /^[>+~]/.test(argument.trim()) ? argument.trim()[0]! : ' '
  return [lead, ...parts.slice(1).map((p) => p.before)].some((gap) => gap !== '>' && gap !== '+' && gap !== '~')
}

/** The big boxes of `complex` that carry a `:has()` which looks through all of the box, as `box :has(argument)`. */
function bigLooks(complex: string): string[] {
  const out: string[] = []
  for (const { compound } of compoundsOf(complex)) {
    const box = namesOf(compound).find((n) => (BIG_BOXES as readonly string[]).includes(n.toLowerCase()))
    if (!box) continue
    for (const argument of hasArguments(compound)) if (looksThroughAll(argument)) out.push(`${box} :has(${argument})`)
  }
  return out
}

/**
 * What is left, sheet by sheet, in the file beside this test: `{ sheet: { selector: [times, why] } }`.
 * One that is gone fails until it is taken out there; a new one fails with its name.
 */
const LOOKS_FILE = path.join(__dirname, 'css-big-box-has-known.json')
function known(): Record<string, Record<string, [number, string]>> {
  return JSON.parse(fs.readFileSync(LOOKS_FILE, 'utf8')) as Record<string, Record<string, [number, string]>>
}

describe('bigLooks: a :has() on a big box that looks through all of it', () => {
  it('takes a descendant argument on a big box, alone or among others', () => {
    expect(bigLooks('.app-content-area:has(.settings-container)')).toEqual(['.app-content-area :has(.settings-container)'])
    expect(bigLooks('html .open-walnut-fullscreen:has(.session-history[data-review-sidebar="open"])')).toEqual(['.open-walnut-fullscreen :has(.session-history[data-review-sidebar="open"])'])
    expect(bigLooks('html .open-walnut-fullscreen:has(.a.b, .c.d) .x')).toEqual(['.open-walnut-fullscreen :has(.a.b)', '.open-walnut-fullscreen :has(.c.d)'])
    expect(bigLooks('.session-panel-body:has(> .a .b) .session-history')).toEqual(['.session-panel-body :has(> .a .b)'])
    expect(bigLooks('.session-panel:not(:has(.x)) .y')).toEqual(['.session-panel :has(.x)'])
    expect(bigLooks('.session-panel:is(.a:has(.x .y), .b) .z')).toEqual(['.session-panel :has(.x .y)'])
    expect(bigLooks(':root:has(.x)')).toEqual([':root :has(.x)'])
    expect(bigLooks('body.is-x:not(.y):has(.z)')).toEqual(['body :has(.z)'])
  })
  it('leaves an argument that looks a fixed number of steps away', () => {
    for (const s of [
      '.app-content-area:has(> .settings-container, > .app-routed-page > .settings-container)',
      '.session-panel-body:has(> :first-child:not(.session-history))', '.session-history:has(+ .x)', '.session-panel:has(> .a > .b ~ .c)',
    ]) expect(bigLooks(s), s).toEqual([])
  })
  it('leaves a :has() on a box that is not one of the big ones, and a big box with none', () => {
    for (const s of ['.card:has(.x)', '.open-walnut-fullscreen .card:has(.x)', '.app-content-area > .x', '.session-panel[data-x] .y', '.open-walnut-fullscreen-away:has(.x)', '.session-panel-input:has(.x)']) {
      expect(bigLooks(s), s).toEqual([])
    }
  })
})

describe('no new :has() looks through all of a big box', () => {
  const found: Record<string, Record<string, number>> = {}
  for (const s of shipped(false)) {
    if (bigLooks(s.selector).length === 0) continue
    const sheet = (found[s.file] ??= {})
    sheet[s.selector] = (sheet[s.selector] ?? 0) + 1
  }

  it('reads the sheets of web/src', () => {
    expect(fs.existsSync(path.join(SRC, 'styles/fullscreen-tab.css'))).toBe(true)
    expect(shipped(false).filter((s) => /:has\(/.test(s.selector)).length).toBeGreaterThan(200)
  })

  it('finds only the known ones, each as many times as the list says', () => {
    const list = known()
    const fresh = Object.entries(found).flatMap(([file, rules]) => Object.keys(rules).filter((selector) => !list[file]?.[selector]).map((selector) => `${file}: ${selector}`))
    expect(fresh, 'a `:has()` on one of the page\'s big boxes that looks through every element of the box, each time the box is styled. Say where the thing stands (`:has(> .x)`), or have the component that draws it mark the box (web/src/hooks/useSheetMark.ts). See this file\'s header').toEqual([])
    const times = Object.fromEntries(Object.entries(found).flatMap(([file, rules]) => Object.entries(rules).map(([selector, n]) => [`${file}: ${selector}`, n])))
    const named = Object.fromEntries(Object.entries(list).flatMap(([file, rules]) => Object.entries(rules).map(([selector, [n]]) => [`${file}: ${selector}`, n])))
    expect(times, 'a known one that is gone from its sheet, or there once more: css-big-box-has-known.json says how many times each stands').toEqual(named)
  })

  it('gives every known one a reason', () => {
    for (const [file, rules] of Object.entries(known())) for (const [selector, [, why]] of Object.entries(rules)) expect(why.length, `${file}: ${selector}`).toBeGreaterThan(20)
  })

  it('no longer finds the four that looked through a chat or a page each time a row entered it', () => {
    const all = shipped(false).map((s) => s.selector)
    for (const was of [
      'html .open-walnut-fullscreen:has(.session-history[data-review-sidebar="open"])',
      'html .open-walnut-fullscreen:has(.file-content-view.fv-fullscreen, .side-question-popover.open-walnut-fullscreen)',
      '.app-content-area:has(.settings-container)',
      '.main-content-row > .app-content-area:has(.settings-container)',
    ]) {
      expect(bigLooks(was).length, was).toBeGreaterThan(0)
      expect(all, was).not.toContain(was)
    }
    // As they are written now, each is in the sheets and looks through nothing.
    for (const is of [
      'html .open-walnut-fullscreen[data-review-open][data-review-open]',
      'html .open-walnut-fullscreen[data-under-sheet][data-under-sheet]',
      '.app-content-area:has(> .settings-container, > .app-routed-page > .settings-container)',
      '.main-content-row > .app-content-area:has(> .settings-container, > .app-routed-page > .settings-container)',
    ]) {
      expect(all, is).toContain(is)
      expect(bigLooks(is), is).toEqual([])
    }
  })
})
