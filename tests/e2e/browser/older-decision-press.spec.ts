/**
 * One Request asks him two decisions, with an update he has not read in it. He presses an option of the older one: the update is
 * read from his press, before the server has his answer, and the newer decision waits on (2026-12-29: the update said "Needs you"
 * for 1 to 2 s more, where a press on the newer one read it at once). Nothing moves; an answer that did not go leaves the update
 * his to read again. Taken, the task replies and asks the older one again, then the newer one, in the same words and with no word of which it is: each has
 * its choices to press, now and after a reload (undecided-write.ts leaveWaiting). His sends are held on their way by the page itself. Real server, real keys, invented garden words.
 */
import { expect, test, type Page } from '@playwright/test'
import { armHold, holdSends } from './chat-card-send-hold'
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
const SIZES = [[1568, 995], [390, 844]] as const
const WAYS = ['taken', 'refused'] as const
type Way = (typeof WAYS)[number]
/** How long the page keeps his answer: long enough to see that nothing waits for the server. */
const HOLD_MS = 6_000
const now = Date.now(), at = (min: number) => new Date(now - min * 60_000).toISOString()
const idOf = (s: number, way: Way) => `th-0000d7${s}${WAYS.indexOf(way)}00`
const rp = (s: number, way: Way, n: number) => `rp-${idOf(s, way).slice(3)}${n}`
const UPDATE = 'Nine poles stand and the string is on.'
const OLDER = ['Reed', 'Willow'], NEWER = ['The tin one', 'The long one']

const cardOf = (s: number, way: Way) => {
  const id = idOf(s, way), q = (what: string) => `${what}, bed ${s}${WAYS.indexOf(way)}?`
  const said = (n: number, min: number, over: object) => ({ id: rp(s, way, n), name: `A${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', ...over })
  const asks = (n: number, min: number, ask: string, options: string[], over: object = {}) => said(n, min, { kind: 'ask', from: 'ask', text: `About it: ${ask}`, ask, askId: `ak-${id.slice(3)}${n}`, options, ...over })
  return {
    id, title: `Bean poles ${way} ${s} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(20), latest: 'The poles', ask: q('Which can waters it'), askId: `ak-${id.slice(3)}3`, needsAt: at(20), reply: `About it: ${q('Which can waters it')}`, replyAt: at(20),
    options: NEWER.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there',
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(60), text: 'how are the bean poles doing', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [
      said(1, 40, { text: UPDATE }),
      asks(2, 30, q('Reed or willow for the last one'), OLDER, { undecided: true, keptOpen: at(20) }),
      asks(3, 20, q('Which can waters it'), NEWER),
    ] }],
  }
}
const leads = new Map<number, { task: string; sid: string }>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) {
    const project = `Poles ${s} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Set the poles', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, WAYS.map((way) => cardOf(s, way)))
    leads.set(s, { task, sid: await startNode(request, task) })
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/older-${name}.png` }) }

