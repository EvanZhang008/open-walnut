/**
 * The Org node's side bar above its chat (a node under RAIL_SIDE_MIN_WIDTH wide, OrgNodeDetail.tsx;
 * org-rail.css `.org-rail.is-top`), on its Threads with the sweep's bar on. A 2026-12-18 walk at
 * 390 x 844 found the Threads a strip: the pane took 45% of the node, its bar row (the count, the
 * note and the older cards' line) 120 px of that, and about 150 px were left for the cards; and at
 * 800 and 390 wide the list ended on half a row at the pane's foot, cut flush.
 *
 *  1. opened at 1440 wide, then the window narrowed to 390 x 844: the cards keep at least CARDS_ROOM
 *     under the bar, the chat keeps its history and its box, nothing is cut sideways, and the foot of
 *     the list fades while cards are below it and stops fading at the list's end;
 *  2. the same at 800 x 900;
 *  3. opened at 390 x 844 from the start: the same sizes as narrowed to it;
 *  4. a card's "Acknowledge n replies" row is a row of its own at the card's end (QA round 2 of
 *     2026-12-20: never stuck at the foot over the card's words): read from the card's top, the row is
 *     below the foot with the card's end and the foot fades as any cut list's; read to its end, the row
 *     is in sight above the foot;
 *  5. the pane's height is the node's alone: with the list at its top and at its end, and on Tasks,
 *     the chat under it stands at the same place (2026-11-22: a pane as tall as its cards moved it);
 *  6. the list as a tree stands in the same pane (same height, the chat at the same place) and fades
 *     the same way, and no scroller of the pane that its foot cuts ends flush;
 *  8. the cards a search of the Threads found cover the list in a scroller of their own: cut by the
 *     pane the same way, it fades the same way (the search's thread lane is stubbed, as the shared
 *     fixture runs with its index off);
 *  7. the node's Brief above the chat is one list: the pane's own scroller, with no second one inside
 *     it cut at the pane's foot, and it fades the same way.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { looksThrough } from './thread-light-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { menuButton } from './phone-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage, resting, type View } from './thread-leave-stay-helpers'
import { ago as at, asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { fieldOf, foundIds, layerOf, stubThreadLane, type Doc } from './threads-view-search-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden stacked ${STAMP}`
const OUT = process.env.RAIL_STACKED_OUT ?? 'test-results/org-rail-stacked'
const WIDE: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, [SWEEP_ID]: true }
const T = { long: 'th-00000000d5e1', multi: 'th-00000000d5b1', plain: [1, 2, 3, 4, 5, 6].map((n) => `th-00000000d5a${n}`), old1: 'th-00000000d601', old2: 'th-00000000d602' }
const LONG = ['**The heater report for the week.**', '', ...Array.from({ length: 46 }, (_, i) => `Night ${i + 1}: the greenhouse heater held twelve degrees until four in the morning, then the frost outside pulled it down a little; the seedlings on the lower shelf did not suffer.\n`), 'The last line of the report: the log keeps running.'].join('\n')

/** A card with several replies he has not read: its "Acknowledge n replies" row stays at the foot of the view while he reads it. */
const REPLY = (n: number) => [`**Bed ${n}.**`, '', ...Array.from({ length: 14 }, (_, i) => `Row ${i + 1} of bed ${n}: watered at seven, two cans; the soil under the mulch was still damp from the rain.\n`)].join('\n')

/** The lead's letter, longer than the pane above the chat. */
const BRIEF = ['### Needs you', ...Array.from({ length: 6 }, (_, i) => `- Bed ${i + 1}: pick what goes in after the beans; the plan has two candidates and the seed order closes soon.`), '### Working', ...Array.from({ length: 8 }, (_, i) => `- Tray ${i + 1}: sown and under glass, checked each morning; the first leaves are due within the week.`), '### Waiting', ...Array.from({ length: 6 }, (_, i) => `- Order ${i + 1}: the nursery ships the canes when the frost is over; nothing to do until then.`)].join('\n')

/** The least room the cards keep under the list's bar row in a pane above the chat (at 390 x 844 the old pane left 131 under this bar, the count's line with List / Tree and the older cards' line: 140). */
const CARDS_ROOM = 190
/** The least the chat keeps under the pane: its last lines and its box. */
const CHAT_ROOM = 300

