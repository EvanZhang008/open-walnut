/**
 * Holding words he can read get their own Acknowledge (experiment threads_holding_ack;
 * web/src/components/org/thread-card-boxes-model.ts plainBox, boxFootOf), through the built page on
 * a server set with production's switches plus this one, on a project lead's Threads, the Org page's
 * list and the Threads pane beside the lead's chat, on invented garden data:
 *
 *  1. switch off (pinned off on the page): today's card, "No answer yet" and no Acknowledge (stills);
 *  2. on: the card whose two questions share one holding reply, the card whose reply handed the
 *     question to a task with words of its own, and the follow-up with a long reply: each in the
 *     results group, its box with an Acknowledge, saying Need you to read and its time alone (the hand-off:
 *     its "Waiting for the result from" line too), and so each of a run of four hand-offs; words that
 *     only tell how the work goes (a short holding line, a short hand-off) ask nothing of him: no Acknowledge,
 *     and a card with nothing else is in Working, his message one folded line (since 2026-12-24); none reads "No answer yet"; the overdue card (his message, no reply): drawn in Working
 *     where the work stands, never the results group, "No answer yet" and no Acknowledge;
 *  3. his Acknowledge of its only box: the card greys "Acknowledged" in place, and when the stay ends it is in
 *     Working, not closed, saying WIP, its box Acknowledged with no Acknowledge key;
 *  4. the final answer (the node's own write): the card is back in the results group, an Acknowledge
 *     on that box;
 *  5. a follow-up typed in the hand-off's box: the message is filed with that box, and its words are
 *     read; drawn again, the box keeps its hand-off line with no Acknowledge;
 *  5d. a box he read that still waits goes behind "Earlier" in a results card, and comes back with its
 *     result; his own fold of a results card opens again when new words arrive after it;
 *  5e. such a card beside an unread answer (review of 2026-12-08, P3): his message drawn once, Earlier
 *     folded or open; the card above the chat counts the same line as with the switch off; his press
 *     on the last unread box keeps the card's height and the next row's top in every frame until the
 *     stay ends, and only drawn again does the read box come back open;
 *  5c. a cold load with the config held back: the moment kept with the switches draws the results
 *     group right in every frame (no fold, no box without its Acknowledge);
 *  5b. open by default (round 2): every card in the results group is drawn open with its Acknowledge in
 *     view, no Show to click; his own fold of one is kept over a reload;
 *  6. beside a task's chat (its own Threads pane, 1440 and 800): the follow-up's card with its Acknowledge,
 *     a short holding line and a short hand-off with none, in Working; his press there greys it, the card
 *     stays open.
 * The stay is ended the way a page shown again after a sleep does (thread-ack-stays.spec.ts endTimer).
 * Seeds write each card's summary with its answer, at the same time (the summary is that answer).
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pressHeaderTool } from './header-tool-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { HELD_READ_BY_HIM_KEY } from '../../../src/core/org/thread-answer-facts'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment hold ${STAMP}`
const STILLS = process.env.HOLDACK_STILLS ?? 'test-results/holdack-stills'
/** Production's switches (all on), and this one. */
const PROD = ['every_experiment', 'sessions_attach_read_on', 'threads_ack_stays', 'threads_ask_is_needs', 'threads_box_input', 'threads_card_boxes', 'threads_card_check', 'threads_card_full', 'threads_card_stream', 'threads_card_whole', 'threads_close_motion', 'threads_close_settled', 'threads_done_group', 'threads_done_has_result', 'threads_feed_stable', 'threads_fold_by_state', 'threads_hand_quoted', 'threads_layers', 'threads_layers_auto', 'threads_line_words_current', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_reply_is_card', 'threads_reply_tag', 'threads_sqlite']
const ON = [...PROD, 'threads_holding_ack']
/** The page draws his messages as Requests, their keys below: the one that gives a key by the server's word of a message. `every_experiment` leaves both off. */
const HIS = ['threads_request_response', 'threads_keys_below']
const T = { shared: 'th-00000000c801', handed: 'th-00000000c802', follow: 'th-00000000c803', bare: 'th-00000000c804', run: 'th-00000000c806', overdue: 'th-00000000c807', mixed: 'th-00000000c80a', pair: 'th-00000000c80b', canes: 'th-00000000c80c' }
const M = { s1: 'tm-00000000c8a1', s2: 'tm-00000000c8a2', h1: 'tm-00000000c8b1', f0: 'tm-00000000c8c0', f1: 'tm-00000000c8c1', b1: 'tm-00000000c8d1', o1: 'tm-00000000c8f1', x1: 'tm-00000000c8j1', y1: 'tm-00000000c8d5', y2: 'tm-00000000c8d6', c1: 'tm-00000000c8e1', c2: 'tm-00000000c8e2' }
/** Four questions of his, each handed to the pump task with words of the node (two short, two long). */
const RUN = [
  { id: 'tm-00000000c8g1', text: 'Is the pump filter clogged?', words: 'Handed to the pump task: it takes the filter out tonight, rinses it in the barrel, and says whether the foam has to be cut to a new size.' },
  { id: 'tm-00000000c8g2', text: 'Which impeller does it take?', words: 'The pump task is checking the model plate for the impeller size and will order the matching one; the old one had six blades and a brass sleeve.' },
  { id: 'tm-00000000c8g3', text: 'Can the pump run on a timer?', words: 'Asked the pump task: the timer in the shed switches up to ten amps, the pump draws two, so the one question left is whether its plug is dry.' },
  { id: 'tm-00000000c8g4', text: 'Does the pond need a second pump?', words: 'The pump task is measuring the flow at the outlet; one pump moves the whole pond twice an hour, which is enough for a pond of this size.' },
]
const LONG = 'The north bed gets the tomatoes and the beans: the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const HANDED = 'The pond pump question went to the pump task with your words: it will say whether the filter or the impeller is worn, and order the part that is worn.'
const FOLLOW = 'The far bed is nine metres from the tap, so the twelve metre hose reaches it with room to spare; I am still checking whether the spray head fits that hose.'
const BARE = 'On it, back with the paint shade shortly.'
const PAIR = 'The new crowns go along the east fence, a metre apart, in the bed the potatoes left.'
const CANES = 'The raspberry canes that fruited this summer come out at the base; the new green ones stay, tied to the wire. I am still checking whether the autumn kind wants cutting to the ground.'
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
  // they are read by the answer's rules, not as old. Beside it, the moment holding words are read only
  // by his act from (HELD_READ_BY_HIM_KEY): the server records it once, the first time it finds the
  // switch in force (holdServerFlags above, so after these seeds' times) and never moves it; it is kept
  // at the same install moment, as an install whose switch came on then has it.
  const since = at(120)
  const moments = async () => { const on = (await (await request.get('/api/config')).json()).config?.experimental_on; return [on?.threads_holding_ack ?? '', on?.[HELD_READ_BY_HIM_KEY] ?? ''] }
  // The server's own record first: made from a config it read before the write below, it would land over it.
  await expect.poll(async () => (await moments()).filter(Boolean).length, { timeout: 30_000 }).toBe(2)
  const put = await request.put('/api/config', { data: { experimental_on: { threads_holding_ack: since, [HELD_READ_BY_HIM_KEY]: since } } })
  expect(put.ok(), await put.text()).toBe(true)
  await expect.poll(moments, { timeout: 15_000 }).toEqual([since, since])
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
    // A short holding line.
    { ...base(T.bare, 'The shed door', 'working', at(5), BARE), messages: [
      { id: M.b1, at: at(6), text: 'Paint the shed door green', via: 'chat', readsNothing: true, answer: held(BARE, 5) },
    ] },
    // A run of four hand-offs, each with words of the node.
    { ...base(T.run, 'The pond pump parts', 'working', at(8), RUN[3]!.words, { tasks: [pump] }), messages: RUN.map((r, i) => (
      { id: r.id, at: at(9 - i * 0.1), text: r.text, via: 'chat', readsNothing: true, answer: held(r.words, 8 - i * 0.1, { handedTo: [pump] }) })) },
    // A holding reply he read (he answered on the card after it), its result not in, beside the node's
    // newer update he has not read.
    { ...base(T.mixed, 'The compost bins', 'answered', at(4), FOLLOW), messages: [
      { id: M.x1, at: at(50), text: 'Which bin is full?', via: 'chat', readsNothing: true, answer: held(LONG, 49), readAt: at(49) },
    ] },
    // A holding reply he read, its result not in (behind Earlier), and a newer real answer he has not read.
    { ...base(T.pair, 'The rhubarb crowns', 'answered', at(3), PAIR), messages: [
      { id: M.y1, at: at(30), text: 'Can the rhubarb crowns be split now?', via: 'chat', readsNothing: true, answer: held(LONG, 29), readAt: at(29) },
      { id: M.y2, at: at(4), text: 'And where do the new crowns go?', via: 'chat', readsNothing: true, answer: { text: PAIR, at: at(3), part: true } },
    ] },
    // A reply that ended "still working" with real words, and a later message of his on the card, long
    // after it: only his own act on that box reads the words (thread-answer-facts.ts heldForHisAct).
    { ...base(T.canes, 'The raspberry canes', 'working', at(13), CANES), messages: [
      { id: M.c1, at: at(14), text: 'Which raspberry canes do I cut?', via: 'chat', readsNothing: true, answer: held(CANES, 13) },
      { id: M.c2, at: at(2), text: 'And when do the strawberries go in?', via: 'chat' },
    ] },
    // His message with no reply for two hours: overdue, nothing of the node's on it.
    { id: T.overdue, title: `The bulbs ${STAMP}`, titled: true, state: 'new', createdAt: at(110), updatedAt: at(110), messages: [
      { id: M.o1, at: at(110), text: 'When do the bulbs go in?', via: 'chat', readsNothing: true },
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
/** The card's one field after its last box (thread-card-field.tsx); `data-files-under` names the box a send files under now. */
const cardFieldOf = (card: Locator) => card.locator('.org-thread-follow.is-card-field')
const footOf = (box: Locator) => box.locator('.org-thread-entry-meta .org-thread-entry-by')
/**
 * Where a box with holding words stands: its status word, and its foot the time alone. Since 2026-12-24 (7a752d20ff,
 * boxFootOf `word`) "Still working" is no longer beside the word: "Need you to read" next to it said two things.
 */
async function boxSays(box: Locator, word: 'Needs you' | 'Acknowledged'): Promise<void> {
  const said = box.getByTestId('org-conversation-status')
  await expect(said).toHaveText(word, { timeout: 15_000 })
  await expect(footOf(box)).toHaveText(/^[^\u00b7]*\d:\d{2} [AP]M$/)
}
type Look = { width: number; theme: 'light' | 'dark' }
const LOOKS: Look[] = [{ width: 1440, theme: 'light' }, { width: 1440, theme: 'dark' }, { width: 800, theme: 'light' }]

/** The lead's Threads on the Org page, the flags pinned (`off`: pinned off; `more`: beside ON). */
async function openOrg(page: Page, look: Look, off: string[] = [], more: string[] = []): Promise<Locator> {
  // Tall enough that the run of four boxes is drawn whole in its still.
  await page.setViewportSize({ width: look.width, height: 1400 })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: look.theme })
  await page.addInitScript((theme) => { try { localStorage.setItem('open-walnut-theme', theme) } catch { /* storage blocked */ } }, look.theme)
  await pinPageFlags(page, [...ON, ...more], off)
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

/**
 * A card in the results group or Needs you, drawn open by default (threads_holding_ack in force,
 * thread-fold-default.ts OPEN_GROUPS): no folded row, its boxes and their Acknowledge in view without a
 * click. The same card's locator.
 */
async function openByDefault(card: Locator): Promise<Locator> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).not.toHaveAttribute('data-user-folded', 'true')
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible({ timeout: 15_000 })
  return card
}

