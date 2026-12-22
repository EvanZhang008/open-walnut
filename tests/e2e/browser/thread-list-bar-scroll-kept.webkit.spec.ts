/**
 * A Threads list keeps its place in the Mac app's engine when an ancestor of its scroller is hidden
 * and shown again, and its bar row is laid out as before.
 *
 * Why: the bar row's layout follows its width. A CSS size container on the row would do that with no
 * script, but the row is inside the list's scroller, and WebKit brings a scroller that holds a size
 * container back at its top after an ancestor went `display: none` (measured 2026-11-24 for Mail:
 * tests/web/scroller-size-container.test.ts). So the row is no container: one mark on it,
 * `data-narrow`, is written from its width (ThreadListBar.tsx).
 *
 * What is done: the Org page's side pane with a list long enough to scroll, scrolled down; then each
 * ancestor of the scroller up to the page's detail is hidden for two frames and shown again, as a
 * pane the product keeps mounted is (today a phone's session view hides the column that holds a
 * session's Threads pane while the chat is shown; any pane kept alive later is the same case). The
 * list must stand where it stood, and the row must have the layout of its width.
 *
 * The last test records, with no check of its own, what the same page does with a size container put
 * on the row by the test: the measurement behind the choice, read again on the real list.
 *
 * Made-up garden threads.
 */
import fs from 'node:fs'
import { devices, expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { KEYS_BESIDE, OLDER_BESIDE } from './thread-clear-all-top-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden kept place ${STAMP}`
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const RAIL = '[data-testid="org-rail"]'
const PLAIN = Array.from({ length: 14 }, (_, i) => `th-00000000d7${(i + 1).toString(16).padStart(2, '0')}`)
const OLD = ['th-00000000d781', 'th-00000000d782']

const made: string[] = []
let lead = ''
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${PROJECT}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const threads = [
    ...PLAIN.map((id, i) => ({ ...cardBase(STAMP, id, `Seed tray ${i + 1}`, 'answered', 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown, labelled and under glass on the south bench.`, minAgo: 10 + i })] })),
    ...OLD.map((id, i) => cardBefore(STAMP, id, `Old bed ${i + 1}`)),
  ]
  fs.writeFileSync(`${home}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
  await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(threads.length)
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  if (home && lead) fs.rmSync(`${home}/org/threads/${lead}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

interface Read { top: number; narrow: string | null; inner: number; row: number; keysOnCountLine: boolean }
const read = (page: Page): Promise<Read> => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('.thread-list-bar')!
  const cs = getComputedStyle(row)
  const top = row.querySelector('.thread-sweep-top')!.getBoundingClientRect(), keys = row.querySelector('.thread-list-bar-keys')!.getBoundingClientRect()
  return {
    top: body.scrollTop, narrow: row.getAttribute('data-narrow'), row: Math.round(row.getBoundingClientRect().height),
    inner: row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
    keysOnCountLine: Math.abs((top.top + top.bottom) / 2 - (keys.top + keys.bottom) / 2) < Math.max(top.height, keys.height) / 2,
  }
}, RAIL)

/** The list scrolled to `px`, read once it stands there. */
async function scrollTo(page: Page, px: number): Promise<number> {
  await page.evaluate(([rail, px]) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = px as number }, [RAIL, px] as const)
  await frames(page, 4)
  return (await read(page)).top
}

/** Every ancestor of the list's scroller up to the page's detail, each hidden for two frames and shown again: the scroller's place after each. */
const hideAndShow = (page: Page) => page.evaluate(async (rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const two = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  const stop = document.querySelector('[data-testid="org-detail"]')
  const out: Array<{ hidden: string; was: number; hiddenBox: number; back: number }> = []
  for (let el = body.parentElement; el; el = el.parentElement) {
    const was = body.scrollTop
    const shown = el.style.display
    el.style.display = 'none'
    await two()
    const hiddenBox = body.getBoundingClientRect().height
    el.style.display = shown
    await two()
    out.push({ hidden: el.getAttribute('data-testid') || el.className || el.tagName, was, hiddenBox, back: body.scrollTop })
    if (el === stop) break
  }
  return out
}, RAIL)

async function open(page: Page): Promise<void> {
  await preparePage(page, { width: 1256, height: 775, theme: 'light' }, ON)
  await openLead(page, PROJECT, PLAIN[0]!)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-organize-key"]`)).toBeVisible({ timeout: 30_000 })
}

test('the list stands where it stood after an ancestor was hidden and shown, and its row keeps the layout of its width', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await open(page)
  const rest = await read(page)
  // The row's layout is its width's: the one mark, and where the keys stand.
  expect(rest.narrow, `a row ${rest.inner} px wide inside`).toBe(rest.inner >= KEYS_BESIDE ? null : rest.inner >= OLDER_BESIDE ? 'keys' : 'keys older')
  expect(rest.keysOnCountLine, 'the keys stand on the count\'s line exactly from the keys\' threshold up').toBe(rest.inner >= KEYS_BESIDE)
  expect(await page.evaluate((rail) => getComputedStyle(document.querySelector(`${rail} .thread-list-bar`)!).containerType, RAIL), 'the row is no size container').toBe('normal')
  const at = await scrollTo(page, 600)
  expect(at, 'the list is long enough to scroll (px)').toBeGreaterThanOrEqual(300)
  const walked = await hideAndShow(page)
  console.log(`[thread-list-bar-scroll-kept] WebKit, the row with its mark: ${JSON.stringify(walked)}`)
  expect(walked.length, 'ancestors hidden').toBeGreaterThanOrEqual(2)
  for (const w of walked) {
    expect(w.hiddenBox, `${w.hidden} hidden: the scroller has no box`).toBe(0)
    expect(w.back, `${w.hidden} hidden and shown: the list stands where it stood (px)`).toBe(w.was)
  }
  const after = await read(page)
  expect({ narrow: after.narrow, row: after.row, keysOnCountLine: after.keysOnCountLine }, 'the row is laid out as before').toEqual({ narrow: rest.narrow, row: rest.row, keysOnCountLine: rest.keysOnCountLine })
  expect(errors).toEqual([])
})

test('recorded only: the same list with a size container put on its row by the test', async ({ page }) => {
  await open(page)
  await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .thread-list-bar`)!.style.setProperty('container', 'probe / inline-size') }, RAIL)
  await frames(page, 4)
  const at = await scrollTo(page, 600)
  const walked = await hideAndShow(page)
  const lost = walked.filter((w) => w.back !== w.was)
  const said = `WebKit, a size container on the row, scrolled to ${at}: ${lost.length} of ${walked.length} hides lost the place: ${JSON.stringify(walked)}`
  console.log(`[thread-list-bar-scroll-kept] ${said}`)
  test.info().annotations.push({ type: 'measured', description: said })
})
