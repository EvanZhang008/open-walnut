/**
 * A decision he has not made stays on his card after a plain reply of the agent (src/core/org/undecided.ts): the agent asks,
 * then writes an ordinary answer marked answered, then done; the question and its choices wait on, through a reload too, and
 * his pick ends it. The agent alone ends one in three ways: void with its reason, on a card that stays or by a close, and
 * another question in its place, also by the card line of the very turn that asked the first. At 1568 and 390 px. Fake data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.STAYS_SHOTS ?? 'test-results/decision-stays'
const ON = [...PROD, 'threads_keys_below', 'threads_ack_clear', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_request_response', 'threads_answer_before_ask', 'threads_reply_is_card', 'threads_reply_tag', 'threads_reply_said', 'threads_ack_boxes', 'threads_node_closes_finished', 'threads_organize']
const WIDTHS = [1568, 390] as const
const DAYS = ['Saturday', 'Sunday']
/** The card he picks on, and one for each end that is the agent's. */
const CARDS = ['pick', 'void', 'close', 'next', 'line'] as const
type Which = (typeof CARDS)[number]
const NAMES: Record<Which, string> = { pick: 'Tulips', void: 'Crocus', close: 'Dahlia', next: 'Iris', line: 'Lily' }
const idOf = (w: number, c: Which = 'pick') => `th-0000000e${w === 390 ? 'b' : 'a'}00${CARDS.indexOf(c)}`
/** Each card asks its own: one he answered is not asked again word for word on another card. */
const qOf = (w: number, c: Which) => `Which day do we plant the ${NAMES[c].toLowerCase()} ${w === 390 ? 'in the pots' : 'by the wall'}?`
const KIND = { user_kind: 'user_own', user_kind_why: 'He plants them himself, on a day he is free' }
const now = Date.now(), ago = (m: number) => new Date(now - m * 60_000).toISOString()
const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined

/** His question, answered and read: the agent asks him on it in the walk. */
const card = (w: number, c: Which) => {
  const id = idOf(w, c), m = id.replace('th-', 'tm-')
  return { id, title: `${NAMES[c]} ${w} ${STAMP}`, titled: true, state: 'answered', reply: 'Three times their own height.', replyAt: ago(79), latest: 'Depth told', createdAt: ago(90), updatedAt: ago(70), by: `task:${lead}`,
    messages: [{ id: m, at: ago(80), text: 'How deep do the bulbs go?', asks: 'How deep the bulbs go', via: 'chat', req: CARDS.indexOf(c) + 1 + (w === 390 ? 10 : 0), round: 'A', readAt: ago(70), readsNothing: true, answer: { text: 'Three times their own height.', at: ago(79), part: true },
      replies: [{ name: 'A1', id: id.replace('th-', 'rp-'), at: ago(79), filedAt: ago(79), kind: 'answer', text: 'Three times their own height.', from: 'answer', acted: { how: 'ack', at: ago(70) } }] }] }
}

test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT)
  fs.mkdirSync(SHOTS, { recursive: true })
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(ON.map((f) => [f, true])))
  const project = `Garden stays ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(walnutHome, lead, WIDTHS.flatMap((w) => CARDS.map((c) => card(w, c))))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const at = (page: Page, w: number, c: Which): Locator => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${idOf(w, c)}"]:not([data-copy])`)
