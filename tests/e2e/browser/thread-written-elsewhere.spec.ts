/**
 * Another task writes, by the API, on a thread that is open in the browser: a node's
 * Threads-only view stays open while a task beside it writes a title, a summary, a reply, moves, merges,
 * splits, snoozes, closes and reopens. The switches as production has them. Real server, invented garden
 * threads; every write goes through the other task's own session.
 *
 *  1. A title, a line, a reply and a state land on the open card, which names the task that wrote.
 *  2. A decision card stored before the rule on what follows a pick takes a title alone.
 *  3. Snoozed with an unread answer, the card stays live, still to be read. Snoozed with all of it read, moved, closed, split or merged away, the card stays where it is, greyed, saying what happened.
 *  4. Its one key takes it back, or goes to the thread it went into; refused, the card stays as it was. Taken again, it greys again.
 *  5. The same for a card of a task below, which leaves the lead's list with its row: its own read says why.
 *  6. The same for the card above a chat, a decision with little room included: its words, its key and its height.
 *
 * Stills of each step: $ELSEWHERE_STILLS/<step>-<width>-<theme>.png.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { choiceOptions } from '../../helpers/choice-card'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { afterRest } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, shotTo, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard notes ${STAMP.slice(-6)}`
const WRITER = `Seed orders ${STAMP.slice(-4)}`
/** The project a card is moved to, whose lead keeps it then. */
const BESIDE = `Glass house ${STAMP.slice(-4)}`
const STILLS = process.env.ELSEWHERE_STILLS ?? 'test-results/written-elsewhere'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_node_closes_finished', 'threads_ack_clear', 'threads_organize', 'threads_ref_cards']
const SERVER_ON = Object.fromEntries(['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up', 'threads_ack_stays', 'threads_done_group', 'threads_node_closes_finished', 'threads_one_card', 'threads_layers'].map((k) => [k, true]))

const made: string[] = []
/** `below`: a task of the lead's, whose thread the lead's list shows too. */
const lead = { task: '', sid: '', below: '' }
/** A lead whose chat has its cards above it, one at a time (top_thread). */
const top = { task: '', sid: '' }
const other = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined
const shot = shotTo(STILLS)

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()

/** Each walk (a width and a theme) has cards of its own: a walk changes what it reads. */
const WALKS = [{ width: 1440, theme: 'light', tag: 'a' }, { width: 390, theme: 'dark', tag: 'b' }, { width: 1440, theme: 'dark', tag: 'c' }, { width: 390, theme: 'light', tag: 'd' }] as const
type Walk = (typeof WALKS)[number]
const CARDS = ['read', 'decide', 'close', 'snooze', 'move', 'merge', 'into', 'split'] as const
type Card = (typeof CARDS)[number]
const TITLES: Record<Card, string> = {
  read: 'Pear tree pruning', decide: 'Which day we plant the tulips', close: 'Rain barrel tap', snooze: 'Compost turning',
  move: 'Greenhouse shade cloth', merge: 'Path gravel order', into: 'Gravel and edging', split: 'Bird netting and stakes',
}
const threadId = (w: Walk, c: Card) => `th-0000000e${w.tag}${CARDS.indexOf(c)}00`
/** The thread of the task below. */
const BELOW = 'th-0000000ee000'
/** The cards above the other lead's chat: a decision and a result for each width. */
const TOPS = WALKS.filter((w) => w.theme === 'light')
const topId = (w: Walk, c: Card) => threadId(w, c).replace('th-0', 'th-1')
const msgId = (w: Walk, c: Card, n: number) => `tm-0000000e${w.tag}${CARDS.indexOf(c)}0${n}`

/** `read`: he acknowledged its answer, which reads the message and stamps his act on the reply. */
function message(id: string, req: number, minAgo: number, text: string, answer: string, read = false) {
  const when = at(minAgo - 1)
  return {
    id, at: at(minAgo), text, via: 'chat', req, round: 'A', answer: { text: answer, at: when, part: true }, ...(read ? { readAt: at(minAgo - 2) } : {}),
    replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: when, filedAt: when, kind: 'answer', text: answer, from: 'answer', ...(read ? { acted: { at: at(minAgo - 2), how: 'ack' } } : {}) }],
  }
}
/**
 * The decision card holds nothing unread, its question alone: a task's snooze puts aside only what has been
 * read, so a card with an unread answer would stay live. Nor does it put aside a question that is still
 * open: the other task takes it back in the same write. A split does not take a card away while a message
 * left on it is unread, so the message that stays is seeded as read.
 */
