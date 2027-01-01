/**
 * New chat rows are styled without trying the whole style sheet on each of their elements.
 *
 * 2026-12-16, five long chats open: a history read brought 4,800 to 9,600 new elements in one
 * commit, and Chrome tried 459 selectors on every one of them that name no id, class, attribute or
 * tag in their subject (`.box > *`, `.box :is(span, br)`), none of them about a chat row
 * (web/css-subject-keys.ts). The build now writes a list subject out per argument, and the rest
 * are counted, file by file, in tests/web/css-subject-keys.test.ts.
 *
 * The same recalc resolved 3.54 styles for each of those elements, and 8.03 on a dark page: a rule
 * on a highlight pseudo-element that stands under a selector (`.md-code pre ::selection`, and on a
 * dark page every `[data-theme="dark"] ::highlight(x)`) makes Blink resolve every highlight style
 * again, ::selection and one for each ::highlight name with a rule, for each element the rule
 * matches and for its children, and each of those styles tries the rules filed under no key once
 * more. No such rule is left (web/css-subject-keys.ts highlightRulePlace; the dark ::highlight
 * rules go in bare, web/src/utils/highlight-rules.ts).
 *
 * This is that guard on the built page, by the work the engine does and not by the clock: Home at
 * the user's weight (four long working chats, heavy-page-fixture.ts, the production bundle), a copy
 * of every row of one chat put into its history (new-row-style.ts), and Chrome's own selector
 * statistics for the one style recalc that follows: how many rules it tried for one new element,
 * how many of those were rules filed under no key, and how many styles it resolved for one, on a
 * light page, with dark picked and with a dark system followed. Chromium only: WebKit keeps no
 * such count.
 *
 * The second test holds in both engines: every selector the build rewrote matches exactly the
 * elements the selector it was written as matches, on this page, and a chat's code block and reply
 * paint their selection as they did.
 *
 * The third, in both engines, has the engine judge what the rewrite writes, not the reader the
 * rewrite is built on (selector-judge.ts): as written and as shipped the engine keeps the rule or
 * drops it alike, applies it to the same elements and pseudo-elements, and weighs it the same. It
 * judges web/src's own selectors, selectors at the edge of what the rewrite reads, and selectors
 * written in every form the rewrite's reader takes (tests/web/css-subject-forms.ts, some 2,700 of
 * them taken apart). What the rewrite once wrote wrongly goes to the judge too, and it must fault
 * each one.
 *
 * The fourth reads the build's own style sheets, the ones of packages included: the selectors filed
 * under no key are no more than were counted, and no rule on a highlight pseudo-element stands
 * under a selector but a package's own, named. tests/web/css-subject-keys.test.ts names a new one
 * of web/src; this one also sees a package's, and a build that stopped rewriting.
 *
 * The fifth, in both engines, reads the rules the page itself holds, under each of the four
 * themes, with every highlight name registered: the linked sheets, the ::highlight rules the
 * installer put in, and what packages put in at run time. Under each theme it also reads the
 * colour a selection is painted in on a code block, on a PDF's text layer and anywhere else: the
 * one bare ::selection rule reads it from the element the text is in (--selection-wash).
 *
 * The sixth takes the first test's step with the chat in full screen, where it draws every row it
 * has: the same rows join it, and the styles resolved for one new element stay within the limit
 * Home is held to. A rule that has the rows already there styled again at each new row would
 * cost a chat that long the most. No such rule stands today, so the test puts one into the page
 * and has its own reading go over the limit with it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { BUNDLE_DIR, productionBundleProblem, serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { census, drawWholeChats } from './heavy-page'
import { insertClonedRows, traceSelectorStats } from './new-row-style'
import { JUDGE_PAGE, judgeRewrites, type FaultKind, type Judgement, type RewrittenPair } from './selector-judge'
import { READER_FORMS, declaresNamespace, highlightRulePlace, keySubject, sheetSelectors, splitTop, subjectKey } from '../../../web/css-subject-keys'
import { FORMS, generated } from '../../web/css-subject-forms'

test.use({ viewport: { width: 1600, height: 900 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

const COLUMNS = [...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]]
const PANEL = `.main-page-session-column .session-panel[data-session-id="${COLUMNS[0]}"]`

/**
 * For one new element, read on this fixture (2026-12-17, Chromium 145): 1.15 styles resolved on a
 * light page, 1.15 with dark picked and 1.15 with a dark system followed; 315.1 rules tried, 231.7
 * of them filed under no key.
 * Before the dark ::highlight rules went in bare and the selection rules under a selector left:
 * 3.54 styles on a light page and 8.03 on a dark one, with 1,032 rules tried and 740 of them filed
 * under no key (2026-12-16). Before the build rewrote list subjects too (trunk b1e1e91d62,
 * 2026-12-17): the same styles, 1,517.2 rules tried, 1,236.3 of them filed under no key.
 * The limits leave room for a tenth more, not for a return of either. They stand on that reading,
 * which is from before trunk gave a chat's rows three rules filed under no key (`.session-history > *`
 * and its two kin, exempt by name in tests/web/css-subject-keys.test.ts): the limits were not raised
 * for those three.
 */
const LIMIT = { stylesPerNewElement: 1.27, attemptsPerNewElement: 347, universalAttemptsPerNewElement: 255 }
/**
 * Distinct selectors of the build whose subject carries no key of its own (2026-12-22: 279, as it
 * stood once the rules that named no element were given one; for some hours 280, with one that
 * came to trunk meanwhile, `:where(:has(> .thread-ack-stay-label[data-at-press]))` of
 * styles/thread-ack-stay.css, which names the elements it is for now; 276 since the rule above a
 * docked terminal and the two under an open split left the sheets. The limit before was left
 * at 286 while the build held 281: five could have come in unseen then, seven once the build held
 * 279. 2026-12-17: 286, of them 259 web/src's debt and 12 exempt in css-subject-keys.test.ts, the
 * rest packages'; 459 before the build rewrote list subjects). It only goes down: lower it with
 * the count this test prints, each time it prints less.
 */
