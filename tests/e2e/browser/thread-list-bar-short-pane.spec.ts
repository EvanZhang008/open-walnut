/**
 * The Threads list's bar row (ThreadListBar.tsx: the sweep's count and its older cards' line, List /
 * Tree, Clear all, Organize) in a short pane. A 2026-12-19 walk at 390 x 844 found the row, kept at
 * the top of the Org side bar stacked above the chat, taking 120 to 140 px of a 385 px pane: the
 * cards had about 60 % of it. The row is kept at the top only while it takes no more than its share
 * of the list's view (thread-list-bar-model.ts barKeptAtTop); else it is the list's first row and
 * scrolls away with the cards.
 *
 * At 1440 x 900 (the side bar beside the chat), then narrowed to 800 x 900 and to 390 x 844 (the
 * pane above the chat), each:
 *  1. at the list's top every part of the row is in his view: the count, the older cards' line,
 *     List / Tree, Organize;
 *  2. the row is kept at the top exactly when it takes no more than its share of the view; scrolled
 *     down, a row not kept is out of the view and the cards have all of it, a kept one stays at the top;
 *  3. at 390, an Acknowledge brings Clear all into the row and moves no card in his view, every frame
 *     for 3 s; with its three keys drawn tight the count keeps its line beside them, its words inside
 *     its key, every key on one middle line and no two tap targets meeting (thread-list-bar-model.ts barFit);
 *  4. in a window 20 px too narrow for one line with Clear all (about 360 px, wide enough without it)
 *     the count stays first and the keys take a line of their own under it, no tap target of one line
 *     meeting one of the other; the key lets the card go and a new Acknowledge brings it back, each with
 *     the row's height and the cards in his view kept (the room counted for a key that may come);
 *  5. at 1440 (the side bar's row is narrow too, about 356 px), the same one line of tight keys, held
 *     while a key runs (Organize, its words longer); an
 *     Acknowledge at the list's top brings Clear all in with the row's height and every card in his view
 *     unchanged, and Clear all takes it out with the height kept.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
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
/** Two cards that wait on his decision: the row draws its "2 decisions open" key beside the count (QA on a copy of his data had one). */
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
  fit: string | null
  /** The row's top and bottom against the view's top (px). */
  rowTop: number
  rowBottom: number
  /** Each part of the row: whole in the view. */
  parts: Record<string, boolean>
}

const read = (page: Page): Promise<Read> => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const v = body.getBoundingClientRect(), r = row.getBoundingClientRect()
  const whole = (sel: string) => { const el = row.querySelector<HTMLElement>(sel); if (!el) return false; const b = el.getBoundingClientRect(); return b.height > 0 && b.top >= v.top - 0.5 && b.bottom <= v.bottom + 0.5 }
  return {
    view: body.clientHeight, row: Math.round(r.height), kept: row.hasAttribute('data-thread-list-bar'), fit: row.getAttribute('data-fit'),
    rowTop: Math.round(r.top - v.top), rowBottom: Math.round(r.bottom - v.top),
    parts: { count: whole('[data-testid="thread-sweep-key"]'), older: whole('[data-testid="thread-sweep-older"]'), list: whole('[data-testid="org-threads-view-list"]'), tree: whole('[data-testid="org-threads-view-tree"]'), organize: whole('[data-testid="thread-organize-key"]') },
  }
}, RAIL)

