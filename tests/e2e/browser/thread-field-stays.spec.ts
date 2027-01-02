/**
 * The field of a question that waits is one element for as long as it waits, whatever else comes on its card. Made anew under
 * his hands it cut his recording, broke a word he was still composing and jumped. So while he types, composes or speaks an answer
 * another question comes, an answer comes, the other question is answered: a mark set on the field is still there, and so are his
 * caret, his recording and its place on the screen. Real server, real keys, invented garden words.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { FULL, stubEngine, useSyntheticMic } from './stt-failure-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.MY_OUT ?? 'test-results/field-stays'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep', 'threads_pop_up', 'threads_card_view']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask', 'threads_pop_up', 'threads_layers'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const FIRST = { ask: 'Pine bark or oak bark?', said: 'Both are in the yard.', options: ['Pine', 'Oak'] }, SECOND = { ask: 'May I dig out the old rose bed?', said: 'It has not flowered for three years.', options: ['Dig it out', 'Leave it'] }
type Asks = typeof FIRST
const idOf = (n: string) => `th-0000c5${n}000`, askId = (n: string, q: Asks) => `ask-${n}-${q.options[0]!.replaceAll(' ', '')}`
const reply = (n: string, q: Asks, min: number, k: number) => ({ name: `A${k}`, id: `rp-0000c5${n}00${k}`, at: at(min), filedAt: at(min), placed: true, kind: 'ask', from: 'ask', text: q.said, ask: q.ask, options: q.options, askId: askId(n, q) })
/** A thread that asks `q`, put a quarter of an hour ago, with `more` questions it keeps open beside that. */
const asking = (n: string, q: Asks, more: Asks[] = []) => ({
  id: idOf(n), title: `Rose bed ${n} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(15), latest: q.said, state: 'needs', ask: q.ask, askId: askId(n, q), needsAt: at(15), reply: q.said, replyAt: at(15),
  options: q.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only he knows the garden',
  messages: [{ id: `tm-0000c5${n}001`, at: at(50), text: 'what about the rose bed', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [...more.map((x, i) => ({ ...reply(n, x, 30 - i, i + 1), keptOpen: at(30 - i), undecided: true })), reply(n, q, 15, more.length + 1)] }],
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

type View = 'list' | 'lighter' | 'conversation' | 'lighter conversation' | 'card'
const NAMES: Record<View, string> = { list: 'List', lighter: 'List, the lighter card', conversation: 'By conversation', 'lighter conversation': 'By conversation, the lighter card', card: 'Card, one request' }
/** The Threads page of a lead whose one thread is `thread`, in `view`: the lead's task, and that thread's card. */
async function drawn(page: Page, request: APIRequestContext, n: string, thread: ReturnType<typeof asking>, view: View, [width, height]: readonly [number, number], more: readonly object[] = []): Promise<{ task: string; sid: string; card: Locator }> {
  const project = `Beds ${n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Tidy the roses', project, source: 'local' })).task.id)
  const { id: task } = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task
  made.push(task)
  writeLeadThreads(home, task, [thread, ...more])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const card = await opened(page, sid, n, view, [width, height])
  await expect(card).toContainText(thread.ask, { timeout: 60_000 })
  return { task, sid, card }
}
/** Threads he has under the one he writes in, so the list has the room to scroll that a full page has. */
const below = (n: string) => ['a', 'b', 'c'].map((x, i) => ({ ...asking(`${n}${x}`, { ask: `Prune row ${x} now?`, said: 'It has long shoots.', options: ['Prune it', 'Leave it be'] }), title: `Row ${x} ${n} ${STAMP}`, updatedAt: at(40 + i), needsAt: at(40 + i), replyAt: at(40 + i) }))
/** The page of the session `sid` in `view`, and the card of thread `n` on it. */
async function opened(page: Page, sid: string, n: string, view: View, [width, height]: readonly [number, number]): Promise<Locator> {
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, view.startsWith('lighter') ? [...PAGE_ON, 'threads_light_card'] : PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await expect(pane.getByTestId('org-thread').or(pane.getByTestId('thread-time-item')).first()).toBeVisible({ timeout: 60_000 })
  await pane.getByTestId(view === 'card' ? 'org-threads-view-card' : view.endsWith('conversation') ? 'org-threads-view-time' : 'org-threads-view-list').click()
  if (view.endsWith('conversation')) {
    const way = pane.getByTestId('thread-time-way').first(), wide = pane.getByTestId('org-threads-time-conversation').first()
    await expect(way.or(wide).filter({ visible: true }).first()).toBeVisible()
    if (await wide.isVisible()) await wide.click()
    else { await way.click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
  }
  return view === 'card' ? pane.getByTestId('one-card-body') : pane.locator(view.endsWith('conversation') ? `[data-testid="thread-time-item"][data-thread-id="${idOf(n)}"]` : `[data-testid="org-thread"][data-thread-id="${idOf(n)}"]:not([data-copy])`).first()
}

/** The field under question `q`: that of its choices. */
const fieldOf = (card: Locator, q: Asks) => card.locator('.org-thread-box-choices').filter({ hasText: q.options[0]! }).locator('textarea')
/** Marks the element he writes in, and says where it is: the same one later has that mark, and stands there. */
const MARK = 'data-was-here'
const marks = (field: Locator) => field.evaluate((el, mark) => el.setAttribute(mark, ''), MARK)
const reads = (field: Locator) => field.evaluate((el: HTMLTextAreaElement, mark) => ({ same: el.hasAttribute(mark), caret: el === document.activeElement ? el.selectionStart : null, top: Math.round(el.getBoundingClientRect().top) }), MARK)
async function stays(page: Page, field: Locator, was: { top: number }, caret: number): Promise<void> {
  await framesDrawn(page, 4)
  const now = await reads(field)
  expect({ ...now, top: Math.abs(now.top - was.top) <= 2 ? was.top : now.top }, `the same element, his caret in it, where it stood: ${JSON.stringify({ was, now })}`).toEqual({ same: true, caret, top: was.top })
}
/** The agent puts `q` beside what waits. */
const asks = (request: APIRequestContext, task: string, n: string, q: Asks) => nodeSays(request, task, idOf(n), { state: 'needs', ask: q.ask, reply: q.said, options: q.options })

const PLACES = [['list', 1568, 995], ['list', 390, 844], ['conversation', 1568, 995], ['lighter', 1568, 995], ['lighter', 390, 844], ['card', 1568, 995], ['card', 390, 844]] as const
for (const [i, [view, w, h]] of PLACES.entries()) {
  const where = `${NAMES[view]}, ${w}`
  // On the lighter card what comes waits behind "New" in the list's bar till he presses that.
  const waits = view === 'lighter', news = (card: Locator) => card.page().getByTestId('thread-light-new').filter({ visible: true })
  const comes = async (request: APIRequestContext, task: string, n: string, card: Locator) => {
    await asks(request, task, n, SECOND)
    if (waits) await expect(news(card)).toBeVisible({ timeout: 30_000 }); else await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  }
  const shown = async (card: Locator, field: Locator) => {
    if (waits) await news(card).click()
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    expect((await reads(field)).same, 'the same element with the other question beside it').toBe(true)
    await expect(fieldOf(card, SECOND)).toHaveValue('')
  }
  const still = (page: Page, name: string) => page.screenshot({ path: `${STILLS}/${view}-${w}-${name}.png`, animations: 'disabled' })

  test(`another question comes as he types his answer: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `1${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, [w, h]), field = fieldOf(card, FIRST)
    await field.click()
    await page.keyboard.type('Pine, please')
    // His caret in the middle of what he wrote.
    for (let k = 0; k < 8; k++) await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Shift', { delay: 2_500 })
    await marks(field)
    const was = await reads(field)
    await still(page, 'typed-1')
    await comes(request, task, n, card)
    await stays(page, field, was, 4)
    await still(page, 'typed-2')
    await page.keyboard.type(' bark', { delay: 20 })
    await expect(field).toHaveValue('Pine bark, please')
    await shown(card, field)
    await expect(field).toHaveValue('Pine bark, please')
  })

  test(`another question comes in the middle of a word he composes: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `2${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, [w, h]), field = fieldOf(card, FIRST)
    await field.click()
    await page.keyboard.type('soil ')
    const ime = await page.context().newCDPSession(page)
    for (const text of ['n', 'ni', 'nih']) await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await expect(field).toHaveValue('soil nih')
    await marks(field)
    const was = await reads(field)
    await comes(request, task, n, card)
    await stays(page, field, was, 8)
    // The word he chose takes the place of its letters.
    await ime.send('Input.insertText', { text: '\u4f60\u597d' })
    await page.keyboard.type(' ok', { delay: 20 })
    await expect(field).toHaveValue('soil \u4f60\u597d ok')
    await shown(card, field)
  })

  test(`another question comes as he speaks his answer, which goes to the first: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    await useSyntheticMic(page)
    const engine = await stubEngine(page), n = `3${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, [w, h]), field = fieldOf(card, FIRST)
    const mic = card.locator('.org-thread-box-choices').filter({ hasText: FIRST.options[0]! }).locator('.mic-btn')
    await field.click()
    await mic.click()
    await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(field).not.toHaveValue('', { timeout: 20_000 })
    await marks(field)
    const was = await reads(field)
    await still(page, 'spoken-1')
    await comes(request, task, n, card)
    await framesDrawn(page, 4)
    await still(page, 'spoken-2')
    const now = await reads(field)
    expect([now.same, Math.abs(now.top - was.top) <= 2], `the same field where it stood: ${was.top}, now ${now.top}`).toEqual([true, true])
    await expect(mic, 'his recording runs on').toHaveClass(/mic-recording/)
    await shown(card, field)
    await expect(mic, 'his recording runs on').toHaveClass(/mic-recording/)
    engine.phase = 'recovered'
    await mic.click()
    await expect(field, 'all he said, what came after the question too').toHaveValue(FULL, { timeout: 20_000 })
    // Sent, it is the answer to the question he spoke it for, and the other one waits on.
    await field.press('Enter')
    await expect.poll(() => answers(request, task, n), { timeout: 20_000 }).toMatchObject({ [FIRST.ask]: ['reply'], [SECOND.ask]: ['waits'] })
  })
}

