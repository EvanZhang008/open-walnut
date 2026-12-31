/**
 * The four words of a thread's status (src/core/org/status-words.ts): Needs you,
 * WIP, Snoozed and Done, on the cards and on the heads of the groups they stand under, at 1440 in the light theme.
 * A thread to decide on and a thread to read share one word and one red dot; the buttons say which it is. Real server,
 * invented orchard threads, the switches as production has them. Still: test-results/status-words/list-1440.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { STATUS5_WORDS } from '../../../src/core/org/status-words'
import { THREAD_GROUP_LABELS } from '../../../src/core/org/thread-groups'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { choiceOptions } from '../../helpers/choice-card'
import { framesDrawn } from './thread-close-motion-helpers'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'

/** The Acknowledge of each message in `el`; a question has one of its own (org-thread-decision-ack). */
const newsKeys = (el: Locator): Locator => el.locator('button:not([data-testid="org-thread-decision-ack"])').filter({ hasText: /^Acknowledge$/ })

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.STATUS_WORDS_STILLS ?? 'test-results/status-words'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group']
const SERVER_ON = { letters_as_threads: true, threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true, threads_done_group: true, threads_node_closes_finished: true }

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
let sid = ''
let releaseServer: RestoreServerFlags | undefined

const ID = { decide: 'th-0000000f0010', read: 'th-0000000f0020', wip: 'th-0000000f0030', wait: 'th-0000000f0040', done: 'th-0000000f0050' } as const
type Card = keyof typeof ID
/** A thread of one question of his; `kind`: what the agent wrote under it, `acted`: he acknowledged it. */
function card(which: Card, title: string, minAgo: number, ask: string, say: { kind: 'working' | 'answer' | 'ask'; text: string; acted?: true }, more: Record<string, unknown>) {
  const n = ID[which].slice(-4), when = at(minAgo - 3)
  const acted = say.acted ? { acted: { how: 'ack', at: at(minAgo - 5) } } : {}
  return {
    id: ID[which], title: `${title} ${STAMP}`, titled: true, createdAt: at(minAgo), updatedAt: when, ...more,
    messages: [{
      id: `tm-0000000f${n}`, at: at(minAgo), text: ask, asks: ask, via: 'chat', req: Number(n), round: 'A', readsNothing: true, ...(say.acted ? { readAt: at(minAgo - 5) } : {}),
      ...(say.kind === 'ask' ? {} : { answer: { text: say.text, at: when, part: true, ...(say.kind === 'working' ? { interim: true } : {}) } }),
      replies: [{ name: 'A1', id: `rp-0000000f${n}`, at: when, filedAt: when, kind: say.kind, text: say.text, from: say.kind === 'ask' ? 'ask' : 'answer', placed: true, ...(say.kind === 'ask' ? { ask: more.ask, options: (more.options as Array<{ label: string }>).map((o) => o.label), askId: more.askId } : {}), ...acted }],
    }],
  }
}
/** Unread words that an old read mark or the thread's state says are read: only the user's own act marks them read, so a head never says another word than its group. `told`: words that only tell ask nothing. */
const UNREAD = { way: 'th-0000000f0110', news: 'th-0000000f0060', later: 'th-0000000f0070', told: 'th-0000000f0080', both: 'th-0000000f0090', pick: 'th-0000000f0100' } as const
function unread(which: keyof typeof UNREAD, title: string, minAgo: number, says: Array<{ kind: 'told' | 'update' | 'answer'; text: string; acted?: true }>, more: Record<string, unknown>) {
  const n = UNREAD[which].slice(-4)
  const replies = says.map((r, i) => {
    const when = at(minAgo - 3 - i * 2)
    return { name: `A${i + 1}`, id: `rp-0000000f${n.slice(0, 3)}${i + 1}`, at: when, filedAt: when, ...(r.kind === 'told' ? { kind: 'update', told: true } : { kind: r.kind }), text: r.text, from: r.kind === 'answer' ? 'answer' : 'summary', placed: true,
      ...(r.acted ? { acted: { how: 'ack', at: at(minAgo - 4 - i * 2) } } : r.kind === 'told' ? { acted: { how: 'told', at: when } } : {}) }
  })
  const answer = replies.find((r) => r.from === 'answer'), last = replies[replies.length - 1]!
  return { id: UNREAD[which], title: `${title} ${STAMP}`, titled: true, createdAt: at(minAgo), updatedAt: last.at, reply: last.text, replyAt: last.at, latest: last.text, ...more,
    messages: [{ id: `tm-0000000f${n}`, at: at(minAgo), text: title, asks: title, via: 'chat', req: Number(n), round: 'A', readsNothing: true, replies, ...(answer ? { readAt: at(1), answer: { text: answer.text, at: answer.at, part: true } } : {}) }] }
}
/** A decision he is asked, with news beside it he has not read. */
function asksBeside(which: 'both' | 'pick', title: string, news: string, question: string, labels: [string, string]) {
  const askId = `ak-${UNREAD[which].slice(-10)}`, n = UNREAD[which].slice(-4, -1)
  const t = unread(which, title, 22, [{ kind: 'update', text: news }], { state: 'needs', ask: question, askId, needsAt: at(15), options: choiceOptions(...labels), latest: 'Two to pick from' })
  const asks = { name: 'A2', id: `rp-0000000f${n}2`, at: at(15), filedAt: at(15), kind: 'ask', text: 'Both stand in pots at the nursery.', from: 'ask', placed: true, ask: question, askId, options: labels }
  return { ...t, messages: t.messages.map((m) => ({ ...m, replies: [...m.replies, asks] })) }
}
/** A decision under his question, with an answer he read and an update he has not said on the way to it: its box holds his message. */
function asksOnTheWay() {
  const words = 'Send it today, I suggest yes. After noon it ships on Monday.', question = 'Does the seed order go today?', labels = ['Send it today', 'Wait until Monday'], askId = 'ak-0000000f0110'
  const t = unread('way', 'Put the small seed orders together', 35, [{ kind: 'answer', text: 'Six orders became two.', acted: true }, { kind: 'update', text: 'The first order is written.' }],
    { state: 'needs', ask: question, askId, needsAt: at(18), options: choiceOptions(labels[0]!, labels[1]!), reply: words, replyAt: at(18), latest: 'The order is ready' })
  const asks = { name: 'A3', id: 'rp-0000000f0113', at: at(18), filedAt: at(18), kind: 'ask', text: words, from: 'ask', placed: true, ask: question, askId, options: labels }
  return { ...t, messages: t.messages.map((m) => ({ ...m, answer: { text: words, at: at(18), part: true }, replies: [...m.replies, asks] })) }
}
const threads = () => [
  asksOnTheWay(),
  asksBeside('both', 'Plant the hedge', 'The trench along the lane is ready.', 'Which hedge do we plant?', ['Hornbeam', 'Holly']),
  asksBeside('pick', 'Shade for the ferns', 'The old net has a tear at one end.', 'Which shade do we put up?', ['A new net', 'Willow hurdles']),
  unread('news', 'Dig the new beds', 24, [{ kind: 'told', text: 'On it.' }, { kind: 'update', text: 'The first bed is dug; the clay is deep.' }], { state: 'working' }),
  unread('later', 'Move the beehive', 26, [{ kind: 'answer', text: 'It can move in March.', acted: true }, { kind: 'update', text: 'The keeper says February is safer.' }], { state: 'pending' }),
  unread('told', 'Repair the greenhouse roof', 28, [{ kind: 'answer', text: 'Two panes are cracked.', acted: true }, { kind: 'told', text: 'Both panes are in and the roof holds the rain.' }], { state: 'answered' }),
  card('decide', 'Prune the pear trees', 20, 'When do we prune the pears?', { kind: 'ask', text: 'Both weekends are dry; the first is colder.' },
    { state: 'needs', ask: 'Which weekend do we prune?', askId: 'ak-0000000f01', needsAt: at(17), options: choiceOptions('The first weekend', 'The second weekend'), latest: 'Two dry weekends, one to pick' }),
  card('read', 'Labels for the rows', 30, 'Are the row labels up?', { kind: 'answer', text: 'All twelve are up, on the north side of each post.' }, { state: 'answered', latest: 'All twelve labels are up' }),
  card('wip', 'Fix the orchard gate', 40, 'Can you fix the gate?', { kind: 'working', text: 'On it.' }, { state: 'working', latest: 'The hinge is off' }),
  card('wait', 'Order the ladders', 50, 'Order two ladders', { kind: 'working', text: 'Asked the shop, they answer tomorrow.', acted: true }, { state: 'pending', latest: 'The shop answers tomorrow' }),
  card('done', 'Count the apple crates', 60, 'How many crates are left?', { kind: 'answer', text: 'Forty.', acted: true }, { state: 'answered', latest: 'Forty crates' }),
]

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const project = `Orchard words ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(walnutHome, lead, threads())
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** The groups of the list, each open. */
async function openGroups(view: Locator): Promise<void> {
  await expect(view.getByTestId('org-thread-group-head').first()).toBeVisible({ timeout: 30_000 })
  const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
  for (let n = await shut.count(); n; n = await shut.count()) { await shut.first().click(); await expect(shut).toHaveCount(n - 1) }
}
/** A card folded to its line, open. */
const openCard = async (it: Locator): Promise<void> => { const show = it.getByTestId('org-thread-show'); if (await show.count()) await show.first().click(); await expect(it.getByTestId('org-thread-boxes')).toBeVisible() }
/** The lines of what he is through with in `where`, opened one by one until `words` are there. */
async function openLines(where: Locator, words: string): Promise<void> {
  const shut = where.locator(['org-thread-box-line', 'org-request-read', 'thread-time-line'].map((id) => `[data-testid="${id}"][aria-expanded="false"]`).join(', ')).filter({ visible: true })
  await expect(shut.first(), 'a line holds it').toBeVisible()
  for (let i = 0; i < 4 && await shut.count() && !(await where.getByText(words).count()); i++) { await shut.first().click(); await framesDrawn(where.page(), 10) }
}

test('the four words, on the cards and on the heads of their groups; one red dot for Needs you', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await expect(view.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  const cardOf = (which: Card): Locator => view.locator(`[data-thread-id="${ID[which]}"]:not([data-copy])`).first()
  await openGroups(view)
  const dot = (which: Card) => cardOf(which).getByTestId('org-thread-state').first().locator('> i').evaluate((el) => getComputedStyle(el).backgroundColor)
  for (const which of Object.keys(ID) as Card[]) {
    await expect(cardOf(which).getByTestId('org-thread-state').first(), which).toHaveText(STATUS5_WORDS[which])
    const group = view.locator('[data-testid="org-thread-group"]').filter({ has: page.locator(`[data-thread-id="${ID[which]}"]`) })
    // A thread with nothing left on it for him is closed by Walnut itself (thread-settle.ts): its card says Done, under the head Closed.
    await expect(group.locator('.org-thread-group-label'), `${which}: its group`).toHaveText(which === 'done' ? THREAD_GROUP_LABELS.done : STATUS5_WORDS[which])
  }
  // Words he has not acted on put their card in Needs you, and are in view with a key.
  for (const [which, words] of [['news', 'The first bed is dug'], ['later', 'The keeper says February']] as const) {
    const it = view.locator(`[data-thread-id="${UNREAD[which]}"]:not([data-copy])`).first()
    await expect(it.getByTestId('org-thread-state').first(), which).toHaveText(STATUS5_WORDS.read)
    await expect(view.locator('[data-testid="org-thread-group"]').filter({ has: page.locator(`[data-thread-id="${UNREAD[which]}"]`) }).locator('.org-thread-group-label'), `${which}: its group`).toHaveText(STATUS5_WORDS.read)
    const box = it.getByTestId('org-thread-entry').filter({ hasText: words })
    await expect(box, `${which}: its words`).toBeVisible()
    await expect(box.getByTestId('org-thread-entry-ack'), `${which}: their key`).toBeVisible()
  }
  fs.mkdirSync(STILLS, { recursive: true })
  await view.locator(`[data-thread-id="${UNREAD.later}"]:not([data-copy])`).first().screenshot({ path: `${STILLS}/unread-news-1440.png`, animations: 'disabled' })
  const told = view.locator('[data-testid="org-thread-group"]').filter({ has: page.locator(`[data-thread-id="${UNREAD.told}"]`) })
  await expect(told.locator('.org-thread-group-label'), 'words that only tell: its group').toHaveText(STATUS5_WORDS.done)
  const red = await dot('decide')
  expect(await dot('read'), 'one dot for one word').toBe(red)
  for (const which of ['wip', 'wait', 'done'] as const) expect(await dot(which), which).not.toBe(red)
  await expect(view).not.toContainText(/Need you to|\bWait\b|\bWaiting\b|\bWorking\b/)
  // Folded to their lines, all five stand in one picture.
  for (const which of Object.keys(ID) as Card[]) {
    const close = cardOf(which).getByTestId('org-thread-close')
    if (await close.count()) await close.first().click()
  }
  await view.evaluate((el) => el.scrollTo(0, 0))
  fs.mkdirSync(STILLS, { recursive: true })
  await page.mouse.move(0, 0)
  await view.screenshot({ path: `${STILLS}/list-1440.png`, animations: 'disabled' })
})

test('in Time by conversation, news has its key till he presses it and is a line when he comes back; an option picked reads the news of its Request, and leaves the news of another card his', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const time = async () => { await view.getByTestId('org-threads-view-time').click(); await view.getByTestId('org-threads-time-conversation').click() }
  await expect(view.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  await time()
  const itemOf = (which: keyof typeof UNREAD, words: string) => view.locator(`[data-testid="thread-time-item"][data-thread-id="${UNREAD[which]}"]`).filter({ hasText: words })
  const key = newsKeys
  const dot = (it: Locator) => it.getByTestId('thread-time-unread')
  fs.mkdirSync(STILLS, { recursive: true })

  const picked = itemOf('both', 'Hornbeam'), beside = itemOf('both', 'The trench along the lane')
  await expect(key(beside)).toBeVisible()
  await picked.getByTestId('org-answer-option').first().click()
  await expect(picked).toHaveClass(/is-greyed|is-line/)
  // The news stands in the Request he decided on: his pick is his reply to all of it, so it is greyed where it stands, with no dot and no key.
  await expect(beside).toHaveClass(/is-greyed/)
  await expect(dot(beside)).toHaveCount(0)
  await expect(key(beside)).toHaveCount(0)
  await beside.scrollIntoViewIfNeeded()
  await view.screenshot({ path: `${STILLS}/time-choice-1440.png`, animations: 'disabled' })

  const news = itemOf('news', 'The first bed is dug')
  await news.scrollIntoViewIfNeeded()
  await expect(dot(news)).toBeVisible()
  await expect(key(news)).toBeVisible()
  await key(news).click()
  await expect(key(news)).toHaveCount(0)
  await expect(dot(news)).toHaveCount(0)
  await view.screenshot({ path: `${STILLS}/time-news-1440.png`, animations: 'disabled' })

  // Read again from the server: the news he pressed and the Request he decided on are lines behind "WIP and Done", with all else that asks nothing of him.
  await page.reload()
  await time()
  await expect(view.getByTestId('thread-time-item').first()).toBeVisible({ timeout: 30_000 })
  await expect(beside, 'read with his pick').toHaveCount(0)
  await expect(news, 'folded with the rest').toHaveCount(0)
  await expect(itemOf('news', 'Dig the new beds')).toHaveCount(0)
  const rest = view.getByTestId('thread-time-rest')
  await expect(rest).toHaveText(/WIP and Done/)
  await rest.click()
  for (const [which, name] of [['news', 'Dig the new beds'], ['both', 'Plant the hedge']] as const) await expect(itemOf(which, name).first()).toHaveClass(/is-line/)
})

test('in the List, an option picked under news of its Request he has not read: at once, later and after a reload nothing on the card asks for him, and the news says Replied', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const it = view.locator(`[data-testid="org-thread"][data-thread-id="${UNREAD.pick}"]:not([data-copy])`).first()
  const news = it.getByTestId('org-thread-entry').filter({ hasText: 'The old net has a tear' })
  const head = it.getByTestId('org-thread-state').first()
  const keys = newsKeys(it).filter({ visible: true })
  const handled = async (when: string) => {
    await expect(head, when).toHaveText(STATUS5_WORDS.wip)
    await expect(news, `${when}: his pick is his reply to it`).toContainText(REPLIED_WORD)
    await expect(keys, `${when}: no key`).toHaveCount(0)
  }
  await expect(view.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  await it.scrollIntoViewIfNeeded()
  await expect(head, 'before').toHaveText(STATUS5_WORDS.read)
  await expect(keys, 'before: the key of the news, and no other').toHaveCount(1)
  await it.getByTestId('org-answer-option').first().click()
  await expect(it.getByText('Chose A new net')).toBeVisible()
  await handled('at the press')
  // The server's answer comes: neither it nor the time brings the news back to him. A time each, for nothing on the page says "still so".
  const since = Date.now()
  for (const ms of [1_500, 6_500]) {
    await expect.poll(() => Date.now() - since, { timeout: ms + 5_000 }).toBeGreaterThan(ms)
    await handled(`${ms} ms after`)
  }
  fs.mkdirSync(STILLS, { recursive: true })
  await view.screenshot({ path: `${STILLS}/list-choice-1440.png`, animations: 'disabled' })
  await page.reload()
  await openGroups(view)
  await expect(it).toBeVisible({ timeout: 30_000 })
  await openCard(it)
  await expect(news, 'after a reload: behind its Request\'s line').toHaveCount(0)
  await openLines(it, 'The old net has a tear')
  await handled('after a reload')
})

test('a letter that asks him to choose: its words stand whole above its two choices, in one box, in the List and both Time views (the Tree lists names alone)', async ({ page, request }) => {
  const words = 'The north bed gets the most rain. Mulch holds it, a drain carries it off.'
  const subject = `What do we do with the north bed? ${STAMP}`
  const res = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': sid },
    data: { subject, type: 'action_required', markdown: words, actions: [{ id: 'mulch', label: 'Lay the mulch' }, { id: 'drain', label: 'Dig a drain' }], user_kind: 'user_own', user_kind_why: 'He plants that bed himself' },
  })
  expect(res.ok(), await res.text()).toBe(true)
  const letter = ((await res.json()) as { id: string }).id
  const lead = made[made.length - 1]!
  let id = ''
  await expect.poll(async () => (id = ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; letter?: { id: string } }> }).threads.find((t) => t.letter?.id === letter)?.id ?? ''), { timeout: 30_000 }).not.toBe('')

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(view.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  fs.mkdirSync(STILLS, { recursive: true })
  for (const [name, ...path] of [['list', 'org-threads-view-list'], ['time-thread', 'org-threads-view-time', 'org-threads-time-thread'], ['time-conversation', 'org-threads-view-time', 'org-threads-time-conversation']] as const) {
    for (const step of path) await view.getByTestId(step).click()
    // Its first sentence may stand in the card's own line, under the title; nothing of it is behind a fold.
    await expect(view.getByText('The north bed gets the most rain.').filter({ visible: true }).first(), `${name}: its first sentence`).toBeVisible()
    const said = view.getByText('Mulch holds it, a drain carries it off.').filter({ visible: true })
    await expect(said, `${name}: its words, once`).toHaveCount(1)
    await expect(said, name).toBeVisible()
    // A decision stands inside its Request: one Request, and one decision in it.
    const box = view.locator('[data-decision-box]').filter({ hasText: 'a drain carries it off.' }).filter({ visible: true })
    await expect(box, `${name}: one decision`).toHaveCount(1)
    await expect(view.locator('.org-thread-box.is-request').filter({ has: page.locator('[data-decision-box]', { hasText: 'a drain carries it off.' }) }).filter({ visible: true }), `${name}: in one Request`).toHaveCount(1)
    for (const label of ['Lay the mulch', 'Dig a drain']) await expect(box.getByRole('button', { name: label }), `${name}: ${label}`).toBeVisible()
    // One Acknowledge, which closes the question with nothing chosen; none of a message beside it.
    await expect(box.getByTestId('org-thread-decision-ack'), `${name}: the question's own Acknowledge`).toHaveCount(1)
    await expect(newsKeys(box), `${name}: no message to acknowledge beside a choice`).toHaveCount(0)
    await box.scrollIntoViewIfNeeded()
    await page.mouse.move(0, 0)
    await view.screenshot({ path: `${STILLS}/letter-${name}-1440.png`, animations: 'disabled' })
  }
})