const BUILT_UNIVERSAL_SELECTORS = 276
/**
 * The rules of the build on a highlight pseudo-element that stand under a selector, each with why:
 * packages' own. One of web/src has no place here (tests/web/css-subject-keys.test.ts).
 */
const BUILT_HIGHLIGHT_UNDER: Record<string, string> = {
  '.xterm .xterm-accessibility-tree:not(.debug) *::selection': 'the terminal package\'s own rule: it reaches the terminal\'s accessibility tree only',
}
/** The same for the rules a page holds: the build's, and the ones put in at run time. */
const PAGE_HIGHLIGHT_UNDER: Record<string, string> = {
  ...BUILT_HIGHLIGHT_UNDER,
  '.ProseMirror-hideselection *::selection': 'the editor package\'s own rule, put in at run time: it reaches an editor only while a node is selected in it',
  // The three of highlights.css the installer leaves under a selector (tests/web/highlight-rules-guard.test.ts INSTALLED_UNDER).
  '[data-find-boxes] ::highlight(walnut-find)': 'WebKit\'s boxed find: the attribute is set on the one chat being searched, in WebKit only',
  '[data-find-boxes] ::highlight(walnut-find-active)': 'WebKit\'s boxed find: the same chat',
  ':root:not([data-theme]) [data-find-boxes] ::highlight(walnut-find)': 'WebKit\'s boxed find on a page that follows a dark system',
}

/**
 * The themes a page wears: light, dark by the person's pick (`data-theme` on <html>), a dark system
 * followed, and light by the person's pick on a dark system (the one page the system's dark rules
 * must stay out of).
 */
const THEMES = ['light', 'dark picked', 'dark system', 'light picked'] as const
type Theme = (typeof THEMES)[number]
const WORN: Record<Theme, { system: 'light' | 'dark'; picked: 'light' | 'dark' | null }> = {
  light: { system: 'light', picked: null },
  'dark picked': { system: 'light', picked: 'dark' },
  'dark system': { system: 'dark', picked: null },
  'light picked': { system: 'dark', picked: 'light' },
}
async function wear(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ colorScheme: WORN[theme].system })
  await page.evaluate(async (picked) => {
    if (picked) document.documentElement.dataset.theme = picked
    else delete document.documentElement.dataset.theme
    // The theme's own work first (the highlight sheet follows <html>, the page is styled again): two frames.
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    void document.body.offsetHeight
  }, WORN[theme].picked)
}

async function openHeavyHome(page: Page): Promise<void> {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await answerPanelCount(page, '4')
  await seedColumns(page, COLUMNS)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(COLUMNS.length, { timeout: 60_000 })
  // Each chat's window fully drawn, and the page holds still in size.
  await drawWholeChats(page)
  let last = -1
  await expect.poll(async () => { const n = (await census(page)).nodes; const still = n === last; last = n; return still }, { timeout: 120_000, intervals: [2_500] }).toBe(true)
}

test('a chat\'s new rows are styled within the rule attempts per element', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'selector statistics are Chrome\'s')
  await openHeavyHome(page)
  const c = await census(page)
  const stop = await traceSelectorStats(page)
  const cost = await insertClonedRows(page, PANEL)
  const stats = await stop()
  const universal = stats.selectors.filter((s) => { try { return subjectKey(s.selector).blinkBucket === 'universal' } catch { return false } })
  const per = (n: number) => Math.round((n / Math.max(1, stats.elements)) * 10) / 10
  // Per NEW element: the styles the engine resolved for one (its own, and any ::before, ::after or highlight style), and the rules tried in all of them.
  const perNew = (n: number, digits = 1) => Math.round((n / Math.max(1, cost.elements)) * 10 ** digits) / 10 ** digits
  const sum = (list: typeof stats.selectors, of: (s: (typeof stats.selectors)[number]) => number) => list.reduce((n, s) => n + of(s), 0)
  // Matched in full: tried and not turned away at once by the ancestor filter.
  const inFull = (s: (typeof stats.selectors)[number]) => s.attempts - s.fastRejects
  // The styles one new element costs under each theme: the light page above, then the others (a count needs no selector list).
  const styles: Record<string, number> = { light: perNew(stats.elements, 2) }
  for (const theme of THEMES.slice(1)) {
    await wear(page, theme)
    const stopCount = await traceSelectorStats(page, undefined, undefined, false)
    const again = await insertClonedRows(page, PANEL)
    styles[theme] = Math.round(((await stopCount()).elements / Math.max(1, again.elements)) * 100) / 100
  }
  await wear(page, 'light')
  const facts = {
    census: c, rows: cost.rows, newElements: cost.elements, styledElements: stats.elements, recalcs: stats.recalcs,
    stylesPerNewElement: styles, attemptsPerNewElement: perNew(stats.attempts), universalAttemptsPerNewElement: perNew(sum(universal, (s) => s.attempts)),
    attempts: stats.attempts, attemptsPerElement: per(stats.attempts), inFullPerElement: per(sum(stats.selectors, inFull)),
    universalSelectors: universal.length, universalAttempts: sum(universal, (s) => s.attempts), universalAttemptsPerElement: per(sum(universal, (s) => s.attempts)),
    universalInFullPerElement: per(sum(universal, inFull)),
    // The universal rules tried most, with how many the ancestor filter turned away at once.
    mostTried: [...universal].sort((a, b) => b.attempts - a.attempts).slice(0, 12).map((s) => `${s.attempts} (${s.fastRejects} rejected at once) ${s.selector.slice(0, 120)}`),
  }
  console.log('NEW-ROW-RULES ' + JSON.stringify(facts))
  test.info().annotations.push({ type: 'new-row-rules', description: JSON.stringify(facts) })
  // The fixture is at the user's weight, and the recalc read is the one that styled the new rows.
  expect(c.panels, JSON.stringify(facts)).toBeGreaterThanOrEqual(COLUMNS.length)
  expect(cost.elements, `the chat has rows to copy: ${JSON.stringify(facts)}`).toBeGreaterThan(1_000)
  expect(stats.elements, `the recalc styled the new elements: ${JSON.stringify(facts)}`).toBeGreaterThanOrEqual(cost.elements)
  for (const theme of THEMES) expect.soft(styles[theme], `styles resolved per new element on a ${theme} page (limit ${LIMIT.stylesPerNewElement}): a rule on a highlight pseudo-element under a selector adds one for ::selection and one for each ::highlight name, for every element it matches (web/css-subject-keys.ts highlightRulePlace). ${JSON.stringify(facts)}`).toBeLessThanOrEqual(LIMIT.stylesPerNewElement)
  expect.soft(facts.universalAttemptsPerNewElement, `rules filed under no key tried per new element (limit ${LIMIT.universalAttemptsPerNewElement}): ${JSON.stringify(facts)}`).toBeLessThanOrEqual(LIMIT.universalAttemptsPerNewElement)
  expect(facts.attemptsPerNewElement, `rules tried per new element (limit ${LIMIT.attemptsPerNewElement}): ${JSON.stringify(facts)}`).toBeLessThanOrEqual(LIMIT.attemptsPerNewElement)
})

