/**
 * A task reports a question; a card asks it. A minute later, while he looks at the card, the task reports the same question
 * with another explanation (2026-12-29: each such report left an update beside the decision, fourteen in half an hour). The card has
 * words for the question, so it stays as it is: the same words, nothing beside them, nothing moves, and what he had half typed stays.
 * The page drawn anew shows the same. For a card the report made, and for one the agent had put up before, in every view. Real server,
 * real reports, invented garden words.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { saysAcknowledged } from './said-once-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { chatForThread, nodeOpens, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const SIZES = [[1568, 995], [390, 844]] as const
const VIEWS = ['list', 'time', 'conversation'] as const
/** One question a card, each a matter of its own: the same one asked by two tasks is refused at the report's door. */
const ASKS: Record<string, string> = { '0report': 'Which wood for the shop fence?', '1report': 'Who paints the long bench?', '0agent': 'Where does the ladder hang?', '1agent': 'When is the hedge cut?', '0same': 'What goes under the gate post?', '1same': 'Which side does the gate open to?', '0next': 'Who carries the boards in?', '1next': 'Where do the old posts go?', '0own': 'What are the new posts cut from?', '1own': 'Which boards close the gap by the shed?', '0left': 'What holds the gate shut?', '1left': 'Which hinge goes on the shed door?', '0looks': 'Which lock goes on the chest?', '1looks': 'Where does the rope hang?', '0light': 'Who oils the hinges?', '1light': 'When does the paint go on?' }
const HALF = 'I would rather'
const KIND = { user_kind: 'spending', user_kind_why: 'the dearer one costs twice the budget he set' }
const FIRST = 'Larch is the cheaper one. Oak lasts twice as long at the gate.'
/** What each later report says: two sentences, the last longer than the one before. */
const SAID = [
  'The porter asked at the shop again. It has no oak before Monday.',
  'The shop called the porter back. The oak came in this morning after all.',
  'The porter saw both woods at the shop. The larch has knots along one side, so four of the twelve boards would have to be sorted out before the work begins.',
]
/** An explanation as the card draws it: its first sentence may stand as the line under the title, and the decision says the rest. */
const partsOf = (words: string): [string, string] => { const i = words.indexOf('. ') + 1; return [words.slice(0, i), words.slice(i + 1)] }
/** The card: made by the report itself, or put up by the agent before its report asked the same. */
const MADE = ['report', 'agent'] as const
/**
 * On a thread of his own words, where the agent put its question (one the agent opened has a first post that says the explanation, and
 * never stood in the wrong place); he answers it, and the task's report asks the next question on that card, or the same one anew. With
 * threads_answer_before_ask the same one waits till the agent wrote back to his pick, so that walk is with it off.
 */
const ANSWERED = ['next', 'same'] as const
const NEXT: Record<string, string> = { '0next': 'How deep do the new holes go?', '1next': 'When do we begin at the gate?' }
interface Node { task: string; sid: string; card: string; ask: string }
const nodes = new Map<string, Node>()
const made: string[] = []
let release: RestoreServerFlags | undefined

const put = (request: APIRequestContext, n: Omit<Node, 'card'>, more: string, changed?: string) =>
  request.put(`/api/v1/tasks/${n.task}/report`, { data: { state: 'needs', ask: n.ask, ask_more: more, ask_kind: 'single', ask_options: ['Larch', 'Oak'], ...KIND, ...(changed ? { same_ask_reason: changed } : {}) }, headers: { 'x-walnut-caller-sid': n.sid } })
const report = (request: APIRequestContext, n: Omit<Node, 'card'>, more: string, changed?: string) =>
  put(request, n, more, changed).then(async (res) => { expect(res.ok(), await res.text()).toBe(true) })
