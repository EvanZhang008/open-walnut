/**
 * What a click draws on a heavily loaded page, and what it costs.
 *
 * Every click must show its first frame within 100 ms and be done within 300 ms, so the page feels
 * immediate. A click that has nothing to do with a chat (the rail's Org entry, an Org channel, the
 * task panel's toggle, a task link, a session opened from the taskbar, leaving full screen) must not
 * run the body of every open chat panel. That happens when every panel reads the router's location,
 * the home page's shown flag, the notifications or another panel's kept view
 * (web/src/hooks/useFullscreen.tsx, web/src/utils/view-memory.ts,
 * web/src/contexts/notifications/notification-context.ts). tests/web/session-panel-draws.test.ts
 * holds the rule on a DOM without layout; this spec holds it on the real page, where layout also
 * speaks (resize observers, the header's fold), in both engines.
 *
 * The page is the synthetic one from heavy-page.ts: Home with several long working chats, a large
 * task list, and an org of Main and its VPs with Main's chat and other chats pinned beside it. Each click is made by the mouse and
 * read in the page:
 *  - `draws`: how often each counted component's body ran (web/src/utils/render-count.ts) from the
 *    click until the page was idle again, by name and by instance (`SessionPanelBody@home-column`,
 *    `SessionChatHistory@<session>`);
 *  - `paint` and `settled`: ms from the click event to its first frame drawn, and to the end of its
 *    work, beside the budget grown by this machine's reference draw (cpu-reference.ts). Printed,
 *    not judged here: click-latency-heavy.spec.ts and page-switch-budget.spec.ts own the time.
 *
 * Judged: a click that changes nothing a chat shows runs that chat's body zero times. A count does
 * not move with the machine's load, so it is held exactly. A step over its limit prints why each
 * chat's body ran (CLICK-DRAWS-RAN: the props, hook slots and contexts that differ,
 * click-draws-page.ts watchBodyRuns) and what reached the page from the server meanwhile
 * (CLICK-DRAWS-HEARD); the task panel's toggle prints its RAN lines also when it holds.
 *
 * Read and printed, not judged yet (CLICK-DRAWS-FRAME): a task that a chat names in a message,
 * renamed on another device, and that task given a new session. The names every message row shows
 * have one version for all (web/src/stores/entity-label-store.ts), so the rename draws every row
 * of every open chat (the new session drew none here); what that takes on this page is the number
 * to bring down.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { FAST_CORE_ISOLATED_MS, isolatedReferenceWallMs, longTaskBudget } from './cpu-reference'
import { census, drawWholeChats } from './heavy-page'
import { serveProductionBundle } from './production-bundle'
import { startNote, type EventStartFrom } from './event-start'
import { bodyKey, CHAT_TASKS_RULE, chatKey, chatTasksOffSeed, drawsDuring, frameRead, headersSeen, heardLine, HOME_COLUMNS, idle, linkTaskRow, openHeavyHome, ranLine, rest, ROWS_KEY, toggleDraws, watchHeaders, type BodyRun, type ClickRecord, type Counts, type HeaderSeen, type Heard } from './click-draws-page'

test.use({ viewport: { width: 1312, height: 790 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(900_000)

const ROUNDS = Number(process.env.PW_CLICK_DRAWS_ROUNDS ?? 3)
const BUDGET = { paint: 100, settled: 300 }
const CLICK_MS = 20_000
interface Click {
  paint: number; settled: number; draws: Counts; reference: number; budget: { paint: number; settled: number }
  /** Where the click's time was read (event-start.ts): from 'listener', paint and settled are lower bounds. */
  from: EventStartFrom
  /** The click on the page's clock (ms), the commits a chat's body ran in since, and what reached the page since. */
  at: number; ran: BodyRun[]; heard: Heard[]
}

