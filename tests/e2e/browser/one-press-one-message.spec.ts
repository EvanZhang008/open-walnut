/**
 * One press reads one message, on the cards that draw only the newest of a question's answers (2026-12-25, a check at
 * 390 wide: his Acknowledge there read the two older answers too, which the card had never shown him): the compact card
 * above a chat, and a reply's own card in the chat. Real server and threads file, his real click, invented garden data;
 * the chat's rows are mocked (mock-session-harness.ts). After the press the drawn answer is read, the two older ones are
 * his to read still, and his Undo gives back that one alone.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine, stripCardTags } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `One press ${STAMP}`
const STILLS = process.env.ONE_PRESS_STILLS ?? 'test-results/one-press'
const PAGE_ON = [...PROD, 'top_thread', 'threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_request_response: true }
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '' }
let release: RestoreServerFlags | undefined

const SURFACES = ['above the chat', 'in the chat'] as const
const WIDTHS = [1280, 390] as const
const CASES = SURFACES.flatMap((where, s) => WIDTHS.map((w, i) => ({ where, w, n: s * 2 + i + 1 })))
const thread = (n: number) => `th-0000001d000${n}`
const rp = (n: number, k: number) => `rp-0000001d0${n}0${k}`
const newest = (n: number) => `OP_NEW${n} The new belt is on and the pump runs quietly.`
const pump = (n: number) => {
  const said = [[50, 'The pump holds its pressure for a day.'], [40, 'The spare belt is one size too small.'], [19, newest(n)]] as const
  const { 2: last } = said
  return {
    id: thread(n), title: `The pump by the pond ${n} ${STAMP}`, titled: true, state: 'answered', createdAt: at(70), updatedAt: at(10 + n), latest: 'The new belt is on',
    messages: [{ id: `tm-0000001d000${n}`, at: at(60), text: 'how is the pump by the pond', via: 'chat', sid: MOCK_SESSION_ID, req: n, round: 'A', readsNothing: true, answer: { at: at(last[0]), text: last[1], part: true, sid: MOCK_SESSION_ID },
      replies: said.map(([m, text], k) => ({ name: `A${k + 1}`, id: rp(n, k), at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text })) }],
  }
}
const written = (n: number) => [cardOpenLine(thread(n)), newest(n), `<walnut-card thread="${thread(n)}" state="answered" latest="The new belt is on"/>`].join('\n')

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** What the server says of the three answers of thread `n`, oldest first. */
async function answersOf(request: APIRequestContext, n: number): Promise<Array<string | undefined>> {
  const { threads } = (await (await request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; status5?: { messages: Record<string, string> } }> }
  const served = threads.find((t) => t.id === thread(n))?.status5?.messages ?? {}
  return [0, 1, 2].map((k) => served[rp(n, k)])
}

async function chatWith(page: Page, n: number, w: number, mode: 'on' | 'cards') {
  const rows = [
    { role: 'user', text: `OP_ASK how is the pump by the pond? ${STAMP}`, timestamp: at(21), msgId: 'op-u' },
    { role: 'assistant', text: stripCardTags(written(n)), timestamp: at(19), msgId: 'op-a' },
  ]
  await pinPageFlags(page, PAGE_ON, [])
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(r.msgId === 'op-a' ? { rawText: written(n) } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('OP_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, mode)
  await closeMenus(page)
  await page.setViewportSize({ width: w, height: 844 })
  return { hist, panel }
}

for (const { where, w, n } of CASES) {
  test(`his Acknowledge on the card ${where} reads the answer it draws and no other (${w})`, async ({ page, request }) => {
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    writeLeadThreads(walnutHome, lead.task, [pump(n)])
    const top = where === 'above the chat'
    const { hist, panel } = await chatWith(page, n, w, top ? 'on' : 'cards')
    const card = top ? panel.getByTestId('top-thread').locator(`[data-thread-id="${thread(n)}"]`).first() : hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${thread(n)}"]`)
    await expect(card).toContainText('The new belt is on and the pump runs quietly')
    await expect(card, 'the card shows the newest answer alone').not.toContainText('one size too small')
    expect(await answersOf(request, n)).toEqual(['read', 'read', 'read'])
    fs.mkdirSync(STILLS, { recursive: true })
    const still = (name: string) => page.screenshot({ path: `${STILLS}/${top ? 'top' : 'chat'}-${name}-${w}.png`, animations: 'disabled' })
    await still('before')

    await card.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect.poll(async () => (await answersOf(request, n))[2]).toBe('acknowledged')
    expect(await answersOf(request, n), 'the two it never drew are his to read still').toEqual(['read', 'read', 'acknowledged'])
    await expect(card).toContainText('Acknowledged')
    await still('after')

    await card.getByRole('button', { name: 'Undo' }).first().click()
    await expect.poll(() => answersOf(request, n)).toEqual(['read', 'read', 'read'])
    await expect(card.getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()
  })
}