/** The card another task closes: both answers are read, because no task may close a card over an unread answer. What is left to read is news of the work, which holds no close. */
const NEWS = 'The barrel and its tap are here.'
function cardOf(w: Walk, c: Card) {
  const min = 60 - CARDS.indexOf(c) * 5
  return {
    id: threadId(w, c), title: TITLES[c], titled: true, createdAt: at(90), updatedAt: at(min - 1), state: 'answered', latest: 'One answer is in, one is new',
    messages: [
      message(msgId(w, c, 1), 1, min + 5, `What do we need for: ${TITLES[c].toLowerCase()}?`, 'Two hours, a ladder, and the long shears from the shed. The neighbour lends the ladder on Saturdays.', c === 'decide' || c === 'split' || c === 'close'),
      message(msgId(w, c, 2), 2, min, 'And who can help?', 'Sam is free on Saturday morning and brings gloves for both of us.', c === 'decide' || c === 'close'),
    ],
    // He acknowledged this card at its first answer: a split closes what it leaves only where a record says he acted on it, and the
    // question he typed in the chat after it is none (src/core/org/threads-model.ts ackReaction, thread-view.ts readsWhatCameBefore).
    ...(c === 'split' ? { reactedAt: at(min + 3) } : {}),
    ...(c === 'close' ? { opener: { from: 'node', text: NEWS, at: at(min - 3), req: 3, round: 'A', replies: [{ name: 'A1', kind: 'update', text: NEWS, at: at(min - 3), filedAt: at(min - 3), from: 'opener' }] } } : {}),
    ...(c === 'decide' ? {
      state: 'needs', needsAt: at(min - 1), askId: `ask-0000000e${w.tag}`, ask: 'Which day do we plant the tulips?',
      // As a card stored before the rule on what follows a pick: its choices name only the days.
      options: choiceOptions('Saturday morning', 'Sunday morning').map(({ detail: _d, ...o }, i) => ({ id: `day-${i + 1}`, ...o })),
    } : {}),
  }
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

async function session(request: APIRequestContext, task: string, cwd: string): Promise<string> {
  await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // The writer: a task of its own beside the lead, with its session.
  other.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: WRITER, project: PROJECT, source: 'local' })).task.id
  made.push(other.task)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shade cloth ${STAMP}`, project: BESIDE, source: 'local' })).task.id)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: BESIDE })).task.id)
  writeLeadThreads(walnutHome, lead.task, WALKS.flatMap((w) => CARDS.map((c) => cardOf(w, c))))
  lead.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Trim the hedge ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(lead.below)
  writeLeadThreads(walnutHome, lead.below, [{ ...cardOf(WALKS[0], 'decide'), id: BELOW, askId: 'ask-0000000ee0', title: 'Hedge by the lane', by: `task:${lead.below}`,
    messages: [message('tm-0000000ee001', 1, 20, 'Is the hedge trimmed?', 'Trimmed along the lane, the gate side is next.', true)] }])
  await send(request, 'patch', `/api/tasks/${lead.below}`, { threads_on: true })
  top.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard lead ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(top.task)
  writeLeadThreads(walnutHome, top.task, TOPS.flatMap((w) => (['decide', 'close'] as const).map((c) => {
    const t = cardOf(w, c)
    return { ...t, id: topId(w, c), ...('askId' in t ? { askId: `${t.askId}9` } : {}), messages: t.messages.map((m) => ({ ...m, id: m.id.replace('tm-0', 'tm-1'), replies: m.replies.map((r) => ({ ...r, id: r.id.replace('rp-0', 'rp-1') })) })) }
  })))
  await send(request, 'patch', `/api/tasks/${top.task}`, { threads_on: true })
  const cwd = `${fixtureRoot}/projects/walnut`
  lead.sid = await session(request, lead.task, cwd)
  other.sid = await session(request, other.task, cwd)
  top.sid = await session(request, top.task, cwd)
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** One write of the other task on `c`, through its own session. */
async function write(request: APIRequestContext, w: Walk, c: Card, data: Record<string, unknown>, tail = ''): Promise<void> {
  const url = `/api/v1/tasks/${lead.task}/threads/${threadId(w, c)}${tail}`
  const res = await request[tail ? 'post' : 'patch'](url, { data, headers: { 'x-walnut-caller-sid': other.sid } })
  expect(res.ok(), `${c}${tail} ${JSON.stringify(data)}: ${await res.text()}`).toBe(true)
}

/** The Threads-only page at the walk's width and theme, and its list. */
async function openList(page: Page, w: Walk): Promise<Locator> {
  await page.setViewportSize({ width: w.width, height: 900 })
  await page.emulateMedia({ colorScheme: w.theme })
  await page.addInitScript((theme) => { try { localStorage.setItem('open-walnut-theme', theme) } catch { /* storage blocked */ } }, w.theme)
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  return view
}
const card = (view: Locator, w: Walk, c: Card) => view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(w, c)}"]:not([data-copy])`)