const scrollTo = (page: Page, top: number) => page.evaluate(([rail, top]) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = top as number }, [RAIL, top] as const)
const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${OUT}/${name}.png` })
}

/** The row at this window size: whole at the list's top, kept at the top only within its share, and out of the way when not. */
async function rowHolds(page: Page, name: string): Promise<Read> {
  await expect(page.locator(cardSel(PLAIN[0]!))).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await scrollTo(page, 0)
  // The new size has reached the layout: two reads a few frames apart agree.
  await expect.poll(async () => { const a = await read(page); await frames(page, 3); const b = await read(page); return a.view === b.view && a.row === b.row && a.kept === b.kept ? 'rests' : 'moves' }, { timeout: 10_000 }).toBe('rests')
  const top = await read(page)
  await shot(page, `${name}-top`)
  await scrollTo(page, 320)
  await frames(page, 5)
  const down = await read(page)
  await shot(page, `${name}-scrolled`)
  console.log(`[thread-list-bar-short-pane] ${name}: at the top ${JSON.stringify(top)}; scrolled 320 px ${JSON.stringify(down)}`)
  for (const [part, whole] of Object.entries(top.parts)) expect(whole, `at the list's top the row's ${part} is whole in his view`).toBe(true)
  check(top.kept, `the row is kept at the top exactly when it takes at most ${BAR_KEPT_SHARE} of the view (row ${top.row} of ${top.view})`).toBe(top.row <= top.view * BAR_KEPT_SHARE)
  if (top.kept) check(Math.abs(down.rowTop), 'scrolled down, a kept row stays at the view\'s top (px from it)').toBeLessThanOrEqual(1)
  else check(down.rowBottom, 'scrolled down, a row not kept is out of his view: the cards have all of it').toBeLessThanOrEqual(0)
  await scrollTo(page, 0)
  return top
}

interface Held { moved: number; tracked: number; scroll: number[]; rowBefore: number; rowAfter: number; done: boolean }

/** His Acknowledge on `id`'s card brings Clear all into the row: the cards in his view, read every frame for 3 s, and the row's height before and after. */
async function ackHolds(page: Page, id: string): Promise<Held> {
  const card = page.locator(cardSel(id))
  const ack = card.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').filter({ visible: true }).first()
  // The key itself to the middle of the list's view (a card can be taller than a short pane's view): the
  // list's own scroll, set directly, so no other box of the page scrolls for it.
  // Set again until it holds: the list may still settle a frame or two after a resize.
  await expect.poll(async () => {
    await ack.evaluate((el) => { const body = el.closest<HTMLElement>('.org-rail-body')!; const v = body.getBoundingClientRect(), r = el.getBoundingClientRect(); body.scrollTop += Math.round(r.top + r.height / 2 - (v.top + v.height / 2)) })
    await frames(page, 10)
    return ack.evaluate((el) => { const v = el.closest<HTMLElement>('.org-rail-body')!.getBoundingClientRect(), r = el.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom })
  }, { timeout: 10_000, message: 'the Acknowledge he presses is in his view' }).toBe(true)
  const box = (await ack.boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(at.x, at.y)
  // His pointer is on the key he presses, nothing over it and nothing moved under it since it was read.
  expect(await ack.evaluate((el, p) => { const hit = document.elementFromPoint(p.x, p.y); return hit === el || el.contains(hit) ? 'the key' : `${hit?.tagName.toLowerCase()}.${String((hit as HTMLElement | null)?.className ?? '')}` }, at), 'what is under his pointer at the press').toBe('the key')
  await page.waitForTimeout(300)
  await watchCards(page)
  await page.mouse.down(); await page.mouse.up()
  // The watch ends by itself after its 3 s of frames: wait for that end, not a fixed time.
  await page.waitForFunction(() => (window as unknown as { __mv?: { done?: boolean } }).__mv?.done === true)
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`), 'Clear all comes into the row').toHaveCount(1, { timeout: 15_000 })
  return page.evaluate(() => (window as unknown as { __mv: Held }).__mv)
}

/**
 * From now, for 3 s: how far any card in his view moved, the list's scroll, and the row's height at the
 * start and at the end. `above`: a card that leaves meanwhile; only the cards in his view above it are read.
 */
