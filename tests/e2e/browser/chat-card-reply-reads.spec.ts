/**
 * His Reply on a card in the chat reads the answer that card is, on the server too, and nothing beside it, whatever became of
 * that answer on its thread (2026-12-26: the card said "Replied", and the server held the answer unread and counted his sentence
 * as one about nothing, before and after a reload):
 *  - the newest of three answers;
 *  - the last of two parts one turn said (its Stop hook sent it on), which the thread keeps as one answer: that whole answer;
 *  - one whose thread closed since: his words open it again.
 * After a reload his words stand under that card, which is still greyed; and the answers he has not read stand in the chat as they
 * did, each saying it needs him: none goes into the turn's "Worked for" (2026-12-26: both older ones did). Every shape of a thread: tests/web/chat-reply-stays-read.test.ts.
 * A real mock session writes every reply. Invented garden data.
 */
import { expect, test } from '@playwright/test'
import { asksHim, throughWord, wholeAgain } from './card-look-run'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { chatsOf } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const NEWS = ['First: the parts came this morning.', 'Second: two of the parts are the wrong size.', 'Third: the right ones come on Tuesday.']
const HIS = 'good, and who pays for them'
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

const CASES: Array<{ name: string; news: readonly string[]; on: number; oneTurn?: true; closed?: true }> = [
  { name: 'newest', news: NEWS, on: 2 },
  { name: 'two parts', news: NEWS.slice(0, 2), on: 1, oneTurn: true },
  { name: 'closed', news: NEWS.slice(0, 1), on: 0, closed: true },
]

for (const [width, height] of [[2504, 1363], [390, 844]] as const) for (const k of CASES) test(`${width}, ${k.name}: his Reply reads that answer and no other`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Gate ${width} ${k.name}`, k.news, k.oneTurn)
  const words = k.news[k.on]!, card = c.card(words)
  if (k.closed) { await c.close(); await expect.poll(async () => !!(await c.thread())?.closed).toBe(true) }
  await page.setViewportSize({ width, height })
  const before = await c.unread()
  /** The parts beside the one he replies on that he has not read: every one a whole card in the chat, never in a fold. */
  const others = k.oneTurn ? [] : k.news.filter((w) => w !== words)
  const othersStand = async (when: string) => {
    for (const w of others) {
      await expect(c.card(w), `${when}: ${w}`).toBeVisible({ timeout: 60_000 })
      await asksHim(c.card(w), true)
    }
  }
  for (const w of k.news) await expect(c.card(w), `each is a card he sees: ${w}`).toBeVisible()
  await othersStand('before')
  // One turn's parts are one answer: the earlier card stands through a reload while he has not read it.
  if (k.oneTurn) {
    await page.reload()
    for (const w of k.news) await expect(c.card(w), `after a reload, unread: ${w}`).toBeVisible({ timeout: 60_000 })
  }
  if (!k.closed) expect(before.filter((x) => x.includes(words)), 'his to read before he replies').toHaveLength(1)
  const key = card.getByTestId('chat-thread-card-reply')
  await key.scrollIntoViewIfNeeded()
  await key.click()
  await card.locator('textarea:visible').first().fill(HIS)
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-1-typed.png`) })
  await page.keyboard.press('Enter')
  await expect(card).toContainText(throughWord('Replied'))
  await expect.poll(async () => (await c.thread()).messages.some((m) => m.text === HIS), { message: 'filed on this thread' }).toBe(true)
  const t = await c.thread(), its = t.messages.flatMap((m) => m.replies ?? []).find((r) => r.text.includes(words))!
  expect(t.closed, 'open again, or still').toBeFalsy()
  expect(t.messages.find((m) => m.text === HIS)!.replyTo?.id, 'his words name that answer').toBe(its.id)
  expect(await c.unread()).toEqual(before.filter((x) => x !== its.text))
  await othersStand('sent')
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-2-sent.png`) })

  await page.reload()
  await wholeAgain(card)
  await expect(card).toContainText(throughWord('Replied'), { timeout: 60_000 })
  await card.scrollIntoViewIfNeeded()
  await othersStand('after a reload')
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-3-reload.png`) })
  expect(await c.unread()).toEqual(before.filter((x) => x !== its.text))
})
