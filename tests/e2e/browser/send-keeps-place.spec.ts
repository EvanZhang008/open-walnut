/**
 * A send keeps the place he reads (experiment chat_send_keeps_place, web/src/utils/send-keeps-place.ts).
 *
 * 2026-12-15, the user: "walnut shouldn't auto go to bottom if user is reply not at bottom, most of
 * the time I want to discuss at a point, and then I send message it directly go to bottom". Every
 * send from the composer took the chat to its newest message (SessionChatHistory, Path A-0),
 * wherever he was reading.
 *
 * Here, the real composer on a long chat (composer-send-harness.ts, made-up rows), with the reader's
 * own wheel and keys:
 *  - reading earlier, a send leaves the row he reads where it is, again on the next send, also with
 *    a draft tall enough to grow the composer, and the arrow then takes him to what he sent;
 *  - at the end, a send still shows what he sent;
 *  - with every experiment on (the chat runs on under a glass composer), the same;
 *  - off, a send goes to the end as before.
 */
import { expect, type Page } from '@playwright/test'
import { test } from './fixture-lease'
import { open } from './composer-send-harness'
import { pinPageFlags } from './page-flags'

const TURNS = 30
const READY = `Answer ${TURNS - 1} ends here.`

/** A chat of made-up turns, each answer about a screen tall. */
function chat(): unknown[] {
  const rows: unknown[] = []
  const t0 = Date.parse('2026-11-01T00:00:00.000Z')
  for (let i = 0; i < TURNS; i++) {
    rows.push({ role: 'user', text: `Question ${i}: what does part ${i} of the storage notes say?`, timestamp: new Date(t0 + i * 2000).toISOString(), msgId: `u-${i}` })
    rows.push({
      role: 'assistant', msgId: `a-${i}`, timestamp: new Date(t0 + i * 2000 + 1000).toISOString(),
      text: [...Array.from({ length: 14 }, (_, k) => `Line ${k + 1} of answer ${i}: the reader keeps its place in the list while the writer flushes once per batch.`), `Answer ${i} ends here.`].join('\n\n'),
    })
  }
  return rows
}

interface Place { id: string; top: number; fromBottom: number; scrollTop: number }

/** The first message row reaching below the chat box's top edge, how far below it, and how far the box is from its end. */
async function placeOf(page: Page): Promise<Place> {
  return page.locator('.session-history').first().evaluate((el) => {
    const box = el.getBoundingClientRect()
    const fromBottom = Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
    const scrollTop = Math.round(el.scrollTop)
    for (const row of Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))) {
      const r = row.getBoundingClientRect()
      if (r.bottom > box.top + 1) return { id: row.dataset.messageId ?? '', top: Math.round(r.top - box.top), fromBottom, scrollTop }
    }
    return { id: '', top: 0, fromBottom, scrollTop }
  })
}

/**
 * The place once the chat stopped moving: the same for a full second. A wheel step can land late
 * on a loaded machine (2026-12-16, WebKit at load 130: the last 600 px step landed after two equal
 * reads 150 ms apart, and read as the chat moving after the send).
 */
async function settled(page: Page): Promise<Place> {
  let prev = await placeOf(page)
  let same = 0
  for (let i = 0; i < 60 && same < 5; i++) {
    await page.waitForTimeout(200)
    const now = await placeOf(page)
    same = now.id === prev.id && now.top === prev.top && now.fromBottom === prev.fromBottom ? same + 1 : 0
    prev = now
  }
  return prev
}

/** The reader's own wheel over the chat. */
async function wheel(page: Page, dy: number): Promise<void> {
  const box = (await page.locator('.session-history').first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let left = dy; Math.abs(left) > 0;) {
    const step = Math.max(-600, Math.min(600, left))
    await page.mouse.wheel(0, step)
    left -= step
    await page.waitForTimeout(90)
  }
}

const composer = (page: Page) => page.locator('textarea.chat-input-textarea').first()
const bubble = (page: Page, words: string) => page.locator('.session-history [data-queue-id]', { hasText: words })

/** Types `words` in the composer and sends with Enter, as he does; resolves once the send left the page. */
async function send(page: Page, sent: () => Promise<unknown[]>, words: string): Promise<void> {
  const before = (await sent()).length
  await composer(page).click()
  await composer(page).fill(words)
  await composer(page).press('Enter')
  await expect.poll(async () => (await sent()).length).toBe(before + 1)
  await expect(bubble(page, words.split('\n')[0]!)).toHaveCount(1)
}

