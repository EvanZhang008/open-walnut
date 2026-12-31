/**
 * A question he answered stands once on its card while he looks (thread-decided.ts): the greyed box he pressed in is the one
 * copy of it till the card is drawn anew. The agent asked under its own first post; the card's summary is that post and the
 * question's explanation in one text ('longer'), the explanation alone ('update'), or the first post asked itself ('own').
 * He picks a choice, or types his answer: no painted frame has the card, the box or the card under it anywhere else, and
 * nothing is said twice. The agent's reply then adds itself alone, under that box. The page drawn anew has the question once
 * too, in its Request. The last row of a decision he answered in words of his own says "Replied" in a word at each width, with its time in sight. And where he drew it anew before the reply came, the reply comes right under his words and nothing folds. At 2504, 1568 and 390 px. Fake data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { readsPaint, type PaintReader } from './painted-frames'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { decisionRow, numberThreads, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.SAID_ONCE_SHOTS ?? 'test-results/decision-said-once'
/** Threads as the user has them: these on, those off. */
const ON = [
  'ask_threads', 'asks_once_across_org', 'letters_as_threads', 'reply_language_gate', 'reply_thread_line',
  'reply_turn_threads', 'task_threads', 'thread_id_links', 'threads', 'threads_ack_clear', 'threads_ack_every_card', 'threads_ack_stays',
  'threads_answer_before_ask', 'threads_apart_own_card', 'threads_benchmark', 'threads_box_input', 'threads_branch_keeps_parent',
  'threads_card_boxes', 'threads_card_check', 'threads_card_stream', 'threads_cards_tree',
  'threads_chat_cards', 'threads_choice_reads_box', 'threads_close_motion', 'threads_compact', 'threads_complete_task_closes',
  'threads_conversation_status', 'threads_feed_stable', 'threads_fold_by_state', 'threads_followup_joins',
  'threads_hand_quoted', 'threads_holding_ack', 'threads_keys_below', 'threads_layers', 'threads_layers_auto', 'threads_leave_at_once',
  'threads_line_words_current', 'threads_modes', 'threads_node_closes_finished', 'threads_one_card', 'threads_one_matter_open', 'threads_organize',
  'threads_pop_up', 'threads_ref_cards', 'threads_request_readable', 'threads_request_response', 'threads_search', 'threads_sqlite', 'threads_sweep',
  'threads_time_view', 'threads_working_by_task', 'top_thread',
]
const OFF = [
  'threads_agent_files', 'threads_chat_first', 'threads_close_settled', 'threads_compact_ask', 'threads_decision_one_card', 'threads_done_group',
  'threads_explicit_open', 'threads_join_later', 'threads_kept_by_walnut', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_said',
  'threads_reply_tag', 'threads_requests', 'threads_settle_seen_own',
]
const WIDTHS = [2504, 1568, 390] as const
/** Each walk has a card of its own: what its summary is, and how he answers. */
const WALKS = ['longer', 'typed', 'update', 'own', 'reloaded'] as const
type Walk = (typeof WALKS)[number]
const BEDS = ['South bed', 'North bed']
/** Each card asks its own: one question on two cards is one decision, and his answer on one ends both (2026-12-27; thread-decision-own-answer.spec.ts walks that). */
const askOf = (w: number, walk: Walk) => `Which bed takes the bulbs of walk ${WIDTHS.indexOf(w as never) * WALKS.length + WALKS.indexOf(walk) + 1}?`
const NEWS = 'The beds were measured this morning: both take forty bulbs in four rows, and the soil is loose enough to plant today.'
const WHY = 'Two beds are free for the bulbs. The south bed warms first and drains well; the north bed keeps the frost longer, and the net fits it as it is.'
const REPLY = 'The bulbs are in the ground, four rows of ten.', TYPED = 'The north one, it is closer'
const now = Date.now(), ago = (m: number) => new Date(now - m * 60_000).toISOString()
const idOf = (w: number, walk: Walk | 'below') => `th-0000001${WIDTHS.indexOf(w as never)}${[...WALKS, 'below'].indexOf(walk)}000`
const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined

const card = (w: number, walk: Walk) => {
  const id = idOf(w, walk), rp = id.replace('th-', 'rp-').slice(0, -1), own = walk === 'own', askId = id.replace('th-', 'ask-'), Q = askOf(w, walk)
  // The message that asks holds the card's summary, as every write of the server stores it.
  const reply = walk === 'longer' || walk === 'typed' || walk === 'reloaded' ? `${NEWS}\n\n${WHY}` : WHY
  const news = { id: `${rp}1`, name: 'A1', at: ago(200), filedAt: ago(200), kind: 'update', text: NEWS, from: 'opener', n: 1 }
  const ask = { id: `${rp}2`, name: own ? 'A1' : 'A2', at: ago(20), filedAt: ago(20), kind: 'ask', text: reply, from: 'ask', ask: Q, askId, options: BEDS, n: own ? 1 : 2 }
  return {
    id, title: `Bulbs, ${walk} ${w} ${STAMP}`, titled: true, state: 'needs', ask: Q, askId, needsAt: ago(20), options: BEDS.map((label, i) => ({ id: `bed-${i + 1}`, label })), latest: 'Waiting for the bed',
    reply, replyAt: ago(20), createdAt: ago(200), updatedAt: ago(20), description: 'Choose the bed for the bulbs, so that they are planted before the frost.', messages: [],
    opener: { text: own ? WHY : NEWS, at: ago(own ? 20 : 200), from: 'node', by: `task:${lead}`, req: 1, round: 'A', replies: own ? [ask] : [news, ask] },
  }
}