test('an update on the way to a decision is drawn once: with its key before his pick, as Replied from his pick on, and behind its Request\'s line after a reload, in the List and in Time', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(view.getByTestId('org-thread').first()).toBeVisible({ timeout: 30_000 })
  const it = view.locator(`[data-testid="org-thread"][data-thread-id="${UNREAD.way}"]:not([data-copy])`).first()
  const items = view.locator(`[data-testid="thread-time-item"][data-thread-id="${UNREAD.way}"]`)
  const once = async (where: Locator, when: string, key: 0 | 1) => {
    await expect(where.getByText('The first order is written.', { exact: true }).filter({ visible: true }), `${when}: the update`).toHaveCount(1)
    await expect(newsKeys(where).filter({ visible: true }), `${when}: its key, and no other`).toHaveCount(key)
    if (!key) await expect(where.getByTestId('org-request-response').filter({ hasText: 'The first order is written.' }), when).toContainText(REPLIED_WORD)
  }
  const time = async () => { await view.getByTestId('org-threads-view-time').click(); await view.getByTestId('org-threads-time-conversation').click() }
  await time()
  await once(items, 'in Time, before', 1)
  await view.getByTestId('org-threads-view-list').click()
  await it.scrollIntoViewIfNeeded()
  await once(it, 'before', 1)
  await it.getByTestId('org-answer-option').first().click()
  await expect(it.getByText('Chose Send it today')).toBeVisible()
  await once(it, 'right after his pick', 0)
  fs.mkdirSync(STILLS, { recursive: true })
  await page.mouse.move(0, 0)
  await it.screenshot({ path: `${STILLS}/once-picked-1440.png`, animations: 'disabled' })
  await page.reload()
  await openGroups(view)
  await expect(it).toBeVisible({ timeout: 30_000 })
  await openCard(it)
  await it.scrollIntoViewIfNeeded()
  await openLines(it, 'The first order is written.')
  await once(it, 'after a reload', 0)
  await it.screenshot({ path: `${STILLS}/once-reloaded-1440.png`, animations: 'disabled' })
  await time()
  await view.getByTestId('thread-time-rest').click()
  await expect(items.filter({ hasText: 'The first order is written.' }), 'in Time, after a reload: behind its line').toHaveCount(0)
  await openLines(items.first(), 'The first order is written.')
  await once(items, 'in Time, after a reload', 0)
})
