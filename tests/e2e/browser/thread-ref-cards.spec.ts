/**
 * A reply that names another task's thread shows it as a card in the chat (experiment
 * threads_ref_cards; web/src/components/sessions/ChatThreadRefs.tsx, ChatThreadRef.tsx; 2026-12-16
 * and 2026-12-22, the user: a leader that answers "it is on card th-..." must show that thread in the
 * conversation with its latest update, and a click on it opens it there, not in the subtask).
 *
 *  1. Off: no card, and a thread link asks where the thread lives, as before.
 *  2. A reply already written (its text holds only the ids) shows the subtask's thread as its own
 *     card, "From <subtask>", with the newest answer; an older reply naming it is one row that opens
 *     in place. A link click opens the card where it is: the chat stays, nothing asks to open the subtask.
 *  3. The subtask writes again: the card shows the new words, no reload.
 *  4. His reply typed on the card goes to the subtask's thread, never this chat; Acknowledge keeps
 *     the card in its place.
 *  5. A thread that waits on his decision carries its choices; one pressed there reaches the subtask.
 *  6. In the leader's Threads list a link to a subtask's thread opens it over the list, and Escape closes it.
 *  7. At phone width the card and the floating card stay inside the window.
 *  8. The task name on the card is the one control that opens the subtask.
 * The lead's chat rows are mocked (mock-session-harness.ts); its tasks and the subtask's threads and
 * session are real. Invented garden data; the Chinese answer is written with escapes on purpose.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Ref cards ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/ref-card-shots`
const hex = () => Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')
const A = `th-${hex()}${hex()}`
const B = `th-${hex()}${hex()}`
const C = `th-${hex()}${hex()}`
const D = `th-${hex()}${hex()}`
/** The switches the cards read, on the page and on the server: each one the user has on. */
const CARD_FLAGS = ['thread_id_links', 'threads_ack_stays', 'threads_card_boxes', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_leave_at_once', 'threads_close_motion', 'threads_box_input', 'threads_conversation_status', 'threads_keys_below']
const PAGE_FLAGS = Object.fromEntries(CARD_FLAGS.map((f) => [f, true]))
const made: string[] = []
const ids = { lead: '', child: '', childSid: '' }
const CHILD = `Bed plan reviews ${STAMP}`
let releaseServer: RestoreServerFlags | null = null

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
// "Version 5 does what you said: a marked bed only swaps its plan; storage and reports stay the same."
const ANSWER = 'REFANSWER \u7b2c 5 \u7248\u548c\u4f60\u8bf4\u7684\u4e00\u6837\uff1a\u88ab\u6807\u8bb0\u7684\u82b1\u5e8a\u53ea\u6362\u79cd\u690d\u8ba1\u5212\uff0c\u5b58\u653e\u548c\u6c47\u62a5\u90fd\u4e0d\u53d8\u3002\n\n- \u591a\u4e86\u4e00\u6761\u8bfb\u7684\u8def\uff0c\u7ed9\u6d4b\u8bd5\u5de5\u5177\u8bfb\u7ed3\u679c\u7528\u3002\n- \u8fd8\u7b49\u4f60\u5b9a\uff1a\u8981\u4e0d\u8981\u5728\u8bf4\u660e\u91cc\u5199\u660e\u4e09\u79cd\u5fc5\u5931\u8d25\u7684\u60c5\u51b5\u3002'
const UPDATE = 'REFUPDATE \u8bc4\u8bba\u5df2\u7ecf\u53d1\u51fa\uff0c\u7b49\u4f5c\u8005\u6539\u3002'
const OLDER = `REF_OLDER I handed it to the subtask; it answers on card ${A}.`
const NEWER = `REF_NEWER The subtask answered on card ${A} ([open the card](thread:${A})), and it asks about the seeds on ${B}.\n\nNothing else changed.`
const DECIDES = `REF_DECIDES It waits on you: ${C}.`

// A and C: the reply wrote a line for them, so their cards open; B is only mentioned (as in a Source line): one row.
const rows = [
  { role: 'user', text: 'REF_ASK1 Can you review the bed plan?', timestamp: at(50), msgId: 'ref-u1' },
  { role: 'assistant', text: OLDER, timestamp: at(49), msgId: 'ref-a1' },
  { role: 'user', text: 'REF_ASK2 What did the review find?', timestamp: at(30), msgId: 'ref-u2' },
  { role: 'assistant', text: NEWER, timestamp: at(20), msgId: 'ref-a2', get wrote() { return [{ id: A, node: ids.child }] } },
  { role: 'user', text: 'REF_ASK3 Anything for me?', timestamp: at(12), msgId: 'ref-u3' },
  { role: 'assistant', text: DECIDES, timestamp: at(10), msgId: 'ref-a3', get wrote() { return [{ id: C, node: ids.child }] } },
]

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { ...PAGE_FLAGS, threads_kept_by_walnut: true, threads_pop_up: true })
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden lead ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.lead)
  ids.child = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: CHILD, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.child)
  await send(request, 'patch', `/api/tasks/${ids.lead}`, { threads_on: true })
  await send(request, 'patch', `/api/tasks/${ids.child}`, { threads_on: true })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Garden review ready', taskId: ids.child })
  await expect.poll(async () => (ids.childSid = (await (await request.get(`/api/tasks/${ids.child}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  const base = { titled: true, createdAt: at(60), by: 'agent' }
  writeLeadThreads(walnutHome, ids.child, [
    {
      ...base, id: A, title: `Bed plan review ${STAMP}`, state: 'answered', updatedAt: at(25),
      messages: [{ id: 'tm-00000000ce91', at: at(45), text: 'Does version 5 do what I said?', via: 'follow-up', sid: ids.childSid, readAt: at(44), answer: { at: at(25), text: ANSWER, sid: ids.childSid } }],
    },
    {
      ...base, id: B, title: `Seed order ${STAMP}`, state: 'working', updatedAt: at(22),
      messages: [{ id: 'tm-00000000ce92', at: at(22), text: 'When do the seeds arrive?', via: 'follow-up', sid: ids.childSid, readAt: at(21) }],
    },
    {
      ...base, id: C, title: `Hedge plan ${STAMP}`, state: 'needs', ask: 'REFQUESTION Which hedge goes in first?', askId: 'ak-00000000ce93', updatedAt: at(11),
      options: [{ id: 'o-1', label: 'Yew', recommended: true }, { id: 'o-2', label: 'Beech' }],
      messages: [{ id: 'tm-00000000ce93', at: at(15), text: 'Plan the hedge.', via: 'follow-up', sid: ids.childSid, readAt: at(14) }],
    },
  ])
  writeLeadThreads(walnutHome, ids.lead, [{
    ...base, id: D, title: `Garden plan ${STAMP}`, state: 'answered', updatedAt: at(9),
    messages: [{ id: 'tm-00000000ce94', at: at(10), text: 'Where do the seeds stand?', via: 'follow-up', readAt: at(10), answer: { at: at(9), text: `REFLISTED The seeds are on ${B}.` } }],
  }])
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** The lead's chat, with every lookup the page makes recorded. */
async function openLead(page: Page, o: { on?: boolean; width?: number; height?: number } = {}) {
  const { on = true, width = 1280, height = 900 } = o
  await pinPageFlags(page, { ...PAGE_FLAGS, threads_ref_cards: on })
  const asked: string[] = []
  const errors: string[] = []
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/api/v1/thread-refs') || /\/api\/v1\/threads\/th-[0-9a-f]+\/holder$/.test(p)) asked.push(p) })
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: ids.lead, project: PROJECT })
  const hist = await open(page)
  if (width !== 1280) await page.setViewportSize({ width, height })
  await waitForWs(page)
  await expect(hist).toContainText('REF_NEWER', { timeout: 60_000 })
  return { hist, asked, errors }
}

const reply = (hist: Locator, marker: string) => hist.locator('.session-msg').filter({ hasText: marker }).last()
const refOf = (scope: Locator, id: string) => scope.locator(`[data-testid="chat-thread-ref"][data-thread-ref="${id}"]`)

type Stored = { id: string; known?: unknown; ackUndo?: unknown[]; messages: Array<{ text: string }> }
async function childThread(request: APIRequestContext, id: string): Promise<Stored | undefined> {
  return ((await (await request.get(`/api/v1/tasks/${ids.child}/threads`)).json()) as { threads?: Stored[] }).threads?.find((t) => t.id === id)
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
/** A still moment for the recording. */
const look = (page: Page) => page.waitForTimeout(1_200)

const cardOf = (ref: Locator) => ref.getByTestId('thread-ref-card')
const PANEL = `.session-panel[data-session-id="${MOCK_SESSION_ID}"]`

test('off: the reply reads as before and a link asks where the thread lives', async ({ page }) => {
  const { hist, asked, errors } = await openLead(page, { on: false })
  await reply(hist, 'REF_NEWER').locator(`a.thread-link[data-thread-link="${B}"]`).click()
  await expect.poll(() => asked.some((p) => p.endsWith(`/${B}/holder`))).toBe(true)
  await expect(page.getByTestId('chat-thread-refs')).toHaveCount(0)
  await expect(page.getByTestId('thread-peek')).toHaveCount(0)
  expect(asked.filter((p) => p.includes('thread-refs'))).toEqual([])
  expect(errors).toEqual([])
})

test('a written reply shows the subtask thread as its card, and every act on it stays here', async ({ page, request }) => {
  const { hist, asked, errors } = await openLead(page)
  const newer = reply(hist, 'REF_NEWER')
  const ref = refOf(newer, A)
  const card = cardOf(ref)
  await expect(ref).toHaveAttribute('data-open', 'true', { timeout: 30_000 })
  await expect(card).toContainText(`Bed plan review ${STAMP}`)
  await expect(card.getByTestId('thread-ref-from')).toContainText(CHILD)
  await expect(card).toContainText('REFANSWER')
  // Only mentioned: one row with its title and the task it is from, never its whole card (2026-12-23, his chat).
  const mentioned = refOf(newer, B)
  await expect(mentioned).toHaveAttribute('data-open', 'false')
  await expect(mentioned.getByTestId('chat-thread-ref-row')).toContainText(`Seed order ${STAMP}`)
  await expect(mentioned.getByTestId('chat-thread-ref-from')).toContainText(CHILD)
  await expect(cardOf(mentioned)).toHaveCount(0)
  const older = refOf(reply(hist, 'REF_OLDER'), A)
  await expect(older).toHaveAttribute('data-open', 'false')
  // Folded or open, one thread says one state.
  const word = (await card.getByTestId('org-thread-state').first().innerText()).trim()
  expect(word).not.toBe('')
  await expect(older.getByTestId('org-thread-state').first()).toHaveText(word)
  // One lookup for the whole chat's ids, never one per id.
  expect(asked.filter((p) => p.includes('thread-refs')).length).toBeLessThanOrEqual(2)
  // The look every thread card has, and in the chat none of its parts pins to the chat's edge: with half
  // of the card past the chat's end, its field is still at the card's own end.
  await expect(card.getByTestId('org-thread')).toHaveClass(/is-keys-below/)
  const place = () => card.evaluate((el) => {
    const end = el.closest('.session-history')!.getBoundingClientRect().bottom
    const r = el.getBoundingClientRect()
    return { mid: r.top + r.height / 2 - end, cut: r.bottom - end, field: r.bottom - el.querySelector('.is-card-field')!.getBoundingClientRect().bottom }
  })
  await hist.hover()
  await page.mouse.wheel(0, (await place()).mid)
  await expect.poll(async () => Math.abs((await place()).mid)).toBeLessThan(60)
  const gap = await place()
  expect(gap.cut, 'the card runs past the end of the chat').toBeGreaterThan(40)
  expect(gap.field).toBeLessThan(90)
  await card.scrollIntoViewIfNeeded()
  await look(page)
  await shot(page, '01-card-under-reply')

  const url = page.url()
  await newer.getByRole('link', { name: 'open the card' }).click()
  await expect(ref).toHaveAttribute('data-focused', 'true')
  expect(page.url()).toBe(url)
  expect(asked.filter((p) => p.endsWith('/holder'))).toEqual([])
  await expect(page.locator(PANEL)).toBeVisible()
  await look(page)

  // Nobody answered this one yet: opened by his click, what he asked is on it.
  await mentioned.getByTestId('chat-thread-ref-row').click()
  await expect(cardOf(mentioned)).toContainText('When do the seeds arrive?')
  await mentioned.getByTestId('chat-thread-ref-fold').click()
  await expect(mentioned).toHaveAttribute('data-open', 'false')

  await older.getByTestId('chat-thread-ref-row').click()
  await expect(cardOf(older)).toContainText('REFANSWER')
  await look(page)
  await shot(page, '02-older-row-opened')
  await older.getByTestId('chat-thread-ref-fold').click()
  await expect(older).toHaveAttribute('data-open', 'false')

  // The subtask writes again, as its own session does: the card follows with no reload.
  await card.scrollIntoViewIfNeeded()
  const res = await request.patch(`/api/v1/tasks/${ids.child}/threads/${A}`, { data: { reply: UPDATE, state: 'answered' }, headers: { 'x-walnut-caller-sid': ids.childSid } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect(card).toContainText('REFUPDATE', { timeout: 30_000 })
  await look(page)
  await shot(page, '03-card-updated-live')

  // His reply on the card goes to the subtask's thread, never into this chat.
  const field = card.getByTestId('org-thread-box-follow-input').or(card.getByTestId('org-thread-follow-input')).last()
  await field.fill('REFMYREPLY yes, write the three cases down')
  await look(page)
  await field.press('Enter')
  await expect.poll(async () => (await childThread(request, A))?.messages.some((m) => m.text.includes('REFMYREPLY')) ?? false, { timeout: 30_000 }).toBe(true)
  await expect(card).toContainText('REFMYREPLY')
  // The card draws his words as a bubble too: the chat's own rows hold none.
  await expect(hist.locator('.session-msg-user:not([data-testid="thread-ref-card"] *)', { hasText: 'REFMYREPLY' })).toHaveCount(0)
  const leadThreads = ((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ owner?: unknown; messages: Array<{ text: string }> }> }).threads ?? []
  expect(leadThreads.filter((t) => !t.owner).some((t) => t.messages.some((m) => m.text.includes('REFMYREPLY')))).toBe(false)
  await look(page)
  await shot(page, '04-replied')

  await expect(card).toBeVisible()
  expect(page.url()).toBe(url)
  expect(errors).toEqual([])
})

test('a thread that waits on his decision carries its choices, and one pressed here reaches the subtask', async ({ page, request }) => {
  const { hist, errors } = await openLead(page)
  const card = cardOf(refOf(reply(hist, 'REF_DECIDES'), C))
  await expect(card).toContainText('REFQUESTION', { timeout: 30_000 })
  await expect(card).toContainText(CHILD)
  await expect(card.getByRole('button', { name: /Yew/ })).toBeVisible()
  await expect(card.getByRole('button', { name: /Beech/ })).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await look(page)
  await shot(page, '05-decision')
  const url = page.url()
  const sent = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/v1\/tasks\/[^/]+\/threads$/.test(new URL(r.url()).pathname))
  await card.getByRole('button', { name: /Beech/ }).click()
  // It names the decision it answers, so a question changed meanwhile is never answered by it.
  expect((await sent).postDataJSON()).toMatchObject({ thread: C, ask_id: 'ak-00000000ce93' })
  await expect.poll(async () => (await childThread(request, C))?.messages.some((m) => m.text.includes('Beech')) ?? false, { timeout: 30_000 }).toBe(true)
  // Answered, the card stays where it is and says what he chose.
  await expect(card).toContainText(`Hedge plan ${STAMP}`)
  await expect(card).toContainText('Beech')
  expect(page.url()).toBe(url)
  await look(page)
  await shot(page, '06-decided')
  expect(errors).toEqual([])
})

test('a link in the leader\'s Threads list opens the subtask\'s thread over the list', async ({ page }) => {
  const { asked, errors } = await openLead(page)
  await page.locator(PANEL).getByTestId('session-threads-chip').click()
  const own = page.locator(`[data-testid="org-threads"] [data-testid="org-thread"][data-thread-id="${D}"]`)
  await expect(own).toBeVisible({ timeout: 30_000 })
  const link = own.locator(`a.thread-link[data-thread-link="${B}"]`).first()
  if (!(await link.isVisible())) await own.getByTestId('org-thread-head').click()
  const url = page.url()
  await link.click()
  const peek = page.getByTestId('thread-peek')
  await expect(peek).toContainText(`Seed order ${STAMP}`, { timeout: 30_000 })
  await expect(peek).toContainText(CHILD)
  expect(asked.filter((p) => p.endsWith('/holder'))).toEqual([])
  expect(page.url()).toBe(url)
  await expect(own).toBeVisible()
  await look(page)
  await shot(page, '07-over-the-list')
  // Over the list he clicked in, never over the chat beside it, and its own key closes it.
  const [float, list] = await Promise.all([peek.boundingBox(), own.locator('xpath=ancestor::*[@data-testid="session-threads-pane"]').boundingBox()])
  expect(float!.x).toBeGreaterThanOrEqual(list!.x - 1)
  expect(float!.x + float!.width).toBeLessThanOrEqual(list!.x + list!.width + 1)
  // A short list never cuts it: its last line (the card's own keys) is inside the box without scrolling.
  expect(await peek.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  await peek.getByTestId('thread-peek-close').click()
  await expect(peek).toHaveCount(0)
  await link.click()
  await expect(peek).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(peek).toHaveCount(0)
  // Its task's name is the way there, and the card does not stay over the chat it opened.
  await link.click()
  await peek.getByTestId('thread-ref-owner').click()
  await expect(page.locator(`.session-panel[data-session-id="${ids.childSid}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expect(peek).toHaveCount(0)
  expect(errors).toEqual([])
})

test('at phone width the card stays inside the window', async ({ page }) => {
  const { hist, errors } = await openLead(page, { width: 390, height: 800 })
  const card = refOf(reply(hist, 'REF_NEWER'), A)
  await expect(cardOf(card)).toContainText('REF', { timeout: 30_000 })
  await card.scrollIntoViewIfNeeded()
  const fit = await card.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const over = [...el.querySelectorAll<HTMLElement>('button, textarea, .org-thread')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > r.right + 1 || b.left < r.left - 1) })
    return { right: Math.round(r.right), left: Math.round(r.left), width: window.innerWidth, over: over.map((e) => e.textContent) }
  })
  expect(fit.right).toBeLessThanOrEqual(fit.width)
  expect(fit.left).toBeGreaterThanOrEqual(0)
  expect(fit.over).toEqual([])
  // The fold key stands in the line that names the task, not on the card under it.
  const lines = await card.evaluate((el) => {
    const mid = (sel: string) => { const b = el.querySelector(sel)!.getBoundingClientRect(); return b.top + b.height / 2 }
    return Math.abs(mid('[data-testid="chat-thread-ref-fold"]') - mid('[data-testid="thread-ref-from"]'))
  })
  expect(lines).toBeLessThanOrEqual(4)
  await look(page)
  await shot(page, '08-phone')
  expect(errors).toEqual([])
})

test('the task name on the card opens the subtask', async ({ page }) => {
  const { hist } = await openLead(page)
  const card = cardOf(refOf(reply(hist, 'REF_NEWER'), A))
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByTestId('thread-ref-owner').click()
  await expect(page.locator(`.session-panel[data-session-id="${ids.childSid}"]`).first()).toBeVisible({ timeout: 30_000 })
  await look(page)
})
