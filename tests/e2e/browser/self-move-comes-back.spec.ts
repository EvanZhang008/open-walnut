/**
 * A window that loads a newer build by itself (web/src/utils/self-move.ts) beside another window of the same
 * browser. One switch on the server stops them all. And each comes back as it was itself: its own session
 * columns and the task panel open, not what the other window left in the storage they share; the row of Home's list he read, with
 * tasks gone from above it meanwhile; and the cursor in the empty message box he left it in. He is back while the
 * newer build is still on its way: the page he left stays, with all that is on it.
 *
 * Bundle drift needs the hashed production build: PW_BUILT_SPA=1.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loadHome, seedColumnsOnce } from './draft-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { PLACE_SESSION } from './threads-fixture'
import { MIN, findsTheBuild, hidesOnDemand, isFirstPage, markFirstPage, movesItself, serveAnotherBuild, setHidden, timePasses } from './self-move-helpers'
import { preparePage } from './thread-leave-stay-helpers'
import { ALL_FLAGS, WIDE, cleanPlaces, panelOf, seedPlaces, type Seeded } from './thread-place-helpers'
import { wheelOver } from './wheel-seen'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = Object.fromEntries(ALL_FLAGS.map((f) => [f, true]))
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const COLUMNS = 'open-walnut-layout:home-columns'
const TASKS_SHOWN = 'open-walnut-home-todo-visible'
const LIST = '#home-task-navigation .home-navigation-scroll'

let s: Seeded | undefined
const made: string[] = []
test.setTimeout(6 * MIN)
test.use({ actionTimeout: 20_000 })
test.skip(process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')
test.beforeAll(async ({ request }) => { test.setTimeout(10 * MIN); s = await seedPlaces(request, STAMP) })
test.afterAll(async ({ request }) => {
  for (const id of made) await request.delete(`/api/tasks/${id}?force=true`).catch(() => {})
  await cleanPlaces(request, s)
})

/** Home with these session columns, on the build it will find is not the one served. */
async function window(page: Page, sids: readonly string[], switchAt: 'page' | 'server' = 'page'): Promise<string[]> {
  const lines: string[] = []
  page.on('console', (m) => { lines.push(m.text()) })
  await hidesOnDemand(page)
  await preparePage(page, WIDE, ALL_FLAGS)
  await serveAnotherBuild(page, FLAGS, { switchAt })
  await seedColumnsOnce(page, sids)
  await loadHome(page)
  for (const sid of sids) await expect(page.locator(`${panelOf(sid)} .session-history [data-message-id]`).first()).toBeVisible({ timeout: 30_000 })
  await markFirstPage(page)
  return lines
}
const columns = (page: Page): Promise<string[]> => page.locator('.main-page-session-column .session-panel[data-session-id]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.sessionId!))
/** What the storage both windows share holds. Past the page's own layer over it (ui-prefs-sync.ts), which answers a page with what that page wrote. */
const keptColumns = (page: Page): Promise<string[]> => page.evaluate((k) => {
  const shared = (Storage.prototype as unknown as Record<symbol, { get: (this: Storage, key: string) => string | null }>)[Symbol.for('open-walnut.ui-prefs-sync.raw-storage')]!.get
  return ((JSON.parse(shared.call(localStorage, k) ?? 'null') as { value?: Array<{ id: string }> } | null)?.value ?? []).map((c) => c.id)
}, COLUMNS)

test('one switch on the server stops every open window, and lets them move again with no reload', async ({ page, context, request }) => {
  // The server's own file, as a person writes it there (docs/reference/production-server.md).
  const file = path.join((await discoverBrowserFixture(TEST_PORT)).walnutHome, 'self-move')
  const turn = async (word: 'on' | 'off') => {
    await fs.writeFile(file, `${word}\n`)
    expect(((await (await request.get('/api/config')).json()) as { selfMove: string }).selfMove).toBe(word)
  }
  const windows = [page, await context.newPage()]
  try {
    await turn('on')
    const lines = [await window(windows[0]!, [s!.aside.sid], 'server'), await window(windows[1]!, [s!.pane.sid], 'server')]
    for (const [i, w] of windows.entries()) await findsTheBuild(w, lines[i]!)
    await turn('off')
    for (const w of windows) await setHidden(w, true)
    await timePasses(page, 11 * MIN)
    for (const [i, w] of windows.entries()) {
      await expect.poll(() => lines[i]!.some((l) => l.includes('does not move to it yet') && l.includes('switched off')), { timeout: 20_000, message: `window ${i} asked the switch` }).toBe(true)
      expect(await isFirstPage(w), `window ${i}`).toBe(true)
    }
    await turn('on')
    for (const w of windows) { await setHidden(w, false); await setHidden(w, true) }
    await timePasses(page, 11 * MIN)
    for (const [i, w] of windows.entries()) await expect.poll(() => isFirstPage(w), { timeout: 30_000, message: `window ${i} moved itself` }).toBe(false)
  } finally { await fs.rm(file, { force: true }) }
})

async function addTask(request: APIRequestContext, title: string, data: Record<string, unknown>): Promise<string> {
  const res = await request.post('/api/tasks', { data: { title, source: 'local', ...data } })
  expect(res.ok(), await res.text()).toBe(true)
  const { id } = ((await res.json()) as { task: { id: string } }).task
  made.push(id)
  return id
}
/** The first row of Home's list whose top shows, its top from the list's, and how far the list is scrolled. */
const listAt = (page: Page, id?: string) => page.evaluate(({ sel, id }) => {
  const el = document.querySelector<HTMLElement>(sel)!
  const box = el.classList.contains('is-stacked') ? el : el.querySelector<HTMLElement>('.todo-panel-list, .todo-pinned-list-scroll') ?? el
  const edge = box.getBoundingClientRect().top
  const row = Array.from(box.querySelectorAll<HTMLElement>('[data-task-id]')).find((r) => { const q = r.getBoundingClientRect(); return q.height > 0 && (id ? r.dataset.taskId === id : q.top >= edge) })
  return { id: row?.dataset.taskId ?? null, top: row ? Math.round(row.getBoundingClientRect().top - edge) : null, scroll: Math.round(box.scrollTop), left: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop) }
}, { sel: LIST, id })

