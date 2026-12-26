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
 *
 * Out of view is hidden too: with many endless animations scrolled out of their chat, Chromium's main
 * thread stayed at work with nothing happening. So an endless animation scrolled far out of what its
 * scroller and the window show stands still soon after, and one he can see, or nearer than that, does
 * not: not in the frame it comes in either, by the wheel or by a jump made before the frame. How far is
 * far goes by what plays it (MARGINS): what the compositor can play is let run as far as Chromium draws
 * ahead of time, for a picture the page gave late to have it moving, and one case asks Chromium that it
 * plays all of those itself.
 *
 * The hold is a mark on the element (data-motion-held, web/src/utils/hidden-motion.ts) that one
 * style rule turns into a pause. Read with the rule above, every time: each marked element sits in
 * a hidden box, or is out of view where its mark says so, and carries an endless animation (a mark
 * left behind would stop what shows, or an animation with an end). And in the cases that watch for it,
 * script wrote to no CSS animation: no pause, play, end, seek or rate (the tab strip's slide seeked
 * every running animation of its strip, a Working dot in a tab too; its case puts such a dot in a real
 * strip and moves the pick). One write is let through: a running animation given back the very start
 * time it had before it was held, so that it is where it would be had it never stood still.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { seedShortcutBars } from './shortcut-test-fixture'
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

interface Endless { name: string; target: string; state: string; why: string; again: boolean; past: number; mark: string | null }

/**
 * Animations of infinite iterations, running or paused: each one's target, and why it is hidden ('' if seen).
 * `again`: it ran hidden at the last look at the whole page too (the same animation, not one like it).
 * `past`: how far its target is outside what the window and every box that clips it show, px (0: he can see some of it).
 * `mark`: the value of the hold's mark on its target, null when it carries none.
 */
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
  const past = (el: Element): number => {
    const r = el.getBoundingClientRect()
    let far = Math.max(-r.bottom, r.top - innerHeight, -r.right, r.left - innerWidth, 0)
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      const q = p.getBoundingClientRect()
      far = Math.max(far, q.top - r.bottom, r.top - q.bottom, q.left - r.right, r.left - q.right)
    }
    return Math.round(far)
  }
  const w = window as unknown as { __ranHidden?: Animation[] }
  const before = new Set(w.__ranHidden ?? [])
  const ranHidden: Animation[] = []
  const all = document.getAnimations()
    .filter((a) => (a.playState === 'running' || a.playState === 'paused') && a.effect?.getComputedTiming().iterations === Infinity)
    .filter((a) => !sel || !!(a.effect as KeyframeEffect | null)?.target?.closest(sel))
    .map((a) => {
      const effect = a.effect as KeyframeEffect | null
      const t = effect?.target ?? null
      const name = (a as CSSAnimation).animationName || a.id || a.constructor.name
      const hidden = t ? why(t) : 'no target'
      if (a.playState === 'running' && hidden) ranHidden.push(a)
      return { name, target: t ? `${desc(t)}${effect?.pseudoElement ?? ''}` : '?', state: a.playState, why: hidden, again: before.has(a), past: t ? past(t) : 0, mark: t?.getAttribute('data-motion-held') ?? null }
    })
  if (!sel) w.__ranHidden = ranHidden
  return all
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

/** The boxes whose motion is held: Home behind another page, and its task panel collapsed. */
const HIDDEN_BOXES = '.main-page-wrapper-hidden, .main-page-todo.collapsed'
const HELD = 'data-motion-held'

/** The mark's value on an element held because it is out of view (hidden-motion.ts OUT_OF_VIEW); empty in a hidden box. */
const OUT = 'view'

