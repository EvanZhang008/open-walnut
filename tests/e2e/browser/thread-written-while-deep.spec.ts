/**
 * Another task writes on a card much longer than the screen while the user reads its middle (two raters,
 * 2026-12-23: a new reply took the card to the top of the list, 9130 px from his eyes). Real server, invented
 * garden threads; every write goes through the other task's own session. The switches as production has them.
 *
 * At 1440 x 1000 and 390 x 844: the words he reads stay where they are, the card's head has its new state
 * word and who wrote, and the list takes its new order at his next visit.
 *
 * Stills of each step: $DEEP_STILLS/<step>-<width>.png; what he can read after each: DEEP_PROBE=1.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { choiceOptions } from '../../helpers/choice-card'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, shotTo, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard notes ${STAMP.slice(-6)}`
const WRITER = `Seed orders ${STAMP.slice(-4)}`
const BESIDE = `Glass house ${STAMP.slice(-4)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_node_closes_finished', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = Object.fromEntries(['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up', 'threads_ack_stays', 'threads_done_group', 'threads_node_closes_finished', 'threads_one_card', 'threads_layers'].map((k) => [k, true]))
const LADDER = 'The ladder is booked for Saturday at nine.'
const shot = shotTo(process.env.DEEP_STILLS ?? 'test-results/written-deep')

const made: string[] = []
const lead = { task: '', sid: '' }
const other = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined
const seededAt = Date.now()
const at = (minAgo: number) => new Date(seededAt - minAgo * 60_000).toISOString()

const WIDTHS = [{ width: 1440, height: 1000, tag: 'a', lines: 150 }, { width: 390, height: 844, tag: 'b', lines: 72 }] as const
type Walk = (typeof WIDTHS)[number]
const CARDS = { close: 'Rain barrel tap', snooze: 'Compost turning', decide: 'Which day we plant the tulips', move: 'Greenhouse shade cloth', merge: 'Path gravel order', into: 'Gravel and edging', reply: 'Pear tree pruning', split: 'Bird netting and stakes', line: 'Where the bench goes', back: 'Which hose we keep', work: 'Where the ladder hangs' } as const
type Card = keyof typeof CARDS
const KEYS = Object.keys(CARDS) as Card[]
const threadId = (w: Walk, c: Card) => `th-0000000d${w.tag}${KEYS.indexOf(c).toString(16)}00`
const msgId = (w: Walk, c: Card, n: number) => `tm-0000000d${w.tag}${KEYS.indexOf(c).toString(16)}0${n}`

/** `read`: he has read the answer, by his own Acknowledge of it (the act a numbered thread reads, thread-status5.ts). */
function message(id: string, req: number, minAgo: number, text: string, answer: string, read = false) {
  const when = at(minAgo - 1)
  return { id, at: at(minAgo), text, via: 'chat', req, round: 'A', ...(read ? { readAt: when } : {}), answer: { text: answer, at: when, part: true }, replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: when, filedAt: when, kind: 'answer', text: answer, from: 'answer', ...(read ? { acted: { at: when, how: 'ack' } } : {}) }] }
}
const long = (lines: number) => Array.from({ length: lines }, (_, i) => `Bed ${i + 1}: rake the soil flat, set the string line, and water it in the evening while the ground is still warm.`).join('\n\n')
/** As many of those lines as a stored reply holds (THREAD_ANSWER_MAX, 16000 characters): of longer words the store files a cut copy, which reads as words of its own. */
const STORED_LINES = 140
function cardOf(w: Walk, c: Card) {
  const min = 80 - KEYS.indexOf(c) * 5
  // A task's own snooze puts away only what he has read (thread-view.ts snoozedNow, 2026-12-24): the decision it snoozes has both answers read.
  const read = c === 'decide'
  return {
    id: threadId(w, c), title: CARDS[c], titled: true, createdAt: at(120), updatedAt: at(min - 1), by: `task:${lead.task}`, state: 'answered', latest: 'One answer is in, one is new',
    messages: [
      message(msgId(w, c, 1), 1, min + 5, `What do we do for: ${CARDS[c].toLowerCase()}?`, c === 'into' ? 'Two bags.' : long(w.lines), read),
      message(msgId(w, c, 2), 2, min, 'And who can help?', 'Sam is free on Saturday morning and brings gloves for both of us.', read),
    ],
    // The node's own long result, for the close: over an unread answer to a question of his no close goes through (4877ff083c).
    ...(c === 'close' ? { messages: [], opener: { from: 'node', text: long(w.lines), at: at(min - 1), req: 1, round: 'A', replies: [{ name: 'A1', kind: 'update', text: long(w.lines), at: at(min - 1), filedAt: at(min - 1), from: 'opener' }] } } : {}),
    // Two decisions with one message he has read: `back` has its own long words, `work` none, so taken back it has nothing for him to read.
    ...(c === 'back' || c === 'work' ? { messages: [message(msgId(w, c, 1), 1, min + 5, 'Do we need both?', c === 'work' ? long(w.lines) : 'One is enough.', true)] } : {}),
    ...(c === 'decide' || c === 'line' || c === 'back' || c === 'work' ? {
      state: 'needs', needsAt: at(min - 1), askId: `ask-0000000d${w.tag}${KEYS.indexOf(c)}`, ask: 'Which day do we do it?', ...(c === 'work' || read ? {} : { reply: c === 'back' ? long(Math.min(w.lines, STORED_LINES)) : 'The ground is dug.', replyIs: 'reply', replyAt: at(min - 1) }),
      options: choiceOptions('Saturday morning', 'Sunday morning').map(({ detail: _d, ...o }, i) => ({ id: `day-${i + 1}`, ...o })),
    } : {}),
  }
}