/** `c` opened, its top at the view's top, his pointer resting on its name. */
async function lookAt(page: Page, view: Locator, w: Walk, c: Card): Promise<Locator> {
  const it = card(view, w, c)
  await expect(it).toHaveCount(1, { timeout: 15_000 })
  const show = it.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await it.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await it.locator('.org-thread-title').first().hover()
  await afterRest(page)
  return it
}

/** Every card of the list: its thread and where its top is on screen. */
const tops = (view: Locator) => view.evaluate((el) => Object.fromEntries([...el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]')].map((c) => [c.dataset.threadId!, Math.round(c.getBoundingClientRect().top)])))

/** On the phone the words of a long reason need lines the row does not have: that card alone grows at its end, by these at most. */
const GROWS = 20
/**
 * `c` left the list by another's write: it stands where it stood, greyed, with `words` across its row and `key`,
 * the state word `state` (null: none), nothing in it asking to be read. No card in his sight above it or
 * under it moved (GROWS).
 */
async function goneInPlace(view: Locator, w: Walk, c: Card, before: Record<string, number>, says: { words: RegExp; state: string; key: string }): Promise<void> {
  const it = card(view, w, c)
  await expect(it).toHaveAttribute('data-ack-gone', '', { timeout: 15_000 })
  await expect(it.getByTestId('thread-ack-stay-label')).toHaveText(says.words)
  await expect(it.getByTestId('thread-stay-gone-key')).toHaveText(says.key)
  const state = it.getByTestId('org-thread-state')
  await expect(state, 'its state now; one that lives on elsewhere says Moved or Merged').toHaveText(says.state)
  await expect(state).toBeVisible()
  await expect(it.getByTestId('org-conversation-status').filter({ visible: true })).toHaveCount(0)
  await expect(it.getByTestId('org-thread-entry-ack').filter({ visible: true })).toHaveCount(0)
  await expect(it.getByTestId('org-thread-box-reply').filter({ visible: true }), 'no Reply that looks pressable').toHaveCount(0)
  const [label, box] = [(await it.getByTestId('thread-ack-stay-slot').boundingBox())!, (await it.boundingBox())!]
  expect(label.width, 'its words read across its row').toBeGreaterThan(box.width * 0.55)
  expect(label.y + label.height, 'inside the card').toBeLessThanOrEqual(box.y + box.height + 1)
  await expect(it.locator('.mic-btn-wrapper, .wn-input-send').filter({ visible: true }), 'no mic or send that looks pressable').toHaveCount(0)
  const after = await tops(view)
  const mine = before[threadId(w, c)]!
  // His card, at the top of his view, and every card under it: a split's new card is the newest, so it comes above, out of his sight.
  const moved = Object.entries(before).filter(([, y]) => y >= mine).map(([id, top]) => ({ id, by: after[id] === undefined ? null : after[id]! - top, under: top > mine }))
    .filter((m) => m.by === null || Math.abs(m.by) > (c === 'close' && m.under && w.width < 640 ? GROWS : 1))
  expect.soft(moved, `${c}: no other card moved, and none is gone`).toEqual([])
}

const by = WRITER
const plain = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('<when>', '.+')}$`)

for (const w of WALKS) {
  test(`${w.width} px, ${w.theme}: what another task writes on a card he reads is named, and a card it takes away stays in its place`, async ({ page, request }) => {
    const still = async (view: Locator, name: string) => { await afterRest(page); await shot(view, `${name}-${w.width}-${w.theme}`) }
    const view = await openList(page, w)
    const wide = w.width > 640

    // 1. A title, a line, a reply and a state: each lands on the open card, which names the task that wrote it.
    let it = await lookAt(page, view, w, 'read')
    await write(request, w, 'read', { title: 'Pear tree pruning day' })
    await expect(it.locator('.org-thread-title').first()).toHaveText('Pear tree pruning day')
    await expect(it.getByTestId('org-thread-writer')).toHaveText(`${wide ? 'Updated ' : ''}by ${WRITER}`, { useInnerText: true })
    await expect(it.getByTestId('org-thread-writer')).toBeVisible()
    await write(request, w, 'read', { latest: 'Saturday it is, Sam brings the ladder' })
    await expect(it.getByTestId('org-thread-tldr')).toHaveText('Saturday it is, Sam brings the ladder')
    await write(request, w, 'read', { state: 'answered', reply: 'The ladder is booked for Saturday at nine.' })
    await expect(it.locator('.org-thread-entry-by').filter({ hasText: WRITER }), 'its writer stands at its time, over it no heading').toHaveCount(1)
    await expect(it.getByTestId('org-thread-entry-head').filter({ hasText: 'Update' })).toHaveCount(0)
    await write(request, w, 'read', { state: 'working' })
    // One status: what he has to read, whatever state the task set.
    await expect(it.getByTestId('org-thread-state')).toHaveText('Needs you')
    await still(view, 'written')

    // 2. A decision whose choices do not say what follows a pick takes a title alone, and stays as open as it was.
    it = await lookAt(page, view, w, 'decide')
    await write(request, w, 'decide', { title: 'Tulip planting day' })
    await expect(it.locator('.org-thread-title').first()).toHaveText('Tulip planting day')
    await expect(it.getByTestId('org-thread-state')).toHaveText('Needs you')
    await expect(it.getByTestId('org-answer-option').first()).toBeEnabled()
    await still(view, 'decide')

    // A card with answers he has not read is snoozed by the other task: it hides nothing of his (thread-view.ts snoozedNow), so
    // the card stays live where it is, Needs you, naming who wrote.
    it = await lookAt(page, view, w, 'snooze')
    const still0 = await tops(view)
    await write(request, w, 'snooze', { snooze: '3d' })
    await expect(it.getByTestId('org-thread-writer')).toHaveText(`${wide ? 'Updated ' : ''}by ${WRITER}`, { useInnerText: true, timeout: 15_000 })
    await expect(it.getByTestId('org-thread-state')).toHaveText('Needs you')
    await expect(it).not.toHaveAttribute('data-ack-gone', '')
    await expect(it.getByTestId('org-thread-entry-ack').first(), 'its answers wait for him as before').toBeEnabled()
    const mine0 = still0[threadId(w, 'snooze')]!
    const after0 = await tops(view)
    expect.soft(Object.entries(still0).map(([id, y]) => ({ id, y, by: after0[id] === undefined ? null : after0[id]! - y })).filter((m) => m.y >= mine0 && (m.by === null || Math.abs(m.by) > 1)), 'the snooze moved no card from his down').toEqual([])
    await still(view, 'snooze-unread')

    // 3. Each way out of the list: the card stays where it is. A press where its Acknowledge was reaches no other card.
    const ways: Array<{ c: Card; data: Record<string, unknown>; tail?: string; words: RegExp; state: string; key: string }> = [
      { c: 'decide', data: { state: 'pending', snooze: '3d' }, words: plain(`Snoozed until <when> by ${by}`), state: 'Snoozed', key: 'Unsnooze' },
      { c: 'move', data: { to: BESIDE, why: 'It is about the glass house' }, tail: '/move', words: plain(`Moved to <when> by ${by}`), state: 'Moved', key: 'Show' },
      { c: 'close', data: { close: 'acked', close_why: 'The tap is in and holds water; nothing is left to do here before spring.' }, words: plain(`Closed by ${by}: The tap is in and holds water; nothing is left to do here before spring. Moved to Done`), state: 'Done', key: 'Reopen' },
      { c: 'split', data: { message: msgId(w, 'split', 2) }, tail: '/split', words: plain(`Split by ${by}. Moved to Closed`), state: 'Done', key: 'Reopen' },
      { c: 'merge', data: { merge_into: threadId(w, 'into'), left_open: 'none' }, words: plain(`Merged into \u201cGravel and edging\u201d by ${by}`), state: 'Merged', key: 'Show' },
    ]
    for (const { c, data, tail, ...says } of ways) {
      it = await lookAt(page, view, w, c)
      // Its first key: the decision, all read, has its choices and no Acknowledge.
      const ack = (await it.getByTestId(c === 'decide' ? 'org-answer-option' : 'org-thread-entry-ack').first().boundingBox())!
      const before = await tops(view)
      await write(request, w, c, data, tail)
      await goneInPlace(view, w, c, before, says)
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest<HTMLElement>('[data-testid="org-thread"]')?.dataset.threadId, [ack.x + ack.width / 2, ack.y + ack.height / 2]), 'a press where its key was').toBe(threadId(w, c))
      await still(view, `gone-${c === 'decide' ? 'decision' : c}`)
    }

    // A Reopen that does not go leaves the card greyed as it was, and says why.
    it = card(view, w, 'close')
    const url = `**/threads/${threadId(w, 'close')}*`
    await page.route(url, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 409, json: { error: 'This changed while you were reading.' } }) : r.continue()))
    await it.getByTestId('thread-stay-gone-key').click()
    await expect(it.locator('.org-thread-write-failed')).toBeVisible({ timeout: 15_000 })
    await expect(it).toHaveAttribute('data-ack-gone', '')
    await expect(it.getByTestId('thread-stay-gone-key')).toHaveText('Reopen')
    await still(view, 'refused')
    await page.unroute(url)

    // 4. Its key: Unsnooze and Reopen bring the card back live where it stands; Show goes to the thread it was merged into.
    for (const c of ['decide', 'close'] as const) {
      it = card(view, w, c)
      await it.getByTestId('thread-stay-gone-key').click()
      await expect(it).not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
      // The decision was taken back with the snooze: his Unsnooze makes its newest answer his to read again (thread-back-to-him.ts).
      await expect(it.getByTestId('org-thread-state')).toHaveText('Needs you')
    }
    await still(view, 'back')
    // Taken a second time, it is greyed a second time (the one he unsnoozed has an answer to read again, which no other task's snooze hides).
    await write(request, w, 'close', { close: 'acked', close_why: 'The tap is fitted' })
    await expect(card(view, w, 'close')).toHaveAttribute('data-ack-gone', '', { timeout: 15_000 })
    await expect(card(view, w, 'close').getByTestId('thread-stay-gone-key')).toHaveText('Reopen')
    it = card(view, w, 'merge')
    await it.getByTestId('thread-stay-gone-key').click()
    await expect(card(view, w, 'into')).toHaveAttribute('data-focused', 'true')
    await expect(card(view, w, 'into')).toBeInViewport()
    // Moved to another task: Show opens it where he clicked, and he stays in this list.
    const at = page.url()
    await card(view, w, 'move').getByTestId('thread-stay-gone-key').click()
    await expect(page.getByTestId('thread-peek')).toContainText(TITLES.move)
    expect(page.url()).toBe(at)
    await still(page.locator('body'), 'show-moved')
  })
}

test('a decision of a task below that another task snoozes leaves the lead\'s list with its row: it stays in its place, saying who did it, and after his Unsnooze that it is in this list no more', async ({ page, request }) => {
  const view = await openList(page, WALKS[0])
  const it = view.locator(`[data-testid="org-thread"][data-thread-id="${BELOW}"]`)
  await expect(it).toHaveCount(1, { timeout: 15_000 })
  const show = it.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await it.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await afterRest(page)
  const before = (await it.boundingBox())!
  const res = await request.patch(`/api/v1/tasks/${lead.below}/threads/${BELOW}`, { data: { state: 'pending', snooze: '3d' }, headers: { 'x-walnut-caller-sid': other.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect(it.getByTestId('thread-ack-stay-label')).toHaveText(plain(`Snoozed until <when> by ${WRITER}`), { timeout: 15_000 })
  await expect(it.getByTestId('org-thread-state')).toHaveText('Snoozed')
  await expect(it.getByTestId('org-thread-box-reply').filter({ visible: true }), 'no Reply that looks pressable').toHaveCount(0)
  const after = (await it.boundingBox())!
  expect([Math.abs(after.y - before.y) <= 1, Math.abs(after.height - before.height) <= 1], `its place and height: ${JSON.stringify({ before, after })}`).toEqual([true, true])
  await afterRest(page)
  await shot(view, 'below-snooze-1440-light')
  await it.getByTestId('thread-stay-gone-key').click()
  // A lead's list lists a card of a task below for its question alone, and that was taken back: the card stays where he pressed, and says so.
  await expect(it.getByRole('status', { name: 'No longer in this list', exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(it.getByTestId('thread-stay-gone-key')).toHaveCount(0)
  expect(Math.abs((await it.boundingBox())!.y - before.y), 'it stands where he pressed').toBeLessThanOrEqual(1)
})

for (const w of TOPS) {
  test(`${w.width} px: a card above a chat that another task snoozes or closes says so with its key and keeps its height`, async ({ page, request }) => {
    await page.setViewportSize({ width: w.width, height: 900 })
    await page.emulateMedia({ colorScheme: w.theme })
    await isolateUiPrefs(page)
    await pinPageFlags(page, [...PAGE_ON, 'top_thread'])
    await seedColumns(page, [top.sid])
    await loadHome(page)
    const above = page.locator(`.main-page-session-column .session-panel[data-session-id="${top.sid}"]`).getByTestId('top-thread')
    await expect(above).toBeVisible({ timeout: 30_000 })
    const ways = [
      { c: 'decide', data: { state: 'pending', snooze: '3d' }, words: plain(`Snoozed until <when> by ${by}`), key: 'Unsnooze' },
      { c: 'close', data: { close: 'acked', close_why: 'The tap is in and holds water; nothing is left to do here before spring.' }, words: plain(`Closed by ${by}: The tap is in and holds water; nothing is left to do here before spring. Moved to Done`), key: 'Reopen' },
    ] as const
    for (const { c, data, words, key } of ways) {
      const it = above.locator(`[data-testid="org-thread"][data-thread-id="${topId(w, c)}"]`)
      // Newest change first (b0d0906f25), one of a card's walks may stand before the other: from the first card on.
      const back = above.getByTestId('top-thread-prev'), on = above.getByTestId('top-thread-next')
      while (!(await it.count()) && (await back.isEnabled())) await back.click()
      while (!(await it.count()) && (await on.isEnabled())) await on.click()
      await expect(it).toBeVisible()
      await it.locator('.org-thread-title').first().hover()
      await afterRest(page)
      const before = (await it.boundingBox())!
      await shot(above, `top-${c}-before-${w.width}`)
      const res = await request.patch(`/api/v1/tasks/${top.task}/threads/${topId(w, c)}`, { data, headers: { 'x-walnut-caller-sid': other.sid } })
      expect(res.ok(), await res.text()).toBe(true)
      await expect(it).toHaveAttribute('data-ack-gone', '', { timeout: 15_000 })
      await afterRest(page)
      await shot(above, `top-${c}-${w.width}`)
      await expect.soft(it.getByTestId('thread-ack-stay-label')).toHaveText(words)
      // Its words and key inside the card, over no words of a message.
      const [label, ground] = [(await it.getByTestId('thread-ack-stay-slot').boundingBox())!, await it.locator('.org-thread-boxes-ground').boundingBox()]
      if (c === 'close') expect.soft(label.y, 'under its messages').toBeGreaterThanOrEqual(ground!.y + ground!.height - 1)
      const task = await it.getByTestId('org-thread-attach').filter({ visible: true }).boundingBox({ timeout: 1_000 }).catch(() => null)
      if (task) expect.soft(label.y, 'clear of + Task, which works on a greyed card').toBeGreaterThanOrEqual(task.y + task.height - 1)
      expect.soft(label.y + label.height, 'inside the card').toBeLessThanOrEqual(before.y + before.height + 1)
      await expect.soft(it.getByTestId('thread-ack-stay-label')).toBeVisible()
      await expect.soft(it.getByTestId('thread-stay-gone-key')).toHaveText(key)
      await expect.soft(it.getByTestId('thread-stay-gone-key')).toBeVisible()
      const after = (await it.boundingBox())!
      expect.soft([after.y - before.y, after.height - before.height].map(Math.round), 'its place and height').toEqual([0, 0])
      await it.getByTestId('thread-stay-gone-key').click()
      await expect(it).not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    }
  })
}