/** The card, open. */
async function shown(page: Page, w: number, c: Which): Promise<Locator> {
  const l = at(page, w, c)
  await expect(l).toHaveCount(1, { timeout: 30_000 })
  const show = l.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await l.scrollIntoViewIfNeeded()
  return l
}
const choices = (c: Locator) => c.getByTestId('org-answer-option').and(c.page().locator(':visible'))
/** Those he can still press: a question that is over stands greyed where it was until he leaves. */
const pressable = (c: Locator) => choices(c).and(c.page().locator(':enabled'))
/** A write of the agent on its own card, as its thread_update sends it. */
async function agentWrites(request: APIRequestContext, w: number, c: Which, patch: object, code = 200): Promise<void> {
  const res = await request.patch(`/api/v1/tasks/${lead}/threads/${idOf(w, c)}`, { headers: { 'x-walnut-caller-sid': sid }, data: patch })
  expect(res.status(), await res.text()).toBe(code)
}
const asks = (request: APIRequestContext, w: number, c: Which, q = qOf(w, c), labels = DAYS) => agentWrites(request, w, c, { state: 'needs', ask: q, reply: q, options: labels.map((label) => ({ label })), ...KIND })
const says = async (request: APIRequestContext, w: number, c: Which) => {
  const { threads } = await (await request.get(`/api/v1/tasks/${lead}/threads`)).json() as { threads: Array<{ id: string; status5?: { thread: string } }> }
  return threads.find((x) => x.id === idOf(w, c))?.status5?.thread
}
async function start(page: Page, w: number): Promise<void> {
  await page.setViewportSize({ width: w, height: 900 })
  await isolateUiPrefs(page); await pinPageFlags(page, ON, []); await seedColumns(page, [sid])
  await loadHome(page)
}