/** The marks that break the mark's own rule: on an element outside every hidden box (one marked as out of view: on show), or on one that carries no endless animation (its own, its ::before's, its ::after's). */
const strayMarks = async (page: Page): Promise<string[]> => [
  ...await page.evaluate(({ HELD, HIDDEN_BOXES, OUT }) => {
    const desc = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.className).split(' ').filter(Boolean).slice(0, 3).join('.')}`
    return Array.from(document.querySelectorAll(`[${HELD}]`)).flatMap((el) => {
      const endless = el.getAnimations({ subtree: true }).some((a) => (a.effect as KeyframeEffect | null)?.target === el && a.effect?.getComputedTiming().iterations === Infinity)
      return [...(el.closest(HIDDEN_BOXES) || el.getAttribute(HELD) === OUT ? [] : [`${desc(el)}: marked outside a hidden box`]), ...(endless ? [] : [`${desc(el)}: marked with no endless animation`])]
    })
  }, { HELD, HIDDEN_BOXES, OUT }),
  ...(await infiniteAnimations(page, `[${HELD}="${OUT}"]`)).filter((a) => a.past === 0 && !a.why).map((a) => `${a.target}: marked as out of view, on show`),
]

/** How many elements carry the mark of a hidden box now. */
const markCount = (page: Page) => page.evaluate((HELD) => document.querySelectorAll(`[${HELD}=""]`).length, HELD)

/**
 * Records every write script makes to a CSS animation from the page's start: a call that changes how
 * it plays, or its clock or its rate set. A transition, and an animation script made with
 * el.animate(), are not CSS animations and are not recorded.
 */
async function watchAnimationWrites(page: Page): Promise<void> {
  await page.addInitScript((HELD) => {
    const w = window as unknown as { __animationWrites: string[]; __startsPutBack: number }
    w.__animationWrites = []
    w.__startsPutBack = 0
    // Each animation's own start time, read as the mark goes on: the only value that may be written to it, and only while it runs.
    const own = new WeakMap<Animation, unknown>()
    const mark = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
      if (name === HELD && !this.hasAttribute(HELD)) for (const a of this.getAnimations({ subtree: true })) if (a.startTime !== null) own.set(a, a.startTime)
      mark.call(this, name, value)
    }
    const note = (a: Animation, what: string) => { if (typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation) w.__animationWrites.push(`${what} on ${a.animationName}`) }
    const proto = Animation.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of ['pause', 'play', 'reverse', 'finish', 'cancel', 'updatePlaybackRate']) {
      const real = proto[name]
      if (typeof real !== 'function') continue
      proto[name] = function (this: Animation, ...args: unknown[]) { note(this, `${name}()`); return real.apply(this, args) }
    }
    for (const name of ['currentTime', 'startTime', 'playbackRate']) {
      const real = Object.getOwnPropertyDescriptor(Animation.prototype, name)
      if (!real?.set || !real.get) continue
      const { get, set } = real
      Object.defineProperty(Animation.prototype, name, { configurable: true, enumerable: real.enumerable, get, set(this: Animation, v: unknown) {
        if (name === 'startTime' && this.playState === 'running' && v !== null && own.get(this) === v) w.__startsPutBack++
        else note(this, `${name} =`)
        set.call(this, v)
      } })
    }
  }, HELD)
}
/** How many held animations had their own start time put back since the page began. */
const startsPutBack = (page: Page) => page.evaluate(() => (window as unknown as { __startsPutBack?: number }).__startsPutBack ?? -1)
/** The writes recorded since the last look. */
const animationWrites = (page: Page) => page.evaluate(() => (window as unknown as { __animationWrites?: string[] }).__animationWrites?.splice(0) ?? ['not watched'])

const threeFrames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
/** Long enough for an observer to have said where each element stands: it tells after the frame it looked at. */
const observersTold = async (page: Page) => { for (let i = 0; i < 5; i++) await threeFrames(page) }

/**
 * The rule: no hidden one running, and no shown one left stopped, with the full list in the message.
 * Three frames first: an animation that started before them has had its start event (the engine sends
 * it in the frame's update, before its callbacks), which is when a hold catches a new one; and a
 * hold is taken in a frame's callbacks.
 * An animation that starts in a hidden box after those frames runs until its own start event, where
 * the hold catches it. Read on 2026-12-18 in Chromium, three walks of three, each at a chat that
 * works again while Home is away: at the look its glyph was held already, and the two animations of
 * its working line (the live dot, the label's scan) ran; three frames on the same two were held. So
 * what runs hidden at the first look is looked at again three frames on, and the rule is judged on
 * the same animations: none of them still runs there. Both looks are printed when the first found any.
 *
 * The second look is not a retry, and a leak that lasts is as red as with one look. The rule is not
 * run again until it passes: the second look asks one thing more of the animations the first look
 * caught, the same Animation objects (kept in the page as `__ranHidden`, `again` in the list), and
 * it is red when any one of them still runs hidden. An endless animation that runs on in a hidden
 * box is one of them at every look, so it is red; with the hold's start path broken, every hidden
 * glyph is. Every case that calls this is judged so, the two older ones too (the collapsed panel,
 * Home behind /org).
 * What passes, and only this:
 *   - one seen running hidden that is held, or gone, three frames on: after it was seen it ran
 *     hidden for those frames at most;
 *   - one whose animation is made anew within every three frames for as long as it is hidden (its
 *     element remounted, or its animation-name changed, each time), so that the second look finds
 *     another object each time; a steady one beside it is still red;
 *   - one that starts after the first look: it is none of those that look caught, and when that
 *     look caught none, no second look is taken. The single look this rule had before passed
 *     that one too.
 */
async function noHiddenRunning(page: Page, where: string): Promise<void> {
  await threeFrames(page)
  let all = await infiniteAnimations(page)
  console.log(`HIDDEN-ANIMATIONS ${where} ${JSON.stringify(all)}`)
  const first: Endless[] = all.filter((a) => a.state === 'running' && a.why)
  if (first.length > 0) {
    await threeFrames(page)
    all = await infiniteAnimations(page)
    console.log(`HIDDEN-ANIMATIONS-SECOND-LOOK ${where}: ${first.length} ran hidden at the first look (${first.map((a) => `${a.name} on ${a.target}`).join(', ')}); three frames on ${JSON.stringify(all)}`)
  }
  const hidden: Endless[] = first.length > 0 ? all.filter((a) => a.state === 'running' && a.why && a.again) : []
  expect(hidden, `${where}: infinite animations running where nothing shows them, at two looks three frames apart (all of them at the second: ${JSON.stringify(all)})`).toEqual([])
  const stopped: Endless[] = all.filter((a) => a.state === 'paused' && !a.why && (a.past === 0 || a.mark !== OUT))
  expect(stopped, `${where}: infinite animations on show but stopped (all of them: ${JSON.stringify(all)})`).toEqual([])
  // The mark's own rule. An animation that ended with its rule tells the page in a frame after it: until then, a little.
  await expect.poll(() => strayMarks(page), { timeout: 10_000, message: `${where}: marks outside a hidden box and not out of view, and marks on an element with no endless animation` }).toEqual([])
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

/**
 * Around how far out an animation is held (hidden-motion.ts COMPOSITED_MARGIN_PX for a dot, PAINTED_MARGIN_PX for
 * what only the main thread can play), px. `well`: farther out, where nothing runs. `just`: nearer, where all
 * plays on, so it moves when it comes in.
 */
const MARGINS = { dot: { well: 3_700, just: 3_300 }, painted: { well: 700, just: 500 } }
type Kind = keyof typeof MARGINS
const DOT = '[data-pw-dot] .task-working-pulse'

/**
 * Puts Working dots into the first working chat as a thread's task chips draw them (ThreadTaskChips.tsx):
 * `up` of them spread over all its messages, `end` in its last one; the chat stands at its end. The dots
 * of kind 'painted' breathe by their color, which only the main thread can play.
 */
async function dotsInChat(page: Page, up: number, end: number, kind: Kind): Promise<void> {
  const made = await page.evaluate(({ up, end, sel, painted }) => {
    if (painted) document.head.append(Object.assign(document.createElement('style'), { textContent: '@keyframes pw-painted { 50% { background-color: transparent } } [data-pw-dot] .task-working-pulse { animation-name: pw-painted }' }))
    const chat = document.querySelector<HTMLElement>(sel)!
    const messages = [...chat.querySelectorAll('.session-msg .markdown-body')]
    const chip = (to: Element) => {
      const row = document.createElement('div')
      row.className = 'org-thread-tasks'
      row.dataset.pwDot = ''
      row.innerHTML = '<button type="button" class="org-thread-task"><i class="wn-fixed task-working-pulse" style="background: var(--success)"></i><span class="wn-title">A task at work</span></button>'
      to.append(row)
    }
    for (let i = 0; i < up; i++) chip(messages[Math.floor(i * messages.length / up)]!)
    for (let i = 0; i < end; i++) chip(messages.at(-1)!)
    chat.scrollTop = chat.scrollHeight
    return document.querySelectorAll('[data-pw-dot]').length
  }, { up, end, sel: CHAT, painted: kind === 'painted' })
  expect(made, 'dots put into the chat').toBe(up + end)
}
const CHAT = `.session-panel[data-session-id="${WORKING_COLUMNS[0]}"] .session-history`

interface Frames { frames: number; stopped: string[]; late: string[]; beats: number }
/**
 * From now on every frame is read as it is about to be drawn, after its callbacks and its layout, and
 * after what the page does in its own observers of size (boxes deeper than any of the page's are told
 * of last, the second of them after all that the page is told with the first): of the dots in view in the chat, those held
 * (`stopped`), those whose clock did not move since the frame before (`late`), and how many different
 * beats they had at most (`beats`: they all began together, so one).
 */
const watchFrames = (page: Page) => page.evaluate(({ HELD, OUT, sel }) => {
  const w = window as unknown as { __frames: Frames }
  const f = w.__frames = { frames: 0, stopped: [], late: [], beats: 0 } as Frames
  const chat = document.querySelector(sel)!
  const dots = new Map([...chat.querySelectorAll('[data-pw-dot] .task-working-pulse')].map((el) => [el, el.getAnimations()[0]!]))
  let was = new Map<Element, number>(), then = 0
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none'
  document.body.append(probe)
  const under = (box: HTMLElement) => { for (let i = 0; i < 80; i++) { const inner = document.createElement('div'); inner.style.cssText = 'width:1px;height:1px'; box.append(inner); box = inner } return box }
  const deep = under(probe), deepest = under(deep)
  const last = new ResizeObserver(() => {
    last.disconnect()
    f.frames++
    const now = Number(document.timeline.currentTime), c = chat.getBoundingClientRect(), clocks = new Map<Element, number>(), beats = new Set<number>()
    for (const [el, a] of dots) {
      const r = el.getBoundingClientRect()
      if (r.bottom <= Math.max(0, c.top) || r.top >= Math.min(innerHeight, c.bottom) || r.right <= Math.max(0, c.left) || r.left >= Math.min(innerWidth, c.right)) continue
      const at = Number(a.currentTime), where = `frame ${f.frames}, ${Math.round(r.top - c.top)} px down the chat`
      if (el.getAttribute(HELD) === OUT) f.stopped.push(where)
      else if (now > then && (a.startTime === null || was.get(el) === at)) f.late.push(where)
      clocks.set(el, at)
      beats.add(Math.round(now - at))
    }
    f.beats = Math.max(f.beats, beats.size)
    was = clocks; then = now
  })
  const next = new ResizeObserver(() => { next.disconnect(); last.observe(deepest) })
  new ResizeObserver(() => next.observe(deep)).observe(probe)
  const turn = () => { probe.style.width = probe.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(turn) }
  requestAnimationFrame(turn)
}, { HELD, OUT, sel: CHAT })
const framesSeen = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frames }).__frames)
/** Counts from here on, start times put back too: what a case did to get where it begins is not the case. */
const countAnew = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __frames: Frames; __startsPutBack: number }
  Object.assign(w.__frames, { frames: 0, stopped: [], late: [], beats: 0 })
  w.__startsPutBack = 0
})

/**
 * A chat with dots all along it, at its end, every frame looked at from here on, and what each case
 * does with it: `settled` reads the rule at rest, `ended` what the frames showed. Null in an engine
 * that holds nothing out of view, once that is seen.
 * A case for each way of scrolling, not one for all: WebKit draws few frames here, so the turns of
 * the wheel take most of the time a case has.
 */
async function chatOfDots(page: Page, kind: Kind = 'dot'): Promise<{ dots: () => Promise<Array<{ state: string; past: number }>>; turn: (dy: number, turns: number) => Promise<void>; settled: (where: string) => Promise<void>; ended: () => Promise<void> } | null> {
  await watchAnimationWrites(page)
  await serveProductionBundle(page)
  await openWorkingHome(page)
  // An engine whose observer cannot look past a scroller's edge holds nothing out of view (hidden-motion.ts watchMotionInView).
  const holds = await page.evaluate(() => 'scrollMargin' in IntersectionObserver.prototype)
  const { well, just } = MARGINS[kind]
  await dotsInChat(page, 30, 3, kind)
  const dots = async () => (await infiniteAnimations(page, DOT)).map(({ state, past }) => ({ state, past }))
  const far = (all: Array<{ past: number }>) => all.filter((d) => d.past > well)
  // Members: dots well out of view, and dots he can see.
  await expect.poll(async () => { const all = await dots(); return [far(all).length > 10, all.filter((d) => d.past === 0).length > 0] }, { message: 'dots well out of view, and dots on show' }).toEqual([true, true])
  if (!holds) {
    await observersTold(page)
    expect((await dots()).filter((d) => d.state !== 'running'), 'an engine that cannot tell in time holds nothing').toEqual([])
    return null
  }
  const settled = async (where: string) => {
    await expect.poll(async () => far(await dots()).filter((d) => d.state === 'running').length, { timeout: 15_000, message: `${where}: Working dots running more than ${well} px out of view` }).toBe(0)
    expect((await dots()).filter((d) => d.past < just && d.state !== 'running'), `${where}: dots on show, or no farther out than ${just} px, that stand still`).toEqual([])
    await noHiddenRunning(page, where)
  }
  await settled('the chat at its end')
  await watchFrames(page)
  const box = (await page.locator(CHAT).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const turn = async (dy: number, turns: number) => {
    for (let i = 0; i < turns; i++) await page.mouse.wheel(0, dy)
    await page.waitForTimeout(300)
  }
  const ended = async () => {
    const { frames, stopped, late, beats } = await framesSeen(page)
    console.log(`HIDDEN-MOTION-VIEW ${JSON.stringify({ frames, stopped: stopped.slice(0, 20), late: late.slice(0, 20), beats, putBack: await startsPutBack(page) })}`)
    expect(frames, 'frames looked at').toBeGreaterThan(20)
    expect(stopped, `dots on show that stood still, in ${frames} frames`).toEqual([])
    expect(late, `dots on show, let go, whose clock did not move from one frame to the next, in ${frames} frames`).toEqual([])
    expect(beats, 'different beats among the dots on show in one frame: they began together').toBe(1)
    expect(await animationWrites(page), 'writes script made to a CSS animation').toEqual([])
  }
  return { dots, turn, settled, ended }
}

for (const { way, wheel } of [
  { way: 'the wheel turned up', wheel: [[-120, 45]] },
  { way: 'the wheel turned up hard, then back down', wheel: [[-400, 15], [120, 30]] },
]) {
  test(`no animation without end runs scrolled out of view, and none he can see stands still: ${way}`, async ({ page }) => {
    const chat = await chatOfDots(page)
    if (!chat) return
    for (const [dy, turns] of wheel) await chat.turn(dy!, turns!)
    await chat.settled('after the wheel')
    await chat.ended()
  })
}

test('no animation without end runs scrolled out of view, and none he can see stands still: jumps', async ({ page }) => {
  const chat = await chatOfDots(page)
  if (!chat) return
  // The reader leaves the end first: a chat that follows its end takes a script's scroll back.
  await chat.turn(-120, 15)
  // Jumps farther in one frame than the observer looks: to the first dot, to where it is just past the edge, to the end, half way.
  for (const where of ['the first dot', 'just past the first dot', 'its end', 'half way'] as const) {
    await page.evaluate(({ sel, where }) => {
      const chat = document.querySelector<HTMLElement>(sel)!
      if (where === 'just past the first dot') chat.scrollTop += chat.querySelector('[data-pw-dot]')!.getBoundingClientRect().bottom - chat.getBoundingClientRect().top + 200
      else if (where === 'the first dot') chat.scrollTop += chat.querySelector('[data-pw-dot]')!.getBoundingClientRect().top - chat.getBoundingClientRect().top - 100
      else chat.scrollTop = where === 'its end' ? chat.scrollHeight : chat.scrollHeight / 2
    }, { sel: CHAT, where })
    await threeFrames(page)
    await chat.settled(`after a jump to ${where}`)
    // A member of the margin: out of view, and playing.
    if (where === 'just past the first dot') expect((await chat.dots()).filter((d) => d.past > 0 && d.past < MARGINS.dot.just).map((d) => d.state), 'dots just past the edge').toContain('running')
  }
  await chat.ended()
})

/** Puts dot `n` of the chat's earlier messages `down` px below the chat's top edge, by script; the reader has left the end. */
const dotAt = (page: Page, n: number, down: number) => page.evaluate(({ sel, n, down }) => {
  const chat = document.querySelector<HTMLElement>(sel)!
  chat.scrollTop += chat.querySelectorAll('[data-pw-dot]')[n]!.getBoundingClientRect().top - chat.getBoundingClientRect().top - down
}, { sel: CHAT, n, down })

/** What brings a dot in from far out of view with no scroll: each does it a few times and waits between. */
const BROUGHT_IN: Array<{ how: string; kind?: Kind; bring: (page: Page, settled: (where: string) => Promise<void>) => Promise<void> }> = [
  // No window is as tall as a dot is let run past: what is held near the edge is what this brings in.
  { how: 'the window made low and tall again', kind: 'painted', bring: async (page, settled) => {
    const tall = async () => (await page.locator(CHAT).boundingBox())!.height
    const full = { width: page.viewportSize()!.width, height: 1363 }
    await page.setViewportSize(full)
    const most = await tall()
    for (let i = 0; i < 2; i++) {
      await page.setViewportSize({ width: full.width, height: 320 })
      // Farther out than the low window looks, and on show in the tall one.
      const least = await tall() + MARGINS.painted.well
      expect(most, 'the tall chat shows more than the low one looks past its edge').toBeGreaterThan(least + 100)
      await dotAt(page, 12 + i, (least + most) / 2)
      await settled('the window low')
      await page.setViewportSize(full)
      await observersTold(page)
    }
  } },
  ...(['a press', 'a frame\'s callback'] as const).map((by) => ({ how: `a long block above closed in ${by}`, bring: async (page: Page, settled: (where: string) => Promise<void>) => {
    await page.evaluate((sel) => {
      const block = document.createElement('div')
      block.id = 'pw-block'
      document.querySelectorAll(`${sel} [data-pw-dot]`)[15]!.before(block)
    }, CHAT)
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => { document.getElementById('pw-block')!.style.height = '5000px' })
      await observersTold(page)
      await page.evaluate(({ sel, i }) => { const chat = document.querySelector<HTMLElement>(sel)!; chat.scrollTop += document.getElementById('pw-block')!.getBoundingClientRect().top - chat.getBoundingClientRect().top - 60 - 20 * i }, { sel: CHAT, i })
      await settled('the block open')
      await page.evaluate((frame) => new Promise<void>((done) => {
        const close = () => { document.getElementById('pw-block')!.style.height = '0px'; done() }
        if (frame) requestAnimationFrame(close); else setTimeout(close, 0)
      }), by !== 'a press')
      await observersTold(page)
    }
  } })),
  { how: 'a row above taken away', bring: async (page, settled) => {
    for (let i = 0; i < 2; i++) {
      await page.evaluate((sel) => {
        const chat = document.querySelector<HTMLElement>(sel)!
        let row: Element = chat.querySelectorAll('[data-pw-dot]')[15]!
        while (row.parentElement !== chat) row = row.parentElement!
        const block = document.createElement('div')
        block.id = 'pw-row'
        block.style.height = '5000px'
        row.before(block)
      }, CHAT)
      await observersTold(page)
      await page.evaluate((sel) => { const chat = document.querySelector<HTMLElement>(sel)!; chat.scrollTop += document.getElementById('pw-row')!.getBoundingClientRect().top - chat.getBoundingClientRect().top - 60 }, CHAT)
      await settled('the row there')
      await page.evaluate(() => { document.getElementById('pw-row')!.remove() })
      await observersTold(page)
    }
  } },
  { how: 'the divider between two chats dragged', bring: async (page, settled) => {
    const bar = (await page.locator('.main-page-sessions-area .session-col-resize-handle').first().boundingBox())!
    const x = bar.x + bar.width / 2, y = bar.y + bar.height / 2
    // Taller the narrower its chat is, as long text is: far taller than the chat as it stands, nothing once it is 200 px wider.
    await page.evaluate((sel) => {
      const chat = document.querySelector<HTMLElement>(sel)!, dot = chat.querySelectorAll('[data-pw-dot]')[15]!
      const text = document.createElement('div')
      text.style.paddingTop = `max(0px, calc(${5000 + 25 * dot.parentElement!.clientWidth}px - 2500%))`
      dot.before(text)
      chat.scrollTop += text.getBoundingClientRect().top - chat.getBoundingClientRect().top - 60
    }, CHAT)
    await settled('the chat as wide as it was')
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (const by of [200, 0, 200]) { await page.mouse.move(x + by, y); await observersTold(page) }
    await page.mouse.up()
    await settled('the divider let go')
  } },
  { how: 'a long block above closed, and the page scrolls to keep a place in the same frame', bring: async (page, settled) => {
    await page.evaluate((sel) => {
      const chat = document.querySelector<HTMLElement>(sel)!, block = document.createElement('div')
      block.id = 'pw-block'
      block.style.height = '5000px'
      chat.querySelectorAll('[data-pw-dot]')[15]!.before(block)
      new ResizeObserver(() => { chat.scrollTop += chat.querySelectorAll('[data-pw-dot]')[block.offsetHeight > 0 ? 6 : 24]!.getBoundingClientRect().top - chat.getBoundingClientRect().top - 100 }).observe(block)
    }, CHAT)
    await settled('the block open')
    for (const height of ['0px', '5000px', '0px', '5000px', '0px', '5000px']) {
      await page.evaluate((height) => { document.getElementById('pw-block')!.style.height = height }, height)
      await settled(`the block ${height} high`)
    }
  } },
  { how: 'a message he sends while he reads far up takes the chat to its end', bring: async (page, settled) => {
    const field = page.locator(`.session-panel[data-session-id="${WORKING_COLUMNS[0]}"] textarea.chat-input-textarea`)
    for (const n of [12, 8, 4]) {
      await dotAt(page, n, 100)
      await settled(`far up at dot ${n}`)
      await field.focus()
      await page.keyboard.type('One more thing')
      // Typed, no frame is looked at for it: the message and its scroll tell of themselves.
      await page.keyboard.press('Enter')
      await expect.poll(() => page.evaluate((sel) => { const c = document.querySelector(sel)!; return c.scrollHeight - c.clientHeight - c.scrollTop }, CHAT), { message: 'px from the end of the chat' }).toBeLessThan(5)
      await settled('the message sent')
    }
  } },
  { how: 'a jump made inside a frame\'s callback after his key', bring: async (page, settled) => {
    for (const n of [24, 6, 24, 6, 24, 6]) {
      await page.keyboard.press('Shift')
      await page.evaluate(({ sel, n }) => new Promise<void>((done) => requestAnimationFrame(() => {
        const chat = document.querySelector<HTMLElement>(sel)!
        chat.scrollTop += chat.querySelectorAll('[data-pw-dot]')[n]!.getBoundingClientRect().top - chat.getBoundingClientRect().top - 100
        done()
      })), { sel: CHAT, n })
      await settled(`a jump to dot ${n}`)
    }
  } },
]
for (const { how, kind, bring } of BROUGHT_IN) {
  test(`a dot brought into view with no scroll moves in the frame it comes in: ${how}`, async ({ page }) => {
    const chat = await chatOfDots(page, kind)
    if (!chat) return
    await chat.turn(-120, 5)
    await dotAt(page, 12, 100)
    await chat.settled('dots about the middle of the chat')
    await countAnew(page)
    await bring(page, chat.settled)
    await chat.ended()
    // The case has members: held ones came in.
    expect(await startsPutBack(page), 'held dots let go').toBeGreaterThan(0)
  })
}

/**
 * The view's observer tells `ms` late from here on, as it does on a busy page (under a key held down,
 * seconds): what he sees may not wait for it. 0: at once again.
 */
const LATE_MS = 2_000
const observerLate = (page: Page, ms: number) => page.evaluate((ms) => { (window as unknown as { __observerLate: number }).__observerLate = ms }, ms)
const observerThatCanBeLate = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { __observerLate?: number }
  window.IntersectionObserver = class extends IntersectionObserver {
    constructor(fn: IntersectionObserverCallback, init?: IntersectionObserverInit) {
      // Told in the order they were given, late or not.
      const waiting: Array<() => void> = []
      super((entries, io) => {
        const tell = () => fn(entries, io), late = init && 'scrollMargin' in init ? w.__observerLate : 0
        waiting.push(tell)
        const told = () => { for (const each of waiting.splice(0, waiting.indexOf(tell) + 1)) each() }
        if (late) setTimeout(told, late); else told()
      }, init)
    }
  }
})

/** A key held down, which repeats about 30 times a second, until the chat went `far` px. */
async function heldDown(page: Page, key: string, far: number): Promise<void> {
  const top = () => page.evaluate((sel) => document.querySelector(sel)!.scrollTop, CHAT)
  const from = await top()
  for (let i = 0; i < 600 && (i % 10 > 0 || Math.abs(await top() - from) < far); i++) { await page.keyboard.down(key); await page.waitForTimeout(30) }
  await page.keyboard.up(key)
}
/** Ways of scrolling by many small steps: each goes far, and no step of it does. */
const BY_STEPS: Array<{ how: string; scroll: (page: Page, down: boolean) => Promise<void> }> = [
  { how: 'an arrow key held down', scroll: (page, down) => heldDown(page, down ? 'ArrowDown' : 'ArrowUp', 5_000) },
  { how: 'PageDown and PageUp held down', scroll: (page, down) => heldDown(page, down ? 'PageDown' : 'PageUp', 7_000) },
  // By script, as no scrollbar is drawn here to be dragged: a step at a time between the frames, with no key and no press.
  { how: 'steps as a dragged scrollbar makes them', scroll: (page, down) => page.evaluate(async ({ sel, by }) => {
    const chat = document.querySelector(sel)!
    for (let i = 0; i < 60; i++) { chat.scrollTop += by; await new Promise((r) => setTimeout(r, 30)) }
  }, { sel: CHAT, by: down ? 120 : -120 }) },
]
for (const { how, scroll } of BY_STEPS) {
  test(`none he can see stands still in a long scroll by small steps while the observer tells late: ${how}`, async ({ page }) => {
    await observerThatCanBeLate(page)
    const chat = await chatOfDots(page)
    if (!chat) return
    await chat.turn(-120, 5)
    await dotAt(page, 14, 300)
    await chat.settled('dots about the middle of the chat')
    // The keys go to what was pressed last: the chat, on no words and no key of it.
    const box = (await page.locator(CHAT).boundingBox())!
    await page.mouse.click(box.x + 3, box.y + box.height / 2)
    await observerLate(page, LATE_MS)
    await countAnew(page)
    // WebKit draws few frames on a busy host: there and back once more until there are enough to judge by.
    for (let i = 0; i < 16 && (i % 4 > 0 || i === 0 || (await framesSeen(page)).frames <= 20); i++) {
      const down = [false, true, true, false][i % 4]!
      const top = () => page.evaluate((sel) => document.querySelector(sel)!.scrollTop, CHAT)
      const from = await top()
      await scroll(page, down)
      const went = (await top()) - from
      expect(down ? went : -went, `px scrolled ${down ? 'down' : 'up'}`).toBeGreaterThan(4_000)
    }
    await observerLate(page, 0)
    await chat.settled('the observer in time again')
    await chat.ended()
    // The case has members: held ones came in.
    expect(await startsPutBack(page), 'held dots let go').toBeGreaterThan(0)
  })
}

test('none he can see stands still as a long block above closes by small steps while the observer tells late', async ({ page }) => {
  await observerThatCanBeLate(page)
  const chat = await chatOfDots(page)
  if (!chat) return
  await chat.turn(-120, 5)
  await dotAt(page, 14, 300)
  await page.evaluate((sel) => {
    const block = document.createElement('div')
    block.id = 'pw-block'
    document.querySelectorAll(`${sel} [data-pw-dot]`)[14]!.before(block)
  }, CHAT)
  const height = async (px: number) => { await page.evaluate((px) => { document.getElementById('pw-block')!.style.height = `${px}px` }, px); await page.waitForTimeout(30) }
  await chat.settled('dots about the middle of the chat')
  await countAnew(page)
  for (let i = 0; i < 3; i++) {
    await height(5_000)
    await chat.settled('the block open')
    await observerLate(page, LATE_MS)
    for (let px = 4_960; px >= 0; px -= 40) await height(px)
    await observerLate(page, 0)
    await chat.settled('the block closed')
  }
  await chat.ended()
  expect(await startsPutBack(page), 'held dots let go').toBeGreaterThan(0)
})

/** A dot and a flowing line in the same place, put step by step farther above the chat's top edge and back. */
test('a dot runs on past where a flowing line is held, up to where the browser stops drawing ahead', async ({ page }) => {
  const chat = await chatOfDots(page)
  if (!chat) return
  await chat.turn(-120, 5)
  await page.evaluate((sel) => {
    const chat = document.querySelector<HTMLElement>(sel)!, pair = document.createElement('div')
    pair.dataset.pwPair = ''
    pair.innerHTML = '<i class="wn-fixed task-working-pulse" style="background: var(--success)"></i><div class="wf-stage-link wf-stage-link--v wf-stage-link--stream"><svg class="wf-stage-link-lines" viewBox="0 0 100 28" preserveAspectRatio="none"><path d="M33,0 C33,14 50,14 50,28" vector-effect="non-scaling-stroke"></path></svg></div>'
    chat.querySelectorAll('[data-pw-dot]')[6]!.before(pair)
  }, CHAT)
  const pair = async () => {
    const all = await infiniteAnimations(page, '[data-pw-pair]')
    const of = (name: string) => { const { past, state } = all.find((a) => a.name === name)!; return { past, state } }
    return { dot: of('task-working-pulse'), line: of('wf-stage-flow') }
  }
  for (const [far, dot, line] of [[-200, 'running', 'running'], [400, 'running', 'running'], [900, 'running', 'paused'], [3_200, 'running', 'paused'], [3_900, 'paused', 'paused'], [900, 'running', 'paused'], [-200, 'running', 'running']] as const) {
    await page.evaluate(({ sel, far }) => {
      const chat = document.querySelector<HTMLElement>(sel)!
      chat.scrollTop += document.querySelector('[data-pw-pair]')!.getBoundingClientRect().top - chat.getBoundingClientRect().top + far
    }, { sel: CHAT, far })
    await expect.poll(async () => { const { dot, line } = await pair(); return [dot.state, line.state] }, { message: `the dot and the line ${far} px above the chat's top edge` }).toEqual([dot, line])
    await observersTold(page)
    const at = await pair()
    expect([at.dot.state, at.line.state], `the same once the observers told, at ${JSON.stringify(at)}`).toEqual([dot, line])
    if (far > 0) expect(Math.abs(at.dot.past - far), 'px from where it was put').toBeLessThan(100)
  }
})