/**
 * Where the rows of this walk stand in Home's list, in the order the list has them: how far it is wheeled for row `n`
 * of them to be the first whose top shows, and the ones above it. The server holds the tasks of every other spec
 * too, so a fixed distance lands on another row on each server.
 */
const walkRow = (page: Page, own: readonly string[], n: number) => page.evaluate(({ sel, own, n }) => {
  const el = document.querySelector<HTMLElement>(sel)!
  const box = el.classList.contains('is-stacked') ? el : el.querySelector<HTMLElement>('.todo-panel-list, .todo-pinned-list-scroll') ?? el
  const mine = Array.from(box.querySelectorAll<HTMLElement>('[data-task-id]')).filter((r) => own.includes(r.dataset.taskId!) && r.getBoundingClientRect().height > 0)
  const row = mine[n]
  return row ? { by: Math.round(row.getBoundingClientRect().top - box.getBoundingClientRect().top) - 18, above: mine.slice(0, n).map((r) => r.dataset.taskId!) } : null
}, { sel: LIST, own, n })

test('it comes back with its own columns, the row it read on Home and its cursor, beside a window left another way', async ({ page, context, request }) => {
  const project = `List walk ${STAMP}`
  const rows: string[] = []
  for (let i = 0; i < 40; i++) rows.push(await addTask(request, `Row ${String(i).padStart(2, '0')} ${STAMP}`, { project }))
  const lines = await window(page, [PLACE_SESSION, s!.aside.sid])
  const list = page.locator(LIST)
  await expect.poll(async () => (await walkRow(page, rows, 6))?.above.length ?? 0, { timeout: 30_000, message: 'the rows of this walk are in the list' }).toBe(6)
  const walk = (await walkRow(page, rows, 6))!
  await wheelOver(page, list, walk.by)
  const box = page.locator(`${panelOf(s!.aside.sid)} .chat-input-container textarea`).first()
  await box.focus()
  const cursor = await box.getAttribute('data-draft-key')
  const before = await listAt(page)
  expect(before.id, 'a row of the list is read').not.toBeNull()
  // The rows that go are above the one he reads, and it is not one of them: else nothing is left to find again.
  const gone = walk.above.slice(0, 3)
  expect(gone).not.toContain(before.id)
  expect(before.scroll).toBeGreaterThan(100)
  await findsTheBuild(page, lines)

  // The other window, later (before this one is hidden: the two have one clock, and opening it sets that anew): another column, kept in the storage both share.
  const other = await context.newPage()
  await window(other, [s!.pane.sid])
  // What it keeps is written last, whatever the window that leaves saves on its way out: it is there as the next page starts.
  await page.addInitScript(({ note, theirs }) => { if (sessionStorage.getItem(note)) for (const [key, value] of theirs) localStorage.setItem(key!, value!) },
    { note: 'walnut.selfMove.note', theirs: [[COLUMNS, JSON.stringify({ v: 1, value: [{ id: s!.pane.sid, locked: false }] })], [TASKS_SHOWN, 'false']] })
  await setHidden(page, true)
  for (const id of gone) expect((await request.delete(`/api/tasks/${id}?force=true`)).ok()).toBe(true)
  await expect.poll(() => keptColumns(other)).toEqual([s!.pane.sid])
  await movesItself(page)
  await expect.poll(() => columns(page), { timeout: 30_000, message: 'its own columns, in their order' }).toEqual([PLACE_SESSION, s!.aside.sid])
  await setHidden(page, false)
  expect((await list.boundingBox())!.width, 'the task panel is open, as he left it').toBeGreaterThan(100)

  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 30_000, message: 'the page checked itself' }).toContain('everything stands where it stood')
  const after = await listAt(page, before.id!)
  expect(Math.abs(after.top! - before.top!), `his row: ${JSON.stringify({ before, after })}`).toBeLessThanOrEqual(1)
  expect(after.scroll, 'rows went from above it, so the same pixels would be another row').not.toBe(before.scroll)
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-draft-key'))).toBe(cursor)
  expect(await keptColumns(other), 'the other window finds its own in the storage').toEqual([s!.pane.sid])
  expect(await page.evaluate((k) => (Storage.prototype as unknown as Record<symbol, { get: (this: Storage, key: string) => string | null }>)[Symbol.for('open-walnut.ui-prefs-sync.raw-storage')]!.get.call(localStorage, k), TASKS_SHOWN)).toBe('false')
  expect(await columns(other)).toEqual([s!.pane.sid])
})