test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(PORT)
  fs.mkdirSync(SHOTS, { recursive: true })
  release = await holdServerFlags(request, walnutHome, { ...Object.fromEntries(ON.map((f) => [f, true])), ...Object.fromEntries(OFF.map((f) => [f, false])) })
  const project = `Garden once ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(walnutHome, lead, WIDTHS.flatMap((w) => WALKS.map((walk) => card(w, walk))))
  await numberThreads(request, lead, idOf(WIDTHS[0], WALKS[0]))
  sid = await startNode(request, lead)
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const cards = (page: Page): Locator => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view').locator('[data-testid="org-thread"]:not([data-copy])')
/** The card, open. */
async function shown(page: Page, id: string): Promise<Locator> {
  const c = cards(page).and(page.locator(`[data-thread-id="${id}"]`))
  // One whose agent is at work on his answer is in a group that starts shut.
  const working = page.getByTestId('threads-only-view').getByRole('button', { name: /^WIP/ })
  await expect(c.or(working).first()).toBeVisible({ timeout: 30_000 })
  if (!await c.count()) await working.click()
  await expect(c).toHaveCount(1, { timeout: 30_000 })
  const show = c.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  return c
}
const served = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${lead}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; state: string }> }).threads.find((t) => t.id === id)!
/** How often the card says each: the agent's news, the question, its explanation, and the choices in sight. */
const said = (c: Locator, ask: string) => c.evaluate((el, words) => {
  const text = (el as HTMLElement).innerText.replace(/\s+/g, ' ')
  const counts = Object.fromEntries(Object.entries(words).map(([k, w]) => [k, text.split(w).length - 1]))
  return { ...counts, choices: [...el.querySelectorAll('[data-testid="org-answer-option"]')].filter((x) => x.getClientRects().length).length }
}, { news: NEWS, question: ask, why: WHY })

/** From now on, in each painted frame: where the box he answers in, the card's edges and the card under it stand; every other place than the first, with its time. */
async function watch(page: Page, id: string): Promise<{ moves: () => Promise<string[]> }> {
  await readsPaint(page)
  await page.evaluate((id) => {
    const w = window as never as PaintReader & { moves: string[]; watching: number }, t0 = performance.now(), turn = (w.watching = (w.watching ?? 0) + 1)
    let was: number[] | null = null
    w.moves = []
    w.onPaint(() => {
      const all = [...document.querySelectorAll<HTMLElement>('.main-page-session-column [data-testid="org-thread"]:not([data-copy])')], i = all.findIndex((x) => x.dataset.threadId === id)
      return [all[i], all[i]?.querySelector('[data-decision-box]'), all[i + 1]]
    }, ([c, box, next]) => {
      if (w.watching !== turn) return false
      const is = [c?.top, c?.height, box?.top, box?.height, next?.top].map((x) => x ?? -1)
      if (was?.some((x, i) => Math.abs(x - is[i]!) > 1) && w.moves.length < 30) w.moves.push(`${Math.round(performance.now() - t0)} ms: card, its height, box, its height, next card: ${was.map(Math.round).join(' ')} to ${is.map(Math.round).join(' ')}`)
      else if (was) return
      was = is
    })
  }, id)
  return { moves: () => page.evaluate(() => (window as never as { moves: string[] }).moves) }
}

for (const w of WIDTHS) for (const walk of ['longer', 'typed', 'update', 'own'] as const) {
  test(`${w}: the question he answered stands once while he looks and after (${walk})`, async ({ page, request }) => {
    const id = idOf(w, walk)
    await page.setViewportSize({ width: w, height: w === 2504 ? 1363 : 900 })
    await isolateUiPrefs(page); await pinPageFlags(page, ON, OFF); await seedColumns(page, [sid])
    await loadHome(page)
    let c = await shown(page, id)
    const box = c.locator('[data-decision-box]'), choice = box.getByTestId('org-answer-option').filter({ hasText: BEDS[0]! })
    // The page, never the card alone: a card taller than a phone would make the window its height, and move all of it.
    const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${w}-${walk}-${name}.png` })
    await expect(choice).toBeVisible({ timeout: 30_000 })
    await choice.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    if (walk === 'typed') { const field = box.getByTestId('org-thread-decision-answer').locator('textarea'); await field.click(); await field.fill(`slow:500 ${TYPED}`) }
    await framesDrawn(page, 60)
    const asked = await said(c, askOf(w, walk)), high = async () => Math.round((await c.boundingBox())!.height), before = await high()
    expect(asked).toMatchObject({ question: 1, why: 1, choices: 2 })
    await shot('1-asked')

    const pressed = await watch(page, id)
    if (walk === 'typed') await page.keyboard.press('Enter'); else await choice.click()
    await expect.poll(async () => (await served(request, id)).state, { timeout: 30_000 }).not.toBe('needs')
    // His act is filed and the card hears of it a moment later: what grew it came about a second after his press.
    await framesDrawn(page, 300)
    const moved = await pressed.moves()
    await shot('2-answered')
    console.log(`=== ${w} ${walk} answered: ${before} to ${await high()} px`, JSON.stringify(moved))
    expect.soft(await said(c, askOf(w, walk)), 'nothing is said twice once he answered').toEqual(asked)
    expect.soft(moved, 'nothing moves in any frame after his press').toEqual([])
    const his = page.locator(`.main-page-session-column [data-thread-id="${id}"]:not([data-copy])`).getByText(TYPED).filter({ visible: true })
    await expect.soft(his, 'what he typed is said once').toHaveCount(walk === 'typed' ? 1 : 0)

    const answered = await high(), stood = await box.boundingBox()
    const res = await request.patch(`/api/v1/tasks/${lead}/threads/${id}`, { data: { reply: REPLY, state: 'answered', latest: 'Planted' }, headers: { 'x-walnut-caller-sid': sid } })
    expect(res.status(), await res.text()).toBe(200)
    await expect(c.getByText(REPLY).filter({ visible: true })).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 90)
    await shot('3-replied')
    await expect.soft(his, 'and once with the reply').toHaveCount(walk === 'typed' ? 1 : 0)
    expect.soft(await said(c, askOf(w, walk)), 'nor once the agent replied').toEqual(asked)
    if (walk === 'typed') expect.soft(await decisionRow(box), 'its last row says what he did, and when it was asked').toEqual({ says: 'Replied', time: true, ring: false, wrong: [] })
    const now = await box.boundingBox()
    expect.soft(Math.max(Math.abs((now?.y ?? 9999) - stood!.y), Math.abs((now?.height ?? 9999) - stood!.height)), 'his box stands where it stood').toBeLessThanOrEqual(1)
    const added = await c.locator('[data-testid="org-thread-entry"]:not([data-decision-box])').filter({ hasText: REPLY }).evaluateAll((all) => all.reduce((n, el) => n + el.getBoundingClientRect().height, 0))
    const grew = (await high()) - answered
    console.log(`=== ${w} ${walk} replied: grew ${grew} px, the reply's own box ${Math.round(added)} px`)
    // The reply's own box and the gap over it.
    expect.soft(grew, 'the card grew by the reply alone').toBeLessThanOrEqual(added + 24)

    await loadHome(page)
    c = await shown(page, id)
    await expect(c.getByText(REPLY).filter({ visible: true })).toHaveCount(1, { timeout: 30_000 })
    // What he is done with is in lines now: each opened, as he would to read it.
    const shut = c.getByTestId('org-thread-boxes').locator('button[aria-expanded="false"]:not([aria-haspopup], [data-testid="org-thread-box-reply"])').and(page.locator(':visible'))
    for (let n = 0; n < 6 && await shut.count(); n++) await shut.first().click()
    await shot('4-drawn-anew')
    await expect(c.locator('[data-decision-box]')).toHaveCount(0)
    expect(await said(c, askOf(w, walk)), 'the card drawn anew says each once').toEqual({ news: walk === 'own' ? 0 : 1, question: 1, why: 1, choices: 2 })
    await expect(his, 'and his own answer once').toHaveCount(walk === 'typed' ? 1 : 0)
  })
}

