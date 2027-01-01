/**
 * Two questions on one card whose options read the same (Yes, No) are two questions: each takes his press, keeps its own pick
 * and is drawn once. In the List, whichever he answers first. Above a chat, the question asked right after his pick takes a press at once; a question asked once more in the same words does too.
 * Real server and real clicks; the CLI is the mock. Invented garden threads.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { mainComposer } from './threads-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.MY_OUT ?? 'test-results/same-labels'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep', 'threads_pop_up']
const CHAT_ON = [...PAGE_ON, 'top_thread', 'threads_chat_cards', 'threads_modes', 'reply_thread_line']
const OFF = ['threads_light_card']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask', 'threads_pop_up', 'threads_layers'].map((k) => [k, true]))
const SIZES = [[1568, 995], [390, 844]] as const
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const HEDGE = 'Shall I cut the hedge this week?', LEAVES = 'Shall I burn the dry leaves?', OPTIONS = ['Yes', 'No']
const idOf = (n: string) => `th-0000d5${n}0000`
/** A thread that asks about the hedge, its options Yes and No. */
const hedge = (n: string) => ({
  id: idOf(n), title: `Hedge and leaves ${n}`, titled: true, createdAt: at(60), updatedAt: at(15), latest: 'The hedge is a foot too high.', state: 'needs', ask: HEDGE, askId: `ask-${n}-hedge`, needsAt: at(15), reply: 'The hedge is a foot too high.', replyAt: at(15),
  options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only he knows the garden',
  messages: [{ id: `tm-0000d5${n}0001`, at: at(50), text: 'how is the hedge', asks: 'How is the hedge?', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ name: 'A1', id: `rp-0000d5${n}0010`, at: at(15), filedAt: at(15), placed: true, kind: 'ask', from: 'ask', text: 'The hedge is a foot too high.', ask: HEDGE, options: OPTIONS, askId: `ask-${n}-hedge` }] }],
})
const made: string[] = []
let release: RestoreServerFlags | undefined, home = ''
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  home = (await discoverBrowserFixture(PORT)).walnutHome
  release = await holdServerFlags(request, home, SERVER_ON)
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function leadOf(request: APIRequestContext, n: string): Promise<{ task: string; sid: string }> {
  const project = `Hedge ${n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Tidy the garden', project, source: 'local' })).task.id)
  const { id } = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task
  made.push(id)
  writeLeadThreads(home, id, [hedge(n)])
  return { task: id, sid: await startNode(request, id) }
}
async function panelOf(page: Page, sid: string, [width, height]: readonly [number, number], flags: string[]): Promise<Locator> {
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags, OFF)
  await seedColumns(page, [sid])
  await loadHome(page)
  return page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
}
/** What each question of the card keeps of his answer: the option he picked, or that it waits. */
type Kept = { messages: Array<{ replies?: Array<{ ask?: string; acted?: { how: string; pick?: { label: string } } }> }> }
const kept = async (request: APIRequestContext, task: string, n: string) => {
  const { thread } = (await (await request.get(`/api/v1/tasks/${task}/threads/${idOf(n)}`)).json()) as { thread: Kept }
  return thread.messages.flatMap((m) => m.replies ?? []).filter((r) => r.ask).map((r) => `${r.ask} ${r.acted ? r.acted.pick?.label ?? r.acted.how : 'waits'}`)
}
const leavesAsk = (request: APIRequestContext, task: string, n: string) => nodeSays(request, task, idOf(n), { state: 'needs', ask: LEAVES, latest: 'The garden is tidy', options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Only he knows the garden' })
const option = (card: Locator, label: string) => card.getByTestId('org-answer-option').filter({ hasText: label, visible: true })

for (const [i, [w, h]] of SIZES.entries()) test(`above a chat, the question asked right after his pick takes his press, with options that read the same, ${w}`, async ({ page, request }) => {
  const n = `1${i}`, { task, sid } = await leadOf(request, n)
  const panel = await panelOf(page, sid, [w, h], CHAT_ON)
  await pickMode(page, panel, 'on')
  await closeMenus(page)
  const card = panel.getByTestId('top-thread').locator(`[data-thread-id="${idOf(n)}"]`).first()
  await expect(card).toContainText(HEDGE, { timeout: 60_000 })
  await option(card, 'No').click()
  await expect.poll(() => kept(request, task, n), { timeout: 30_000 }).toEqual([`${HEDGE} No`])
  await leavesAsk(request, task, n)
  await mainComposer(panel).click()
  await expect(card).toContainText(LEAVES, { timeout: 30_000 })
  await page.screenshot({ path: `${STILLS}/top-${w}-asks.png`, animations: 'disabled' })
  for (const o of OPTIONS) await expect(option(card, o)).toBeEnabled()
  await option(card, 'Yes').click()
  await expect.poll(() => kept(request, task, n), { timeout: 30_000 }).toEqual([`${HEDGE} No`, `${LEAVES} Yes`])
  await page.screenshot({ path: `${STILLS}/top-${w}-answered.png`, animations: 'disabled' })
  // The very same question once more, after words on his answer: it has the id it had, and waits on him again.
  await nodeSays(request, task, idOf(n), { state: 'answered', reply: 'It rained, so they are wet again.' })
  await leavesAsk(request, task, n)
  await expect.poll(async () => (await kept(request, task, n)).at(-1), { timeout: 30_000 }).toBe(`${LEAVES} waits`)
  await mainComposer(panel).click()
  for (const o of OPTIONS) await expect(option(card, o)).toBeEnabled({ timeout: 30_000 })
  await option(card, 'No').click()
  await expect.poll(async () => (await kept(request, task, n)).at(-1), { timeout: 30_000 }).toBe(`${LEAVES} No`)
})

for (const [i, [w, h]] of SIZES.entries()) for (const [j, order] of (['the first one first', 'the later one first'] as const).entries()) test(`in the List, two questions with options that read the same each keep his own pick, ${order}, ${w}`, async ({ page, request }) => {
  const n = `2${i * 2 + j}`, { task, sid } = await leadOf(request, n)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const pane = (await panelOf(page, sid, [w, h], PAGE_ON)).getByTestId('threads-only-view')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${idOf(n)}"]:not([data-copy])`).first()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await pane.getByTestId('org-threads-view-list').click()
  await expect(option(card, 'No')).toBeVisible()
  // The second question comes to the open page.
  await leavesAsk(request, task, n)
  for (const q of [HEDGE, LEAVES]) await expect(card.getByText(q).filter({ visible: true })).toHaveCount(1)
  await page.screenshot({ path: `${STILLS}/list-${j}-${w}-asks.png`, animations: 'disabled' })
  // The options stand in the order the questions do.
  const hedgeFirst = await card.evaluate((el, [a, b]) => (el as HTMLElement).innerText.indexOf(a!) < (el as HTMLElement).innerText.indexOf(b!), [HEDGE, LEAVES])
  const his = async (q: string, label: string) => { await option(card, label).nth((q === HEDGE) === hedgeFirst ? 0 : 1).click(); await expect.poll(() => kept(request, task, n), { timeout: 30_000 }).toContain(`${q} ${label}`) }
  for (const [q, label] of j ? [[LEAVES, 'Yes'], [HEDGE, 'No']] as const : [[HEDGE, 'No'], [LEAVES, 'Yes']] as const) await his(q, label)
  await page.screenshot({ path: `${STILLS}/list-${j}-${w}-answered.png`, animations: 'disabled' })
  // The line under the title may say his last act too: the questions are in the Request.
  const request1 = card.locator('[data-request]').first(), says = (words: string | RegExp) => request1.getByText(words).filter({ visible: true })
  for (const q of [HEDGE, LEAVES]) await expect(says(q), 'each question once').toHaveCount(1)
  await expect(says(/Chose No/), 'his No is said of the hedge alone').toHaveCount(1)
  await expect(says(/Chose Yes/), 'his Yes of the leaves').toHaveCount(1)
})
