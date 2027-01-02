/**
 * One message of the session that answers three of his Requests on one card draws three cards in the chat, each with its own
 * words, as the card keeps three replies (2026-12-26: the chat drew one card with all three texts, which said "Not on the card").
 * His Acknowledge on one of them reads that one alone, at his press and after a reload: the other two still ask him, each with
 * its key. A real mock session writes every reply. Invented garden data.
 */
import { wholeAgain } from './card-look-run'
import { expect, test } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { chatsOf } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const BEFORE = ['The crate is on its way.', 'The hinge is on order.', 'The paint is chosen.'] as const
const ANSWERS = ['The crate came this morning.', 'The hinge is the right size.', 'The paint is dry since noon.'] as const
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

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: three answers in one message are three cards, and his Acknowledge reads one`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Gate ${width}`, BEFORE)
  // The Request each earlier answer stands under: the message names all three.
  const reqs = await c.thread().then((t) => BEFORE.map((words) => (t.messages.find((m) => m.replies?.some((r) => r.text.includes(words))) as { req?: number } | undefined)?.req))
  expect(new Set(reqs).size, `three Requests: ${reqs}`).toBe(3)
  await c.tell(ANSWERS.flatMap((words, i) => ['<walnut-card open="{it}"/>', words, `<walnut-card thread="{it}" state="answered" continues="#${reqs[i]}" latest="Gate news ${i + 1}"/>`, '']), 9)
  await expect.poll(async () => { const t = await c.thread(); return ANSWERS.map((words) => t.messages.filter((m) => m.replies?.some((r) => r.text === words)).map((m) => (m as { req?: number }).req)) }, { timeout: 90_000, message: 'each answer is kept once, under its Request' }).toEqual(reqs.map((r) => [r]))

  await page.setViewportSize({ width, height })
  // Read again from the store, as every row he comes back to is.
  await page.reload()
  const row = c.panel.locator('.session-history .session-msg').filter({ hasText: ANSWERS[0] }).last()
  const cards = row.getByTestId('chat-thread-card'), keyOf = (i: number) => cards.nth(i).getByTestId('chat-thread-card-ack')
  const drawn = async (when: string) => {
    await expect(cards, when).toHaveCount(3, { timeout: 60_000 })
    for (const [i, words] of ANSWERS.entries()) {
      await expect(cards.nth(i).getByTestId('chat-thread-card-words'), when).toHaveText(words)
      await expect(cards.nth(i), `${when}: it is a reply of the card`).not.toContainText('Not on the card')
    }
  }
  const settled = async (when: string) => {
    await expect(cards, when).toHaveCount(3, { timeout: 60_000 })
    await wholeAgain(cards.nth(1))
    await drawn(when)
    await expect(cards.nth(1), when).toContainText('Acknowledged')
    // The words he can see: what is kept for its room alone is not said.
    expect(await cards.nth(1).evaluate((e) => (e as HTMLElement).innerText), `${when}: it asks no more`).not.toContain('Needs you')
    await expect(cards.nth(1), `${when}: grey`).toHaveAttribute('data-ack-stay-box', '')
    for (const i of [0, 2]) {
      await expect(keyOf(i), `${when}: card ${i + 1} keeps its key`).toBeVisible()
      await expect(cards.nth(i), `${when}: card ${i + 1} is his still`).not.toContainText('Acknowledged')
    }
    await expect.poll(async () => (await c.unread()).filter((t) => (ANSWERS as readonly string[]).includes(t)), { message: `${when}: the server reads that one alone` }).toEqual([ANSWERS[0], ANSWERS[2]])
  }
  await drawn('read from the store')
  for (const i of [0, 1, 2]) await expect(keyOf(i)).toBeVisible()
  await keyOf(1).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-1-three.png`) })
  await keyOf(1).click()
  await settled('at his press')
  await page.screenshot({ path: info.outputPath(`${width}-2-read.png`) })
  await page.reload()
  await settled('after a reload')
  await cards.nth(1).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-3-reload.png`) })
})
