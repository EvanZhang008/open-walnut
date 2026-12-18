/**
 * Random clicks on the heavy lab page, with Back and Forward (2026-12-18).
 *
 * tests/web/session-panel-draws-random.test.ts walks random steps over real panels on a DOM with
 * no layout and no browser history. A chat panel no longer reads the router's location or the
 * home page's shown flag on every draw (web/src/hooks/useFullscreen.tsx), and what could go stale
 * for that is seen only on the real page: a full screen sheet left up on the wrong page, a
 * backdrop with no sheet, Home shown under another page's address after Back. This walks the same
 * kind of steps with the mouse on Home with four long working chats and the Org page
 * (click-draws-page.ts), the production bundle, a few dozen steps a seed: the rail's Org entry
 * and Home, an Org channel, the task panel's toggle, a chat's expand key, the full screen
 * backdrop, typing in a composer, a task link (with the task panel hidden it opens the task's
 * detail over the page, which the next step closes), and the browser's Back and Forward.
 *
 * After every step, once the page is at rest (idle, and no counted draw for a few frames):
 *  1. The page on show is the address's: Home for `/`, the Org page for `/org`, never both.
 *  2. At most one chat is full screen on the page on show, and there is a backdrop exactly when
 *     one is.
 *  3. Every composer on Home holds what was typed there.
 *  4. A chat of Home the step is not about ran neither its body nor its history's. The chats a
 *     step is about: the one clicked, and one that holds full screen before or after it (its
 *     sheet goes away and comes back with its page). The task panel's toggle makes the chats
 *     wider or narrower, so each may draw for it as often as each engine was measured to
 *     (click-draws-page.ts toggleDraws: known, and driven by the layout; click-draws-heavy.spec.ts
 *     holds the same numbers).
 *  5. The page threw nothing.
 *
 * A step that breaks a rule prints, under its line, everything counted that drew for it (DREW), why
 * each chat's body ran (RAN: the props, hook slots and contexts that differ, click-draws-page.ts
 * watchBodyRuns) and what reached the page from the server meanwhile (HEARD). The task panel's
 * toggle prints its RAN lines also when it holds: it is held at a ratchet. A body that ran between
 * two steps, counted by neither, is printed too (RAN BETWEEN STEPS). A task link is scrolled into
 * view before its click is counted, and what the scroll drew is read on a line of its own.
 *
 * The page answers its own chats' tasks as seeded and takes no frame about them: the server hands
 * them back by itself ten minutes into its life, and a chat found unread is read by the first
 * click in it (click-draws-page.ts CHAT_TASKS). The walk ends on the check that this held.
 *
 * PW_CLICK_DRAWS_SEEDS and PW_CLICK_DRAWS_STEPS run other walks.
 */
import { test, expect, type Page } from '@playwright/test'
import { bodyKey, bodyRuns, CHAT_TASKS_RULE, chatKey, chatTasksOffSeed, countsNow, heardLine, heardSince, openHeavyHome, pageClock, ranLine, rest, toggleDraws, type Counts } from './click-draws-page'
import { serveProductionBundle } from './production-bundle'