/**
 * The margin of a dot is as wide as Chromium lets it be. A dot that runs farther out than Chromium draws
 * ahead gets no layer, and one alone has every frame build the page's list of layers again. So of the dots
 * let run, none may be refused: a Chromium that draws less ahead is told of here. How far it draws goes by
 * the screen's pixels, which only a real screen of more has, so this reads the narrowest, one to one.
 */
test('no dot that is let run is refused a layer by the browser, and one farther out would be', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'chromium', 'Chromium alone says which animations its compositor plays')
  const chat = await chatOfDots(page)
  if (!chat) return
  await chat.turn(-120, 5)
  await dotAt(page, 14, -3_000)
  await chat.settled('a dot let run far above the chat')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: `${CHAT} [data-pw-dot] i` })
  const ids = await Promise.all(nodeIds.map(async (nodeId) => (await cdp.send('DOM.describeNode', { nodeId })).node.backendNodeId))
  // Each begins anew, the hold set aside, and Chromium says of each who plays it.
  await browser.startTracing(page, { categories: ['blink.animations', 'devtools.timeline', 'disabled-by-default-devtools.timeline'] })
  const past = await page.evaluate(async ({ sel, HELD }) => {
    const chat = document.querySelector(sel)!, q = chat.getBoundingClientRect(), dots = [...chat.querySelectorAll<HTMLElement>('[data-pw-dot] i')]
    const frames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    document.head.append(Object.assign(document.createElement('style'), { id: 'pw-anew', textContent: `[data-pw-dot] i { animation-name: none !important }` }))
    await frames()
    document.getElementById('pw-anew')!.textContent = `[data-pw-dot] i[${HELD}] { animation-play-state: running !important }`
    await frames(); await frames()
    return dots.map((el) => { const r = el.getBoundingClientRect(); return Math.round(Math.max(0, q.top - r.bottom, r.top - q.bottom)) })
  }, { sel: CHAT, HELD })
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: Array<{ name: string; id2?: { local?: string }; args?: { data?: { nodeId?: number; compositeFailed?: number } } }> }
  const nodeOf = new Map<string, number>(), refused = new Map<number, boolean>()
  for (const { name, id2, args } of traceEvents) {
    const id = id2?.local, data = args?.data
    if (name !== 'Animation' || !id || !data) continue
    if (data.nodeId !== undefined) nodeOf.set(id, data.nodeId)
    if (data.compositeFailed !== undefined && nodeOf.has(id)) refused.set(nodeOf.get(id)!, data.compositeFailed !== 0)
  }
  const dots = ids.map((id, i) => ({ past: past[i]!, refused: refused.get(id) })).sort((a, b) => a.past - b.past)
  console.log(`HIDDEN-MOTION-LAYERS ${JSON.stringify(dots)}`)
  const near = dots.filter((d) => d.past < MARGINS.dot.just)
  expect(near.filter((d) => d.past > 2_000).length, 'dots let run far out (the case has members)').toBeGreaterThan(0)
  expect(near.filter((d) => d.refused !== false), 'dots let run that Chromium gave no layer').toEqual([])
  expect(dots.some((d) => d.refused), 'dots farther out that Chromium refuses: there the hold is worth it').toBe(true)
})

