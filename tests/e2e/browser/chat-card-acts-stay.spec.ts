/**
 * What he does on a card in the chat stays where he did it, and nothing lies over the keys he does it with:
 *  - his Reply on the earlier of two parts one turn said stands under that part's card after a reload, "Replied", and never under
 *    the later one, whose answer he has not read (2026-12-26: after a reload his words stood under no card, and the card he had
 *    replied on asked for him again);
 *  - the chat's round arrow steps aside while it would lie over a key of a card (2026-12-26: at a phone's width it lay over Reply
 *    and Undo, and a tap there took the chat to its end), and is back over the words.
 * A real mock session writes every reply. Invented garden data.
 */
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { chatsOf } from './chat-card-news-helpers'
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
  await expect(first).toContainText('Replied')
  await expect.poll(async () => (await c.thread()).messages.some((m) => m.text === HIS), { message: 'filed on this thread' }).toBe(true)
  expect(await c.unread(), 'the answer goes on below that card: it is still his to read').toHaveLength(1)
  await page.screenshot({ path: info.outputPath(`${width}-1-sent.png`) })

  await page.reload()
  await expect(first, 'after a reload, under the card he replied on').toContainText('Replied', { timeout: 60_000 })
  await expect(first).toContainText(/Waiting for an answer|Got an answer/)
  await expect(last, 'never on the later one').toContainText('Needs you')
  await expect(last).not.toContainText(/Replied|Waiting for an answer|Got an answer/)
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
