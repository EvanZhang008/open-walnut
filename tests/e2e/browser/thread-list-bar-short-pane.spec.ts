/**
 * The Threads list's bar row (ThreadListBar.tsx: the sweep's count and its older cards' line, List /
 * Tree, Organize) in a short pane. With the Org side bar stacked above the chat on a phone, a row kept
 * whole at the top would take too much of the pane from the cards.
 * The row is kept whole at the top only while it takes no more than its share of the list's
 * view; else the older cards' line scrolls away with the cards, and the count and the keys stay, so a
 * view can be changed from any scroll position (thread-list-bar-model.ts barStays).
 *
 * At 1440 x 900 (the side bar beside the chat), then narrowed to 800 x 900, to 390 x 844 (the pane
 * above the chat) and to 359 x 700, then grown to 1250 x 780 (a mid-size window):
 *  1. at the list's top every part of the row is in view: the count, the older cards' line,
 *     List / Tree, Organize;
 *  2. the row is kept whole exactly when it takes no more than its share of the view (at 1440 and
 *     1250); else, scrolled down, the count and the keys stay whole at the top and take no more than
 *     that share, and the older cards' line is out of view (at 390);
 *  3. at 1440, 390, 359 and 1250 the keys stand beside the count when the row's width inside its
 *     padding is at least the keys' threshold (KEYS_BESIDE, read from thread-list-bar.css), and on a
 *     line of their own under the count below it; the count's words inside its key, every key on one
 *     middle line and no two tap targets meeting;
 *  4. at 390 and 1250 the keyboard reaches every key of the row, each drawn with its ring.
 * Every wording of the row at every width: thread-list-bar-one-height.spec.ts.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { KEYS_BESIDE, firstLineOf, firstLineSays, keysBesideFirstLine, type FirstLine } from './thread-clear-all-top-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden short pane ${STAMP}`
const OUT = process.env.BAR_SHORT_OUT ?? 'test-results/thread-list-bar-short-pane'
const WIDE: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const PLAIN = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `th-00000000d7a${n}`)
const OLD = ['th-00000000d781', 'th-00000000d782']
/** Two cards that wait on a decision: in the row's one count with the results. */
const NEED = ['th-00000000d7f1', 'th-00000000d7f2']
const RAIL = '[data-testid="org-rail"]'
/** thread-list-bar-model.ts BAR_KEPT_SHARE (its module draws in the app's styles, which the test runner cannot load). */
const BAR_KEPT_SHARE = 0.25
/** For the before pictures of a build without the rule: its checks of the rule do not stop the walk. */
const check = process.env.BAR_SHORT_SHOTS_ONLY ? expect.soft : expect