/** True when the rewrite wrote this selector otherwise than it stood. */
const takenApart = (source: string, shipped: string[]) => shipped.length > 1 || shipped[0] !== source.trim()

/** The selectors the build rewrites (web/src's style sheets): as written, and as shipped. */
function rewrittenSelectors(): RewrittenPair[] {
  const src = path.resolve(import.meta.dirname, '../../../web/src')
  const files = (dir: string): string[] => fs.readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    return fs.statSync(p).isDirectory() ? files(p) : p.endsWith('.css') ? [p] : []
  })
  const out = new Map<string, string[]>()
  for (const file of files(src)) {
    const css = fs.readFileSync(file, 'utf8')
    // The build leaves a sheet that declares a namespace as written.
    if (declaresNamespace(css)) continue
    for (const s of sheetSelectors(css)) {
      const shipped = keySubject(s.selector)
      if (takenApart(s.selector, shipped)) out.set(s.selector.trim(), shipped)
    }
  }
  return [...out].map(([source, shipped]) => ({ source, shipped }))
}

/**
 * Selectors at the edge of what the rewrite reads, by what it does with each.
 * LEFT_AS_WRITTEN comes back as it stood: the ones the rewrite once wrote wrongly (an escape, a
 * namespace, an attribute with one, a list after a pseudo-element, an `:nth-*()` formula with a
 * space in it), malformed ones, and forms its reader does not take.
 * TAKEN_APART is rewritten, one of each shape, and each engine judges what was written out.
 * A selector that changes sides fails here: move it knowingly.
 */
const LEFT_AS_WRITTEN = [
  '.x :is(.\\31 0, .b)', '.x :is(.a\\,b, .c)',
  '*|*:is(.a,.b)', 'ns|*:is(.a,.b)', '.x *|*:is(.a, .b)', '.x |*:is(.a,.b)',
  '.x :is([foo|bar], .b)', '.x :is([lang|=en], .b)',
  '.a :is(.b, [x)', '.a :is(.b, .c', '.a :is(.b,, .c)',
  '.x ::before:is(.a, .b)', '.x :before:is(.a, .b)', '.x ::after:is(.a, .b)', '.x ::first-line:is(.a, .b)', '.x ::marker:is(.a, .b)', '.x ::selection:is(.a, .b)',
  '.x :is(.a, .b)::before:hover', '.x :is(.a, .b)::after:hover', '.x :is(.a, .b)::selection:window-inactive', '.x :is(.a::before, .b)',
  '.x :is(li:nth-child(+ 5), .b)', '.x :is(.a:nth-child(+ n), .b)', '.x :is(.a:nth-child( + 5 ), .b)', '.x :is(.a:nth-child(2n + 1), .b)', '.x :is(.a:nth-child(2n+ 1), .b)', '.x :is(.a:nth-child(ODD), .b)',
  '.x :is(.a, *)', '.x :is(:nth-child(2n+1 of .a), .b)', '.x :is(:unknown-thing, .b)', '.x :is(:is(.a, .b), .c)',
  '.x :is(.a, .b)::part(p)', '.x :is(.a, .b)::slotted(.c)',
]
const TAKEN_APART = [
  '.x :is(a:visited, .b)', '.x :is(a:link, .b)',
  '.x :is(.a, #b)', '.x :is(.a, .b.c, #d .e)', '.x :is(a b c, .d)', '.x :is(span, br)', '.x > :is(h1, h2, h3)',
  '.x :is(.a, .b)::before', '.x :is(.a, .b):before', '.x :is(.a, .b)::selection', '.x :is(.a, .b)::highlight(h)', '.x :is(.a, .b):hover', '.x :is(.a, .b):not(.c)',
  '.x :is(.a:has(.b), .c)', '.x :is(.a:focus-visible, .b)',
  '.x :is(.a:nth-child(2n+1), .b)', '.x :is(li:nth-child(+5), .b)', '.x :is(.a:nth-child(-n+3), .b)', '.x :is(.a:nth-last-child(odd), li)',
  '.x :where(.a, .b)', '.x :IS(.a, .b)', '.x :is([data-a="b,c"], .d)', '.x :is(.a, .b) :is(.c, .d)',
]
/**
 * Rewrites that are wrong, each with the faults the judge must find in it (`null`: some fault,
 * which one is the engine's business). First what the rewrite itself wrote before it left these
 * selectors alone: an escape read as a tag, a namespace bar and an attribute's prefix dropped, a
 * list moved in front of the pseudo-element it followed, and the weight of an `:nth-*()` argument
 * the engine forgives away given to the others. Then one plain wrong rewrite of each kind, so the
 * judge is known to tell each apart: heavier, lighter, an argument lost, a pseudo-element lost and
 * one added.
 */
