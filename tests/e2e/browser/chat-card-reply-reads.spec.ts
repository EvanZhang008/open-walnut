/**
 * His Reply on a card in the chat reads the answer that card is, on the server too, and nothing beside it, whatever became of
 * that answer on its thread (2026-12-26: the card said "Replied", and the server held the answer unread and counted his sentence
 * as one about nothing, before and after a reload):
 *  - the newest of three answers;
 *  - one the agent wrote over twice since, so no box of the thread's card holds it any more;
 *  - one whose thread closed since: his words open it again.
 * After a reload his words stand under that card, which is still greyed. Every shape of a thread: tests/web/chat-reply-stays-read.test.ts.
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
const SINCE = ['The gate stands open for now.', 'The gate is shut with a rope.']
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

/** A session whose turns wrote `news`, one answer each, on one thread, its chat drawn as cards. */
async function chatOf(page: Page, title: string, news: readonly string[]) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { panel, pane, taskId, sessionId } = await helperWithThreads(page, made, `${title} ${STAMP}`)
  if (await pane.isVisible()) await panel.getByTestId('session-threads-chip').click()
  await pickCards(page, panel)
  const threads = async () => (await api<{ threads: Served[] }>('GET', `/api/v1/tasks/${taskId}/threads?rows=whole&limit=100`)).threads
  let id = '{thread}'
  for (const [i, words] of news.entries()) {
    const gate = await gates.make(`${title}${i}`)
    fs.writeFileSync(gate, 'open')
    const lines = [`<walnut-card open="${id}"/>`, words, `<walnut-card thread="${id}" state="answered"${i ? '' : ' title="Parts for the gate"'} latest="Part news ${i + 1}"/>`]
    const field = panel.locator('.session-panel-input textarea:visible').first()
    await field.fill(`${sayDirective(lines, gate)} and the parts, ${i + 1}?`)
    await field.press('Enter')
    await expect.poll(async () => (await threads()).some((t) => t.messages.some((m) => m.replies?.some((r) => r.text.includes(words)))), { timeout: 90_000, message: `stored: ${words}` }).toBe(true)
    id = (await threads()).find((t) => t.messages.some((m) => m.replies?.some((r) => r.text.includes(words))))!.id
  }
  const thread = async () => (await threads()).find((t) => t.id === id)!
  /** The words the server says he has not read. */
  const unread = async () => { const t = await thread(); return t.messages.flatMap((m) => m.replies ?? []).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text).sort() }
  /** Written as the agent writes it (`by` left out), or as he does. */
  const patch = (body: object, by: 'agent' | 'him' = 'agent') => fetch(`http://localhost:${process.env.PW_TEST_PORT ?? 3457}/api/v1/tasks/${taskId}/threads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(by === 'agent' ? { 'x-walnut-caller-sid': sessionId } : {}) }, body: JSON.stringify(body) }).then(async (r) => { if (!r.ok) throw new Error(await r.text()) })
  const card = (words: string) => panel.locator('.session-history').getByTestId('chat-thread-card').filter({ hasText: words }).last()
  return { id, card, thread, unread, patch }
}

const CASES: Array<{ name: string; news: readonly string[]; on: number; then?: (c: Awaited<ReturnType<typeof chatOf>>) => Promise<void>; foot?: string }> = [
  { name: 'newest', news: NEWS, on: 2 },
  { name: 'written over', news: NEWS.slice(0, 1), on: 0, foot: 'updated', then: async (c) => { for (const reply of SINCE) await c.patch({ reply, state: 'answered' }) } },
  { name: 'closed', news: NEWS.slice(0, 1), on: 0, then: async (c) => { await c.patch({ close: 'acked' }, 'him'); await expect.poll(async () => !!(await c.thread()).closed).toBe(true) } },
]

for (const [width, height] of [[2504, 1363], [390, 844]] as const) for (const k of CASES) test(`${width}, ${k.name}: his Reply reads that answer and no other`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Gate ${width} ${k.name}`, k.news)
  const words = k.news[k.on]!, card = c.card(words)
  await k.then?.(c)
  await page.setViewportSize({ width, height })
  if (k.foot) await expect(card).toHaveAttribute('data-foot', k.foot)
  const before = await c.unread()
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
  expect(await c.unread()).toEqual(before.filter((x) => !x.includes(words)))
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-2-sent.png`) })

  await page.reload()
  await expect(card).toContainText('Replied', { timeout: 60_000 })
  await expect(card).toContainText(/Waiting for an answer|Got an answer/)
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath(`${width}-${k.name}-3-reload.png`) })
  expect(await c.unread()).toEqual(before.filter((x) => !x.includes(words)))
})
