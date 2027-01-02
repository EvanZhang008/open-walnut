/**
 * The card above a chat stays where it is once the user answered or acknowledged it: the page keeps
 * its layout and the pressed item greys in place. With the Clear all key on
 * (threads_ack_clear) the top never goes on by itself (top-thread-model.ts onwardOnceAnswered): the card
 * greys in place, the same DOM node, with its stay label and its Clear all; only a press on Clear all or
 * the bar's arrows changes which card is drawn.
 *
 * One lead with three threads for the user: a decision with two choices, and two unread answers.
 * A second lead with a decision, for news the node writes on a card that stands greyed.
 * A third with an answer newer than its decision, for a newer card that comes in while the user types. Invented
 * orchard data; the chat's rows and stream are mocked (mock-session-harness.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type ElementHandle, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { expectCardLines } from './card-lines'
import { pinPageFlags } from './page-flags'
import { nodeSays, removeTask, send, sessionOf, startNode } from './thread-reply-card-helpers'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { LIGHT_RUN } from './light-run'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.TOP_STAYS_SHOTS
const made: string[] = []
const FLAGS = ['top_thread', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'chat_glass_edges']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const A = 'th-00000000fd01', B = 'th-00000000fd02', C = 'th-00000000fd03'
const N = 'th-00000000fd11', N2 = 'th-00000000fd12'
const L = 'th-00000000fd21', L2 = 'th-00000000fd22'
const ROWS = Array.from({ length: 12 }, (_v, n) => ({
  role: n % 2 === 0 ? 'user' : 'assistant', msgId: `ts-${n}`, timestamp: at(90 - n),
  text: n % 2 === 0 ? `TS_ROW ${n}: how does the orchard stand?` : `Row ${n} is pruned; the ladders are back in the shed. TS_LAST`,
}))
const walk = { task: '', project: `Top stays ${STAMP}` }
const news = { task: '', project: `Top stays news ${STAMP}` }
const later = { task: '', project: `Top stays later ${STAMP}` }

const decision = (id: string, title: string, ask: string, minAgo: number) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: 'needs', ask, askId: `ak-${id.slice(3)}`, reply: 'The pickers can start on Monday; the crates are stacked by the gate.', replyAt: at(minAgo),
  createdAt: at(minAgo + 30), updatedAt: at(minAgo), needsAt: at(minAgo),
  options: [{ id: 'o-yes', label: 'Yes', detail: 'They start on Monday', recommended: true }, { id: 'o-no', label: 'No', detail: 'They wait a week' }],
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 30), text: 'When can the pickers start?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(minAgo + 20), answer: { text: 'Monday, if the crates are there.', at: at(minAgo + 25), sid: MOCK_SESSION_ID } }],
})
const answered = (id: string, title: string, minAgo: number) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: 'answered', reply: `${title}: it is done for this week.`, replyAt: at(minAgo), createdAt: at(minAgo + 10), updatedAt: at(minAgo),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 5), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, answer: { text: `${title}: it is done for this week.`, at: at(minAgo) } }],
})

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // Each message's status comes from the server, as it does for him: it says which threads wait on him.
  release = await holdServerFlags(request, walnutHome, { threads_conversation_status: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  const seed = async (lead: { task: string; project: string }, threads: unknown[]) => {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ${STAMP}`, project: lead.project, source: 'local' })).task.id)
    lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: lead.project })).task.id
    made.push(lead.task)
    fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, storedThreads({ version: 1, taskId: lead.task, threads }))
  }
  await seed(walk, [decision(A, 'Pickers on Monday', 'TS_ASK May the pickers start on Monday?', 4), answered(B, 'The north rows', 8), answered(C, 'The cider press', 12)])
  await seed(news, [decision(N, 'Nets over the cherries', 'TS_ASK2 Do the nets go on this week?', 4), answered(N2, 'The south rows', 8)])
  await seed(later, [answered(L, 'The west rows', 4), decision(L2, 'Bees by the gate', 'TS_ASK4 Do the hives move to the gate?', 8)])
  // The news is written by the node, from its own session (the chat on the page stays the mocked one).
  for (const lead of [news, later]) await startNode(request, lead.task)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  await release?.(request)
})

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The top's box stood still for a while: its fit has run (it runs a frame or two after what changed it). */
async function settled(room: Locator): Promise<void> {
  await room.evaluate((el) => new Promise<void>((done) => {
    let was = '', same = 0
    const look = () => { const r = el.getBoundingClientRect(); const now = `${r.top},${r.height},${(el as HTMLElement).dataset.room}`; same = now === was ? same + 1 : 0; was = now; if (same >= 12) done(); else requestAnimationFrame(look) }
    look()
  }))
}