test('he is back before the newer build has loaded: the page he left stays, and the reload is ended', async ({ page, context }) => {
  // While a page waits for the next one, Playwright runs nothing in it: another page tells it that he is back.
  await page.addInitScript(() => {
    new BroadcastChannel('pw-back').onmessage = () => {
      sessionStorage.removeItem('pw-hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      ;(window as unknown as { pwShown: () => void }).pwShown()
    }
  })
  const lines = await window(page, [PLACE_SESSION])
  const beside = await context.newPage()
  await beside.goto('/favicon.svg')
  await findsTheBuild(page, lines)
  let release = () => {}, asked = 0
  const held = new Promise<void>((done) => { release = done })
  // The server takes its time with the page, as one does that just started.
  await page.route((url) => url.pathname === '/', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback()
    asked++
    await held
    await route.fallback().catch(() => {})
  })
  try {
    await setHidden(page, true)
    await timePasses(page, 9 * MIN)
    const last = page.clock.fastForward(MIN + 1_000).catch(() => {})
    await expect.poll(() => asked, { timeout: 30_000, message: 'the page began to load itself' }).toBe(1)
    await beside.evaluate(() => { new BroadcastChannel('pw-back').postMessage('') })
    await expect.poll(() => lines.some((l) => l.includes('he came back before the newer build had loaded')), { timeout: 20_000, message: 'it ended the reload' }).toBe(true)
    // The newer build comes now: nobody waits for it any more.
    release()
    await last
    const box = page.locator(`${panelOf(PLACE_SESSION)} .chat-input-container textarea`).first()
    await box.click()
    await page.keyboard.type('still here')
    await expect(box).toHaveValue('still here')
    expect(await isFirstPage(page), 'still the page he left').toBe(true)
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('walnut.selfMove')))).toEqual([])
    expect(asked, 'and it is not begun again').toBe(1)
  } finally { release() }
})

test('in view with nobody at it for an hour it moves, and not while the pointer still touches it', async ({ page }) => {
  const lines = await window(page, [PLACE_SESSION])
  const history = page.locator(`${panelOf(PLACE_SESSION)} .session-history`).first()
  await wheelOver(page, history, -900)
  await findsTheBuild(page, lines)
  for (let i = 0; i < 3; i++) { await timePasses(page, 50 * MIN); await page.mouse.move(300 + i, 300) }
  // The page's own look each ten minutes asks the server as the rule does, and later than a move begun by now: its answer is in, so such a move would have been said.
  const looks = () => lines.filter((l) => l.includes('server serves a newer build than this tab runs')).length
  const before = looks()
  await timePasses(page, 11 * MIN)
  await expect.poll(looks, { timeout: 20_000 }).toBeGreaterThan(before)
  expect(lines.filter((l) => l.includes('moves itself to the build served')), 'touched each fifty minutes').toEqual([])
  expect(await isFirstPage(page)).toBe(true)
  // The machine sleeps for a night, and he reads for a while as it wakes: none of that is time away.
  await page.clock.fastForward(8 * 60 * MIN)
  await timePasses(page, 55 * MIN)
  expect(await isFirstPage(page), 'an hour has not passed since it woke').toBe(true)
  // To the hour and no further: a jump of the clock on the page that is leaving would read as a reload that never happened.
  await timePasses(page, 5 * MIN + 1_000)
  await expect.poll(() => isFirstPage(page), { timeout: 30_000, message: 'the page nobody uses moved itself' }).toBe(false)
  await page.waitForLoadState('load')
  await expect(history.locator('[data-message-id]').first()).toBeVisible({ timeout: 60_000 })
  await page.clock.runFor(11_000)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).join('\n'), { timeout: 30_000, message: 'the page checked itself' }).toContain('everything stands where it stood')
})