const WRONGLY_WRITTEN: Array<RewrittenPair & { faults: FaultKind[] | null }> = [
  { source: '.x :is(.\\31 0, .b)', shipped: ['.x 0:where(.\\31 0):is(*, ._)', '.x .b:is(*, _)'], faults: ['kept'] },
  { source: '*|*:is(.a,.b)', shipped: ['.a|*', '.b|*'], faults: ['kept'] },
  { source: '.x *|*:is(.a, .b)', shipped: ['.x .a|*', '.x .b|*'], faults: ['kept'] },
  { source: '.x :is([foo|bar], .b)', shipped: ['.x [foo|bar]', '.x .b'], faults: ['kept'] },
  { source: '.x ::before:is(.a, .b)', shipped: ['.x .a::before', '.x .b::before'], faults: null },
  { source: '.x :before:is(.a, .b)', shipped: ['.x .a:before', '.x .b:before'], faults: null },
  { source: '.x ::selection:is(.a, .b)', shipped: ['.x .a::selection', '.x .b::selection'], faults: null },
  { source: '.x :is(li:nth-child(+ 5), .b)', shipped: ['.x li:where(li:nth-child(+ 5)):is(*, ._)', '.x .b:is(*, _)'], faults: ['weighs'] },
  { source: '.x :is(.a:nth-child(+ n), .b)', shipped: ['.x .a:where(.a:nth-child(+ n)):is(*, ._)', '.x .b:is(*, ._)'], faults: ['weighs'] },
  { source: '.x :is(li:unknown-thing, .b)', shipped: ['.x li:where(li:unknown-thing):is(*, ._)', '.x .b:is(*, _)'], faults: ['weighs'] },
  { source: '.x :is(.a, .b)', shipped: ['.x .a.a', '.x .b.b'], faults: ['weighs'] },
  { source: '.x :is(.a, #i)', shipped: ['.x .a', '.x #i'], faults: ['weighs'] },
  { source: '.x :is(.a, .b)', shipped: ['.x .a'], faults: ['applies'] },
  { source: '.x :is(.a, .b)::before', shipped: ['.x .a::before'], faults: ['applies'] },
  { source: '.x :is(.a, .b)::before', shipped: ['.x .a', '.x .b'], faults: ['applies', 'ends'] },
  { source: '.x :is(.a, .b)', shipped: ['.x .a::after', '.x .b::after'], faults: ['applies', 'ends'] },
]
/** The selection colour of a code block (web/src/styles/code-block.css). */
const CODE_WASH = 'rgba(56, 139, 253, 0.45)'

test('every selector the build rewrote matches the elements its source matches', async ({ page, browserName }) => {
  await openHeavyHome(page)
  const pairs = rewrittenSelectors()
  expect(pairs.length, 'the build rewrites list subjects').toBeGreaterThan(100)
  const result = await page.evaluate((pairs) => {
    // A pseudo-element names no element of its own: the element it hangs on is what is matched.
    const host = (s: string) => s.replace(/::?(?:before|after|selection|placeholder|marker|first-line|first-letter|-webkit-[\w-]+|-moz-[\w-]+)(?:\([^)]*\))?$/, '')
    const bad: string[] = []
    let matched = 0
    let compared = 0
    for (const { source, shipped } of pairs) {
      let was: Element[]
      try { was = [...document.querySelectorAll(host(source) || '*')] } catch { continue }
      compared++
      const now = new Set<Element>()
      try { for (const s of shipped) for (const el of document.querySelectorAll(host(s) || '*')) now.add(el) } catch (e) { bad.push(`${source}: a shipped selector does not parse: ${String(e)}`); continue }
      matched += was.length
      if (was.length !== now.size || was.some((el) => !now.has(el))) bad.push(`${source}: ${was.length} elements as written, ${now.size} as shipped (${shipped.join(' , ')})`)
    }
    return { bad, matched, compared }
  }, pairs)
  // A chat's own rows: a selection in a code block is painted in the code block's colour, one in a reply in the page's.
  const selection = await page.evaluate((panel) => {
    const wash = (el: Element) => getComputedStyle(el, '::selection').backgroundColor
    const code = [...document.querySelectorAll(`${panel} .md-code pre, ${panel} .md-code pre *`)]
    const reply = document.querySelector(`${panel} .markdown-body > p`)
    const probe = document.createElement('i')
    probe.style.backgroundColor = `color-mix(in srgb, ${reply ? getComputedStyle(reply).getPropertyValue('--accent') : 'red'} 28%, transparent)`
    document.body.append(probe)
    const accentMix = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { codeElements: code.length, codeWashes: [...new Set(code.map(wash))], reply: reply ? wash(reply) : 'no reply paragraph', accentMix }
  }, PANEL)
  console.log('REWRITE-MATCHES ' + JSON.stringify({ browserName, selectors: pairs.length, shipped: pairs.reduce((n, p) => n + p.shipped.length, 0), compared: result.compared, elementsMatched: result.matched, differing: result.bad.length, selection }))
  expect(result.compared, 'the engine parsed the selectors as written').toBeGreaterThan(pairs.length * 0.9)
  expect(result.matched, 'some rewritten selectors match elements of this page').toBeGreaterThan(0)
  expect(result.bad).toEqual([])
  expect(selection.codeElements, `the chat shows a code block: ${JSON.stringify(selection)}`).toBeGreaterThan(0)
  expect(selection.codeWashes, 'a selection in a code block, on the block and on everything in it').toEqual([CODE_WASH])
  expect(selection.reply, `a selection in a reply paragraph is painted in the page's colour: ${JSON.stringify(selection)}`).toBe(selection.accentMix)
  expect(selection.accentMix, JSON.stringify(selection)).not.toBe(CODE_WASH)
})

