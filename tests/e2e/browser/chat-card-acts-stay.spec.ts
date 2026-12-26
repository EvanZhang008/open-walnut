/**
 * What he does on a card in the chat stays where he did it:
 *  - his Reply on the earlier of two parts one turn said stands under that part's card after a reload, "Replied", and never under
 *    the later one, whose answer he has not read (2026-12-26: after a reload his words stood under no card, and the card he had
 *    replied on asked for him again).
 * A real mock session writes every reply. Invented garden data.
 */
import { expect, test } from '@playwright/test'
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

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: his Reply on an earlier part stays under it`, async ({ page }, info) => {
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
})