for (const [s, [w, h]] of SIZES.entries()) for (const way of WAYS) test(`an option of the older decision reads the update at his press, ${way}, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const { task, sid } = leads.get(s)!, id = idOf(s, way)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await holdSends(page)
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toBeVisible({ timeout: 60_000 })
  await pane.getByTestId('org-threads-view-list').click()
  const option = (label: string) => card.getByTestId('org-answer-option').filter({ hasText: label })
  const update = card.getByTestId('org-request-response').filter({ hasText: UPDATE })
  const asked = card.getByTestId('org-request-response').filter({ hasText: 'Reed or willow for the last one' })
  await expect(update).toHaveAttribute('data-needs-him', '')
  await expect(asked).toContainText('Needs you')
  for (const label of [...OLDER, ...NEWER]) await expect(option(label)).toBeEnabled()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  /** Where the update and every choice are on the screen. */
  const places = () => card.evaluate((el, words) => [[...el.querySelectorAll('[data-testid="org-request-response"]')].find((x) => x.textContent!.includes(words))!, ...el.querySelectorAll('[data-testid="org-answer-option"]')].map((x) => Math.round(x.getBoundingClientRect().top)), UPDATE)
  const still = async (was: number[], when: string) => { const is = await places(); expect(is, when).toHaveLength(was.length); for (const [i, y] of is.entries()) expect(Math.abs(y - was[i]!), `${when}: ${was} to ${is}`).toBeLessThanOrEqual(1) }
  const served = async () => {
    const { threads } = await (await request.get(`/api/v1/tasks/${task}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ id: string; acted?: unknown }> }> }> }
    return Object.fromEntries(threads.find((x) => x.id === id)!.messages.flatMap((m) => m.replies ?? []).map((r) => [r.id.slice(-1), !!r.acted]))
  }
  const was = await places()
  await shot(page, `${w}-${way}-0`)
  await armHold(page, HOLD_MS, way === 'refused' ? 'Not taken, a test' : '')
  await option('Willow').click()
  await expect(option('Willow')).toHaveAttribute('data-chosen', 'true')
  await expect(update, 'read before the server has his answer').not.toHaveAttribute('data-needs-him', '', { timeout: HOLD_MS - 2_000 })
  await expect(asked, 'nor does the question he answered').not.toContainText('Needs you', { timeout: 2_000 })
  await expect(option('Reed'), 'no other pick while this one is on its way').toBeDisabled()
  await shot(page, `${w}-${way}-1-pressed`)
  await still(was, 'at his press')
  for (const label of NEWER) await expect(option(label), 'the newer one waits').toBeEnabled()
  await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you')
  expect(await served(), 'the server knows nothing of it yet').toEqual({ 1: false, 2: false, 3: false })
  expect(await page.evaluate(() => Number.isNaN((window as unknown as { __gnHold: { left: number } }).__gnHold.left)), 'all of it while the page held his answer').toBe(true)
  if (way === 'refused') {
    await expect(update, 'his to read again').toHaveAttribute('data-needs-him', '', { timeout: 20_000 })
    await expect(asked).toContainText('Needs you')
    for (const label of [...OLDER, ...NEWER]) await expect(option(label)).toBeEnabled()
    expect(await served()).toEqual({ 1: false, 2: false, 3: false })
    return
  }
  await expect.poll(served, { timeout: 20_000 }).toEqual({ 1: true, 2: true, 3: false })
  await expect(update).not.toHaveAttribute('data-needs-him', '')
  await still(was, 'once the server has it')
  await expect(option('Willow'), 'his pick stands').toHaveAttribute('data-chosen', 'true')
  await expect(option('Reed'), 'and is his to change till the agent goes on with it').toBeEnabled()
  await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you')
  await shot(page, `${w}-${way}-2-taken`)
  await armHold(page, 0)
  const own = { user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there' }, words = (what: string) => `${what}, bed ${s}${WAYS.indexOf(way)}?`
  const asks = (what: string, options: string[], reply: string) => nodeSays(request, task, id, { state: 'needs', ask: words(what), options: options.map((label) => ({ label })), reply, ...own })
  const live = (label: string) => card.locator('[data-testid="org-answer-option"]:enabled').filter({ hasText: label })
  await nodeSays(request, task, id, { state: 'answered', reply: 'Willow it is.' })
  for (const label of NEWER) await expect(live(label), 'the reply ends no other question').toHaveCount(1)
  await asks('Reed or willow for the last one', OLDER, 'The willow is sold out until spring.')
  const both = async (when: string) => { for (const label of [...OLDER, ...NEWER]) await expect(live(label), `${label} ${when}`).toHaveCount(1); await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you') }
  await both('asked again')
  await shot(page, `${w}-${way}-3-again`)
  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await both('loaded again')
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot(page, `${w}-${way}-4-reloaded`)
})
