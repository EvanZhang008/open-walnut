/**
 * He sends from a box and types on, clicking nothing: every letter of the second sentence is in a box he can see
 * (2026-12-25: he replied under a decision, the card greyed, the focus went to its label, and his next sentence was
 * gone; its spaces scrolled the list away). Each box he can write in on a thread, at once and after a pause longer than
 * the send takes. A new kind of box joins BOXES. Real server, real keys, invented garden words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const FIRST = 'Keep the two blue ones', NEXT = 'and the red one too, it is still whole'
const SIZES = [[1568, 995], [390, 844]] as const, PAUSES = [0, 3500] as const
type View = 'list' | 'time' | 'conversation'
/** Each box he can write in on a thread, by the card it is on and how he comes to it. */
const BOXES: Array<{ name: string; card: 'ask' | 'read'; view: View; open: (it: Locator) => Promise<Locator> }> = [
  ...(['list', 'time', 'conversation'] as const).flatMap((view) => [
    { name: `a decision's Reply, ${view}`, card: 'ask' as const, view, open: view === 'conversation' ? endOf : decisionReply },
    { name: `a Request's Reply, ${view}`, card: 'read' as const, view, open: replyIn },
  ]),
  ...(['list', 'time'] as const).flatMap((view) => [
    { name: `the end of a card that asks, ${view}`, card: 'ask' as const, view, open: endOf },
    { name: `the end of a card, ${view}`, card: 'read' as const, view, open: endOf },
  ]),
]
/** By conversation a question has its field open under it. The Reply under the question itself: his words answer it, and the card greys. */
async function decisionReply(it: Locator): Promise<Locator> { return replyIn(it, it.getByTestId('org-thread-box-reply').last()) }
async function replyIn(it: Locator, key = it.getByTestId('org-thread-box-reply').first()): Promise<Locator> { await key.click(); const f = it.getByTestId('org-thread-box-reply-field').locator('textarea').first(); await expect(f).toBeFocused(); return f }
async function endOf(it: Locator): Promise<Locator> { const f = it.locator('textarea').last(); await f.click(); return f }
const idOf = (box: number, size: number, pause: number) => `th-0000a1${size}${pause ? 1 : 0}${box.toString(16).padStart(2, '0')}0`
const threadOf = (id: string, card: 'ask' | 'read') => {
  const words = card === 'ask' ? 'Five are cracked, two are blue and whole.' : 'The old pots are in the shed.', ask = 'May I throw away the old pots?'
  const r = { name: 'A1', id: `rp-${id.slice(3)}1`, at: at(10), filedAt: at(10), placed: true, text: words, ...(card === 'ask' ? { kind: 'ask', from: 'ask', ask, options: ['Yes', 'No'], askId: `ask-${id}` } : { kind: 'answer', from: 'answer' }) }
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The old pots', state: card === 'ask' ? 'needs' : 'answered',
    ...(card === 'ask' ? { ask, askId: `ask-${id}`, needsAt: at(10), reply: words, replyAt: at(10), options: ['Yes', 'No'].map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay' } : {}),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(20), text: 'what about the old pots', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [r] }] }
}
/** Each walk has a list of its own: a long one draws its first items only. */
const leads = new Map<string, string>()
const made: string[] = []
let release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) for (const pause of PAUSES) {
    const project = `Pots ${s}${pause} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, BOXES.map((b, i) => threadOf(idOf(i, s, pause), b.card)))
    leads.set(`${s} ${pause}`, await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/** The second sentence, typed with no click: all of it is in one box, on the screen, and the page did not scroll away under him. */
async function typesOn(page: Page, pause: number, name: string) {
  if (pause) await page.waitForTimeout(pause) // eslint-disable-line playwright/no-wait-for-timeout -- his pause is the case
  await page.keyboard.type(NEXT, { delay: 30 })
  const boxes = () => page.evaluate((next) => [...document.querySelectorAll('textarea')].filter((b) => b.value.includes(next)).map((b) => { const r = b.getBoundingClientRect(); return { focused: b === document.activeElement, seen: r.height > 0 && r.bottom > 0 && r.top < innerHeight, words: b.value } }), NEXT)
  await expect.poll(boxes, { message: name }).toEqual([{ focused: true, seen: true, words: NEXT }])
}

for (const [s, [w, h]] of SIZES.entries()) for (const pause of PAUSES) test(`types on ${pause ? 'after a pause' : 'at once'}, ${w}`, async ({ page }) => {
  test.setTimeout(400_000)
  const sid = leads.get(`${s} ${pause}`)!
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  for (const [i, box] of BOXES.entries()) await test.step(box.name, async () => {
    const id = idOf(i, s, pause)
    await pane.getByTestId(box.view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (box.view !== 'list') await pane.getByTestId(`org-threads-time-${box.view === 'time' ? 'thread' : 'conversation'}`).click()
    const it = box.view === 'conversation' ? pane.locator('[data-testid="thread-time-item"]').filter({ has: page.locator(`[data-thread-id="${id}"]`) }).or(pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`)).first() : pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
    await it.scrollIntoViewIfNeeded()
    const field = await box.open(it)
    await field.pressSequentially(FIRST)
    await page.keyboard.press('Enter')
    try { await typesOn(page, pause, box.name) } catch (e) { expect.soft(String((e as Error).message).slice(0, 500), box.name).toBe('') }
    if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${pause}-${i}.png` })
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
  })
})