/** The question he answered, asked anew: refused as it is, and asked once the task says what changed since (ask-repeat.ts). */
const CHANGED = 'The larch turned out to have knots.'
const askAnew = async (request: APIRequestContext, n: Omit<Node, 'card'>, more: string): Promise<void> => {
  const res = await put(request, n, more)
  expect([res.status(), await res.text()], 'he answered it: refused').toEqual([409, expect.stringContaining('same_ask')])
  await expect(async () => report(request, n, more, CHANGED)).toPass({ timeout: 60_000 })
}
/** The task as the server has it: its report's words are told from it, however the card shows them. */
const taskNow = async (request: APIRequestContext, task: string): Promise<unknown> => (await request.get(`/api/tasks/${task}`)).json()
type Row = { reportAsk?: { explained?: string; explainedAt?: string }; id: string; title: string; state: string; closed?: unknown; heldAsk?: unknown; ask?: string; opener?: { replies?: Reply[] }; messages: Array<{ replies?: Reply[] }> }
type Reply = { kind: string; text: string; filedAt?: string; acted?: { how?: string; pick?: { label: string } } }
const cardsOf = async (request: APIRequestContext, task: string): Promise<Row[]> => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Row[] }).threads.filter((t) => !t.closed)

/** The server's flags for these walks, in place of the ones held before. */
const hold = async (request: APIRequestContext, home: string, answerFirst: boolean): Promise<void> => {
  await release?.(request); release = undefined
  release = await holdServerFlags(request, home, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(FLAGS.map((k) => [k, true])), threads_answer_before_ask: answerFirst })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  await hold(request, walnutHome, true)
  for (const [s] of SIZES.entries()) for (const how of [...MADE, ...ANSWERED, 'own', 'left', 'looks', 'light'] as const) {
    // An ordinary task with Threads: a lead's own question takes no place on a card.
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mend the fence ${s}${how}`, project: `Fence ${STAMP}`, source: 'local' })).task.id
    made.push(task)
    const sid = await startNode(request, task), ask = ASKS[`${s}${how}`]!
    await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: true })
    if (how === 'next' || how === 'same' || how === 'own' || how === 'left' || how === 'looks' || how === 'light') { nodes.set(`${s}${how}`, { task, sid, card: '', ask }); continue }
    const own = how !== 'report' ? await nodeOpens(request, task, { title: `Garden ${how} ${STAMP}`, text: FIRST, state: 'needs', ask, options: [{ label: 'Larch' }, { label: 'Oak' }], ...KIND }) : ''
    if (own) await nodeSays(request, task, own, { state: 'needs', ask, reply: FIRST, options: [{ label: 'Larch' }, { label: 'Oak' }], ...KIND })
    await report(request, { task, sid, ask }, FIRST)
    let card = own
    await expect.poll(async () => (card = own || ((await cardsOf(request, task)).find((t) => !!t.heldAsk)?.id ?? '')), { timeout: 60_000, message: 'a card asks it' }).not.toBe('')
    nodes.set(`${s}${how}`, { task, sid, card, ask })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

interface Seen { of: '' | 'options' | 'top'; tops: number[]; heights: number[]; over: number[] }
/** Each frame from now on: where what he reads of the decision stands (the line at the middle of the list is held while he does nothing: its options when
 *  they reach to there, else its top; to half a pixel, for a list scrolls by whole ones) and what stands over it, until `stop`. */
async function watch(page: Page, card: string): Promise<{ stop: () => Promise<Seen> }> {
  await page.evaluate((id) => {
    const w = window as unknown as { __seen: Seen; __on: boolean }
    w.__seen = { of: '', tops: [], heights: [], over: [] }; w.__on = true
    const look = () => {
      const box = [...document.querySelectorAll(`[data-thread-id="${id}"] [data-decision-box]`)].find((e) => e.getClientRects().length)
      const root = box?.closest(`[data-thread-id="${id}"]`)
      if (box && root) {
        const r = box.getBoundingClientRect(), option = box.querySelector('[data-testid="org-answer-option"]')!.getBoundingClientRect().top
        if (!w.__seen.of) {
          let list = box.parentElement!
          while (list.parentElement && !(list.scrollHeight > list.clientHeight && /auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement
          const l = list.getBoundingClientRect()
          w.__seen.of = option <= (l.top + l.bottom) / 2 ? 'options' : 'top'
        }
        w.__seen.tops.push(Math.round((w.__seen.of === 'options' ? option : r.top) * 10) / 10); w.__seen.heights.push(Math.round(r.height * 10) / 10)
        w.__seen.over.push([...root.querySelectorAll('[data-testid="org-thread-entry"], [data-testid="org-request-read"]')].filter((e) => e !== box && !box.contains(e) && e.getClientRects().length).length)
      }
      if (w.__on) requestAnimationFrame(look)
    }
    look()
  }, card)
  return { stop: () => page.evaluate(() => { const w = window as unknown as { __seen: Seen; __on: boolean }; w.__on = false; return w.__seen }) }
}
const times = async (card: Locator, words: string): Promise<number> => (await card.innerText()).replace(/\s+/g, ' ').split(words).length - 1
const shot = async (page: Page, name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }

for (const [s, [w, h]] of SIZES.entries()) for (const how of MADE) test(`the same question with another explanation leaves the card as it is, on a card ${how === 'report' ? 'the report made' : 'the agent put up'}: ${w}`, async ({ page, request }) => {
  test.setTimeout(420_000)
  const n = nodes.get(`${s}${how}`)!
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, [])
  await seedColumns(page, [n.sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${n.sid}"]`).getByTestId('threads-only-view')
  const go = async (to: typeof VIEWS[number]) => {
    await pane.getByTestId(to === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (to !== 'list') await pane.getByTestId(`org-threads-time-${to === 'time' ? 'thread' : 'conversation'}`).click()
  }
  const all = (v: typeof VIEWS[number]) => (v === 'conversation' ? pane.locator(`[data-testid="thread-time-item"][data-thread-id="${n.card}"]`) : pane.locator(`[data-testid="org-thread"][data-thread-id="${n.card}"]:not([data-copy])`))
  const asks = (v: typeof VIEWS[number]) => all(v).filter({ has: page.locator('[data-decision-box]') }).first()
  const unread = async () => (await cardsOf(request, n.task)).filter((t) => t.id === n.card).flatMap((t) => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? [])).filter((r) => !r.acted).length
  const faults: string[] = []
  const check = (ok: boolean, what: string) => { if (!ok) faults.push(what) }

  for (const [i, view] of VIEWS.entries()) await test.step(`${view}: the card keeps its words`, async () => {
    await go(view)
    const card = asks(view), box = card.locator('[data-decision-box]'), now = SAID[i]!
    await expect(box).toContainText(partsOf(FIRST)[1], { timeout: 60_000 })
    const field = box.locator('textarea')
    if (!(await field.inputValue())) { await field.click(); await page.keyboard.type(HALF) }
    // He looks, he does not type: the browser itself holds a field that has the focus where it is.
    await field.blur()
    await box.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.mouse.move(5, 5)
    // A time of its own is one he can tell from the first one's: the reports are a minute apart.
    if (!i) await expect.poll(() => Date.now() - Number(STARTED), { timeout: 120_000 }).toBeGreaterThan(61_000)
    const read = await unread()
    await shot(page, `${w}-${how}-${view}-0-before`)
    const eye = await watch(page, n.card)
    await report(request, n, now)
    await expect.poll(async () => JSON.stringify(await taskNow(request, n.task)).includes(partsOf(now)[1]), { timeout: 30_000, message: 'the report is stored' }).toBe(true)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- what comes late moves the card too
    await page.waitForTimeout(1_500)
    const { of, tops, over, heights } = await eye.stop()
    await shot(page, `${w}-${how}-${view}-1-after`)
    const text = (await box.innerText()).replace(/\s+/g, ' ')
    check(text.includes(partsOf(FIRST)[1]), `${view}: the decision says its words; it says: ${text.slice(0, 200)}`)
    for (const x of partsOf(FIRST)) check((await times(card, x)) === 1, `${view}: "${x.slice(0, 40)}" stands ${await times(card, x)} times, not once`)
    for (const x of partsOf(now)) check((await times(card, x)) === 0, `${view}: the report's words, "${x.slice(0, 40)}", stand ${await times(card, x)} times`)
    check(Math.max(...tops) - Math.min(...tops) < 0.6, `${view}: the decision's ${of} moved: tops ${[...new Set(tops)].join(', ')} (heights ${[...new Set(heights)].join(', ')})`)
    check(new Set(over).size === 1, `${view}: boxes beside the decision went ${[...new Set(over)].join(' to ')}`)
    check((await unread()) === read, `${view}: unread went ${read} to ${await unread()}`)
    check((await field.inputValue()) === HALF, `${view}: his half typed words are "${await field.inputValue()}"`)
    check((await box.getByTestId('org-answer-option').allInnerTexts()).join() === 'Larch,Oak', `${view}: its options`)
  })

  await test.step('the page drawn anew: the same picture, and nothing behind it', async () => {
    await page.reload()
    for (const view of VIEWS) {
      await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
      await go(view)
      const card = asks(view), box = card.locator('[data-decision-box]')
      await expect(box).toBeVisible({ timeout: 60_000 })
      await box.scrollIntoViewIfNeeded()
      await shot(page, `${w}-${how}-${view}-2-anew`)
      const text = (await box.innerText()).replace(/\s+/g, ' ')
      check(text.includes(partsOf(FIRST)[1]), `anew ${view}: the decision says its words; it says: ${text.slice(0, 200)}`)
      for (const x of partsOf(FIRST)) check((await times(card, x)) === 1, `anew ${view}: "${x.slice(0, 40)}" stands ${await times(card, x)} times, not once`)
      for (const x of SAID.flatMap(partsOf)) check((await times(card, x)) === 0, `anew ${view}: a report's "${x.slice(0, 40)}" in sight`)
      check((await card.getByTestId('org-request-fold').count()) === 0, `anew ${view}: a line of older words`)
    }
    const kept = JSON.stringify((await cardsOf(request, n.task)).filter((t) => t.id === n.card))
    for (const x of SAID) check(!kept.includes(partsOf(x)[1]), `on the card: "${x.slice(0, 30)}"`)
  })
  expect(faults).toEqual([])
})
const STARTED = Date.now()

