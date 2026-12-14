/**
 * No forced layout between a page switch's writes and its first frame, Home > Org and Org > Home, on a
 * page as heavy as the user's, in both engines.
 *
 * A switch's commit writes the new page, and the frame after it lays the page out once. A read of a
 * box (its size, its place, its scroll, a computed style) made after a write and before that frame
 * makes the engine lay the page out right then, and a read after each further write does it again. On
 * the Org page every visit draws its chats anew, and each reader in that commit laid the whole new
 * page out again (2026-12-12, the Mac app, five Home > Org switches in WebKit: the reads that each
 * took over 1 ms added up to 1,592 ms; 455 ms in Chrome). Removing one reader moved that cost to the
 * next one (2026-12-13: the header's chip read gone, the composer controls row's read paid it), so the
 * switch is only faster once no read is left between the first write and the frame. A read belongs
 * after the frame's layout (web/src/utils/after-layout.ts), or starts from what it kept
 * (web/src/components/common/kept-fit.ts), or is made before the switch writes anything.
 *
 * What is counted (tests/e2e/browser/forced-layout-count.ts), from the press on the rail (Org's
 * button, then Home's link): each layout read made while the page holds a change no layout has seen
 * yet, so a write that moves no box still counts. First up to the first frame that lays the new page
 * out with its chats' messages in it, the reads of its tasks and commits (READERS); then on to that
 * frame's paint, the reads of the frame callbacks, scroll events and observers of every frame from
 * the press, and of the microtasks right after the drawn frame's observers (PAINT_READERS); and
 * whether the page still held a change when the frame painted (one more layout, which no read shows).
 * Positive controls check the count sees a write followed by a read in each place, so a hook an
 * engine no longer offers cannot pass as no reads.
 *
 * Each read is named by what was read and the element (its tag, first two classes and test id; no
 * state class, is-* or has-*, and no form of its first class, as session-panel-unread),
 * which a minified build keeps; the log adds the file and function that read, from the stack (an
 * unminified build, PW_BUNDLE_DIR, keeps those). The page is the production build: React's
 * development build runs every effect twice as it mounts, and its second run starts from nothing
 * kept. Three rounds after a first visit, on a page at least as heavy as his (heavy-page.ts
 * USER_PAGE: Home's and Org's node counts, read once each has stopped growing). READERS (below) is
 * what still forces a layout.
 */