const made: string[] = []
const lead = { task: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: WIDE.width, height: WIDE.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  const base = (id: string, title: string, minAgo: number) => cardBase(STAMP, id, title, 'answered', minAgo)
  const threads = [
    { ...base(T.long, 'Heater report', 6), messages: [m('tm-00000000d5e2', 8, 'Write me the heater report for the week.', { text: LONG, minAgo: 6 })] },
    ...T.plain.map((id, i) => ({ ...base(id, `Seed tray ${i + 1}`, 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown and under glass.`, minAgo: 10 + i })] })),
    { ...base(T.multi, 'Watering log', 20), messages: [1, 2, 3].map((n) => m(`tm-00000000d5b${n + 1}`, 30 - n, `How is bed ${n}?`, { text: REPLY(n), minAgo: 24 - n })) },
    // Unread from before the sweep's switch came on: the bar's "older cards" line.
    cardBefore(STAMP, T.old1, 'The old water butt'),
    cardBefore(STAMP, T.old2, 'The shed gutter'),
  ]
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(`${home}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === T.long), { timeout: 30_000 }).toBe(true)
  // The lead's Brief, as its session writes it (brief_write calls this route).
  await send(request, 'put', `/api/v1/tasks/${lead.task}/brief`, { content: BRIEF })
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  if (home && lead.task) fs.rmSync(`${home}/org/threads/${lead.task}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

interface Sizes {
  placement: string | null
  rail: number
  /** The list's scroller, and the bar row at its top. */
  body: number
  bar: number
  /** The chat column under the pane: its top in the window, its height, and whether its box is whole in the window. */
  chatTop: number
  chat: number
  boxInView: boolean
  /** A list that scrolls sideways, or anything drawn in the pane that ends past its right edge. */
  sideways: string[]
  /** For the log only: what the pane's own scroll width counts past its edge with nothing drawn there. */
  unseen: string[]
  more: string | null
  mask: string
  /** Every scroller of the pane that its foot cuts with rows still below, and shows no fade there. */
  cutFlush: string[]
  /** A row a card keeps at the foot of the view (a tall card's reply field) stands there: it is the foot, so nothing fades over it (useMoreBelow solidFoot). */
  held: boolean
  /** The card named in the read, when one is: its "Acknowledge n replies" row against the list's foot. */
  row: { position: string; rowToFoot: number; keyToFoot: number; cardBelowFoot: number; left: number } | null
}

type FootReader = { footHeld: (box: HTMLElement) => boolean }
/** Whether a row a card keeps at the foot of the view stands at the foot of `box`, read as useMoreBelow's footHeld reads it. */
const footHeld = (box: HTMLElement): boolean => {
  const at = box.getBoundingClientRect()
  let el: Element | null = document.elementsFromPoint(at.left + at.width / 2, at.bottom - 2).find((hit) => hit !== box && box.contains(hit)) ?? null
  for (; el && el !== box; el = el.parentElement) {
    const cs = getComputedStyle(el)
    if (cs.position === 'sticky' && cs.bottom !== 'auto') return true
    // It sticks to the nearest scroller, a hidden overflow too: inside one it is no foot of the list's.
    if (['auto', 'scroll', 'hidden'].includes(cs.overflowY)) return false
  }
  return false
}
test.beforeEach(({ page }) => page.addInitScript(`window.footHeld = ${footHeld.toString()}`))

const sizes = (page: Page, cardAt = ''): Promise<Sizes> => page.evaluate((sel) => {
  const rail = document.querySelector<HTMLElement>('[data-testid="org-rail"]')!
  const body = rail.querySelector<HTMLElement>('.org-rail-body')!
  // The row as drawn at the list's top, kept there or, in a pane it would take too much of, the list's first row (thread-list-bar-model.ts barKeptAtTop).
  const bar = rail.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')
  const chat = document.querySelector<HTMLElement>('.org-detail-col')!
  const box = chat.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
  const sideways: string[] = []
  if (body.scrollWidth > body.clientWidth + 1) sideways.push(`list ${body.scrollWidth} in ${body.clientWidth}`)
  // Whatever of the pane ends past its right edge, the outermost of each only.
  const paneEdge = rail.getBoundingClientRect().right
  const past = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > paneEdge + 1 }
  for (const el of Array.from(rail.querySelectorAll<HTMLElement>('*'))) {
    if (sideways.length >= 8 || !past(el) || (el.parentElement && el.parentElement !== rail && past(el.parentElement))) continue
    sideways.push(`${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).join('.')}${el.dataset.testid ? `[${el.dataset.testid}]` : ''} ends ${Math.round(el.getBoundingClientRect().right - paneEdge)} px past the pane`)
  }
  const unseen: string[] = rail.scrollWidth > rail.clientWidth + 1 ? [`pane ${rail.scrollWidth} in ${rail.clientWidth}`] : []
  for (const el of Array.from(rail.querySelectorAll<HTMLElement>('*'))) {
    const r = el.getBoundingClientRect()
    if (unseen.length < 6 && r.right > paneEdge + 1 && !(r.width > 0 && r.height > 0)) unseen.push(`${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).join('.')} ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.right - paneEdge)}`)
  }
  const foot = rail.getBoundingClientRect().bottom
  const listAt = body.getBoundingClientRect()
  const footHeld = (window as unknown as FootReader).footHeld
  const held = footHeld(body)
  const cutFlush = Array.from(rail.querySelectorAll<HTMLElement>('*')).filter((el) => {
    const cs = getComputedStyle(el)
    if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') return false
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 12 || el.getBoundingClientRect().bottom < foot - 2) return false
    // A list not drawn at all (the one under a search's hits) cuts nothing he sees.
    if (cs.opacity === '0' || footHeld(el)) return false
    return !(cs.maskImage && cs.maskImage !== 'none') && !(cs.getPropertyValue('-webkit-mask-image') && cs.getPropertyValue('-webkit-mask-image') !== 'none')
  }).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).join('.')}`)
  const boxAt = box?.getBoundingClientRect()
  const style = getComputedStyle(body)
  const card = sel ? document.querySelector<HTMLElement>(sel) : null
  const key = card?.querySelector<HTMLElement>('.org-thread-ack-all') ?? null
  const keyRow = key?.closest<HTMLElement>('.org-thread-actions, .ask-card-answer') ?? null
  const to = (el: Element) => Math.round(listAt.bottom - el.getBoundingClientRect().bottom)
  const row = card && key && keyRow
    ? { position: getComputedStyle(keyRow).position, rowToFoot: to(keyRow), keyToFoot: to(key), cardBelowFoot: -to(card), left: Math.round(body.scrollHeight - body.clientHeight - body.scrollTop) }
    : null
  return {
    placement: rail.getAttribute('data-placement'),
    rail: Math.round(rail.getBoundingClientRect().height),
    body: body.clientHeight,
    bar: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
    chatTop: Math.round(chat.getBoundingClientRect().top),
    chat: Math.round(chat.getBoundingClientRect().height),
    boxInView: !!boxAt && boxAt.height > 0 && boxAt.top >= 0 && boxAt.bottom <= window.innerHeight,
    sideways,
    unseen,
    cutFlush,
    held,
    more: body.getAttribute('data-more'),
    mask: style.maskImage && style.maskImage !== 'none' ? style.maskImage : (style.getPropertyValue('-webkit-mask-image') || 'none'),
    row,
  }
}, cardAt)

