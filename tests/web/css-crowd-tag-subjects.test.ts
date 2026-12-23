/**
 * Two more kinds of rule that cost a page by its size, beside the rules filed under no key
 * (css-subject-keys.test.ts). Both lists only shrink.
 *
 * 1. A rule whose styled compound names a tag and nothing else (`.wave span`,
 *    `.box > div:first-child`, `.card svg`). An engine files such a rule under the tag, and tries
 *    it on every element of that tag it styles, anywhere on the page (web/css-subject-keys.ts).
 *    For most tags that is a few elements: a rule on `h2` is tried on the headings. Some tags are
 *    what the page is made of, and a rule of something that is not on the page at all, `.qb-wave
 *    span` as it was, is then tried on every span of every row that enters a chat.
 *    Such a tag is a CROWD: its elements are 2 in 100 or more of the elements of the repo's heavy
 *    Home (four long chats and a pinned one), counted four ways: the whole page and the rows of
 *    its first chat, with that chat in its column and in full screen. At that share a family of
 *    fifty rules on the tag costs every element styled one more rule tried, which is what the
 *    guard of the built page counts (tests/e2e/browser/new-row-rule-attempts.spec.ts). Counted
 *    2026-12-22 (19,210 elements on the page, 41,983 with the chat in full screen), the largest of
 *    each tag's four shares, in 100: span 47.75, div 10.38, td 9.87, path 7.27, svg 6.65, button
 *    6.61, code 3.45, rect 3.14, tr 2.71. Under the line and left out: p 1.59, link 1.36 (the
 *    head's, never in a row), polyline 1.32, li 0.99, th 0.99, and every other tag under 0.5.
 *    A rule on a crowd tag names its element by a class or an attribute of its own (`.wave-bar`,
 *    `span.wave-bar` where the weight must stay).
 *    The ones the sheets still hold are in css-crowd-tag-subjects-baseline.json, sheet by sheet,
 *    as the build ships them. A new one fails with its name; one that is gone fails until the
 *    baseline is lowered (`CSS_CROWD_TAG_RECORD=1 bun run test:focus tests/web/css-crowd-tag-subjects.test.ts`,
 *    which takes entries out and puts none in).
 *
 * 2. A `:has()` that looks through all of the element it stands on: its argument holds a
 *    descendant step (`.app-content-area:has(.settings-container)`). The rule is tried on one
 *    element, but to answer it the engine looks at every element under that one, and it asks
 *    again each time that element is styled: a box around a chat is styled again whenever a row
 *    enters the chat, because a row that enters can change what a `:has()` sees. Where the thing
 *    looked for stands is known: say so (`:has(> .settings-container)`, which looks at the
 *    children only), or have the component that draws it mark the element (hooks/useSheetMark.ts).
 *    What it costs is how much stands under the element, and a test of the sheets cannot see the
 *    page: a list of the big boxes' names let a rule by that named the same element by another of
 *    its classes, or inside `:is()`, or stood on a big box the list did not have (2026-12-21). So
 *    every one is listed, whatever it stands on, in css-has-looks-known.json, each with what its
 *    element holds (a small box says so) and how often it stands; the list's count is held here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { simplesOf, splitTop, subjectKey, subjectOf } from '../../web/css-subject-keys'
import { compoundsOf } from './css-state-keys'
import { BUILD_REWRITES, RUNTIME_SHEETS, recorded, shipped, without, type Debt } from './css-subject-debt'

const SRC = path.resolve(__dirname, '../../web/src')
const BASELINE = path.join(__dirname, 'css-crowd-tag-subjects-baseline.json')

/**
 * The tags the page is made of, by the count in this file's header: each is 2 in 100 or more of the
 * heavy page's elements, so a rule filed under one of them is tried on that share of every element
 * styled. A tag joins or leaves this list by a new count, written into the header.
 */
const CROWD_TAGS: ReadonlySet<string> = new Set(['span', 'div', 'td', 'path', 'svg', 'button', 'code', 'rect', 'tr'])