// Whatever else comes on the card, the field of the question that waits is the one it was.
const THIRD = { ask: 'Shall I mulch it before the frost?', said: 'The nights get cold.', options: ['Mulch it', 'Wait'] }
for (const [i, view] of (['list', 'conversation'] as const).entries()) {
  const where = NAMES[view], size = [1568, 995] as const
  /** He writes in the field of `q`, his caret after what he wrote. */
  const writes = async (page: Page, card: Locator, q: Asks) => {
    const field = fieldOf(card, q)
    await field.click()
    await page.keyboard.type('Yes, this')
    await page.keyboard.press('Shift', { delay: 2_500 })
    await marks(field)
    return { field, was: await reads(field) }
  }

  test(`an answer comes in its Request, and that Request gets its title: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `4${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, size, below(n)), { field, was } = await writes(page, card, FIRST)
    await nodeSays(request, task, idOf(n), { state: 'answered', reply: 'The bed is weeded.' })
    await expect(card).toContainText('The bed is weeded.', { timeout: 30_000 })
    await stays(page, field, was, 9)
    await nodeSays(request, task, idOf(n), { request: [{ in: '#1', title: 'Which bark for the bed' }] })
    await expect(card).toContainText('Which bark for the bed', { timeout: 30_000 })
    await stays(page, field, was, 9)
  })

  test(`he answers the first question and writes on in the second: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `5${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, size, below(n))
    await asks(request, task, n, SECOND)
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    await card.getByTestId('org-answer-option').filter({ hasText: FIRST.options[0]! }).click()
    const { field, was } = await writes(page, card, SECOND)
    await stays(page, field, was, 9)
    // News of the agent ends what the page holds of his press.
    await nodeSays(request, task, idOf(n), { state: 'answered', reply: 'Pine bark suits the bed.' })
    await expect(card).toContainText('Pine bark suits the bed.', { timeout: 30_000 })
    await stays(page, field, was, 9)
  })

  test(`the first question is answered on another page as he writes in the second: ${where}`, async ({ page, context, request }) => {
    test.setTimeout(180_000)
    const n = `6${i}`, { task, sid, card } = await drawn(page, request, n, asking(n, FIRST), view, size, below(n))
    await asks(request, task, n, SECOND)
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    const { field, was } = await writes(page, card, SECOND)
    const answered = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: unknown }> }> }> }).threads.find((t) => t.id === idOf(n))!.messages.flatMap((m) => m.replies ?? []).some((r) => r.ask === FIRST.ask && !!r.acted)
    const other = await context.newPage(), there = await opened(other, sid, n, 'list', size)
    await there.getByTestId('org-answer-option').filter({ hasText: FIRST.options[0]! }).click()
    await expect.poll(answered, { timeout: 30_000 }).toBe(true)
    await other.close()
    await page.bringToFront()
    await framesDrawn(page, 30)
    await stays(page, field, was, 9)
  })

  test(`a third question takes the place of the first as he writes in the second: ${where}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `7${i}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, size, below(n))
    await asks(request, task, n, SECOND)
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    const { field, was } = await writes(page, card, SECOND)
    await nodeSays(request, task, idOf(n), { state: 'needs', ask: THIRD.ask, reply: THIRD.said, options: THIRD.options, supersedes: [askId(n, FIRST)] })
    await expect(card).toContainText(THIRD.ask, { timeout: 30_000 })
    await stays(page, field, was, 9)
    await expect(field).toHaveValue('Yes, this')
  })
}

