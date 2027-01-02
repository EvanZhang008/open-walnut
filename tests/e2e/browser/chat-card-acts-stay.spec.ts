/**
 * What he does on a card in the chat stays where he did it, and nothing lies over the keys he does it with:
 *  - his Reply on the earlier of two parts one turn said stands under that part's card after a reload, "Replied", and never under
 *    the later one, whose answer he has not read (2026-12-26: after a reload his words stood under no card, and the card he had
 *    replied on asked for him again);
 *  - the chat's round arrow steps aside while it would lie over a key of a card (2026-12-26: at a phone's width it lay over Reply
 *    and Undo, and a tap there took the chat to its end), and is back over the words.
 *  - the option he picks on a card that asks: the card says what he chose, asks no more and has its question over the options, once, at
 *    his press and after a reload alike, and his press moves nothing (2026-12-26: the line that asked stayed at its head, and after a
 *    reload it said "WIP" and "Replied"). Its words stand whole: that they hold the question too takes it from neither place.
 *  - his Acknowledge on the second of three unread cards of one thread: that card is grey and says so at his press and after a
 *    reload, the two beside it still ask him, each with its key (2026-12-26: it was bright again, with its key). Taken back on the
 *    Threads page, it asks him again here too (2026-12-26: it stayed grey while the server said unread).
 *  - what he writes on an older card stands on that card from his press on, whole, and after a reload alike; on the newest card,
 *    the chat's own row right under it says it once (2026-12-26: the older card said only "Replied", his sentence at the chat's far end).
 * A real mock session writes every reply. Invented garden data.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { asksHim, cardHeight, choseOn, LIGHT_RUN, throughWord, wholeAgain, withTime } from './card-look-run'
import { chatsOf, keepsHisLines } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const NEWS = ['First: the parts came this morning.', 'Second: two of the parts are the wrong size.']
const HIS = 'which crate are they in'
const made: string[] = []
const chatOf = chatsOf(STAMP, made)
let release: RestoreServerFlags | null = null

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

/** Where the arrow is against the keys of the chat's cards, two frames after the last move: over one (`aside`: stepped aside; `covers`: a press there is the arrow's), `clear` of them all, or not shown. */
const arrowNow = (page: Page) => page.evaluate(async () => {
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
  const arrow = document.querySelector<HTMLElement>('.session-history .scroll-to-bottom-btn.visible')
  if (!arrow) return 'none'
  const a = arrow.getBoundingClientRect()
  for (const key of document.querySelectorAll('.session-history [data-testid="chat-thread-card"] :is(button, textarea)')) {
    const r = key.getBoundingClientRect()
    const x = [Math.max(a.left, r.left), Math.min(a.right, r.right)] as const, y = [Math.max(a.top, r.top), Math.min(a.bottom, r.bottom)] as const
    if (x[0] >= x[1] || y[0] >= y[1]) continue
    return arrow.contains(document.elementFromPoint((x[0] + x[1]) / 2, (y[0] + y[1]) / 2)) ? `covers ${key.textContent}` : 'aside'
  }
  return 'clear'
})

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: his Reply on an earlier part stays under it, and the arrow covers no key`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Crate ${width}`, NEWS, true)
  await page.setViewportSize({ width, height })
  // Read again from the store, as every row he comes back to is.
  await page.reload()
  const [first, last] = [c.card(NEWS[0]!), c.card(NEWS[1]!)]
  await expect(first).toBeVisible({ timeout: 60_000 })
  await expect(last).toBeVisible()
  const key = first.getByTestId('chat-thread-card-reply')
  await key.scrollIntoViewIfNeeded()
  await key.click()
  await first.locator('textarea:visible').first().fill(HIS)
  await page.keyboard.press('Enter')
  const hisOn = (c: Locator) => c.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')
  await expect(first).toContainText(throughWord('Replied'))
  await expect(hisOn(first), 'his sentence is on it at his press').toHaveText([withTime(HIS)])
  await expect.poll(async () => (await c.thread()).messages.some((m) => m.text === HIS), { message: 'filed on this thread' }).toBe(true)
  expect(await c.unread(), 'the answer goes on below that card: it is still his to read').toHaveLength(1)
  await page.screenshot({ path: info.outputPath(`${width}-1-sent.png`) })

  await page.reload()
  await wholeAgain(first)
  await expect(first, 'after a reload, under the card he replied on').toContainText(throughWord('Replied'), { timeout: 60_000 })
  await expect(hisOn(first)).toHaveText([withTime(HIS)])
  // Never on the later one.
  await asksHim(last, true)
  await expect(last).not.toContainText(/Replied|Acknowledged/)
  await first.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-2-reload.png`) })

  // Up from the end a little at a time, so every key of a card passes under the arrow's place.
  await page.setViewportSize({ width, height: 560 })
  const box = (await c.panel.locator('.session-history').boundingBox())!
  await page.mouse.move(box.x + 12, box.y + box.height / 2)
  await page.mouse.wheel(0, 10_000)
  const seen: string[] = []
  for (let i = 0; i < 45; i++) {
    await page.mouse.wheel(0, -16)
    const now = await arrowNow(page)
    if (now === 'aside' && !seen.includes('aside')) await page.screenshot({ path: info.outputPath(`${width}-3-aside.png`) })
    seen.push(now)
  }
  expect(seen.filter((x) => x.startsWith('covers'))).toEqual([])
  expect(seen, 'shown where no key is').toContain('clear')
  if (width === 390) expect(seen, 'a key did pass under it').toContain('aside')
})

const THREE = ['The first of the parts came this morning.', 'Two of the parts are the wrong size.', 'The right ones come on Tuesday.'] as const

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: the second of three cards he acknowledges stays so after a reload, and the other two still ask him`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Three ${width}`, THREE)
  await page.setViewportSize({ width, height })
  // Read again from the store, as every row he comes back to is.
  await page.reload()
  const cards = THREE.map((words) => c.card(words)), keyOf = (i: number) => cards[i]!.getByTestId('chat-thread-card-ack')
  const settled = async (when: string) => {
    await expect(cards[1]!, when).toContainText('Acknowledged')
    // It asks no more: what is kept for its room alone is not said.
    await asksHim(cards[1]!, false)
    await expect(cards[1]!, `${when}: grey`).toHaveAttribute('data-ack-stay-box', '')
    for (const i of [0, 2]) {
      await expect(keyOf(i), `${when}: card ${i + 1} keeps its key`).toBeVisible()
      await expect(cards[i]!, `${when}: card ${i + 1} is his still`).not.toContainText('Acknowledged')
    }
  }
  const tall = () => Promise.all(cards.map(cardHeight))
  for (const i of [0, 1, 2]) await expect(keyOf(i)).toBeVisible({ timeout: 60_000 })
  await keyOf(1).scrollIntoViewIfNeeded()
  const topNow = () => cards[1]!.evaluate((e) => Math.round(e.getBoundingClientRect().top))
  const before = await tall(), top = await topNow()
  await keyOf(1).click()
  await settled('at his press')
  await expect.poll(async () => (await c.unread()).length, { message: 'stored: that one alone is read' }).toBe(2)
  expect(await topNow(), 'his press leaves the card where it was').toBe(top)
  // At 390 its Undo went to a second row, 21 px, and the chat, at its end, moved up by that (2026-12-26: chat-thread-card-foot.tsx FootRoom).
  expect(await tall(), 'nor makes it, or a card beside it, taller or shorter').toEqual(before)
  await page.screenshot({ path: info.outputPath(`${width}-8-second-pressed.png`) })

  await page.reload()
  await wholeAgain(cards[1]!)
  await expect(keyOf(2)).toBeVisible({ timeout: 30_000 })
  await settled('after a reload')
  expect(await tall(), 'after a reload each card is as tall as before').toEqual(before)
  await cards[1]!.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-9-second-reload.png`) })

  await c.takeBack()
  await expect.poll(async () => (await c.unread()).length, { message: 'stored: unread again' }).toBe(3)
  await page.reload()
  for (const i of [0, 1, 2]) await expect(keyOf(i), `taken back on the Threads page: card ${i + 1} asks him`).toBeVisible({ timeout: 60_000 })
  await expect(cards[1]!).not.toContainText('Acknowledged')
})

