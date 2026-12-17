/**
 * New chat rows are styled without trying the whole style sheet on each of their elements.
 *
 * 2026-12-16, five long chats open: a history read brought 4,800 to 9,600 new elements in one
 * commit, and Chrome tried 459 selectors on every one of them that name no id, class, attribute or
 * tag in their subject (`.box > *`, `.box :is(span, br)`), none of them about a chat row
 * (web/css-subject-keys.ts). The build now writes a list subject out per argument, and the rest
 * are counted, file by file, in tests/web/css-subject-keys.test.ts.
 *
 * This is that guard on the built page, by the work the engine does and not by the clock: Home at
 * the user's weight (four long working chats, heavy-page-fixture.ts, the production bundle), a copy
 * of every row of one chat put into its history (new-row-style.ts), and Chrome's own selector
 * statistics for the one style recalc that follows: how many rules it tried for one new element,
 * and how many of those were rules filed under no key. Chromium only: WebKit keeps no such count.
 *
 * The second test holds in both engines: every selector the build rewrote matches exactly the
 * elements the selector it was written as matches, on this page, and the weight the rewrite makes
 * up with `:is(*, P)` is the weight the engine counts.
 *
 * The third reads the build's own style sheets, the ones of packages included: the selectors filed
 * under no key are no more than were counted. tests/web/css-subject-keys.test.ts names a new one
 * of web/src; this one also sees a package's, and a build that stopped rewriting.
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
import { keySubject, sheetSelectors, subjectKey } from '../../../web/css-subject-keys'

test.use({ viewport: { width: 1600, height: 900 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

const COLUMNS = [...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]]
const PANEL = `.main-page-session-column .session-panel[data-session-id="${COLUMNS[0]}"]`

/**
 * For one new element, read on this fixture (2026-12-16, Chromium 145): 1,032 rules tried, 740 of
 * them filed under no key. Before (trunk e492ea4486): 1,517 and 1,236. The limits leave room for a
 * tenth more, not for a return of the lists. They stand on that reading, which is from before trunk
 * gave a chat's rows three rules filed under no key (`.session-history > *` and its two kin, exempt
 * by name in tests/web/css-subject-keys.test.ts): the limits were not raised for those three.
 */
const LIMIT = { attemptsPerNewElement: 1136, universalAttemptsPerNewElement: 815 }
/**
 * Distinct selectors of the build whose subject carries no key of its own (2026-12-17: 288; of
 * them 261 are web/src's debt and 12 exempt in css-subject-keys.test.ts, the rest packages'; 459
 * before the build rewrote list subjects). It only goes down: lower it with the count this test prints.
 */
const BUILT_UNIVERSAL_SELECTORS = 288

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
  const facts = {
    census: c, rows: cost.rows, newElements: cost.elements, styledElements: stats.elements, recalcs: stats.recalcs,
    stylesPerNewElement: perNew(stats.elements, 2), attemptsPerNewElement: perNew(stats.attempts), universalAttemptsPerNewElement: perNew(sum(universal, (s) => s.attempts)),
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
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort()) {
    for (const s of sheetSelectors(fs.readFileSync(path.join(dir, file), 'utf8'))) {
      selectors++
      // By the subject's own key: what every engine files on, also one that does not look inside `:where()`.
      if (subjectKey(s.selector).ownBucket === 'universal' && !universal.has(s.selector)) universal.set(s.selector, file)
    }
  }
  console.log('BUILT-UNIVERSAL ' + JSON.stringify({ dir, selectors, universal: universal.size, limit: BUILT_UNIVERSAL_SELECTORS }))
  expect(selectors, 'the build has style sheets').toBeGreaterThan(5_000)
  expect(universal.size, `selectors the browser tries on every element (their subject has no id, class, attribute or tag): ${universal.size}, counted ${BUILT_UNIVERSAL_SELECTORS}. tests/web/css-subject-keys.test.ts names a new one of web/src; \`bun scripts/css-universal-rules.ts ${dir}\` lists them all`).toBeLessThanOrEqual(BUILT_UNIVERSAL_SELECTORS)
})