/**
 * How many selectors the baseline holds (2026-12-22: 479; 480 as recorded with the nine tags, less
 * `.ask-walnut-drawer-search-ic svg` once the Ask drawer's search became the search field; 481 while
 * `.thread-list-clear-words > span` of styles/thread-list-bar.css stood, gone with the bar's Clear all; 102 on 2026-12-21, when the list held span and div alone). It only
 * goes down. A record run cannot raise the baseline, but a rule renamed or a sheet moved needs
 * CSS_CROWD_TAG_RECORD_ADD=1, which takes in every new selector the tree holds at that moment: a
 * rename leaves this number as it is, and an addition has to raise it here, where it is read.
 */
const CROWD_TAG_SUBJECTS = 478

/** The crowd tag a selector is filed under when a tag is the only key of its styled compound, else null. */
function crowdTagOf(complex: string): string | null {
  if (subjectKey(complex).ownBucket !== 'tag') return null
  const tag = simplesOf(subjectOf(complex)).find((s) => s.kind === 'tag')?.name ?? ''
  return CROWD_TAGS.has(tag) ? tag : null
}

describe('crowdTagOf: a styled compound keyed by a crowd tag alone', () => {
  it('takes a crowd tag with nothing else to file the rule under', () => {
    for (const s of ['.a span', '.a > div', 'span', '.a + div:first-child', '.a span:not(.b)', '.a div::before', '.a SPAN', '.a span:hover', '.a ~ div:nth-child(2)', '.a span:is(*, ._)']) {
      expect(crowdTagOf(s), s).not.toBeNull()
    }
    expect(crowdTagOf('.a span')).toBe('span')
    expect(crowdTagOf('.a > DIV:last-child')).toBe('div')
    // Each tag of the list, in the forms the sheets write them.
    expect(['.a td', '.a tr:hover', '.card svg', '.card svg path', '.icon rect', '.bar > button', '.a button:disabled', '.md code'].map(crowdTagOf)).toEqual(['td', 'tr', 'svg', 'path', 'rect', 'button', 'button', 'code'])
  })
  it('leaves one with a class, an id or an attribute of its own, and every other tag', () => {
    for (const s of ['.a span.b', '.a div#i', '.a span[data-x]', 'span.b', '.a td.num', '.a svg.icon', '.a button[disabled]', '.a code[data-lang]', '.a p', '.a h2', '.a li', '.a th', '.a li > a', '.span', '.a .div', '.a > *', '.a :is(span, div)', '.a :where(span)']) {
      expect(crowdTagOf(s), s).toBeNull()
    }
  })
  it('leaves a span that only stands before the styled compound', () => {
    for (const s of ['.a span .b', 'div > .b', 'span + .b', 'div .b:hover']) expect(crowdTagOf(s), s).toBeNull()
  })
})