test('an animation whose start time was put back is still the style\'s: the mark holds it again, and it ends with its rule', async ({ page }) => {
  const chat = await chatOfDots(page)
  if (!chat) return
  await chat.turn(-120, 5)
  // Held, then let go by a jump to it: its start time is put back.
  await dotAt(page, 12, 100)
  await chat.settled('dot 12 on show')
  expect(await startsPutBack(page), 'start times put back').toBeGreaterThan(0)
  const dot = () => page.evaluate((sel) => {
    const el = document.querySelectorAll<HTMLElement>(`${sel} [data-pw-dot] i`)[12]!
    return { mark: el.getAttribute('data-motion-held'), states: el.getAnimations().map((a) => a.playState) }
  }, CHAT)
  expect(await dot(), 'let go').toEqual({ mark: null, states: ['running'] })
  // Away and held again, and back: the mark still stops it.
  await page.evaluate((sel) => { const chat = document.querySelector<HTMLElement>(sel)!; chat.scrollTop = chat.scrollHeight }, CHAT)
  await expect.poll(dot, { message: 'scrolled away' }).toEqual({ mark: OUT, states: ['paused'] })
  // Its rule ends while it is held: it ends too, and so does the mark; the rule back, it carries one.
  const working = (on: boolean) => page.evaluate(({ sel, on }) => { document.querySelectorAll(`${sel} [data-pw-dot] i`)[12]!.classList.toggle('task-working-pulse', on) }, { sel: CHAT, on })
  await working(false)
  await expect.poll(dot, { message: 'its rule gone while held' }).toEqual({ mark: null, states: [] })
  await working(true)
  await expect.poll(dot, { message: 'working again, out of view' }).toEqual({ mark: OUT, states: ['paused'] })
  await chat.turn(-120, 5)
  await dotAt(page, 12, 100)
  await expect.poll(dot, { message: 'working again, on show' }).toEqual({ mark: null, states: ['running'] })
  await working(false)
  await expect.poll(dot, { message: 'its rule gone on show' }).toEqual({ mark: null, states: [] })
  await working(true)
  await expect.poll(dot, { message: 'and back' }).toEqual({ mark: null, states: ['running'] })
  expect(await animationWrites(page), 'writes script made to a CSS animation').toEqual([])
})

