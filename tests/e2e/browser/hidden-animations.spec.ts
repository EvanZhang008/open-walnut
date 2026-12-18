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
 *
 * And a held animation stays the style's own. 2026-12-18, read in Chromium on the four working
 * chats: the hold paused and played each animation by script, and one so touched was no longer ended
 * when its rule stopped applying. A chat that stopped after Home had been away kept its glyph's
 * animation, running, on a button whose class asked for none; when it worked again the button
 * carried two. So, read in the page after every step: each CSS animation is one its element's style
 * asks for, no element carries the same one twice, a stopped chat's glyph carries none and stands
 * still, a working chat's carries one. One fixed case (a stop before Home was ever away, a stop
 * after, a start), and a seeded random walk over the task panel's key, Settings and back, a chat
 * full screen, and sessions that stop and start (PW_MOTION_WALK_SEEDS, PW_MOTION_WALK_STEPS).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, REAL_PANEL, seedColumns } from './draft-helpers'
import { openWorkingHome, WORKING_COLUMNS } from './heavy-working-home'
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

/** Lets a case play a pushed event on the page's own socket, as the server pushes a session's status. */
async function playableSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Native = window.WebSocket
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        ;(window as unknown as { __playFrame?: (name: string, data: unknown) => void }).__playFrame = (name, data) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, seq: 1, data }) }))
      }
    } as typeof WebSocket
  })
}

/**
 * Each working session's status as the server holds it; the answer pushes its next revision: the
 * session runs a turn, or stopped (the glyph in a chat's head reads the session's live status first).
 */
async function sessionSwitch(page: Page): Promise<(sid: string, on: boolean) => Promise<void>> {
  const statuses = await page.evaluate(async (ids) => (await (await fetch(`/api/sessions/status?ids=${encodeURIComponent(ids.join(','))}`)).json()).statuses as Record<string, Record<string, unknown>>, [...WORKING_COLUMNS])
  for (const sid of WORKING_COLUMNS) expect(statuses[sid], `the server's status of ${sid}`).toBeTruthy()
  let revision = Math.max(...WORKING_COLUMNS.map((sid) => Number(statuses[sid]!.statusRevision) || 0)) + 100
  return async (sid, on) => {
    revision += 1
    await page.evaluate(({ sid, status }) => (window as unknown as { __playFrame: (name: string, data: unknown) => void }).__playFrame('session:status-changed', { sessionId: sid, status }), {
      sid, status: { ...statuses[sid]!, process_status: on ? 'running' : 'stopped', statusRevision: revision, statusUpdatedAt: new Date().toISOString() },
    })
  }
}

const GLYPH = '.task-quick-phase-btn'
const glyphIn = (sid: string) => `.session-panel[data-session-id="${sid}"] ${GLYPH}`

interface Glyph { cls: string; animations: string[]; opacity: number[] }
/** The status glyph in a chat's head: its class, the CSS animations on it (a transition is not one), and its opacity read four times over 0.9 s (one that breathes moves). */
const glyphOf = (page: Page, sid: string) => page.evaluate(async (sel): Promise<Glyph | null> => {
  const el = document.querySelector(sel)
  if (!el) return null
  const opacity: number[] = []
  for (let i = 0; i < 4; i++) {
    opacity.push(Number(Number(getComputedStyle(el).opacity).toFixed(3)))
    if (i < 3) await new Promise((r) => setTimeout(r, 300))
  }
  return { cls: el.className, animations: el.getAnimations().filter((a) => !!(a as CSSAnimation).animationName).map((a) => `${(a as CSSAnimation).animationName} ${a.playState}`), opacity }
}, glyphIn(sid))

/** How many CSS animations each chat's glyph carries. */
const glyphAnimations = (page: Page) => page.evaluate(({ sids, GLYPH }) => Object.fromEntries(sids.map((sid) => {
  const el = document.querySelector(`.session-panel[data-session-id="${sid}"] ${GLYPH}`)
  return [sid, el ? el.getAnimations().filter((a) => !!(a as CSSAnimation).animationName).length : -1]
})), { sids: [...WORKING_COLUMNS], GLYPH })

