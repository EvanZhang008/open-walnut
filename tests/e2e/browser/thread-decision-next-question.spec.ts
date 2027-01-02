/**
 * The words he writes for a question belong to that question, in every view that asks it (2026-12-26, a review of the two kinds
 * of threads: "yes" written to one question went out as the answer to the next). He begins an answer and leaves; the agent asks
 * another question in its place; he comes back. The new question's field is empty, his words stand under it in a field of their
 * own that says their question is no longer open, and go as a reply: the new question still waits. A card of a task below draws
 * the same field, and has the keys he types on with after his answer. The card above a chat, whose room is bounded, draws them in every
 * room too. Real server, real keys, invented garden words.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIGHT_RUN, timeBy } from './card-look-run'
import { closeMenus, pickCards, pickMode } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { mainComposer } from './threads-helpers'
import { answerTaskList } from './task-list-stub'
import { beforeAnySend } from './sent-row-time'
import { framesDrawn } from './thread-close-motion-helpers'
import { openEndField } from './thread-end-field'
import { FULL, stubEngine, useSyntheticMic } from './stt-failure-helpers'
import { cardOpenLine, stripCardTags } from '../../../src/lib/card-tag'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.MY_OUT ?? 'test-results/next-question'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep', 'threads_pop_up']
const CHAT_ON = [...PAGE_ON, 'top_thread', 'threads_chat_cards', 'threads_modes', 'reply_thread_line']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask', 'threads_pop_up', 'threads_layers'].map((k) => [k, true]))
const SIZES = [[1568, 995], [390, 844]] as const
const VIEWS = ['list', 'time', 'conversation', 'above the chat', 'in the chat'] as const
type View = typeof VIEWS[number]
const CASES = VIEWS.flatMap((view, v) => SIZES.map(([w, h], s) => ({ view, w, h, n: `${v}${s}` })))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const FIRST = { ask: 'Pine bark or oak bark?', said: 'Both are in the yard.', options: ['Pine', 'Oak'] }, SECOND = { ask: 'May I dig out the old rose bed?', said: 'It has not flowered for three years.', options: ['Dig it out', 'Leave it'] }
const WORDS = 'Yes, the coarse one please', MORE = ', two bags', ANSWER = 'Leave it for one more year', NEXT = 'and feed it in March'
const idOf = (n: string) => `th-0000c3${n}0000`
/** A thread that asks `q`, put `min` minutes ago. */
const asking = (n: string, q: typeof FIRST, min: number, more: object = {}) => ({
  id: idOf(n), title: `Rose bed ${n} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(min), latest: q.said, state: 'needs', ask: q.ask, askId: `ask-${n}-${q.options[0]}`, needsAt: at(min), reply: q.said, replyAt: at(min),
  options: q.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only he knows the garden',
  messages: [{ id: `tm-0000c3${n}0001`, at: at(50), text: 'what about the rose bed', via: 'chat', sid: MOCK_SESSION_ID, req: 1, round: 'A', readsNothing: true, replies: [{ name: q === FIRST ? 'A1' : 'A2', id: `rp-0000c3${n}00${q === FIRST ? 1 : 2}0`, at: at(min), filedAt: at(min), placed: true, kind: 'ask', from: 'ask', text: q.said, ask: q.ask, options: q.options, askId: `ask-${n}-${q.options[0]}` }] }], ...more,
})
const made: string[] = []
let release: RestoreServerFlags | undefined, home = ''
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  home = (await discoverBrowserFixture(PORT)).walnutHome
  release = await holdServerFlags(request, home, SERVER_ON)
  fs.mkdirSync(STILLS, { recursive: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function leadOf(request: APIRequestContext, name: string): Promise<string> {
  const project = `Roses ${name} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Tidy the roses', project, source: 'local' })).task.id)
  const { id } = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task
  made.push(id)
  return id
}
type Row = { id: string; state: string; ask?: string; messages: Array<{ text: string; re?: string; answers?: unknown; onQuestion?: { askId?: string } }> }
const stored = async (request: APIRequestContext, task: string, id: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)

/** The page with the view drawn, and thread `n`'s card on it. */
async function drawView(page: Page, view: View, task: string, sid: string, n: string, size: { width: number; height: number }): Promise<Locator> {
  const chat = view === 'above the chat' || view === 'in the chat'
  if (!chat) {
    await page.setViewportSize(size)
    await isolateUiPrefs(page)
    await pinPageFlags(page, [...PAGE_ON, 'threads_card_view'], [])
    await seedColumns(page, [sid])
    await loadHome(page)
    const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
    await expect(pane.getByTestId('org-thread').or(pane.getByTestId('thread-time-item')).first()).toBeVisible({ timeout: 60_000 })
    await pane.getByTestId(view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (view !== 'list') await timeBy(pane, view === 'time' ? 'thread' : 'conversation')
    return pane.locator(view === 'conversation' ? `[data-testid="thread-time-item"][data-thread-id="${idOf(n)}"]` : `[data-testid="org-thread"][data-thread-id="${idOf(n)}"]:not([data-copy])`).first()
  }
  const written = [cardOpenLine(idOf(n)), 'The rose bed needs a word from you.', `<walnut-card thread="${idOf(n)}" state="needs" latest="The rose bed"/>`].join('\n')
  const rows = [{ role: 'user', text: `NQ_ASK what about the rose bed? ${STAMP}`, timestamp: beforeAnySend(at(51)), msgId: 'nq-u' }, { role: 'assistant', text: stripCardTags(written), timestamp: at(12), msgId: 'nq-a' }]
  await pinPageFlags(page, CHAT_ON, [])
  await mockSession(page, rows, 'idle', undefined, { taskId: task, project: `Roses ${n} ${STAMP}` })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(r.msgId === 'nq-a' ? { rawText: written } : {}) })), cursor: rows.length, delta: false } })
  })
  // The lead's task holds the mocked session: his answer goes there, as in his chat.
  const tasks = ((await (await page.request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }).tasks
  await answerTaskList(page, () => tasks.map((t) => (t.id === task ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('NQ_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  if (view === 'in the chat') await pickCards(page, panel); else await pickMode(page, panel, 'on')
  await closeMenus(page)
  await page.setViewportSize(size)
  return view === 'in the chat' ? hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${idOf(n)}"]`).first() : panel.getByTestId('top-thread').locator(`[data-thread-id="${idOf(n)}"]`).first()
}

for (const { view, w, h, n } of CASES) test(`his words for one question never answer the next: ${view}, ${w}`, async ({ page: first, context, request }) => {
  test.setTimeout(300_000)
  let page = first
  const task = await leadOf(request, n), chat = view === 'above the chat' || view === 'in the chat'
  const still = (name: string) => page.screenshot({ path: `${STILLS}/next-${view.replaceAll(' ', '-')}-${w}-${name}.png`, animations: 'disabled' })
  writeLeadThreads(home, task, [asking(n, FIRST, 15)])
  const sid = chat ? MOCK_SESSION_ID : await startNode(request, task)
  if (!chat) await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const look = () => drawView(page, view, task, sid, n, { width: w, height: h })
  const decision = (card: Locator) => card.locator('.org-thread-box-choices, .ask-card-answer, [data-decision-box]').locator('textarea').first()
  const fields = (card: Locator) => card.locator('textarea').evaluateAll((all) => all.filter((x) => x.getClientRects().length).map((x) => (x as HTMLTextAreaElement).value))

  let card = await look()
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await decision(card).click()
  await page.keyboard.type(WORDS)
  const key = await decision(card).getAttribute('data-draft-key')
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key!)).toContain(WORDS)
  await still('1-draft')

  // He leaves, and the agent asks another thing in its place.
  await page.close()
  writeLeadThreads(home, task, [asking(n, SECOND, 5)])
  page = await context.newPage()
  card = await look()
  await expect(card).toContainText(SECOND.ask, { timeout: 60_000 })
  await expect.poll(() => fields(card), 'the new question has his words for none').toEqual(['', WORDS])
  await expect(decision(card)).toHaveValue('')
  await expect(card).toContainText('no longer open')
  await decision(card).scrollIntoViewIfNeeded()
  // Under the question, over nothing of it (2026-12-26: drawn over its options in the List).
  expect(await card.evaluate((el) => {
    const all = [...el.querySelectorAll('textarea')].filter((x) => x.getClientRects().length), left = all.at(-1)!.closest('.wn-input, .chat-input-box')!.getBoundingClientRect().top
    return [...el.querySelectorAll('[data-testid="org-answer-option"], .org-thread-box-choices, .org-thread-entry-meta')].filter((x) => x.getBoundingClientRect().bottom > left + 1).map((x) => x.className)
  })).toEqual([])
  await still('2-next-question')

  // They go as a reply, and the question he never answered waits on.
  if (!chat) {
    await card.locator('textarea').last().click()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, task, idOf(n)))?.messages.filter((m) => m.text === WORDS).map((m) => [!!m.re, m.answers]), { timeout: 30_000 }).toEqual([[true, undefined]])
    expect((await stored(request, task, idOf(n)))?.state).toBe('needs')
    await expect(card.getByTestId('org-answer-option').first()).toBeEnabled()
    await still('3-went-as-a-reply')
  }
})