/** How the foot of a cut list reads: it fades while cards are below it, or a card's own row stands there whole and nothing fades. */
const footReads = (s: Pick<Sizes, 'held' | 'more' | 'mask'>): string => `${s.held ? 'held' : 'cut'}, ${s.more ?? 'no more'}, ${s.mask === 'none' ? 'no fade' : 'fades'}`
const FOOT = /^(cut, true, fades|held, no more, no fade)$/

const scrollList = (page: Page, to: 'top' | 'end') => page.evaluate((to) => {
  const body = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
  body.scrollTop = to === 'top' ? 0 : body.scrollHeight
}, to)

/** The list moved by the wheel, as a person moves it: the page puts a list back that a script moved. */
async function wheelList(page: Page, by: number): Promise<void> {
  const at = (await page.locator('[data-testid="org-rail"] .org-rail-body').boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  await page.mouse.wheel(0, by)
  await framesDrawn(page, 20)
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${OUT}/${name}.png` })
}

/** The pane above the chat at this window size: room for the cards and the chat, nothing cut sideways, a foot that fades only while cards are below. */
async function stackedHolds(page: Page, name: string): Promise<Sizes> {
  await expect(page.getByTestId('org-rail')).toHaveAttribute('data-placement', 'top')
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })
  await scrollList(page, 'top')
  // The window's new size has reached the layout: two reads a frame apart agree.
  await expect.poll(async () => { const a = await sizes(page); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null)))); const b = await sizes(page); return a.rail === b.rail && a.bar === b.bar ? 'rests' : 'moves' }, { timeout: 10_000 }).toBe('rests')
  console.log(`[org-rail-stacked] ${name} ${JSON.stringify(await sizes(page))}`)
  await shot(page, `${name}-top`)
  await expect.poll(async () => footReads(await sizes(page)), { timeout: 10_000 }).toMatch(FOOT)
  const top = await sizes(page)
  expect(top.bar, 'the list draws its bar row').toBeGreaterThan(0)
  expect(top.cutFlush, 'every list the pane cuts fades its foot').toEqual([])
  expect(top.sideways, 'nothing of the pane is cut at its right').toEqual([])
  expect(top.body - top.bar, `the cards' room under the bar (list ${top.body}, bar ${top.bar})`).toBeGreaterThanOrEqual(CARDS_ROOM)
  expect(top.chat, 'the chat keeps its room under the pane').toBeGreaterThanOrEqual(CHAT_ROOM)
  expect(top.boxInView, 'the chat box is whole in the window').toBe(true)
  // At the list's end nothing is below: no fade, and the chat has not moved.
  await scrollList(page, 'end')
  // One read says both: nothing is below, and nothing fades (a card that grows between two reads would split them).
  let end = top
  await expect.poll(async () => { await scrollList(page, 'end'); end = await sizes(page); return `${end.more ?? 'no more'}, mask ${end.mask}` }, { timeout: 10_000 }).toBe('no more, mask none')
  await shot(page, `${name}-end`)
  expect(end.chatTop, 'the chat stands where it stood').toBe(top.chatTop)
  expect(end.sideways).toEqual([])
  // A card read from its top: its "Acknowledge n replies" row is at the card's end, below the foot, and the
  // foot fades as any cut list's (the row is never stuck there over the card's words).
  // From a foot that fades (the list at its top), so the read below is the hook's own, not what the list's end left.
  await scrollList(page, 'top')
  await expect.poll(async () => footReads(await sizes(page)), { timeout: 10_000 }).toMatch(FOOT)
  // The row is there once the answers it reads were on his screen.
  await looksThrough(page.locator(cardSel(T.multi)))
  await wheelList(page, await page.locator(cardSel(T.multi)).evaluate((card) => card.getBoundingClientRect().top - card.closest<HTMLElement>('.org-rail-body')!.getBoundingClientRect().top))
  const rowAt = async () => { const s = await sizes(page, cardSel(T.multi)); return s.row && { ...s.row, foot: footReads(s) } }
  // One read says all of it: the row is below the foot with the card's end, and the foot fades, or is the
  // card's own reply field, which a card taller than the view keeps there.
  let row = await rowAt()
  await expect.poll(async () => { row = await rowAt(); return row ? `row ${row.rowToFoot < 0 ? 'below' : 'on or above'} the foot; ${row.foot}` : 'no row' }, { timeout: 10_000 }).toMatch(/^row below the foot; (cut, true, fades|held, no more, no fade)$/)
  console.log(`[org-rail-stacked] ${name} row at the card's end ${JSON.stringify(row)}`)
  await shot(page, `${name}-row-at-end`)
  expect(row, 'the card draws its "Acknowledge n replies" row').not.toBeNull()
  expect(row!.position).not.toBe('sticky')
  expect(row!.cardBelowFoot, 'the card runs on below the view').toBeGreaterThan(40)
  expect(row!.left, 'rows are below the view').toBeGreaterThan(40)
  // The card read to its end, its row back in its own place above the foot: the cards under it are
  // cut again, and the foot fades again, or is the next card's own reply field.
  await wheelList(page, await page.locator(cardSel(T.multi)).evaluate((card) => Math.round(card.getBoundingClientRect().bottom - card.closest<HTMLElement>('.org-rail-body')!.getBoundingClientRect().bottom) + 60))
  const under = await rowAt()
  expect(under?.left ?? 0, 'cards are still below the one read to its end').toBeGreaterThan(40)
  await expect.poll(async () => { const r = await rowAt(); return r ? `row ${r.rowToFoot > 0 ? 'above' : 'on'} the foot; ${r.foot}` : 'no row' }, { timeout: 10_000 }).toMatch(/^row above the foot; (cut, true, fades|held, no more, no fade)$/)
  console.log(`[org-rail-stacked] ${name} row left the foot ${JSON.stringify(under)}`)
  // The same list as a tree: cut by the pane the same way, it fades the same way.
  const keys = page.getByTestId('thread-list-bar-keys')
  await keys.getByTestId('org-threads-view-tree').click()
  await expect(page.locator('[data-testid="org-rail"] li[data-thread-id]').first()).toBeVisible({ timeout: 20_000 })
  await scrollList(page, 'top')
  let tree = top
  await expect.poll(async () => { tree = await sizes(page); return `${tree.more ?? 'no more'}, flush ${tree.cutFlush.length}, mask ${tree.mask === 'none' ? 'none' : 'fades'}` }, { timeout: 10_000 }).toBe('true, flush 0, mask fades')
  console.log(`[org-rail-stacked] ${name} tree ${JSON.stringify(tree)}`)
  expect(tree.rail, 'the tree stands in the same pane').toBe(top.rail)
  expect(tree.chatTop, 'the chat stands where it stood').toBe(top.chatTop)
  expect(tree.sideways).toEqual([])
  // For the picture: a row of the tree across the pane's foot, where the fade shows.
  await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
    const foot = body.getBoundingClientRect().bottom
    const row = Array.from(body.querySelectorAll<HTMLElement>('li[data-thread-id]')).map((el) => el.getBoundingClientRect()).find((r) => r.bottom > foot - 1)
    if (row) body.scrollTop = Math.max(0, body.scrollTop + Math.round(row.top + row.height / 2 - foot))
  })
  await expect.poll(async () => (await sizes(page)).mask, { timeout: 10_000 }).not.toBe('none')
  await shot(page, `${name}-tree`)
  await keys.getByTestId('org-threads-view-list').click()
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })
  await scrollList(page, 'top')
  return top
}

