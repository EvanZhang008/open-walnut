/**
 * A card in the chat he is through with (threads_light_card) becomes one row a minute after his press, and never in front of his eyes:
 *
 *  1. In sight after the minute it stands as his press left it. It folds as he scrolls past it, and the scroll moves what he reads
 *     by what he scrolled and no more.
 *  2. Out of sight when the minute ends, above what he reads or under it, it folds there, and nothing on his screen moves on any frame.
 *  3. Scrolled back to, it is one row.
 *
 * Made-up only. The minute is the page's own clock.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { card, his, leadWith, openChat, plain, type ChatRow, type Lead } from './light-chat-page'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { readsPaint, type PaintReader } from './painted-frames'
import { framesDrawn } from './thread-close-motion-helpers'

const WIDTHS = [1568, 390] as const, PROJECT = `Folds away ${Date.now().toString(36)}${process.pid.toString(36)}`
type Width = (typeof WIDTHS)[number]
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString(), MINUTE = 61_000
const JOBS = ['Fix the garden gate', 'Plant the tulips', 'Mend the fence'] as const
const answer = (k: number) => [`The part for job ${k + 1} is here.`, '', '- It fits the old screws.', '- It takes an hour.', '- It wants two people.', '', 'Saturday is dry, so that is the day for it.'].join('\n')
const id = (kind: string, w: Width, n: number) => `${kind}-0f6c${w === 390 ? 2 : 1}000000${n}`
const threadOf = (w: Width, k: number) => ({
  id: id('th', w, k), title: `${JOBS[k]} ${w}`, titled: true, by: 'agent', latest: 'The part is here', state: 'answered', createdAt: at(90), updatedAt: at(40 - k),
  messages: [{ id: id('tm', w, k), at: at(50 - k), text: `How is job ${k + 1}?`, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: 1, round: 'A', asks: `How job ${k + 1} goes`, asksAbout: 'Made up.', replies: [{ id: id('rp', w, k), name: 'A1', kind: 'answer', from: 'answer', placed: true, text: answer(k), at: at(40 - k), filedAt: at(40 - k) }] }],
})
const talk = (w: Width, n: number, min: number): ChatRow[] => [his(`fa${w}-u${n}`, at(min), `And what about bed ${n}?`), plain(`fa${w}-p${n}`, at(min - 0.5), `Bed ${n} is watered.\n\nIts soil is still warm, so it can wait till the weekend. The hose reaches it from the shed.${'\n\nThe soil in the next row is a little drier, and the mulch there is thin. A second layer would hold the water for longer.'.repeat(5)}`)]
const job = (w: Width, k: number): ChatRow[] => [his(`fa${w}-q${k}`, at(50 - k), `How is job ${k + 1}?`, id('th', w, k)), card(`fa${w}-a${k}`, at(40 - k), id('th', w, k), answer(k), 'state="answered" latest="The part is here"')]
// As many rows as a chat draws at once, with room over each card and under it, whichever he scrolls to.
const rowsOf = (w: Width): ChatRow[] => [...[1, 2, 3].flatMap((n) => talk(w, n, 80 - n)), ...job(w, 0), ...talk(w, 4, 48), ...job(w, 1), ...talk(w, 5, 38), ...job(w, 2), ...[6, 7].flatMap((n) => talk(w, n, 30 - n))]
let lead: Lead | undefined

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => { test.setTimeout(300_000); lead = await leadWith(request, PROJECT, WIDTHS.flatMap((w) => JOBS.map((_, k) => threadOf(w, k)))) })
test.afterAll(async ({ request }) => { await lead?.stop(request) })

const key = (l: Locator, name: string) => l.getByRole('button', { name, exact: true }).filter({ visible: true })
const top = async (l: Locator) => Math.round(((await l.boundingBox())?.y ?? Number.NaN) * 10) / 10
/** Each test acts on a job of its own: what he did to one stays. */
async function start(page: Page, w: Width, k: number) {
  await page.clock.install()
  const { cards, hist } = await openChat(page, lead!, rowsOf(w), { width: w, height: w === 390 ? 844 : 1000 }, 3)
  await expect(key(cards.nth(k), 'Acknowledge')).toBeVisible()
  await framesDrawn(page, 20)
  return { cards, hist }
}
/** He scrolls the chat by `by` px with his wheel, and it came to rest. */
async function wheel(page: Page, hist: Locator, by: number) {
  const b = (await hist.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.wheel(0, by)
  let was = Number.NaN
  await expect.poll(async () => { const now = await hist.evaluate((el) => el.scrollTop), still = now === was; was = now; return still }, { intervals: [120] }).toBe(true)
}
/** Scrolls by the wheel till `l` stands `y` px under the chat's top. */
async function bring(page: Page, hist: Locator, l: Locator, y: number) {
  await expect(async () => {
    const off = (await top(l)) - (await top(hist)) - y
    if (Math.abs(off) > 2) await wheel(page, hist, off)
    expect(Math.abs((await top(l)) - (await top(hist)) - y)).toBeLessThanOrEqual(2)
  }).toPass({ timeout: 30_000 })
}
type MiddleWindow = Window & PaintReader & { middle: { off: number; seen: number; atNow: () => number } | null }
/**
 * Where the words nearest the middle of the chat, in no card, stand, in the frames painted from here on (painted-frames.ts: a fold is laid out before
 * the chat puts his line back in that same frame, and a read in between was 371 to 393 px off now and then); its end: how far they ever were from there, or from `by` px higher.
 */
async function middle(page: Page, hist: Locator): Promise<{ moved: () => Promise<number>; offBy: (by: number) => Promise<number> }> {
  await readsPaint(page)
  const had = await hist.evaluate((el) => {
    const r = el.getBoundingClientRect(), mid = r.top + r.height / 2
    const all = [...el.querySelectorAll<HTMLElement>('p, li')].filter((p) => !p.closest('.chat-thread-card') && p.getClientRects().length && p.textContent?.trim())
    const own = all.map((p) => ({ p, d: Math.abs(p.getBoundingClientRect().top - mid) })).sort((a, b) => a.d - b.d)[0]!.p
    const row = own.closest<HTMLElement>('[data-message-id]')!.dataset.messageId!, words = own.textContent
    // Drawn again as another element, they are still those words of that row.
    const line = () => [...el.querySelectorAll<HTMLElement>(`[data-message-id="${row}"] :is(p, li)`)].find((p) => p.textContent === words)
    const w = window as unknown as MiddleWindow, far = (at?: DOMRectReadOnly | null) => (at?.top ?? 1e4) - was, was = line()!.getBoundingClientRect().top
    const mine = w.middle = { off: 0, seen: 0, atNow: () => far(line()?.getBoundingClientRect()) }
    w.onPaint(() => [line()], ([at]) => {
      if (w.middle !== mine) return false
      mine.off = Math.max(mine.off, Math.abs(far(at)))
      mine.seen++
      return undefined
    })
    return words
  })
  expect(had).toBeTruthy()
  const end = (by?: number) => page.evaluate((by) => { const w = window as unknown as MiddleWindow, m = w.middle!, o = by === undefined ? m.off : Math.abs(m.atNow() + by); w.middle = null; return Math.round(o * 10) / 10 }, by)
  const seen = () => page.evaluate(() => (window as unknown as MiddleWindow).middle!.seen)
  return { moved: async () => { const from = await seen(); await expect.poll(seen, 'frames painted').toBeGreaterThan(from + 30); return end() }, offBy: end }
}

/** The measure itself, on a box of its own that folds a row over what is read and puts it back in the same frame, as the chat does, or never does. */
for (const holds of [true, false]) test(`the measure: a fold over what he reads, ${holds ? 'put back before it is painted, is no move' : 'put back by nothing, is a move'}`, async ({ page }) => {
  await page.clock.install()
  await page.setContent(`<div id="box" style="height:400px;overflow:auto;overflow-anchor:none"><div id="card" style="height:500px"></div><div data-message-id="read"><p style="margin:0;height:900px">The bed by the shed is watered.</p></div></div>`)
  const box = page.locator('#box')
  await box.evaluate((el, holds) => {
    el.scrollTop = 450
    const card = document.getElementById('card')!
    let high = 500
    new ResizeObserver(() => { const by = card.offsetHeight - high; high += by; if (holds) el.scrollTop += by }).observe(card)
  }, holds)
  await framesDrawn(page, 3)
  const m = await middle(page, box)
  // Folds and opens at moments of its own, none of them a frame's.
  await box.evaluate(() => { const card = document.getElementById('card')!; let n = 0; const go = () => { card.style.height = n % 2 ? '500px' : '200px'; if (++n < 40) setTimeout(go, 23) }; setTimeout(go, 23) })
  await framesDrawn(page, 70)
  const off = await m.moved()
  if (holds) expect(off).toBeLessThan(1)
  else expect(off).toBe(300)
})

for (const w of WIDTHS) {
  test(`${w}: in sight it stands past the minute, and folds as he scrolls past it`, async ({ page }) => {
    const { cards, hist } = await start(page, w, 1), c = cards.nth(1)
    await bring(page, hist, c, 60)
    await key(c, 'Acknowledge').click()
    await expect(c.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    const high = (await c.boundingBox())!.height, m = await middle(page, hist)
    await page.clock.fastForward(MINUTE)
    expect(await m.moved(), 'nothing moved').toBe(0)
    await expect(c).not.toHaveAttribute('data-handled')
    expect((await c.boundingBox())!.height).toBe(high)
    // Past its foot, and no more.
    const next = await middle(page, hist), by = Math.round(60 + high + 40)
    await wheel(page, hist, by)
    await expect(c).toHaveAttribute('data-handled', 'shut')
    await framesDrawn(page, 30)
    expect(await next.offBy(by), 'what he reads moved by his scroll alone').toBeLessThanOrEqual(1)
  })

  for (const [k, way] of [[0, 'above'], [2, 'under']] as const) test(`${w}: out of sight ${way} what he reads, it folds and nothing moves`, async ({ page }) => {
    const { cards, hist } = await start(page, w, k), c = cards.nth(k)
    await bring(page, hist, c, 60)
    await key(c, 'Acknowledge').click()
    await expect(c.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    const box = (await c.boundingBox())!, pane = (await hist.boundingBox())!
    await wheel(page, hist, way === 'above' ? box.y + box.height - pane.y + 30 : -(pane.y + pane.height - box.y + 30))
    await framesDrawn(page, 20)
    await expect(c, 'its minute still runs').not.toHaveAttribute('data-handled')
    const m = await middle(page, hist)
    await page.clock.fastForward(MINUTE)
    await expect(c).toHaveAttribute('data-handled', 'shut')
    // A scroll offset is a whole number: the rows over it may be a part of a pixel off.
    expect(await m.moved(), 'the row at the middle of his screen').toBeLessThan(1)
    // Back to it: one row.
    await bring(page, hist, c, 60)
    await expect(c).toHaveText('Acknowledged')
    expect((await c.boundingBox())!.height).toBeLessThanOrEqual(32)
    await expect(c.getByTestId('chat-thread-card-words')).toHaveCount(0)
  })
}

/** A question another took the place of ended with no act of his: it says so itself, and stands till he has seen it. */
test.describe('a question that ended by itself', () => {
  const T = 'th-0f6d00000001', OLD = 'Which paint for the shed?', NEW = 'Slate blue is washable: does the shed get it?', TINS = ['Moss green', 'Slate blue'], ENDED = 'Replaced by a newer question'
  const ask = (n: number, min: number, text: string, more: object = {}) => ({ id: `rp-0f6d0000000${n}`, name: `A${n}`, kind: 'ask', from: 'ask', placed: true, text, ask: text, askId: `ak-0f6d0000000${n}`, options: TINS, at: at(min), filedAt: at(min), ...more })
  let own: Lead | undefined
  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000)
    own = await leadWith(request, `${PROJECT} asked`, [{
      id: T, title: 'Shed paint', titled: true, by: 'agent', latest: 'The paint for the door', state: 'needs', createdAt: at(90), updatedAt: at(30), ask: NEW, askId: 'ak-0f6d00000002', needsAt: at(30), options: TINS.map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [{ id: 'tm-0f6d00000001', at: at(60), text: 'Paint the shed', via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: 1, round: 'A', asks: 'Paint the shed door', asksAbout: 'Made up.', replies: [ask(1, 40, OLD, { acted: { at: at(30), how: 'legacy' } }), ask(2, 30, NEW)] }],
    }])
  })
  test.afterAll(async ({ request }) => { await own?.stop(request) })
  for (const w of WIDTHS) test(`${w}: it never says that he acknowledged it, and folds only once he has seen it`, async ({ page }) => {
    const long = (n: number) => plain(`ae-p${n}`, at(29 - n), `Bed ${n} is watered.${'\n\nThe soil in the next row is a little drier, and the mulch there is thin.'.repeat(14)}`)
    const asks = (q: string) => `state="needs" ask="${q}" options="${TINS.join('; ')}" kind="user_own" why="only he knows" latest="The paint for the door"`
    const rows = [his('ae-u1', at(60), 'Paint the shed', T), card('ae-a1', at(40), T, OLD, asks(OLD)), card('ae-a2', at(30), T, NEW, asks(NEW)), long(1), long(2)]
    const { cards, hist } = await openChat(page, own!, rows, { width: w, height: w === 390 ? 844 : 1000 }, 2), old = cards.nth(0)
    await expect(old.getByTestId('chat-thread-card-says')).toHaveText(ENDED, { timeout: 60_000 })
    await expect(old).not.toBeInViewport()
    await framesDrawn(page, 120)
    await expect(old, 'not seen yet').not.toHaveAttribute('data-handled')
    await bring(page, hist, old, 60)
    await framesDrawn(page, 20)
    await expect(old).not.toContainText('Acknowledged')
    if (process.env.LOOK_SHOTS) await old.screenshot({ path: `${process.env.LOOK_SHOTS}/ended-${w}.png` })
    await wheel(page, hist, 3_000)
    await expect(old).toHaveAttribute('data-handled', 'shut')
    await expect(old).toHaveText(ENDED)
  })
})