for (const [s, [w, h]] of SIZES.entries()) for (const how of ANSWERED) test(`he answered the agent's card, and its task asks ${how === 'same' ? 'the same question anew' : 'its next question there'}: the decision says its own explanation, and the one he decided on stays with his answer: ${w}`, async ({ page, request }) => {
  test.setTimeout(420_000)
  const n = nodes.get(`${s}${how}`)!, now = SAID[2]!, ask = NEXT[`${s}${how}`] ?? n.ask
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, [])
  await seedColumns(page, [n.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${n.sid}"]`), pane = panel.getByTestId('threads-only-view')
  const go = async (to: typeof VIEWS[number]) => {
    await pane.getByTestId(to === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (to !== 'list') await pane.getByTestId(`org-threads-time-${to === 'time' ? 'thread' : 'conversation'}`).click()
  }
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT), his = chatForThread(fixtureRoot, `Please see to the ${how} side of the gate.`)
  const composer = panel.locator('.chat-input-textarea').last()
  await composer.fill(his.message); await composer.press('Enter')
  n.card = await his.take(request, n.task, `Gate ${how} ${STAMP}`)
  await nodeSays(request, n.task, n.card, { state: 'needs', ask: n.ask, reply: FIRST, options: [{ label: 'Larch' }, { label: 'Oak' }], ...KIND })
  const asks = (v: typeof VIEWS[number]) => pane.locator(`[data-testid="${v === 'conversation' ? 'thread-time-item' : 'org-thread'}"][data-thread-id="${n.card}"]:not([data-copy])`).filter({ has: page.locator('[data-decision-box]') }).first()
  const cardNow = async () => (await cardsOf(request, n.task)).find((t) => t.id === n.card)!
  const kept = async () => { const t = await cardNow(); return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []) }
  const answered = async () => (await kept()).filter((r) => r.kind === 'ask' && r.acted?.how === 'choice').map((r) => [r.text, r.acted!.pick?.label])
  const faults: string[] = []
  const check = (ok: boolean, what: string) => { if (!ok) faults.push(what) }

  await go('list')
  const box = asks('list').locator('[data-decision-box]')
  await expect(box).toContainText(partsOf(FIRST)[1], { timeout: 60_000 })
  await shot(page, `${w}-${how}-0-asked`)
  await box.getByTestId('org-answer-option').filter({ hasText: 'Oak' }).click()
  await expect.poll(answered, { timeout: 60_000, message: 'his answer is on the card' }).toEqual([[FIRST, 'Oak']])
  await hold(request, walnutHome, how !== 'same')
  // The next question is refused until a pass of the server saw his answer; accepted, it is sent once.
  if (how === 'same') await askAnew(request, n, now)
  else await expect(async () => report(request, { ...n, ask }, now)).toPass({ timeout: 60_000 })
  await expect.poll(async () => (await cardNow()).reportAsk?.explained, { timeout: 20_000, message: 'the question is asked anew on the card' }).toBe(now)
  await page.reload()
  for (const view of VIEWS) {
    await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    await go(view)
    const card = asks(view), decision = card.locator('[data-decision-box]').last()
    await expect(decision).toBeVisible({ timeout: 60_000 })
    await decision.scrollIntoViewIfNeeded()
    await shot(page, `${w}-${how}-${view}-1`)
    const text = (await decision.innerText()).replace(/\s+/g, ' ')
    check(text.includes(partsOf(now)[1]), `${view}: the decision says its own explanation; it says: ${text.slice(0, 200)}`)
    check(!text.includes(partsOf(FIRST)[1]), `${view}: the explanation he decided on stands under the new question`)
    for (const x of partsOf(now)) check((await times(card, x)) === 1, `${view}: "${x.slice(0, 40)}" stands ${await times(card, x)} times, not once`)
    for (const x of partsOf(FIRST)) check((await times(card, x)) <= 1, `${view}: what he decided on, "${x.slice(0, 40)}", stands ${await times(card, x)} times`)
    check((await decision.getByTestId('org-answer-option').allInnerTexts()).join() === 'Larch,Oak', `${view}: its options`)
  }
  // What he decided on is behind the one line of its Request, which says only that he is through with it; opened, it is there with his answer.
  await go('list')
  const card = asks('list'), shut = card.locator('[data-testid="org-thread-box-line"][aria-expanded="false"], [data-testid="org-request-read"][aria-expanded="false"]').filter({ visible: true })
  await expect(shut.first(), 'the line of what he is through with').toHaveText('Acknowledged')
  for (let i = 0; i < 4 && await shut.count() && !(await card.getByText(partsOf(FIRST)[1]).count()); i++) { await shut.first().click(); await framesDrawn(page, 10) }
  await expect(asks('list').getByText(partsOf(FIRST)[1]).first(), 'what he decided on is reached on the card').toBeVisible({ timeout: 15_000 }).catch(() => check(false, 'what he decided on is not reached on the card'))
  await expect(asks('list').getByText('Replied (Chose Oak)').filter({ visible: true }), 'it says his answer').toHaveCount(1, { timeout: 15_000 }).catch(() => check(false, 'what he decided on does not say his answer'))
  await expect(asks('list').locator('[data-testid="org-answer-option"][data-chosen="true"]'), 'his pick is marked').toHaveText(/^Oak/, { timeout: 15_000 }).catch(() => check(false, 'his pick is not marked'))
  await shot(page, `${w}-${how}-list-2-earlier`)
  check(JSON.stringify(await answered()) === JSON.stringify([[FIRST, 'Oak']]), `his answer and what he decided on: ${JSON.stringify(await answered())}`)
  expect(faults).toEqual([])
})

