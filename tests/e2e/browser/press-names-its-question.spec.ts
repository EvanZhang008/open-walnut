/**
 * A press answers the question he saw, and what he answered stays decided (2026-12-27). His page still draws one question
 * while the task asks another with the same options: his "Oak" is his answer to the one he read, and the other waits for him.
 * An option with a line of his, and words alone in the decision's own field, stand after a reload as they stood at his send:
 * the question with its explanation, its options off, his words. And on the card a report made, the question asked again
 * leaves the one he answered folded as it was. The page's own presses, a real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { chatForThread, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const SIZES = [[1568, 995], [390, 844]] as const
const KIND = { user_kind: 'spending', user_kind_why: 'the dearer one costs twice the budget he set' }
const FIRST = 'Larch is the cheaper one. Oak lasts twice as long at the gate.', AGAIN = 'The shop called back. The oak came in this morning after all.'
const NEXT = ['Shall the old boat be burned as firewood?', 'Is the kettle in the shed worth mending?'] as const
/** One question a task, each a matter of its own: the same one asked by two tasks is refused at the report's door. */
const ASKS: Record<string, string> = { '0stale': 'Who carries the boards in?', '1stale': 'Where do the old posts go?', '0both': 'Which rope holds the swing?', '1both': 'Which rope holds the net?', '0typed': 'What covers the wet bench?', '1typed': 'What covers the dry bench?', '0made': 'Who oils the long gate?', '1made': 'Who oils the small gate?' }
type Reply = { kind: string; text: string; ask?: string; acted?: { how?: string; pick?: { label: string } } }
type Row = { id: string; closed?: unknown; heldAsk?: { ask: string }; reportAsk?: { ask?: string; explained?: string }; opener?: { replies?: Reply[] }; messages: Array<{ replies?: Reply[] }> }

const made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(FLAGS.map((k) => [k, true])) })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made.reverse()) await removeTask(request, id) })

