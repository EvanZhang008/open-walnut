/**
 * The count's line of the Threads list's bar row (ThreadSweepBar.tsx, thread-list-bar.css,
 * thread-sweep.css) uses the room it has, and the confirm of the older cards' key takes a finger.
 * A look at a phone 390 px wide (2026-12-23) found two things, each held here as its class:
 *
 *  - the words in the count key's place were cut after 145 px with more than half of their line empty:
 *    they were kept to the column beside the keys although nothing stood beside them on their own line.
 *    The rule: words of the count's line (the words in the count key's place, the note) are never cut
 *    while their line has room for them, where the room is what lies between the words' left edge and
 *    the first thing that stands on their line (the keys, when they are on it; else the row's edge).
 *    Read at row widths 320, 327 (a phone at 359), 358 (a phone at 390) and 420, with the count key and
 *    a note and with "All seen" in the key's place;
 *  - the confirm of "Acknowledge all before <day>" (one scope: Cancel and the act) drew its two keys
 *    28 px tall on a phone: each is at least 44 px tall there, and as before on a desktop. The
 *    desktop test also logs where every part of the row stands at 1440 px, for a read of two builds
 *    side by side.
 *
 * Made-up garden threads. BAR_COUNT_SHOTS=<dir> is where the pictures go. Every check of a test is
 * read and logged before it fails, so a build without the rule can be read whole.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { acknowledge } from './thread-clear-all-top-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.BAR_COUNT_SHOTS ?? 'test-results/thread-list-bar-count-line'
const check = expect.soft
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const DESK = { width: 1256, height: 775 }
/** The row's widths inside (px): each is a phone 32 px wider; the pictures are taken at a phone's own (359 and 390). */
const WIDTHS = [320, 327, 358, 420]
const PICTURED: Record<number, string> = { 327: '359', 358: '390' }
const NOTE = 'Read to the end first'

/** One list per test: a result he has not read and two cards unread from before the sweep. */
const LISTS = { plain: 1, confirm: 2, wide: 3 } as const
type ListName = keyof typeof LISTS
const ids = (n: number) => ({ plain: `th-00000000cb${n}1`, old: [`th-00000000cb${n}8`, `th-00000000cb${n}9`] })
const project = (name: ListName) => `Garden count line ${name} ${STAMP}`