const ON_FIRST = ['Which crate are they in, the green one by the gate or the one behind the shed?', 'And who signed for them?'] as const, ON_LAST = 'Is Tuesday sure?'

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: what he writes on an older card stands on it from his press on, and on the newest only in the chat's row under it`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Older ${width}`, THREE)
  await page.setViewportSize({ width, height })
  await page.reload()
  const cards = THREE.map((words) => c.card(words)), [first, , last] = cards as [typeof cards[0], typeof cards[0], typeof cards[0]]
  await expect(last.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 60_000 })
  const hisOn = (i: number) => cards[i]!.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')
  const rowsOf = (words: string) => c.panel.locator('.session-history .session-msg-user:not(.org-thread-bubble)').filter({ hasText: words, visible: true })
  const answered = (words: string) => expect(c.panel.locator('.session-history .session-msg-assistant').filter({ hasText: `processed your message: ${words}` }).first()).toBeAttached({ timeout: 60_000 })
  const send = async (i: number, words: string) => {
    // In the middle, the first time and again: at a phone's width the microphone's reach was there, and a tap to write took him to dictation.
    await cards[i]!.getByTestId('chat-thread-card-reply').click()
    const field = cards[i]!.locator('textarea:visible').first()
    await expect(field).toBeFocused()
    await field.fill(words)
    // The microphone gives the words its room where the row has no more: beside the send key alone, they are in sight.
    expect(await field.evaluate((e) => { const s = getComputedStyle(e); return e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) }), 'room for his words').toBeGreaterThan(30)
    await page.keyboard.press('Enter')
  }
  await first.getByTestId('chat-thread-card-reply').scrollIntoViewIfNeeded()
  for (const [i, words] of ON_FIRST.entries()) {
    await send(0, words)
    // From the first frame that shows his words to the answer: how tall the card is and how far under it the next one starts. (A chat
    // near its end follows what is written there, so the card's place on the screen is the chat's own, as before.)
    await expect(hisOn(0), 'on the card at his press').toHaveText(ON_FIRST.slice(0, i + 1).map(withTime))
    await page.evaluate(() => {
      const w = window as unknown as { __places: Set<string>; __watch: number }
      w.__places = new Set(); const run = w.__watch = (w.__watch ?? 0) + 1
      const look = () => {
        const two = [...document.querySelectorAll('.session-history [data-testid="chat-thread-card"]')].slice(0, 2)
        const [a, b] = two.map((e) => e.getBoundingClientRect())
        if (a && b) w.__places.add(`${Math.round(a.height)} tall, the next ${Math.round(b.top - a.top)} below its top`)
        if (w.__watch === run) requestAnimationFrame(look)
      }
      look()
    })
    if (i === 0) await page.screenshot({ path: info.outputPath(`${width}-10-older-pressed.png`) })
    await answered(words)
    expect(await page.evaluate(() => [...(window as unknown as { __places: Set<string> }).__places]), 'the card keeps its size and the next one its place').toHaveLength(1)
  }
  await last.getByTestId('chat-thread-card-reply').scrollIntoViewIfNeeded()
  await send(2, ON_LAST)
  await expect(last).toContainText(throughWord('Replied'))
  await answered(ON_LAST)
  const asWritten = async (when: string) => {
    await expect(hisOn(0), `${when}: both on the older card, whole`).toHaveText(ON_FIRST.map(withTime))
    // The lighter card is the place of all he wrote on it, the newest too.
    await expect(rowsOf(ON_LAST), `${when}: the newest one's in the chat's row under it`).toHaveCount(LIGHT_RUN ? 0 : 1)
    await expect(hisOn(2), `${when}: and not on that card too`).toHaveCount(LIGHT_RUN ? 1 : 0)
    await expect(hisOn(1), `${when}: none on the card between`).toHaveCount(0)
    return Promise.all(cards.map(cardHeight))
  }
  const before = await asWritten('before a reload')

  await keepsHisLines(page, (await first.getAttribute('data-thread-id'))!, [...ON_FIRST, ON_LAST])
  await page.reload()
  await wholeAgain(first)
  await wholeAgain(last)
  await expect(first).toContainText(throughWord('Replied'), { timeout: 60_000 })
  await expect(rowsOf(ON_FIRST[0]), 'the chat kept his line').toHaveCount(LIGHT_RUN ? 0 : 1)
  expect(await asWritten('after a reload'), 'each card as tall as before').toEqual(before)
  await first.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-11-older-reload.png`) })
  await last.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-12-newest-reload.png`) })

  // Opened again, its threads read once he stands at the chat's end and that card is out of his sight: what they say he is through
  // with folds then (chat-card-late-threads.spec.ts). His Reply read that card, and it went in with his words, or not, by whether he
  // saw it at the moment the threads came (2026-12-26: now and then after a reload, under "Sent 1 message").
  let come: () => void = () => {}
  const atEnd = new Promise<void>((done) => { come = done })
  const reads = /\/api\/v1\/tasks\/[^/]+\/threads\?/
  await page.route(reads, async (r) => { await atEnd; await r.continue().catch(() => {}) })
  await page.reload()
  await expect(first, 'drawn before its thread is read').toBeAttached({ timeout: 60_000 })
  const hist = c.panel.locator('.session-history')
  await expect.poll(async () => { await hist.hover(); await page.mouse.wheel(0, 10_000); return hist.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop) }, { timeout: 20_000 }).toBeLessThanOrEqual(2)
  await expect(first, 'out of his sight').not.toBeInViewport()
  const read = page.waitForResponse((r) => reads.test(r.url()))
  come()
  await (await read).finished()
  // Its threads are read.
  await asksHim(cards[1]!, true)
  await wholeAgain(first)
  await wholeAgain(last)
  await expect(first, 'his words are on it still').toContainText(throughWord('Replied'), { timeout: 20_000 })
  expect(await asWritten('its threads read last'), 'each card as tall as before').toEqual(before)
  await first.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-13-older-threads-late.png`) })
})

const QUESTION = 'Which day do we plant the bulbs?', LINE = 'Pick a planting day'
const PICK = '15 November'

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: the option he picks is said on the card, which asks no more, at his press and after a reload`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Bulbs ${width}`, ['The bulbs came this morning.'])
  // Read before the question comes: an answer still his to read keeps the head on "Needs you", whatever he chose.
  const news = c.card('The bulbs came')
  await news.getByTestId('chat-thread-card-ack').click()
  await expect(news).toContainText('Acknowledged')
  await c.tell(['<walnut-card open="{it}"/>', `${QUESTION} The soil is ready on both. Once you pick, I plant them that morning.`,
    `<walnut-card thread="{it}" state="needs" ask="${QUESTION}" options="1 November; ${PICK}" kind="user_own" why="only you know your free days" latest="${LINE}"/>`], 9)
  const card = c.card('Once you pick'), options = card.getByTestId('org-answer-option').filter({ visible: true })
  await expect(options).toHaveCount(2, { timeout: 90_000 })
  await page.setViewportSize({ width, height })
  // The words he can see of the card: what is kept for its room alone is not said.
  const said = () => card.evaluate((e) => (e as HTMLElement).innerText)
  const times = (text: string, of: string) => text.split(of).length - 1
  const box = () => card.evaluate((e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height) } })
  const over = card.locator('.org-thread-decision-question, .org-thread-decided-question').filter({ visible: true })
  const asked = async (when: string) => {
    await expect(over, `${when}: the question over its options, once`).toHaveText([QUESTION])
    expect(times(await said(), QUESTION), `${when}: there and in the words of its message, nowhere else`).toBe(2)
  }
  await asked('while it waits')
  await options.nth(1).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-4-asks.png`) })
  const before = await box()
  await options.nth(1).click()
  await choseOn(card, PICK)
  const settled = async (when: string) => {
    await choseOn(card, PICK)
    await expect(options, `${when}: its choices stand`).toHaveCount(2)
    const now = await said()
    await asked(when)
    expect(now, `${when}: its head asks no more`).not.toContain(LINE)
    expect(now, when).not.toMatch(/Needs you|WIP|Replied/)
  }
  await settled('at his press')
  expect((await box()).height, 'his press changes no height').toBe(before.height)
  await page.screenshot({ path: info.outputPath(`${width}-5-chose.png`) })

  await page.reload()
  await wholeAgain(card)
  await settled('after a reload')
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-6-reload.png`) })
  // The thread's own page, by the card's title: the same choice there.
  await card.getByTestId('chat-thread-card-title').click()
  const there = page.locator('.org-thread').filter({ hasText: PICK }).filter({ visible: true }).first()
  await expect(there).toContainText(`Chose ${PICK}`)
  await page.screenshot({ path: info.outputPath(`${width}-7-thread.png`) })
})