function expectSamePlace(after: Place, before: Place, what: string): void {
  expect(after.id, `${what}: the same message at the top of the chat (the box moved ${after.scrollTop - before.scrollTop} px, its end ${after.fromBottom - before.fromBottom} px)`).toBe(before.id)
  expect(Math.abs(after.top - before.top), `${what}: at the same height (${after.top} vs ${before.top})`).toBeLessThanOrEqual(4)
  expect(after.fromBottom, `${what}: not taken to the end`).toBeGreaterThan(600)
}

async function openChat(page: Page, flags: Record<string, boolean>): Promise<() => Promise<unknown[]>> {
  await pinPageFlags(page, flags)
  const h = await open(page, chat(), READY)
  await page.addStyleTag({ content: '.notification-toaster { display: none !important; }' })
  await expect.poll(async () => (await placeOf(page)).fromBottom, { timeout: 15_000 }).toBeLessThan(40)
  await page.waitForTimeout(800)
  return h.sent
}

/** Reading earlier in the chat: sends stay, the arrow goes to what he sent, and from the end a send follows again. */
async function walk(page: Page, sent: () => Promise<unknown[]>): Promise<void> {
  await wheel(page, -2400)
  const reading = await settled(page)
  expect(reading.fromBottom, 'he reads earlier in the chat').toBeGreaterThan(1500)

  await send(page, sent, 'About this point, one thing')
  await page.waitForTimeout(1500)
  expectSamePlace(await settled(page), reading, 'a send while reading earlier')
  await expect(bubble(page, 'About this point, one thing')).not.toBeInViewport()

  // Again, with words tall enough to grow the composer: its box shrinks the chat's room as he types.
  await send(page, sent, ['And a second thing,', 'on a line of its own,', 'and another,', 'and one more.'].join('\n'))
  await page.waitForTimeout(1500)
  const second = await settled(page)
  expect(second.id, 'the next send: the same message at the top').toBe(reading.id)
  expect(second.fromBottom, 'the next send: not taken to the end').toBeGreaterThan(600)

  // His own way down: the arrow, to what he sent.
  const arrow = page.locator('.scroll-to-bottom-btn').first()
  await expect(arrow).toHaveClass(/visible/)
  await arrow.click()
  await expect.poll(async () => (await placeOf(page)).fromBottom).toBeLessThan(40)
  await expect(bubble(page, 'And a second thing,')).toBeInViewport()

  // At the end, a send shows what he sent, as before.
  await send(page, sent, 'From the end of the chat')
  await page.waitForTimeout(1200)
  expect((await settled(page)).fromBottom, 'a send at the end follows it').toBeLessThan(40)
  await expect(bubble(page, 'From the end of the chat')).toBeInViewport()
}

test.describe('a send keeps the place he reads (chat_send_keeps_place)', () => {
  test.setTimeout(180_000)

  test('on: a send while reading earlier leaves the chat there; at the end it follows', async ({ page }) => {
    const sent = await openChat(page, { chat_send_keeps_place: true })
    await walk(page, sent)
  })

  test('on, with every experiment on: the same under the glass composer', async ({ page }) => {
    const sent = await openChat(page, { every_experiment: true })
    await walk(page, sent)
  })

  test('on: a few lines up from the end, where his words land just under what he sees, the send follows', async ({ page }) => {
    const sent = await openChat(page, { chat_send_keeps_place: true })
    // A wheel up turns following off at once (SessionChatHistory onWheel: readerLeaves), and 40 px up
    // is no return to the end, so this send is decided by where his words land, not by following.
    await wheel(page, -40)
    await send(page, sent, 'Still at the end, really')
    await page.waitForTimeout(1200)
    expect((await settled(page)).fromBottom, 'the send follows the end').toBeLessThan(40)
    await expect(bubble(page, 'Still at the end, really')).toBeInViewport()
  })

  test('off: a send from earlier in the chat goes to the end, as before', async ({ page }) => {
    const sent = await openChat(page, { chat_send_keeps_place: false, every_experiment: false })
    await wheel(page, -2400)
    expect((await settled(page)).fromBottom).toBeGreaterThan(1500)
    await send(page, sent, 'From up here, the old way')
    await expect.poll(async () => (await placeOf(page)).fromBottom, { timeout: 10_000 }).toBeLessThan(40)
    await expect(bubble(page, 'From up here, the old way')).toBeInViewport()
  })
})
