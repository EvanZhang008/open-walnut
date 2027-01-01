/**
 * A press answers the question the page shows, and an answered question stays decided. A page can still draw one question
 * while the task asks another with the same options: the press answers the drawn one, and the other keeps waiting.
 * An option sent with a typed line, and words alone in the decision's own field, stand after a reload as they stood when sent:
 * the question with its explanation, its options off, the typed words. The explanation of a decided question is on the card once,
 * with that question, in every view. On a card made by a report, asking the question again,
 * with what changed since, leaves the answered one folded. An unanswered question of the task's report keeps its options, not only a text field,
 * after another card of the task is answered and a turn reports nothing. The page's own presses, a real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { SAID_VIEWS, saidThere, saysAcknowledged } from './said-once-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { chatForThread, nodeOpens, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const SIZES = [[1568, 995], [390, 844]] as const
const KIND = { user_kind: 'spending', user_kind_why: 'the oak boards use up more of the garden supplies' }
const FIRST = 'Larch is the cheaper one. Oak lasts twice as long at the gate.', AGAIN = 'The shop called back. The oak came in this morning after all.'
const NEXT: Record<string, readonly string[]> = { stale: ['Shall the old boat be burned as firewood?', 'Is the kettle in the shed worth mending?'], words: ['When does the mason come?', 'How deep is the new well?'] }
const EXPLAINED = 'Oak lasts twice as long at the gate.', ROTTEN = 'It has rotted through. Moss holds the planks together.', WHY_NEXT = 'Moss holds the planks together.', OWN = 'Neither, ask the porter first'
/** One question a task, each a matter of its own: the same one asked by two tasks is refused at the report's door. */
const ASKS: Record<string, string> = { '0stale': 'Who carries the boards in?', '1stale': 'Where do the old posts go?', '0words': 'Who paints the back door?', '1words': 'Who paints the side door?', '0both': 'Which rope holds the swing?', '1both': 'Which rope holds the net?', '0typed': 'What covers the wet bench?', '1typed': 'What covers the dry bench?', '0made': 'Who oils the long gate?', '1made': 'Who oils the small gate?', '0aside': 'Who mows the long lawn?', '1aside': 'Who mows the small lawn?' }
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

