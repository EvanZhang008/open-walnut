/**
 * An answer of his the server took and the agent never got (2026-12-23: the card had moved on, so he would
 * think it was answered; only a bubble far down the chat offered Retry). Its thread is above the chat again
 * though it waits on him no more, the row says it, and its card says so first, with Retry and Discard.
 * Invented harbour data; the session's queue is mocked over a real lead task's threads.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, setMockRpc, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { holdsStill } from './holds-still-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top undelivered ${STAMP}`
const SHOTS = process.env.TOP_FLOAT_SHOTS
const FLAGS = ['top_thread', 'threads_ref_cards', 'threads_chat_cards', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'chat_glass_edges']
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const ANSWERED = 'th-00000000fd01', NEXT = 'th-00000000fd02'
const made: string[] = []
const lead = { task: '' }
const parked = () => [{ id: 'qm-tu-1', message: 'TU_YES Send it to all 38', status: 'parked', parkedReason: 'The harbour host went away', enqueuedAt: at(3), sentBy: 'person', thread: { id: ANSWERED, title: 'Letter' } }]

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Harbour ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const said = (id: string, text: string, answer?: string) => ({ id, at: at(30), text, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(20), ...(answer ? { answer: { text: answer, at: at(29), sid: MOCK_SESSION_ID } } : {}) })
  const threads = [
    { id: ANSWERED, title: `Letter ${STAMP}`, titled: true, state: 'working', latest: 'Sending the letter', createdAt: at(60), updatedAt: at(3), messages: [said('tm-00000000fd0a', 'How is the letter?', 'It is ready.'), said('tm-00000000fd0b', 'TU_YES Send it to all 38')] },
    { id: NEXT, title: `A name ${STAMP}`, titled: true, state: 'needs', ask: 'TU_ASK What do we call the new pier?', askId: 'ak-00000000fd02', reply: 'TU_WHY The map has no name for it.', replyAt: at(6), createdAt: at(60), updatedAt: at(6), needsAt: at(6), messages: [said('tm-00000000fd0c', 'And the pier?', 'It stands.')] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function onShow(page: Page, width: number, height: number) {
  test.setTimeout(180_000)
  await pinPageFlags(page, dailyPageFlags(FLAGS))
  const rows = [{ role: 'user', msgId: 'tu-1', timestamp: at(40), text: 'TU_ROW how does the pier stand?' }, { role: 'assistant', msgId: 'tu-2', timestamp: at(39), text: 'It stands. TU_LAST' }]
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT }, { 'session:get-queue': { messages: parked() }, 'session:delete-queued': { ok: true, outcome: 'deleted' } })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TU_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  await page.setViewportSize({ width, height })
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
  await expect(top, 'listed again, and on show').toHaveAttribute('data-thread-id', ANSWERED)
  await expect(top).toHaveAttribute('data-count', '2')
  const says = top.getByTestId('top-thread-answered')
  await expect(says).toHaveText('Answer not delivered')
  expect(await says.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'said whole').toBe(true)
  await top.getByTestId('top-thread-row-title').click()
  const notice = page.locator('.top-row-float').getByTestId('top-undelivered')
  await expect(notice).toBeInViewport({ ratio: 1 })
  await expect(notice).toContainText('TU_YES Send it to all 38')
  await expect(notice).toContainText('Not delivered')
  await expect(notice.getByTestId('top-undelivered-retry')).toBeVisible()
  // The card fills its place under the notice.
  const left = () => page.locator('.top-row-float').evaluate((el) => {
    const card = el.querySelector<HTMLElement>('.org-thread')!, ground = card.querySelector<HTMLElement>('.org-thread-boxes-ground')
    return { left: Math.round(el.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom), client: el.clientHeight, scroll: el.scrollHeight, margin: ground?.style.getPropertyValue('--land-room') }
  })
  await expect.poll(async () => { const l = await left(); return l.left < 12 ? 'filled' : JSON.stringify(l) }).toBe('filled')
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${width}-undelivered.png` }) }
  return { top, notice, left }
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`${width} x ${height}: an answer that did not reach the agent brings its card back, with Retry and Discard`, async ({ page }) => {
    const { notice } = await onShow(page, width, height)
    // Sent again: the card says so till it is there, with nothing to press meanwhile.
    // Its row was gone, so the server takes it anew under another id: the card stays, still saying so.
    await setMockRpc(page, 'session:send', { ok: true, messageId: 'qm-tu-2' })
    await setMockRpc(page, 'session:get-queue', { messages: parked().map((m) => ({ ...m, id: 'qm-tu-2', status: 'pending', parkedReason: undefined })) })
    await notice.getByTestId('top-undelivered-retry').click()
    await expect(notice).toContainText('Sending your answer again')
    await expect(notice.getByTestId('top-undelivered-retry')).toHaveCount(0)
    // The send's answer and a queue read land, and the card stays.
    await holdsStill(page, async () => { expect((await notice.allTextContents()).join()).toContain('Sending your answer again') }, 1_500)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-sending-again.png` })
  })

  test(`${width} x ${height}: said over another card, the row's words are whole and its dot stays`, async ({ page }) => {
    const { top } = await onShow(page, width, height)
    await page.getByTestId('top-thread-next').first().click()
    await expect(top).toHaveAttribute('data-thread-id', NEXT)
    const row = page.getByTestId('top-thread-row').first()
    await expect(row.getByTestId('top-thread-answered')).toContainText('Answer not delivered: ')
    const at = await row.evaluate((el) => {
      const key = el.querySelector('[data-testid="top-thread-answered"]')!, words = document.createRange()
      words.selectNodeContents(key)
      const w = words.getBoundingClientRect(), k = key.getBoundingClientRect(), d = el.querySelector('.top-thread-dot')!.getBoundingClientRect(), t = el.querySelector('.top-row-title')!.getBoundingClientRect(), r = el.getBoundingClientRect()
      // The key is a pill 44 px tall on a phone: its round corners must not cut the words.
      return { pillCuts: getComputedStyle(key).overflowX === 'visible' ? 0 : 1, cutLeft: Math.round(k.left - w.left), over: Math.round(Math.max(r.top - w.top, w.bottom - r.bottom)), dotOut: Math.round(d.right - t.right), dotUnder: Math.round(d.right - k.left) }
    })
    for (const [what, px] of Object.entries(at)) expect(px, `${what}: ${JSON.stringify(at)}`).toBeLessThanOrEqual(0)
    if (SHOTS) await row.screenshot({ path: `${SHOTS}/${width}-row-over-another.png` })
  })

  test(`${width} x ${height}: thrown away, its card goes`, async ({ page }) => {
    const { top, notice, left } = await onShow(page, width, height)
    // Thrown away: its card goes, and the one that waits on him is on show.
    await setMockRpc(page, 'session:get-queue', { messages: [] })
    await notice.getByTestId('top-undelivered-discard').click()
    await expect(notice).toHaveCount(0)
    await expect(top).toHaveAttribute('data-thread-id', NEXT)
    await expect(top).toHaveAttribute('data-count', '1')
    // It fills its place, half of what he sees of the chat (actions/top-half.ts): a longer one scrolls, with no room laid under it.
    await expect.poll(async () => { const l = await left(); return l.left < 12 && (l.scroll <= l.client + 1 || !parseFloat(l.margin || '0')) ? 'filled' : JSON.stringify(l) }).toBe('filled')
  })
}
