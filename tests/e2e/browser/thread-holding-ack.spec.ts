/**
 * Holding words he can read get their own Acknowledge (experiment threads_holding_ack;
 * web/src/components/org/thread-card-boxes-model.ts plainBox, boxFootOf), through the built page on
 * a server set with production's switches plus this one, on a project lead's Threads, the Org page's
 * list and the Threads pane beside the lead's chat, on invented garden data:
 *
 *  1. switch off (pinned off on the page): today's card, "No answer yet" and no Acknowledge (stills);
 *  2. on: the card whose two questions share one holding reply, the card whose reply handed the
 *     question to a task with words of its own, and the follow-up with a long reply: each in the
 *     results group, its box with an Acknowledge; "Still working" (the hand-off: its "Waiting for the
 *     result from" line and the time alone); a bare holding line: no Acknowledge, not in that group;
 *  3. his Acknowledge of its only box: the card greys "Acknowledged" in place, and when the stay ends it is in
 *     Working, not closed, its box "Still working" with no Acknowledge;
 *  4. the final answer (the node's own write): the card is back in the results group, an Acknowledge
 *     on that box;
 *  5. a follow-up typed in the hand-off's box: the message is filed with that box, and its words are
 *     read; drawn again, the box keeps its hand-off line with no Acknowledge;
 *  6. beside a task's chat (its own Threads pane): the follow-up's card with its Acknowledge; his
 *     press there greys it, the card stays open.
 * The stay is ended the way a page shown again after a sleep does (thread-ack-stays.spec.ts endTimer).
 * Seeds write each card's summary with its answer, at the same time (the summary is that answer).
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment hold ${STAMP}`
const STILLS = process.env.HOLDACK_STILLS ?? 'test-results/holdack-stills'
/** Production's switches (all on), and this one. */
const PROD = ['every_experiment', 'sessions_attach_read_on', 'threads_ack_stays', 'threads_ask_is_needs', 'threads_audit', 'threads_auto_merge', 'threads_box_input', 'threads_card_boxes', 'threads_card_check', 'threads_card_full', 'threads_card_stream', 'threads_card_whole', 'threads_close_motion', 'threads_close_settled', 'threads_decision_one_card', 'threads_done_group', 'threads_done_has_result', 'threads_feed_stable', 'threads_fold_by_state', 'threads_hand_quoted', 'threads_join_later', 'threads_layers', 'threads_layers_auto', 'threads_line_words_current', 'threads_merge_lossless', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_reply_is_card', 'threads_reply_tag', 'threads_sqlite']
const ON = [...PROD, 'threads_holding_ack']
const T = { shared: 'th-00000000c801', handed: 'th-00000000c802', follow: 'th-00000000c803', bare: 'th-00000000c804' }
const M = { s1: 'tm-00000000c8a1', s2: 'tm-00000000c8a2', h1: 'tm-00000000c8b1', f0: 'tm-00000000c8c0', f1: 'tm-00000000c8c1', b1: 'tm-00000000c8d1' }
const LONG = 'The north bed gets the tomatoes and the beans: the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const HANDED = 'The pond pump question went to the pump task with your words: it will say whether the filter or the impeller is worn, and order the part that is worn.'
const FOLLOW = 'The far bed is nine metres from the tap, so the twelve metre hose reaches it with room to spare; I am still checking whether the spray head fits that hose.'
const BARE = 'On it, back with the paint shade shortly.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for you until Friday.'
const made: string[] = []
const lead = { task: '', sid: '' }
let pump = ''
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plot work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  pump = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fix the pond pump ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(pump)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(ON.map((f) => [f, true])))
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  // The switch came on two hours ago for this install (config.yaml `experimental_on`, which the server
  // records itself when it finds the switch on with none): the seeds below were filed after it, so
  // they are read by the answer's rules, not as old.
  const since = at(120)
  const put = await request.put('/api/config', { data: { experimental_on: { threads_holding_ack: since } } })
  expect(put.ok(), await put.text()).toBe(true)
  await expect.poll(async () => (await (await request.get('/api/config')).json()).config?.experimental_on?.threads_holding_ack, { timeout: 15_000 }).toBe(since)
  const base = (id: string, title: string, state: string, answerAt: string, reply: string, extra: object = {}) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(60), updatedAt: answerAt, reply, replyAt: answerAt, ...extra })
  const held = (text: string, ago: number, extra: object = {}) => ({ text, at: at(ago), part: true, interim: true, ...extra })
  const shared = held(LONG, 20)
  const threads = [
    // Two questions of his, one holding reply under both, on a card the node called answered.
    { ...base(T.shared, 'The north bed', 'answered', shared.at, LONG), messages: [
      { id: M.s1, at: at(24), text: 'Where do the tomatoes go this year?', via: 'chat', readsNothing: true, answer: shared },
      { id: M.s2, at: at(23), text: 'And the beans?', via: 'chat', readsNothing: true, answer: shared },
    ] },
    // A reply that handed his question to a task, with words of its own.
    { ...base(T.handed, 'The pond pump', 'working', at(15), HANDED, { tasks: [pump] }), messages: [
      { id: M.h1, at: at(16), text: 'Why is the pond pump so loud?', via: 'chat', readsNothing: true, answer: held(HANDED, 15, { handedTo: [pump] }) },
    ] },
    // His follow-up on a card, answered at length under a working line.
    { ...base(T.follow, 'The garden hose', 'working', at(10), FOLLOW), messages: [
      { id: M.f0, at: at(40), text: 'Do we have a hose?', via: 'chat', readsNothing: true, answer: { text: 'Yes, a twelve metre one in the shed.', at: at(39), part: true }, readAt: at(38) },
      { id: M.f1, at: at(11), text: 'Is it long enough for the far bed?', via: 'follow-up', answer: held(FOLLOW, 10) },
    ] },
    // A bare holding line.
    { ...base(T.bare, 'The shed door', 'working', at(5), BARE), messages: [
      { id: M.b1, at: at(6), text: 'Paint the shed door green', via: 'chat', readsNothing: true, answer: held(BARE, 5) },
    ] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  // The server reads the moment as the page does: the shared card is his to read.
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; shown?: boolean }>).find((t) => t.id === T.shared)?.shown, { timeout: 15_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const RAIL = '[data-testid="org-rail"]'
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const groupIn = (root: Locator, g: string) => root.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
const boxOf = (card: Locator, message: string) => boxesOf(card).and(card.locator(`[data-entry="${message}"]`))
const footOf = (box: Locator) => box.locator('.org-thread-entry-meta .org-thread-entry-by')
type Look = { width: number; theme: 'light' | 'dark' }
const LOOKS: Look[] = [{ width: 1440, theme: 'light' }, { width: 1440, theme: 'dark' }, { width: 800, theme: 'light' }]

/** The lead's Threads on the Org page, the flags pinned (`off`: pinned off). */
async function openOrg(page: Page, look: Look, off: string[] = []): Promise<Locator> {
  await page.setViewportSize({ width: look.width, height: 900 })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: look.theme })
  await page.addInitScript((theme) => { try { localStorage.setItem('open-walnut-theme', theme) } catch { /* storage blocked */ } }, look.theme)
  await pinPageFlags(page, ON, off)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.locator(RAIL)
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  return rail
}