test.use({ viewport: { width: 1312, height: 790 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(900_000)

const SEEDS = (process.env.PW_CLICK_DRAWS_SEEDS ?? '11,23').split(',').map(Number)
const STEPS = Number(process.env.PW_CLICK_DRAWS_STEPS ?? 36)
/** A step whose target cannot be reached fails in this long, as a broken step of the walk. */
const T = { timeout: 15_000 }
const NO_DRAWS = { body: 0, history: 0 }
const WORDS = ['Two litres a day', 'Mulch the row', 'Check for slugs', 'Tie the canes', 'Thin the seedlings', 'Water at dusk']

/** A seeded generator (mulberry32): the same seed walks the same steps. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Look {
  pathname: string
  /** The router's place in this tab's history (react-router keeps it in history.state). */
  idx: number
  homeAway: boolean
  orgShown: boolean
  /** Home's columns, by session. */
  columns: string[]
  /** Chats that are full screen on the page on show, and every chat that holds full screen. */
  fullscreenShown: string[]
  fullscreenHeld: string[]
  backdrops: number
  /** The task detail is up over the page (a task link clicked while the task panel is hidden). */
  detailUp: boolean
  /** The task panel is on the page: its toggle hides it. */
  taskPanelShown: boolean
  drafts: Record<string, string | null>
}

const look = (page: Page): Promise<Look> => page.evaluate(() => {
  const onShow = (el: Element) => !el.closest('.main-page-wrapper-hidden') && (el as HTMLElement).getClientRects().length > 0 && getComputedStyle(el as HTMLElement).visibility !== 'hidden'
  const sid = (el: Element) => el.getAttribute('data-session-id') ?? ''
  const columns = [...document.querySelectorAll('.main-page-session-column .session-panel')]
  const full = [...document.querySelectorAll('.session-panel.open-walnut-fullscreen')]
  const org = document.querySelector('[data-testid="org-page"]')
  return {
    pathname: location.pathname,
    idx: Number((history.state as { idx?: number } | null)?.idx ?? 0),
    homeAway: !!document.querySelector('.main-page-wrapper')?.classList.contains('main-page-wrapper-hidden'),
    orgShown: !!org && onShow(org),
    columns: columns.map(sid),
    fullscreenShown: full.filter(onShow).map(sid),
    fullscreenHeld: full.map(sid),
    backdrops: [...document.querySelectorAll('.open-walnut-fullscreen-backdrop')].filter(onShow).length,
    detailUp: [...document.querySelectorAll('.task-detail-modal-overlay')].some(onShow),
    // The toggle's own word (Sidebar.tsx): the panel's box stays in the page when it is hidden.
    taskPanelShown: document.querySelector('.sidebar-home-group .app-task-panel-toggle')?.getAttribute('aria-expanded') === 'true',
    drafts: Object.fromEntries(columns.map((p) => [sid(p), (p.querySelector('textarea.chat-input-textarea') as HTMLTextAreaElement | null)?.value ?? null])),
  }
})

interface Step {
  name: string
  /** The chats the step is about. */
  own: string[]
  /** What a chat of Home that the step is not about may draw for it, at most. */
  others: { body: number; history: number }
  /** Brings the target into reach before the step is counted (a scroll of the chat that holds it):
   *  what it draws is read on a line of its own and is no part of the step's count. */
  reach?: () => Promise<void>
  /** Why each chat's body ran is printed also when the step holds (one held at a ratchet). */
  explain?: boolean
  run: () => Promise<void>
}

/** What was counted from one read of the counts to the next. */
function drawn(from: Counts, to: Counts): Counts {
  const out: Counts = {}
  for (const [k, v] of Object.entries(to)) { const d = v - (from[k] ?? 0); if (d > 0) out[k] = d }
  return out
}

for (const seed of SEEDS) test(`seed ${seed}: ${STEPS} random clicks, Back and Forward leave the page as its address says and draw no chat they are not about`, async ({ page, browserName }) => {
  const thrown: string[] = []
  page.on('pageerror', (e) => thrown.push(e.message))
  await serveProductionBundle(page)
  await openHeavyHome(page)
  const next = random(seed)
  const pick = <T,>(of: readonly T[]): T | undefined => of[Math.floor(next() * of.length)]
  const typed: Record<string, string> = {}
  /** The newest place this walk put in the history: Forward goes no further. */
  let top = (await look(page)).idx
  let seq = 0

  const org = page.locator('[data-testid="sidebar-org"]').first()
  const home = page.locator('.sidebar-home-group a[href="/"]')
  const channels = page.locator('[data-testid="org-channel"]')
  const taskToggle = page.locator('.sidebar-home-group .app-task-panel-toggle')
  const backdrop = page.locator('.open-walnut-fullscreen-backdrop')
  const detail = page.locator('.task-detail-modal-overlay')
  const column = (sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)

  /** One step drawn at random, or null when the kind drawn does not apply to the page as it is. */
  async function draw(at: Look): Promise<Step | null> {
    // The task detail covers the page: the one thing to click is its own scrim, which closes it.
    if (at.detailUp) return { name: 'the task detail\'s scrim', own: [], others: NO_DRAWS, run: () => detail.first().click({ position: { x: 4, y: 4 }, ...T }) }
    const onHome = at.pathname === '/'
    const clear = at.fullscreenShown.length === 0
    const sid = pick(at.columns)
    const kinds: Array<[number, () => Promise<Step | null>]> = [
      [3, async () => (onHome && clear ? { name: 'the rail\'s Org entry', own: [], others: NO_DRAWS, run: () => org.click(T) } : null)],
      [3, async () => (!onHome ? { name: 'the rail\'s Home entry', own: [], others: NO_DRAWS, run: () => home.click(T) } : null)],
      [3, async () => {
        const n = Math.min(await channels.count(), 6)
        if (onHome || n === 0) return null
        const i = Math.floor(next() * n)
        return { name: `Org channel ${i}`, own: [], others: NO_DRAWS, run: () => channels.nth(i).click(T) }
      }],
      [2, async () => (onHome && clear && await taskToggle.isVisible()
        ? { name: `the task panel's toggle (${at.taskPanelShown ? 'hide' : 'show'})`, own: [], others: toggleDraws(browserName, at.taskPanelShown), explain: true, run: () => taskToggle.click(T) }
        : null)],
      [3, async () => {
        const key = sid ? column(sid).locator('.session-panel-expand') : null
        return onHome && clear && sid && key && await key.isVisible() ? { name: `${sid}: the expand key`, own: [sid], others: NO_DRAWS, run: () => key.click(T) } : null
      }],
      [3, async () => (at.backdrops > 0 ? { name: 'the full screen backdrop', own: [], others: NO_DRAWS, run: () => backdrop.first().click({ position: { x: 4, y: 4 }, ...T }) } : null)],
      [3, async () => {
        const target = onHome ? (clear ? sid : at.fullscreenShown[0]) : undefined
        const box = target ? column(target).locator('textarea.chat-input-textarea') : null
        if (!target || !box || !await box.isVisible()) return null
        const text = `${pick(WORDS)} (${++seq})`
        return { name: `${target}: typing "${text}"`, own: [target], others: NO_DRAWS, run: async () => { await box.fill(text, T); typed[target] = text } }
      }],
      [1, async () => {
        const link = page.locator('.main-page-session-column a.task-link').last()
        return onHome && clear && await link.count() > 0
          ? { name: 'a task link in a chat', own: [], others: NO_DRAWS, reach: () => link.scrollIntoViewIfNeeded(T), run: () => link.click(T) }
          : null
      }],
      [3, async () => (at.idx > 0 ? { name: 'Back', own: [], others: NO_DRAWS, run: () => page.evaluate(() => history.back()) } : null)],
      [2, async () => (at.idx < top ? { name: 'Forward', own: [], others: NO_DRAWS, run: () => page.evaluate(() => history.forward()) } : null)],
    ]
    const total = kinds.reduce((n, [w]) => n + w, 0)
    let roll = next() * total
    for (const [w, make] of kinds) { roll -= w; if (roll < 0) return make() }
    return null
  }

  /**
   * The commits a chat's body ran in since the last read, as lines with what each ran for. `mine`:
   * those counted after `from`, the step's own. `between`: one counted before it ran after the
   * step before was read and before this one began, so neither step counted it.
   */
  const ranSince = async (from: Counts, since: number): Promise<{ mine: string[]; between: string[] }> => {
    const mine: string[] = []
    const between: string[] = []
    for (const r of await bodyRuns(page)) {
      if (r.error !== undefined || r.count > (from[`SessionPanelBody@${r.chat}`] ?? 0)) mine.push(`CLICK-DRAWS-RANDOM   RAN ${ranLine(r, since)}`)
      else between.push(`CLICK-DRAWS-RANDOM   RAN BETWEEN STEPS ${ranLine(r, since)}`)
    }
    return { mine, between }
  }

  const broken: string[] = []
  let done = 0
  for (let tries = 0; done < STEPS && tries < STEPS * 20; tries++) {
    // At rest, not only idle: a draw that a size observer brings a frame after a step is that
    // step's, and is read before the next one starts (click-draws-page.ts rest).
    await rest(page)
    const before = await look(page)
    const step = await draw(before)
    if (!step) continue
    done++
    const said: string[] = []
    // What only brings the target into reach is read first: the step's count starts after it.
    if (step.reach) {
      const reachAt = await pageClock(page)
      const reachFrom = await countsNow(page)
      try { await step.reach() } catch (e) { said.push(`threw ${(e as Error).message.split('\n')[0]!} (bringing it into view)`) }
      await rest(page)
      console.log(`CLICK-DRAWS-RANDOM ${browserName} seed ${seed} #${done} ${step.name}: brought into view first | drew ${JSON.stringify(drawn(reachFrom, await countsNow(page)))}`)
      const reached = await ranSince(reachFrom, reachAt)
      for (const line of [...reached.between, ...reached.mine]) console.log(line)
    }
    const since = await pageClock(page)
    const countsBefore = await countsNow(page)
    let failed = ''
    try { await step.run() } catch (e) { failed = (e as Error).message.split('\n')[0]! }
    await rest(page)
    const after = await look(page)
    const countsAfter = await countsNow(page)
    const ran = await ranSince(countsBefore, since)
    // A step that is neither Back nor Forward and moved the history made its newest place.
    if (step.name !== 'Back' && step.name !== 'Forward' && after.idx !== before.idx) top = after.idx
    const drew = drawn(countsBefore, countsAfter)

    if (failed) said.push(`threw ${failed}`)
    // 1. The page on show is the address's.
    const wantHome = after.pathname === '/'
    if (wantHome && (after.homeAway || after.orgShown)) said.push(`the address is / and Home is ${after.homeAway ? 'away' : 'on show'}, the Org page ${after.orgShown ? 'on show' : 'away'}`)
    if (after.pathname.startsWith('/org') && (!after.homeAway || !after.orgShown)) said.push(`the address is ${after.pathname} and Home is ${after.homeAway ? 'away' : 'on show'}, the Org page ${after.orgShown ? 'on show' : 'away'}`)
    // 2. One full screen chat at most, and a backdrop exactly with it.
    if (after.fullscreenShown.length > 1) said.push(`${after.fullscreenShown.length} chats are full screen at once: ${after.fullscreenShown.join(', ')}`)
    if (after.backdrops !== Math.min(after.fullscreenShown.length, 1)) said.push(`${after.backdrops} backdrop(s) on show with ${after.fullscreenShown.length} full screen chat(s)`)
    // 3. Every composer holds what was typed there.
    for (const [sid, text] of Object.entries(typed)) {
      if (sid in after.drafts && after.drafts[sid] !== text) said.push(`${sid}: the composer holds ${JSON.stringify(after.drafts[sid])}, typed: ${JSON.stringify(text)}`)
    }
    // 4. A chat of Home the step is not about ran no body.
    const own = new Set([...step.own, ...before.fullscreenHeld, ...after.fullscreenHeld])
    for (const sid of after.columns.filter((s) => before.columns.includes(s) && !own.has(s))) {
      const bodies = drew[bodyKey(sid)] ?? 0
      const histories = drew[chatKey(sid)] ?? 0
      if (histories > step.others.history) said.push(`${sid} is no part of it and ran its chat history ${histories} time(s) (at most ${step.others.history})`)
      if (bodies > step.others.body) said.push(`${sid} is no part of it and ran its body ${bodies} time(s) (at most ${step.others.body})`)
    }
    // 5. The page threw nothing.
    for (const t of thrown.splice(0)) said.push(`the page threw: ${t}`)
    // And a task detail the walk closed is gone.
    if (step.name === 'the task detail\'s scrim' && after.detailUp) said.push('the task detail is still up')

    const homeDraws = Object.fromEntries(after.columns.map((s) => [s.replace(/^pw-/, '').replace(/-session$/, ''), `${drew[bodyKey(s)] ?? 0}+${drew[chatKey(s)] ?? 0}`]))
    console.log(`CLICK-DRAWS-RANDOM ${browserName} seed ${seed} #${done} ${step.name} | ${after.pathname} idx ${after.idx}/${top} | full screen ${JSON.stringify(after.fullscreenShown)} held ${JSON.stringify(after.fullscreenHeld)} backdrops ${after.backdrops} | home chats body+history ${JSON.stringify(homeDraws)} | all ${drew.SessionPanelBody ?? 0}+${drew.SessionChatHistory ?? 0}`)
    for (const line of said) { broken.push(`#${done} ${step.name}: ${line}`); console.log(`CLICK-DRAWS-RANDOM   BROKEN ${line}`) }
    // Beside a broken step, everything counted that drew for it: who ran with the chat says what it ran for.
    if (said.length > 0) console.log(`CLICK-DRAWS-RANDOM   DREW ${JSON.stringify(drew)}`)
    for (const line of ran.between) console.log(line)
    // Why each chat's body ran, and for a broken step what reached the page from the server meanwhile.
    if (said.length > 0 || step.explain) for (const line of ran.mine) console.log(line)
    if (said.length > 0) console.log(`CLICK-DRAWS-RANDOM   HEARD ${heardLine(await heardSince(page, since), since)}`)
  }
  // The page's own chats are as seeded to the walk's end, whatever the server made of their tasks meanwhile.
  expect.soft(await chatTasksOffSeed(page, `${browserName} seed ${seed}, the walk's end`), CHAT_TASKS_RULE).toEqual([])
  expect(done, 'steps walked').toBe(STEPS)
  expect(broken).toEqual([])
})