interface Top { panel: Locator; top: Locator; room: Locator; pos: Locator; card: (id: string) => Locator }

/** The lead's chat with the top drawn as a card, 1440 wide, on the thread `first`. */
async function topOf(page: Page, lead: { task: string; project: string }, first: string): Promise<Top> {
  await pinPageFlags(page, FLAGS)
  // His answer is taken by the session (no agent runs here: left to the server it comes back not delivered,
  // and that notice is news of its own above the card).
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: lead.project }, { 'session:send': {} })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('TS_LAST', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const top = panel.getByTestId('top-thread'), room = panel.getByTestId('session-top')
  const show = top.getByTestId('top-thread-show')
  if (await show.isVisible().catch(() => false)) await show.click()
  await expect(top).toHaveAttribute('data-form', 'card', { timeout: 30_000 })
  for (let k = 0; k < 4 && (await top.getAttribute('data-thread-id')) !== first; k++) await top.getByTestId('top-thread-prev').click()
  await expect(top).toHaveAttribute('data-thread-id', first)
  // He turns to the chat: the top takes the height of the card on show.
  await hist.dispatchEvent('wheel')
  await settled(room)
  return { panel, top, room, pos: top.getByTestId('top-thread-pos'), card: (id) => top.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`) }
}

const boxOf = async (l: Locator) => { const b = (await l.boundingBox())!; return { top: Math.round(b.y), height: Math.round(b.height) } }

/** The card's own node, and every card node the top takes out or puts in from now on. */
async function watchCard(t: Top, id: string): Promise<{ node: ElementHandle<Element>; swaps: () => Promise<{ added: number; removed: number }> }> {
  const node = (await t.card(id).elementHandle())!
  await t.room.evaluate((el) => {
    const seen = { added: 0, removed: 0 }
    const cards = (nodes: NodeList) => Array.from(nodes).filter((n) => n instanceof HTMLElement && (n.matches('[data-testid="org-thread"], .top-thread') || n.querySelector('[data-testid="org-thread"]') !== null)).length
    ;(window as unknown as { __topSwaps?: typeof seen }).__topSwaps = seen
    new MutationObserver((records) => { for (const r of records) { seen.added += cards(r.addedNodes); seen.removed += cards(r.removedNodes) } }).observe(el, { childList: true, subtree: true })
  })
  return { node, swaps: () => t.room.page().evaluate(() => (window as unknown as { __topSwaps: { added: number; removed: number } }).__topSwaps) }
}

/** The card `id` is the one drawn, greyed, with its stay label and its Clear all: the node it was, where it was. */
async function staysGreyed(t: Top, id: string, was: { card: { top: number; height: number }; room: { top: number; height: number } }, watch: Awaited<ReturnType<typeof watchCard>>, what: string): Promise<void> {
  const card = t.card(id)
  await expect(card, what).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  await settled(t.room)
  await expect(t.top, what).toHaveAttribute('data-thread-id', id)
  // In a Request of the lighter card the word is in that Request's own last row, a key that folds it.
  await expect(card.locator(`[data-testid="thread-ack-stay-label"]${LIGHT_RUN ? ', .org-request-did' : ''}`).first(), what).toBeVisible()
  // The lighter card has no Hide all of its own: the bar over the list does it (ThreadLightBar.tsx).
  await expect(card.getByTestId('thread-ack-stay-clear'), what).toBeVisible({ visible: !LIGHT_RUN })
  const nowAt = { card: await boxOf(card), room: await boxOf(t.room) }
  const swaps = await watch.swaps()
  console.log(`[top-stays] ${what}: card ${JSON.stringify(was.card)} -> ${JSON.stringify(nowAt.card)}, top ${JSON.stringify(was.room)} -> ${JSON.stringify(nowAt.room)}, card nodes added ${swaps.added} removed ${swaps.removed}, same node ${await watch.node.evaluate((el) => el.isConnected)}`)
  expect(await watch.node.evaluate((el) => el.isConnected), `${what}: the card is the node it was, never drawn anew`).toBe(true)
  expect(swaps, `${what}: no card node left or came`).toEqual({ added: 0, removed: 0 })
  expect(nowAt.card.top - was.card.top, `${what}: the card's top (px)`).toBe(0)
  expect(nowAt.room.top - was.room.top, `${what}: the top's top (px)`).toBe(0)
  expect(nowAt.room.height - was.room.height, `${what}: the top's height (px)`).toBe(0)
}

test('his answer and his Acknowledge grey the card above the chat where it stands; only the arrows and his Hide all change it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const t = await topOf(page, walk, A)
  await expect(t.pos).toHaveText('1 / 3')
  await shot(page, 'top-a-before')
  // It has the whole width of the chat's top, and its rows stand on one line (a phone's width: 390).
  for (const width of [1568, 390, 1440]) {
    await page.setViewportSize({ width, height: 1000 })
    await settled(t.room)
    await expectCardLines(t.card(A), t.top, { least: 4 })
  }

  // a. His choice on the decision.
  let was = { card: await boxOf(t.card(A)), room: await boxOf(t.room) }
  let watch = await watchCard(t, A)
  await t.card(A).getByTestId('org-answer-option').filter({ hasText: 'Yes' }).click()
  await staysGreyed(t, A, was, watch, 'a. his choice')
  await expect(t.pos).toHaveText('1 / 3')
  await shot(page, 'top-a-after')

  // b. The arrows are the user's own move, and going back finds the card unchanged.
  await t.top.getByTestId('top-thread-next').click()
  await expect(t.top).toHaveAttribute('data-thread-id', B)
  await expect(t.pos).toHaveText('2 / 3')
  await t.top.getByTestId('top-thread-prev').click()
  await expect(t.top).toHaveAttribute('data-thread-id', A)
  await expect(t.card(A)).toHaveAttribute('data-ack-stay', '')
  await expect(t.pos).toHaveText('1 / 3')

  // c. A plain Acknowledge of an unread answer: the card must not be swapped or flash.
  await t.top.getByTestId('top-thread-next').click()
  await expect(t.top).toHaveAttribute('data-thread-id', B)
  await page.locator('.session-history, [data-testid="session-history"]').first().dispatchEvent('wheel').catch(() => undefined)
  await settled(t.room)
  await expect(t.card(B)).not.toHaveAttribute('data-ack-stay', '')
  was = { card: await boxOf(t.card(B)), room: await boxOf(t.room) }
  watch = await watchCard(t, B)
  await t.card(B).getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
  await staysGreyed(t, B, was, watch, 'c. his Acknowledge')
  await expect(t.pos).toHaveText('2 / 3')
  await shot(page, 'top-c-after')
  if (LIGHT_RUN) return expect(errors).toEqual([])

  // d. His Clear all lets the greyed cards go: the next one is drawn, and the bar counts one less. The
  // acknowledged thread is gone; the decision's is listed again, live, since its answer went to a mocked
  // session and the server still holds it as his to decide.
  await t.card(B).getByTestId('thread-ack-stay-clear').click()
  await expect(t.top).toHaveAttribute('data-thread-id', C, { timeout: 30_000 })
  await expect(t.card(B)).toHaveCount(0)
  await expect(t.card(C)).not.toHaveAttribute('data-ack-stay', '')
  await expect(t.pos).toHaveText('2 / 2')
  await settled(t.room)
  await shot(page, 'top-d-after')
  expect(errors).toEqual([])
})