test('opened wide, then narrowed to 390 and to 800: the cards and the chat keep their room, the foot fades', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, WIDE, ON)
  const rail = await openLead(page, PROJECT, T.long)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  // Beside the chat the list runs to the window's foot: it is cut by no cap, and fades nothing.
  expect((await sizes(page)).mask).toBe('none')

  await page.setViewportSize({ width: 390, height: 844 })
  const phone = await stackedHolds(page, 'narrowed-390')

  // The pane's height is the node's alone: on Tasks the chat stands at the same place.
  await page.getByTestId('org-top-task').click()
  await expect(page.getByTestId('org-task-view')).toBeVisible()
  // Its sections are in before the chat's place is read: a pane as tall as its content would have moved it by now.
  await expect(page.locator('[data-testid="org-task-view"] .org-task-section-head').first()).toBeVisible({ timeout: 30_000 })
  expect((await page.evaluate(() => Math.round(document.querySelector('.org-detail-col')!.getBoundingClientRect().top)))).toBe(phone.chatTop)
  await page.getByTestId('org-top-threads').click()
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })

  await page.setViewportSize({ width: 800, height: 900 })
  await stackedHolds(page, 'narrowed-800')

  // Wide again: beside the chat, as before.
  await page.setViewportSize({ width: WIDE.width, height: WIDE.height })
  await expect(rail).toHaveAttribute('data-placement', 'side')
  await expect.poll(async () => (await sizes(page)).mask, { timeout: 10_000 }).toBe('none')
  expect(errors).toEqual([])
})