/** A task whose report asks him `ASKS[how]`: on a thread of his own words, or (`made`) on the card the report makes. */
async function start(page: Page, request: APIRequestContext, s: number, how: string) {
  const [w, h] = SIZES[s]!, ask = ASKS[`${s}${how}`]!
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mend the fence ${s}${how}`, project: `Fence ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: true })
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('threads-only-view')
  const cards = async (): Promise<Row[]> => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Row[] }).threads.filter((t) => !t.closed)
  const report = (more: string, asked = ask) => expect(async () => {
    const res = await request.put(`/api/v1/tasks/${task}/report`, { data: { state: 'needs', ask: asked, ask_more: more, ask_kind: 'single', ask_options: ['Larch', 'Oak'], ...KIND }, headers: { 'x-walnut-caller-sid': sid } })
    expect(res.ok(), await res.text()).toBe(true)
  }).toPass({ timeout: 90_000 })
  let id = ''
  if (how !== 'made') {
    const { fixtureRoot } = await discoverBrowserFixture(PORT), his = chatForThread(fixtureRoot, `Is the ${how} gate open today?`), composer = panel.locator('.chat-input-textarea').last()
    await composer.fill(his.message); await composer.press('Enter')
    id = await his.take(request, task, `Gate ${how} ${STAMP}`)
    await nodeSays(request, task, id, { state: 'answered', reply: 'The gate is shut.' })
  }
  await report(FIRST)
  await expect.poll(async () => (id ||= (await cards()).find((t) => t.heldAsk)?.id ?? '') && (await cards()).some((t) => t.id === id && !!t.heldAsk), { timeout: 60_000, message: 'a card asks it' }).toBe(true)
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), box = card.locator('[data-decision-box]').last()
  await pane.getByTestId('org-threads-view-list').click()
  await expect(box).toContainText('Oak lasts twice as long', { timeout: 60_000 })
  await box.scrollIntoViewIfNeeded()
  const now = async () => (await cards()).find((t) => t.id === id)!
  const answered = async () => { const t = await now(); return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.ask, r.acted?.how ?? 'waits', r.acted?.pick?.label ?? '']) }
  const option = (label: string) => box.getByTestId('org-answer-option').filter({ hasText: label })
  const shot = async (name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${how}-${name}.png` }) }
  const open = async () => { const all = pane.getByText('Expand all').first(); if (await all.isVisible()) await all.click() }
  const text = async () => (await card.innerText()).replace(/\s+/g, ' ')
  const again = async () => { await page.reload(); await expect(card).toBeVisible({ timeout: 60_000 }); await expect(pane.getByTestId('org-threads-view-list')).toBeVisible() }
  return { task, sid, id, ask, pane, card, box, report, now, answered, option, shot, open, text, again }
}

for (const [s, [w]] of SIZES.entries()) {
  test(`his page still draws the question before: his press is his answer to that one, and the next one waits: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, 'stale'), next = NEXT[s]!
    // The page's reads hang, as on a slow line: it draws the old question while the task asks another.
    let held = true
    await page.route('**/api/**', async (r) => { if (held && r.request().method() === 'GET') await expect.poll(() => held, { timeout: 120_000, intervals: [100] }).toBe(false); await r.continue().catch(() => {}) })
    await c.report('It has rotted through.', next)
    await expect.poll(async () => (await c.now()).reportAsk?.ask, { timeout: 30_000 }).toBe(next)
    await expect(c.box, 'the page draws the one before').toContainText('Oak lasts twice as long')
    await c.shot('1-before-the-press')
    await c.option('Oak').click()
    await expect.poll(c.answered, { timeout: 60_000, message: 'his pick is of the question he saw' }).toContainEqual([c.ask, 'choice', 'Oak'])
    held = false
    await c.again()
    expect((await c.answered()).filter(([ask, how]) => ask === next && how !== 'waits'), 'the one he never saw is not answered').toEqual([])
    expect((await c.now()).reportAsk?.ask).toBe(next)
    await c.open()
    await expect(c.card.locator('[data-testid="org-answer-option"][data-chosen="true"]').filter({ hasText: 'Oak' }), 'his pick is marked on the one he saw').toHaveCount(1)
    await c.shot('2-after')
    expect((await c.text()).split(c.ask).length - 1, 'the question he answered is on the card').toBeGreaterThanOrEqual(1)
  })

  for (const how of ['both', 'typed'] as const) test(`${how === 'both' ? 'an option with a line of his' : 'words alone in the decision\'s own field'}: after a reload the question stands with its explanation, its options and his words: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, how), words = how === 'both' ? 'only for the side by the house' : 'Neither, ask the porter first'
    const field = c.box.locator('textarea').first()
    await field.fill(words)
    if (how === 'both') await c.option('Oak').click(); else await field.press('Enter')
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, how === 'both' ? 'choice' : 'reply', how === 'both' ? 'Oak' : '']])
    await c.shot('1-sent')
    await c.again(); await c.open()
    await c.shot('2-drawn-anew')
    const options = c.card.getByTestId('org-answer-option')
    await expect(options, 'its options').toHaveCount(2)
    await expect(c.card.locator('[data-testid="org-answer-option"][data-chosen="true"]')).toHaveCount(how === 'both' ? 1 : 0)
    const said = await c.text()
    for (const x of ['Oak lasts twice as long at the gate.', words]) expect(said.split(x).length - 1, `"${x}" in: ${said}`).toBe(1)
    expect(said).not.toMatch(/Acknowledged|No longer asked|Answer to "/)
  })

  test(`on the card a report made, the question asked again leaves the one he answered decided, and nothing moves at his next press: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, 'made')
    await c.option('Oak').click()
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, 'choice', 'Oak']])
    await nodeSays(request, c.task, c.id, { state: 'answered', reply: 'Noted, the boards come on Friday.' })
    await c.report(AGAIN)
    await expect.poll(async () => (await c.now()).reportAsk?.explained, { timeout: 30_000 }).toBe(AGAIN)
    await c.again()
    await expect(c.box).toContainText('The oak came in this morning', { timeout: 60_000 })
    await c.box.scrollIntoViewIfNeeded()
    await c.shot('1-asked-again')
    await expect(c.card.getByText('Chose Oak').first(), 'the one he answered is folded to its line').toBeVisible()
    expect((await c.text()).split('Oak lasts twice as long').length - 1, 'its explanation is behind that line').toBe(0)
    await expect(c.card.getByTestId('org-answer-option').filter({ visible: true }), 'the options of the one that waits alone').toHaveCount(2)
    const top = async () => Math.round((await c.box.boundingBox())!.y), was = await top()
    await c.option('Larch').click()
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, 'choice', 'Oak'], [c.ask, 'choice', 'Larch']])
    await c.shot('2-second-pick')
    expect(Math.abs((await top()) - was), 'the box he pressed stays where it was').toBeLessThanOrEqual(1)
  })
}