const made: string[] = []
const lead = { task: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  const threads = [
    ...PLAIN.map((id, i) => ({ ...cardBase(STAMP, id, `Seed tray ${i + 1}`, 'answered', 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown, labelled and under glass on the south bench.`, minAgo: 10 + i })] })),
    // Unread from before the sweep's switch came on: the row's older cards' line.
    cardBefore(STAMP, OLD[0]!, 'The old water butt'),
    cardBefore(STAMP, OLD[1]!, 'The shed gutter'),
    ...NEED.map((id, i) => ({ ...cardBase(STAMP, id, `Bed plan ${i + 1}`, 'needs', 40 + i), reply: `Bed plan ${i + 1}: which crop goes in?`, replyAt: new Date(Date.now() - (42 + i) * 60_000).toISOString(), options: [{ id: 'o-rocket', label: 'Rocket, sown now', recommended: true }, { id: 'o-lettuce', label: 'Lettuce under glass' }], messages: [m(`tm-${id.slice(3)}`, 46 + i, 'Plan the bed.')] })),
  ]
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(`${home}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).length, { timeout: 30_000 }).toBe(threads.length)
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  if (home && lead.task) fs.rmSync(`${home}/org/threads/${lead.task}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

interface Read {
  view: number
  row: number
  kept: boolean
  /** How much of the row scrolls away with the cards (px). */
  tucks: number
  /** The row's top and bottom against the view's top (px). */
  rowTop: number
  rowBottom: number
  /** Each part of the row: whole in the view, nothing over it. */
  parts: Record<string, boolean>
}

const read = (page: Page): Promise<Read> => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const v = body.getBoundingClientRect(), r = row.getBoundingClientRect()
  const whole = (sel: string) => { const el = row.querySelector<HTMLElement>(sel); if (!el) return false; const b = el.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.height > 0 && b.top >= v.top - 0.5 && b.bottom <= v.bottom + 0.5 && !!hit && el.contains(hit) }
  return {
    view: body.clientHeight, row: Math.round(r.height), kept: row.hasAttribute('data-thread-list-bar'), tucks: Number(row.getAttribute('data-tucks') ?? 0),
    rowTop: Math.round(r.top - v.top), rowBottom: Math.round(r.bottom - v.top),
    parts: { count: whole('[data-testid="thread-sweep-key"]'), older: whole('[data-testid="thread-sweep-older"]'), list: whole('[data-testid="org-threads-view-list"]'), tree: whole('[data-testid="org-threads-view-tree"]'), organize: whole('[data-testid="thread-organize-key"]') },
  }
}, RAIL)

/** The list at `top`, by his wheel: a window that changed its size keeps what he reads in its place, and only his own scroll takes it from there, never a script's. */
async function scrollTo(page: Page, top: number): Promise<void> {
  const body = page.locator(`${RAIL} .org-rail-body`), at = () => body.evaluate((el) => Math.round(el.scrollTop))
  await body.hover()
  await expect(async () => {
    await page.mouse.wheel(0, top - (await at()))
    await frames(page, 3)
    expect(await at(), `the list is at ${top} by the wheel`).toBe(top)
  }).toPass({ timeout: 10_000 })
}
const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${OUT}/${name}.png` })
}

/** The row at this window size: whole at the list's top; scrolled down, no more of it than its share, the count and the keys always. */
async function rowHolds(page: Page, name: string): Promise<Read> {
  await expect(page.locator(cardSel(PLAIN[0]!))).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await scrollTo(page, 0)
  // The new size has reached the layout: two reads a few frames apart agree.
  await expect.poll(async () => { const a = await read(page); await frames(page, 3); const b = await read(page); return a.view === b.view && a.row === b.row && a.tucks === b.tucks ? 'rests' : 'moves' }, { timeout: 10_000 }).toBe('rests')
  const top = await read(page)
  await shot(page, `${name}-top`)
  await scrollTo(page, 320)
  await frames(page, 5)
  const down = await read(page)
  await shot(page, `${name}-scrolled`)
  console.log(`[thread-list-bar-short-pane] ${name}: at the top ${JSON.stringify(top)}; scrolled 320 px ${JSON.stringify(down)}`)
  for (const [part, whole] of Object.entries(top.parts)) expect(whole, `at the list's top the row's ${part} is whole in the view`).toBe(true)
  check(top.kept, 'the count and the keys are kept at the top').toBe(true)
  check(top.tucks === 0, `the row is kept whole exactly when it takes at most ${BAR_KEPT_SHARE} of the view (row ${top.row} of ${top.view})`).toBe(top.row <= top.view * BAR_KEPT_SHARE)
  check(top.row - top.tucks, 'what stays takes no more than its share of the view').toBeLessThanOrEqual(top.view * BAR_KEPT_SHARE)
  check(Math.abs(down.rowBottom - (top.row - top.tucks)), 'scrolled down, what stays stands at the view\'s top (px from it)').toBeLessThanOrEqual(1)
  for (const [part, whole] of Object.entries(down.parts)) check(whole, `scrolled down the row's ${part} is ${part === 'older' && top.tucks ? 'out of' : 'whole in'} the view`).toBe(part !== 'older' || !top.tucks)
  await scrollTo(page, 0)
  return top
}

/**
 * The row's keys and its count: the row's width inside its padding, the count's words inside its key, the
 * key whole in the pane, the keys on one middle line, the count clear of the keys, and no two of the row's
 * tap targets meeting (on a phone a key's target is 44 px tall about its middle: buttons.css; the List /
 * Tree segments touch by design).
 */
const keysAt = (page: Page) => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const count = row.querySelector<HTMLElement>('[data-testid="thread-sweep-key"]')!
  const v = body.getBoundingClientRect(), c = count.getBoundingClientRect()
  const cs = getComputedStyle(row)
  const mid = (el: Element) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2) }
  const keys = ['org-threads-view-list', 'thread-organize-key'].map((t) => row.querySelector(`[data-testid="${t}"]`)!)
  const apart = keys.every((k) => { const r = k.getBoundingClientRect(); return r.right <= c.left + 0.5 || r.left >= c.right - 0.5 || r.bottom <= c.top + 0.5 || r.top >= c.bottom - 0.5 })
  const phone = window.innerWidth <= 768
  const named = ['thread-sweep-key', 'org-threads-view-list', 'org-threads-view-tree', 'thread-organize-key', 'thread-sweep-older-ack']
  const targets = named.flatMap((t) => { const el = row.querySelector<HTMLElement>(`[data-testid="${t}"]`); if (!el) return []; const r = el.getBoundingClientRect(); const h = phone ? Math.max(r.height, 44) : r.height; const m = r.top + r.height / 2; return [{ t, left: r.left, right: r.right, top: m - h / 2, bottom: m + h / 2 }] })
  const meet: string[] = []
  for (let i = 0; i < targets.length; i++) for (let j = i + 1; j < targets.length; j++) {
    const a = targets[i]!, b = targets[j]!
    if (a.t.startsWith('org-threads-view') && b.t.startsWith('org-threads-view')) continue
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (x > 0.5 && y > 0.5) meet.push(`${a.t} and ${b.t}: ${Math.round(x)} x ${Math.round(y)} px`)
  }
  return { inner: row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), countMid: mid(count), countBottom: Math.round(c.bottom), keysTop: Math.round(Math.min(...keys.map((k) => k.getBoundingClientRect().top))), spill: count.scrollWidth - count.clientWidth, inPane: c.left >= v.left - 0.5 && c.right <= v.right + 0.5, mids: keys.map(mid), apart, meet }
}, RAIL)