/**
 * The lines between two stages of a workflow, as WorkflowStageGraph.tsx draws them, in the last message:
 * an SVG path each, and the one between two cards is flat, a box with no height. An observer that did
 * not see such a shape would hold it for good, in full view.
 */
test('the flowing lines between two stages of a workflow move while he can see them, and stand still once scrolled away', async ({ page }) => {
  await serveProductionBundle(page)
  await openWorkingHome(page)
  const holds = await page.evaluate(() => 'scrollMargin' in IntersectionObserver.prototype)
  await page.evaluate((sel) => {
    const chat = document.querySelector<HTMLElement>(sel)!
    const lines = document.createElement('div')
    lines.dataset.pwLines = ''
    lines.innerHTML = '<div class="wf-stage-link wf-stage-link--v wf-stage-link--stream"><svg class="wf-stage-link-lines" viewBox="0 0 100 28" preserveAspectRatio="none"><path d="M33,0 C33,14 50,14 50,28" vector-effect="non-scaling-stroke"></path></svg></div>'
      + '<div class="wf-stage-link wf-stage-link--h wf-stage-link--stream"><svg class="wf-stage-link-arrow" viewBox="0 0 100 10" preserveAspectRatio="none"><path d="M2,5 L94,5" vector-effect="non-scaling-stroke"></path></svg></div>'
    ;[...chat.querySelectorAll('.session-msg .markdown-body')].at(-1)!.append(lines)
    chat.scrollTop = chat.scrollHeight
  }, CHAT)
  const lines = async () => (await infiniteAnimations(page, '[data-pw-lines] path')).map(({ state, past, mark }) => ({ state, past, mark }))
  const moving = [{ state: 'running', past: 0, mark: null }, { state: 'running', past: 0, mark: null }]
  await expect.poll(async () => (await lines()).map((l) => l.past), { message: 'both lines on show' }).toEqual([0, 0])
  await observersTold(page)
  expect(await lines(), 'on show').toEqual(moving)
  const box = (await page.locator(CHAT).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const wheelTo = async (dy: number, there: () => Promise<boolean>) => { for (let i = 0; i < 60 && !await there(); i++) { await page.mouse.wheel(0, dy); await threeFrames(page) } }
  await wheelTo(-250, async () => (await lines()).every((l) => l.past > MARGINS.painted.well))
  expect((await lines()).map((l) => l.past > MARGINS.painted.well), 'both lines scrolled well out of view').toEqual([true, true])
  await expect.poll(async () => (await lines()).map((l) => l.state), { message: 'scrolled well out of view' }).toEqual(holds ? ['paused', 'paused'] : ['running', 'running'])
  await wheelTo(250, async () => (await lines()).every((l) => l.past === 0))
  expect(await lines(), 'on show again').toEqual(moving)
  await observersTold(page)
  expect(await lines(), 'on show again, once the observer told').toEqual(moving)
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
const still = (g: { opacity: number[] } | null): boolean => !!g && new Set(g.opacity).size === 1

test('an endless animation ends with its rule after Home was away: a chat that stops keeps a still glyph with no animation, and one that works again has one', async ({ page }) => {
  await watchAnimationWrites(page)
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
  const marked = await markCount(page)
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
  const writes = await animationWrites(page)
  console.log(`HIDDEN-MOTION-LEFTOVER ${JSON.stringify({ start, neverAway, heldWhileAway: away, markedWhileAway: marked, afterAway, pageStopped, again, pageAgain, writes })}`)

  expect(start?.animations, 'a working chat\'s glyph: one animation').toEqual(['task-working-pulse running'])
  expect(still(start), `a working chat's glyph breathes (its opacity over 0.9 s: ${start?.opacity})`).toBe(false)
  expect(away, 'endless animations held while Home was away (the case has members)').toBeGreaterThan(0)
  expect(marked, 'elements that carried the mark while Home was away').toBeGreaterThan(0)
  expect(await markCount(page), 'elements that carry the mark with Home on show').toBe(0)
  expect(writes, 'writes script made to a CSS animation').toEqual([])
  expect(neverAway?.animations, 'the chat that stopped before Home was away: the animations on its glyph').toEqual([])
  expect(afterAway?.animations, 'the chat that stopped after Home was away: the animations on its glyph').toEqual([])
  expect(still(afterAway), `the chat that stopped after Home was away: its glyph stands still (its opacity over 0.9 s: ${afterAway?.opacity})`).toBe(true)
  expect(pageStopped, 'after the stop: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
  expect(again?.animations, 'the chat that works again: the animations on its glyph').toEqual(['task-working-pulse running'])
  expect(pageAgain, 'after the start: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
})

const TAB_STRIP = '.todo-section-tabs-list'
const TAB_DOT = '#pw-tab-dot'
/** The dot in a tab: the CSS animations on it, whether it carries the mark, and its opacity read four times over 0.9 s. */
const tabDot = (page: Page) => page.evaluate(async ({ TAB_DOT, HELD }) => {
  const el = document.querySelector(TAB_DOT)
  if (!el) return null
  const opacity: number[] = []
  for (let i = 0; i < 4; i++) {
    opacity.push(Number(Number(getComputedStyle(el).opacity).toFixed(3)))
    if (i < 3) await new Promise((r) => setTimeout(r, 300))
  }
  return { animations: el.getAnimations().filter((a) => !!(a as CSSAnimation).animationName).map((a) => `${(a as CSSAnimation).animationName} ${a.playState}`), marked: el.hasAttribute(HELD), opacity }
}, { TAB_DOT, HELD })

/**
 * A tab strip's slide reads where the new pick rests with the strip's running animations seeked to
 * their end and put back (web/src/utils/selection-slide.ts): every running one, so a Working dot in
 * a tab had its endless animation's clock written at each pick. Its transitions only now. The strip
 * is Home's task-list tabs, the shared TabList; the dot is put into a tab by this case, with the
 * classes a team member's tab gives a running agent's dot (TeamCard.tsx StatusDot: no fixture has a
 * team), and it stops and works again as that dot does, by its class.
 */
test('a tab strip\'s slide writes to no CSS animation: a Working dot in a tab ends with its rule after the pick moved, carries one when it works again, and is held by the mark while Home is away', async ({ page }) => {
  // The slide runs only with motion on; under automation it is off (web/src/utils/motion.ts).
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  // The task list's tab bar is a bar the person turns on: on, with every tab on it.
  await seedShortcutBars(page)
  await watchAnimationWrites(page)
  await serveProductionBundle(page)
  await openWorkingHome(page)
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'full')
  const tabs = page.locator(`${TAB_STRIP} > [role="tab"]`)
  await expect.poll(() => tabs.count(), { timeout: 60_000, message: 'Home\'s task-list strip has tabs to move the pick between' }).toBeGreaterThan(1)
  const from = await tabs.evaluateAll((els) => els.findIndex((e) => e.getAttribute('aria-selected') === 'true'))
  expect(from, 'the tab picked at the start').toBeGreaterThanOrEqual(0)
  const to = from === 0 ? 1 : 0
  const setDot = (working: boolean) => page.evaluate(({ TAB_DOT, working }) => { document.querySelector(TAB_DOT)!.className = `team-tab-dot ${working ? 'team-tab-dot-running' : 'team-tab-dot-done'}` }, { TAB_DOT, working })
  const frames = () => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  // A running agent's dot in the picked tab, and a count of the capsules the strip slides.
  await tabs.nth(from).evaluate((tab) => {
    const dot = document.createElement('span')
    dot.id = 'pw-tab-dot'
    dot.className = 'team-tab-dot team-tab-dot-running'
    dot.textContent = '\u25CF'
    tab.appendChild(dot)
    const w = window as unknown as { __thumbs: number }
    w.__thumbs = 0
    new MutationObserver((records) => { for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.matches('.wn-slide-thumb')) w.__thumbs++ }).observe(tab.parentElement!, { childList: true })
  })
  await expect.poll(async () => (await tabDot(page))?.animations, { message: 'the dot breathes: its one endless animation' }).toEqual(['session-pulse running'])
  const start = await tabDot(page)
  await animationWrites(page)
  // The pick moves: the capsule slides, and the strip is read at rest.
  await tabs.nth(to).click()
  await expect(tabs.nth(to)).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __thumbs: number }).__thumbs), { message: 'the strip slid its capsule (the read at rest ran)' }).toBeGreaterThan(0)
  await expect(page.locator(`${TAB_STRIP} .wn-slide-thumb`)).toHaveCount(0, { timeout: 30_000 })
  const writesBySlide = await animationWrites(page)
  // The agent is done, then works again.
  await setDot(false)
  await frames()
  const stopped = await tabDot(page)
  const pageStopped = await strayAnimations(page)
  await setDot(true)
  await frames()
  const again = await tabDot(page)
  const pageAgain = await strayAnimations(page)
  // Home goes away with the dot working: held by the mark; done while away, its animation ends and its mark comes off.
  await page.evaluate(() => document.querySelector<HTMLElement>('.sidebar a[href^="/settings"]')?.click())
  await expect(page.locator(HOME_AWAY)).toHaveCount(1, { timeout: 30_000 })
  await noHiddenRunning(page, 'Settings, Home hidden behind it with the dot working')
  const away = await tabDot(page)
  await setDot(false)
  await noHiddenRunning(page, 'Settings, the dot done while Home is away')
  const doneAway = await tabDot(page)
  await setDot(true)
  await noHiddenRunning(page, 'Settings, the dot working again while Home is away')
  const againAway = await tabDot(page)
  await page.evaluate(() => document.querySelector<HTMLElement>('.sidebar a[href="/"]')?.click())
  await expect(page.locator(HOME_AWAY)).toHaveCount(0, { timeout: 30_000 })
  await noHiddenRunning(page, 'Home again')
  const back = await tabDot(page)
  const writesAfter = await animationWrites(page)
  console.log(`HIDDEN-MOTION-TAB ${JSON.stringify({ start, writesBySlide, stopped, pageStopped, again, pageAgain, away, doneAway, againAway, back, writesAfter })}`)

  expect(still(start), `the dot breathes at the start (its opacity over 0.9 s: ${start?.opacity})`).toBe(false)
  expect(writesBySlide, 'writes the slide made to a CSS animation').toEqual([])
  expect(stopped?.animations, 'the dot once its agent is done, after the pick moved: its animations').toEqual([])
  expect(still(stopped), `the dot once its agent is done stands still (its opacity over 0.9 s: ${stopped?.opacity})`).toBe(true)
  expect(pageStopped, 'after the stop: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
  expect(again?.animations, 'the dot once its agent works again: its animations').toEqual(['session-pulse running'])
  expect(pageAgain, 'after the start: animations no style asks for, and animations an element carries twice').toEqual({ stray: [], twice: [] })
  expect({ animations: away?.animations, marked: away?.marked }, 'the working dot while Home is away').toEqual({ animations: ['session-pulse paused'], marked: true })
  expect({ animations: doneAway?.animations, marked: doneAway?.marked }, 'the dot done while Home is away').toEqual({ animations: [], marked: false })
  expect({ animations: againAway?.animations, marked: againAway?.marked }, 'the dot working again while Home is away').toEqual({ animations: ['session-pulse paused'], marked: true })
  expect({ animations: back?.animations, marked: back?.marked }, 'the working dot with Home on show again').toEqual({ animations: ['session-pulse running'], marked: false })
  expect(writesAfter, 'writes script made to a CSS animation after the slide').toEqual([])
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
  test(`random use, seed ${seed}, ${WALK_STEPS} steps: after every step no endless animation runs in a hidden box, none on show is stopped, none outlives its rule, every mark sits in a hidden box on an endless animation, script wrote to no CSS animation, and each chat's glyph carries one while it works and none once it stopped`, async ({ page }) => {
    test.setTimeout(300_000 + WALK_STEPS * 30_000)
    await watchAnimationWrites(page)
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
      expect(await animationWrites(page), `${where}: writes script made to a CSS animation`).toEqual([])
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