test.describe('under a finger', () => {
  test.use({ hasTouch: true, isMobile: true })
  // Its own: the tests before it acknowledged the others' answers.
  let own: Lead | undefined
  test.beforeAll(async ({ request }) => { test.setTimeout(300_000); own = await leadWith(request, `${PROJECT} finger`, JOBS.map((_, k) => threadOf(390, k))) })
  test.afterAll(async ({ request }) => { await own?.stop(request) })
  test('a press on the answer brings its menu, and one more takes it away', async ({ page }) => {
    const { cards } = await openChat(page, own!, rowsOf(390), { width: 390, height: 844 }, 3), c = cards.nth(2)
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
    await expect(key(c, 'Acknowledge')).toBeVisible()
    await c.scrollIntoViewIfNeeded()
    const menu = c.locator('.chat-lighter-answer .org-thread-box-menu > button'), words = c.getByTestId('chat-thread-card-words').getByText('It takes an hour.')
    await expect(menu).toHaveCSS('opacity', '0')
    // The press itself: this page was laid out wide first, so a finger's own place on it is another one.
    await words.dispatchEvent('click')
    await expect(menu).toHaveCSS('opacity', '1')
    await words.dispatchEvent('click')
    await expect(menu).toHaveCSS('opacity', '0')
  })
})