/**
 * The row's keys hold at its width: from the keys' threshold up beside the row's first line, the
 * count's (the one rule, read by firstLineOf), on a line of their own under the count below it.
 */
function keysHold(k: Awaited<ReturnType<typeof keysAt>>, first: FirstLine, name: string): void {
  console.log(`[thread-list-bar-short-pane] ${name}: the keys ${JSON.stringify(k)} (threshold ${KEYS_BESIDE} px)`)
  expect(KEYS_BESIDE, 'the keys\' threshold is read from the style sheet').toBeGreaterThan(0)
  if (keysBesideFirstLine(first)) expect(first.apart, `${name}: ${firstLineSays(first)}`).toBeLessThan(2)
  else expect(k.countBottom, `${name}: a row ${k.inner} px wide inside: the count is first, above the keys (its bottom against their top, px)`).toBeLessThanOrEqual(k.keysTop)
  expect(k.spill, `${name}: the count's words run past its key (px)`).toBeLessThanOrEqual(0)
  expect(k.inPane, `${name}: the count key is whole in the pane`).toBe(true)
  expect(k.apart, `${name}: no key stands over the count`).toBe(true)
  expect(k.meet, `${name}: no two tap targets of the row meet`).toEqual([])
  expect(Math.max(...k.mids) - Math.min(...k.mids), `${name}: the row's keys stand on one middle line (px)`).toBeLessThanOrEqual(1)
}

/** The row at the list's top, its keys read. */
async function keysAtTop(page: Page, name: string): Promise<void> {
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, `${name}-keys`)
  keysHold(await keysAt(page), await firstLineOf(page), name)
}

/**
 * The keyboard's ring on every key of the row (standard.md: every button keeps a visible 2 px ring for
 * the keyboard): Tab from the list's own header through the row, each key it reaches drawn with it.
 */
async function ringsHold(page: Page, name: string): Promise<void> {
  await page.locator(`${RAIL} [data-testid="org-rail-close"]`).focus()
  await page.keyboard.press('Shift')
  const want = ['thread-sweep-key', 'thread-sweep-older-ack', 'org-threads-view-list', 'thread-organize-key']
  const seen: Record<string, string> = {}
  for (let i = 0; i < 12 && Object.keys(seen).length < want.length; i++) {
    await page.keyboard.press('Tab')
    const r = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; if (!e) return null; const cs = getComputedStyle(e); return { id: e.dataset.testid ?? e.tagName, ring: e.matches(':focus-visible') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 ? 'ring' : `none: ${cs.outlineStyle} ${cs.outlineWidth}` } })
    if (r && want.includes(r.id)) seen[r.id] = r.ring
  }
  console.log(`[thread-list-bar-short-pane] ${name}: the keyboard's ring on the row's keys: ${JSON.stringify(seen)}`)
  expect(seen, `${name}: every key of the row reached by Tab, each with the keyboard's ring`).toEqual(Object.fromEntries(want.map((k) => [k, 'ring'])))
  // The keyboard's focus leaves the list (a key reached by Tab holds its card in view: useThreadsHold), as the next click would take it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test('a short pane: the bar row\'s older line scrolls away with the cards, its count and keys stay; beside the chat it is kept at the top; every part is there at the list\'s top', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, WIDE, ON)
  const rail = await openLead(page, PROJECT, PLAIN[0]!)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  const wide = await rowHolds(page, 'wide-1440')
  expect(wide.tucks, 'beside the chat at 1440 the row is kept whole at the top, as before').toBe(0)
  await keysAtTop(page, 'wide-1440')

  await page.setViewportSize({ width: 800, height: 900 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  await rowHolds(page, 'narrowed-800')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  const phone = await rowHolds(page, 'narrowed-390')
  check(phone.tucks, 'in the pane above the chat at 390 the row takes more than its share: the older cards\' line scrolls away').toBeGreaterThan(0)
  await keysAtTop(page, 'narrowed-390')
  await ringsHold(page, '390')

  // A narrower phone: the keys laid out by the same rule.
  const narrow = 359
  await page.setViewportSize({ width: narrow, height: 700 })
  await keysAtTop(page, `narrowed-${narrow}`)
  // A line of it gone here (the row takes more than its share), the keys still there in a pane some 200 px
  // tall (BAR_KEYS_SHARE): the window that grows next decides afresh.
  check((await read(page)).kept, `at ${narrow} the count and the keys are kept at the top`).toBe(true)
  check((await read(page)).tucks, `at ${narrow} the older cards' line scrolls away`).toBeGreaterThan(0)

  // A mid-size window (1250 x 780): the list above the chat, its row kept at the top of the list's view.
  await page.setViewportSize({ width: 1250, height: 780 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  const middle = await rowHolds(page, 'middle-1250')
  expect(middle.tucks, 'at 1250 the row is kept whole at the top of the list\'s view').toBe(0)
  await keysAtTop(page, 'middle-1250')
  await ringsHold(page, '1250')
  expect(errors).toEqual([])
})