test('opened at 390 from the start: the same room as narrowed to it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, { width: 390, height: 844, theme: 'dark' }, ON)
  const { loadHome } = await import('./draft-helpers')
  await loadHome(page)
  // A phone keeps the sidebar behind its Menu key (there because preparePage keeps this page's prefs to itself: isolateUiPrefs).
  await menuButton(page).click()
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })
  // The node has started and its cards stand at their own heights before anything is measured.
  await resting(page, page.getByTestId('org-rail'))
  await stackedHolds(page, 'phone-390-dark')
  expect(errors).toEqual([])
})

test('the Brief above the chat at 390 (the Brief on): one list, the pane\'s own, and its foot fades', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  // The Brief is on only with the experiment brief_off off.
  await preparePage(page, WIDE, ON, ['brief_off'])
  await openLead(page, PROJECT, T.long)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('org-rail')).toHaveAttribute('data-placement', 'top')
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => footReads(await sizes(page)), { timeout: 10_000 }).toMatch(FOOT)
  const threads = await sizes(page)
  // The Brief is one list, the pane's own: its letter is no second scroller cut inside the pane, the
  // pane's foot fades over it, and the chat stands at the same place.
  await page.getByTestId('org-top-brief').click()
  const letter = page.locator('[data-testid="org-rail"] .org-brief-body')
  await expect(letter).toContainText('Order 6', { timeout: 30_000 })
  let brief = await sizes(page)
  await expect.poll(async () => { brief = await sizes(page); return `${brief.more ?? 'no more'}, flush ${brief.cutFlush.length}, mask ${brief.mask === 'none' ? 'none' : 'fades'}` }, { timeout: 10_000 }).toBe('true, flush 0, mask fades')
  const letterBox = await letter.evaluate((el) => ({ overflowY: getComputedStyle(el).overflowY, cut: el.scrollHeight - el.clientHeight }))
  console.log(`[org-rail-stacked] narrowed-390 brief ${JSON.stringify({ ...brief, letterBox })}`)
  expect(letterBox, 'the letter is not a scroller of its own').toEqual({ overflowY: 'visible', cut: 0 })
  expect(brief.rail, 'the same pane as on Threads').toBe(threads.rail)
  expect(brief.chatTop, 'the chat stands where it stood').toBe(threads.chatTop)
  expect(brief.chat).toBeGreaterThanOrEqual(CHAT_ROOM)
  expect(brief.sideways).toEqual([])
  await shot(page, 'narrowed-390-brief')
  await scrollList(page, 'end')
  await expect.poll(async () => { const s = await sizes(page); return `${s.more ?? 'no more'}, mask ${s.mask}` }, { timeout: 10_000 }).toBe('no more, mask none')
  await shot(page, 'narrowed-390-brief-end')
  expect(errors).toEqual([])
})

