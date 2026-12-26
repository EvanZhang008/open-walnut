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
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { api, gates as gatesOf, helperWithThreads, sayDirective } from './card-stream-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const NEWS = ['First: the parts came this morning.', 'Second: two of the parts are the wrong size.', 'Third: the right ones come on Tuesday.']
const HIS = 'good, and who pays for them'
const made: string[] = []
const gates = gatesOf(STAMP)
let release: RestoreServerFlags | null = null
type Served = { id: string; closed?: unknown; messages: Array<{ id: string; text: string; replyTo?: { id: string }; replies?: Array<{ id: string; text: string }> }>; status5: { messages: Record<string, string> } }

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

/** A session whose turns (`oneTurn`: whose one turn) wrote `news`, one answer each, on one thread, its chat drawn as cards. */
async function chatOf(page: Page, title: string, news: readonly string[], oneTurn = false) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { panel, pane, taskId } = await helperWithThreads(page, made, `${title} ${STAMP}`)
  if (await pane.isVisible()) await panel.getByTestId('session-threads-chip').click()
  await pickCards(page, panel)
  const threads = async () => (await api<{ threads: Served[] }>('GET', `/api/v1/tasks/${taskId}/threads?rows=whole&limit=100`)).threads
  const holding = async (words: string) => (await threads()).find((t) => t.messages.some((m) => m.replies?.some((r) => r.text.includes(words))))
  const part = (id: string, i: number) => [`<walnut-card open="${id}"/>`, news[i]!, `<walnut-card thread="${id}" state="answered"${i ? '' : ' title="Parts for the gate"'} latest="Part news ${i + 1}"/>`]
  const say = async (directive: string, words: readonly string[]) => {
    const field = panel.locator('.session-panel-input textarea:visible').first()
    await field.fill(`${directive} and the parts?`)
    await field.press('Enter')
    for (const w of words) await expect.poll(async () => !!(await holding(w)), { timeout: 90_000, message: `stored: ${w}` }).toBe(true)
  }
  const gate = async (n: number) => { const f = await gates.make(`${title.replace(/\W/g, '')}${n}`); fs.writeFileSync(f, 'open'); return f }
  if (oneTurn) await say(sayDirective(news.flatMap((_, i) => [...(i ? ['[[next]]'] : []), ...part('{thread}', i)]), await gate(0)).replace('stream-partial-say:', 'stream-partial-saymulti:'), news)
  else for (const [i, words] of news.entries()) await say(sayDirective(part(i ? (await holding(news[0]!))!.id : '{thread}', i), await gate(i)), [words])
  const id = (await holding(news[0]!))!.id
  const thread = async () => (await threads()).find((t) => t.id === id)!
  /** The words the server says he has not read. */
  const unread = async () => { const t = await thread(); return t.messages.flatMap((m) => m.replies ?? []).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text).sort() }
  const close = () => api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { close: 'dropped' })
  const card = (words: string) => panel.locator('.session-history').getByTestId('chat-thread-card').filter({ hasText: words }).last()
  return { card, thread, unread, close }
}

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
      await expect(c.card(w)).toContainText('Needs you')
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
  await expect(card).toContainText('Replied')
  await expect.poll(async () => (await c.thread()).messages.some((m) => m.text === HIS), { message: 'filed on this thread' }).toBe(true)
  const t = await c.thread(), its = t.messages.flatMap((m) => m.replies ?? []).find((r) => r.text.includes(words))!
  expect(t.closed, 'open again, or still').toBeFalsy()
  expect(t.messages.find((m) => m.text === HIS)!.replyTo?.id, 'his words name that answer').toBe(its.id)
  expect(await c.unread()).toEqual(before.filter((x) => x !== its.text))
  await othersStand('sent')
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-2-sent.png`) })

  await page.reload()
  await expect(card).toContainText('Replied', { timeout: 60_000 })
  await expect(card).toContainText(/Waiting for an answer|Got an answer/)
  await card.scrollIntoViewIfNeeded()
  await othersStand('after a reload')
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-3-reload.png`) })
  expect(await c.unread()).toEqual(before.filter((x) => x !== its.text))
})
