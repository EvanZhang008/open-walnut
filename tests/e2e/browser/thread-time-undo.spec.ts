/**
 * What he pressed in the Time view is his to take back and to clear, and nothing he looks at moves (2026-12-25):
 * the Undo of one Acknowledge takes back that one alone, on the page and on the server, in the List too, where the press before it has the keys then; a Hide all
 * is never lost, however soon he presses it, nor what it hid if the server refuses, and its key stays while anything is greyed; List and back orders anew;
 * what an answer adds to an item grows away from the one he is on. At the widths of daily use, made-up threads only.
 */
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [2504, 390] as const
type Width = (typeof WIDTHS)[number]
/** Threads of its own for each walk, by width: one walk leaves nothing for another. */
const ID = (kind: number, w: Width) => `th-0f7${kind}${w === 390 ? 2 : 1}0000000`
const UNDO = { time: 1, list: 2 } as const
/** Its two answers, words no other thread has: one reply to two threads is read in both. */
const GATE = (where: string, w: Width) => [`The latch of ${where} ${w} is worn, a new one is ordered.`, `The new latch of ${where} ${w} is on and the gate shuts.`] as const
/** One to acknowledge, one that asks him, one of hours ago; then two next to each other, the upper one to grow, and two more. */
const KIND = { clear: 3, pick: 4, old: 5, up: 6, low: 7, up2: 8, low2: 9 } as const
const VAN = 'Which day does the van come?', SAID = 'One line of words that says how it went. '
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Time undo', STAMP, ({ thread }) => WIDTHS.flatMap((w) => Object.entries(UNDO).map(([where, k]) => ({
    ...thread(ID(k, w), `Garden gate ${where} ${w}`, [{ id: `tm-0f7${k}${w === 390 ? 2 : 1}000a1`, at: ago(50), text: 'Why does the gate not shut?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: GATE(where, w)[0], at: ago(40) },
      replies: [{ id: `rp-0f7${k}${w === 390 ? 2 : 1}00001`, name: 'A1', at: ago(40), filedAt: ago(40), kind: 'answer', text: GATE(where, w)[0], from: 'answer', placed: true }] }], 40), reply: GATE(where, w)[0], replyAt: ago(40) }))).concat(WIDTHS.flatMap((w, i) => {
    const asked = (k: number, name: string, min: number, said: string) => ({
      ...thread(ID(k, w), `${name} ${w}`, [{ id: `tm-0f7${k}${w === 390 ? 2 : 1}000a1`, at: ago(min + 5), text: `How is the ${name.toLowerCase()}?`, via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: said, at: ago(min) },
        replies: [{ id: `rp-0f7${k}${w === 390 ? 2 : 1}00001`, name: 'A1', at: ago(min), filedAt: ago(min), kind: 'answer', text: said, from: 'answer', placed: true }] }], min), reply: said, replyAt: ago(min) })
    return [
      asked(KIND.clear, 'Water butt', 30 + i, 'The butt is full.'),
      asked(KIND.pick, 'Plant order', 32 + i, `Two vans can bring the plants ${w}.`),
      asked(KIND.old, 'Compost heap', 900 + i, 'It is warm in the middle.'),
      asked(KIND.up, 'Bean poles', 20 + 4 * i, SAID), asked(KIND.low, 'Pea netting', 21 + 4 * i, SAID.repeat(3)),
      asked(KIND.up2, 'Path edging', 22 + 4 * i, SAID), asked(KIND.low2, 'Bird bath', 23 + 4 * i, SAID.repeat(3)),
    ]
  })) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_ack_clear: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function open(page: Page, width: Width, view: 'list' | 'time' = 'time'): Promise<void> {
  await isolateUiPrefs(page) // the divider dragged below keeps its size out of the prefs other specs read
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1363, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (view === 'time') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-conversation').click() }
  await framesDrawn(page, 8)
}
const ofThread = (page: Page, id: string) => items(page).and(page.locator(`[data-thread-id="${id}"]`))
/** Lets go of the pointer: over nothing of the list. */
const pointerAway = (page: Page) => page.mouse.move(2, 2)
/** `el`'s top on every frame until `until` holds and it is drawn: the most it was off where it stood. */
async function heldThrough(page: Page, el: Locator, until: () => Promise<void>): Promise<number> {
  await framesDrawn(page, 10)
  const h = await el.elementHandle()
  await h!.evaluate((x) => { const w = window as Window & { tops?: number[] | null }; w.tops = []; const read = () => { if (!w.tops) return; w.tops.push(x.isConnected ? x.getBoundingClientRect().top : 1e4); requestAnimationFrame(read) }; read() })
  await until()
  await framesDrawn(page, 20)
  const tops = await page.evaluate(() => { const w = window as Window & { tops?: number[] | null }, t = w.tops!; w.tops = null; return t })
  console.log(`MEASURE tops ${tops.filter((y, i) => y !== tops[i - 1]).map((y) => y.toFixed(2)).join(' ')} over ${tops.length} frames`)
  return Math.max(...tops.map((y) => Math.abs(y - tops[0]!)))
}
const button = (el: Locator, name: string) => el.getByRole('button', { name, exact: true })
type Stored = { threads: Array<{ id: string; closed?: unknown; messages: Array<{ replies?: Array<{ text: string; acted?: unknown }> }> }> }
const read = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json()) as Stored).threads.find((t) => t.id === id)!.messages[0]!.replies!.map((r) => !!r.acted)