// The card above a chat stands in a bounded room, down to that of a short window. The question is replaced while he writes: his card stays, says
// so, and the new one waits behind the bar's key. He folds the card and opens it: the new one and its field are in sight, his words with them, or,
// where there is no room for one more field, a key in the bar that opens the card with them.
/** He moves on from the card on show: folded, and opened again. */
async function foldAndShow(page: Page): Promise<void> {
  await page.getByTestId('top-thread-hide').click()
  await page.getByTestId('top-thread-show').click()
}
const ROOMS = [[1568, 995, true], [1280, 640, false], [390, 844, true], [390, 560, false]] as const
for (const [i, [w, h, roomy]] of ROOMS.entries()) test(`above the chat, the question is replaced as he types: his words are in sight or one press away, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `7${i}`, task = await leadOf(request, n)
  writeLeadThreads(home, task, [asking(n, FIRST, 15)])
  // The question is the lead's own to replace, by its session; the page has the mocked chat.
  await startNode(request, task)
  const card = await drawView(page, 'above the chat', task, MOCK_SESSION_ID, n, { width: w, height: h })
  const decision = card.locator('.org-thread-box-choices textarea'), left = card.locator('.org-thread-words-left'), key = page.getByTestId('top-thread-unsent')
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await expect(key).toHaveCount(0)
  await decision.click()
  await page.keyboard.type(WORDS)
  // Another question alone leaves the first waiting (the test below): this one takes its place, by its id.
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options, supersedes: [`ask-${n}-${FIRST.options[0]}`] })
  const waits = page.getByTestId('top-thread-more-asked')
  await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
  // He types on, in the field he is in, under the question he answers.
  await page.keyboard.type(MORE, { delay: 20 })
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/replaced-${w}x${h}.png`, animations: 'disabled' })
  await expect(decision).toHaveValue(WORDS + MORE)
  await expect(decision).toBeFocused()
  await expect(decision).toBeInViewport({ ratio: 1 })
  await expect(waits).toBeInViewport({ ratio: 1 })
  await expect(card).toContainText(FIRST.ask)
  await expect(card).not.toContainText(SECOND.ask)
  for (const o of await card.getByTestId('org-answer-option').all()) await expect(o).toBeDisabled()
  // He goes on: the new question, and his words for the old one under it.
  await foldAndShow(page)
  await expect(card).toContainText(SECOND.ask)
  await expect(decision).toHaveValue('')
  await expect(left.locator('textarea')).toHaveValue(WORDS + MORE)
  // In sight as it stands, with no scroll of his: what is at a third of each is that thing itself.
  const seen = (at: Locator) => at.evaluate((el) => { const r = el.getBoundingClientRect(), on = document.elementFromPoint(r.x + r.width / 3, r.y + r.height / 2); return !!on && (el.contains(on) || on.contains(el)) && r.height > 0 && on.closest('.session-top') !== null })
  const question = card.getByText(SECOND.ask).filter({ visible: true }).first()
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/live-${w}x${h}.png`, animations: 'disabled' })
  expect(await seen(question), 'the new question').toBe(true)
  if (roomy) { expect(await seen(left.locator('textarea')), 'his words').toBe(true); await expect(left).toContainText('no longer open'); expect(await seen(decision), 'its field').toBe(true); return expect(key).toHaveCount(0) }
  // Elsewhere, he has the question and its field, and a key to his words.
  await mainComposer(page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)).click()
  await expect(key).toBeVisible()
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/live-${w}x${h}-left.png`, animations: 'disabled' })
  expect([await seen(question), await seen(decision), await seen(key)], 'the new question, its field, the key to his words').toEqual([true, true, true])
  await key.click()
  const whole = page.locator(`[data-testid="org-thread"][data-thread-id="${idOf(n)}"]`).locator('textarea').filter({ visible: true })
  await expect.poll(() => whole.evaluateAll((all) => all.map((x) => (x as HTMLTextAreaElement).value)), { timeout: 30_000 }).toContain(WORDS + MORE)
  await page.screenshot({ path: `${STILLS}/live-${w}x${h}-whole.png`, animations: 'disabled' })
})