test('news the node writes on a card that stands greyed never takes it away: it is drawn in place, till his own arrows', async ({ page, request }) => {
  const t = await topOf(page, news, N)
  await expect(t.pos).toHaveText('1 / 2')
  let watch = await watchCard(t, N)
  await t.card(N).getByTestId('org-answer-option').filter({ hasText: 'Yes' }).click()
  await expect(t.card(N)).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  /** The card `id` is still the one drawn, the node it was, with none taken out or put in; says what it saw. */
  const inPlace = async (id: string, what: string, bar: string) => {
    await settled(t.room)
    const swaps = await watch.swaps()
    const on = await t.top.getAttribute('data-thread-id')
    console.log(`[top-stays] e. ${what}: drawn ${on === id ? 'the same thread' : on}, bar ${await t.pos.textContent()}, greyed ${(await t.card(id).count()) ? (await t.card(id).getAttribute('data-ack-stay')) !== null : 'no card'}, same node ${await watch.node.evaluate((el) => el.isConnected)}, card nodes added ${swaps.added} removed ${swaps.removed}`)
    expect(on, `${what}: the card on show is the one he pressed`).toBe(id)
    expect(await watch.node.evaluate((el) => el.isConnected), `${what}: the card is the node it was`).toBe(true)
    expect(swaps, `${what}: no card node left or came`).toEqual({ added: 0, removed: 0 })
    await expect(t.pos, what).toHaveText(bar)
  }
  // Its node takes his answer: nothing new for him, and the card stays greyed.
  await nodeSays(request, news.task, N, { state: 'working' })
  if (!LIGHT_RUN) await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${news.task}/threads`)).json()) as { threads?: { id: string; state: string }[] }).threads?.find((x) => x.id === N)?.state, { timeout: 30_000 }).toBe('working')
  await inPlace(N, 'the node takes his answer', '1 / 2')
  await expect(t.card(N)).toHaveAttribute('data-ack-stay', '')
  // With the switches of the lighter card the question stays open in the store till his answer reaches it, and here none does (this page's sends are mocked):
  // what its node writes at work then goes in the line of what is handled, as on today's card. The answered question is in report-question-next-threads.spec.ts.
  if (LIGHT_RUN) return
  // Its node says how far it is, still at work: news ends the grey, and the thread is no longer one that
  // waits on him. The card stays where it is, drawn live with those words.
  await nodeSays(request, news.task, N, { reply: 'TS_PROG The nets are being unrolled.', state: 'working' })
  await expect(t.card(N)).toContainText('TS_PROG', { timeout: 30_000 })
  await inPlace(N, 'progress while its node works', '1 / 2')
  await shot(page, 'top-e-progress')
  // News that needs him: drawn live, in place, his to answer.
  await nodeSays(request, news.task, N, { reply: 'TS_NEEDS The third row has a torn net. A new one costs forty and comes on Friday; mending it takes a day.', state: 'needs', user_kind: 'user_info', user_kind_why: 'Only he knows what the net may cost him.', ask: 'TS_ASK3 Buy a new net for the third row?', options: [{ id: 'o-buy', label: 'Buy it' }, { id: 'o-mend', label: 'Mend it' }] })
  await expect(t.card(N)).toContainText('TS_ASK3', { timeout: 30_000 })
  await inPlace(N, 'a reply that needs him', '1 / 2')
  await expect(t.card(N).getByTestId('org-answer-option').filter({ hasText: 'Buy it' })).toBeEnabled()
  await shot(page, 'top-e-needs')

  // A card he acknowledged closes its thread: the node writes nothing more on it, and it stays as he left it.
  await t.top.getByTestId('top-thread-next').click()
  await expect(t.top).toHaveAttribute('data-thread-id', N2)
  await t.card(N2).getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
  await expect(t.card(N2)).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  watch = await watchCard(t, N2)
  // Since 2026-12-11 (67011fec06) the server refuses the node's words on a thread he closed.
  const sid = await sessionOf(request, news.task)
  const late = await request.patch(`/api/v1/tasks/${news.task}/threads/${N2}`, { data: { reply: 'TS_LATE The south rows are being raked again.', state: 'working' }, headers: { 'x-walnut-caller-sid': sid } })
  expect([late.status(), ((await late.json()) as { error?: { code?: string } }).error?.code]).toEqual([409, 'thread_closed'])
  await inPlace(N2, 'the node may not write on a card he acknowledged', '2 / 2')
  await expect(t.card(N2)).toHaveAttribute('data-ack-stay', '')
  await expect(t.card(N2)).not.toContainText('TS_LATE')
  await t.top.getByTestId('top-thread-prev').click()
  await expect(t.top).toHaveAttribute('data-thread-id', N)
  await expect(t.pos).toHaveText('1 / 2')

  // A card he answered: progress of its node ends its grey and leaves it on show.
  watch = await watchCard(t, N)
  await t.card(N).getByTestId('org-answer-option').filter({ hasText: 'Buy it' }).click()
  await expect(t.card(N)).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  await nodeSays(request, news.task, N, { reply: 'TS_PROG2 The new net is ordered.', state: 'working' })
  await expect(t.card(N)).toContainText('TS_PROG2', { timeout: 30_000 })
  await inPlace(N, 'progress on a card he answered', '1 / 2')
  // The result comes: his to read, on the card he looks at.
  await nodeSays(request, news.task, N, { reply: 'TS_DONE The new net is on.', state: 'answered' })
  await expect(t.card(N)).toContainText('TS_DONE', { timeout: 30_000 })
  await inPlace(N, 'the result on a card he answered', '1 / 2')
  // A result he has not read keeps the thread his (thread-status5.ts); progress alone is told, never his to read.
  await t.top.getByTestId('top-thread-next').click()
  await expect(t.top).toHaveAttribute('data-thread-id', N2)
  await expect(t.pos).toHaveText('2 / 2')
  // Once he has read them it stands greyed as the other does, and his Clear all puts both away.
  await t.top.getByTestId('top-thread-prev').click()
  await expect(t.top).toHaveAttribute('data-thread-id', N)
  const left = t.card(N).getByRole('button', { name: /^Acknowledge/ })
  for (let k = 0; k < 4 && await left.count(); k++) {
    const n = await left.count()
    await left.last().click()
    await expect.poll(() => left.count(), 'his press is said on the card').toBeLessThan(n)
  }
  await expect(t.card(N)).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  await expect(t.pos).toHaveText('1 / 2')
  if (LIGHT_RUN) return
  await t.card(N).getByTestId('thread-ack-stay-clear').first().click()
  await expect(t.card(N), 'put away').toHaveCount(0, { timeout: 15_000 })
  await expect(t.card(N2), 'and the other with it').toHaveCount(0)
})

test('the newest card is on top, whatever it asks; a newer one that comes in while he types leaves the card and his words where they are', async ({ page, request }) => {
  const t = await topOf(page, later, L)
  // The answer is newer than the decision, so it leads (2026-12-24: only the time orders what needs him).
  await expect(t.pos).toHaveText('1 / 2')
  const field = t.card(L).locator('textarea').first()
  // The lighter card's field stands as a plain box till he presses it.
  await (LIGHT_RUN ? t.card(L).getByTestId('org-thread-box-reply').last() : field).click()
  await field.pressSequentially('TS_DRAFT and the ladders')
  await settled(t.room)
  const was = { card: await boxOf(t.card(L)), room: await boxOf(t.room) }
  const watch = await watchCard(t, L)
  await shot(page, 'top-f-before')
  await nodeSays(request, later.task, L2, { reply: 'TS_LATER The third row has a torn net. A new one costs forty and comes on Friday; mending it takes a day.', state: 'needs', user_kind: 'user_info', user_kind_why: 'Only he knows what the net may cost him.', ask: 'TS_ASK5 Buy a new net for the third row?', options: [{ id: 'o-buy', label: 'Buy it' }, { id: 'o-mend', label: 'Mend it' }] })
  // It took the first place in the list, so his card is the second now, and still the one on show.
  await expect(t.pos).toHaveText('2 / 2', { timeout: 30_000 })
  await settled(t.room)
  await expect(t.top).toHaveAttribute('data-thread-id', L)
  expect(await watch.node.evaluate((el) => el.isConnected), 'the card is the node it was').toBe(true)
  expect(await watch.swaps(), 'no card node left or came').toEqual({ added: 0, removed: 0 })
  expect({ card: await boxOf(t.card(L)), room: await boxOf(t.room) }, 'the card and the top did not move').toEqual(was)
  await expect(field).toBeFocused()
  await page.keyboard.type(' too')
  await expect(field).toHaveValue('TS_DRAFT and the ladders too')
  await shot(page, 'top-f-after')
  // The newer one is his own arrow away.
  await t.top.getByTestId('top-thread-prev').click()
  await expect(t.top).toHaveAttribute('data-thread-id', L2)
  await expect(t.card(L2)).toContainText('TS_ASK5')
  await shot(page, 'top-f-newer')
})