test('each engine keeps, applies and weighs what the build writes out as it does the selector written', async ({ page, browserName }) => {
  await page.setContent(JUDGE_PAGE)
  // The weight the rewrite makes up with `:is(*, P)` is P's, as this engine counts it: a selector
  // written that way ties with a plain one of the weight claimed, so whichever rule comes later wins.
  const weights = await page.evaluate(() => {
    const cases: Array<{ made: string; plain: string }> = [
      { made: 'i.zq-k:is(*, ._)', plain: 'i.zq-k.zq-k' },
      { made: 'i.zq-k:is(*, _)', plain: 'html i.zq-k' },
      { made: 'i.zq-k:is(*, #_)', plain: 'i.zq-k#zq-t' },
      { made: 'i.zq-k:is(*, _ _)', plain: 'html body i.zq-k' },
      { made: 'i.zq-k:is(*, _._)', plain: 'html i.zq-k.zq-k' },
      { made: 'i.zq-k:where(body i.zq-k):is(*, ._._)', plain: 'i.zq-k.zq-k.zq-k' },
    ]
    const el = document.createElement('i')
    el.className = 'zq-k'
    el.id = 'zq-t'
    document.body.append(el)
    const sheet = document.createElement('style')
    document.head.append(sheet)
    const read = (css: string) => { sheet.textContent = css; return getComputedStyle(el).getPropertyValue('--zq-weight').trim() }
    const bad: string[] = []
    for (const c of cases) {
      const madeLater = read(`${c.plain}{--zq-weight:plain} ${c.made}{--zq-weight:made}`)
      const plainLater = read(`${c.made}{--zq-weight:made} ${c.plain}{--zq-weight:plain}`)
      if (madeLater !== 'made' || plainLater !== 'plain') bad.push(`${c.made} against ${c.plain}: written later it reads "${madeLater}", written earlier "${plainLater}"`)
    }
    el.remove()
    sheet.remove()
    return { cases: cases.length, bad }
  })
  // web/src's own selectors, the ones the build takes apart.
  const pairs = rewrittenSelectors()
  const sheets = await judgeRewrites(page, pairs)
  // The edge of what the rewrite reads.
  const apart = TAKEN_APART.map((source) => ({ source, shipped: keySubject(source) }))
  const edge = await judgeRewrites(page, apart)
  // Every form the rewrite's reader takes, written at every place of a list subject (tests/web/css-subject-forms.ts).
  const made = generated().map((g) => ({ form: g.form, source: g.selector, shipped: keySubject(g.selector) })).filter((g) => takenApart(g.source, g.shipped))
  const distinct = [...new Map(made.map((g) => [g.source, { source: g.source, shipped: g.shipped }])).values()]
  const forms = await judgeRewrites(page, distinct)
  // The judge itself: it faults every wrong rewrite, in the way named.
  const wrong = await judgeRewrites(page, WRONGLY_WRITTEN)
  const found = (n: number) => [...new Set(wrong.faults.filter((f) => f.pair === n).map((f) => f.kind))].sort()
  const wrongly = (n: number, faults: string) => `${WRONGLY_WRITTEN[n]!.source} written as ${WRONGLY_WRITTEN[n]!.shipped.join(' , ')}: ${faults}`

  const said = (j: Judgement) => j.faults.slice(0, 30).map((f) => `[${f.kind}] ${f.source}: ${f.says}`)
  const facts = (j: Judgement, list: RewrittenPair[]) => ({ pairs: j.pairs, compared: j.compared, droppedAlike: j.droppedAlike.slice(0, 60).map((n) => list[n]!.source), applying: j.applying, applyingToPseudo: j.applyingToPseudo, shipped: j.shipped, shippedMatching: j.shippedMatching, weighed: j.weighed, elements: j.elements, faults: j.faults.length, ms: j.ms })
  console.log('REWRITE-JUDGED ' + JSON.stringify({
    browserName, weightCases: weights.cases, weightsOff: weights.bad.length,
    sheets: facts(sheets, pairs), edge: facts(edge, apart), forms: { ...facts(forms, distinct), readerForms: READER_FORMS.length, generated: made.length },
    wrong: WRONGLY_WRITTEN.map((_, n) => wrongly(n, found(n).join(', ') || 'no fault')),
  }))
  expect(weights.bad, 'the weight of :is(*, P) as this engine counts it').toEqual([])
  // The judge is not blind: each wrong rewrite is faulted, and in its own way.
  expect(
    WRONGLY_WRITTEN.map((w, n) => wrongly(n, found(n).length === 0 ? 'no fault' : w.faults === null ? 'some fault' : found(n).join(', '))),
    'a wrong rewrite, and the faults the judge finds in it',
  ).toEqual(WRONGLY_WRITTEN.map((w, n) => wrongly(n, w.faults === null ? 'some fault' : [...w.faults].sort().join(', '))))
  // web/src: every selector the build takes apart.
  expect(pairs.length, 'the build rewrites list subjects').toBeGreaterThan(100)
  expect(said(sheets), 'a selector of web/src as the build ships it: this engine keeps it or drops it, ends it and weighs it as it does the selector written').toEqual([])
  expect(sheets.droppedAlike.map((n) => pairs[n]!.source), 'a selector of web/src this engine drops whole as written: its rule is dead here, and the rewrite must leave such a rule alone').toEqual([])
  expect(sheets.weighed, 'the engine weighed the shipped selectors').toBeGreaterThan(pairs.reduce((n, p) => n + p.shipped.length, 0) * 0.9)
  // The edge: what must come back as written does, and what is taken apart is judged.
  expect(LEFT_AS_WRITTEN.filter((source) => takenApart(source, keySubject(source))), 'a selector the rewrite must leave as written').toEqual([])
  expect(apart.filter((p) => !takenApart(p.source, p.shipped)).map((p) => p.source), 'a selector of a shape the rewrite takes apart, left as written').toEqual([])
  expect(said(edge), 'a selector at the edge of what the rewrite reads, as shipped against as written').toEqual([])
  expect(edge.droppedAlike.map((n) => apart[n]!.source), 'a selector at the edge that this engine drops as written: nothing was compared').toEqual([])
  // The forms: the table names what the reader takes, every form has selectors the rewrite took apart, and each is judged.
  expect([...new Set(FORMS.map((row) => row.form))].sort(), 'tests/web/css-subject-forms.ts names the forms the strict reader takes (web/css-subject-keys.ts READER_FORMS), no more and no fewer').toEqual([...READER_FORMS].sort())
  expect(READER_FORMS.filter((form) => !made.some((g) => g.form === form)), 'a form the reader takes with no generated selector the rewrite took apart: no engine judges it').toEqual([])
  expect(distinct.length, 'selectors generated and taken apart').toBeGreaterThan(2_000)
  expect(said(forms), 'a generated selector as shipped against as written').toEqual([])
  expect(forms.droppedAlike.map((n) => distinct[n]!.source), 'a generated selector this engine drops whole as written: the rewrite must leave such a rule alone (outside :is() and :where() the reader takes only what every engine reads)').toEqual([])
  expect(forms.applying, `the judge's document holds elements the generated selectors apply to: ${JSON.stringify(facts(forms, distinct))}`).toBeGreaterThan(forms.compared * 0.8)
  expect(forms.applyingToPseudo, 'and a ::before or an ::after one of them applies to').toBeGreaterThan(0)
  expect(forms.shippedMatching, 'and elements most of the shipped selectors match').toBeGreaterThan(forms.shipped * 0.7)
})

