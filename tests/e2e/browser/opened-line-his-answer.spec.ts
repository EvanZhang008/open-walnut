/**
 * A card asks him two different questions at once, and he answers the older one. From his press on, that question shows his choice;
 * another pick of it is his till the agent goes on with the first, and none after that: with the agent's reply there, folded away with Hide all and opened again, and loaded again. The
 * other question waits on, its choices and its Acknowledge his. Two ways a card comes to it: the task put the second question beside
 * the first, or another card was merged in. Real server, real keys, invented garden words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card']
const SIZES = [[1568, 995], [390, 844]] as const, WAYS = ['beside', 'merged'] as const, LOOKS = ['plain', 'light'] as const
type Way = (typeof WAYS)[number]
const now = Date.now(), at = (min: number) => new Date(now - min * 60_000).toISOString()
const idOf = (s: number, l: number, way: Way, from = 0) => `th-0000d8${s}${l}${WAYS.indexOf(way)}${from}`
const MONTH = { ask: 'When do we sow the carrots?', of: ['In March', 'In April'] }, MONTH_AGAIN = { ask: 'In which month do the carrots go in?', of: MONTH.of }, DOOR = { ask: 'What colour is the barn door?', of: ['Red door', 'Blue door'] }
const OWN = { user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there' }

/** A card that says `says`, the last of them the question in its box. A question before it is kept open beside it, `read`: he is done with it. */
const cardOf = (id: string, title: string, says: Array<typeof MONTH & { read?: true } | string>, from: number) => {
  const x = id.slice(3), when = (i: number) => at(from - i * 5), last = says.length - 1, q = says[last] as typeof MONTH
  return {
    id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(from + 10), updatedAt: when(last), latest: title, ask: q.ask, askId: `ak-${x}${last}`, needsAt: when(last), reply: `About it: ${q.ask}`, replyAt: when(last),
    options: q.of.map((label, i) => ({ id: `o${i + 1}`, label })), ...OWN,
    messages: [{ id: `tm-${x}1`, at: at(from + 10), text: `please plan it: ${title}`, via: 'chat', req: 1, round: 'A', readsNothing: true, replies: says.map((a, i) => ({
      id: `rp-${x}${i}`, name: `A${i + 1}`, at: when(i), filedAt: when(i), placed: true,
      ...(typeof a === 'string' ? { kind: 'answer', from: 'answer', text: a } : { kind: 'ask', from: 'ask', text: `About it: ${a.ask}`, ask: a.ask, askId: `ak-${x}${i}`, options: a.of, ...(a.read ? { acted: { at: when(last), how: 'ack' } } : i < last ? { undecided: true, keptOpen: when(last) } : {}) }),
    })) }],
  }
}
const leads = new Map<string, { task: string; sid: string }>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const s of SIZES.keys()) for (const l of LOOKS.keys()) {
    const project = `Yard ${s}${l} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Plan the yard', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, [
      cardOf(idOf(s, l, 'beside'), 'The yard beside', [MONTH, DOOR], 40),
      cardOf(idOf(s, l, 'merged'), 'The yard merged', [MONTH], 50),
      cardOf(idOf(s, l, 'merged', 1), 'The yard to merge', ['The garden beside came up.', { ...MONTH_AGAIN, read: true }, DOOR], 40),
    ])
    leads.set(`${s}${l}`, { task, sid: await startNode(request, task) })
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/opened-${name}.png` }) }
const pressAll = async (keys: Locator) => { for (let i = 0; i < 6 && await keys.count(); i++) { const n = await keys.count(); await keys.first().evaluate((el) => el.scrollIntoView({ block: 'center' })); await keys.first().click(); await expect.poll(() => keys.count()).toBeLessThan(n) } }

for (const [s, [w, h]] of SIZES.entries()) for (const [l, look] of LOOKS.entries()) for (const way of WAYS) test(`the question he answered shows his choice, ${way}, ${look}, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const { task, sid } = leads.get(`${s}${l}`)!, id = idOf(s, l, way), name = `${way}-${look}-${w}`
  const [his, other] = way === 'beside' ? [{ q: MONTH, pick: 'In April' }, DOOR] : [{ q: DOOR, pick: 'Blue door' }, MONTH]
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, ...(look === 'light' ? ['threads_light_card'] : [])], look === 'light' ? [] : ['threads_light_card'])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toBeVisible({ timeout: 60_000 })
  await pane.getByTestId('org-threads-view-list').click()
  if (way === 'merged') await nodeSays(request, task, idOf(s, l, way, 1), { merge_into: id, decision: 'same', left_open: 'none' })
  const option = (label: string) => card.getByTestId('org-answer-option').filter({ hasText: label }).filter({ visible: true })
  const live = (label: string) => card.locator('[data-testid="org-answer-option"]:enabled').filter({ hasText: label }).filter({ visible: true })
  for (const label of [...his.q.of, ...other.of]) await expect(live(label), `${label} waits for him`).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot(page, `${name}-0`)

  /** His answer stands, to change while `changes`; the other question waits, once. */
  const answered = async (when: string, drawn = true, changes = false) => {
    if (drawn) await expect(option(his.pick).first(), `${his.pick} is his choice, ${when}`).toHaveAttribute('data-chosen', 'true')
    for (const label of his.q.of) await expect(live(label), `${label} is ${changes ? 'his' : 'no choice'} to press, ${when}`).toHaveCount(changes ? 1 : 0)
    for (const label of other.of) await expect(live(label), `${label} waits, ${when}`).toHaveCount(1)
    await expect(card.getByTestId('org-thread-decision-ack').filter({ visible: true }), `one Acknowledge of a question, ${when}`).toHaveCount(1)
    if (look === 'plain') await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you')
  }
  const served = async () => {
    const { threads } = await (await request.get(`/api/v1/tasks/${task}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label?: string } } }> }> }> }
    return threads.find((x) => x.id === id)!.messages.flatMap((m) => m.replies ?? []).filter((r) => r.ask === his.q.ask).map((r) => r.acted?.pick?.label)
  }
  await option(his.pick).click()
  await expect.poll(served, { timeout: 30_000 }).toEqual([his.pick])
  await answered('once the server has it', true, true)
  await shot(page, `${name}-1-picked`)
  await nodeSays(request, task, id, { state: 'answered', reply: `${his.pick} it is.` })
  const reply = card.getByText(`${his.pick} it is.`).filter({ visible: true })
  // The lighter card says that something came, and shows it at his press.
  if (look === 'light') await card.getByRole('button', { name: '1 new', exact: true }).click()
  await expect(reply).toHaveCount(1)
  await answered('with the reply to it there')
  await pressAll(card.locator('button:not([data-testid="org-thread-decision-ack"])').filter({ hasText: /^Acknowledge$/ }).filter({ visible: true }))
  // The lighter card has no Hide all: what he is done with folds as he leaves the list and comes back.
  if (look === 'plain') await card.getByRole('button', { name: /^Hide all/ }).filter({ visible: true }).first().click()
  else for (const view of ['time', 'list']) await pane.getByTestId(`org-threads-view-${view}`).click()
  await expect(reply, 'folded away').toHaveCount(0)
  await answered('folded away', false)
  await shot(page, `${name}-2-hidden`)
  const lines = card.locator('[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-request-fold"][aria-expanded="false"], [data-testid="org-thread-box-line"][aria-expanded="false"]').filter({ visible: true })
  await pressAll(lines)
  await answered('the line opened again')
  await shot(page, `${name}-3-opened`)
  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await answered('loaded again', false)
  await pressAll(lines)
  await answered('loaded again and opened')
  await shot(page, `${name}-4-reloaded`)
})