const watchCards = (page: Page, above?: string) => page.evaluate(([rail, above]) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const v = body.getBoundingClientRect()
  const limit = above ? body.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${above}"]:not([data-copy])`)!.getBoundingClientRect().top : Infinity
  const rowH = () => Math.round(body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')?.getBoundingClientRect().height ?? 0)
  const cards = () => Array.from(body.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
  const tops = new Map(cards().filter((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > v.top && r.top < v.bottom && r.top < limit }).map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
  const w = window as unknown as { __mv: { moved: number; tracked: number; scroll: number[]; rowBefore: number; rowAfter: number; done: boolean } }
  w.__mv = { moved: 0, tracked: tops.size, scroll: [Math.round(body.scrollTop)], rowBefore: rowH(), rowAfter: rowH(), done: false }
  const until = performance.now() + 3000
  const tick = () => {
    for (const c of cards()) { const t = tops.get(c.dataset.threadId!); if (t !== undefined) w.__mv.moved = Math.max(w.__mv.moved, Math.round(Math.abs(c.getBoundingClientRect().top - t))) }
    const s = Math.round(body.scrollTop); if (w.__mv.scroll[w.__mv.scroll.length - 1] !== s) w.__mv.scroll.push(s)
    w.__mv.rowAfter = rowH()
    if (performance.now() < until) requestAnimationFrame(tick)
    else w.__mv.done = true
  }
  requestAnimationFrame(tick)
}, [RAIL, above ?? ''] as const)

/**
 * The row's keys and its count: the count's words inside its key, the key whole in the pane, the keys on
 * one middle line, the count clear of the keys, and no two of the row's tap targets meeting (on a phone
 * a key's target is 44 px tall about its middle: buttons.css; the List / Tree segments touch by design).
 */
const keysAt = (page: Page) => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const count = row.querySelector<HTMLElement>('[data-testid="thread-sweep-key"]')!
  const v = body.getBoundingClientRect(), c = count.getBoundingClientRect()
  const mid = (el: Element) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2) }
  const keys = ['thread-list-clear', 'org-threads-view-list', 'thread-organize-key'].map((t) => row.querySelector(`[data-testid="${t}"]`)!)
  const apart = keys.every((k) => { const r = k.getBoundingClientRect(); return r.right <= c.left + 0.5 || r.left >= c.right - 0.5 || r.bottom <= c.top + 0.5 || r.top >= c.bottom - 0.5 })
  const phone = window.innerWidth <= 768
  const named = ['thread-sweep-key', 'thread-sweep-decisions', 'thread-list-clear', 'org-threads-view-list', 'org-threads-view-tree', 'thread-organize-key', 'thread-sweep-older-ack']
  const targets = named.flatMap((t) => { const el = row.querySelector<HTMLElement>(`[data-testid="${t}"]`); if (!el) return []; const r = el.getBoundingClientRect(); const h = phone ? Math.max(r.height, 44) : r.height; const m = r.top + r.height / 2; return [{ t, left: r.left, right: r.right, top: m - h / 2, bottom: m + h / 2 }] })
  const meet: string[] = []
  for (let i = 0; i < targets.length; i++) for (let j = i + 1; j < targets.length; j++) {
    const a = targets[i]!, b = targets[j]!
    if (a.t.startsWith('org-threads-view') && b.t.startsWith('org-threads-view')) continue
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (x > 0.5 && y > 0.5) meet.push(`${a.t} and ${b.t}: ${Math.round(x)} x ${Math.round(y)} px`)
  }
  // What one line needs: the count, its gap and the keys (thread-list-bar.css: 6 px in a tight row), against the row's width inside.
  const cs = getComputedStyle(row)
  const keysBox = row.querySelector<HTMLElement>('.thread-list-bar-keys')!.getBoundingClientRect()
  // The count's side holds its widest key, as useBarFit.ts counts it (the decisions key goes under the count where both do not fit).
  const side = Math.max(c.width, row.querySelector<HTMLElement>('[data-testid="thread-sweep-decisions"]')?.getBoundingClientRect().width ?? 0)
  const need = Math.ceil(side + 6 + keysBox.width)
  const inner = Math.floor(row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
  return { need, inner, countBottom: Math.round(c.bottom), keysTop: Math.round(Math.min(...keys.map((k) => k.getBoundingClientRect().top))), fit: row.getAttribute('data-fit'), spill: count.scrollWidth - count.clientWidth, inPane: c.left >= v.left - 0.5 && c.right <= v.right + 0.5, countMid: mid(count), mids: keys.map(mid), apart, meet, words: keys[0]!.textContent }
}, RAIL)