for (const w of WIDTHS) {
  test(`${w}: a plain reply, answered and then done, leaves the question and its choices, a reload too, until he picks`, async ({ page, request }) => {
    await start(page, w)
    await asks(request, w, 'pick')
    let c = await shown(page, w, 'pick')
    const shot = (name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })
    const waits = async () => {
      await expect(c).toContainText(qOf(w, 'pick'))
      await expect(choices(c)).toHaveText(DAYS.map((d) => new RegExp(d)))
      expect(await says(request, w, 'pick')).toBe('decide')
    }
    await expect(choices(c)).toHaveCount(2, { timeout: 30_000 })
    await waits(); await shot('1-asked')
    await agentWrites(request, w, 'pick', { state: 'answered', reply: 'The soil came today, and it is dug in.' })
    await expect(c).toContainText('The soil came today', { timeout: 30_000 })
    await waits(); await shot('2-after-answered')
    await agentWrites(request, w, 'pick', { state: 'done', reply: 'The path beside the bed is swept.' })
    await expect(c).toContainText('The path beside the bed', { timeout: 30_000 })
    await waits(); await shot('3-after-done')
    await loadHome(page)
    c = await shown(page, w, 'pick')
    await waits(); await shot('4-reloaded')
    await choices(c).nth(1).click()
    await expect.poll(() => says(request, w, 'pick'), { timeout: 30_000 }).not.toBe('decide')
    await expect(pressable(c)).toHaveCount(0)
    await shot('5-picked')
    // His pick answered: over one with no answer yet the same question goes on no other card, and the next test asks it on three.
    await agentWrites(request, w, 'pick', { state: 'answered', reply: 'The bulbs go in on the day you picked.' })
  })

  test(`${w}: the agent ends one by saying it is void and why, or by another question in its place`, async ({ page, request }) => {
    // Asked before he opens the page: cards that come while he reads wait behind "Show new cards".
    for (const c of ['void', 'close', 'next'] as const) await asks(request, w, c)
    await start(page, w)
    const shot = (c: Locator, name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })

    const isVoid = await shown(page, w, 'void')
    await expect(choices(isVoid)).toHaveCount(2, { timeout: 30_000 })
    // The door thread_update sends its `outdated` through.
    const flagged = await request.post('/api/v1/org/organize/outdated', { headers: { 'x-walnut-caller-sid': sid }, data: { node: lead, thread: idOf(w, 'void'), why: 'The bulbs were sold' } })
    expect(flagged.status(), await flagged.text()).toBe(200)
    await expect(pressable(isVoid)).toHaveCount(0, { timeout: 30_000 })
    await expect(isVoid.getByTestId('org-thread-outdated')).toContainText('The bulbs were sold')
    // Its reason stands in the question's own box, not only at the top of the card.
    await expect(isVoid.locator('[data-decision-box]')).toContainText('No longer asked: The bulbs were sold. Moved to')
    await isVoid.locator('[data-decision-box]').scrollIntoViewIfNeeded()
    await shot(isVoid, '6-void')

    const next = await shown(page, w, 'next')
    await expect(choices(next)).toHaveCount(2, { timeout: 30_000 })
    await asks(request, w, 'next', 'Red or white irises?', ['Red', 'White'])
    await expect(choices(next)).toHaveText([/Red/, /White/], { timeout: 30_000 })
    await shot(next, '7-new-question')

    const closed = await shown(page, w, 'close')
    await expect(choices(closed)).toHaveCount(2, { timeout: 30_000 })
    await agentWrites(request, w, 'close', { close: 'dropped' }, 409)
    await shot(closed, '8-close-without-a-reason-refused')
    await expect(pressable(closed)).toHaveCount(2)
    await agentWrites(request, w, 'close', { close: 'dropped', close_why: 'The dahlias froze' })
    await expect(pressable(at(page, w, 'close'))).toHaveCount(0, { timeout: 30_000 })
    await page.screenshot({ path: `${SHOTS}/${w}-9-closed-with-its-reason.png` })
    for (const [c, says5] of [['void', false], ['close', false], ['next', true]] as const) expect(await says(request, w, c) === 'decide', c).toBe(says5)

    // It is kept with the question: the agent writes on, its line at the top goes, and the page is drawn anew.
    await agentWrites(request, w, 'void', { state: 'answered', reply: 'The empty bed is raked.' })
    await loadHome(page)
    const later = await shown(page, w, 'void')
    await expect(later).toContainText('The empty bed is raked.', { timeout: 30_000 })
    await expect(later.getByTestId('org-thread-outdated')).toHaveCount(0)
    // The page drawn anew folds what is over into one line.
    await later.getByRole('button', { name: /^Acknowledged/ }).first().click()
    await expect(later.getByTestId('org-thread-taken-back')).toHaveText(/: The bulbs were sold$/)
    await expect(later).toContainText(qOf(w, 'void'))
    await later.getByTestId('org-thread-taken-back').scrollIntoViewIfNeeded()
    await shot(later, '10-void-later')
  })

  test(`${w}: one question waits and the line of that turn's reply asks another: the first is replaced, the second asks, a reload too`, async ({ page, request }) => {
    await asks(request, w, 'line')
    await start(page, w)
    let c = await shown(page, w, 'line')
    const shot = (name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })
    await expect(pressable(c)).toHaveText(DAYS.map((d) => new RegExp(d)), { timeout: 30_000 })
    await shot('11-one-waits')
    const WORDS = 'The watering can leaks at the seam.', NEXT = 'Mend the can or buy a new one?'
    await send(request, 'post', `/api/v1/sessions/${sid}/messages`, { text: `snapshot-clean-turn:${WORDS}\n\n<walnut-card thread="${idOf(w, 'line')}" needs="you" ask="${NEXT}" options="Mend it; Buy one" kind="${KIND.user_kind}" why="${KIND.user_kind_why}" latest="The can leaks"/>` })
    const second = async () => {
      await expect(pressable(c)).toHaveText([/Mend it/, /Buy one/], { timeout: 30_000 })
      await expect(c.getByText(WORDS, { exact: true }).and(page.locator(':visible'))).toHaveCount(1)
      expect(await says(request, w, 'line')).toBe('decide')
    }
    await second(); await shot('12-second-asks')
    await loadHome(page)
    c = await shown(page, w, 'line')
    await second(); await shot('13-second-asks-reloaded')
    // The first is over: it stands and says so, with nothing to press (the page draws no choices on a question that was replaced: request-decided.ts), in the fold of what is over, or in his Request folded whole.
    const over = c.getByRole('button', { name: /^Acknowledged/ }), request1 = c.getByText('How deep the bulbs go').first()
    if (!(await over.count())) await request1.click()
    if (await over.count()) await over.first().click()
    await expect(c).toContainText(qOf(w, 'line'))
    // "Replaced" where the second was asked under the same words of his, else only over (decision-ended.ts endedOf).
    await expect(c).toContainText(/Replaced by a newer question|No longer asked/)
    await expect(pressable(c)).toHaveText([/Mend it/, /Buy one/])
    await c.getByText(qOf(w, 'line')).first().scrollIntoViewIfNeeded()
    await shot('14-the-first-replaced')
  })
}