import { test, expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo } from './task-list-stub'
import { census, heavyOrg, pinBesideMain, USER_PAGE, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'
import { serveProductionBundle } from './production-bundle'
import { instrument, paintPhaseOf, type Counted, type Read } from './forced-layout-count'

type Switch = 'home>org' | 'org>home'
/**
 * What still forces a layout in each switch before its first frame (2026-12-14, the production build;
 * one list for both engines, the readers either showed), named by the read and the element, with the
 * file each reader is in (for whoever reads a failure, not checked: a minified build names no source
 * file). A reader not on it fails, and so does a switch with more forced layouts than its `most`, or
 * a reader with more than its own. The list may only shrink, and ends empty.
 *
 * Home > Org made exactly 42 in every round of every run, in both engines (38 before style reads
 * stopped hiding the box read after them: the open measurement's visibility check then its box, the
 * thread map's padding then its height): its `most` is exact, and a switch with fewer fails until it
 * is lowered. Which of the chat's own readers pays for a given layout moves with the order of the
 * writes (its width read, or its scroll height read before it), so those have no count of their own.
 *
 * Org > Home makes exactly one every round, the home list's anchor. Its other readers come in some
 * rounds only (`sometimes`, held to their own most and left out of the switch's count): a read that
 * runs when a scroll the press set off marked the chat's place to keep (as the Org page leaves), when
 * a highlight is registered right after a commit, or when a row the chat adds is looked at. `whole`
 * caps a switch with all of them (5, the most seen, in WebKit). Their key is a read and an element,
 * so that read of that element from another file is let through up to its most: a new reader of the
 * same key past the most fails, one that takes another's place does not. A row read is named by the
 * row's element: another first row fails as not on the list.
 */
/** A reader that comes in some runs only: held to its own `most`, outside the switch's count beyond
 *  the `every` it makes in every round (another reader of the same read and element). */
type Sometimes = { at: string; most: number; sometimes: true; every?: number; exact?: undefined }
/** `exact`: made in every run, so fewer fails until it is lowered (the list may only shrink). */
type Reader = { at: string; most?: number; exact?: boolean; sometimes?: undefined } | Sometimes
/** `whole`: the most in one switch with its sometimes readers too. */
interface Allowed { most: number; exact?: boolean; whole?: number; readers: Record<string, Reader> }
const READERS: Record<Switch, Allowed> = {
  'home>org': {
    most: 42,
    exact: true,
    readers: {
      // The row measures its items in its commit (readWhole) and itself in its layout effect, the
      // reads interleaved with its writes.
      'getBoundingClientRect span.composer-control': { at: 'ComposerControlsBar.tsx' },
      'getBoundingClientRect div.composer-controls-bar.session-mode-bar': { at: 'ComposerControlsBar.tsx' },
      // The jump to the end of a chat drawn at its end, and the scroll arrow's first read, in the
      // chat's own effects.
      'scrollHeight div.session-history': { at: 'SessionChatHistory.tsx' },
      'scrollTop div.session-history': { at: 'SessionChatHistory.tsx' },
      // A tab strip brings its picked tab into view as it mounts; that scroll cannot move into an
      // observer's delivery (WebKit puts a scroll written there back).
      'scrollWidth div.wn-tabs.org-top-tabs': { at: 'strip-edges.ts' },
      // Each chat's open measurement checks its panel is in sight as it mounts (observeSessionOpen):
      // its visibility, then its box. Read in the frame instead, its record changed
      // (tests/web/session-open-latency.test.ts, "an offscreen panel revealed later").
      'checkVisibility div.session-panel': { at: 'session-open-latency.ts' },
      'getBoundingClientRect div.session-panel': { at: 'session-open-latency.ts' },
      // The chat's reader anchor takes its box's size in its layout effect, and looks at the first
      // row added under it, the thread map (a mutation observer, run right after the commit).
      'clientWidth div.session-history': { at: 'reader-anchor.ts' },
      'getComputedStyle nav.thread-map': { at: 'reader-anchor.ts', most: 1 },
      // The thread map's room (its box's padding, then its height) every switch, and the chat's place
      // step as its window grows (stepFromTopOfAll) when that growth lands in the switch's commit.
      'getComputedStyle div.session-history': { at: 'ThreadMap.tsx' },
      'clientHeight div.session-history': { at: 'ThreadMap.tsx, SessionChatHistory.tsx', every: 1, most: 2, sometimes: true },
      // The thread drawer's width and the title row's width, each read in the effect that mounts it.
      'clientWidth div.session-panel': { at: 'ThreadTreeDrawer.tsx' },
      'getBoundingClientRect div.session-panel-header-top': { at: 'useTitleRowTight.ts' },
    },
  },
  'org>home': {
    most: 1,
    exact: true,
    whole: 5,
    readers: {
      // The home navigation list holds its row before the paint (pickAnchor), every switch.
      'scrollTop div.home-navigation-scroll': { at: 'useScrollAnchor.ts', most: 1, exact: true },
      // The Org chat's place as it leaves (reading-place.ts readPlace), and the chat's own effects.
      'clientHeight div.session-history': { at: 'reading-place.ts, SessionChatHistory.tsx', most: 2, sometimes: true },
      'scrollHeight div.session-history': { at: 'SessionChatHistory.tsx', most: 1, sometimes: true },
      // WebKit: a highlight registered right after a commit checks its words are drawn
      // (hiddenByVisibility: WebKit paints hidden words' marks across), a paragraph of a message.
      'checkVisibility p': { at: 'highlight-visibility.ts', most: 2, sometimes: true },
      // WebKit: the chat's reader anchor looks at a row added under it (a mutation observer, run
      // right after the commit).
      'getComputedStyle div.session-msg-bare': { at: 'reader-anchor.ts', most: 1, sometimes: true },
      // WebKit: the home list's filter bar looks for the list's scroller after it renders
      // (listScroller), when it renders as Home comes back.
      'scrollHeight div.home-navigation-scroll': { at: 'FilterBar.tsx', most: 1, sometimes: true },
    },
  },
}

/**
 * To the paint: what the frame callbacks, scroll events and observers of the frames from the press to
 * the paint of the frame that draws the new page read while the page holds a change, and the
 * microtasks right after that frame's observers (`late`), with its file; each such read lays the page
 * out then (the frame's own layout is left only what changed after it). Exact (fewer fails until it is
 * lowered) and per engine, unless `sometimes`. The paint itself lays out nothing more: no change is
 * left when the frame paints.
 */
type PaintReader = { at: string; most: number; engines: Array<'chromium' | 'webkit'>; sometimes?: true }
const PAINT_READERS: Record<Switch, Record<string, PaintReader>> = {
  'home>org': {
    // A chat's scroll event in that frame (trunk has it too): the first listener's read lays the page
    // out, the reader anchor's (Chromium) or, in WebKit, the keep-tiled one's (it puts a sideways
    // scroll back), which runs first there.
    'frame scrollTop div.session-history': { at: 'reader-anchor.ts', most: 1, engines: ['chromium'] },
    'frame scrollLeft div.session-history': { at: 'webkit-layer-tiling.ts', most: 1, engines: ['webkit'] },
  },
  'org>home': {
    // A Home chat's load-window bottom pin (each frame until its load settles), when it runs in the
    // frame that draws Home.
    'frame scrollHeight div.session-history': { at: 'SessionChatHistory.tsx', most: 1, engines: ['chromium', 'webkit'], sometimes: true },
    // In some rounds (2026-12-14, 30 rounds each: Chromium 2, WebKit 2 and 1; trunk has them too) the
    // page still holds a change as the frame that draws Home starts: a chat's scroll event there (its
    // first listener's read, as in Home > Org), or the line anchor's frame read of the chat's size.
    'frame scrollTop div.session-history': { at: 'reader-anchor.ts', most: 1, engines: ['chromium'], sometimes: true },
    'frame scrollLeft div.session-history': { at: 'webkit-layer-tiling.ts', most: 1, engines: ['webkit'], sometimes: true },
    'frame clientWidth div.session-history': { at: 'useLineAnchor.ts', most: 2, engines: ['webkit'], sometimes: true },
  },
}

/** Switches counted after the first visit (a local run of more: defineCommitReadsTest({ rounds })). */
const ROUNDS = 3
const ORG_SHOWN = '[data-testid="org-page"]'
const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
/** The switch is drawn once the new page's chats show their messages, not only its frame. */
const ORG_DRAWN = `${ORG_SHOWN} .session-panel .session-msg`
const HOME_DRAWN = `${HOME_SHOWN} .session-msg`

function denseTasks(n: number): Array<Record<string, unknown>> {
  const at = new Date().toISOString()
  return Array.from({ length: n }, (_, i) => ({
    id: `commit-reads-${i}`, title: `Review item ${i}: ${'a deliberately long task title '.repeat(i % 6 === 0 ? 4 : 1)}`,
    status: i < n * 0.84 ? 'done' : i < n * 0.86 ? 'in_progress' : 'todo',
    phase: i < n * 0.84 ? 'COMPLETE' : i < n * 0.86 ? 'IN_PROGRESS' : 'TODO',
    priority: 'none', project: i % 61 === 60 ? '' : `Project ${i % 61}`,
    source: 'local', created_at: at, updated_at: at,
    description: 'x'.repeat(i % 7 === 0 ? 1200 : 80), summary: 's'.repeat(200), note: 'n'.repeat(i % 5 === 0 ? 3000 : 100),
    subtasks: [], tags: ['a', 'b'], session_ids: [],
  }))
}

/** The page's node count once it stops changing (each chat's window grows a step a frame, slower in
 *  WebKit): the same in four reads, 500 ms apart. */
async function settledNodes(page: Page, his: number): Promise<number> {
  let last = -1
  let same = 0
  // His page's weight first, then settled there: a page starved of frames on a loaded host stops
  // growing for seconds at a time, and four equal reads then were a page still being drawn. Within
  // the same two minutes; the caller's check of the weight is the same.
  const deadline = Date.now() + 120_000
  await expect.poll(async () => (await census(page)).nodes, { timeout: 120_000, intervals: [500], message: `the node count reaches his (${his})` }).toBeGreaterThanOrEqual(his)
  await expect.poll(async () => {
    const n = (await census(page)).nodes
    same = n === last ? same + 1 : 0
    last = n
    return same
  }, { timeout: Math.max(5_000, deadline - Date.now()), intervals: [500], message: 'the node count settles (the same in four reads 500 ms apart)' }).toBeGreaterThanOrEqual(3)
  return last
}

export async function idle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    const until = performance.now() + 10_000
    let free = performance.now()
    let last = performance.now()
    const tick = () => {
      const now = performance.now()
      if (now - last > 50) free = now
      last = now
      if (now - free >= 600 || now > until) { done(); return }
      setTimeout(tick, 0)
    }
    setTimeout(tick, 0)
  }))
}