test('the build\'s style sheets hold no more selectors filed under no key than counted', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'the files are the same for both engines: read once')
  const problem = productionBundleProblem()
  if (problem && process.env.CI) throw new Error(problem)
  test.skip(!!problem, problem ?? '')
  const dir = path.join(process.env.PW_BUILT_SPA === '1' ? process.env.WALNUT_WEB_STATIC_DIR ?? BUNDLE_DIR : BUNDLE_DIR, 'assets')
  const universal = new Map<string, string>()
  let selectors = 0
  // Rules on a highlight pseudo-element: all of them, and the ones under a selector.
  let highlightRules = 0
  const under = new Map<string, string>()
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort()) {
    for (const s of sheetSelectors(fs.readFileSync(path.join(dir, file), 'utf8'))) {
      selectors++
      // By the subject's own key: what every engine files on, also one that does not look inside `:where()`.
      if (subjectKey(s.selector).ownBucket === 'universal' && !universal.has(s.selector)) universal.set(s.selector, file)
      const place = highlightRulePlace(s.selector)
      if (place) highlightRules++
      if (place === 'under') under.set(s.selector.replace(/\s+/g, ' ').trim(), file)
    }
  }
  console.log('BUILT-UNIVERSAL ' + JSON.stringify({ dir, selectors, universal: universal.size, limit: BUILT_UNIVERSAL_SELECTORS, highlightRules, highlightRulesUnderASelector: [...under.keys()] }))
  expect(selectors, 'the build has style sheets').toBeGreaterThan(5_000)
  expect(highlightRules, 'the build has rules on a highlight pseudo-element (the app\'s ::selection)').toBeGreaterThan(0)
  expect.soft([...under].filter(([selector]) => !(selector in BUILT_HIGHLIGHT_UNDER)).map(([selector, file]) => `${file}: ${selector}`), 'a rule on a highlight pseudo-element under a selector: the browser resolves every highlight style again for each element it matches and for its children (web/css-subject-keys.ts highlightRulePlace). Write the pseudo-element alone and carry what differs in a custom property (--selection-wash, styles/globals.css)').toEqual([])
  expect(universal.size, `selectors the browser tries on every element (their subject has no id, class, attribute or tag): ${universal.size}, counted ${BUILT_UNIVERSAL_SELECTORS}. tests/web/css-subject-keys.test.ts names a new one of web/src; \`bun scripts/css-universal-rules.ts ${dir}\` lists them all`).toBeLessThanOrEqual(BUILT_UNIVERSAL_SELECTORS)
})

/**
 * The colour a selection is painted in, read from the engine on elements with the app's own class
 * names: a reply's paragraph, a code block and what is in it, a PDF's text layer and what is in it
 * (a span and a line break, which pdf.js makes; another element, which it does not). `accentMix`
 * and `pdfWash` are what the two colours of the sheets come to in this engine, read off an element
 * painted with them (globals.css, pdf-preview.css).
 */