/** What he picked on each question, as the store has it. */
async function picked(request: APIRequestContext, task: string, n: string): Promise<Record<string, string | undefined>> {
  const t = ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label: string } } }> }> }> }).threads.find((x) => x.id === idOf(n))!
  return Object.fromEntries(t.messages.flatMap((m) => m.replies ?? []).flatMap((r) => (r.ask ? [[r.ask, r.acted?.pick?.label] as const] : [])))
}
/** Each question as the store has it: how he answered each message that asked it, or that it waits. */
async function answers(request: APIRequestContext, task: string, n: string): Promise<Record<string, string[]>> {
  const t = ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: { how: string } }> }> }> }).threads.find((x) => x.id === idOf(n))!
  return Object.fromEntries([FIRST, SECOND, THIRD].map((q) => [q.ask, t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.ask === q.ask).map((r) => r.acted?.how ?? 'waits')]))
}

// Two questions wait on one card, each in the seat it was first drawn in: his press on an option answers the question it stands under.
for (const [i, [view, w, h]] of ([['list', 1568, 995], ['list', 390, 844], ['card', 1568, 995], ['card', 390, 844]] as const).entries()) for (const [k, held] of (['nothing', 'words'] as const).entries()) {
  test(`one press on an option of the question that came second answers that one, ${held} in the field of the first: ${NAMES[view]}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `a${i}${k}`, { task, card } = await drawn(page, request, n, asking(n, FIRST), view, [w, h])
    if (k) { await fieldOf(card, FIRST).click(); await page.keyboard.type('Pine, please') }
    await asks(request, task, n, SECOND)
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    await page.keyboard.press('Shift', { delay: 2_500 })
    const sent: string[] = []
    page.on('request', (r) => { if (r.method() === 'POST' && /thread/.test(r.postData() ?? '')) sent.push(`${new URL(r.url()).pathname} ${r.postData()!.slice(0, 600)}`) })
    await card.getByTestId('org-answer-option').filter({ hasText: SECOND.options[0]! }).click()
    const how = () => answers(request, task, n)
    await expect.poll(how, { timeout: 20_000, message: 'the second is answered' }).not.toMatchObject({ [SECOND.ask]: ['waits'] }).catch((e: Error) => { throw new Error(`${e.message}\nsent ${JSON.stringify(sent)}`) })
    expect((await how())[FIRST.ask], `the first waits still; sent ${JSON.stringify(sent)}`).toEqual(['waits'])
  })
}

// Three wait on one card: he answers them from the oldest to the newest, one press each, and never loads the page between.
for (const [i, [w, h]] of ([[1568, 995], [390, 844]] as const).entries()) for (const [k, how] of (['stood there', 'came as he looked'] as const).entries()) {
  test(`three questions on one card are answered by one press each, the oldest first, where the newer two ${how}: ${NAMES.card}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `b${i}${k}`, { task, sid, card } = await drawn(page, request, n, asking(n, FIRST), 'card', [w, h])
    for (const q of [SECOND, THIRD]) { await asks(request, task, n, q); await expect(card).toContainText(q.ask, { timeout: 30_000 }) }
    if (!k) await opened(page, sid, n, 'card', [w, h])
    await expect(card).toContainText(FIRST.ask, { timeout: 30_000 })
    const waits = [FIRST, SECOND, THIRD]
    while (waits.length) {
      const q = waits.shift()!
      await page.keyboard.press('Shift', { delay: 2_500 })
      await card.getByTestId('org-answer-option').filter({ hasText: q.options[0]! }).click()
      await expect.poll(async () => (await answers(request, task, n))[q.ask], { timeout: 20_000, message: `"${q.ask}" is answered by that press` }).not.toEqual(['waits'])
      const now = await answers(request, task, n)
      expect(waits.map((x) => now[x.ask]), 'the newer ones wait still').toEqual(waits.map(() => ['waits']))
    }
  })
}