/**
 * The guard, defined in the spec file that calls this: home-to-org-commit-reads.spec.ts, in the
 * engine of the project that runs it (CI's: Chromium).
 */
export function defineCommitReadsTest({ rounds = ROUNDS }: { rounds?: number } = {}): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(600_000)
  test('Home > Org and Org > Home force no layout before their first frame', async ({ page, browserName }) => {
    const { homeNodes } = await openHeavyHome(page)
    const home = page.locator('.sidebar-home-group a[href="/"]')
    const org = page.getByTestId('sidebar-org')
    // The first visit: Org's node, its chats' data and its code, as for a person who has been there.
    await org.click()
    await page.getByRole('option', { name: 'CEO' }).click()
    await expect(page.locator(ORG_SHOWN)).toBeVisible({ timeout: 60_000 })
    await expect(page.locator(`${ORG_SHOWN} .session-panel .session-msg`).first()).toBeVisible({ timeout: 60_000 })
    const orgNodes = await settledNodes(page, USER_PAGE.org.nodes)
    expect(orgNodes, `Org's nodes, Home hidden behind it (his: ${USER_PAGE.org.nodes})`).toBeGreaterThanOrEqual(USER_PAGE.org.nodes)
    // Org's own share too: a heavier Home must not hide a lighter Org.
    expect(orgNodes - homeNodes, `Org's nodes beyond Home's (his: ${USER_PAGE.org.nodes - USER_PAGE.home.nodes})`)
      .toBeGreaterThanOrEqual(USER_PAGE.org.nodes - USER_PAGE.home.nodes)
    console.log(`COMMIT-READS ${browserName} census: Home ${homeNodes} nodes, Org ${orgNodes}`)
    await idle(page)
    await home.click()
    await expect(page.locator(HOME_SHOWN).first()).toBeVisible({ timeout: 60_000 })
    await idle(page)

    // Per switch: each reader's most in one round, and the switch's most.
    const most: Record<Switch, Map<string, number>> = { 'home>org': new Map(), 'org>home': new Map() }
    const mostListed: Record<Switch, Map<string, number>> = { 'home>org': new Map(), 'org>home': new Map() }
    // The switch's most in one round without its `sometimes` readers (held to its `most`), and with
    // them (an exact `most` must still be reached: a sometimes reader may take a regular one's layout).
    const total: Record<Switch, number> = { 'home>org': 0, 'org>home': 0 }
    const whole: Record<Switch, number> = { 'home>org': 0, 'org>home': 0 }
    const entryOf = (sw: Switch, k: string) => (k in READERS[sw].readers ? k : null)
    const seen = new Map<string, Read>()
    // To the paint: each reader by its phase (a task's, a frame callback's, an observer's, a late
    // microtask's) and read.
    const seenPaint = new Map<string, Read>()
    const mostPaint: Record<Switch, Map<string, number>> = { 'home>org': new Map(), 'org>home': new Map() }
    const overPaint: string[] = []
    const count = async (sw: Switch, round: number, press: () => Promise<void>, drawn: string) => {
      await page.evaluate((sel) => { (window as unknown as { __counted: Promise<Counted> }).__counted = (window as unknown as { __commitReads: (s: string) => Promise<Counted> }).__commitReads(sel) }, drawn)
      await press()
      const { forced, all, paint, dirtyAtPaint, frameHadWork, neverDrawn, pressAt, commitAt, drawnAt } = await page.evaluate(() => (window as unknown as { __counted: Promise<Counted> }).__counted)
      expect(neverDrawn, `${sw} round ${round}: the new page's messages never showed within 30 s of the press (nothing is counted)`).toBeFalsy()
      const here = new Map<string, number>()
      for (const r of forced) { here.set(r.reader, (here.get(r.reader) ?? 0) + 1); if (!seen.has(`${sw} ${r.reader}`)) seen.set(`${sw} ${r.reader}`, r) }
      for (const [k, n] of here) most[sw].set(k, Math.max(most[sw].get(k) ?? 0, n))
      const listed = new Map<string, number>()
      for (const [k, n] of here) { const e = entryOf(sw, k); if (e) listed.set(e, (listed.get(e) ?? 0) + n) }
      for (const [k, n] of listed) mostListed[sw].set(k, Math.max(mostListed[sw].get(k) ?? 0, n))
      let some = 0
      for (const [k, n] of listed) { const r = READERS[sw].readers[k]; if (r?.sometimes) some += Math.max(0, n - (r.every ?? 0)) }
      total[sw] = Math.max(total[sw], forced.length - some)
      whole[sw] = Math.max(whole[sw], forced.length)
      console.log(`COMMIT-READS ${browserName} ${sw} round ${round}: ${forced.length} forced of ${all} reads ${JSON.stringify(Object.fromEntries(here))}`)
      const herePaint = new Map<string, number>()
      for (const r of paint) {
        const k = `${paintPhaseOf(r)} ${r.reader}`
        herePaint.set(k, (herePaint.get(k) ?? 0) + 1)
        if (!seenPaint.has(`${sw} ${k}`)) seenPaint.set(`${sw} ${k}`, r)
      }
      for (const [k, n] of herePaint) mostPaint[sw].set(k, Math.max(mostPaint[sw].get(k) ?? 0, n))
      // Past the tasks (READERS judges those), against PAINT_READERS: an exact one made fewer times in
      // any round fails too.
      for (const [k, r] of Object.entries(PAINT_READERS[sw])) {
        if (!r.engines.includes(browserName as 'chromium' | 'webkit')) continue
        const n = herePaint.get(k) ?? 0
        if (n > r.most || (!r.sometimes && n < r.most)) overPaint.push(`${sw} round ${round} ${k}: ${n} (PAINT_READERS: ${r.sometimes ? 'at most' : 'exactly'} ${r.most}${n < r.most ? ': lower it, or take it off at 0' : ''})`)
      }
      for (const k of herePaint.keys()) {
        if (k.startsWith('task ')) continue
        if (!PAINT_READERS[sw][k]?.engines.includes(browserName as 'chromium' | 'webkit')) overPaint.push(`${sw} round ${round} ${k}: not on PAINT_READERS for ${browserName}`)
      }
      if (dirtyAtPaint) overPaint.push(`${sw} round ${round}: the page held a change as the frame painted (laid out once more)`)
      // The time inside them on the page's clock (WebKit's ticks in whole ms), and from the press to
      // the commit and to the drawn frame (press-served.ts PRESS_HOLD_MAX_MS bounds each of a
      // switch's two holds: the press's to its commit, the commit's to its drawn frame): the log's.
      const ms = Math.round(paint.reduce((n, r) => n + (r.ms ?? 0), 0))
      const commitMs = pressAt !== undefined && commitAt ? Math.round(commitAt - pressAt) : -1
      const drawnMs = pressAt !== undefined && drawnAt ? Math.round(drawnAt - pressAt) : -1
      console.log(`PAINT-READS ${browserName} ${sw} round ${round}: ${paint.length} forced to the paint (${ms} ms), committed ${commitMs} and drawn ${drawnMs} ms after the press, ${paint.filter((r) => paintPhaseOf(r) !== 'task').length} in frames and observers${dirtyAtPaint ? ', and the paint laid it out again' : ''}${frameHadWork ? '' : ', the frame\'s own layout had nothing left'} ${JSON.stringify(Object.fromEntries(herePaint))}`)
    }
    for (let round = 0; round < rounds; round++) {
      await count('home>org', round, () => org.click(), ORG_DRAWN)
      await idle(page)
      await count('org>home', round, () => home.click(), HOME_DRAWN)
      await expect(page.locator(HOME_SHOWN).first()).toBeVisible({ timeout: 60_000 })
      await idle(page)
    }
    for (const sw of ['home>org', 'org>home'] as const) {
      for (const [k, n] of mostPaint[sw]) { const r = seenPaint.get(`${sw} ${k}`)!; console.log(`PAINT-READER ${browserName} ${sw} ${k}: most ${n} in a switch (${r.where}, ${r.phase}) ${r.stack}`) }
    }
    const over: string[] = []
    for (const sw of ['home>org', 'org>home'] as const) {
      const { most: cap, exact, whole: wholeCap, readers } = READERS[sw]
      for (const [k, n] of most[sw]) { const r = seen.get(`${sw} ${k}`)!; console.log(`COMMIT-READER ${browserName} ${sw} ${k}: most ${n} in a switch (${r.where}, ${r.phase}) ${r.stack}`) }
      for (const k of most[sw].keys()) if (!entryOf(sw, k)) over.push(`${sw} ${k}: not on READERS`)
      for (const [k, n] of mostListed[sw]) { const m = readers[k]?.most; if (m !== undefined && n > m) over.push(`${sw} ${k}: ${n} in a switch (READERS: ${m})`) }
      for (const [k, r] of Object.entries(readers)) {
        const n = mostListed[sw].get(k) ?? 0
        if (r.exact && r.most !== undefined && n < r.most) over.push(`${sw} ${k}: ${n} at most, under READERS' ${r.most}: lower it (or take it off at 0)`)
      }
      if (total[sw] > cap) over.push(`${sw}: ${total[sw]} forced layouts in a switch (READERS: ${cap})`)
      if (exact && whole[sw] < cap) over.push(`${sw}: ${whole[sw]} forced layouts at most, under READERS' ${cap}: lower it to ${whole[sw]}`)
      if (wholeCap !== undefined && whole[sw] > wholeCap) over.push(`${sw}: ${whole[sw]} forced layouts in a switch with its sometimes readers (READERS: ${wholeCap})`)
    }
    expect(over, 'forced layouts before the first frame beyond READERS: read after the frame\'s layout (after-layout.ts), start from what was kept (kept-fit.ts), or read before the switch writes').toEqual([])
    expect(overPaint, 'layouts to the first frame\'s paint beyond PAINT_READERS: a frame callback\'s, a scroll event\'s, an observer\'s or a late microtask\'s read after a write, or a write left for the paint').toEqual([])
  })
}

