/**
 * Two chats side by side change sides, and nothing he reads in either moves (the columns of Home's
 * strip keep their order in the document and are placed by layout: web/src/pages/sessionColumns.ts
 * columnDomOrder, MainPage). A scroll box taken out of the document and put back starts at its top
 * again with no unmount, so no place memory can bring it back without a frame at the top: the fix
 * is that no column is ever taken out.
 *
 * Walked at 1440 x 900 on made-up threads (thread-place-helpers.ts), Settings at 2 panels: the task
 * on the left shows as its Threads only (its list stands in its chat's column), the chat on the
 * right has a long made-up transcript served to this page only. Both are scrolled to their middle
 * with the wheel. He clicks the right chat's task in the task list (its column goes to the left, the
 * list's to the right), then the list's task (back again). After each click the row at the top of
 * the list, in List, Tree and both Time views, and the message at the top of the chat stand where
 * they stood, within 1 px; both scroll boxes are the elements they were; and no column was taken
 * out of the strip.
 */
import { expect, test, type Page } from '@playwright/test'
import { setPanelMode } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { LIMIT_PX, VIEWS, WIDE, back, blankRow, cleanPlaces, openOnly, openTask, panelOf, readAtMiddle, seedPlaces, type Made, type Seeded } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const TURNS = 120
let s: Seeded | undefined

test.setTimeout(15 * 60_000)
test.use({ actionTimeout: 20_000, deviceScaleFactor: 1 })

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  s = await seedPlaces(request, STAMP, { only: true })
})
test.afterAll(async ({ request }) => { await cleanPlaces(request, s) })

/** A transcript longer than the chat's box, for this page only. */
const transcript = () => Array.from({ length: TURNS }, (_, i) => ({
  role: i % 2 === 0 ? 'user' : 'assistant',
  msgId: `gate-${i}`,
  text: i % 2 === 0
    ? `Gate question ${i}: which hinge goes first?`
    : `## Gate answer ${i}\n\nThe gate rows hold several paragraphs so the box scrolls.\n\n${'The hinge turns on its pin. '.repeat(12)}\n\nGate line ${i}.`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
}))

const chatBox = (t: Made) => `${panelOf(t.sid)} .session-history`
const leftOf = async (page: Page, t: Made): Promise<number> => Math.round((await page.locator(panelOf(t.sid)).boundingBox())?.x ?? -1)

/** The message at the top of the chat's box and how far below the box's top it starts; `id`: that message's place. */
const chatRow = (page: Page, t: Made, id?: string) => page.locator(chatBox(t)).evaluate((el, id) => {
  const top = el.getBoundingClientRect().top
  const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
  const row = id ? rows.find((r) => r.dataset.messageId === id) : rows.find((r) => r.getBoundingClientRect().bottom > top + 1)
  return row ? { id: row.dataset.messageId ?? '', y: Math.round((row.getBoundingClientRect().top - top) * 10) / 10, top: Math.round(el.scrollTop) } : null
}, id)

/** The chat scrolled up to about its middle with the wheel, at rest. */
async function chatToMiddle(page: Page, t: Made): Promise<void> {
  const box = page.locator(chatBox(t))
  const range = await box.evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(range, 'the chat is longer than its box').toBeGreaterThan(600)
  const b = (await box.boundingBox())!
  // Near the box's foot: a thread's card may stand over its head.
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 80)
  await page.mouse.wheel(0, -Math.round(range / 2))
  await framesDrawn(page, 8)
  const fromEnd = () => box.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  if ((await fromEnd()) < 200) {
    // A layout that takes no wheel here: the box is scrolled by its own scroll, as the list's is (toMiddle).
    const under = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x!, y!); return el ? `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)}` : 'nothing' }, [b.x + b.width / 2, b.y + b.height - 80])
    console.log(`[swap] the chat took no wheel (under the pointer: ${under}; range ${range}): scrolled by its own scroll`)
    await box.evaluate((el, to) => { el.scrollTop = to }, Math.round(range / 2))
  }
  await expect.poll(fromEnd).toBeGreaterThan(200)
  let last = -1
  await expect.poll(async () => {
    const now = await box.evaluate((el) => new Promise<number>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(el.scrollTop)))))
    const still = now === last
    last = now
    return still
  }).toBe(true)
}

