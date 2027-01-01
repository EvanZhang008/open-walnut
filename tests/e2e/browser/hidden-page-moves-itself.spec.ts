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
import { MIN, findsTheBuild, hidesOnDemand, isFirstPage, markFirstPage, movesItself, serveAnotherBuild, setHidden } from './self-move-helpers'
import { preparePage } from './thread-leave-stay-helpers'
import { ALL_FLAGS, WIDE, back, cleanPlaces, paneScope, panelOf, read, seedPlaces, showPane, toMiddle, type Scope, type Seeded } from './thread-place-helpers'
import { wheelOver } from './wheel-seen'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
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
async function reading(page: Page): Promise<{ list: Scope; before: Awaited<ReturnType<typeof read>>; chat: ChatPlace; deploy: (bundle: string) => void }> {
  lines = []
  page.on('console', (m) => { lines.push(m.text()) })
  await hidesOnDemand(page)
  await preparePage(page, WIDE, ALL_FLAGS)
  const deploy = await serveAnotherBuild(page, Object.fromEntries(ALL_FLAGS.map((f) => [f, true])))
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
  await markFirstPage(page)
  return { list, before, chat, deploy }
}

interface ChatPlace { id: string; top: number; fromEnd: number }
/** The first row of the long chat that shows, its top from the box's, and how far the box is from its end. */
const chatPlace = (page: Page): Promise<ChatPlace> => page.evaluate((sel) => {
  const box = document.querySelector<HTMLElement>(sel)!
  const edge = box.getBoundingClientRect().top
  const row = Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]')).find((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().bottom > edge + 1)
  return { id: row?.dataset.messageId ?? '', top: row ? Math.round(row.getBoundingClientRect().top - edge) : 0, fromEnd: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop) }
}, `${panelOf(PLACE_SESSION)} .session-history`)

test('hidden ten minutes it moves itself, and the Threads list, its card and the chat stand where he left them', async ({ page }) => {
  const { list, before, chat } = await reading(page)
  await findsTheBuild(page, lines)
  // In view, for two hours with a touch of the pointer every forty minutes: it stays.
  for (let i = 0; i < 12; i++) { if (i % 4 === 0) await page.mouse.move(20 + i, 20); await page.clock.fastForward(10 * MIN) }
  expect(await isFirstPage(page), 'in use it never moves itself').toBe(true)

  await movesItself(page)
  await expect(page.locator(list.root)).toBeVisible({ timeout: 60_000 })
  await setHidden(page, false)

  const { now, diff } = await back(page, list, 'list', before)
  expect(now.id).toBe(before.id)
  expect(diff).toBeLessThanOrEqual(1)
  await expect.poll(async () => { const at = await chatPlace(page); return at.id === chat.id && Math.abs(at.top - chat.top) <= 4 }, { timeout: 15_000, message: 'the chat is at the row he read' }).toBe(true)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 20_000, message: 'the page checked that itself' }).toContain('everything stands where it stood')
  expect(await page.evaluate((k) => localStorage.getItem(k), OFF_KEY)).toBeNull()

  // Hidden again, still behind (its reload cannot bring the build named here), it stays: that build was tried.
  await markFirstPage(page)
  await setHidden(page, true)
  for (let i = 0; i < 6; i++) await page.clock.fastForward(10 * MIN)
  expect(await isFirstPage(page), 'not twice for a build its reload did not bring').toBe(true)
})

test('two builds served while nobody looks: it moves to each, and all stands where he left it before the first', async ({ page }) => {
  const { list, before, chat, deploy } = await reading(page)
  await findsTheBuild(page, lines)
  await movesItself(page)
  await expect(page.locator(list.root)).toBeVisible({ timeout: 60_000 })
  const note = () => page.evaluate((k) => JSON.parse(sessionStorage.getItem(k) ?? 'null') as { at: number; from: string; to: string; look: unknown } | null, NOTE_KEY)
  const first = await note()
  expect(first?.to).toBe('another-build')

  // Never shown, the page the first move loaded has drawn no frame.
  await markFirstPage(page)
  deploy('third-build')
  await movesItself(page)
  await expect(page.locator(list.root)).toBeVisible({ timeout: 60_000 })
  expect(await note(), 'what he saw last is still what will be judged').toEqual({ ...first, to: 'third-build' })
  expect(lines.filter((l) => l.includes('this page nobody uses moves itself')), 'once for each build').toHaveLength(2)
  expect(lines.filter((l) => l.includes('moved to a newer build by itself')), 'hidden, it judges nothing').toEqual([])
  await setHidden(page, false)

  const { now, diff } = await back(page, list, 'list', before)
  expect(now.id).toBe(before.id)
  expect(diff).toBeLessThanOrEqual(1)
  await expect.poll(async () => { const at = await chatPlace(page); return at.id === chat.id && Math.abs(at.top - chat.top) <= 4 }, { timeout: 15_000, message: 'the chat is at the row he read' }).toBe(true)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 20_000, message: 'the page checked that itself' }).toContain('everything stands where it stood')
  expect(await page.evaluate((k) => localStorage.getItem(k), OFF_KEY)).toBeNull()
})

test('words in a composer keep it, and are still there', async ({ page }) => {
  await reading(page)
  const box = page.locator(`${panelOf(PLACE_SESSION)} .chat-input-container textarea`).first()
  await box.fill('half a thought')
  await findsTheBuild(page, lines)
  await setHidden(page, true)
  for (let i = 0; i < 6; i++) await page.clock.fastForward(11 * MIN)
  await expect.poll(() => lines.some((l) => l.includes('does not move to it yet') && l.includes('words not sent')), { timeout: 20_000 }).toBe(true)
  expect(await isFirstPage(page)).toBe(true)
  await setHidden(page, false)
  await expect(box).toHaveValue('half a thought')
})

test('a list that did not come back turns it off in this browser, and the log says it was the card', async ({ page }) => {
  await reading(page)
  await findsTheBuild(page, lines)
  // The place is lost on the way: what the old reload did every time.
  await page.addInitScript((note) => { if (sessionStorage.getItem(note)) sessionStorage.removeItem('walnut.threads.places') }, NOTE_KEY)
  await movesItself(page)
  await expect(page.locator(`${panelOf(s!.pane.sid)} [data-testid="org-thread"]`).first()).toBeVisible({ timeout: 60_000 })
  await setHidden(page, false)
  await page.clock.runFor(11_000)
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), OFF_KEY), { timeout: 20_000 }).toContain('thread card')
  expect(lines.some((l) => l.includes('turned off in this browser') && l.includes('thread card'))).toBe(true)
})