for (const width of WIDTHS) {
  for (const where of ['time', 'list'] as const) {
    // In the List his last press alone has the keys: only that one can be taken back first.
    for (const undone of where === 'time' ? [0, 1] as const : [1] as const) {
      test(`${width}, ${where}: two answers of one item acknowledged each by its own press, the Undo of the ${undone ? 'last' : 'first'} takes back that one alone`, async ({ page, request }) => {
        const id = ID(UNDO[where], width), words = GATE(where, width)
        if ((await read(request, id)).length < 2) await nodeSays(request, look!.lead, id, { reply: words[1], state: 'answered' })
        await open(page, width, where)
        const gate = (where === 'time' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${id}"]`)).first()
        await gate.scrollIntoViewIfNeeded()
        const answer = words.map((w) => gate.getByTestId('org-request-response').filter({ hasText: w }))
        await expect(button(gate, 'Acknowledge')).toHaveCount(2)
        const tall = (await gate.boundingBox())!.height
        // The last press on a card greys it whole: its label and its Undo are the card's then.
        const last = where === 'time' ? answer[1]! : gate
        await button(answer[0]!, 'Acknowledge').click()
        await expect(button(answer[0]!, 'Undo')).toBeVisible()
        await button(answer[1]!, 'Acknowledge').click()
        await expect(button(gate, 'Undo')).toHaveCount(where === 'time' ? 2 : 1)
        if (where === 'time') await expect(button(answer[0]!, 'Undo'), 'the first keeps its own').toBeVisible()
        await expect.poll(() => read(request, id)).toEqual([true, true])
        await framesDrawn(page, 10)
        await shot(page, at(page, 'org-threads').first(), `undo-${where}-${width}-${undone}-pressed`)
        await button(undone ? last : answer[0]!, 'Undo').last().click()
        await expect.poll(() => read(request, id), { message: 'on the server that one alone is unread' }).toEqual(undone ? [true, false] : [false, true])
        await expect(button(answer[undone]!, 'Acknowledge'), 'its Acknowledge is back').toBeVisible()
        await framesDrawn(page, 20)
        await shot(page, at(page, 'org-threads').first(), `undo-${where}-${width}-${undone}-undone`)
        await expect(button(gate, 'Acknowledge')).toHaveCount(1)
        await expect(button(gate, 'Undo'), 'the other keeps its own').toHaveCount(1)
        await expect(button(answer[1 - undone]!, 'Undo')).toBeVisible()
        expect(Math.abs((await gate.boundingBox())!.height - tall), 'as tall as it was').toBeLessThan(2)
        await button(answer[1 - undone]!, 'Undo').click()
        await expect.poll(() => read(request, id)).toEqual([false, false])
        await expect(button(gate, 'Acknowledge')).toHaveCount(2)
        await expect(button(gate, 'Undo')).toHaveCount(0)
      })
    }
  }
}

for (const width of WIDTHS) {
  test(`${width}: Hide all pressed the moment its key is there, his Acknowledge still on its way: it is a line at once, whole again if that is refused`, async ({ page, request }) => {
    const id = ID(KIND.clear, width)
    await open(page, width)
    const butt = ofThread(page, id)
    await butt.scrollIntoViewIfNeeded()
    for (const refused of [true, false]) {
      let answer = () => {}
      const held = new Promise<void>((r) => { answer = r })
      const hold = async (route: Route) => { if (route.request().method() !== 'PATCH') return route.fallback(); await held; return refused ? route.fulfill({ status: 500, json: { error: 'not now' } }) : route.continue() }
      await page.route(`**/threads/${id}*`, hold)
      await button(butt, 'Acknowledge').click()
      await butt.getByTestId('thread-ack-stay-clear').click()
      await expect(butt, 'hidden at his press').toHaveClass(/is-line/)
      answer()
      if (refused) {
        await expect(butt, 'the server did not take it: it is his to read, as it stood').not.toHaveClass(/is-line/, { timeout: 30_000 })
        await expect(button(butt, 'Acknowledge')).toBeVisible()
      } else {
        await expect.poll(() => read(request, id), { timeout: 30_000 }).toEqual([true])
        await framesDrawn(page, 20)
        await expect(butt, 'and it stays the line').toHaveClass(/is-line/)
      }
      await page.unroute(`**/threads/${id}*`, hold)
    }
    await expect(page.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
  })

  test(`${width}: he picks, and an answer comes: his Hide all is still there, and clears the decision alone`, async ({ page, request }) => {
    await nodeSays(request, look!.lead, ID(KIND.pick, width), { reply: 'The van is free on two days. My pick is Monday.', state: 'needs', ask: VAN, options: [{ id: 'o1', label: 'On Monday', recommended: true }, { id: 'o2', label: 'On Friday' }], user_kind: 'user_own', user_kind_why: 'It is his order.' })
    await open(page, width)
    const order = ofThread(page, ID(KIND.pick, width))
    const asks = order.and(page.locator('[data-kind="decision"]'))
    await asks.scrollIntoViewIfNeeded()
    const foot = asks.locator('.org-thread-box.is-decision > .org-thread-entry-meta')
    await expect(foot.locator('.org-conversation-status'), 'it says it needs him').toBeVisible()
    await expect(foot.locator('.org-conversation-status')).toContainText('Needs you')
    await expect(foot.locator('.org-thread-entry-by'), 'and when it asked').toBeVisible()
    await shot(page, at(page, 'org-threads').first(), `pick-${width}-asks`)
    await asks.getByRole('button', { name: /On Monday/ }).first().click()
    await expect(asks).toHaveClass(/is-greyed/)
    const clear = asks.getByTestId('thread-ack-stay-clear')
    await expect(clear).toBeVisible()
    await pointerAway(page)
    const said = 'The van is booked for Monday at nine.'
    const moved = await heldThrough(page, asks, async () => {
      await nodeSays(request, look!.lead, ID(KIND.pick, width), { reply: said, state: 'answered' })
      await expect(order.filter({ hasText: said })).toHaveCount(1, { timeout: 30_000 })
    })
    await shot(page, at(page, 'org-threads').first(), `pick-${width}-news`)
    await expect(clear, 'as long as it is grey').toBeVisible()
    expect(moved, 'the one he pressed on stays where it is').toBeLessThan(1.5)
    // The decision and what came after it are one Request, so one item: the decision is the line in it, and what he has not read stands.
    const news = order.filter({ hasText: said })
    expect(await news.getAttribute('data-group')).toBe(await asks.getAttribute('data-group'))
    await clear.click()
    await expect(news.getByTestId('org-answer-option')).toHaveCount(0)
    // The line says no more than that he is through with it; his choice is said where the decision stands, once he opens it.
    const through = news.getByTestId('org-request-read')
    await expect(through).toHaveText('Acknowledged')
    await expect(news).not.toHaveClass(/is-line/)
    await expect(page.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
    await expect(news.getByTestId('thread-time-unread')).toBeVisible()
    await expect(button(news, 'Acknowledge').first()).toBeVisible()
    await through.click()
    await expect(news.locator('[data-chosen="true"]').filter({ visible: true })).toContainText('On Monday')
  })

  test(`${width}: List and back to Time orders anew: the answer that came meanwhile is on top, in his view`, async ({ page, request }) => {
    await open(page, width)
    const first = items(page).first()
    const was = (await first.getAttribute('data-thread-id'))!
    await setScroll(page, 1_500)
    await at(page, 'org-threads-view-list').click()
    const said = `The heap is turned ${width}.`, heap = ofThread(page, ID(KIND.old, width))
    await nodeSays(request, look!.lead, ID(KIND.old, width), { reply: said, state: 'answered' })
    await expect(at(page, 'org-threads').getByText(said).first()).toBeAttached({ timeout: 30_000 })
    await at(page, 'org-threads-view-time').click()
    await expect(first).toHaveAttribute('data-thread-id', ID(KIND.old, width))
    expect(was).not.toBe(ID(KIND.old, width))
    await expect(heap.getByTestId('thread-time-unread')).toBeInViewport()
    await expect(heap.getByText(said)).toHaveCount(1)
    // Away by another way, and in again: the same.
    await at(page, 'org-threads-time-thread').click()
    await at(page, 'org-threads-time-conversation').click()
    await expect(first).toHaveAttribute('data-thread-id', ID(KIND.old, width))
    await expect(heap.getByTestId('thread-time-unread')).toBeInViewport()
  })

  test(`${width}: an answer makes an item taller: the one he is on stays where it is on the screen`, async ({ page, request }) => {
    await open(page, width)
    const up = ofThread(page, ID(KIND.up, width)), low = ofThread(page, ID(KIND.low, width)), up2 = ofThread(page, ID(KIND.up2, width)), low2 = ofThread(page, ID(KIND.low2, width))
    const grows = async (id: string, el: Locator, words: string) => { const tall = (await el.boundingBox())!.height; await nodeSays(request, look!.lead, id, { reply: words, state: 'answered' }); await expect(el.getByText(words)).toHaveCount(1, { timeout: 30_000 }); await expect.poll(async () => (await el.boundingBox())!.height - tall, { message: 'taller' }).toBeGreaterThan(30) }
    // The one he pressed on last, with the pointer gone from the list (a phone has none).
    await up.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await scroller(page).evaluate((el) => { el.scrollTop -= 150 })
    await framesDrawn(page, 10)
    await button(low, 'Acknowledge').click()
    await expect(low).toHaveClass(/is-greyed/)
    await pointerAway(page)
    expect(await heldThrough(page, low, () => grows(ID(KIND.up, width), up, 'The poles are in, all twelve of them.')), 'the item he last pressed on').toBeLessThan(1.5)
    // What he points at now, whatever he pressed before.
    await low2.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await framesDrawn(page, 10)
    await low2.getByText(SAID.trim()).first().hover()
    expect(await heldThrough(page, low2, () => grows(ID(KIND.up2, width), up2, 'The edging is laid along the whole path.')), 'the item under his pointer').toBeLessThan(1.5)
    // Neither: the first item that is whole in his view, one cut by the top growing up out of sight.
    await page.mouse.wheel(0, 40)
    await pointerAway(page)
    await up2.evaluate((el) => { const box = el.closest('.org-rail-body') ?? document.scrollingElement!; box.scrollTop += el.getBoundingClientRect().bottom - (box.querySelector('[data-thread-list-bar]')!.getBoundingClientRect().bottom + 50) })
    await framesDrawn(page, 10)
    expect(await heldThrough(page, low2, () => grows(ID(KIND.up2, width), up2, 'Two stones were cut to fit the bend.')), 'the first whole one').toBeLessThan(1.5)
  })
}

test('2504: By thread and By conversation stand in the line of List, Tree and Time', async ({ page }) => {
  await open(page, 2504)
  // The pane drawn wide, as beside a chat he reads the threads by.
  const grip = (await page.getByTestId('org-rail-handle').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, 700)
  await page.mouse.down()
  await page.mouse.move(grip.x - 700, 700, { steps: 8 })
  await page.mouse.up()
  await framesDrawn(page, 8)
  const middle = async (id: string) => { const b = (await at(page, id).boundingBox())!; return b.y + b.height / 2 }
  const bar = at(page, 'org-threads').locator('[data-thread-list-bar]').first()
  console.log(`MEASURE bar ${(await bar.boundingBox())!.width} px wide, ${(await bar.boundingBox())!.height} px tall`)
  expect((await bar.boundingBox())!.width).toBeGreaterThan(960)
  await shot(page, at(page, 'org-threads').first(), 'bar-2504')
  expect(Math.abs(await middle('org-threads-time-conversation') - await middle('org-threads-view-time'))).toBeLessThan(3)
})