test.describe.configure({ mode: 'default' })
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
  const task = async (title: string, project: string) => { const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project, source: 'local' })).task.id; made.push(id); return id }
  const contact = async (to: string) => { const id = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to })).task.id; made.push(id); return id }
  other.task = await task(WRITER, PROJECT)
  lead.task = await contact(PROJECT)
  await task(`Shade cloth ${STAMP}`, BESIDE)
  await contact(BESIDE)
  writeLeadThreads(walnutHome, lead.task, WIDTHS.flatMap((w) => KEYS.map((c) => cardOf(w, c))))
  const cwd = `${fixtureRoot}/projects/walnut`
  lead.sid = await session(request, lead.task, cwd)
  other.sid = await session(request, other.task, cwd)
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function write(request: APIRequestContext, w: Walk, c: Card, data: Record<string, unknown>, tail = ''): Promise<void> {
  const res = await request[tail ? 'post' : 'patch'](`/api/v1/tasks/${lead.task}/threads/${threadId(w, c)}${tail}`, { data, headers: { 'x-walnut-caller-sid': other.sid } })
  expect(res.ok(), `${c}${tail} ${JSON.stringify(data)}: ${await res.text()}`).toBe(true)
}

async function openList(page: Page, w: Walk): Promise<Locator> {
  await page.setViewportSize({ width: w.width, height: w.height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  return view
}
const card = (view: Locator, w: Walk, c: Card) => view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(w, c)}"]:not([data-copy])`)

/** `c` whole, his view in the middle of its long message, his pointer on its words. Returns that card. */
async function readMiddle(page: Page, view: Locator, w: Walk, c: Card): Promise<Locator> {
  const it = card(view, w, c)
  await expect(it).toHaveCount(1, { timeout: 15_000 })
  const show = it.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  const words = it.getByText(`Bed ${Math.floor(w.lines / 2)}:`).first()
  if (!(await words.count()) && (await it.getByText(/^Load earlier/).count())) await it.getByText(/^Load earlier/).first().click()
  if (!(await words.count())) await it.getByTestId('org-thread-box-line').first().click()
  await words.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(400)
  // A phone has no pointer resting on what he reads.
  if (w.width > 640) await words.hover()
  await page.waitForTimeout(300)
  return it
}
/** Where the words he reads are, and how tall the card is. */
const place = (it: Locator, w: Walk) => it.evaluate((el, n) => { const p = [...el.querySelectorAll('p')].find((x) => x.textContent?.startsWith(`Bed ${n}:`)); return { words: p ? Math.round(p.getBoundingClientRect().top) : null, card: Math.round(el.getBoundingClientRect().height) } }, Math.floor(w.lines / 2))
/** The words of the card he can see now (drawn, inside the list's view, nothing over them), the long message's lines left out. */
const seen = (it: Locator) => it.evaluate((el) => {
  let box: Element | null = el
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
  const v = (box ?? document.documentElement).getBoundingClientRect()
  const out: string[] = []
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const t = walk.currentNode.textContent?.trim()
    if (!t || t.startsWith('Bed ')) continue
    const range = document.createRange(); range.selectNodeContents(walk.currentNode)
    const r = range.getBoundingClientRect()
    if (!r.width || r.bottom <= v.top || r.top >= Math.min(v.bottom, innerHeight)) continue
    const p = walk.currentNode.parentElement!
    if (getComputedStyle(p).visibility === 'hidden') continue
    const x = r.left + Math.min(8, r.width / 2), y = (Math.max(r.top, v.top) + Math.min(r.bottom, v.bottom)) / 2
    const hit = document.elementFromPoint(x, y)
    if (getComputedStyle(p).pointerEvents !== 'none' && hit && !p.contains(hit) && !hit.contains(p)) continue
    out.push(t)
  }
  return out
})