async function still(target: Locator, name: string): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  await target.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
}

/** The stay ends at his Clear all: with that key on (every_experiment here) no clock takes a greyed card away (useAckStay.tsx). */
async function endStay(page: Page): Promise<void> {
  await page.getByTestId('thread-ack-stay-clear').first().click()
}

type Stored = { state: string; closed?: unknown; messages: Array<{ id: string; text?: string; readAt?: string; re?: string; answer?: { text: string; at: string; interim?: boolean } }> }
async function stored(request: Parameters<typeof send>[0], id: string): Promise<Stored> {
  const list = (await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Array<Stored & { id: string }> }
  return list.threads.find((t) => t.id === id)!
}

test('switch off: today\'s card, "No answer yet" and no Acknowledge', async ({ context }) => {
  for (const look of LOOKS) {
    const page = await context.newPage()
    // threads_ack_every_card (on under every_experiment) gives every box with words for him an Acknowledge of
    // its own, whatever this switch says: off too, so this test reads what threads_holding_ack alone turns off.
    const rail = await openOrg(page, look, ['threads_holding_ack', 'threads_ack_every_card'])
    const card = await whole(cardIn(rail, T.shared))
    const box = boxOf(card, M.s1)
    await expect(footOf(box)).toContainText('No answer yet')
    await expect(box.getByTestId('org-thread-entry-ack')).toHaveCount(0)
    const tag = `${look.width}-${look.theme}`
    await still(card, `before-shared-${tag}`)
    // The hand-off and the follow-up: wherever today's groups draw them, with no Acknowledge on their box.
    for (const [id, name] of [[T.handed, 'handed'], [T.follow, 'follow'], [T.bare, 'short'], [T.run, 'run'], [T.overdue, 'overdue']] as const) {
      for (const g of ['working', 'waiting']) if (await groupIn(rail, g).count()) await openGroup(rail, g)
      const c = await whole(cardIn(rail, id))
      await expect(boxesOf(c).first()).toBeVisible()
      await expect(c.getByTestId('org-thread-entry-ack')).toHaveCount(0)
      await still(c, `before-${name}-${tag}`)
    }
    await page.close()
  }
})