/** The CSS animations on the page that their element's style does not ask for, and the ones an element carries twice. */
const strayAnimations = (page: Page) => page.evaluate(() => {
  const desc = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.className).split(' ').filter(Boolean).slice(0, 3).join('.')}`
  const stray: string[] = []
  const twice: string[] = []
  const counts = new Map<Element, Map<string, number>>()
  for (const a of document.getAnimations()) {
    const name = (a as CSSAnimation).animationName
    const effect = a.effect as KeyframeEffect | null
    const t = effect?.target
    if (!name || !t) continue
    const pseudo = effect.pseudoElement ?? ''
    const what = `${name} (${a.playState}) on ${desc(t)}${pseudo}`
    if (!getComputedStyle(t, pseudo || null).animationName.split(',').map((n) => n.trim()).includes(name)) stray.push(what)
    const per = counts.get(t) ?? counts.set(t, new Map()).get(t)!
    const n = (per.get(`${pseudo}|${name}`) ?? 0) + 1
    per.set(`${pseudo}|${name}`, n)
    if (n === 2) twice.push(what)
  }
  return { stray, twice }
})

const HOME_AWAY = '.main-page-wrapper-hidden'
const still = (g: Glyph | null): boolean => !!g && new Set(g.opacity).size === 1

test('an endless animation ends with its rule after Home was away: a chat that stops keeps a still glyph with no animation, and one that works again has one', async ({ page }) => {
  await playableSocket(page)
  await serveProductionBundle(page)
  await openWorkingHome(page)
  const turn = await sessionSwitch(page)
  const [first, second] = WORKING_COLUMNS
  const running = (sid: string) => page.evaluate((sel) => !!document.querySelector(sel)?.classList.contains('task-circle-running'), glyphIn(sid))
  await membersIn(page, REAL_PANEL)
  await noHiddenRunning(page, 'Home, four chats working')
  const start = await glyphOf(page, second)
  // The control: a chat that stops before Home was ever away (nothing held its glyph yet).
  await turn(first, false)
  await expect.poll(() => running(first), { message: `${first} stopped: its glyph is no longer a Working one` }).toBe(false)
  const neverAway = await glyphOf(page, first)
  // Home goes away and comes back: every glyph in it was held, and let go.
  await page.evaluate(() => document.querySelector<HTMLElement>('.sidebar a[href^="/settings"]')?.click())
  await expect(page.locator(HOME_AWAY)).toHaveCount(1, { timeout: 30_000 })
  await noHiddenRunning(page, 'Settings, Home hidden behind it')
  const away = (await infiniteAnimations(page)).filter((a) => a.state === 'paused').length
  await page.evaluate(() => document.querySelector<HTMLElement>('.sidebar a[href="/"]')?.click())
  await expect(page.locator(HOME_AWAY)).toHaveCount(0, { timeout: 30_000 })
  await playingIn(page, REAL_PANEL)
  await noHiddenRunning(page, 'Home again')
  // A chat stops after that, and works again.
  await turn(second, false)
  await expect.poll(() => running(second), { message: `${second} stopped: its glyph is no longer a Working one` }).toBe(false)
  const afterAway = await glyphOf(page, second)
  const pageStopped = await strayAnimations(page)
  await turn(second, true)
  await expect.poll(() => running(second), { message: `${second} works again: its glyph is a Working one` }).toBe(true)
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const again = await glyphOf(page, second)
  const pageAgain = await strayAnimations(page)
  console.log(`HIDDEN-MOTION-LEFTOVER ${JSON.stringify({ start, neverAway, heldWhileAway: away, afterAway, pageStopped, again, pageAgain })}`)

  expect(start?.animations, 'a working chat\'s glyph: one animation').toEqual(['task-working-pulse running'])
  expect(still(start), `a working chat's glyph breathes (its opacity over 0.9 s: ${start?.opacity})`).toBe(false)
  expect(away, 'endless animations held while Home was away (the case has members)').toBeGreaterThan(0)
  expect(neverAway?.animations, 'the chat that stopped before Home was away: the animations on its glyph').toEqual([])
  expect(afterAway?.animations, 'the chat that stopped after Home was away: the animations on its glyph').toEqual([])
  expect(still(afterAway), `the chat that stopped after Home was away: its glyph stands still (its opacity over 0.9 s: ${afterAway?.opacity})`).toBe(true)
  expect(pageStopped, 'after the stop: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
  expect(again?.animations, 'the chat that works again: the animations on its glyph').toEqual(['task-working-pulse running'])
  expect(pageAgain, 'after the start: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
})

/** mulberry32: the same numbers for the same seed, everywhere. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WALK_SEEDS = (process.env.PW_MOTION_WALK_SEEDS ?? '20261218').split(',').map(Number)
const WALK_STEPS = Number(process.env.PW_MOTION_WALK_STEPS ?? 24)
/** A chat panel that is full screen, its page on show or away. */
const ANY_SHEET = '.session-panel.open-walnut-fullscreen'