async function selectionWashes(page: Page): Promise<Record<'reply' | 'pre' | 'code' | 'pdfSpan' | 'pdfBreak' | 'pdfLayer' | 'pdfOther' | 'accentMix' | 'pdfWash', string>> {
  return page.evaluate(() => {
    const box = document.createElement('div')
    box.innerHTML = '<div class="markdown-body"><p>reply</p><div class="md-code"><pre><code><span>code</span></code></pre></div></div><div class="fv-pdf-text"><span>pdf</span><br><div>other</div></div><i></i><i></i>'
    document.body.append(box)
    const [accent, pdf] = [...box.querySelectorAll<HTMLElement>(':scope > i')]
    accent!.style.backgroundColor = 'color-mix(in srgb, var(--accent) 28%, transparent)'
    pdf!.style.backgroundColor = '#4080ff55'
    const wash = (selector: string) => getComputedStyle(box.querySelector(selector)!, '::selection').backgroundColor
    const out = {
      reply: wash('.markdown-body > p'), pre: wash('.md-code pre'), code: wash('.md-code pre span'),
      pdfSpan: wash('.fv-pdf-text > span'), pdfBreak: wash('.fv-pdf-text > br'), pdfLayer: wash('.fv-pdf-text'), pdfOther: wash('.fv-pdf-text > div'),
      accentMix: getComputedStyle(accent!).backgroundColor, pdfWash: getComputedStyle(pdf!).backgroundColor,
    }
    box.remove()
    return out
  })
}