// He answers each question of a card, and may pick another option of the last one too while the agent has written nothing since (of each of
// them, in every order: tests/web/three-picks-stay.test.ts); and an answer he had before him goes with his pick, so nothing on the greyed
// card says it needs him.
const PICKS = [['list', 1568, 995], ['list', 390, 844], ['conversation', 1568, 995], ['conversation', 390, 844], ['lighter', 1568, 995], ['lighter', 390, 844], ['lighter conversation', 1568, 995], ['lighter conversation', 390, 844]] as const
const optionOf = (card: Locator, label: string) => card.getByTestId('org-answer-option').filter({ hasText: label, visible: true })
/** Where each option of the card stands, to a pixel. */
const places = (card: Locator) => card.getByTestId('org-answer-option').filter({ visible: true }).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top))
for (const [i, [view, w, h]] of PICKS.entries()) {
  test(`three questions of one card answered, another option of the last is still his to press: ${NAMES[view]}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `d${i}0`, { task, card } = await drawn(page, request, n, asking(n, THIRD, [FIRST, SECOND]), view, [w, h])
    // The thread's own question first: the last one stands beside its box, kept open.
    for (const q of [THIRD, SECOND, FIRST]) {
      await optionOf(card, q.options[0]!).click()
      await expect(optionOf(card, q.options[0]!)).toHaveAttribute('aria-pressed', 'true')
    }
    await expect(optionOf(card, FIRST.options[1]!), 'before the agent writes again').toBeEnabled({ timeout: 10_000 })
    await page.screenshot({ path: `${STILLS}/three-${view.replace(' ', '-')}-${w}.png` })
    await expect.poll(() => picked(request, task, n), { timeout: 20_000 }).toEqual(Object.fromEntries([FIRST, SECOND, THIRD].map((q) => [q.ask, q.options[0]])))
  })

  test(`an answer not read yet stands over the question he picks on, and nothing says it needs him then: ${NAMES[view]}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `e${i}0`, thread = asking(n, FIRST), [his] = thread.messages
    Object.assign(his!, { asks: 'Ready the rose bed', titledBy: 'ai' })
    const said = (k: number, min: number, text: string, more: object = {}) => ({ name: `A${k}`, id: `rp-0000c5${n}00${k}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', text, ...more })
    his!.replies = [said(1, 40, 'The path is wet.', { acted: { how: 'ack', at: at(35) } }), said(2, 20, 'The path is swept.'), reply(n, FIRST, 15, 3)] as never[]
    const { task, card } = await drawn(page, request, n, thread, view, [w, h]), option = optionOf(card, FIRST.options[1]!), says = card.getByText('Needs you', { exact: true }).filter({ visible: true })
    await expect(says.first()).toBeVisible()
    await option.scrollIntoViewIfNeeded()
    await page.keyboard.press('Shift', { delay: 2_500 })
    const was = await places(card)
    await option.click()
    await framesDrawn(page, 8)
    await page.screenshot({ path: `${STILLS}/beside-${view.replace(' ', '-')}-${w}.png` })
    await expect(says, 'from his press on').toHaveCount(0, { timeout: 1_000 })
    const moved = async () => { const is = await places(card); return was.map((y, k) => Math.abs(y - is[k]!)).filter((by) => !(by <= 1)) }
    expect(await moved(), 'nothing moves at his press').toEqual([])
    await expect.poll(async () => (await picked(request, task, n))[FIRST.ask], { timeout: 20_000 }).toBe(FIRST.options[1])
    await framesDrawn(page, 60)
    await expect(says, 'and once it is stored').toHaveCount(0)
    expect(await moved(), 'nor once it is stored').toEqual([])
  })
}

// The Reply at the foot of the one card on show: what comes on that card stands over it, and the field stands where it stood.
const answered = (n: string) => ({
  id: idOf(n), title: `Rose bed ${n} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(15), latest: 'The bed is dug.', state: 'answered', reply: 'The bed is dug.', replyAt: at(15),
  messages: [{ id: `tm-0000c5${n}001`, at: at(50), text: 'what about the rose bed', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ name: 'A1', id: `rp-0000c5${n}001`, at: at(15), filedAt: at(15), placed: true, kind: 'answer', from: 'answer', text: 'The bed is dug.' }] }],
})
for (const [i, [view, w, h]] of ([['card', 1568, 995], ['card', 390, 844], ['list', 1568, 995], ['conversation', 1568, 995]] as const).entries()) for (const [k, what] of (['an answer', 'a question'] as const).entries()) {
  test(`${what} comes as he writes in the Reply at the foot: ${NAMES[view]}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const n = `9${i}${k}`, thread = { ...answered(n), ask: 'The bed is dug.' } as unknown as ReturnType<typeof asking>
    const { task, card } = await drawn(page, request, n, thread, view, [w, h], view === 'card' ? [] : below(n)), field = card.locator('textarea:visible').last()
    await card.getByTestId('org-thread-box-reply').click()
    await page.keyboard.type('Yes, this')
    await page.keyboard.press('Shift', { delay: 2_500 })
    await marks(field)
    const was = await reads(field)
    if (k) await nodeSays(request, task, idOf(n), { state: 'needs', ask: SECOND.ask, reply: SECOND.said, options: SECOND.options, user_kind: 'user_own', user_kind_why: 'Only he knows the garden' })
    else await nodeSays(request, task, idOf(n), { state: 'answered', reply: ['Pine bark keeps the soil sour.', 'The path beside the bed is clear.', 'Roses like the morning sun.'].join('\n\n') })
    await expect(card).toContainText(k ? SECOND.ask : 'keeps the soil sour', { timeout: 30_000 })
    await framesDrawn(page, 4)
    await stays(page, card.locator(`[${MARK}]`), was, 9)
    await page.keyboard.type(' too', { delay: 20 })
    await expect(card.locator(`[${MARK}]`)).toHaveValue('Yes, this too')
  })
}

for (const [i, [w, h]] of ([[1568, 995], [390, 844]] as const).entries()) {
  test(`another question comes as he speaks in the Reply at the foot: ${NAMES.card}, ${w}`, async ({ page, request }) => {
    test.setTimeout(180_000)
    await useSyntheticMic(page)
    const engine = await stubEngine(page), n = `c${i}0`, { task, card } = await drawn(page, request, n, asking(n, FIRST), 'card', [w, h]), foot = card.getByTestId('org-thread-box-reply').last()
    await foot.getByRole('button').click()
    const mic = foot.locator('.mic-btn'), field = foot.locator('textarea')
    await mic.click()
    await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(field).not.toHaveValue('', { timeout: 20_000 })
    await marks(field)
    const was = await reads(field)
    await asks(request, task, n, SECOND)
    await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
    await framesDrawn(page, 4)
    const now = await reads(field)
    expect([now.same, Math.abs(now.top - was.top) <= 2], `the same field where it stood: ${was.top}, now ${now.top}`).toEqual([true, true])
    await expect(mic, 'his recording runs on').toHaveClass(/mic-recording/)
    await expect(mic, 'and the key that ends it is in sight').toBeInViewport({ ratio: 1 })
    engine.phase = 'recovered'
    await mic.click()
    await expect(field).toHaveValue(FULL, { timeout: 20_000 })
  })
}

test('a card of a task below keeps the field he writes in as another question comes, and as the first gives way to a third', async ({ page, request }) => {
  test.setTimeout(180_000)
  const n = '80', project = `Beds ${n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Tidy the roses', project, source: 'local' })).task.id)
  const { id: task } = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task
  made.push(task)
  const under = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project, source: 'local', parent_task_id: task })).task.id
  made.push(under)
  writeLeadThreads(home, under, [{ ...asking(n, FIRST), by: `task:${under}` } as ReturnType<typeof asking>])
  await send(request, 'patch', `/api/tasks/${under}`, { threads_on: true })
  await startNode(request, under)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const card = await opened(page, sid, n, 'list', [1568, 995])
  await expect(card).toContainText(FIRST.ask, { timeout: 60_000 })
  const typed = async (q: Asks) => {
    const field = fieldOf(card, q)
    await field.click()
    await page.keyboard.type('Yes, this')
    await page.keyboard.press('Shift', { delay: 2_500 })
    await marks(field)
    return field
  }
  const same = async (field: Locator) => { await framesDrawn(page, 4); expect(await reads(field)).toMatchObject({ same: true, caret: 9 }) }
  const first = await typed(FIRST)
  await asks(request, under, n, SECOND)
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  await same(first)
  const second = await typed(SECOND)
  await nodeSays(request, under, idOf(n), { state: 'needs', ask: THIRD.ask, reply: THIRD.said, options: THIRD.options, supersedes: [askId(n, FIRST)] })
  await expect(card).toContainText(THIRD.ask, { timeout: 30_000 })
  await same(second)
})