/** A folded group opened, as he opens it. */
async function openGroup(root: Locator, g: string): Promise<void> {
  const group = groupIn(root, g)
  await expect(group).toBeVisible({ timeout: 30_000 })
  if ((await group.getAttribute('data-open')) === 'false') await group.getByTestId('org-thread-group-head').click()
  await expect(group).toHaveAttribute('data-open', 'true')
}

/**
 * The card drawn whole: a card his list folds to one line by its word (threads_fold_by_state; in the
 * results group only the newest starts open) opens with its Show, as he opens it. The same card's
 * locator, now with its boxes.
 */
async function whole(card: Locator): Promise<Locator> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  if ((await card.getAttribute('data-user-folded')) === 'true') await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible({ timeout: 15_000 })
  return card
}

async function still(target: Locator, name: string): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
}

/** The stay runs out now: the page's clock moves past its end, and the page is shown again. */
async function endStay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ends = [...new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-ack-until]')).map((e) => Number(e.dataset.ackUntil)))]
    if (!ends.length) return
    const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
    if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
    w.__ackShift! += Math.max(0, Math.max(...ends) + 50 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

type Stored = { state: string; closed?: unknown; messages: Array<{ id: string; text?: string; readAt?: string; re?: string; answer?: { text: string; at: string; interim?: boolean } }> }
async function stored(request: Parameters<typeof send>[0], id: string): Promise<Stored> {
  const list = (await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Array<Stored & { id: string }> }
  return list.threads.find((t) => t.id === id)!
}

test('switch off: today\'s card, "No answer yet" and no Acknowledge', async ({ context }) => {
  for (const look of LOOKS) {
    const page = await context.newPage()
    const rail = await openOrg(page, look, ['threads_holding_ack'])
    const card = await whole(cardIn(rail, T.shared))
    const box = boxOf(card, M.s1)
    await expect(footOf(box)).toContainText('No answer yet')
    await expect(box.getByTestId('org-thread-entry-ack')).toHaveCount(0)
    const tag = `${look.width}-${look.theme}`
    await still(card, `before-shared-${tag}`)
    // The hand-off and the follow-up: wherever today's groups draw them, with no Acknowledge on their box.
    for (const [id, name] of [[T.handed, 'handed'], [T.follow, 'follow']] as const) {
      for (const g of ['working', 'waiting']) if (await groupIn(rail, g).count()) await openGroup(rail, g)
      const c = await whole(cardIn(rail, id))
      await expect(boxesOf(c).first()).toBeVisible()
      await expect(c.getByTestId('org-thread-entry-ack')).toHaveCount(0)
      await still(c, `before-${name}-${tag}`)
    }
    await page.close()
  }
})

test('on: each shape in the results group with an Acknowledge and "Still working"; a bare hold stays the node\'s', async ({ context }) => {
  for (const look of LOOKS) {
    const page = await context.newPage()
    const rail = await openOrg(page, look)
    const read = groupIn(rail, 'read')
    await expect(cardIn(read, T.shared)).toBeVisible({ timeout: 30_000 })
    const tag = `${look.width}-${look.theme}`
    // Two questions, one holding reply: one box, both bubbles, one Acknowledge.
    const shared = await whole(cardIn(read, T.shared))
    await expect(boxesOf(shared)).toHaveCount(1)
    await expect(boxesOf(shared).first().getByTestId('org-thread-bubble')).toHaveCount(2)
    await expect(boxesOf(shared).first().getByTestId('org-thread-entry-ack')).toBeVisible()
    await expect(footOf(boxesOf(shared).first())).toContainText('Still working')
    await expect(footOf(boxesOf(shared).first())).not.toContainText('No answer yet')
    await still(shared, `after-shared-${tag}`)
    // The hand-off with words: its line, the time alone, an Acknowledge.
    const handed = await whole(cardIn(read, T.handed))
    const hb = boxOf(handed, M.h1)
    await expect(hb.getByTestId('org-thread-entry-handed')).toBeVisible()
    await expect(hb.getByTestId('org-thread-entry-ack')).toBeVisible()
    await expect(footOf(hb)).not.toContainText(/No answer yet|Still working|Still waiting/)
    await still(handed, `after-handed-${tag}`)
    // The follow-up with a long reply.
    const follow = await whole(cardIn(read, T.follow))
    await expect(boxOf(follow, M.f1).getByTestId('org-thread-entry-ack')).toBeVisible()
    await expect(footOf(boxOf(follow, M.f1))).toContainText('Still working')
    await still(follow, `after-follow-${tag}`)
    // A bare holding line: not his to read.
    await expect(cardIn(read, T.bare)).toHaveCount(0)
    await openGroup(rail, 'working')
    const bare = await whole(cardIn(groupIn(rail, 'working'), T.bare))
    await expect(bare.getByTestId('org-thread-entry-ack')).toHaveCount(0)
    await expect(footOf(boxOf(bare, M.b1))).toContainText('No answer yet')
    await still(bare, `bare-${tag}`)
    await page.close()
  }
})

test('his Acknowledge greys the box, then the card is in Working, not closed; the final answer brings it back with an Acknowledge', async ({ page, context, request }) => {
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await whole(cardIn(groupIn(rail, 'read'), T.shared))
  const box = boxesOf(card).first()
  const written = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(T.shared), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  expect((await written).status()).toBe(200)
  // Its only box: the card greys whole in place, "Acknowledged", the box keeping "Still working".
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText('Acknowledged')
  await expect(footOf(box)).toContainText('Still working')
  await still(card, 'ack-greyed-1440-light')
  const s = await stored(request, T.shared)
  expect(s.closed).toBeFalsy()
  expect(s.state).toBe('working')
  expect(s.messages.map((m) => !!m.readAt)).toEqual([true, true])
  await endStay(page)
  await expect(cardIn(groupIn(rail, 'read'), T.shared)).toHaveCount(0, { timeout: 15_000 })
  await openGroup(rail, 'working')
  const working = await whole(cardIn(groupIn(rail, 'working'), T.shared))
  await expect(working.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await expect(footOf(boxesOf(working).first())).toContainText('Still working')
  for (const look of LOOKS) {
    const p = await context.newPage()
    const r = await openOrg(p, look)
    await openGroup(r, 'working')
    await still(await whole(cardIn(groupIn(r, 'working'), T.shared)), `after-ack-${look.width}-${look.theme}`)
    await p.close()
  }
  // The final answer, the node's own write: it fills the held answers.
  const res = await request.patch(`/api/v1/tasks/${lead.task}/threads/${T.shared}`, { data: { state: 'answered', reply: RESULT }, headers: { 'x-walnut-caller-sid': lead.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect.poll(async () => (await stored(request, T.shared)).messages[0]?.answer?.text).toBe(RESULT)
  const fresh = await context.newPage()
  const again = await openOrg(fresh, LOOKS[0]!)
  const back = await whole(cardIn(groupIn(again, 'read'), T.shared))
  await expect(boxesOf(back).first().getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(footOf(boxesOf(back).first())).not.toContainText(/No answer yet|Still working/)
  await still(back, 'final-answer-1440-light')
})

test('a follow-up typed in the hand-off\'s box reads its words; the box keeps its line with no Acknowledge', async ({ page, context, request }) => {
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await whole(cardIn(groupIn(rail, 'read'), T.handed))
  const box = boxOf(card, M.h1)
  await box.getByTestId('org-thread-box-follow-input').click()
  await page.keyboard.type('Can it run at night until then?')
  await page.keyboard.press('Enter')
  // The test server's session answers at once, so the news on the card may end the box's grey
  // before it can be read here. What counts: his message is filed with that box, and the words are
  // read (typed in their box: what the box's Acknowledge reads, thread-box-follow-up.ts), the question kept.
  await expect.poll(async () => (await stored(request, T.handed)).messages.find((m) => m.text === 'Can it run at night until then?')?.re ?? '', { timeout: 30_000 }).toBe(M.h1)
  const s = await stored(request, T.handed)
  expect(s.closed).toBeFalsy()
  const h = s.messages.find((m) => m.id === M.h1)!
  expect(h.readAt).toBe(h.answer?.at)
  const p = await context.newPage()
  const r = await openOrg(p, LOOKS[0]!)
  for (const g of ['read', 'working', 'waiting']) if (await groupIn(r, g).count()) await openGroup(r, g)
  const after = await whole(cardIn(r, T.handed))
  const hb = boxOf(after, M.h1)
  await expect(hb.getByTestId('org-thread-entry-handed')).toBeVisible()
  await expect(hb.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await still(after, 'handed-followed-up-1440-light')
  await p.close()
})

test('beside the chat: a task\'s own Threads pane, the follow-up\'s card with its Acknowledge; his press greys it and the card stays open', async ({ page, request }) => {
  // A task of his own with Threads on, its follow-up answered at length under a working line.
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Water the far bed ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const id = 'th-00000000c805'
  const words = (text: string) => ({ text, at: at(10), part: true, interim: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: [{
    id, title: `The far bed ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(10), reply: FOLLOW, replyAt: at(10),
    messages: [
      { id: 'tm-00000000c8e0', at: at(40), text: 'Do we have a hose?', via: 'chat', readsNothing: true, answer: { text: 'Yes, a twelve metre one in the shed.', at: at(39), part: true }, readAt: at(38) },
      { id: 'tm-00000000c8e1', at: at(11), text: 'Is it long enough for the far bed?', via: 'follow-up', answer: words(FOLLOW) },
    ],
  }] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible()
  // A task's own list of one thread draws no group heads: the card is its row, with its unread dot.
  await expect(cardIn(pane, id).getByTestId('org-thread-folded-unread')).toBeVisible({ timeout: 30_000 })
  const card = await whole(cardIn(pane, id))
  const box = boxOf(card, 'tm-00000000c8e1')
  await expect(footOf(box)).toContainText('Still working')
  await expect(box.getByTestId('org-thread-entry-ack')).toBeVisible()
  await still(card, 'pane-follow-1440-light')
  const listUrl = `/api/v1/tasks/${task}/threads`
  const one = async () => ((await (await request.get(listUrl)).json()) as { threads: Array<Stored & { id: string }> }).threads.find((t) => t.id === id)!
  await box.getByTestId('org-thread-entry-ack').click()
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText('Acknowledged')
  await expect.poll(async () => (await one()).messages.find((m) => m.id === 'tm-00000000c8e1')?.readAt ?? '', { timeout: 30_000 }).not.toBe('')
  expect((await one()).closed).toBeFalsy()
  await still(card, 'pane-follow-acked-1440-light')
})
