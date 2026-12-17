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
 * elements the selector it was written as matches, on this page, and the weight the rewrite makes
 * up with `:is(*, P)` is the weight the engine counts.
 *
 * The third reads the build's own style sheets, the ones of packages included: the selectors filed
 * under no key are no more than were counted, and no rule on a highlight pseudo-element stands
 * under a selector but a package's own, named. tests/web/css-subject-keys.test.ts names a new one
 * of web/src; this one also sees a package's, and a build that stopped rewriting.
 *
 * The fourth, in both engines, reads the rules the page itself holds, under each of the three
 * themes, with every highlight name registered: the linked sheets, the ::highlight rules the
 * installer put in, and what packages put in at run time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { BUNDLE_DIR, productionBundleProblem, serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { census } from './heavy-page'
import { insertClonedRows, traceSelectorStats } from './new-row-style'
import { highlightRulePlace, keySubject, sheetSelectors, splitTop, subjectKey } from '../../../web/css-subject-keys'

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
 * Distinct selectors of the build whose subject carries no key of its own (2026-12-17: 286; of
 * them 259 are web/src's debt and 12 exempt in css-subject-keys.test.ts, the rest packages'; 459
 * before the build rewrote list subjects). It only goes down: lower it with the count this test prints.
 */
const BUILT_UNIVERSAL_SELECTORS = 286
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

/** The themes a page wears: light, dark by the person's pick (`data-theme` on <html>), and a dark system followed. */
const THEMES = ['light', 'dark picked', 'dark system'] as const
type Theme = (typeof THEMES)[number]
async function wear(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ colorScheme: theme === 'dark system' ? 'dark' : 'light' })
  await page.evaluate(async (picked) => {
    if (picked) document.documentElement.dataset.theme = 'dark'
    else delete document.documentElement.dataset.theme
    // The theme's own work first (the highlight sheet follows <html>, the page is styled again): two frames.
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    void document.body.offsetHeight
  }, theme === 'dark picked')
}

async function openHeavyHome(page: Page): Promise<void> {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await answerPanelCount(page, '4')
  await seedColumns(page, COLUMNS)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(COLUMNS.length, { timeout: 60_000 })
  // Each chat's window fully drawn (it grows a step a frame): the page holds still in size.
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
  // The styles one new element costs under each theme: the light page above, then the two dark ones (a count needs no selector list).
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

/** The selectors the build rewrites (web/src's style sheets): as written, and as shipped. */
function rewrittenSelectors(): Array<{ source: string; shipped: string[] }> {
  const src = path.resolve(import.meta.dirname, '../../../web/src')
  const files = (dir: string): string[] => fs.readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    return fs.statSync(p).isDirectory() ? files(p) : p.endsWith('.css') ? [p] : []
  })
  const out = new Map<string, string[]>()
  for (const file of files(src)) {
    for (const s of sheetSelectors(fs.readFileSync(file, 'utf8'))) {
      const shipped = keySubject(s.selector)
      if (shipped.length > 1 || shipped[0] !== s.selector.trim()) out.set(s.selector.trim(), shipped)
    }
  }
  return [...out].map(([source, shipped]) => ({ source, shipped }))
}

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
  console.log('REWRITE-MATCHES ' + JSON.stringify({ browserName, selectors: pairs.length, compared: result.compared, elementsMatched: result.matched, differing: result.bad.length, weightCases: weights.cases, weightsOff: weights.bad.length }))
  expect(result.compared, 'the engine parsed the selectors as written').toBeGreaterThan(pairs.length * 0.9)
  expect(result.matched, 'some rewritten selectors match elements of this page').toBeGreaterThan(0)
  expect(result.bad).toEqual([])
  expect(weights.bad, 'the weight of :is(*, P) as this engine counts it').toEqual([])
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
  for (const theme of THEMES) {
    await wear(page, theme)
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
  console.log('PAGE-HIGHLIGHT-RULES ' + JSON.stringify({ browserName, names: names.length, read, bad: bad.length }))
  // The check saw the installed rules: the light ones under every theme, and the dark ones where their theme has them: in the
  // system's dark media query while the page follows the system, bare and outside it once dark is picked, as many either way.
  const [light, picked, system] = [read.light!, read['dark picked']!, read['dark system']!]
  expect(light.installed, JSON.stringify(read)).toBeGreaterThanOrEqual(names.length)
  expect(light.aloneInDarkMedia, JSON.stringify(read)).toBeGreaterThan(0)
  expect(picked.aloneInDarkMedia, JSON.stringify(read)).toBe(0)
  expect(picked.aloneBare - light.aloneBare, JSON.stringify(read)).toBe(light.aloneInDarkMedia)
  expect({ aloneBare: system.aloneBare, aloneInDarkMedia: system.aloneInDarkMedia }, JSON.stringify(read)).toEqual({ aloneBare: light.aloneBare, aloneInDarkMedia: light.aloneInDarkMedia })
  expect(bad, 'a rule on a highlight pseudo-element under a selector: the browser resolves every highlight style again (::selection and each ::highlight name with a rule) for each element it matches and for its children, on every style recalc (web/css-subject-keys.ts highlightRulePlace)').toEqual([])
})