for (const seed of WALK_SEEDS) {
  test(`random use, seed ${seed}, ${WALK_STEPS} steps: after every step no endless animation runs in a hidden box, none on show is stopped, none outlives its rule, and each chat's glyph carries one while it works and none once it stopped`, async ({ page }) => {
    test.setTimeout(300_000 + WALK_STEPS * 30_000)
    await playableSocket(page)
    await serveProductionBundle(page)
    await openWorkingHome(page)
    const turn = await sessionSwitch(page)
    const working = new Map<string, boolean>(WORKING_COLUMNS.map((sid) => [sid, true]))
    const r = seeded(seed)
    /** The most held at once, the steps that left Home away with motion held, and the stops and starts. */
    const seen = { held: 0, away: 0, stops: 0, starts: 0 }
    const has = (selector: string) => page.evaluate((sel) => !!document.querySelector(sel), selector)
    /** A press made inside the page, with no pointer: what covers the key (a full-screen chat) does not matter. */
    const press = (selector: string, nth = 0) => page.evaluate(({ selector, nth }) => { const el = document.querySelectorAll<HTMLElement>(selector)[nth]; el?.click(); return !!el }, { selector, nth })
    /** What a step can be, by weight. Each takes one number of the sequence, so a seed is the same walk whatever the page did. */
    const KINDS: Array<[number, (a: number) => Promise<string>]> = [
      [3, async () => ((await press('.app-task-panel-toggle')) ? 'the task panel\'s key is pressed' : 'no task panel key on this page')],
      [3, async () => {
        if (await has(HOME_AWAY)) return (await press('.sidebar a[href="/"]')) ? 'Home comes back' : 'no Home link'
        return (await press('.sidebar a[href^="/settings"]')) ? 'he goes to Settings' : 'no Settings link'
      }],
      [2, async (a) => {
        if (await has(ANY_SHEET)) return (await press(`${ANY_SHEET} .session-panel-expand`)) ? 'the full-screen chat closes' : 'no key to close the chat'
        const i = Math.floor(a * WORKING_COLUMNS.length)
        await press(`${REAL_PANEL} .session-panel-expand`, i)
        return `chat ${i} goes full screen`
      }],
      [4, async (a) => {
        const sid = WORKING_COLUMNS[Math.floor(a * WORKING_COLUMNS.length)]!
        const on = !working.get(sid)
        working.set(sid, on)
        seen[on ? 'starts' : 'stops']++
        await turn(sid, on)
        return `${sid} ${on ? 'works again' : 'stops working'}`
      }],
    ]
    const total = KINDS.reduce((sum, [weight]) => sum + weight, 0)
    const expected = () => Object.fromEntries(WORKING_COLUMNS.map((sid) => [sid, working.get(sid) ? 1 : 0]))

    await noHiddenRunning(page, `seed ${seed}, before the first step`)
    const trail: string[] = []
    for (let step = 1; step <= WALK_STEPS; step++) {
      let x = r() * total
      const [, run] = KINDS.find(([weight]) => (x -= weight) < 0) ?? KINDS[0]!
      const did = await run(r())
      trail.push(`${step} ${did}`)
      const where = `seed ${seed}, step ${step} (${did}); before it: ${trail.slice(-6, -1).join(' | ')}`
      // A stop or a start reaches the glyph in a draw of its own: until it stands as it must, then the rules.
      await expect.poll(() => glyphAnimations(page), { timeout: 15_000, message: `${where}: how many animations each chat's glyph carries (1 while it works, 0 once it stopped)` }).toEqual(expected())
      await noHiddenRunning(page, where)
      expect(await strayAnimations(page), `${where}: animations no style asks for, and animations an element carries twice`).toEqual({ stray: [], twice: [] })
      const held = (await infiniteAnimations(page)).filter((a) => a.state === 'paused').length
      seen.held = Math.max(seen.held, held)
      if (held > 0 && await has(HOME_AWAY)) seen.away++
    }
    console.log(`HIDDEN-MOTION-WALK ${JSON.stringify({ seed, steps: WALK_STEPS, ...seen, trail })}`)
    // Not green by a walk that hid nothing: motion was held on the way, and sessions stopped and started.
    expect(seen.held, 'the most endless animations held at once').toBeGreaterThan(0)
    if (WALK_STEPS >= 24) {
      expect(seen.away, 'steps that left Home away with motion held').toBeGreaterThan(0)
      expect(seen.stops, 'sessions that stopped').toBeGreaterThan(0)
      expect(seen.starts, 'sessions that worked again').toBeGreaterThan(0)
    }
  })
}