test('no rule of the page stands under a selector before a highlight pseudo-element, in any theme', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await loadHome(page)
  // Every highlight name of highlights.css registered, so the installer has put every family's rules in.
  const names = [...new Set([...fs.readFileSync(path.resolve(import.meta.dirname, '../../../web/src/styles/highlights.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/::highlight\(\s*([\w-]+)\s*\)/g)].map((m) => m[1]!))]
  expect(names.length, 'highlights.css names highlights').toBeGreaterThan(20)
  await page.evaluate((names) => {
    const registry = (CSS as unknown as { highlights: Map<string, unknown> }).highlights
    const Highlight = (window as unknown as { Highlight: new () => unknown }).Highlight
    for (const name of names) registry.set(name, new Highlight())
  }, names)
  const bad: string[] = []
  // An engine may write `X *::selection` back as `X ::selection`: the named rules are known either way.
  const written = (selector: string) => selector.replace(/\*(?=::)/g, '').replace(/\s+/g, ' ').trim()
  const named = new Set(Object.keys(PAGE_HIGHLIGHT_UNDER).map(written))
  // installed: the rules the installer put in; of them the ones that stand alone, outside and inside the system's dark media query.
  const read: Record<string, { rules: number; highlightRules: number; installed: number; aloneBare: number; aloneInDarkMedia: number; under: string[] }> = {}
  const washes: Record<string, Awaited<ReturnType<typeof selectionWashes>>> = {}
  for (const theme of THEMES) {
    await wear(page, theme)
    washes[theme] = await selectionWashes(page)
    const rules = await page.evaluate(() => {
      const out: Array<{ sheet: string; selector: string; darkMedia: boolean }> = []
      const walk = (owner: { cssRules?: CSSRuleList }, sheet: string, darkMedia: boolean) => {
        let list: CSSRuleList | undefined
        try { list = owner.cssRules } catch { return }
        for (const rule of list ?? []) {
          const selector = (rule as CSSStyleRule).selectorText
          if (typeof selector === 'string') out.push({ sheet, selector, darkMedia })
          walk(rule as unknown as { cssRules?: CSSRuleList }, sheet, darkMedia || /prefers-color-scheme:\s*dark/.test((rule as CSSMediaRule).conditionText ?? ''))
        }
      }
      for (const sheet of document.styleSheets) {
        const node = sheet.ownerNode as HTMLElement | null
        walk(sheet, sheet.href ? sheet.href.replace(/^.*\//, '') : node?.hasAttribute('data-walnut-highlights') ? 'the installed ::highlight rules' : 'a <style> of the page', false)
      }
      return out
    })
    const highlight = rules.flatMap((r) => splitTop(r.selector, ',').map((selector) => ({ sheet: r.sheet, darkMedia: r.darkMedia, selector: selector.replace(/\s+/g, ' ').trim(), place: highlightRulePlace(selector) }))).filter((r) => r.place)
    const under = highlight.filter((r) => r.place === 'under')
    const installed = highlight.filter((r) => r.sheet === 'the installed ::highlight rules')
    const alone = installed.filter((r) => r.place === 'alone')
    read[theme] = { rules: rules.length, highlightRules: highlight.length, installed: installed.length, aloneBare: alone.filter((r) => !r.darkMedia).length, aloneInDarkMedia: alone.filter((r) => r.darkMedia).length, under: under.map((r) => r.selector) }
    for (const r of under) if (!named.has(written(r.selector))) bad.push(`${theme} page, ${r.sheet}: ${r.selector}`)
  }
  await wear(page, 'light')
  console.log('PAGE-HIGHLIGHT-RULES ' + JSON.stringify({ browserName, names: names.length, read, bad: bad.length, washes }))
  // The check saw the installed rules: the light ones under every theme, and the dark ones where their theme has them: in the
  // system's dark media query while the page follows the system, bare and outside it once dark is picked, as many either way.
  const [light, picked, system, lightPicked] = [read.light!, read['dark picked']!, read['dark system']!, read['light picked']!]
  expect(light.installed, JSON.stringify(read)).toBeGreaterThanOrEqual(names.length)
  expect(light.aloneInDarkMedia, JSON.stringify(read)).toBeGreaterThan(0)
  expect(picked.aloneInDarkMedia, JSON.stringify(read)).toBe(0)
  expect(picked.aloneBare - light.aloneBare, JSON.stringify(read)).toBe(light.aloneInDarkMedia)
  expect({ aloneBare: system.aloneBare, aloneInDarkMedia: system.aloneInDarkMedia }, JSON.stringify(read)).toEqual({ aloneBare: light.aloneBare, aloneInDarkMedia: light.aloneInDarkMedia })
  // Light picked on a dark system: the light rules alone, none of the system's dark ones.
  expect({ aloneBare: lightPicked.aloneBare, aloneInDarkMedia: lightPicked.aloneInDarkMedia }, JSON.stringify(read)).toEqual({ aloneBare: light.aloneBare, aloneInDarkMedia: 0 })
  expect(bad, 'a rule on a highlight pseudo-element under a selector: the browser resolves every highlight style again (::selection and each ::highlight name with a rule) for each element it matches and for its children, on every style recalc (web/css-subject-keys.ts highlightRulePlace)').toEqual([])
  // The one bare ::selection rule paints what the rules under a selector painted: the colour is read from the element the text is in.
  for (const theme of THEMES) {
    const wash = washes[theme]!
    const said = `${theme} page: ${JSON.stringify(wash)}`
    expect.soft(wash.accentMix, `the page's own selection colour is a colour, and not the code block's or the PDF's. ${said}`).not.toMatch(/^$|^rgba\(0, 0, 0, 0\)$/)
    expect.soft([wash.accentMix === CODE_WASH, wash.accentMix === wash.pdfWash, wash.pdfWash === CODE_WASH], said).toEqual([false, false, false])
    expect.soft({ pre: wash.pre, code: wash.code }, `a selection in a code block (--selection-wash, code-block.css). ${said}`).toEqual({ pre: CODE_WASH, code: CODE_WASH })
    expect.soft({ span: wash.pdfSpan, lineBreak: wash.pdfBreak }, `a selection in a PDF's text, on a run of text and on a line break (--selection-wash, pdf-preview.css). ${said}`).toEqual({ span: wash.pdfWash, lineBreak: wash.pdfWash })
    expect.soft({ reply: wash.reply, pdfLayer: wash.pdfLayer, pdfOther: wash.pdfOther }, `a selection anywhere else, the text layer itself and an element in it pdf.js does not make included, is painted in the page's colour. ${said}`).toEqual({ reply: wash.accentMix, pdfLayer: wash.accentMix, pdfOther: wash.accentMix })
  }
})

/**
 * A rule that has every row already in a chat styled again when a row joins them: a place counted
 * from the end, standing before the element the rule styles (how the engine comes to that:
 * tests/web/css-positional-subject-ratchet.test.ts). No style sheet holds it. The test below puts
 * it into the page to show that its reading sees such a rule.
 */
const STYLES_OLD_ROWS_AGAIN = '.session-history > :nth-last-child(n + 2) span { outline-color: currentColor; }'

test('a chat in full screen styles its new rows alone, as its column on Home does', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the count of styled elements is Chrome\'s')
  await openHeavyHome(page)
  const panel = page.locator(PANEL)
  /** The chat's last `rows` rows join it once more (every row it draws when none is named): the styles resolved for one new element. */
  const step = async (rows?: number) => {
    const stop = await traceSelectorStats(page, undefined, undefined, false)
    const cost = await insertClonedRows(page, PANEL, 1, rows)
    const styled = (await stop()).elements
    return { rows: cost.rows, newElements: cost.elements, styledElements: styled, stylesPerNewElement: Math.round((styled / Math.max(1, cost.elements)) * 100) / 100 }
  }
  const home = await step()
  await panel.locator('.session-panel-expand').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  // In full screen the chat draws every row it has, and the page holds still in size.
  await drawWholeChats(page)
  let last = -1
  await expect.poll(async () => { const n = (await census(page)).nodes; const still = n === last; last = n; return still }, { timeout: 120_000, intervals: [2_500] }).toBe(true)
  const drawn = await panel.locator('.session-history > *').count()
  // The step Home took: the same count of rows, the chat's last ones.
  const full = await step(home.rows)
  await page.addStyleTag({ content: STYLES_OLD_ROWS_AGAIN })
  const withOldRowsStyledAgain = await step(home.rows)
  const facts = { home, rowsDrawnInFullScreen: drawn, full, withOldRowsStyledAgain }
  console.log('NEW-ROW-FULL-SCREEN ' + JSON.stringify(facts))
  test.info().annotations.push({ type: 'new-row-full-screen', description: JSON.stringify(facts) })
  const said = JSON.stringify(facts)
  expect(home.newElements, `the chat has rows to copy: ${said}`).toBeGreaterThan(1_000)
  expect(drawn, `in full screen the chat draws more rows than its column did, so there are rows a new one could have styled again: ${said}`).toBeGreaterThan(home.rows * 2)
  expect(full.rows, `the step in full screen is the step on Home: ${said}`).toBe(home.rows)
  expect(full.styledElements, `the recalc styled the new elements: ${said}`).toBeGreaterThanOrEqual(full.newElements)
  expect.soft(home.stylesPerNewElement, `styles resolved per new element, the chat in its column on Home (limit ${LIMIT.stylesPerNewElement}): ${said}`).toBeLessThanOrEqual(LIMIT.stylesPerNewElement)
  expect.soft(full.stylesPerNewElement, `styles resolved per new element, the chat in full screen (limit ${LIMIT.stylesPerNewElement}, the one Home is held to): over it, a new row has rows already in the chat styled again, and in full screen the chat draws every row it has. ${said}`).toBeLessThanOrEqual(LIMIT.stylesPerNewElement)
  expect(withOldRowsStyledAgain.stylesPerNewElement, `the reading sees a rule that styles the rows already there again (\`${STYLES_OLD_ROWS_AGAIN}\`, put into the page): ${said}`).toBeGreaterThan(LIMIT.stylesPerNewElement)
})