describe('rules filed under a crowd tag alone', () => {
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
      ? `css-crowd-tag-subjects-baseline.json: ${added.length} PUT IN (CSS_CROWD_TAG_RECORD_ADD=1), each tried on every element of its tag from now on:\n  ${added.join('\n  ')}`
      : `css-crowd-tag-subjects-baseline.json: ${added.length} NOT put in (a record run only takes out; name the element by a class instead):\n  ${added.join('\n  ')}`)
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Debt
  const count = (d: Debt) => Object.values(d).reduce((n, l) => n + l.length, 0)

  it('reads the sheets: every crowd tag, in more than one sheet', () => {
    const tags = Object.values(owed).flat().map((s) => crowdTagOf(s))
    expect(tags.filter((t) => t === 'span').length).toBeGreaterThan(20)
    expect(tags.filter((t) => t === 'div').length).toBeGreaterThan(2)
    for (const tag of CROWD_TAGS) expect(tags.filter((t) => t === tag).length, `rules on ${tag}`).toBeGreaterThan(0)
    expect(Object.keys(owed).length).toBeGreaterThan(10)
  })

  it('gains none: a new rule on a crowd tag names its element by a class or an attribute of its own', () => {
    const added = Object.entries(owed).flatMap(([file, list]) => without(list, baseline[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(added, 'these selectors are tried on EVERY element of their tag the page styles, whatever it stands in (a span, a div, a table cell, an icon and its paths, a button, a piece of code: the tags the page is made of): nothing but the tag files them. Give the element a class and name it (`.wave-bar`; `span.wave-bar` keeps the weight `.wave span` had). See this file\'s header').toEqual([])
  })

  it('keeps no entry for a selector that is gone: the baseline only shrinks', () => {
    const gone = Object.entries(baseline).flatMap(([file, list]) => without(list, owed[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_CROWD_TAG_RECORD=1 bun run test:focus tests/web/css-crowd-tag-subjects.test.ts').toEqual([])
  })

  it('holds no more of them than were counted', () => {
    expect(count(owed)).toBe(count(baseline))
    expect(count(baseline), `the baseline holds ${count(baseline)}: lower CROWD_TAG_SUBJECTS to it when one is gone; a new one names its element by a class, it is not added`).toBe(CROWD_TAG_SUBJECTS)
  })

  it('no longer holds the wave of the quick bar, named by its class since 2026-12-21', () => {
    const all = Object.values(owed).flat()
    expect(all.filter((s) => /\.qb-wave\b/.test(s))).toEqual([])
    expect(shipped(BUILD_REWRITES).map((s) => s.selector)).toContain('span.qb-wave-bar')
    expect(crowdTagOf('.qb-wave span')).toBe('span')
    expect(crowdTagOf('span.qb-wave-bar')).toBeNull()
  })
})

// ── A `:has()` that looks through all of the element it stands on ─────────────────────────────

/** The pseudo-classes whose argument is a list of selectors of its own, a `:has()` among them or not. */
const SELECTOR_LISTS: ReadonlySet<string> = new Set(['is', 'where', 'not', 'matches', 'any', '-webkit-any', '-moz-any'])

/** True when a `:has()` argument reaches further than a fixed number of steps: it holds a descendant combinator, written or implied at its start. */
function looksThroughAll(argument: string): boolean {
  const parts = compoundsOf(argument.trim())
  if (parts.length === 0) return false
  // The first compound stands under the element unless a combinator opens the argument (`> .x`, `+ .x`).
  const lead = /^[>+~]/.test(argument.trim()) ? argument.trim()[0]! : ' '
  return [lead, ...parts.slice(1).map((p) => p.before)].some((gap) => gap !== '>' && gap !== '+' && gap !== '~')
}

/**
 * The arguments of every `:has()` of `complex` that look through all of the element the `:has()`
 * stands on: in any compound of the selector, and in any compound of an argument of `:is()`,
 * `:where()` or `:not()`, however deep (`.box:not(:has(.x))` and `:is(.box:has(.x)) .y` look
 * through the box as `.box:has(.x)` does).
 */
function hasLooks(complex: string): string[] {
  const out: string[] = []
  const visit = (selector: string, depth: number): void => {
    for (const { compound } of compoundsOf(selector)) {
      for (const s of simplesOf(compound)) {
        if (s.kind !== 'pseudo-class' || s.arg === undefined) continue
        if (s.name === 'has') out.push(...splitTop(s.arg, ',').filter(looksThroughAll).map((a) => a.trim()))
        else if (SELECTOR_LISTS.has(s.name) && depth < 8) for (const inner of splitTop(s.arg, ',')) visit(inner, depth + 1)
      }
    }
  }
  visit(complex, 0)
  return out
}

/**
 * Every one the sheets hold, sheet by sheet, in the file beside this test:
 * `{ sheet: { selector: [times, why] } }`. One that is gone fails until it is taken out there; a
 * new one fails with its name.
 */
const LOOKS_FILE = path.join(__dirname, 'css-has-looks-known.json')
function known(): Record<string, Record<string, [number, string]>> {
  return JSON.parse(fs.readFileSync(LOOKS_FILE, 'utf8')) as Record<string, Record<string, [number, string]>>
}
/**
 * How many selectors the list holds, counted as often as each stands (2026-12-22: 82, as the list
 * was drawn up; for some hours 86, with two of styles/walnut-agent.css, each standing twice, that
 * came to trunk before the list did and ask a column's children only now). It only goes down: the
 * list is edited by hand, and a new entry there has to raise this number here too.
 */
const HAS_LOOKS = 79

describe('hasLooks: a :has() that looks through all of the element it stands on', () => {
  it('takes a descendant argument, alone or among others, whatever the element is', () => {
    expect(hasLooks('.app-content-area:has(.settings-container)')).toEqual(['.settings-container'])
    expect(hasLooks('html .open-walnut-fullscreen:has(.session-history[data-review-sidebar="open"])')).toEqual(['.session-history[data-review-sidebar="open"]'])
    expect(hasLooks('html .open-walnut-fullscreen:has(.a.b, .c.d) .x')).toEqual(['.a.b', '.c.d'])
    expect(hasLooks('.session-panel-body:has(> .a .b) .session-history')).toEqual(['> .a .b'])
    expect(hasLooks('.card:has(.x)')).toEqual(['.x'])
    expect(hasLooks(':root:has(.x)')).toEqual(['.x'])
    expect(hasLooks('body.is-x:not(.y):has(.z)')).toEqual(['.z'])
    expect(hasLooks('.a:HAS(.x)')).toEqual(['.x'])
    expect(hasLooks('.a:has(> .x, .y)')).toEqual(['.y'])
  })
  it('takes one written inside :not(), :is() or :where(), in the styled compound or before it', () => {
    expect(hasLooks('.session-panel:not(:has(.x)) .y')).toEqual(['.x'])
    expect(hasLooks('.session-panel:is(.a:has(.x .y), .b) .z')).toEqual(['.x .y'])
    expect(hasLooks(':is(.session-panel:has(.x)) .y')).toEqual(['.x'])
    expect(hasLooks(':where(.session-panel:has(.x)) .y')).toEqual(['.x'])
    expect(hasLooks(':not(.session-panel:has(.x)) > .y')).toEqual(['.x'])
    expect(hasLooks('.a :is(.b, :where(.c:not(:has(.x))))')).toEqual(['.x'])
  })
  // 2026-12-21: while the test knew a box as big by a list of names, each of these went by it unseen.
  it('takes the ones a list of big boxes let by: another class of the same element, a name inside :is(), a box not on the list', () => {
    for (const s of [
      '.app-shell-navigation:has(.x)', '.draft-session-panel:has(.x)', '.popout-app:has(.x)',
      ':is(.session-panel, .main-page-chat):has(.x)',
      '.main-page-chat:has(.x)', '.threads-only-view:has(.x)', '.popout-session-interactive:has(.x)', '[data-theme="dark"]:has(.x)',
    ]) expect(hasLooks(s), s).toEqual(['.x'])
  })
  it('leaves an argument that looks a fixed number of steps away, and a selector with no :has()', () => {
    for (const s of [
      '.app-content-area:has(> .settings-container, > .app-routed-page > .settings-container)',
      '.session-panel-body:has(> :first-child:not(.session-history))', '.session-history:has(+ .x)', '.session-panel:has(> .a > .b ~ .c)',
      '.a:has(> :is(.b .c))', '.a[data-x=":has(.x)"]', '.app-content-area > .x', '.session-panel[data-x] .y',
    ]) expect(hasLooks(s), s).toEqual([])
  })
})

describe('no new :has() looks through all of the element it stands on', () => {
  const found: Record<string, Record<string, number>> = {}
  for (const s of shipped(false)) {
    if (hasLooks(s.selector).length === 0) continue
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
    expect(fresh, 'a `:has()` that looks through every element under the one it stands on, each time that one is styled. Say where the thing stands (`:has(> .x)`), or have the component that draws it mark the element (web/src/hooks/useSheetMark.ts). See this file\'s header').toEqual([])
    const times = Object.fromEntries(Object.entries(found).flatMap(([file, rules]) => Object.entries(rules).map(([selector, n]) => [`${file}: ${selector}`, n])))
    const named = Object.fromEntries(Object.entries(list).flatMap(([file, rules]) => Object.entries(rules).map(([selector, [n]]) => [`${file}: ${selector}`, n])))
    expect(times, 'a known one that is gone from its sheet, or there once more: css-has-looks-known.json says how many times each stands').toEqual(named)
  })

  it('holds no more of them than were counted', () => {
    const total = Object.values(known()).flatMap((rules) => Object.values(rules)).reduce((n, [times]) => n + times, 0)
    expect(total, `the list holds ${total}: lower HAS_LOOKS to it when one is gone; a new one is written so that it looks a fixed number of steps away, not added`).toBe(HAS_LOOKS)
  })

  it('gives every known one a reason that says what its element holds', () => {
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
      expect(hasLooks(was).length, was).toBeGreaterThan(0)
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
      expect(hasLooks(is), is).toEqual([])
    }
  })
})
