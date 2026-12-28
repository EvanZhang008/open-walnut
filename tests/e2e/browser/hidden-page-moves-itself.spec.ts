/**
 * A page nobody looks at moves itself to the build the server serves, and the reader comes back to
 * exactly what he left (web/src/utils/self-move.ts). 2026-12-28: a window ran one old build through 46
 * deploys of a day. 2026-12-24: the reload before this one put the reader's list at its top, 54 times
 * a day, which is why the place is what these walks measure.
 *
 * On made-up threads and a made-up long chat, side by side: the Threads list scrolled to its middle and
 * the chat scrolled up, the page is hidden over a fake clock (its visibility, and no frame and no
 * observer's report until it is shown, as in a hidden tab), and the build served is made another one at
 * /api/config. A tab the browser itself hides is hidden-tab-moves-itself.spec.ts.
 *
 * Bundle drift needs the hashed production build: PW_BUILT_SPA=1.
 */
import { expect, test, type Page } from '@playwright/test'
import { loadHome, seedColumnsOnce } from './draft-helpers'
import { PLACE_SESSION } from './threads-fixture'
import { preparePage } from './thread-leave-stay-helpers'
import { ALL_FLAGS, WIDE, back, cleanPlaces, paneScope, panelOf, read, seedPlaces, showPane, toMiddle, type Scope, type Seeded } from './thread-place-helpers'
import { wheelOver } from './wheel-seen'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const MIN = 60_000
const OFF_KEY = 'walnut.selfMove.off'
const NOTE_KEY = 'walnut.selfMove.note'

let s: Seeded | undefined
let lines: string[] = []

test.setTimeout(6 * MIN)
test.use({ actionTimeout: 20_000 })
test.skip(process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')

test.beforeAll(async ({ request }) => { test.setTimeout(10 * MIN); s = await seedPlaces(request, STAMP) })
test.afterAll(async ({ request }) => { await cleanPlaces(request, s) })

/** Home with the task's chat and its Threads pane, the long chat beside it, both read away from their ends. */
async function reading(page: Page): Promise<{ list: Scope; before: Awaited<ReturnType<typeof read>>; chat: ChatPlace }> {
  lines = []
  page.on('console', (m) => { lines.push(m.text()) })
  await page.clock.install()
  await page.addInitScript(() => {
    const hidden = () => { try { return sessionStorage.getItem('pw-hidden') === '1' } catch { return false } }
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden() ? 'hidden' : 'visible') })
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: hidden })
    // A hidden tab draws nothing: its frames and what its observers saw wait until it is shown.
    let waiting: Array<() => void> = []
    ;(window as unknown as { pwShown?: () => void }).pwShown = () => { for (const run of waiting.splice(0)) run() }
    const frame = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let next = -1
    window.requestAnimationFrame = (cb) => {
      if (!hidden()) return frame(cb)
      const id = next--
      held.set(id, cb)
      waiting.push(() => { const run = held.get(id); if (held.delete(id)) frame(run!) })
      return id
    }
    window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancel(id) }
    const later = <C extends (...args: never[]) => void>(cb: C) => ((...args: Parameters<C>) => { if (hidden()) waiting.push(() => cb(...args)); else cb(...args) }) as C
    const Resize = window.ResizeObserver, Sight = window.IntersectionObserver
    window.ResizeObserver = class extends Resize { constructor(cb: ResizeObserverCallback) { super(later(cb)) } }
    window.IntersectionObserver = class extends Sight { constructor(cb: IntersectionObserverCallback, o?: IntersectionObserverInit) { super(later(cb), o) } }
  })
  await preparePage(page, WIDE, ALL_FLAGS)
  // After preparePage: of two routes for the config the later one answers, so this one carries its flags too.
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    try {
      const response = await route.fetch()
      const body = await response.json() as { config?: { experimental?: Record<string, boolean> } }
      const experimental = { ...body.config?.experimental, ...Object.fromEntries(ALL_FLAGS.map((f) => [f, true])) }
      await route.fulfill({ response, json: { ...body, config: { ...body.config, experimental }, webAssets: { bundle: 'another-build' } } })
    } catch (e) { if (!/closed|disposed/.test(String(e))) throw e }
  })
  await seedColumnsOnce(page, [s!.pane.sid, PLACE_SESSION])
  await loadHome(page)
  // The chat first: opened, the Threads pane takes the full screen and lies over it.
  const history = page.locator(`${panelOf(PLACE_SESSION)} .session-history`).first()
  await expect(history.locator('[data-message-id]').first()).toBeVisible({ timeout: 30_000 })
  await wheelOver(page, history, -900)
  await showPane(page, s!.pane)
  const list = paneScope(s!.pane.sid)
  await expect(page.locator(`${list.root} [data-testid="org-thread"]`).first()).toBeVisible({ timeout: 30_000 })
  expect(await toMiddle(page, list, 'list')).toBe(true)
  const before = await read(page, list, 'list')
  expect(before.id).not.toBeNull()
  const chat = await chatPlace(page)
  expect(chat.fromEnd, 'the chat is read away from its end').toBeGreaterThan(200)
  await page.evaluate(() => { (window as unknown as { firstPage?: boolean }).firstPage = true })
  return { list, before, chat }
}