test('on: each shape with words in the results group with its Acknowledge, never "No answer yet"; the overdue card in Working', async ({ context }) => {
  for (const look of LOOKS) {
    const page = await context.newPage()
    const rail = await openOrg(page, look)
    const read = groupIn(rail, 'needs')
    await expect(cardIn(read, T.shared)).toBeVisible({ timeout: 30_000 })
    const tag = `${look.width}-${look.theme}`
    // Two questions, one holding reply: one box, both bubbles, one Acknowledge.
    const shared = await openByDefault(cardIn(read, T.shared))
    await expect(boxesOf(shared)).toHaveCount(1)
    await expect(boxesOf(shared).first().getByTestId('org-thread-bubble')).toHaveCount(2)
    await expect(boxesOf(shared).first().getByTestId('org-thread-entry-ack')).toBeVisible()
    await boxSays(boxesOf(shared).first(), 'Needs you')
    await still(shared, `after-shared-${tag}`)
    // The hand-off with words: its line, the time alone, an Acknowledge.
    const handed = await openByDefault(cardIn(read, T.handed))
    const hb = boxOf(handed, M.h1)
    await expect(hb.getByTestId('org-thread-entry-handed')).toBeVisible()
    await expect(hb.getByTestId('org-thread-entry-ack')).toBeVisible()
    await boxSays(hb, 'Needs you')
    await still(handed, `after-handed-${tag}`)
    // The follow-up with a long reply.
    const follow = await openByDefault(cardIn(read, T.follow))
    await expect(boxOf(follow, M.f1).getByTestId('org-thread-entry-ack')).toBeVisible()
    await boxSays(boxOf(follow, M.f1), 'Needs you')
    await still(follow, `after-follow-${tag}`)
    // The run of four hand-offs: each its own Acknowledge.
    const run = await openByDefault(cardIn(read, T.run))
    for (const r of RUN) {
      await expect(boxOf(run, r.id).getByTestId('org-thread-entry-ack')).toBeVisible()
      await boxSays(boxOf(run, r.id), 'Needs you')
    }
    await still(run, `after-run-${tag}`)
    // The overdue card: listed where the work stands (Working), never in the results group.
    await expect(cardIn(read, T.overdue)).toHaveCount(0)
    // A short holding line asks nothing of him: listed there too (its card, below: "words that only tell").
    await expect(cardIn(read, T.bare)).toHaveCount(0)
    await openGroup(rail, 'working')
    const overdue = await whole(cardIn(groupIn(rail, 'working'), T.overdue))
    await expect(overdue.getByTestId('org-thread-entry-ack')).toHaveCount(0)
    await expect(footOf(boxOf(overdue, M.o1))).toContainText('No answer yet')
    // His reply field is its button: the card's one field, a send from it filed under that box.
    await expect(cardFieldOf(overdue).getByTestId('org-thread-follow-input')).toBeVisible()
    await expect(cardFieldOf(overdue)).toHaveAttribute('data-files-under', M.o1)
    await still(overdue, `after-overdue-${tag}`)
    await page.close()
  }
})