test('the cards a search found above the chat at 390: their own scroller fades its foot too', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  // The thread lane's answer: the six seed trays, as the route would give them.
  const docs: Doc[] = T.plain.map((id, i) => ({ node: lead.task, threadId: id, title: `Seed tray ${i + 1}`, reply: `Yes: seed tray ${i + 1} is sown and under glass.` }))
  await stubThreadLane(page, docs)
  await preparePage(page, WIDE, ON)
  const rail = await openLead(page, PROJECT, T.long)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  await expect(page.locator(cardSel(T.long))).toBeVisible({ timeout: 30_000 })
  const before = await sizes(page)
  // A narrow pane keeps the field behind its key.
  const key = rail.getByTestId('threads-search-key')
  if (await key.count()) await key.click()
  await fieldOf(rail).fill('seed tray')
  await expect.poll(async () => (await foundIds(rail)).length, { timeout: 15_000 }).toBe(T.plain.length)
  const layer = layerOf(rail)
  const read = () => layer.evaluate((el) => {
    const cs = getComputedStyle(el)
    const fades = (cs.maskImage && cs.maskImage !== 'none') || (cs.getPropertyValue('-webkit-mask-image') && cs.getPropertyValue('-webkit-mask-image') !== 'none')
    const held = (window as unknown as FootReader).footHeld(el as HTMLElement)
    return { held, more: el.getAttribute('data-more'), mask: fades ? 'fades' : 'none', left: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), scrolls: cs.overflowY }
  })
  let hits = await read()
  await expect.poll(async () => { hits = await read(); return footReads(hits) }, { timeout: 10_000 }).toMatch(FOOT)
  console.log(`[org-rail-stacked] narrowed-390 search ${JSON.stringify(hits)}`)
  expect(hits.left, 'the found cards run on below the pane').toBeGreaterThan(40)
  // The list under the hits has cards at the pane's foot too: it is not drawn, so none of it shows through the fade.
  const under = () => rail.locator('.threads-search-host > .org-rail-body').evaluate((el) => ({ opacity: getComputedStyle(el).opacity, rowsBelow: el.scrollHeight - el.clientHeight - el.scrollTop > 40 }))
  expect(await under()).toEqual({ opacity: '0', rowsBelow: true })
  const now = await sizes(page)
  expect(now.cutFlush, 'no scroller of the pane ends flush').toEqual([])
  expect(now.chatTop, 'the chat stands where it stood').toBe(before.chatTop)
  await shot(page, 'narrowed-390-search')
  await layer.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect.poll(async () => { const r = await read(); return `${r.more ?? 'no more'}, ${r.mask === 'none' ? 'no fade' : 'fades'}` }, { timeout: 10_000 }).toBe('no more, no fade')
  await shot(page, 'narrowed-390-search-end')
  // The words cleared: the list is back, drawn, where it was.
  await fieldOf(rail).fill('')
  await expect(layer).toHaveCount(0)
  expect((await under()).opacity).toBe('1')
  await expect(page.locator(cardSel(T.long))).toBeVisible()
  expect(errors).toEqual([])
})