/** One mouse click: its times, and every counted draw from the click until the page is at rest again. */
async function clickRead(page: Page, browserName: string, target: Locator, after?: () => Promise<void>, at?: { x: number; y: number }): Promise<Click> {
  await idle(page)
  const reference = await isolatedReferenceWallMs(page)
  const fast = FAST_CORE_ISOLATED_MS[browserName]!
  await idle(page)
  const n = await page.evaluate(() => (window as unknown as { __clicks: unknown[] }).__clicks.length)
  // A target that is not there fails here and by name, not at the end of the test's own time.
  await target.click({ timeout: CLICK_MS, ...(at ? { position: at } : {}) })
  await page.waitForFunction((i) => ((window as unknown as { __clicks: Array<{ settled: number }> }).__clicks[i]?.settled ?? -1) >= 0, n, { timeout: 30_000 })
  if (after) await after()
  await rest(page)
  const read = await page.evaluate((i) => {
    const w = window as unknown as { __walnutRenderCounts: Record<string, number>; __clicks: ClickRecord[]; __bodyRuns: BodyRun[]; __heard: Heard[] }
    const c = w.__clicks[i]!
    const draws: Record<string, number> = {}
    for (const [k, v] of Object.entries(w.__walnutRenderCounts)) { const d = v - (c.before[k] ?? 0); if (d > 0) draws[k] = d }
    // A commit counted before the click is no part of this read.
    const ran = w.__bodyRuns.splice(0).filter((r) => r.error !== undefined || r.count > (c.before[`SessionPanelBody@${r.chat}`] ?? 0))
    return { paint: c.paint, settled: c.settled, from: c.from, draws, at: c.at, ran, heard: w.__heard.filter((h) => h.at >= c.at) }
  }, n)
  return { ...read, reference, budget: { paint: longTaskBudget(BUDGET.paint, reference, fast), settled: longTaskBudget(BUDGET.settled, reference, fast) } }
}

/** What the header of each chat on screen folds to, and how wide the chat is: what a resize may change in it. */
const headers = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.main-page-session-column .session-panel')].map((p) => {
  const row = p.querySelector<HTMLElement>('.session-panel-header-top')
  return {
    width: Math.round(p.getBoundingClientRect().width),
    fit: row?.getAttribute('data-header-fit') ?? '',
    band: row?.getAttribute('data-title-band') ?? '',
    bandPx: row?.style.getPropertyValue('--title-band') ?? '',
  }
}))

const sum = (draws: Counts, keys: readonly string[]) => keys.reduce((n, k) => n + (draws[k] ?? 0), 0)

interface Mode { name: string; tag: string; flags?: Record<string, boolean> }
// As shipped, and with every experiment on, as the user's own app runs (quiet_rail off: the
// rail's links are what this spec clicks).
const MODES: Mode[] = [
  { name: 'experiments as shipped', tag: '' },
  { name: 'every experiment on', tag: '+every', flags: { every_experiment: true, quiet_rail: false } },
]