/** Each question as the server keeps it: waiting, or how he answered it. */
const kept = async (request: APIRequestContext, task: string, n: string) => {
  const t = await stored(request, task, idOf(n)) as unknown as { messages: Array<{ replies?: Array<{ ask?: string; acted?: { how: string } }> }> }, all = t.messages.flatMap((m) => m.replies ?? [])
  return [FIRST, SECOND].map((q) => all.filter((r) => r.ask === q.ask).map((r) => r.acted?.how ?? 'waits'))
}
/** The chat of the lead's own session with these threads above it: its panel, and the card of the first one. */
async function aboveChat(page: Page, request: APIRequestContext, task: string, threads: Array<{ id: string }>, [width, height]: readonly [number, number]): Promise<{ panel: Locator; card: Locator }> {
  writeLeadThreads(home, task, threads)
  const sid = await startNode(request, task)
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, CHAT_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  return { panel, card: panel.getByTestId('top-thread').locator(`[data-thread-id="${threads[0]!.id}"]`).first() }
}
/** What stands past the edge of the card above the chat, or is cut in it: his field, its Acknowledge, and each option, by how far (px). An option may wait under a scroll of the options' own where the window is low (`scrolls`), but never half of the first. */
const outside = (panel: Locator, scrolls: boolean) => panel.getByTestId('session-top').evaluate((top, low) => {
  const card = top.querySelector('.top-thread')!.getBoundingClientRect(), box = card.bottom < top.getBoundingClientRect().bottom ? top.getBoundingClientRect() : card, out: string[] = []
  const edge = Math.min(box.bottom, [...top.querySelectorAll('.top-thread-list > .org-thread')].map((x) => x.getBoundingClientRect().bottom)[0]!)
  const say = (name: string, el: Element | null | undefined, inside = edge) => { const r = el?.getBoundingClientRect(); if (!r?.height) out.push(`${name}: not drawn`); else if (r.bottom > inside + 1) out.push(`${name}: ${Math.round(r.bottom - inside)} px past`) }
  say('field', top.querySelector('.org-thread-box-choices textarea'))
  say('Acknowledge', [...top.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Acknowledge' && b.getClientRects().length))
  const options = [...top.querySelectorAll('[data-testid="org-answer-option"]')], cut = top.querySelector('.org-answer-options')!.getBoundingClientRect().bottom
  // The lowest window draws none of them: the bar's key says how many and opens them.
  if (low && options.every((o) => !o.getClientRects().length) && /\d choices/.test(top.querySelector('.top-thread-bar')?.textContent ?? '')) return out
  options.slice(0, low ? 1 : undefined).forEach((o, i) => say(`option ${i + 1}`, o, Math.min(edge, cut)))
  return out
}, scrolls)
/** He is through with the card: his caret in the chat's own field, his pointer there too. */
const leaves = async (page: Page, panel: Locator): Promise<void> => { await mainComposer(panel).click() }
const fieldOf = (card: Locator) => card.locator('.org-thread-box-choices textarea')
const reads = (at: Locator) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round) })

// The lead's real session, so his answer goes where it goes for him, and what the server keeps of both questions is read.
for (const [i, [w, h]] of ROOMS.entries()) test(`above the chat, another question comes as he answers: the card stays on his, the bar says another waits, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `6${i}`, task = await leadOf(request, n)
  const { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15)], [w, h])
  const field = fieldOf(card), more = panel.getByTestId('top-thread-more-asked')
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await field.click()
  await page.keyboard.type(WORDS)
  // He stops to think: longer than the caret is kept by his last letter (utils/composer-caret-keep.ts KEEP_MS).
  await page.keyboard.press('Shift', { delay: 2_500 })
  await framesDrawn(page, 4)
  const stood = await reads(field)
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options })
  expect(await kept(request, task, n), 'the first question stays open beside the second').toEqual([['waits'], ['waits']])
  await expect(more).toContainText('1 more waits on you', { timeout: 30_000 })
  await page.keyboard.type(MORE, { delay: 20 })
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/both-${w}x${h}.png`, animations: 'disabled' })
  // The question he answers, its options, his words and his caret: all where they were, and nothing of the other one.
  const his = async () => {
    await expect(field).toHaveValue(WORDS + MORE)
    await expect(card).toContainText(FIRST.ask)
    await expect(card.getByTestId('org-answer-option')).toHaveText(FIRST.options.map((o) => new RegExp(o)))
    await expect(card).not.toContainText(SECOND.ask)
    // The lighter card's field stands in the line of its key: on a phone his own words fill it to the card's height, to the pixel.
    for (const [i, px] of (await reads(field)).entries()) expect(Math.abs(px - stood[i]!), 'the field where it stood').toBeLessThanOrEqual(LIGHT_RUN ? 1 : 0)
  }
  await his()
  await expect(field).toBeFocused()
  // He looks elsewhere with his words unsent: it waits for him, and he comes back to it.
  await mainComposer(panel).click()
  await page.keyboard.press('Shift', { delay: 1_500 })
  await his()
  await field.click()
  // Sent, they answer the question they are for, and the other one comes.
  await page.keyboard.press('Enter')
  await expect.poll(async () => [(await stored(request, task, idOf(n)))?.messages.filter((m) => m.text === WORDS + MORE).length, ...await kept(request, task, n)], { timeout: 30_000 }).toEqual([1, ['reply'], ['waits']])
  await expect(card.getByText(SECOND.ask).filter({ visible: true }).first()).toBeInViewport({ ratio: 1, timeout: 30_000 })
  await expect(card.getByTestId('org-answer-option').first()).toBeEnabled()
  await expect(more).toHaveCount(0)
  await expect(field).toHaveValue('')
  // The whole of what he is asked next stands in the card, as it comes and once it is at rest.
  await framesDrawn(page, 4)
  const asItComes = await outside(panel, h < 900)
  await page.screenshot({ path: `${STILLS}/both-${w}x${h}-sent.png`, animations: 'disabled' })
  expect(asItComes, 'out of the card as it comes').toEqual([])
  await page.keyboard.press('Shift', { delay: 1_000 })
  await page.screenshot({ path: `${STILLS}/both-${w}x${h}-rest.png`, animations: 'disabled' })
  expect(await outside(panel, h < 900), 'out of the card a second later').toEqual([])
})