/** A card whose words only tell how the work goes (core/org/reply-said.ts): in `group`, his message one folded line (handled), the words behind it, and nothing in the card asks him anything. */
async function asksNothing(root: Locator, id: string, words: string, group: 'working' | 'waiting', name: string): Promise<void> {
  await openGroup(root, group)
  const c = await whole(cardIn(groupIn(root, group), id))
  const line = c.getByTestId('org-thread-box-line')
  await expect(line).toHaveCount(1)
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await line.click()
  await expect(c.getByTestId('org-thread-boxes')).toContainText(words)
  await expect(c.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await expect(c.getByTestId('org-thread-state').first()).toHaveText(group === 'working' ? 'WIP' : 'Snoozed')
  await expect(c.getByTestId('org-conversation-status').filter({ hasText: 'Needs you' })).toHaveCount(0)
  await still(c, name)
}

test('words that only tell how the work goes: a short holding line is in Working, asking nothing of him', async ({ context }) => {
  for (const look of LOOKS) {
    const page = await context.newPage()
    const rail = await openOrg(page, look, [], HIS)
    await expect(cardIn(groupIn(rail, 'needs'), T.follow)).toBeVisible({ timeout: 30_000 })
    await expect(cardIn(groupIn(rail, 'needs'), T.bare)).toHaveCount(0)
    await asksNothing(rail, T.bare, BARE, 'working', `after-short-${look.width}-${look.theme}`)
    await page.close()
  }
})

test('a cold load knows the kept moment: with the config held back two seconds, no results card is folded and no holding box lacks its Acknowledge in any frame', async ({ context }) => {
  const page = await context.newPage()
  // A person's window (the tab's test-run label turned off, web/src/api/test-run.ts): a test-run window
  // keeps nothing in localStorage, so it never has a last visit. This fixture server is no one's own.
  await page.addInitScript(() => { try { sessionStorage.setItem('walnut-test-run', '0') } catch { /* storage blocked */ } })
  const rail = await openOrg(page, LOOKS[0]!)
  await openByDefault(cardIn(groupIn(rail, 'needs'), T.follow))
  // The visit kept the moment with the switches (web/src/hooks/useExperimental.ts, one entry).
  const entry = await page.evaluate(() => JSON.parse(localStorage.getItem('walnut:experimental-flags') ?? '{}') as { threads_holding_ack?: boolean; experimental_on?: Record<string, string> })
  expect(entry.experimental_on?.threads_holding_ack).toBeTruthy()
  // Every frame of the next load is checked: each watched card, once drawn, is in the results group,
  // not folded, and its open boxes carry an Acknowledge.
  const watched = [T.follow, T.shared, T.handed, T.run]
  await page.addInitScript((ids) => {
    const w = window as unknown as { __r6: { frames: number; drawn: number; bad: string[] } }
    w.__r6 = { frames: 0, drawn: 0, bad: [] }
    const look = () => {
      w.__r6.frames++
      for (const id of ids) {
        const card = document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
        if (!card) continue
        w.__r6.drawn++
        if (card.getAttribute('data-group') !== 'read') w.__r6.bad.push(`${id}: in ${card.getAttribute('data-group')}`)
        if (card.getAttribute('data-user-folded') === 'true') w.__r6.bad.push(`${id}: folded`)
        const boxes = card.querySelectorAll('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
        if (boxes.length && !card.querySelector('[data-testid="org-thread-boxes"] [data-testid="org-thread-entry-ack"]')) w.__r6.bad.push(`${id}: no Acknowledge`)
        for (const b of boxes) if (/No answer yet/.test(b.textContent ?? '')) w.__r6.bad.push(`${id}: a box reads No answer yet`)
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, watched)
  // The config's answer held back two seconds, and until the list is checked.
  let held = true
  let answeredAt = 0
  await page.route(/\/api\/config(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const until = Date.now() + 2_000
    while (held || Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    answeredAt = Date.now()
    await route.fallback().catch(() => {})
  })
  await page.reload()
  const r = page.locator(RAIL)
  let shownAt = 0
  try {
    await expect(cardIn(r, T.follow)).toBeVisible({ timeout: 30_000 })
    shownAt = Date.now()
    await expect(cardIn(r, T.follow).getByTestId('org-thread-entry-ack')).toBeVisible()
  } finally { held = false }
  // The list was drawn while the config was still held back: the kept moment drew it.
  expect(answeredAt === 0 || shownAt < answeredAt).toBe(true)
  await expect.poll(() => answeredAt, { timeout: 15_000 }).toBeGreaterThan(0)
  // A second after the answer, still the same: nothing folded or lost its button at any frame.
  await page.waitForFunction((n) => (window as unknown as { __r6: { frames: number } }).__r6.frames > n, (await page.evaluate(() => (window as unknown as { __r6: { frames: number } }).__r6.frames)) + 30)
  const seen = await page.evaluate(() => (window as unknown as { __r6: { frames: number; drawn: number; bad: string[] } }).__r6)
  test.info().annotations.push({ type: 'frames', description: `${seen.frames} frames, ${seen.drawn} card draws checked, the list drawn ${answeredAt - shownAt} ms before the config answered` })
  expect(seen.drawn).toBeGreaterThan(0)
  expect([...new Set(seen.bad)]).toEqual([])
  await still(await openByDefault(cardIn(groupIn(r, 'needs'), T.follow)), 'cold-load-held-config-1440-light')
  await page.close()
})

test('his own fold of a card in the results group is kept over a reload; Show opens it again', async ({ context }) => {
  const page = await context.newPage()
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await openByDefault(cardIn(groupIn(rail, 'needs'), T.follow))
  await card.getByTestId('org-thread-close').click()
  const folded = cardIn(groupIn(rail, 'needs'), T.follow)
  await expect(folded).toHaveAttribute('data-user-folded', 'true')
  await expect(folded).not.toHaveAttribute('data-fold-default', 'true')
  await page.close()
  // The page loaded again in the same browser: his fold is kept.
  const again = await context.newPage()
  const r = await openOrg(again, LOOKS[0]!)
  const kept = cardIn(groupIn(r, 'needs'), T.follow)
  await expect(kept).toHaveAttribute('data-user-folded', 'true', { timeout: 30_000 })
  await still(kept, 'his-fold-kept-1440-light')
  await kept.getByTestId('org-thread-show').click()
  await openByDefault(cardIn(groupIn(r, 'needs'), T.follow))
  await again.close()
})

test('a reply that ended "still working" with real words keeps its Acknowledge past the reading time and his later message; his press greys it and it leaves', async ({ page, request }) => {
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await openByDefault(cardIn(groupIn(rail, 'needs'), T.canes))
  const box = boxOf(card, M.c1)
  await expect(box).toContainText('autumn kind')
  await expect(box.getByTestId('org-thread-entry-ack')).toBeVisible()
  await boxSays(box, 'Needs you')
  // His later message on the card came long after the words: it reads nothing of them.
  expect((await stored(request, T.canes)).messages[0]!.readAt).toBeUndefined()
  // In front of him for longer than reading them takes (thread-view.ts readMsFor): no seen write.
  await expect(box).not.toHaveAttribute('data-seen-pending', '')
  await page.waitForTimeout(Math.ceil((CANES.length / 25) * 1000) + 1000)
  await expect(box.getByTestId('org-thread-entry-ack')).toBeVisible()
  expect((await stored(request, T.canes)).messages[0]!.readAt).toBeUndefined()
  const written = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(T.canes), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  expect((await written).status()).toBe(200)
  await expect(card.locator('[data-testid="thread-ack-stay-label"]').first()).toHaveText('Acknowledged')
  const s = await stored(request, T.canes)
  expect(s.messages[0]!.readAt).toBe(s.messages[0]!.answer?.at)
  expect(s.closed).toBeFalsy()
  await endStay(page)
  await expect(cardIn(groupIn(rail, 'needs'), T.canes).locator(`[data-entry="${M.c1}"] [data-testid="org-thread-entry-ack"]`)).toHaveCount(0, { timeout: 15_000 })
})

test('his Acknowledge greys the box, then the card waits, not closed; the final answer brings it back with an Acknowledge', async ({ page, context, request }) => {
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await whole(cardIn(groupIn(rail, 'needs'), T.shared))
  const box = boxesOf(card).first()
  const written = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(T.shared), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  expect((await written).status()).toBe(200)
  // Its only box: the card greys whole in place, "Acknowledged", the box as at his press till the stay ends.
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText('Acknowledged')
  await boxSays(box, 'Needs you')
  await still(card, 'ack-greyed-1440-light')
  const s = await stored(request, T.shared)
  expect(s.closed).toBeFalsy()
  // Holding words that say something answer him once he read them, so nothing here is owed and the card waits; words that only tell how
  // it goes leave it working (a8cbb33421, 2026-12-26; tests/core/org/holding-ack.test.ts has both).
  expect(s.state).toBe('pending')
  expect(s.messages.map((m) => !!m.readAt)).toEqual([true, true])
  await endStay(page)
  await expect(cardIn(groupIn(rail, 'needs'), T.shared)).toHaveCount(0, { timeout: 15_000 })
  await openGroup(rail, 'waiting')
  const waits = await whole(cardIn(groupIn(rail, 'waiting'), T.shared))
  await expect(waits.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  // Since 2026-12-23 (30444edf34, thread-status5.ts) what he read says Acknowledged; a thread that waits says Snoozed at its head (STATUS5_WORDS).
  await boxSays(boxesOf(waits).first(), 'Acknowledged')
  await expect(waits.getByTestId('org-thread-state').first()).toHaveText('Snoozed')
  for (const look of LOOKS) {
    const p = await context.newPage()
    const r = await openOrg(p, look)
    await openGroup(r, 'waiting')
    await still(await whole(cardIn(groupIn(r, 'waiting'), T.shared)), `after-ack-${look.width}-${look.theme}`)
    await p.close()
  }
  // The final answer, the node's own write: it fills the held answers.
  const res = await request.patch(`/api/v1/tasks/${lead.task}/threads/${T.shared}`, { data: { state: 'answered', reply: RESULT }, headers: { 'x-walnut-caller-sid': lead.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect.poll(async () => (await stored(request, T.shared)).messages[0]?.answer?.text).toBe(RESULT)
  const fresh = await context.newPage()
  const again = await openOrg(fresh, LOOKS[0]!)
  const back = await whole(cardIn(groupIn(again, 'needs'), T.shared))
  await expect(boxesOf(back).first().getByTestId('org-thread-entry-ack')).toBeVisible()
  await boxSays(boxesOf(back).first(), 'Needs you')
  await still(back, 'final-answer-1440-light')
})

test('a follow-up filed under the hand-off\'s box reads its words; the box keeps its line with no Acknowledge', async ({ page, context, request }) => {
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await whole(cardIn(groupIn(rail, 'needs'), T.handed))
  // Typed in the card's one field, which files under the hand-off's box, its newest.
  await expect(cardFieldOf(card)).toHaveAttribute('data-files-under', M.h1)
  await cardFieldOf(card).getByTestId('org-thread-follow-input').click()
  await page.keyboard.type('Can it run at night until then?')
  await page.keyboard.press('Enter')
  // The test server's session answers at once, so the news on the card may end the box's grey
  // before it can be read here. What counts: his message is filed with that box, and the words are
  // read (filed under their box: what the box's Acknowledge reads, thread-box-follow-up.ts), the question kept.
  await expect.poll(async () => (await stored(request, T.handed)).messages.find((m) => m.text === 'Can it run at night until then?')?.re ?? '', { timeout: 30_000 }).toBe(M.h1)
  const s = await stored(request, T.handed)
  expect(s.closed).toBeFalsy()
  const h = s.messages.find((m) => m.id === M.h1)!
  expect(h.readAt).toBe(h.answer?.at)
  const p = await context.newPage()
  const r = await openOrg(p, LOOKS[0]!)
  for (const g of ['needs', 'working', 'waiting']) if (await groupIn(r, g).count()) await openGroup(r, g)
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
  const shortId = 'th-00000000c808'
  const handId = 'th-00000000c809'
  const words = (text: string, extra: object = {}) => ({ text, at: at(10), part: true, interim: true, ...extra })
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: [{
    id, title: `The far bed ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(10), reply: FOLLOW, replyAt: at(10),
    messages: [
      { id: 'tm-00000000c8e0', at: at(40), text: 'Do we have a hose?', via: 'chat', readsNothing: true, answer: { text: 'Yes, a twelve metre one in the shed.', at: at(39), part: true }, readAt: at(38) },
      { id: 'tm-00000000c8e1', at: at(11), text: 'Is it long enough for the far bed?', via: 'follow-up', answer: words(FOLLOW) },
    ],
  }, {
    id: shortId, title: `The rain barrel ${STAMP}`, titled: true, state: 'working', createdAt: at(30), updatedAt: at(10), reply: BARE, replyAt: at(10),
    messages: [{ id: 'tm-00000000c8h1', at: at(12), text: 'Is the rain barrel full?', via: 'chat', readsNothing: true, answer: words(BARE) }],
  }, {
    id: handId, title: `The pump timer ${STAMP}`, titled: true, state: 'working', createdAt: at(30), updatedAt: at(10), reply: 'Handed to the pump task.', replyAt: at(10), tasks: [pump],
    messages: [{ id: 'tm-00000000c8i1', at: at(12), text: 'Can the pump run at night?', via: 'chat', readsNothing: true, answer: words('Handed to the pump task.', { handedTo: [pump] }) }],
  }] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Opened the way he does at the window's width: at 800 the tool row has no room for Threads,
  // which waits in its "..." menu (useSessionHeaderFit.ts: Threads leaves after Terminal and
  // Board, before Files, and Minimize stays on the row since 2026-12-16); at 1440 it is on the row.
  const openPane = async (p: Page, more: string[] = []): Promise<Locator> => {
    await isolateUiPrefs(p)
    await pinPageFlags(p, [...ON, ...more])
    await seedColumns(p, [sid])
    await loadHome(p)
    const panel = p.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toHaveCount(1, { timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await pressHeaderTool(p, panel, 'threads')
    const pane = panel.getByTestId('session-threads-pane')
    await expect(pane).toBeVisible()
    await expect(cardIn(pane, id)).toBeVisible({ timeout: 30_000 })
    return pane
  }
  // At 800 first, then at 1440 where he presses.
  const narrow = await page.context().newPage()
  await narrow.setViewportSize({ width: 800, height: 900 })
  const small = await openPane(narrow)
  const followed = await openByDefault(cardIn(small, id))
  await expect(boxOf(followed, 'tm-00000000c8e1').getByTestId('org-thread-entry-ack')).toBeVisible()
  await boxSays(boxOf(followed, 'tm-00000000c8e1'), 'Needs you')
  await still(followed, 'pane-follow-800-light')
  await narrow.close()
  await page.setViewportSize({ width: 1440, height: 900 })
  const pane = await openPane(page)
  await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('session-threads-chip')).toBeVisible()
  // The two whose words only tell how the work goes: with the node, and with the task it handed his question to.
  for (const width of [800, 1440]) {
    const p = await page.context().newPage()
    await p.setViewportSize({ width, height: 900 })
    const his = await openPane(p, HIS)
    await asksNothing(his, shortId, BARE, 'working', `pane-short-${width}-light`)
    await asksNothing(his, handId, 'Handed to the pump task.', 'waiting', `pane-handed-${width}-light`)
    await p.close()
  }
  const card = await openByDefault(cardIn(pane, id))
  const box = boxOf(card, 'tm-00000000c8e1')
  await boxSays(box, 'Needs you')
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

test('a box he read that still waits is behind "Earlier", every open box has a button; its result brings it back open and unread', async ({ context, request }) => {
  const page = await context.newPage()
  const rail = await openOrg(page, LOOKS[0]!)
  const card = await openByDefault(cardIn(groupIn(rail, 'needs'), T.mixed))
  await expect(boxOf(card, 'description').getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(boxOf(card, M.x1)).toHaveCount(0)
  await expect(card.getByTestId('org-thread-history')).toHaveAttribute('aria-label', /^Load earlier, 1 entry/)
  const open = boxesOf(card)
  for (let i = 0; i < await open.count(); i++) await expect(open.nth(i).getByTestId('org-thread-entry-ack')).toBeVisible()
  await still(card, 'read-hold-behind-earlier-1440-light')
  // The node's final answer fills the held answer: the read box is open and unread again.
  const res = await request.patch(`/api/v1/tasks/${lead.task}/threads/${T.mixed}`, { data: { state: 'answered', reply: RESULT }, headers: { 'x-walnut-caller-sid': lead.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect.poll(async () => (await stored(request, T.mixed)).messages[0]?.answer?.interim ?? false).toBe(false)
  await expect(boxOf(card, M.x1).getByTestId('org-thread-entry-ack')).toBeVisible({ timeout: 30_000 })
  await still(card, 'read-hold-result-back-1440-light')
  await page.close()
})

test('his own fold of a results card opens again when a new answer arrives after it, with its Acknowledge; the rows above keep their place', async ({ context, request }) => {
  const page = await context.newPage()
  const rail = await openOrg(page, LOOKS[0]!)
  const read = groupIn(rail, 'needs')
  const card = await openByDefault(cardIn(read, T.follow))
  await card.getByTestId('org-thread-close').click()
  await expect(cardIn(read, T.follow)).toHaveAttribute('data-user-folded', 'true')
  // The rows above it, and where each is drawn.
  const above = async () => page.evaluate((id) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"]:not([data-copy])'))
    const i = rows.findIndex((r) => r.dataset.threadId === id)
    return rows.slice(0, Math.max(0, i)).map((r) => `${r.dataset.threadId}@${Math.round(r.getBoundingClientRect().top)}`)
  }, T.follow)
  const before = await above()
  expect(before.length).toBeGreaterThan(0)
  // A new answer arrives: the node's final answer on his follow-up.
  const res = await request.patch(`/api/v1/tasks/${lead.task}/threads/${T.follow}`, { data: { state: 'answered', reply: RESULT }, headers: { 'x-walnut-caller-sid': lead.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  const opened = cardIn(read, T.follow)
  await expect(opened).not.toHaveAttribute('data-user-folded', 'true', { timeout: 30_000 })
  await expect(boxOf(opened, M.f1).getByTestId('org-thread-entry-ack')).toBeVisible()
  expect(await above()).toEqual(before)
  await still(opened, 'fold-opened-by-news-1440-light')
  await page.close()
})

test('a read holding box behind Earlier beside an unread answer: drawn once, the compact line as before, and his last press moves nothing until the stay ends', async ({ context, request }) => {
  // b. The card above the lead's chat (compact): its line is the same with the switch on as off.
  const lineOf = async (off: string[]): Promise<string | null> => {
    const p = await context.newPage()
    await p.setViewportSize({ width: 1440, height: 1000 })
    await isolateUiPrefs(p)
    await pinPageFlags(p, ON, off)
    await seedColumns(p, [lead.sid])
    await loadHome(p)
    const panel = p.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
    await expect(panel).toBeVisible({ timeout: 30_000 })
    const chip = panel.getByTestId('session-threads-chip')
    if (await chip.isVisible().catch(() => false) && (await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
    const top = panel.getByTestId('top-thread')
    await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
    for (let i = 0; i < 20 && (await top.getAttribute('data-thread-id')) !== T.pair; i++) await top.getByTestId('top-thread-next').click()
    await expect(top).toHaveAttribute('data-thread-id', T.pair)
    const card = top.getByTestId('org-thread')
    await expect(boxesOf(card).first()).toBeVisible({ timeout: 15_000 })
    const line = card.getByTestId('org-thread-earlier-answers')
    const text = (await line.count()) ? await line.textContent() : null
    if (!off.length) await top.screenshot({ path: `${STILLS}/pair-compact-1440-light.png` })
    await p.close()
    return text
  }
  const threadsOnly = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.threads_only
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  try {
    const off = await lineOf(['threads_holding_ack'])
    expect(off, 'the compact card counts the other box').toBe('1 earlier answer')
    expect(await lineOf([])).toBe(off)
  } finally { await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: !!threadsOnly }) }

  let page = await context.newPage()
  let rail = await openOrg(page, LOOKS[0]!)
  let card = await openByDefault(cardIn(groupIn(rail, 'needs'), T.pair))
  await expect(boxOf(card, M.y2).getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(boxOf(card, M.y1)).toHaveCount(0)
  // a. His message is drawn once, Earlier folded or open.
  const asked = 'Can the rhubarb crowns be split now?'
  const copies = () => card.locator('.org-thread-entry-q, [data-testid="org-thread-bubble"], .org-thread-bubble').filter({ hasText: asked }).count()
  const words = async () => ((await card.textContent()) ?? '').split(asked).length - 1
  expect(await words(), 'folded: behind Earlier, not drawn').toBe(0)
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-earlier-boxes')).toBeVisible()
  expect(await words(), 'Earlier open: his message once').toBe(1)
  expect(await copies()).toBeLessThanOrEqual(1)
  // The formal card's Load earlier is a fold of one look (thread-card-boxes.tsx): the list opened
  // again draws Earlier folded, so his press below starts from the folded card.
  await page.close()
  page = await context.newPage()
  rail = await openOrg(page, LOOKS[0]!)
  card = await openByDefault(cardIn(groupIn(rail, 'needs'), T.pair))
  await expect(boxOf(card, M.y2).getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(card.getByTestId('org-thread-earlier-boxes')).toHaveCount(0)
  expect(await words(), 'opened again: behind Earlier, not drawn').toBe(0)
  await still(card, 'pair-before-press-1440-light')

  // c. From the frame before his press to the end of the stay: the card's height and the next row's top, every frame.
  await page.evaluate((id) => {
    const w = window as unknown as { __p3: { on: boolean; frames: number; dh: number; shift: number; h0: number; t0: number } }
    const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid="org-thread"]:not([data-copy]), [data-testid="org-rail"] [data-testid="org-thread-group-head"]'))
    const measure = () => {
      const all = rows()
      const i = all.findIndex((r) => r.dataset.threadId === id)
      const c = all[i]
      const n = all[i + 1]
      return c && n ? { h: c.getBoundingClientRect().height, t: n.getBoundingClientRect().top } : null
    }
    const first = measure()!
    w.__p3 = { on: true, frames: 0, dh: 0, shift: 0, h0: first.h, t0: first.t }
    const tick = () => {
      if (!w.__p3.on) return
      const m = measure()
      if (m) { w.__p3.dh = Math.max(w.__p3.dh, Math.abs(m.h - w.__p3.h0)); w.__p3.shift = Math.max(w.__p3.shift, Math.abs(m.t - w.__p3.t0)) } else w.__p3.dh = Infinity
      w.__p3.frames++
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, T.pair)
  const written = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(T.pair), { timeout: 30_000 })
  await boxOf(card, M.y2).getByTestId('org-thread-entry-ack').click()
  const res = await written
  expect(res.status(), `${res.request().postData()} -> ${await res.text()}`).toBe(200)
  await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText('Acknowledged')
  await expect.poll(async () => (await stored(request, T.pair)).messages.find((m) => m.id === M.y2)?.readAt ?? '', { timeout: 15_000 }).not.toBe('')
  // The list has heard his write by now; a few more seconds of frames.
  await page.waitForTimeout(2_500)
  await expect(boxOf(card, M.y1), 'the read box stays behind Earlier through the stay').toHaveCount(0)
  await still(card, 'pair-greyed-1440-light')
  const got = await page.evaluate(() => { const w = window as unknown as { __p3: { on: boolean; frames: number; dh: number; shift: number } }; w.__p3.on = false; return w.__p3 })
  expect(got.frames).toBeGreaterThan(30)
  expect(got.dh, 'the card kept its height in every frame').toBeLessThanOrEqual(1)
  expect(got.shift, 'the next row kept its place in every frame').toBeLessThanOrEqual(1)
  // The stay ends: drawn again where it now is, nothing unread on it, the read box is open again.
  await endStay(page)
  await expect(cardIn(groupIn(rail, 'needs'), T.pair)).toHaveCount(0, { timeout: 15_000 })
  for (const g of ['working', 'waiting', 'known', 'finished', 'done']) if (await groupIn(rail, g).count()) await openGroup(rail, g)
  const after = await whole(cardIn(rail, T.pair))
  await expect(boxOf(after, M.y1)).toHaveCount(1)
  await still(after, 'pair-after-stay-1440-light')
  console.log(`P3c frames=${got.frames} dh=${got.dh} shift=${got.shift}`)
  await page.close()
})