/** Where each part of the answered question stands on the card, from its top; -1: nowhere. */
const parts = (c: Locator, ask: string) => c.evaluate((el, words) => {
  const top = el.getBoundingClientRect().top, all = [...el.querySelectorAll<HTMLElement>('p, button, .org-thread-q')].filter((x) => x.getClientRects().length)
  return Object.fromEntries(Object.entries(words).map(([k, w]) => [k, Math.round((all.find((x) => x.textContent!.includes(w))?.getBoundingClientRect().top ?? top - 1) - top)]))
}, { line: 'Acknowledged', question: ask, why: WHY, south: BEDS[0]!, north: BEDS[1]!, his: TYPED })

for (const w of WIDTHS) {
  test(`${w}: he answered in his own words and drew the page anew, and the reply comes right under them`, async ({ page, request }) => {
    const id = idOf(w, 'reloaded'), shot = (name: string) => page.screenshot({ path: `${SHOTS}/${w}-reloaded-${name}.png` })
    await page.setViewportSize({ width: w, height: w === 2504 ? 1363 : 900 })
    await isolateUiPrefs(page); await pinPageFlags(page, ON, OFF); await seedColumns(page, [sid])
    await loadHome(page)
    let c = await shown(page, id)
    const field = c.getByTestId('org-thread-decision-answer').locator('textarea')
    await field.click(); await field.fill(`slow:500 ${TYPED}`)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await served(request, id)).state, { timeout: 30_000 }).not.toBe('needs')
    await loadHome(page)
    c = await shown(page, id)
    const his = c.getByText(TYPED).filter({ visible: true }), reply = c.getByText(REPLY).filter({ visible: true })
    await expect(his).toHaveCount(1, { timeout: 30_000 })
    await his.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 60)
    const was = await parts(c, askOf(w, 'reloaded')), asked = await said(c, askOf(w, 'reloaded')), before = (await c.boundingBox())!
    await shot('1-drawn-anew')
    // Answered, the question is in the one line of its Request once the card is drawn anew; the typed answer stands out of it till somebody replies.
    expect([was.line! >= 0, was.his! > was.line!], JSON.stringify(was)).toEqual([true, true])
    expect([was.question, was.why, was.south, was.north], 'its explanation and its options are in that line').toEqual([-1, -1, -1, -1])
    const res = await request.patch(`/api/v1/tasks/${lead}/threads/${id}`, { data: { reply: REPLY, state: 'answered', latest: 'Planted' }, headers: { 'x-walnut-caller-sid': sid } })
    expect(res.status(), await res.text()).toBe(200)
    await expect(reply).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 90)
    await shot('2-replied')
    const after = (await c.boundingBox())!
    console.log(`=== ${w} reloaded replied: ${Math.round(before.height)} to ${Math.round(after.height)} px`, JSON.stringify(was), JSON.stringify(await parts(c, askOf(w, 'reloaded'))))
    expect.soft(await parts(c, askOf(w, 'reloaded')), 'the line and his words stand').toEqual(was)
    expect.soft(Math.abs(after.y - before.y), 'and the card does').toBeLessThanOrEqual(1)
    expect.soft(await said(c, askOf(w, 'reloaded')), 'each said once').toEqual(asked)
    await expect.soft(his).toHaveCount(1)
    const [a, b] = [(await his.boundingBox())!, (await reply.boundingBox())!]
    expect.soft(b.y, 'the reply comes after his words').toBeGreaterThan(a.y)
    expect.soft(b.y - a.y - a.height, 'and right after them').toBeLessThan(120)
  })
}