/** A task whose report asks him `ASKS[how]`: on a thread of his own words, or (`made`, `aside`) on the card the report makes. */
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
  const put = (more: string, asked = ask, changed?: string) => request.put(`/api/v1/tasks/${task}/report`, { data: { state: 'needs', ask: asked, ask_more: more, ask_kind: 'single', ask_options: ['Larch', 'Oak'], ...KIND, ...(changed ? { same_ask_reason: changed } : {}) }, headers: { 'x-walnut-caller-sid': sid } })
  const report = (more: string, asked = ask, changed?: string) => expect(async () => {
    const res = await put(more, asked, changed)
    expect(res.ok(), await res.text()).toBe(true)
  }).toPass({ timeout: 90_000 })
  let id = ''
  if (how !== 'made' && how !== 'aside') {
    const { fixtureRoot } = await discoverBrowserFixture(PORT), his = chatForThread(fixtureRoot, `Is the ${how} gate open today?`), composer = panel.locator('.chat-input-textarea').last()
    await composer.fill(his.message); await composer.press('Enter')
    id = await his.take(request, task, `Gate ${how} ${STAMP}`)
    await nodeSays(request, task, id, { state: 'answered', reply: 'The gate is shut.' })
  }
  await report(FIRST)
  await expect.poll(async () => (id ||= (await cards()).find((t) => t.heldAsk)?.id ?? '') && (await cards()).some((t) => t.id === id && !!t.heldAsk), { timeout: 60_000, message: 'a card asks it' }).toBe(true)
  const cardOf = (one: string) => pane.locator(`[data-testid="org-thread"][data-thread-id="${one}"]:not([data-copy])`).first(), card = cardOf(id), box = card.locator('[data-decision-box]').last()
  await pane.getByTestId('org-threads-view-list').click()
  await expect(box).toContainText('Oak lasts twice as long', { timeout: 60_000 })
  await box.scrollIntoViewIfNeeded()
  const now = async () => (await cards()).find((t) => t.id === id)!
  const answered = async () => { const t = await now(); return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.ask, r.acted?.how ?? 'waits', r.acted?.pick?.label ?? '']) }
  const option = (label: string) => box.getByTestId('org-answer-option').filter({ hasText: label })
  const shot = async (name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${how}-${name}.png` }) }
  const open = async () => { const all = pane.getByText('Expand all').first(); if (await all.isVisible()) await all.click() }
  const text = async () => (await card.innerText()).replace(/\s+/g, ' ')
  const again = async (there = id) => { await page.reload(); await expect(cardOf(there)).toBeVisible({ timeout: 60_000 }); await expect(pane.getByTestId('org-threads-view-list')).toBeVisible() }
  return { task, sid, id, ask, pane, card, cardOf, box, cards, put, report, now, answered, option, shot, open, text, again }
}

for (const [s, [w]] of SIZES.entries()) {
  for (const how of ['stale', 'words'] as const) test(`his page still draws the question before: ${how === 'stale' ? 'his press' : 'his own words in its field'} ${how === 'stale' ? 'is' : 'are'} his answer to that one, its explanation stands once, and the next one waits: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, how), next = NEXT[how]![s]!, his = how === 'stale' ? [c.ask, 'choice', 'Oak'] : [c.ask, 'reply', '']
    // The page's reads hang, as on a slow line: it draws the old question while the task asks another.
    let held = true
    await page.route('**/api/**', async (r) => { if (held && r.request().method() === 'GET') await expect.poll(() => held, { timeout: 120_000, intervals: [100] }).toBe(false); await r.continue().catch(() => {}) })
    await c.report(ROTTEN, next)
    // Two questions wait side by side: the first on its card, the next on one of its own.
    let nextCard = ''
    const nextAsked = async () => (await c.cards()).find((t) => t.reportAsk?.ask === next)
    await expect.poll(async () => (nextCard = (await nextAsked())?.id ?? ''), { timeout: 30_000, message: 'the next question is on a card' }).not.toBe('')
    expect(nextCard, 'the one before keeps its card').not.toBe(c.id)
    await expect(c.box, 'the page draws the one before').toContainText('Oak lasts twice as long')
    await c.shot('1-before-the-press')
    if (how === 'stale') await c.option('Oak').click(); else { const field = c.box.locator('textarea').first(); await field.fill(OWN); await field.press('Enter') }
    await expect.poll(c.answered, { timeout: 60_000, message: 'his answer is to the question he saw' }).toContainEqual(his)
    held = false
    // The card he pressed on holds his answer alone, now and as the page is drawn anew; the next question waits on its own with its options.
    const once = async (when: 'live' | 'anew') => {
      const words = [EXPLAINED, ...(how === 'words' ? [OWN] : [])]
      for (const view of SAID_VIEWS) {
        const look = async () => { const { open: _again, ...at } = await saidThere(page, c.pane, c.id, view, words, process.env.MY_OUT && `${process.env.MY_OUT}/${w}-${how}-${when}-${view}.png`); return at }
        await expect.poll(look, { timeout: 30_000, message: `${view}, ${when}: each text once, his pick kept` })
          .toEqual({ words: words.map(() => 1), picked: how === 'stale' ? [expect.stringContaining('Oak')] : [] })
        if (when === 'anew') await expect.poll(async () => { const { words: said, open } = await saidThere(page, c.pane, nextCard, view, [WHY_NEXT]); return { said, open } }, { timeout: 30_000, message: `${view}: the next one with its options` })
          .toEqual({ said: [1], open: [expect.stringContaining('Larch'), expect.stringContaining('Oak')] })
      }
      await c.pane.getByTestId('org-threads-view-list').click()
    }
    await expect(c.pane.getByText(/1 needs? you/).first(), 'the next one is told of').toBeVisible({ timeout: 30_000 })
    await once('live')
    // The next card is the one in sight: what he answered is folded under WIP.
    await c.again(nextCard)
    await once('anew')
    await expect(c.cardOf(nextCard), 'the one that waits').toContainText(next)
    expect((await c.answered()).filter(([ask, how]) => ask === next && how !== 'waits'), 'the one he never saw is not answered').toEqual([])
    expect((await nextAsked())?.id, 'it waits on its card still').toBe(nextCard)
    await saidThere(page, c.pane, c.id, 'list', [c.ask])
    await c.shot('2-after')
    expect((await c.text()).split(c.ask).length - 1, 'the question he answered is on the card once').toBe(1)
    expect(await c.text()).not.toContain('No longer asked')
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
    // Its own word is his answer; "Acknowledged" is only the name of the line it opened from.
    await expect(c.card.getByText(how === 'both' ? 'Replied (Chose Oak)' : 'Replied').filter({ visible: true }), 'it says he answered').toHaveCount(1)
    expect(await saysAcknowledged(c.card), said).toBe(0)
    expect(said).not.toMatch(/No longer asked|Answer to "/)
  })

  test(`on the card a report made, the question asked again leaves the one he answered decided, and nothing moves at his next press: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, 'made')
    await c.option('Oak').click()
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, 'choice', 'Oak']])
    await nodeSays(request, c.task, c.id, { state: 'answered', reply: 'Noted, the boards come on Friday.' })
    // Refused as it is, for he answered it; asked again once the task says what changed since (ask-repeat.ts).
    const refused = await c.put(AGAIN)
    expect([refused.status(), await refused.text()], 'he answered it: refused').toEqual([409, expect.stringContaining('same_ask')])
    await c.report(AGAIN, c.ask, 'The oak came in after all.')
    await expect.poll(async () => (await c.now()).reportAsk?.explained, { timeout: 30_000 }).toBe(AGAIN)
    await c.again()
    await expect(c.box).toContainText('The oak came in this morning', { timeout: 60_000 })
    await c.box.scrollIntoViewIfNeeded()
    await c.shot('1-asked-again')
    await expect(c.card.getByTestId('org-request-read'), 'the one he answered is folded to the one line').toHaveText('Acknowledged')
    expect((await c.text()).split('Oak lasts twice as long').length - 1, 'its explanation is behind that line').toBe(0)
    await expect(c.card.getByTestId('org-answer-option').filter({ visible: true }), 'the options of the one that waits alone').toHaveCount(2)
    const top = async () => Math.round((await c.box.boundingBox())!.y), was = await top()
    await c.option('Larch').click()
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, 'choice', 'Oak'], [c.ask, 'choice', 'Larch']])
    await c.shot('2-second-pick')
    expect(Math.abs((await top()) - was), 'the box he pressed stays where it was').toBeLessThanOrEqual(1)
  })

  test(`he answers another card of the task, and the turn after it reports nothing: the report's question keeps its options and its explanation once, and takes his press: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const c = await start(page, request, s, 'aside')
    const other = await nodeOpens(request, c.task, { title: `Paint ${STAMP}`, text: 'The shed door is dry.', reply: 'Looking at it.', state: 'answered' })
    await nodeSays(request, c.task, other, { state: 'needs', ask: `Which paint for the shed door ${s}?`, reply: 'Both are in the shed.', options: [{ label: 'Red' }, { label: 'Green' }], ...KIND })
    const task = async () => ((await (await request.get(`/api/tasks/${c.task}`)).json()) as { task: { phase: string; phase_changed_at?: string; status_report?: { at: string }; user_status?: { state: string; ask?: string } } }).task
    const asked = (await task()).status_report!.at
    // A phase that moves within a few seconds of a report is that report's own turn (user-status.ts reportIsCurrent).
    await expect.poll(() => Date.now() - Date.parse(asked), { timeout: 30_000 }).toBeGreaterThan(8_000)
    // A card that comes while he looks waits behind the count above: the page drawn anew has both.
    await c.again()
    const paint = c.pane.locator(`[data-testid="org-thread"][data-thread-id="${other}"]:not([data-copy])`).first()
    await paint.getByTestId('org-answer-option').filter({ hasText: 'Red' }).click()
    await expect.poll(async () => { const t = await task(); return [t.phase, Date.parse(t.phase_changed_at ?? '') - Date.parse(asked) > 5_000, t.status_report?.at === asked, t.user_status?.state, t.user_status?.ask] }, { timeout: 90_000, message: 'his press had its turn, with no new report' })
      .toEqual(['NEED_ACTION', true, true, 'needs', c.ask])
    for (const when of ['live', 'anew']) {
      if (when === 'anew') await c.again()
      for (const view of SAID_VIEWS) {
        await expect.poll(() => saidThere(page, c.pane, c.id, view, FIRST.split(/(?<=\.) /), process.env.MY_OUT && `${process.env.MY_OUT}/${w}-aside-${when}-${view}.png`), { timeout: 30_000, message: `${view}, ${when}` })
          .toEqual({ words: [1, 1], picked: [], open: [expect.stringContaining('Larch'), expect.stringContaining('Oak')] })
      }
      await c.pane.getByTestId('org-threads-view-list').click()
    }
    await c.option('Oak').click()
    await expect.poll(c.answered, { timeout: 60_000 }).toEqual([[c.ask, 'choice', 'Oak']])
  })
}