/**
 * The question came in the report, on his own thread: no message holds it, and the page sends his pick as a card's answer that
 * quotes it (2026-12-27: it was stored as words of his that answered nothing, so the card said "Oak, No reply yet" with no
 * question, and once it was asked anew the words he had decided on were an update that said Acknowledged).
 */
for (const [s, [w, h]] of SIZES.entries()) test(`he picks on his own thread on the page, then his task asks it anew: the question, what he decided on and his pick stay together: ${w}`, async ({ page, request }) => {
  test.setTimeout(420_000)
  const n = nodes.get(`${s}own`)!, now = SAID[2]!
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT)
  await hold(request, walnutHome, true)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, [])
  await seedColumns(page, [n.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${n.sid}"]`), pane = panel.getByTestId('threads-only-view')
  const his = chatForThread(fixtureRoot, 'Is the gate open today?'), composer = panel.locator('.chat-input-textarea').last()
  await composer.fill(his.message); await composer.press('Enter')
  n.card = await his.take(request, n.task, `Gate own ${STAMP}`)
  await nodeSays(request, n.task, n.card, { state: 'answered', reply: 'The gate is shut.' })
  await expect(async () => report(request, n, FIRST)).toPass({ timeout: 60_000 })
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${n.card}"]:not([data-copy])`).first(), box = card.locator('[data-decision-box]').last()
  const cardNow = async () => (await cardsOf(request, n.task)).find((t) => t.id === n.card)!
  const answered = async () => { const t = await cardNow(); return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.text, r.acted?.how, r.acted?.pick?.label]) }
  const faults: string[] = []
  const check = (ok: boolean, what: string) => { if (!ok) faults.push(what) }
  /** The question he answered as the card draws it once opened: its words, his pick marked on its greyed options, each once. */
  const decidedOn = async (step: string) => {
    const open = pane.getByText('Expand all').first()
    if (await open.isVisible()) await open.click()
    const pick = card.locator('[data-testid="org-answer-option"][data-chosen="true"]').filter({ hasText: 'Oak' })
    await expect(pick, 'his pick is marked').toHaveCount(1, { timeout: 15_000 }).catch(async () => check(false, `${step}: his pick is marked ${await pick.count()} times`))
    await pick.first().scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {})
    await shot(page, `${w}-own-${step}`)
    for (const x of partsOf(FIRST)) check((await times(card, x)) === 1, `${step}: what he decided on, "${x}", stands ${await times(card, x)} times, not once`)
    const text = (await card.innerText()).replace(/\s+/g, ' ')
    // His answer is its word; "Acknowledged" is only the name of the line it opened from.
    check((await times(card, 'Replied (Chose Oak)')) === 1 && !(await saysAcknowledged(card)) && !/No longer asked|Answer to "/.test(text), `${step}: the card says: ${text.slice(0, 500)}`)
    check((await times(card, n.ask)) >= 1, `${step}: the question he answered is not on the card`)
  }

  await pane.getByTestId('org-threads-view-list').click()
  await expect(box).toContainText(partsOf(FIRST)[1], { timeout: 60_000 })
  await box.scrollIntoViewIfNeeded()
  await shot(page, `${w}-own-0-asked`)
  await box.getByTestId('org-answer-option').filter({ hasText: 'Oak' }).click()
  await expect.poll(answered, { timeout: 60_000, message: 'his pick is kept with its question and explanation' }).toEqual([[FIRST, 'choice', 'Oak']])
  await expect(card.locator('[data-testid="org-answer-option"][data-chosen="true"]').filter({ hasText: 'Oak' }), 'his pick is marked where he pressed it').toHaveCount(1, { timeout: 15_000 }).catch(() => check(false, 'his pick is not marked where he pressed it'))
  await shot(page, `${w}-own-1-picked`)
  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await decidedOn('2-picked-drawn-anew')
  await nodeSays(request, n.task, n.card, { state: 'answered', reply: 'Oak it is, the boards come on Friday.' })
  await askAnew(request, n, now)
  await expect.poll(async () => (await cardNow()).reportAsk?.explained, { timeout: 20_000, message: 'the question is asked anew on the card' }).toBe(now)
  await page.reload()
  await expect(box).toContainText(partsOf(now)[1], { timeout: 60_000 })
  await shot(page, `${w}-own-3-asked-anew`)
  const text = (await box.innerText()).replace(/\s+/g, ' ')
  check(!text.includes(partsOf(FIRST)[1]), 'the explanation he decided on stands under the new question')
  check((await box.getByTestId('org-answer-option').allInnerTexts()).join() === 'Larch,Oak', 'the options of the new question')
  await decidedOn('4-asked-anew-opened')
  for (const x of partsOf(now)) check((await times(card, x)) === 1, `"${x.slice(0, 40)}" stands ${await times(card, x)} times, not once`)
  check(JSON.stringify(await answered()) === JSON.stringify([[FIRST, 'choice', 'Oak']]), `his answer and what he decided on: ${JSON.stringify(await answered())}`)
  expect(faults).toEqual([])
})