for (const mode of MODES) test.describe(mode.name, () => {
test('a click that changes nothing a chat shows draws no chat, at the user\'s page weight', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await openHeavyHome(page, mode.flags)
  const homeCensus = await census(page)

  const home = page.locator('.sidebar-home-group a[href="/"]')
  const org = page.locator('[data-testid="sidebar-org"]').first()
  const ceo = page.getByRole('option', { name: 'CEO' })
  // A VP's channel is listed under its project's name.
  const vp = page.getByRole('option', { name: 'Project 1', exact: true })
  const orgShown = page.locator('[data-testid="org-page"]')
  const homeShown = page.locator('.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel').first()
  const taskToggle = page.locator('.sidebar-home-group .app-task-panel-toggle')
  const todoHide = page.locator('.todo-panel-toolbar .todo-panel-hide')
  const todo = page.locator('.todo-panel')
  const panel = page.locator(REAL_PANEL).first()
  const backdrop = page.locator('.open-walnut-fullscreen-backdrop')

  // Once first, unread: each page's code and data warm, Org open on Main as a returning user's is.
  await org.click({ timeout: CLICK_MS })
  await ceo.click({ timeout: CLICK_MS })
  await expect(orgShown).toBeVisible({ timeout: 30_000 })
  await drawWholeChats(page)
  await idle(page)
  const orgCensus = await census(page)
  await home.click({ timeout: CLICK_MS })
  await expect(homeShown).toBeVisible({ timeout: 30_000 })
  await idle(page)

  const seen: Record<string, Click[]> = {}
  const add = (k: string, c: Click) => {
    (seen[k] ??= []).push(c)
    console.log(`CLICK-DRAWS-STEP ${browserName}${mode.tag} ${k} ${JSON.stringify({ paint: c.paint, settled: c.settled, from: c.from, draws: c.draws, reference: c.reference, budget: c.budget })}`)
    return c
  }
  /** Why each chat's body ran for a click; for one over its limit also what reached the page meanwhile. */
  const why = (k: string, c: Click, over: boolean) => {
    for (const r of c.ran) console.log(`CLICK-DRAWS-RAN ${browserName}${mode.tag} ${k} ${ranLine(r, c.at)}`)
    if (over) console.log(`CLICK-DRAWS-HEARD ${browserName}${mode.tag} ${k} ${heardLine(c.heard, c.at)}`)
  }
  const homeChats = HOME_COLUMNS.map(chatKey)
  /** No chat of the home page ran its body or its history's: what a click that is not theirs must leave. */
  const noHomeChatDrew = (k: string, c: Click) => {
    const bodies = c.draws['SessionPanelBody@home-column'] ?? 0
    const histories = sum(c.draws, homeChats)
    expect.soft(bodies, `${k}: draws of the home page's chat panels (${JSON.stringify(c.draws)})`).toBe(0)
    expect.soft(histories, `${k}: draws of the home page's chat histories (${JSON.stringify(c.draws)})`).toBe(0)
    if (bodies + histories > 0) why(k, c, true)
  }
  /** The chats on Home, by column, as they are now (a chat opened from the taskbar takes a column). */
  const chatsShown = () => page.locator(REAL_PANEL).evaluateAll((els) => els.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((e) => e.closest('[data-session-id]')?.getAttribute('data-session-id') ?? ''))
  /** One chat's full screen is not the others': neither their histories nor their bodies run for it. */
  const othersDrewNothing = (k: string, c: Click, others: string[]) => {
    const histories = sum(c.draws, others.map(chatKey))
    const bodies = sum(c.draws, others.map(bodyKey))
    expect.soft(histories, `${k}: draws of the other chats' histories (${JSON.stringify(c.draws)})`).toBe(0)
    expect.soft(bodies, `${k}: draws of the other chats' panel bodies (${JSON.stringify(c.draws)})`).toBe(0)
    if (bodies + histories > 0) why(k, c, true)
  }
  const foldNotes: Array<{ step: string; before: unknown; after: unknown; seen: HeaderSeen[] }> = []

  for (let round = 0; round < ROUNDS; round++) {
    // The rail's Org entry, then a channel and back, then Home again: Home's chats are not on show
    // for any of it and show the same on the way back.
    noHomeChatDrew('home>org', add('home>org', await clickRead(page, browserName, org, () => expect(orgShown).toBeVisible({ timeout: 30_000 }))))
    const toVp = add('org-channel:main>vp', await clickRead(page, browserName, vp))
    noHomeChatDrew('org-channel:main>vp', toVp)
    const toMain = add('org-channel:vp>main', await clickRead(page, browserName, ceo))
    noHomeChatDrew('org-channel:vp>main', toMain)
    noHomeChatDrew('org>home', add('org>home', await clickRead(page, browserName, home, () => expect(homeShown).toBeVisible({ timeout: 30_000 }))))

    // The task panel hidden by the rail's toggle and by its own key, and shown again. The chats get
    // wider and narrower: what their headers fold to before and after is kept beside the draws.
    for (const [k, target] of [['task-panel:rail-hide', taskToggle], ['task-panel:rail-show', taskToggle], ['task-panel:own-hide', todoHide], ['task-panel:show-again', taskToggle]] as const) {
      const before = await headers(page)
      await watchHeaders(page)
      const c = add(k, await clickRead(page, browserName, target))
      // Every state each title row went through for the click: a chat whose row shows two ran its body twice.
      foldNotes.push({ step: `${k}#${round}`, before, after: await headers(page), seen: await headersSeen(page) })
      // Known, and driven by the layout: each chat's box changes, so each runs its body and its
      // history's for the new width (toggleDraws). Held where each engine was measured, to be lowered.
      const most = toggleDraws(browserName, k.endsWith('-hide'))
      for (const sid of HOME_COLUMNS) {
        expect.soft(c.draws[bodyKey(sid)] ?? 0, `${k}: draws of the chat panel of ${sid} (${JSON.stringify(c.draws)})`).toBeLessThanOrEqual(most.body)
        expect.soft(c.draws[chatKey(sid)] ?? 0, `${k}: draws of the chat history of ${sid} (${JSON.stringify(c.draws)})`).toBeLessThanOrEqual(most.history)
      }
      // What each body ran for, also when the step holds: the number is a ratchet, and this is what brings it down.
      why(`${k}#${round}`, c, HOME_COLUMNS.some((sid) => (c.draws[bodyKey(sid)] ?? 0) > most.body || (c.draws[chatKey(sid)] ?? 0) > most.history))
    }
    await expect(todo).toBeVisible()

    // Full screen and back by the backdrop (its gutter, beside the sheet): the other three chats are not part of it.
    const others = (await chatsShown()).slice(1)
    expect(others.filter(Boolean), 'three more chats on Home beside the one that goes full screen').toHaveLength(3)
    const enter = add('fullscreen:enter', await clickRead(page, browserName, panel.locator('.session-panel-expand'), () => expect(panel).toHaveClass(/open-walnut-fullscreen/)))
    othersDrewNothing('fullscreen:enter', enter, others)
    // While one chat is full screen, can another chat's expand key be reached at all? By the
    // mouse (what is on top at its centre), and by the keyboard (focus, then Enter). Where it
    // can, the take is made and its draws read: the taker's own body, and the holder's.
    if (round === 0) {
      const otherPanel = page.locator(REAL_PANEL).nth(1)
      const otherKey = otherPanel.locator('.session-panel-expand')
      const reach = await otherKey.evaluate((el: HTMLElement) => {
        const r = el.getBoundingClientRect()
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        el.focus()
        return {
          box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          mouse: !!top && (top === el || el.contains(top)),
          onTop: top ? `${top.tagName.toLowerCase()}.${String((top as HTMLElement).className).split(' ').slice(0, 3).join('.')}` : null,
          focused: document.activeElement === el,
          inert: el.closest('[inert]') !== null,
          hiddenFromAT: el.closest('[aria-hidden="true"]') !== null,
        }
      }).catch((e: Error) => ({ error: e.message }))
      console.log(`CLICK-DRAWS-NOTE ${browserName}${mode.tag} other-expand-while-fullscreen ${JSON.stringify(reach)}`)
      const holder = HOME_COLUMNS[0]!
      const taker = await otherPanel.getAttribute('data-session-id') ?? ''
      const read = async (how: string, act: () => Promise<void>) => {
        const draws = await drawsDuring(page, act)
        const took = await otherPanel.evaluate((el) => el.classList.contains('open-walnut-fullscreen'))
        console.log(`CLICK-DRAWS-NOTE ${browserName}${mode.tag} take-fullscreen:${how} ${JSON.stringify({ took, takerBody: draws[bodyKey(taker)] ?? 0, takerHistory: draws[chatKey(taker)] ?? 0, holderBody: draws[bodyKey(holder)] ?? 0, holderHistory: draws[chatKey(holder)] ?? 0 })}`)
        return took
      }
      let took = false
      if ('mouse' in reach && reach.mouse) took = await read('mouse', () => otherKey.click({ timeout: 5_000 }))
      else if ('focused' in reach && reach.focused) took = await read('keyboard', () => page.keyboard.press('Enter'))
      if (took) {
        // Back to the first chat full screen, as the steps below expect.
        await backdrop.click({ position: { x: 4, y: 4 }, timeout: CLICK_MS })
        await expect(otherPanel).not.toHaveClass(/open-walnut-fullscreen/)
        await panel.locator('.session-panel-expand').click({ timeout: CLICK_MS })
        await expect(panel).toHaveClass(/open-walnut-fullscreen/)
      }
    }
    const leave = add('fullscreen:backdrop', await clickRead(page, browserName, backdrop, () => expect(panel).not.toHaveClass(/open-walnut-fullscreen/), { x: 4, y: 4 }))
    othersDrewNothing('fullscreen:backdrop', leave, others)
    // With a view open beside the chat (Files): leaving closes the view too, a write of that panel's kept view.
    const filesChip = panel.locator('[data-header-id="files"]').first()
    if (await filesChip.isVisible()) {
      const files = add('fullscreen:files-open', await clickRead(page, browserName, filesChip, () => expect(panel).toHaveClass(/open-walnut-fullscreen/)))
      othersDrewNothing('fullscreen:files-open', files, others)
      const leaveView = add('fullscreen:backdrop-with-view', await clickRead(page, browserName, backdrop, () => expect(panel).not.toHaveClass(/open-walnut-fullscreen/), { x: 4, y: 4 }))
      othersDrewNothing('fullscreen:backdrop-with-view', leaveView, others)
      // One panel left full screen and closed its view: at most that one panel's body ran.
      expect.soft(leaveView.draws['SessionPanelBody@home-column'] ?? 0, `fullscreen:backdrop-with-view: panel bodies run, one panel's own at most (${JSON.stringify(leaveView.draws)})`).toBeLessThanOrEqual(3)
      if ((leaveView.draws['SessionPanelBody@home-column'] ?? 0) > 3) why('fullscreen:backdrop-with-view', leaveView, true)
    } else if (round === 0) console.log(`CLICK-DRAWS-NOTE ${browserName}${mode.tag} the Files chip is folded away at this width: its steps are left out`)

    // A task link in a chat: the task opens in the list; no chat shows anything else for it.
    const link = page.locator('.main-page-session-column a.task-link').last()
    await expect(link, 'a chat on Home holds a task link (click-draws-page.ts gives the first heavy chat one)').toHaveCount(1, { timeout: 10_000 })
    await link.scrollIntoViewIfNeeded()
    const linked = add('task-link', await clickRead(page, browserName, link))
    expect.soft(sum(linked.draws, homeChats), `task-link: draws of the chat histories (${JSON.stringify(linked.draws)})`).toBe(0)
    expect.soft(linked.draws['SessionPanelBody@home-column'] ?? 0, `task-link: panel bodies run (${JSON.stringify(linked.draws)})`).toBe(0)
    if (sum(linked.draws, homeChats) + (linked.draws['SessionPanelBody@home-column'] ?? 0) > 0) why('task-link', linked, true)

    // A closed chat opened from the taskbar's "more" menu: it takes a column; the chats that stay are not part of it.
    const stayed = await chatsShown()
    await page.getByTestId('session-taskbar-recent-more').click({ timeout: CLICK_MS })
    const row = page.locator('.session-taskbar-more-row .session-taskbar-open').first()
    await expect(row).toBeVisible()
    const opened = add('taskbar-open', await clickRead(page, browserName, row))
    const still = await chatsShown()
    const kept = stayed.filter((s) => s && still.includes(s))
    expect.soft(sum(opened.draws, kept.map(chatKey)), `taskbar-open: draws of the histories of the chats that stayed, ${JSON.stringify(kept)} (${JSON.stringify(opened.draws)})`).toBe(0)
  }

  // The task a chat names in a message is renamed on another device, then given a new session
  // (what happens each time the user starts work on a task a chat links to). Read on Home with its
  // chats as the rounds left them; printed for the number, judged by nothing yet.
  let row = linkTaskRow()
  for (const [k, change] of [
    ['linked-task:renamed', { title: 'Water the bean bed twice' }],
    ['linked-task:new-session', { session_id: 'pw-click-draws-new-session', session_ids: ['pw-click-draws-new-session'] }],
  ] as const) {
    row = { ...row, ...change, updated_at: new Date().toISOString() }
    const reference = await isolatedReferenceWallMs(page)
    const read = await frameRead(page, 'task:updated', { task: row })
    const rows = Object.fromEntries(Object.entries(read.draws).filter(([key]) => key.startsWith(ROWS_KEY)).map(([key, n]) => [key.slice(ROWS_KEY.length), n]))
    console.log(`CLICK-DRAWS-FRAME ${browserName}${mode.tag} ${k} ${JSON.stringify({
      shown: read.shown, settled: read.settled, block: read.block, reference,
      rows: Object.values(rows).reduce((a, b) => a + b, 0), rowsByChat: rows,
      panels: read.draws.SessionPanelBody ?? 0, histories: read.draws.SessionChatHistory ?? 0, home: read.draws.MainPage ?? 0, list: read.draws.TodoPanel ?? 0,
      linksWithTheNewName: await page.locator('.main-page-session-column a.task-link', { hasText: 'Water the bean bed twice' }).count(),
    })}`)
    // The read is of something: the frame reached the page, and the page drew for it.
    expect.soft(read.shown, `${k}: the frame reached the page and something counted drew for it (${JSON.stringify(read.draws)})`).toBeGreaterThanOrEqual(0)
  }

  // The page's own chats are as seeded to the end, whatever the server made of their tasks meanwhile.
  expect.soft(await chatTasksOffSeed(page, `${browserName}${mode.tag}, the end`), CHAT_TASKS_RULE).toEqual([])

  const worst = (key: 'paint' | 'settled') => Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, Math.max(...v.map((c) => c[key]))]))
  const draws = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.map((c) => ({ panels: c.draws.SessionPanelBody ?? 0, histories: c.draws.SessionChatHistory ?? 0, home: c.draws.MainPage ?? 0, list: c.draws.TodoPanel ?? 0 }))]))
  const facts = JSON.stringify({ browserName, mode: mode.name, budget: BUDGET, census: { home: homeCensus, org: orgCensus }, worst: { paint: worst('paint'), settled: worst('settled') }, draws, foldNotes })
  test.info().annotations.push({ type: 'click-draws', description: facts })
  console.log('CLICK-DRAWS ' + facts + startNote(Object.values(seen).flat().map((c) => c.from)))
})
})