/** The row with its three keys holds: `oneLine`, the count on the keys' line (tight keys); else the count first and the keys on a line of their own under it. */
function keysHold(k: Awaited<ReturnType<typeof keysAt>>, oneLine: boolean): void {
  expect(k.fit, oneLine ? 'the keys drawn tight beside the count' : 'the keys on a line of their own under the count').toBe(oneLine ? 'tight' : 'stacked')
  if (!oneLine) expect(k.countBottom, 'stacked, the count is first: above the keys (its bottom against their top, px)').toBeLessThanOrEqual(k.keysTop)
  expect(k.spill, 'the count\'s words run past its key (px)').toBeLessThanOrEqual(0)
  expect(k.inPane, 'the count key is whole in the pane').toBe(true)
  expect(k.apart, 'no key stands over the count').toBe(true)
  expect(k.meet, 'no two tap targets of the row meet').toEqual([])
  expect(Math.max(...k.mids) - Math.min(...k.mids), 'the row\'s keys stand on one middle line (px)').toBeLessThanOrEqual(1)
  if (oneLine) expect(Math.abs(k.countMid - k.mids[0]!), 'the count stands on the keys\' middle line (px)').toBeLessThanOrEqual(1)
}


/**
 * The keyboard's ring on every key of the row (standard.md: every button keeps a visible 2 px ring for
 * the keyboard): Tab from the list's own header through the row, each key it reaches drawn with it.
 */
