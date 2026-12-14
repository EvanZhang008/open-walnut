/**
 * No animation without end runs where nobody can see it, on a page as heavy as the user's.
 *
 * 2026-12-13, measured on a copy of the user's data in WebKit: Home's task panel was collapsed
 * (width 0, opacity 0), and seven Working glyphs inside it went on breathing (working-pulse.css).
 * With them WebKit drew 3 to 21 frames in 4 s once the page was still, against about 240 with them
 * stopped, while the main thread sat free: every click's answer waited for a frame that came every
 * 200 to 1,300 ms. An animation that runs on is paid for in every frame, seen or not.
 *
 * The rule, read in the page: `document.getAnimations()` holds no running animation of infinite
 * iterations whose target is hidden: `checkVisibility` with opacity and visibility checked says so,
 * or the target or a box above it has no size and clips what it holds, or has opacity 0, or sits
 * wholly outside a parent that clips and does not scroll (Home's own hide moves it out of the window). Two
 * places of heavy-page.ts's page: Home with its task panel collapsed beside four chats, and /org
 * with Home hidden behind it. Each first shows that Working glyphs are there to animate (a pulse in
 * the panel, in Home's hidden list), so the rule is judged with members present, never on an empty
 * page. Both engines (the Mac app is WebKit: PW_WEBKIT=1 ... --project webkit).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo } from './task-list-stub'
import { heavyOrg, pinBesideMain, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'

test.use({ viewport: { width: 1312, height: 790 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

/** A list of the user's size; every 25th open task is pinned and has a session running a turn (its circle breathes), as seven of his did. */
function tasks(n: number): Array<Record<string, unknown>> {
  const at = new Date().toISOString()
  return Array.from({ length: n }, (_, i) => {
    const done = i < n * 0.84
    const running = !done && i % 25 === 0
    return {
      id: `hidden-anim-${i}`, title: `Review item ${i}`, status: done ? 'done' : 'in_progress', phase: done ? 'COMPLETE' : 'IN_PROGRESS',
      priority: 'none', project: `Project ${i % 61}`, source: 'local', created_at: at, updated_at: at,
      description: '', summary: '', note: '', subtasks: [], tags: [], session_ids: [] as string[],
      ...(running ? { session_id: `hidden-anim-run-${i}`, session_ids: [`hidden-anim-run-${i}`], session_status: { process_status: 'running' }, pinned: true } : {}),
    }
  })
}

interface Endless { name: string; target: string; state: string; why: string }