// 2026-12-27: an older version kept the last report's words on the card's place alone, and the card went on drawing the ones before.
for (const [s, [w, h]] of SIZES.entries()) test(`a card an older version left with the words before its last report says the last ones on read, the others in no row and in no answer to the page: ${w}`, async ({ page, request }) => {
  test.setTimeout(420_000)
  const n = nodes.get(`${s}left`)!, now = SAID[2]!, { walnutHome } = await discoverBrowserFixture(PORT), file = `${walnutHome}/org/threads/${n.task}.json`
  await report(request, n, FIRST)
  await expect.poll(async () => (n.card = (await cardsOf(request, n.task)).find((t) => !!t.heldAsk)?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, [])
  await seedColumns(page, [n.sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${n.sid}"]`).getByTestId('threads-only-view')
  const card0 = pane.locator(`[data-testid="org-thread"][data-thread-id="${n.card}"]:not([data-copy])`).first()
  await expect(card0.locator('[data-decision-box]')).toContainText(partsOf(FIRST)[1], { timeout: 60_000 })
  // As that version left it: the first post and the message that asks say the first report's words.
  // The file follows the database some time later, so the place is the one the server has.
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as { threads: Row[] }, card = all.threads.find((t) => t.id === n.card)! as Row & { opener: { text: string; replies: Reply[] } }
  card.reportAsk = { ...(await cardsOf(request, n.task)).find((t) => t.id === n.card)!.reportAsk!, explained: now, explainedAt: new Date().toISOString() }
  card.opener = { ...card.opener, text: FIRST, replies: card.opener.replies.filter((r) => r.kind === 'ask').map((r) => ({ ...r, text: FIRST })) }
  fs.writeFileSync(file, JSON.stringify(all))
  await loadHome(page)
  for (const view of VIEWS) {
    await pane.getByTestId(view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (view !== 'list') await pane.getByTestId(`org-threads-time-${view === 'time' ? 'thread' : 'conversation'}`).click()
    const its = pane.locator(`[data-testid="${view === 'conversation' ? 'thread-time-item' : 'org-thread'}"][data-thread-id="${n.card}"]:not([data-copy])`).filter({ has: page.locator('[data-decision-box]') }).first(), box = its.locator('[data-decision-box]')
    await expect(box, view).toContainText(partsOf(now)[1], { timeout: 60_000 })
    await shot(page, `${w}-left-${view}`)
    for (const x of partsOf(now)) expect(await times(its, x), `${view}: ${x}`).toBe(1)
    for (const x of partsOf(FIRST)) expect(await times(its, x), `${view}: the older words are not in sight`).toBe(0)
    await expect(box.getByTestId('org-answer-option')).toHaveText(['Larch', 'Oak'])
    await expect(its.getByTestId('org-request-read'), 'no row of older words').toHaveCount(0)
  }
  expect(JSON.stringify((await cardsOf(request, n.task)).find((t) => t.id === n.card)), 'the page is served them nowhere').not.toContain(partsOf(FIRST)[1])
  // His pick answers the question he saw.
  await pane.getByTestId('org-threads-view-list').click()
  await pane.locator(`[data-testid="org-thread"][data-thread-id="${n.card}"]:not([data-copy])`).getByTestId('org-answer-option').filter({ hasText: 'Oak' }).click()
  await expect.poll(async () => (await cardsOf(request, n.task)).filter((t) => t.id === n.card).flatMap((t) => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? [])).filter((r) => r.kind === 'ask').map((r) => r.acted?.pick?.label), { timeout: 60_000 }).toEqual(['Oak'])
})

// 2027-01-01: a card Walnut opened for the question only holds it, and the question's time was no part of the thread's: asked once more on a page kept open it
// stood grey, "WIP", the line over the list said "All seen", and only the page drawn anew asked him.
const WROTE = ['Is there one in the shed already?', 'And what does the dear one cost?', 'Does it come in green?', 'How heavy is it?', 'Who brings it over?']
for (const [s, [w, h]] of SIZES.entries()) for (const look of ['looks', 'light'] as const) test(`he writes back in the field of a question, and the task asks it again while he looks: it is open at once in its place, in every view: ${w}${look === 'light' ? ', the light card' : ''}`, async ({ page, request }) => {
  test.setTimeout(420_000)
  const { walnutHome } = await discoverBrowserFixture(PORT)
  await hold(request, walnutHome, true)
  const n = nodes.get(`${s}${look}`)!
  await report(request, n, FIRST)
  await expect.poll(async () => (n.card = (await cardsOf(request, n.task)).find((t) => !!t.heldAsk)?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, look === 'light' ? [...FLAGS, 'threads_light_card'] : FLAGS, look === 'light' ? [] : ['threads_light_card'])
  await seedColumns(page, [n.sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${n.sid}"]`).getByTestId('threads-only-view')
  for (const [i, view] of (['list', 'thread', 'conversation', 'card', 'card-thread'] as const).entries()) {
    const inCards = view === 'card' || view === 'card-thread', wrote = WROTE[i]!, at = (x: string) => `${w}-${look}-${view}-${x}`
    await pane.getByTestId(`org-threads-view-${view === 'list' ? view : inCards ? 'card' : 'time'}`).click()
    const way = pane.getByTestId('thread-time-way').first()
    if (view === 'thread' || view === 'conversation') {
      if (await way.isVisible()) { await way.click(); await page.getByTestId('thread-time-way-menu').getByText(view === 'thread' ? 'By thread' : 'By conversation').click() } else await pane.getByTestId(`org-threads-time-${view}`).click()
    }
    if (inCards) await pane.getByTestId(`org-threads-card-${view === 'card' ? 'request' : 'thread'}`).click()
    const card = pane.locator(`[data-thread-id="${n.card}"]`).filter({ has: page.locator('[data-decision-box]') }).filter({ visible: true }).first()
    const options = card.locator('[data-testid="org-answer-option"]:enabled').filter({ visible: true }), field = card.locator('[data-decision-box] textarea').filter({ visible: true }).last()
    await expect(options, `${at('asked')}: it asks`).toHaveCount(2, { timeout: 60_000 })
    if (!(await field.isVisible())) await card.locator('[data-decision-box]').getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).last().click()
    await field.click()
    await page.keyboard.type(wrote)
    await page.keyboard.press('Enter')
    await expect.poll(async () => JSON.stringify((await cardsOf(request, n.task)).find((t) => t.id === n.card)?.messages ?? []).includes(wrote), { timeout: 30_000 }).toBe(true)
    await expect(options, `${at('sent')}: it is answered`).toHaveCount(0, { timeout: 10_000 })
    /** Where the card begins on the screen, and the last option of its question. */
    const stands = () => card.evaluate((e) => ({ head: Math.round(e.getBoundingClientRect().top), option: Math.round([...e.querySelectorAll('[data-decision-box] [data-testid="org-answer-option"]')].filter((o) => o.getClientRects().length).at(-1)!.getBoundingClientRect().top) }))
    // The Card view goes on to the next card once he has answered this one.
    const was = inCards ? null : await stands()
    await shot(page, at('1-sent'))
    // The answer and the question in one report, as the task puts them; in the Card view the answer on the card first.
    if (inCards) await nodeSays(request, n.task, n.card, { state: 'done', reply: 'The porter goes and looks.' })
    await expect(async () => report(request, n, [FIRST, ...SAID, FIRST][i]!)).toPass({ timeout: 60_000 })
    // Nothing is opened, clicked or loaded meanwhile. The Card view stood at its end: what comes there waits behind its one key, and the line over it counts it.
    if (inCards) {
      await expect(pane.getByTestId('thread-sweep'), `${at('asked again')}: counted`).toContainText(/1 (needs you|to decide)/, { timeout: 15_000 })
      const key = pane.getByRole('button', { name: 'Open', exact: true })
      await expect(async () => { if (await key.isVisible()) await key.click({ timeout: 2_000 }); await expect(options).toHaveCount(2, { timeout: 2_000 }) }).toPass({ timeout: 20_000 })
    }
    await expect(options, `${at('asked again')}: open to him on the page kept open`).toHaveCount(2, { timeout: 15_000 })
    await framesDrawn(page, 3)
    await shot(page, at('2-asked-again'))
    expect(await card.locator('[data-decision-box]').filter({ visible: true }).count(), `${at('asked again')}: one box of it`).toBe(1)
    // It comes under what he wrote: nothing comes over the card, and the question is in sight, where he answered it or as far down as those words take.
    const now = was && await stands()
    if (was && now) expect({ pushed: now.head > was.head + 1, over: now.option < was.option - 1 }, `${at('asked again')}: ${JSON.stringify({ was, now })}`).toEqual({ pushed: false, over: false })
    await expect(options.last(), `${at('asked again')}: in sight`).toBeInViewport()
    // His caret went on to the Request's own field, which may stand under the list's end: his next letter brings it in sight, and not before.
    if (look === 'light' && view === 'conversation') {
      const caret = page.locator('[data-thread-id] textarea:focus')
      await page.keyboard.type('A')
      await expect(caret, `${at('asked again')}: he writes on where his caret is`).toHaveValue('A')
      // All of it, but for the part of a pixel a list that scrolls by whole ones leaves.
      await expect(caret, `${at('asked again')}: what he writes is in sight`).toBeInViewport({ ratio: 0.97 })
      await page.keyboard.press('Backspace')
    }
    if (view === 'list') expect((await pane.getByTestId('thread-sweep').innerText()).replace(/\s+/g, ' '), 'the line over the list counts it').toMatch(/1 (needs you|to decide)/)
  }
})