async function ringsHold(page: Page, name: string): Promise<void> {
  await page.locator(`${RAIL} [data-testid="org-rail-close"]`).focus()
  await page.keyboard.press('Shift')
  const want = ['thread-sweep-key', 'thread-sweep-decisions', 'thread-sweep-older-ack', 'org-threads-view-list', 'thread-organize-key']
  const seen: Record<string, string> = {}
  for (let i = 0; i < 12 && Object.keys(seen).length < want.length; i++) {
    await page.keyboard.press('Tab')
    const r = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; if (!e) return null; const cs = getComputedStyle(e); return { id: e.dataset.testid ?? e.tagName, ring: e.matches(':focus-visible') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 ? 'ring' : `none: ${cs.outlineStyle} ${cs.outlineWidth}` } })
    if (r && want.includes(r.id)) seen[r.id] = r.ring
  }
  console.log(`[thread-list-bar-short-pane] ${name}: the keyboard's ring on the row's keys: ${JSON.stringify(seen)}`)
  expect(seen, `${name}: every key of the row reached by Tab, each with the keyboard's ring`).toEqual(Object.fromEntries(want.map((k) => [k, 'ring'])))
  // The keyboard's focus leaves the list (a key he Tabbed to holds its card in his view: useThreadsHold), as his next click would take it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test('a short pane: the bar row scrolls away with the cards; beside the chat it is kept at the top; every part is there at the list\'s top', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, WIDE, ON)
  const rail = await openLead(page, PROJECT, PLAIN[0]!)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  const wide = await rowHolds(page, 'wide-1440')
  expect(wide.kept, 'beside the chat at 1440 the row is kept at the top, as before').toBe(true)
  // At 1440 the side bar's row (about 356 px) is narrow too: its three keys, the Clear all that may come
  // counted, are drawn tight beside the count, on its one line. His Acknowledge at the list's top brings the
  // key in with the row's height and every card in his view where they were; Clear all takes the key out
  // with the row's height as it was.
  await scrollTo(page, 0)
  // A key in a passing state (Organize while it runs, its words longer) never lays the row out again.
  const fitAt = async () => (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).getAttribute('data-fit'))
  await expect.poll(fitAt, { timeout: 10_000 }).toBe('tight')
  await page.locator(`${RAIL} [data-testid="thread-organize-key"]`).evaluate((key) => { key.setAttribute('aria-busy', 'true'); const s = document.createElement('span'); s.id = 'probe-busy'; s.textContent = ' while it runs, for a long while'; key.append(s) })
  await frames(page, 6)
  expect(await fitAt(), 'a key that runs keeps the row as it was laid out').toBe('tight')
  await page.locator(`${RAIL} [data-testid="thread-organize-key"]`).evaluate((key) => { key.querySelector('#probe-busy')?.remove(); key.removeAttribute('aria-busy') })
  await frames(page, 6)
  expect(await fitAt()).toBe('tight')
  const wideAck = await ackHolds(page, PLAIN[2]!)
  console.log(`[thread-list-bar-short-pane] 1440: the Acknowledge, 3 s of frames: ${JSON.stringify(wideAck)}`)
  expect(wideAck.tracked, 'cards in his view were read').toBeGreaterThan(0)
  expect(wideAck.moved, 'the cards in his view at the Acknowledge, 1440 (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect(wideAck.rowAfter, 'the key comes into the row and its height stays (px)').toBe(wideAck.rowBefore)
  const wideKeys = await keysAt(page)
  console.log(`[thread-list-bar-short-pane] 1440 with Clear all: ${JSON.stringify(wideKeys)}`)
  keysHold(wideKeys, true)
  expect(wideKeys.words, 'a tight Clear all reads as on a card, without its number').toBe('Clear all')
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, 'wide-1440-key')
  const rowWithKey = (await read(page)).row
  await page.locator(`${RAIL} [data-testid="thread-list-clear"]`).click()
  await expect(page.locator(cardSel(PLAIN[2]!))).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
  await frames(page, 5)
  expect((await read(page)).row, 'the key goes out of the row and its height stays (px)').toBe(rowWithKey)

  await page.setViewportSize({ width: 800, height: 900 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  await rowHolds(page, 'narrowed-800')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  const phone = await rowHolds(page, 'narrowed-390')
  check(phone.kept, 'in the pane above the chat at 390 the row takes more than its share: it scrolls away').toBe(false)

  // An Acknowledge at 390 brings Clear all into the row: no card in his view moves, every frame for 3 s.
  const pressed = PLAIN[1]!
  const card = page.locator(cardSel(pressed))
  const mv = await ackHolds(page, pressed)
  console.log(`[thread-list-bar-short-pane] 390: the Acknowledge, 3 s of frames: ${JSON.stringify(mv)}`)
  expect(mv.tracked, 'cards in his view were read').toBeGreaterThan(0)
  expect(mv.moved, 'the cards in his view at the Acknowledge (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect(mv.rowAfter, 'the key comes into the row and its height stays, 390 (px)').toBe(mv.rowBefore)
  // The row at the list's top holds the key: one press lets the card go.
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, 'narrowed-390-key')
  // With its three keys drawn tight the count keeps its line beside them (standard.md: a strip taller than its keys centres them).
  const phoneKeys = await keysAt(page)
  console.log(`[thread-list-bar-short-pane] 390 with Clear all: ${JSON.stringify(phoneKeys)}`)
  keysHold(phoneKeys, true)
  await ringsHold(page, '390')
  // A window 20 px too narrow for one line with Clear all, wide enough without it (the key and its gap
  // take more than 32 px): the count stays first and the keys take a line of their own under it, no tap
  // target of one line meets one of the other, and the key's going and coming keeps the row so (the room
  // counted for it): no card in his view moves either way.
  const narrow = 390 - (phoneKeys.inner - phoneKeys.need) - 20
  await page.setViewportSize({ width: narrow, height: 700 })
  await expect.poll(async () => (await keysAt(page)).fit, { timeout: 10_000 }).toBe('stacked')
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, 'narrowed-stacked-key')
  const smallKeys = await keysAt(page)
  console.log(`[thread-list-bar-short-pane] ${narrow} with Clear all: ${JSON.stringify(smallKeys)}`)
  keysHold(smallKeys, false)
  expect(Math.abs(smallKeys.inner - (smallKeys.need - 20)), 'the row is 20 px short of one line (px, read whole)').toBeLessThanOrEqual(1)
  // The keys' line at the top of his view, the cards under the row in it: the one the key lets go and
  // the one above it (read: it stays where it is).
  await page.evaluate((rail) => { const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!; const keys = body.querySelector<HTMLElement>('[data-testid="thread-list-bar-keys"]')!; body.scrollTop += Math.round(keys.getBoundingClientRect().top - body.getBoundingClientRect().top) - 2 }, RAIL)
  await frames(page, 5)
  await watchCards(page, pressed)
  await page.locator(`${RAIL} [data-testid="thread-list-clear"]`).click()
  await page.waitForFunction(() => (window as unknown as { __mv?: { done?: boolean } }).__mv?.done === true)
  const keyOut = await page.evaluate(() => (window as unknown as { __mv: Held }).__mv)
  console.log(`[thread-list-bar-short-pane] ${narrow}: Clear all, 3 s of frames: ${JSON.stringify(keyOut)}`)
  await expect(card).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
  expect(keyOut.tracked, 'a card above the one let go was in his view').toBeGreaterThan(0)
  expect(keyOut.moved, 'the cards in his view above the one let go, stacked (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect(keyOut.rowAfter, 'the key goes out of the stacked row and its height stays (px)').toBe(keyOut.rowBefore)
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, 'narrowed-stacked-nokey')
  // Stacked, an Acknowledge brings the key back in with the row's height and the cards in his view where they were.
  const stackedAck = await ackHolds(page, PLAIN[3]!)
  console.log(`[thread-list-bar-short-pane] ${narrow}: the Acknowledge, 3 s of frames: ${JSON.stringify(stackedAck)}`)
  expect(stackedAck.tracked, 'cards in his view were read').toBeGreaterThan(0)
  expect(stackedAck.moved, 'the cards in his view at the Acknowledge, stacked (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect(stackedAck.rowAfter, 'the key comes into the stacked row and its height stays (px)').toBe(stackedAck.rowBefore)
  expect((await keysAt(page)).fit, 'the row is still stacked').toBe('stacked')
  await page.locator(`${RAIL} [data-testid="thread-list-clear"]`).click()
  await expect(page.locator(cardSel(PLAIN[3]!))).toHaveCount(0, { timeout: 15_000 })

  // His window (1256 x 775): the list above the chat, its row wide enough for one line (no tight keys).
  // A Clear all in the row kept at the top, pressed with his pointer and left resting on it, lets a
  // greyed card above his view go: the scroll takes its gap, so the card in his view stays where it is
  // (leave-motion-parts.ts readAt: the bar names no place among the cards).
  // Unkept here (the row takes more than its share): the window that grows next decides afresh.
  check((await read(page)).kept, `at ${narrow} the row is not kept at the top`).toBe(false)
  await page.setViewportSize({ width: 1256, height: 775 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  await expect.poll(fitAt, { timeout: 10_000 }).toBe(null)
  const his = await rowHolds(page, 'his-1256')
  expect(his.kept, 'at 1256 the row is kept at the top of the list\'s view').toBe(true)
  await ringsHold(page, '1256')
  const above = PLAIN[4]!
  await ackHolds(page, above)
  await expect(page.locator(cardSel(above))).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  // The greyed card wholly above his view, the card after it at the view's top.
  await page.evaluate(([rail, id]) => { const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!; const g = body.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!; body.scrollTop += Math.round(g.getBoundingClientRect().bottom - body.getBoundingClientRect().top) + 20 }, [RAIL, above] as const)
  await frames(page, 10)
  const clearKey = page.locator(`${RAIL} [data-testid="thread-list-clear"]`)
  const kb = (await clearKey.boundingBox())!
  const on = { x: kb.x + kb.width / 2, y: kb.y + kb.height / 2 }
  await page.mouse.move(on.x, on.y)
  // His pointer is on the key, in the row kept at the top, right before the press.
  await expect(page.locator(`${RAIL} [data-testid="thread-list-bar"]`), 'the row is kept at the top as he presses').toHaveAttribute('data-thread-list-bar', '')
  expect(await clearKey.evaluate((el, p) => { const hit = document.elementFromPoint(p.x, p.y); return hit === el || el.contains(hit) }, on), 'his pointer rests on Clear all').toBe(true)
  await watchCards(page)
  await page.mouse.down(); await page.mouse.up()
  await page.waitForFunction(() => (window as unknown as { __mv?: { done?: boolean } }).__mv?.done === true)
  const restOut = await page.evaluate(() => (window as unknown as { __mv: Held }).__mv)
  console.log(`[thread-list-bar-short-pane] 1256: Clear all with his pointer resting on it, a greyed card above his view, 3 s of frames: ${JSON.stringify(restOut)}`)
  await expect(page.locator(cardSel(above))).toHaveCount(0, { timeout: 15_000 })
  expect(restOut.tracked, 'a card was in his view').toBeGreaterThan(0)
  expect(restOut.moved, 'the cards in his view as a card above it goes, his pointer on the bar (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})