// He answered, the agent replied, and his caret stands in the card's own field, where he may write on. A question comes: the answer he reads stays,
// and the question waits behind the bar's key. It comes forward by itself once he left the card, and stands whole in it.
const AFTER = [[1568, 700], [1280, 700], [390, 844]] as const, REPLIED = 'Pine bark keeps the soil damp.'
/** The card after his answer and the agent's reply to it, his caret in its own field; the rows of the chat under it, by where they stand. */
async function answeredAndReplied(page: Page, request: APIRequestContext, n: string, size: readonly [number, number]) {
  const task = await leadOf(request, n), { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15)], size)
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await fieldOf(card).click()
  await page.keyboard.type(WORDS)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await kept(request, task, n))[0], { timeout: 30_000 }).toEqual(['reply'])
  // The agent has his words: what it writes while they wait in its session's queue answers none of them, and its next question is then refused (`returned_ask`).
  await expect(panel.locator('.session-history')).toContainText(`processed your message: ${WORDS}`, { timeout: 30_000 })
  await nodeSays(request, task, idOf(n), { state: 'answered', reply: REPLIED })
  await expect(card).toContainText(REPLIED, { timeout: 30_000 })
  // On the lighter card that field is the last row of the Request.
  const foot = LIGHT_RUN ? card.locator('.org-request-foot.is-own textarea') : card.getByPlaceholder('Anything else for this thread?')
  await expect(foot).toBeFocused({ timeout: 30_000 })
  await page.keyboard.press('Shift', { delay: 2_500 })
  const rows = () => panel.locator('.session-history [data-msg-index]').evaluateAll((all) => all.map((x) => Math.round(x.getBoundingClientRect().top)))
  return { task, panel, card, foot, rows, asks: () => asksDig(request, task, n) }
}
for (const [i, [w, h]] of AFTER.entries()) test(`above the chat, a question comes after the reply to his answer, his caret in the card: it waits, and stands whole once he left, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const { panel, card, foot, rows, asks } = await answeredAndReplied(page, request, `d${i}`, [w, h])
  await framesDrawn(page, 4)
  const stood = await rows()
  await page.screenshot({ path: `${STILLS}/after-${w}x${h}-1-replied.png`, animations: 'disabled' })
  await asks()
  const waits = panel.getByTestId('top-thread-more-asked')
  await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
  // Longer than the card asks itself whether he is on it (org/on-card.ts LOOK_MS).
  await page.keyboard.press('Shift', { delay: 1_500 })
  await page.screenshot({ path: `${STILLS}/after-${w}x${h}-2-waits.png`, animations: 'disabled' })
  await expect(waits).toBeInViewport({ ratio: 1 })
  await expect(card).toContainText(REPLIED)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(0)
  await expect(foot).toBeFocused()
  expect.soft(await rows(), 'the chat under it').toEqual(stood)
  await leaves(page, panel)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 10_000 })
  await expect(waits).toHaveCount(0)
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/after-${w}x${h}-2-asked.png`, animations: 'disabled' })
  // Every option is whole: the half has room for them.
  expect.soft(await outside(panel, false), 'out of the card').toEqual([])
  await expect.soft(card.getByText(SECOND.ask).filter({ visible: true }).first()).toBeInViewport({ ratio: 1 })
  await expect.soft(foot).toHaveCount(0)
  const [room, tall] = await panel.getByTestId('session-top').evaluate((el) => [window.innerHeight / 2, el.getBoundingClientRect().height])
  expect.soft(tall, 'half the window at most').toBeLessThanOrEqual(room!)
  await fieldOf(card).click()
  await page.keyboard.type(NEXT, { delay: 20 })
  await expect(fieldOf(card), 'what he types answers what he sees').toHaveValue(NEXT)
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/after-${w}x${h}-3-typed.png`, animations: 'disabled' })
})

// Anything of his in the card's own field keeps the card as it is, his caret in it; the question comes once he sent it, or emptied the field and left.
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
for (const [i, holds] of (['a word', 'letters an input method composes', 'a picture', 'a recording'] as const).entries()) test(`above the chat, a question comes while the card's own field holds ${holds}: he goes on there, and the question comes once he is through`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const voice = holds === 'a recording'
  if (voice) await useSyntheticMic(page)
  const engine = voice ? await stubEngine(page, '') : null, n = `c${i}`, size = AFTER[i % AFTER.length]!
  const { task, panel, card, foot, asks } = await answeredAndReplied(page, request, n, size), ime = await page.context().newCDPSession(page)
  const own = LIGHT_RUN ? card.locator('.org-request-foot.is-own') : card.locator('.org-thread-follow').filter({ has: page.getByPlaceholder('Anything else for this thread?') }), mic = own.locator('.mic-btn'), answer = fieldOf(card)
  if (holds === 'a word') await page.keyboard.type(MORE)
  else if (holds === 'letters an input method composes') await ime.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
  else if (holds === 'a picture') { await own.getByTestId('composer-file-input').first().setInputFiles({ name: 'bark.png', mimeType: 'image/png', buffer: DOT }); await expect(own.locator('.chat-attachment-list, img').first()).toBeVisible() }
  else { await mic.click(); await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 }); await foot.focus() }
  const words = await foot.inputValue()
  await asks()
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  // Longer than the card asks itself whether he is on it (org/on-card.ts LOOK_MS).
  await framesDrawn(page, 90)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(0)
  await page.screenshot({ path: `${STILLS}/holds-${i}-1-asked.png`, animations: 'disabled' })
  await expect(foot, 'his caret where he writes').toBeFocused()
  await expect(foot).toHaveValue(words)
  await expect(foot).toBeInViewport({ ratio: 1 })
  if (holds === 'a word') {
    await page.keyboard.press('Enter')
    await expect.poll(async () => [(await stored(request, task, idOf(n)))?.messages.filter((m) => m.text === MORE.trim()).map((m) => m.answers), (await kept(request, task, n))[1]], { timeout: 30_000 }).toEqual([[undefined], ['waits']])
  } else if (holds === 'letters an input method composes') await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  else if (holds === 'a picture') await own.getByRole('button', { name: /remove/i }).first().click()
  else {
    engine!.phase = 'recovered'
    await mic.click()
    await expect(foot, 'his spoken words, in the field he spoke into').toHaveValue(FULL, { timeout: 20_000 })
    // The last of what he said is written in: nothing comes after he empties the field.
    await expect(own.locator('[data-at-work]')).toHaveCount(0, { timeout: 20_000 })
    await foot.press('ControlOrMeta+a')
    await page.keyboard.press('Delete')
  }
  if (holds !== 'a word') await leaves(page, panel)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 15_000 })
  await expect(card.getByTestId('org-answer-option').first()).toBeEnabled()
  await expect(answer).toHaveValue('')
  await answer.click()
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/holds-${i}-2-empty.png`, animations: 'disabled' })
  expect(await outside(panel, false), 'out of the card').toEqual([])
  await page.keyboard.type(NEXT, { delay: 20 })
  await expect(answer).toHaveValue(NEXT)
})

/** A card whose agent is done, its answer unread. */
const doneCard = (n: string, more: object = {}, answer: object = {}) => ({
  id: idOf(n), title: `Rose bed ${n} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(5), latest: REPLIED, state: 'done', doneAt: at(5), reply: REPLIED, replyAt: at(5),
  messages: [{ id: `tm-0000c3${n}0001`, at: at(50), text: 'what about the rose bed', via: 'chat', sid: MOCK_SESSION_ID, req: 1, round: 'A', readsNothing: true, replies: [{ name: 'A1', id: `rp-0000c3${n}0010`, at: at(5), filedAt: at(5), placed: true, kind: 'answer', from: 'answer', text: REPLIED, ...answer }] }], ...more,
})
const asksDig = (request: APIRequestContext, task: string, n: string) => nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options, user_kind: 'user_own', user_kind_why: 'Only he knows the garden' })
/** What he sent is a message of its own, and the question waits on. */
async function staysAsked(request: APIRequestContext, task: string, n: string): Promise<void> {
  const went = async () => ((await stored(request, task, idOf(n)))?.messages ?? []).filter((m) => m.text === 'Leave it by the shed')
  await expect.poll(async () => (await went()).length, { timeout: 30_000 }).toBe(1)
  expect((await went()).map((m) => [m.answers, m.onQuestion])).toEqual([[undefined, undefined]])
  expect((await kept(request, task, n))[1], 'the question waits').toEqual(['waits'])
  expect((await stored(request, task, idOf(n)))?.state).toBe('needs')
}
// What he began before the question came answers nothing he had not seen, however he comes to send it.
const BEGAN = ['at once', 'after he left the field and came back', 'after a reload'] as const
/** He finishes the words he began in `foot` and sends them: they are his message, and the question asked since waits on. */
async function finishes(page: Page, request: APIRequestContext, task: string, n: string, foot: Locator, options: Locator): Promise<void> {
  await expect(foot).toHaveValue('Leave it')
  await foot.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' by the shed', { delay: 20 })
  await expect(foot).toHaveValue('Leave it by the shed')
  await page.keyboard.press('Enter')
  await staysAsked(request, task, n)
  await expect(options, 'the question is his to answer').toHaveCount(2, { timeout: 15_000 })
  await expect(options.first()).toBeEnabled()
}
for (const [i, how] of BEGAN.entries()) for (const [k, size] of ([AFTER[0], AFTER[2]] as const).entries()) test(`above the chat, half a sentence in the card's own field is finished after a question came, and sent ${how}: the question waits on, ${size[0]}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `a${i * 2 + k}`, { task, panel, card, foot, asks } = await answeredAndReplied(page, request, n, size)
  const options = card.getByTestId('org-answer-option')
  await page.keyboard.type('Leave it', { delay: 20 })
  await asks()
  await expect(panel.getByTestId('top-thread-more-asked')).toBeVisible({ timeout: 30_000 })
  if (how === 'after he left the field and came back') {
    await leaves(page, panel)
    // Longer than the card asks itself whether he is on it (org/on-card.ts LOOK_MS).
    await page.keyboard.press('Shift', { delay: 1_500 })
  } else if (how === 'after a reload') {
    await page.reload()
    await expect(options).toHaveCount(2, { timeout: 60_000 })
  }
  if (how !== 'after a reload') await expect(options, 'his words in the field keep the card').toHaveCount(0)
  await page.screenshot({ path: `${STILLS}/began-before-${i}-${size[0]}-1.png`, animations: 'disabled' })
  await finishes(page, request, task, n, foot, options)
  await page.screenshot({ path: `${STILLS}/began-before-${i}-${size[0]}-2.png`, animations: 'disabled' })
})
for (const [i, how] of BEGAN.entries()) for (const [k, [w, h]] of SIZES.entries()) test(`in the List, half a sentence in the Reply under an answer is finished after a question came, and sent ${how}: the question waits on, ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `b${i * 2 + k}`, task = await leadOf(request, n)
  writeLeadThreads(home, task, [doneCard(n)])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const card = await drawView(page, 'list', task, sid, n, { width: w, height: h }), options = card.getByTestId('org-answer-option'), foot = await openEndField(card)
  await foot.click()
  await page.keyboard.type('Leave it', { delay: 20 })
  const key = (await foot.getAttribute('data-draft-key'))!, his = card.locator(`textarea[data-draft-key="${key}"]`)
  await asksDig(request, task, n)
  await expect(options).toHaveCount(2, { timeout: 30_000 })
  await expect(his, 'his caret where he writes').toBeFocused()
  if (how === 'after he left the field and came back') await his.evaluate((el) => (el as HTMLTextAreaElement).blur())
  else if (how === 'after a reload') {
    await expect.poll(() => page.evaluate((x) => localStorage.getItem(x), key)).toContain('Leave it')
    await page.reload()
    await expect(options).toHaveCount(2, { timeout: 60_000 })
  }
  await page.screenshot({ path: `${STILLS}/began-list-${i}-${w}-1.png`, animations: 'disabled' })
  await finishes(page, request, task, n, his, options)
  await page.screenshot({ path: `${STILLS}/began-list-${i}-${w}-2.png`, animations: 'disabled' })
})
// The question is asked and his page has not been told as he sends. On a card with nothing left to answer no box takes his words, so the send names no
// place: the server alone can tell that they were begun before the question.
for (const [k, [w, h]] of SIZES.entries()) test(`in the List, words on a card he is through with go out as a question comes, before the page has it: the question waits on, ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `f${k}`, task = await leadOf(request, n), read = at(3)
  writeLeadThreads(home, task, [doneCard(n, { ackedAt: read }, { acted: { how: 'ack', at: read } }), asking(`e${k}`, FIRST, 15)])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const card = await drawView(page, 'list', task, sid, n, { width: w, height: h }), options = card.getByTestId('org-answer-option')
  // He is through with it: one line in a group that starts shut.
  await page.getByTestId('org-thread-group-head').filter({ hasText: 'WIP' }).click({ timeout: 15_000 })
  const line = page.locator(`.org-thread-folded[data-thread-id="${idOf(n)}"]`)
  await expect(line.or(card).first()).toBeVisible({ timeout: 15_000 })
  if (await line.count()) await line.getByTestId('org-thread-show').click({ timeout: 15_000 })
  const foot = await openEndField(card)
  await foot.click()
  await page.keyboard.type('Leave it', { delay: 20 })
  let tell = () => {}
  const told = new Promise<void>((go) => { tell = go })
  await page.route(`**/api/v1/tasks/${task}/threads?**`, async (route) => { await told; await route.fallback() })
  await asksDig(request, task, n)
  await page.keyboard.type(' by the shed', { delay: 20 })
  await expect(options, 'the page has no question yet').toHaveCount(0)
  await page.keyboard.press('Enter')
  await staysAsked(request, task, n)
  tell()
  await expect(options, 'the question is his to answer').toHaveCount(2, { timeout: 30_000 })
  await expect(options.first()).toBeEnabled()
  await page.screenshot({ path: `${STILLS}/began-untold-${w}.png`, animations: 'disabled' })
})

// He read the first question to its end: the words and the options of the next one start at their top all the same.
for (const [i, [w, h]] of ([[1568, 700], [390, 700]] as const).entries()) test(`above the chat, he scrolled the question he answers, and the next one is read from its start, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `e${i}`, task = await leadOf(request, n), long = Array.from({ length: 14 }, (_, k) => `Row ${k + 1} of the bed needs its own look at the soil and the light.`).join('\n\n')
  const { panel, card } = await aboveChat(page, request, task, [asking(n, { ...FIRST, said: long }, 15)], [w, h])
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await fieldOf(card).click()
  await page.keyboard.type(WORDS)
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: `${SECOND.said}\n\n${long}`, options: SECOND.options })
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  const places = (to?: number) => panel.getByTestId('top-thread').evaluate((el, y) => [...el.querySelectorAll<HTMLElement>('*')]
    .filter((b) => b.tagName !== 'TEXTAREA' && b.scrollHeight > b.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(b).overflowY)).map((b) => { if (y !== undefined) b.scrollTop = y; return Math.round(b.scrollTop) }), to)
  expect(Math.max(...await places(9_999)), 'there is something to scroll').toBeGreaterThan(20)
  await framesDrawn(page, 4)
  await page.keyboard.press('Enter')
  await expect(card.getByText(SECOND.ask).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-answer-option').first()).toBeEnabled({ timeout: 30_000 })
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/scrolled-${w}x${h}-next.png`, animations: 'disabled' })
  expect((await places()).filter((y) => y > 0), 'a part that starts in its middle').toEqual([])
})

for (const [i, [w, h]] of ([[1568, 995], [1280, 640], [390, 844], [390, 700]] as const).entries()) test(`above the chat, a long answer grows its field and leaves the first option whole, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(120_000)
  const n = `3${i}`, task = await leadOf(request, n), { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15)], [w, h]), field = fieldOf(card)
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await field.click()
  await framesDrawn(page, 4)
  const stands = () => panel.getByTestId('session-top').evaluate((top) => {
    const at = (el: Element) => el.getBoundingClientRect(), options = [...top.querySelectorAll('[data-testid="org-answer-option"]')].map(at), end = at(top.querySelector('.org-answer-options')!).bottom, f = top.querySelector<HTMLTextAreaElement>('.org-thread-box-choices textarea')!
    return { question: Math.round(at(top.querySelector('.org-thread-decision-question')!).top), first: Math.round(end - options[0]!.bottom), next: Math.round(end - options[1]!.top), lines: Math.floor((f.clientHeight - parseFloat(getComputedStyle(f).paddingTop) - parseFloat(getComputedStyle(f).paddingBottom) + 1) / parseFloat(getComputedStyle(f).lineHeight)), card: Math.round(at(top.querySelector('.top-thread')!).height) }
  })
  const before = await stands()
  for (let k = 0; k < 6; k++) {
    await page.keyboard.type(`${WORDS}, two bags of it for the path, and one more. `)
    await framesDrawn(page, 4)
    const now = await stands()
    expect([now.question, now.first >= 0], `the question where it stood, the first option whole: ${JSON.stringify(now)}`).toEqual([before.question, true])
  }
  await page.screenshot({ path: `${STILLS}/long-${w}x${h}.png`, animations: 'disabled' })
  const now = await stands()
  expect(now.lines, 'lines of his own in sight').toBeGreaterThanOrEqual(2)
  // The lowest window has no room for more than the first.
  if (h > 640) expect(now.next, 'the start of the next option').toBeGreaterThan(h > 800 ? 15 : 3)
})