/**
 * Home as heavy as his (heavy-page.ts USER_PAGE), drawn and settled, with the count installed and its
 * positive controls checked: Home's node count. `serverFramesOf`: the server's tasks whose frames reach
 * the page (all of them unless given: a count of a spec's own pushes drops the rest).
 */
export async function openHeavyHome(page: Page, { serverFramesOf, framesPassed }: { serverFramesOf?: string[]; framesPassed?: (text: string) => void } = {}): Promise<{ homeNodes: number }> {
  const tasks = withOrgWork([...denseTasks(1169), ...heavyOrg()])
  // The build the user runs (CI builds it first; PW_BUNDLE_DIR serves another, an unminified one to
  // read its stacks): React's development build draws every effect twice, which defeats a kept start.
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await instrument(page)
  // Every experiment on, as the user's Mac app runs (quiet_rail off: Org stays a rail click).
  await answerPanelCount(page, '4', { every_experiment: true, quiet_rail: false })
  const ours = new Set<string>()
  for (const t of tasks) ours.add(t.id as string)
  for (const id of serverFramesOf ?? []) ours.add(id)
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    if (!serverFramesOf) for (const t of real.tasks) ours.add(t.id)
    await route.fulfill({ json: { ...real, tasks: [...real.tasks, ...tasks] } })
  })
  await keepTaskFramesTo(page, ours, framesPassed)
  await seedColumns(page, [DENSE_SESSION, ...HEAVY_HOME_SESSIONS])
  await pinBesideMain(page)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(4, { timeout: 60_000 })
  const homeNodes = await settledNodes(page, USER_PAGE.home.nodes)
  // As heavy as his (heavy-page.ts USER_PAGE): a lighter page passed on code he found unusable.
  expect(homeNodes, `Home's nodes (his: ${USER_PAGE.home.nodes})`).toBeGreaterThanOrEqual(USER_PAGE.home.nodes)
  expect(await page.evaluate(() => (window as unknown as { __commitReadsError?: string }).__commitReadsError ?? ''), 'the count installed').toBe('')
  expect(await page.evaluate(() => (window as unknown as { __commitReadsMissing: string[] }).__commitReadsMissing), 'every read the count hooks is there to hook').toEqual([])
  expect(await page.evaluate(() => (window as unknown as { __commitReadsSelfTest: () => string[] }).__commitReadsSelfTest()),
    'a write then two box reads: the first; two style reads and a box read: the first and the box read; a visibility check and a box read: both; a computed size and a box read: the size; a computed padding and a box read: both; an animation then a box read: the box read; a form of its class set and a box read: the box read, named by its base class')
    .toEqual(['offsetWidth', 'getComputedStyle', 'offsetWidth', 'checkVisibility', 'offsetWidth', 'getComputedStyle', 'getComputedStyle', 'offsetWidth', 'offsetWidth', 'offsetWidth'].map((r) => `${r} div.commit-reads-box`))
  expect(await page.evaluate(() => (window as unknown as { __commitReadsSelfTestLate: () => Promise<string[]> }).__commitReadsSelfTestLate()),
    'to the paint: a frame callback\'s read, an observer\'s, a microtask\'s right after the observer, and not a later task\'s')
    .toEqual(['frame offsetWidth', 'observer offsetHeight', 'late offsetWidth'])
  return { homeNodes }
}