const made: string[] = []
const lead: Partial<Record<ListName, string>> = {}
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.mkdirSync(SHOTS, { recursive: true })
  for (const name of Object.keys(LISTS) as ListName[]) {
    const id = ids(LISTS[name])
    const threads = [
      { ...cardBase(STAMP, id.plain, 'Seed tray', 'answered', 10), messages: [m(`tm-${id.plain.slice(3)}`, 13, 'Is the tray sown?', { text: 'Yes: the seed tray is sown, labelled and under glass on the south bench.', minAgo: 10 })] },
      ...id.old.map((old, k) => cardBefore(STAMP, old, `Old path ${k + 1}`)),
    ]
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${project(name)}`, project: project(name), source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(name) })).task.id
    made.push(task)
    fs.writeFileSync(`${home}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads }))
    await expect.poll(async () => (await threadsOf(request, task)).length, { timeout: 30_000 }).toBe(threads.length)
    lead[name] = task
  }
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const t of Object.values(lead)) if (home && t) fs.rmSync(`${home}/org/threads/${t}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

interface Words { words: string; need: number; has: number; room: number; cut: boolean; besideKeys: boolean }

/**
 * The count's line as it is drawn now. For the words in the count key's place and for the note (with
 * `note`, this read's own words in the page's empty live region, taken out again): what they need,
 * what they have, and the room of their line, from their left edge to the keys when the keys stand
 * on their line, else to the row's edge inside its padding.
 */
const lineAt = (page: Page, note = '') => page.evaluate(([rail, note]) => {
  const row = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!
  const cs = getComputedStyle(row)
  const box = row.getBoundingClientRect()
  const r1 = (n: number) => Math.round(n * 10) / 10
  const keys = row.querySelector<HTMLElement>('.thread-list-bar-keys')
  const k = keys?.getBoundingClientRect()
  const noteEl = row.querySelector<HTMLElement>('[data-testid="thread-sweep-note"]')
  const noteWas = noteEl?.textContent ?? ''
  const noted = document.createTextNode(note)
  if (note) noteEl?.append(noted)
  const part = (id: string) => {
    const el = row.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    if (!el || !(el.textContent ?? '').trim()) return null
    const r = el.getBoundingClientRect()
    const besideKeys = !!k && Math.min(r.bottom, k.bottom) - Math.max(r.top, k.top) > 1
    const limit = besideKeys ? k!.left - (parseFloat(getComputedStyle(keys!).marginLeft) || 0) : box.right - parseFloat(cs.paddingRight)
    return { words: (el.textContent ?? '').trim(), need: el.scrollWidth, has: r1(r.width), room: r1(limit - r.left), cut: el.scrollWidth > el.clientWidth + 1, besideKeys }
  }
  const at = (sel: string) => { const r = row.querySelector<HTMLElement>(sel)?.getBoundingClientRect(); return r ? [r1(r.left - box.left), r1(r.top - box.top), r1(r.width), r1(r.height)] : null }
  const out = {
    inner: r1(box.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), height: r1(box.height), noteWas,
    phone: !!row.closest('.app-shell-navigation, .is-phone-layer') && window.innerWidth <= 768,
    said: part('thread-sweep-said'), note: part('thread-sweep-note'),
    // Where each part of the row stands in it (left, top, width, height), for a read of two builds side by side.
    boxes: { count: at('[data-testid="thread-sweep-key"]'), said: at('[data-testid="thread-sweep-said"]'), keys: at('.thread-list-bar-keys'), older: at('[data-testid="thread-sweep-older"]') },
  }
  noted.remove()
  return out
}, [RAIL, note] as const)

/** The list as wide as makes its row `px` wide inside (the row's own layout reads only that width). */
async function rowWide(page: Page, px: number): Promise<void> {
  await page.setViewportSize({ width: px + 32, height: 844 })
  await expect.poll(async () => (await lineAt(page)).phone, { timeout: 10_000, message: 'drawn in a phone layout' }).toBe(true)
  await page.evaluate(([rail, px]) => {
    const row = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!
    const list = row.parentElement!
    const inner = () => { const cs = getComputedStyle(row); return row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) }
    if (Math.abs(inner() - (px as number)) < 0.01) return
    list.style.flex = 'none'
    list.style.maxWidth = 'none'
    for (let i = 0; i < 2; i++) list.style.width = `${list.getBoundingClientRect().width + (px as number) - inner()}px`
  }, [RAIL, px] as const)
  await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
  await framesDrawn(page, 6)
  // The keyboard's focus out of the list: the sweep's note is about the card that has it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  expect((await lineAt(page)).inner, 'the row\'s width inside (px)').toBe(px)
}

/** A picture of the row and what is drawn under it, down to `under` px below the row. */
async function shot(page: Page, name: string, under = 110): Promise<void> {
  await page.mouse.move(0, 0)
  await framesDrawn(page, 8)
  const r = (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x - 8), y = Math.max(0, r.y - 8)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x, y, width: Math.min(1280, r.width + 16, vp.width - x), height: Math.min(r.height + under, vp.height - y) } })
}

/** The rule: words are not cut while their line has room for them. */
function usesItsRoom(what: string, at: Awaited<ReturnType<typeof lineAt>>, w: Words | null): void {
  expect(w, `${what}: the words are drawn`).not.toBeNull()
  if (!w) return
  console.log(`[thread-list-bar-count-line] ${what}: row ${at.inner} px, ${at.height} px tall, "${w.words}" needs ${w.need} px, has ${w.has}, its line has room for ${w.room}, cut ${w.cut}, beside the keys ${w.besideKeys}`)
  if (w.need <= w.room + 0.5) check(w.cut, `${what}: "${w.words}" needs ${w.need} px and its line has room for ${w.room}: it is cut`).toBe(false)
}

test('the count\'s line is not cut while it has room', async ({ page }) => {
  const id = ids(LISTS.plain)
  await preparePage(page, { ...DESK, theme: 'light' }, ON)
  await openLead(page, project('plain'), id.plain)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  // The count key, and a note after it.
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-key"]`)).toHaveText('3 need you')
  for (const px of WIDTHS) {
    await rowWide(page, px)
    const at = await lineAt(page, NOTE)
    check(at.noteWas, 'the page\'s own note is empty while this read writes its own').toBe('')
    usesItsRoom(`${px} px, the note after the count key`, at, at.note)
  }
  // His Acknowledge of all three: none needs him, and the words take the count key's place.
  await rowWide(page, 358)
  for (const one of [id.plain, ...id.old]) await acknowledge(page, one)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-said"]`)).toHaveText('All seen', { timeout: 30_000 })
  for (const px of WIDTHS) {
    await rowWide(page, px)
    const at = await lineAt(page)
    usesItsRoom(`${px} px, the words in the count key's place`, at, at.said)
    if (PICTURED[px]) await shot(page, `${PICTURED[px]}-all-seen`)
  }
  expect(test.info().errors, 'see the soft failures above').toEqual([])
})