// His words for a question that is over are out of a small card, a key to them in the bar, and he answers the next one: a third comes beside it, or in its place.
const THIRD = { ask: 'Shall I mulch it before the frost?', said: 'The nights get cold.', options: ['Mulch it', 'Wait'] }
for (const over of [false, true]) for (const [i, [w, h]] of ([[390, 560], [1568, 995]] as const).entries()) test(`above the chat, a third question comes ${over ? 'in place of' : 'beside'} the one he answers, words for an older one kept: no letter is lost, ${w} x ${h}`, async ({ page, request }) => {
  test.setTimeout(120_000)
  const n = `8${over ? 1 : 0}${i}`, task = await leadOf(request, n), B = 'Yes, dig it out', askOf = (q: typeof FIRST) => `ask-${n}-${q.options[0]}`
  const { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15)], [w, h]), field = fieldOf(card), says = async (q: typeof FIRST, ends?: string) => nodeSays(request, task, idOf(n), { state: 'needs', ask: q.ask, reply: q.said, options: q.options, ...(ends ? { supersedes: [ends] } : {}) })
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await field.click()
  await page.keyboard.type(WORDS)
  await says(SECOND, askOf(FIRST))
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  await foldAndShow(page)
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  await field.click()
  await page.keyboard.type(B)
  await page.keyboard.press('Shift', { delay: 2_500 })
  const second = ((await stored(request, task, idOf(n))) as unknown as { askId?: string }).askId
  await says(THIRD, over ? second : undefined)
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  await page.keyboard.type(MORE, { delay: 20 })
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/third-${over ? 'over' : 'beside'}-${w}.png`, animations: 'disabled' })
  const his = page.locator('textarea:focus')
  await expect(his, 'all he typed, in the field his caret is in').toHaveValue(B + MORE)
  await expect(his).toBeInViewport({ ratio: 1 })
  // His card stands, whichever way the third one came; once he goes on, the older words are in sight or one press away.
  await expect(card).toContainText(SECOND.ask)
  await expect(field).toHaveValue(B + MORE)
  if (over) {
    await foldAndShow(page)
    await expect(field).toHaveValue('')
    await expect(card.getByText(THIRD.ask).filter({ visible: true }).first()).toBeInViewport({ ratio: 1 })
    const top = panel.getByTestId('top-thread'), drawn = () => card.locator('.org-thread-words-left textarea').filter({ visible: true }).evaluateAll((all) => all.map((x) => (x as HTMLTextAreaElement).value))
    if (h > 900) await expect.poll(async () => (await drawn()).sort()).toEqual([WORDS, B + MORE].sort()); else await expect(top.getByTestId('top-thread-unsent')).toBeVisible()
  }
})

test('above the chat, a dictation into his answer holds the card, his caret elsewhere and no word written yet', async ({ page, request }) => {
  test.setTimeout(120_000)
  const n = '65', task = await leadOf(request, n)
  await useSyntheticMic(page)
  const engine = await stubEngine(page, '')
  const { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15)], [1568, 995])
  const field = fieldOf(card), mic = card.locator('.org-thread-box-choices .mic-btn')
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await mic.click()
  await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await mainComposer(panel).click()
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options })
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  // Longer than the card asks itself whether he is on it (org/on-card.ts LOOK_MS).
  await page.keyboard.press('Shift', { delay: 1_500 })
  await expect(card).toContainText(FIRST.ask)
  await expect(card).not.toContainText(SECOND.ask)
  await expect(field).toHaveValue('')
  engine.phase = 'recovered'
  await mic.click()
  await expect(field, 'his spoken words, in the field he spoke into').toHaveValue(FULL, { timeout: 20_000 })
  await expect(card).toContainText(FIRST.ask)
  await page.screenshot({ path: `${STILLS}/dictated.png`, animations: 'disabled' })
  // Sent, it is the answer to the question he spoke it for, and the other one waits on.
  await field.press('Enter')
  await expect.poll(() => kept(request, task, n), { timeout: 20_000 }).toEqual([['reply'], ['waits']])
})

for (const by of ['the arrows to another thread and back', 'the key that says one more waits'] as const) test(`above the chat, the question that waits comes as he steps on with the bar's keys: ${by}`, async ({ page, request }) => {
  test.setTimeout(120_000)
  const n = by.startsWith('the arrows') ? '66' : '67', task = await leadOf(request, n)
  const { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15), asking(`${n}9`, FIRST, 20)], [1568, 995])
  const next = panel.getByTestId('top-thread-next'), prev = panel.getByTestId('top-thread-prev'), more = panel.getByTestId('top-thread-more-asked')
  await expect(panel.getByTestId('top-thread')).toContainText(FIRST.ask, { timeout: 60_000 })
  // The one asked last stands first or last: he pages to it.
  if (!(await card.isVisible())) await next.click()
  await expect(card).toBeVisible()
  await fieldOf(card).click()
  await page.keyboard.type(WORDS)
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options })
  await expect(more).toContainText('1 more waits on you', { timeout: 30_000 })
  await expect(card).toContainText(FIRST.ask)
  if (n === '66') {
    const there = await next.isEnabled()
    await (there ? next : prev).click()
    await expect(card).toHaveCount(0)
    await (there ? prev : next).click()
    await expect(card).toContainText(SECOND.ask)
    await expect(fieldOf(card)).toHaveValue('')
    // His words for the older one stand under it, for that one.
    await expect(card.locator('.org-thread-words-left')).toContainText(`Answers: ${FIRST.ask}`)
    await expect(card.locator('.org-thread-words-left textarea')).toHaveValue(WORDS)
  } else {
    await more.click()
    const whole = page.locator(`[data-testid="org-thread"][data-thread-id="${idOf(n)}"]`)
    await expect.poll(() => whole.evaluateAll((all) => all.some((x) => !x.closest('.session-top') && x.getClientRects().length > 0)), { timeout: 30_000 }).toBe(true)
    await expect(page.getByText(SECOND.ask).filter({ visible: true }).first()).toBeVisible()
    await expect.poll(() => whole.locator('textarea').filter({ visible: true }).evaluateAll((all) => all.map((x) => (x as HTMLTextAreaElement).value))).toContain(WORDS)
  }
  await page.screenshot({ path: `${STILLS}/stepped-${n}.png`, animations: 'disabled' })
})