for (const w of WIDTHS) {
  test(`${w.width} px: what another task writes on a long card moves nothing of what he reads in it`, async ({ page, request }) => {
    const view = await openList(page, w)
    /** `act` by the other task while he reads the middle of `c`: the words he reads are where they were. */
    const step = async (c: Card, act: () => Promise<void>, lands: (it: Locator) => Promise<void>, name: string = c) => {
      const it = await readMiddle(page, view, w, c)
      const was = (await place(it, w)).words!
      await shot(view, `${name}-before-${w.width}`)
      await act()
      await lands(it)
      await page.waitForTimeout(1200)
      await shot(view, `${name}-${w.width}`)
      const after = await place(it, w)
      if (process.env.DEEP_PROBE) console.log('PROBE', w.width, name, JSON.stringify({ was, now: after, sees: await seen(it) }))
      expect(Math.abs(after.words! - was), `${name}: his words stayed`).toBeLessThanOrEqual(1)
    }
    const state = (word: string) => async (it: Locator) => { await expect(it.locator('> .org-thread-head').getByTestId('org-thread-state').filter({ visible: true })).toHaveText(word, { timeout: 15_000 }) }
    await step('close', () => write(request, w, 'close', { close: 'acked', close_why: 'The tap is in and holds water.' }), state('Done'))
    // Since 2026-12-24 (a session's wait is a snooze with a time) a task's own snooze hides nothing he has not read:
    // with two answers of it unread the card still says Needs you and stays live, naming who wrote the line that came with it.
    await step('snooze', () => write(request, w, 'snooze', { snooze: '3d', latest: 'The heap cools until Monday' }), async (it) => {
      await expect(it.getByTestId('org-thread-writer').filter({ visible: true })).toHaveText(`${w.width > 640 ? 'Updated ' : ''}by ${WRITER}`, { useInnerText: true, timeout: 15_000 })
      await state('Needs you')(it)
      await expect(it).not.toHaveAttribute('data-ack-stay', '')
    })
    // A decision taken back in the same write, with nothing left to read on it, is put aside at once, in its place; asking him
    // still it would stay (2026-12-28, thread-view.ts snoozedNow).
    await step('decide', () => write(request, w, 'decide', { state: 'pending', snooze: '3d' }), state('Snoozed'))
    await step('move', () => write(request, w, 'move', { to: BESIDE, why: 'It is about the glass house' }, '/move'), state('Moved'))
    await step('merge', () => write(request, w, 'merge', { merge_into: threadId(w, 'into'), left_open: 'none' }), state('Merged'))
    // A decision's one-line summary alone: the head names the task that wrote it.
    await step('line', () => write(request, w, 'line', { latest: 'The bench goes by the pond' }), async (it) => {
      await expect(it.getByTestId('org-thread-writer').filter({ visible: true })).toHaveText(`${w.width > 640 ? 'Updated ' : ''}by ${WRITER}`, { useInnerText: true, timeout: 15_000 })
    })
    // A decision taken back to work on is history, the words it came with too, so the card is of the folded Working group now.
    const decided = async (it: Locator) => { await expect(it.locator('> .org-thread-head').getByTestId('org-thread-state')).not.toHaveText('Needs you', { timeout: 15_000 }) }
    await step('back', () => write(request, w, 'back', { state: 'working' }), decided)
    await step('work', () => write(request, w, 'work', { state: 'working' }), decided)
    await step('split', () => write(request, w, 'split', { message: msgId(w, 'split', 2) }, '/split'), async (it) => { await expect(it.getByText('And who can help?')).toHaveCount(0, { timeout: 15_000 }) })
    await step('reply', () => write(request, w, 'reply', { state: 'answered', reply: LADDER }), async (it) => { await expect(it.getByText(LADDER).first()).toBeAttached({ timeout: 15_000 }) })

    // The one worked on waits on him no more: it stays greyed where it is until his Clear all, and
    // goes at that press, his pointer still on it. His next visit draws the list in its true order.
    const worked = card(view, w, 'work')
    await expect(worked).toHaveAttribute('data-ack-stay', '')
    await worked.getByTestId('thread-ack-stay-clear').click()
    await expect(worked).toHaveCount(0, { timeout: 15_000 })
    const order = async (l: Locator, c: Card) => (await l.locator('[data-testid="org-thread"]:not([data-copy])').evaluateAll((els) => els.map((el) => el.getAttribute('data-thread-id')))).indexOf(threadId(w, c))
    expect(await order(view, 'line'), 'in this visit, where it was').toBeLessThan(await order(view, 'reply'))
    const next = await openList(page, w)
    await expect.poll(async () => (await order(next, 'reply')) < (await order(next, 'line')), { timeout: 15_000 }).toBe(true)
  })
}