/** The confirm of the older cards' key, opened: the server's numbers say this view's older cards are all there are. */
async function openConfirm(page: Page) {
  await page.route('**/api/v1/org/threads-sweep/older*', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = (await res.json()) as { node: number }
    await route.fulfill({ response: res, json: { ...body, all: body.node } })
  })
  await page.locator(`${RAIL} [data-testid="thread-sweep-older-ack"]`).click()
  const scope = page.getByTestId('thread-sweep-scope')
  await expect(scope.getByTestId('thread-sweep-scope-confirm')).toHaveText(/^Acknowledge \d+$/, { timeout: 30_000 })
  await framesDrawn(page, 8)
  const box = async (id: string) => (await scope.getByTestId(id).boundingBox())!
  return { scope, cancel: await box('thread-sweep-scope-cancel'), act: await box('thread-sweep-scope-confirm'), at: (await scope.boundingBox())! }
}

test('the confirm of the older cards\' key: its two keys are a finger tall on a phone', async ({ page }) => {
  const id = ids(LISTS.confirm)
  await preparePage(page, { ...DESK, theme: 'light' }, ON)
  await openLead(page, project('confirm'), id.plain)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  for (const px of [358, 327]) {
    await rowWide(page, px)
    const c = await openConfirm(page)
    const vp = page.viewportSize()!
    console.log(`[thread-list-bar-count-line] the confirm at ${vp.width} px: Cancel ${JSON.stringify(c.cancel)}, the act ${JSON.stringify(c.act)}, the choice ${JSON.stringify(c.at)}`)
    for (const [key, b] of [['Cancel', c.cancel], ['the act', c.act]] as const) {
      check(b.height, `a phone ${vp.width} px wide: ${key} is a finger tall (px)`).toBeGreaterThanOrEqual(44)
      check(b.width, `a phone ${vp.width} px wide: ${key} is a finger wide (px)`).toBeGreaterThanOrEqual(44)
    }
    check(Math.abs(c.cancel.y - c.act.y) + Math.abs(c.cancel.height - c.act.height), 'the two keys stand on one line at one height').toBeLessThanOrEqual(1)
    check(c.act.x, 'the act stands clear of Cancel').toBeGreaterThanOrEqual(c.cancel.x + c.cancel.width)
    check(c.at.x >= 0 && c.at.y >= 0 && c.at.x + c.at.width <= vp.width + 0.5 && c.at.y + c.at.height <= vp.height + 0.5, 'the choice is inside the window').toBe(true)
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    const row = (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).boundingBox())!
    const top = Math.max(0, Math.min(row.y, c.at.y) - 8)
    await page.screenshot({ path: `${SHOTS}/${PICTURED[px]}-older-confirm.png`, clip: { x: 0, y: top, width: vp.width, height: Math.min(vp.height, Math.max(row.y + row.height, c.at.y + c.at.height) + 8) - top } })
    await page.keyboard.press('Escape')
    await expect(c.scope).toHaveCount(0)
    await page.unroute('**/api/v1/org/threads-sweep/older*')
  }
  expect(test.info().errors, 'see the soft failures above').toEqual([])
})

test('a desktop 1440 px wide: the count\'s line uses its room, and the confirm\'s keys keep their size', async ({ page }) => {
  const id = ids(LISTS.wide)
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, ON)
  await openLead(page, project('wide'), id.plain)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  const at = await lineAt(page, NOTE)
  // The same numbers from a build before the change and after it: nothing of the row moved.
  console.log(`[thread-list-bar-count-line] 1440: row ${at.inner} px, ${at.height} px tall, parts ${JSON.stringify(at.boxes)}, the note ${JSON.stringify(at.note)}`)
  expect(at.phone).toBe(false)
  usesItsRoom('1440, the note after the count key', at, at.note)
  await shot(page, '1440-bar')
  const c = await openConfirm(page)
  console.log(`[thread-list-bar-count-line] the confirm at 1440 px: Cancel ${JSON.stringify(c.cancel)}, the act ${JSON.stringify(c.act)}`)
  // Read once the choice is at rest (it comes in with a motion: a box read part way is a fraction of a px off).
  const heights = async () => (await Promise.all(['thread-sweep-scope-cancel', 'thread-sweep-scope-confirm'].map((id) => c.scope.getByTestId(id).boundingBox()))).map((b) => Math.round((b?.height ?? 0) * 100) / 100)
  await expect.poll(heights, { message: 'on a desktop the confirm\'s keys are the small key\'s height', timeout: 5_000 }).toEqual([28, 28])
  await page.keyboard.press('Escape')
  await expect(c.scope).toHaveCount(0)
  expect(test.info().errors, 'see the soft failures above').toEqual([])
})