interface ChatPlace { id: string; top: number; fromEnd: number }
/** The first row of the long chat that shows, its top from the box's, and how far the box is from its end. */
const chatPlace = (page: Page): Promise<ChatPlace> => page.evaluate((sel) => {
  const box = document.querySelector<HTMLElement>(sel)!
  const edge = box.getBoundingClientRect().top
  const row = Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]')).find((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().bottom > edge + 1)
  return { id: row?.dataset.messageId ?? '', top: row ? Math.round(row.getBoundingClientRect().top - edge) : 0, fromEnd: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop) }
}, `${panelOf(PLACE_SESSION)} .session-history`)

const setHidden = (page: Page, hidden: boolean): Promise<void> => page.evaluate((h) => {
  if (h) sessionStorage.setItem('pw-hidden', '1'); else sessionStorage.removeItem('pw-hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  if (!h) (window as unknown as { pwShown: () => void }).pwShown()
}, hidden)
const isFirstPage = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as { firstPage?: boolean }).firstPage === true).catch(() => false)
/** The page finds the other build by its own ten minute check, in view. */
async function findsTheBuild(page: Page): Promise<void> {
  await page.clock.fastForward(10 * MIN)
  await expect.poll(() => lines.some((l) => l.includes('server serves a newer build than this tab runs')), { timeout: 20_000 }).toBe(true)
}
async function movesItself(page: Page): Promise<void> {
  await setHidden(page, true)
  await page.clock.fastForward(10 * MIN + 1_000)
  await expect.poll(() => isFirstPage(page), { timeout: 30_000, message: 'the hidden page moved itself' }).toBe(false)
  await page.waitForLoadState('load')
  // Longer than any hold of the list or the chat: they end before he is back.
  await page.clock.runFor(30_000)
}

test('hidden ten minutes it moves itself, and the Threads list, its card and the chat stand where he left them', async ({ page }) => {
  const { list, before, chat } = await reading(page)
  await findsTheBuild(page)
  // In view, for two hours without an input: it stays.
  for (let i = 0; i < 12; i++) await page.clock.fastForward(10 * MIN)
  expect(await isFirstPage(page), 'in view it never moves itself').toBe(true)

  await movesItself(page)
  await expect(page.locator(list.root)).toBeVisible({ timeout: 60_000 })
  await setHidden(page, false)

  const { now, diff } = await back(page, list, 'list', before)
  expect(now.id).toBe(before.id)
  expect(diff).toBeLessThanOrEqual(1)
  await expect.poll(async () => { const at = await chatPlace(page); return at.id === chat.id && Math.abs(at.top - chat.top) <= 4 }, { timeout: 15_000, message: 'the chat is at the row he read' }).toBe(true)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 20_000, message: 'the page checked that itself' }).toContain('everything stands where it stood')
  expect(await page.evaluate((k) => localStorage.getItem(k), OFF_KEY)).toBeNull()

  // Two hours are not over: hidden again, still behind (the build served is not the one it can load here), it stays.
  await page.evaluate(() => { (window as unknown as { firstPage?: boolean }).firstPage = true })
  await setHidden(page, true)
  for (let i = 0; i < 6; i++) await page.clock.fastForward(10 * MIN)
  expect(await isFirstPage(page), 'once in two hours').toBe(true)
})

test('words in a composer keep it, and are still there', async ({ page }) => {
  await reading(page)
  const box = page.locator(`${panelOf(PLACE_SESSION)} .chat-input-container textarea`).first()
  await box.fill('half a thought')
  await findsTheBuild(page)
  await setHidden(page, true)
  for (let i = 0; i < 6; i++) await page.clock.fastForward(11 * MIN)
  await expect.poll(() => lines.some((l) => l.includes('does not move to it yet') && l.includes('words not sent')), { timeout: 20_000 }).toBe(true)
  expect(await isFirstPage(page)).toBe(true)
  await setHidden(page, false)
  await expect(box).toHaveValue('half a thought')
})

test('a list that did not come back turns it off in this browser, and the log says it was the card', async ({ page }) => {
  await reading(page)
  await findsTheBuild(page)
  // The place is lost on the way: what the old reload did every time.
  await page.addInitScript((note) => { if (sessionStorage.getItem(note)) sessionStorage.removeItem('walnut.threads.places') }, NOTE_KEY)
  await movesItself(page)
  await expect(page.locator(`${panelOf(s!.pane.sid)} [data-testid="org-thread"]`).first()).toBeVisible({ timeout: 60_000 })
  await setHidden(page, false)
  await page.clock.runFor(11_000)
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), OFF_KEY), { timeout: 20_000 }).toContain('thread card')
  expect(lines.some((l) => l.includes('turned off in this browser') && l.includes('thread card'))).toBe(true)
})