/** Animations of infinite iterations, running or paused: each one's target, and why it is hidden ('' if seen). */
const infiniteAnimations = (page: Page, within?: string) => page.evaluate((sel) => {
  const desc = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.className).split(' ').filter(Boolean).slice(0, 3).join('.')}`
  const why = (el: Element): string => {
    if (!el.isConnected) return 'not in the document'
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return 'checkVisibility'
    for (let e: Element | null = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e)
      if (Number(cs.opacity) === 0) return `opacity 0 at ${desc(e)}`
      const r = e.getBoundingClientRect()
      const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible'
      if ((r.width === 0 || r.height === 0) && (e === el || clips)) return `no size at ${desc(e)}`
      // Moved wholly out of a parent that clips and does not scroll: no scroll brings it back
      // (Home's own hide moves it far up and left: .main-page-wrapper-hidden). A box of no size
      // shows what overflows it, so only a box with a size is judged by its place.
      const p = e.parentElement
      if (p && r.width > 0 && r.height > 0) {
        const pcs = getComputedStyle(p)
        const pr = p.getBoundingClientRect()
        const out = r.right <= pr.left || r.bottom <= pr.top || r.left >= pr.right || r.top >= pr.bottom
        if (out && /^(hidden|clip)$/.test(pcs.overflowX) && /^(hidden|clip)$/.test(pcs.overflowY)) return `${desc(e)} moved out of ${desc(p)}`
      }
    }
    return ''
  }
  return document.getAnimations()
    .filter((a) => (a.playState === 'running' || a.playState === 'paused') && a.effect?.getComputedTiming().iterations === Infinity)
    .filter((a) => !sel || !!(a.effect as KeyframeEffect | null)?.target?.closest(sel))
    .map((a) => {
      const effect = a.effect as KeyframeEffect | null
      const t = effect?.target ?? null
      const name = (a as CSSAnimation).animationName || a.id || a.constructor.name
      return { name, target: t ? `${desc(t)}${effect?.pseudoElement ?? ''}` : '?', state: a.playState, why: t ? why(t) : 'no target' }
    })
}, within)

async function heavyHome(page: Page, panel: 'shown' | 'collapsed'): Promise<void> {
  const shown = panel === 'shown' ? 'true' : 'false'
  const list = withOrgWork([...tasks(1169), ...heavyOrg()])
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  // The task panel shown or hidden by the user, beside the chats (MainPage homeTaskPanelShown).
  await page.route(/\/api\/ui-prefs(\?|$)/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: route.request().method() === 'GET' ? JSON.stringify({ prefs: { 'open-walnut-home-chat-visible': { v: 'false', ts: 1 }, 'open-walnut-home-todo-visible': { v: shown, ts: 1 } } }) : '{"ok":true}',
  }))
  await page.addInitScript((v) => { if (!sessionStorage.getItem('pw-hidden-anim')) { sessionStorage.setItem('pw-hidden-anim', '1'); localStorage.setItem('open-walnut-home-todo-visible', v) } }, shown)
  await answerPanelCount(page, '4')
  const ours = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    const all = [...real.tasks, ...list] as Array<{ id: string }>
    for (const t of all) ours.add(t.id)
    await route.fulfill({ json: { ...real, tasks: all } })
  })
  await keepTaskFramesTo(page, ours)
  await seedColumns(page, [DENSE_SESSION, ...HEAVY_HOME_SESSIONS])
  await pinBesideMain(page)
  await page.goto('/')
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(4, { timeout: 60_000 })
  await expect(page.locator(`.main-page-todo${panel === 'collapsed' ? '.collapsed' : ':not(.collapsed)'} .todo-panel`)).toHaveCount(1)
}

/** Until the page holds a running infinite animation in `where`, a selector of its targets' area. */
async function membersIn(page: Page, where: string): Promise<void> {
  await expect.poll(() => page.evaluate((sel) => document.getAnimations().some((a) => {
    const t = (a.effect as KeyframeEffect | null)?.target
    return a.effect?.getComputedTiming().iterations === Infinity && !!t?.closest(sel)
  }), where), { timeout: 60_000, message: `a Working glyph breathes in ${where} (the case has members)` }).toBe(true)
}

/** Until a Working glyph in `where` breathes again, running and on screen (it shows: it plays on). */
async function playingIn(page: Page, where: string): Promise<void> {
  await expect.poll(async () => (await infiniteAnimations(page, where)).some((a) => a.state === 'running' && !a.why), { timeout: 30_000, message: `a Working glyph breathes again in ${where}` }).toBe(true)
}

/**
 * The rule: no hidden one running, and no shown one left stopped, with the full list in the message.
 * Two frames first: an animation that started before them has had its start event (the engine sends
 * it in the frame's update, before its callbacks), which is when a hold catches a new one; and a
 * hold is taken in a frame's callbacks.
 */
async function noHiddenRunning(page: Page, where: string): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
  const all = await infiniteAnimations(page)
  console.log(`HIDDEN-ANIMATIONS ${where} ${JSON.stringify(all)}`)
  const hidden: Endless[] = all.filter((a) => a.state === 'running' && a.why)
  expect(hidden, `${where}: infinite animations running where nothing shows them (all of them: ${JSON.stringify(all)})`).toEqual([])
  const stopped: Endless[] = all.filter((a) => a.state === 'paused' && !a.why)
  expect(stopped, `${where}: infinite animations on show but stopped (all of them: ${JSON.stringify(all)})`).toEqual([])
}

test('no animation without end runs inside Home\'s collapsed task panel, beside four chats', async ({ page }) => {
  await heavyHome(page, 'collapsed')
  // The Working glyphs are in the panel (its pinned cards, rendered while it is collapsed).
  await expect(page.locator('.main-page-todo.collapsed .task-circle-running').first()).toBeAttached({ timeout: 60_000 })
  await membersIn(page, '.main-page-todo.collapsed')
  await noHiddenRunning(page, 'Home, task panel collapsed')
  // Hidden twice over (Home behind /org with its panel collapsed), then back on Home: still held.
  await page.locator('[data-testid="sidebar-org"]').first().click()
  await page.getByRole('option', { name: 'CEO' }).click()
  await expect(page.locator('[data-testid="org-page"]')).toBeVisible({ timeout: 60_000 })
  await noHiddenRunning(page, '/org, Home behind it with its task panel collapsed')
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(page.locator(`.main-page-wrapper:not(.main-page-wrapper-hidden) ${REAL_PANEL}`).first()).toBeVisible({ timeout: 30_000 })
  await noHiddenRunning(page, 'Home again, task panel collapsed')
  // Shown again, its glyphs breathe again.
  await page.getByRole('button', { name: 'Show task panel' }).click()
  await playingIn(page, '.main-page-todo:not(.collapsed)')
  await noHiddenRunning(page, 'Home, task panel shown again')
})

test('no animation without end runs in Home while it is hidden behind /org', async ({ page }) => {
  // The panel shown, so Home's list holds breathing glyphs when /org covers it.
  await heavyHome(page, 'shown')
  await membersIn(page, '.main-page-todo')
  await page.locator('[data-testid="sidebar-org"]').first().click()
  await page.getByRole('option', { name: 'CEO' }).click()
  await expect(page.locator('[data-testid="org-page"]')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('.main-page-wrapper-hidden .main-page-todo .task-circle-running').first()).toBeAttached()
  await noHiddenRunning(page, '/org, Home hidden behind it')
  // Back on Home, its glyphs breathe again.
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(page.locator('.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-todo .todo-panel')).toBeVisible({ timeout: 30_000 })
  await playingIn(page, '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-todo')
  await noHiddenRunning(page, 'Home again')
})