/** From now on: how many times a column of the strip was taken out of it (a move takes it out and puts it back). */
const watchColumns = (page: Page) => page.locator('.main-page-sessions-area').evaluate((area) => {
  const w = window as Window & { columnsTakenOut?: number }
  if (w.columnsTakenOut !== undefined) { w.columnsTakenOut = 0; return }
  w.columnsTakenOut = 0
  new MutationObserver((records) => {
    for (const r of records) for (const n of Array.from(r.removedNodes)) if (n instanceof Element && n.classList.contains('main-page-session-column')) w.columnsTakenOut! += 1
  }).observe(area, { childList: true })
})
const columnsTakenOut = (page: Page) => page.evaluate(() => (window as Window & { columnsTakenOut?: number }).columnsTakenOut ?? -1)

/** A mark that only the same element carries: a box built again has none. */
const mark = (page: Page, sel: string) => page.locator(sel).evaluate((el) => { (el as HTMLElement & { __swapWalk?: boolean }).__swapWalk = true })
const marked = (page: Page, sel: string) => page.locator(sel).evaluate((el) => (el as HTMLElement & { __swapWalk?: boolean }).__swapWalk === true)

test('two chats side by side, 1440 x 900: they change sides and the Threads list and the chat stay at the row he read', async ({ page }) => {
  const { pane, aside } = s!
  await page.route(`**/api/sessions/${aside.sid}/history**`, (route) => {
    const messages = transcript()
    return route.fulfill({ json: { messages, cursor: messages.length, total: messages.length, delta: false } })
  })
  const scope = await openOnly(page, WIDE, [pane, aside], () => setPanelMode(page, '2'))
  await expect(page.locator(chatBox(aside)).getByText(`Gate line ${TURNS - 1}.`, { exact: true })).toBeAttached({ timeout: 30_000 })
  expect(await leftOf(page, pane), 'the list\'s column starts on the left').toBeLessThan(await leftOf(page, aside))
  await chatToMiddle(page, aside)

  /** One click in the task list that changes the sides, then both places read again. */
  const swap = async (view: typeof VIEWS[number], click: Made, nowLeft: Made, nowRight: Made): Promise<void> => {
    const what = `${view}, ${click === aside ? 'the chat\'s task clicked (the list goes right)' : 'the list\'s task clicked (the list goes left)'}`
    const was = await readAtMiddle(page, scope, blankRow('only', WIDE, view, what))
    expect(was, `${what}: this view scrolls`).not.toBeNull()
    const chatWas = (await chatRow(page, aside))!
    await mark(page, scope.box)
    await mark(page, chatBox(aside))
    await watchColumns(page)
    await openTask(page, click)
    await expect.poll(async () => (await leftOf(page, nowLeft)) < (await leftOf(page, nowRight)), { message: `${what}: the columns changed sides` }).toBe(true)
    await framesDrawn(page, 20)
    const { now, diff } = await back(page, scope, view, was!).catch(async () => ({ now: null, diff: null as number | null }))
    const chatNow = await chatRow(page, aside, chatWas.id)
    const chatDiff = chatNow ? Math.round(Math.abs(chatNow.y - chatWas.y) * 10) / 10 : null
    const taken = await columnsTakenOut(page)
    const same = { list: await marked(page, scope.box), chat: await marked(page, chatBox(aside)) }
    console.log(`[swap] ${JSON.stringify({ what, list: { row: was!.id, before: was!.offset, after: now?.offset ?? null, diff, scrollBefore: was!.top, scrollAfter: now?.top ?? null, sameBox: same.list }, chat: { row: chatWas.id, before: chatWas.y, after: chatNow?.y ?? null, diff: chatDiff, scrollBefore: chatWas.top, scrollAfter: chatNow?.top ?? null, sameBox: same.chat }, columnsTakenOut: taken })}`)
    expect.soft(same.list, `${what}: the list's scroll box is the element it was`).toBe(true)
    expect.soft(same.chat, `${what}: the chat's scroll box is the element it was`).toBe(true)
    expect.soft(taken, `${what}: no column was taken out of the strip`).toBe(0)
    expect.soft(diff, `${what}: the list's row is drawn`).not.toBeNull()
    expect.soft(diff ?? 9999, `${what}: the list's row is where it stood`).toBeLessThanOrEqual(LIMIT_PX)
    expect.soft(chatDiff, `${what}: the chat's message is drawn`).not.toBeNull()
    expect.soft(chatDiff ?? 9999, `${what}: the chat's message is where it stood`).toBeLessThanOrEqual(LIMIT_PX)
    // A chat that lost its place is put back for the next walk.
    if (chatDiff === null || chatDiff > LIMIT_PX) await chatToMiddle(page, aside)
  }

  for (const view of VIEWS) {
    await swap(view, aside, aside, pane)
    await swap(view, pane, pane, aside)
  }
})