// 2027-01-01, QA on the live page: his mouse rested on an option, another question took the card's place, and his press, 36 to 303 ms after the
// change, was stored as the answer to the question he had never read. The mouse is never moved here between the change and the press.
/** The question on show with his mouse resting on its second option. */
async function rests(page: Page, request: APIRequestContext, n: string, size: readonly [number, number], replies: object = {}) {
  const task = await leadOf(request, n), { panel, card } = await aboveChat(page, request, task, [asking(n, FIRST, 15, replies)], size), option = card.getByTestId('org-answer-option').nth(1)
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  await framesDrawn(page, 4)
  const r = (await option.boundingBox())!, at = [r.x + Math.min(60, r.width / 2), r.y + r.height / 2] as const
  await page.mouse.move(...at)
  await framesDrawn(page, 4)
  const asks = (more: object = {}) => nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options, user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ...more })
  const under = () => page.evaluate(([x, y]) => (document.elementFromPoint(x!, y!)?.closest('button') as HTMLElement | null)?.innerText.trim() ?? '', at)
  return { task, panel, card, option, asks, under, waits: panel.getByTestId('top-thread-more-asked'), press: async () => { await page.mouse.down(); await page.mouse.up() } }
}
for (const [s, [w, h]] of SIZES.entries()) for (const [d, ms] of [36, 104, 303].entries()) test(`above the chat, his mouse rests on an option as another question comes, and he presses ${ms} ms after: it answers the one he reads, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const n = `a${s}${d}`, { task, card, asks, under, waits, press } = await rests(page, request, n, [w, h]), stood = await under()
  await asks()
  await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
  await new Promise((go) => setTimeout(go, ms))
  await press()
  await expect.poll(() => kept(request, task, n), { timeout: 30_000 }).toEqual([['choice'], ['waits']])
  expect(stood).toContain(FIRST.options[1])
  const first = (await stored(request, task, idOf(n))) as unknown as { messages: Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label: string } } }> }> }
  expect(first.messages.flatMap((m) => m.replies ?? []).find((r) => r.ask === FIRST.ask)?.acted?.pick?.label).toBe(FIRST.options[1])
  // Only then the other one comes forward, by itself.
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  await expect(waits).toHaveCount(0)
})
for (const [s, [w, h]] of SIZES.entries()) test(`above the chat, his mouse rests on a question that another one replaces: it stands, takes no press, and the new one comes as he leaves, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const n = `b${s}`, { task, panel, card, option, asks, under, waits, press } = await rests(page, request, n, [w, h]), stood = await under()
  await asks({ supersedes: [`ask-${n}-${FIRST.options[0]}`] })
  await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
  await expect(waits).toBeInViewport({ ratio: 1 })
  // The same words under his mouse, and they take no press.
  expect(await under()).toBe(stood)
  await press()
  await page.keyboard.press('Shift', { delay: 1_500 })
  await page.screenshot({ path: `${STILLS}/rests-over-${w}.png`, animations: 'disabled' })
  await expect(option).toBeDisabled()
  await expect(card).toContainText(FIRST.ask)
  // Said once, in sight, in a room that leaves the card's own line of it out too.
  await expect(panel.getByTestId('session-top').getByText('Replaced by a newer question').filter({ visible: true })).toHaveCount(1)
  await expect(card).not.toContainText(SECOND.ask)
  expect((await kept(request, task, n))[1]).toEqual(['waits'])
  await leaves(page, panel)
  await expect(card).toContainText(SECOND.ask, { timeout: 10_000 })
  await expect(card.getByTestId('org-answer-option').first()).toBeEnabled()
  await expect(waits).toHaveCount(0)
})
for (const [s, [w, h]] of SIZES.entries()) test(`above the chat, the second press of a double click never answers the question that came meanwhile, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const n = `d${s}`, { task, panel, asks, press } = await rests(page, request, n, [w, h])
  await press()
  await expect.poll(async () => (await kept(request, task, n))[0], { timeout: 30_000 }).toEqual(['choice'])
  await asks()
  const at = await (await page.waitForFunction(({ id, words }) => {
    const c = document.querySelector(`.main-page-session-column .session-panel[data-session-id="${id}"] [data-testid="top-thread"]`)
    const b = c?.textContent?.includes(words) ? [...c.querySelectorAll('[data-testid="org-answer-option"]:not(:disabled)')][1]?.getBoundingClientRect() : undefined
    return b && b.width ? [b.x + b.width / 2, b.y + b.height / 2] : null
  }, { id: await panel.getAttribute('data-session-id'), words: SECOND.ask }, { polling: 'raf', timeout: 30_000 })).jsonValue() as [number, number]
  await page.mouse.click(at[0], at[1])
  await page.mouse.click(at[0], at[1], { delay: 30 })
  await page.screenshot({ path: `${STILLS}/double-${w}.png`, animations: 'disabled' })
  await page.keyboard.press('Shift', { delay: 1_500 })
  expect((await kept(request, task, n))[1]).toEqual(['waits'])
  await page.mouse.click(at[0], at[1])
  await expect.poll(async () => (await kept(request, task, n))[1], { timeout: 30_000 }).toEqual(['choice'])
})
test('above the chat, nobody is on the card as another question comes: it is there at once; his mouse on it, it comes as he takes it away', async ({ page, request }) => {
  test.setTimeout(180_000)
  const { panel, card, asks, waits } = await rests(page, request, 'b7', SIZES[0])
  await asks()
  await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
  await leaves(page, panel)
  await expect(card).toContainText(SECOND.ask, { timeout: 10_000 })
  // Nobody on it now: a third one.
  await asks({ ask: 'Shall I mulch it?', reply: 'The nights get cold.', options: ['Mulch it', 'Wait'] })
  await expect(card).toContainText('Shall I mulch it?', { timeout: 30_000 })
  await expect(waits).toContainText('more wait on you')
})
test('above the chat, he reads an answer, his mouse on its Acknowledge, as a question comes: his press reads the answer alone', async ({ page, request }) => {
  test.setTimeout(180_000)
  const n = 'b8', task = await leadOf(request, n), answer = { name: 'A1', id: `rp-0000c3${n}0010`, at: at(15), filedAt: at(15), placed: true, kind: 'answer', from: 'answer', text: REPLIED }
  const { card, panel } = await aboveChat(page, request, task, [asking(n, FIRST, 15, { state: 'answered', ask: undefined, askId: undefined, options: undefined, needsAt: undefined, reply: REPLIED, messages: [{ id: `tm-0000c3${n}0001`, at: at(50), text: 'what keeps the soil damp', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [answer] }] })], SIZES[0])
  const ack = card.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).first()
  await ack.hover({ timeout: 60_000 })
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options, user_kind: 'user_own', user_kind_why: 'Only he knows the garden' })
  await expect(panel.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  await page.mouse.down(); await page.mouse.up()
  await expect.poll(async () => ((await stored(request, task, idOf(n))) as unknown as { messages: Array<{ replies?: Array<{ kind: string; acted?: { how: string } }> }> }).messages.flatMap((m) => m.replies ?? []).map((r) => [r.kind, r.acted?.how ?? 'waits']), { timeout: 30_000 }).toEqual([['answer', 'ack'], ['ask', 'waits']])
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
})
test.describe('by touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  test('above the chat, his finger comes down on an option just as another question came: it answers the one he reads', async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = 'b9', { task, card, option, asks, waits } = await rests(page, request, n, [390, 844])
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
    await asks()
    await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
    await option.tap()
    await expect.poll(() => kept(request, task, n), { timeout: 30_000 }).toEqual([['choice'], ['waits']])
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  })
  test('above the chat, a touch on something else lets the question that waits come', async ({ page, request }) => {
    test.setTimeout(180_000)
    const { card, panel, asks, waits } = await rests(page, request, 'b6', [390, 844])
    await asks()
    await expect(waits).toContainText('1 more waits on you', { timeout: 30_000 })
    await mainComposer(panel).tap()
    await expect(card).toContainText(SECOND.ask, { timeout: 10_000 })
  })
})

// Its cards draw each question that waits, in a field of its own: the one he answers goes on in the same words.
for (const [v, view] of (['list', 'card'] as const).entries()) for (const [i, [w, h]] of SIZES.entries()) test(`the Threads page, ${view}: another question comes as he answers, and he writes on in his own field, ${w}`, async ({ page, request }) => {
  test.setTimeout(120_000)
  const n = `7${v}${i}`, task = await leadOf(request, n)
  writeLeadThreads(home, task, [asking(n, FIRST, 15)])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  let card = await drawView(page, 'list', task, sid, n, { width: w, height: h })
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  if (view === 'card') { await pane.getByTestId('org-threads-view-card').click(); card = pane.locator(`[data-thread-id="${idOf(n)}"]`).filter({ visible: true }).first() }
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  const own = card.locator('textarea').filter({ visible: true }).first()
  await own.click()
  await page.keyboard.type(WORDS)
  await page.keyboard.press('Shift', { delay: 2_500 })
  const mine = page.locator('textarea:focus')
  await page.screenshot({ path: `${STILLS}/page-${view}-${w}-1.png`, animations: 'disabled' })
  const stood = await reads(mine)
  await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options })
  // The lighter card keeps what comes behind "New" while he looks: nothing stands under his field that was not there.
  if (LIGHT_RUN) { await expect(pane.getByTestId('thread-light-new').filter({ visible: true })).toBeVisible({ timeout: 30_000 }); await expect(pane).not.toContainText(SECOND.ask) }
  else await expect(pane).toContainText(SECOND.ask, { timeout: 30_000 })
  await page.keyboard.type(MORE, { delay: 20 })
  await framesDrawn(page, 4)
  await page.screenshot({ path: `${STILLS}/page-${view}-${w}-2.png`, animations: 'disabled' })
  await expect(mine).toHaveValue(WORDS + MORE)
  const now = await reads(mine)
  expect([now[0], Math.abs(now[1]! - stood[1]!) <= 2, now[2]], `his field where it stood: ${stood}, now ${now}`).toEqual([stood[0], true, stood[2]])
  await page.keyboard.press('Enter')
  await expect.poll(async () => [(await stored(request, task, idOf(n)))?.messages.filter((m) => m.text === WORDS + MORE).length, ...await kept(request, task, n)], { timeout: 30_000 }).toEqual([1, ['reply'], ['waits']])
})

for (const [w, h] of SIZES) test(`a card of a task below has the same field, and the keys he types on with: ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const n = `9${SIZES.findIndex(([x]) => x === w)}`, task = await leadOf(request, n)
  const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: `Roses ${n} ${STAMP}`, source: 'local', parent_task_id: task })).task.id
  made.push(below)
  writeLeadThreads(home, task, [asking('80', FIRST, 40, { id: `th-0000c3${n}8000`, state: 'answered', ask: undefined, options: undefined, askId: undefined, needsAt: undefined, messages: [] })])
  writeLeadThreads(home, below, [asking(n, SECOND, 5, { by: `task:${below}` })])
  await send(request, 'patch', `/api/tasks/${below}`, { threads_on: true })
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const card = await drawView(page, 'list', task, sid, n, { width: w, height: h })
  await expect(card).toContainText(SECOND.ask, { timeout: 60_000 })
  const own = card.locator('[data-decision-box]').getByTestId('org-thread-follow-input')
  await expect(card.locator('textarea')).toHaveCount(1)
  await own.click()
  await page.keyboard.type(ANSWER)
  await page.screenshot({ path: `${STILLS}/below-${w}-1-draft.png`, animations: 'disabled' })
  await page.keyboard.press('Enter')
  await expect(card.locator('[data-decision-box]').getByTestId('thread-stay-said-words')).toHaveText(ANSWER, { timeout: 20_000 })
  await page.keyboard.type(NEXT, { delay: 20 })
  await expect.poll(() => page.evaluate((next) => [...document.querySelectorAll('textarea')].filter((b) => b.value.includes(next)).map((b) => ({ focused: b === document.activeElement, words: b.value })), NEXT)).toEqual([{ focused: true, words: NEXT }])
  await page.screenshot({ path: `${STILLS}/below-${w}-2-typed-on.png`, animations: 'disabled' })
})
