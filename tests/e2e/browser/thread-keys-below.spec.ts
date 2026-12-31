/**
 * A thread card with the keys of each message at its bottom (experiment threads_keys_below;
 * web/src/components/org/keys-below.ts, styles/thread-keys-below.css), on a node's
 * Threads-only view at 1280 and 390 px, the switches as production has them plus this one. Real server,
 * real clicks, invented garden threads. A node's own card holds every status a message can have (an
 * acknowledged answer, a short and a long unread one, a snoozed one, an ask with no answer
 * yet, an open decision with three choices), and a card of a task below waits on a decision:
 *
 *  1. Every message ends with one row of its status and keys; the choices are above that row, and no key
 *     is anywhere else in it. In the middle of the long answer that row and the card's name are both in
 *     sight, neither over the other. The card ends with its field, then "Acknowledge n replies" at its
 *     right (under it at 390).
 *  2. "Acknowledge n replies" counts only the answers shown on screen to their end; its press greys
 *     those in place, and the decision stays open.
 *  3. Reply on every status opens one field there; its draft outlives an Acknowledge of another message;
 *     sent, it is filed under that message and stands on the card, the decision still open.
 *  4. The card of a task below: the same rows, field and Reply.
 *  5. A card acknowledged whole (one message or two) is one line at once with its Undo, and
 *     after a reload; what is under it stays where it was; Show opens it and Reply works.
 *  6. The switch off: today's card.
 *
 * Stills of each step: test-results/keys-below/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { afterRest } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { readsPaint, type PaintReader } from './painted-frames'
import { PROD } from './thread-leave-stay-helpers'
import { holdsStill } from './holds-still-helpers'
import { onShownPage } from './shown-page-helpers'
import { STATUS5_WORDS } from '../../../src/core/org/status-words'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden keys below ${STAMP}`
const STILLS = process.env.KEYS_BELOW_STILLS ?? 'test-results/keys-below'
const SWITCH = 'threads_keys_below'
/** The page's switches as production has them. */
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_pop_up: true, threads_ack_stays: true, threads_choice_reads_box: true }
const WIDTHS = [1280, 390] as const
type Width = (typeof WIDTHS)[number]
// His newest ask says nothing (WIP is its Request's or thread's) though the store files the open decision under it: the decision's own message asks him.
const STATUS = { old: /^acknowledged$/, short: /^read$/, snoozed: /^wait$/, long: /^read$/, mine: null } as const
type Part = keyof typeof STATUS
const PARTS = Object.keys(STATUS) as Part[]
const CHOICES = ['Saturday morning', 'Sunday morning', 'After the rain']

/** Each width has threads of its own: a walk changes what it reads. Hex only, as the store makes ids. */
const TAG: Record<Width, string> = { 1280: 'a', 390: 'b' }
const threadId = (w: Width, n: number) => `th-0000000d${TAG[w]}0${n}0`
const WALK = 1, REPLY = 2, BELOW = 3, ASIDE = 4
const msg = (w: Width, card: number, part: Part) => `tm-0000000d${TAG[w]}${card}0${PARTS.indexOf(part) + 1}`

const made: string[] = []
const lead = { task: '', below: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
/** An answer longer than the list at either width. */
const LONG = Array.from({ length: 34 }, (_, i) => `Row ${i + 1}: dig a hand deep, set the bulbs pointed end up, cover them, and water the row once.`).join('\n\n')

/** One message of his, with the node's answer stored as the store writes it (its reply beside it). */
function message(id: string, req: number, minAgo: number, text: string, answer: string | null, more: Record<string, unknown> = {}, reply: Record<string, unknown> = {}) {
  const when = at(minAgo - 1)
  return {
    id, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true,
    ...(answer ? { answer: { text: answer, at: when, part: true }, replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: when, filedAt: when, kind: 'answer', text: answer, from: 'answer', ...reply }] } : {}), ...more,
  }
}
const decision = (askId: string, ask: string) => ({
  state: 'needs', needsAt: at(5), askId, ask, reply: 'The ground is dug and the bulbs are in the shed.', replyIs: 'reply', replyAt: at(5),
  options: CHOICES.map((label, i) => ({ id: `day-${i + 1}`, label, ...(i === 0 ? { recommended: true } : {}) })),
})
const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, latest: 'The bulbs are in the shed, one day to pick', createdAt: at(90), updatedAt: at(5) })
const old = (id: string) => message(id, 1, 80, 'How deep do the bulbs go?', 'Three times their own height.', { readAt: at(70) }, { acted: { how: 'ack', at: at(70) } })
const nodeCard = (w: Width, card: number, title: string) => ({
  ...base(threadId(w, card), title), ...decision(`ask-0000000d${TAG[w]}${card}`, 'Which day do we plant the tulips?'),
  messages: [
    old(msg(w, card, 'old')),
    message(msg(w, card, 'short'), 2, 60, 'Which bed gets the red ones?', 'The south bed, along the path.'),
    message(msg(w, card, 'snoozed'), 3, 50, 'When do we feed them?', 'In early spring, as the leaves come up.', {}, { snoozed: { until: new Date(now + 6 * 3_600_000).toISOString(), at: at(20), by: 'human' } }),
    message(msg(w, card, 'long'), 4, 40, 'How do we plant each row?', LONG),
    message(msg(w, card, 'mine'), 5, 15, 'And who brings the watering can?', null),
  ],
})
/** A whole card he put aside: its tools say Snoozed and Unsnooze. */
const asideCard = (w: Width) => ({
  ...base(threadId(w, ASIDE), `Hedge clippings ${w}`), state: 'answered', snoozed: { until: new Date(now + 30 * 3_600_000).toISOString(), at: at(4), by: 'human' },
  messages: [message(msg(w, ASIDE, 'short'), 2, 60, 'Where do the clippings go?', 'On the compost, chopped small.'), message(msg(w, ASIDE, 'long'), 4, 40, 'How do we chop them?', LONG)],
})
/** Two short cards, one under the other in sight at once: he types in the lower, then presses in the upper. */
const PAIR = [5, 6] as const
const pairMsg = (card: number, n: 1 | 2 | 3) => `tm-0000000da${card}01${n}`
const pairCard = (card: (typeof PAIR)[number]) => ({
  ...base(threadId(1280, card), `Bulb order ${card}`), state: 'answered',
  messages: ([1, 2, 3] as const).map((n) => message(pairMsg(card, n), n, 60 - n * 10, `How many bulbs for bed ${n}?`, `Forty for bed ${n}, ten kept back.`)),
})
/** Cards with nothing left for him once he presses: one message, and two. */
const ONE = 7, TWO = 8, KEPT = 9
/** Two answers, each longer than the list. */
const TALL = 0
/** Two short answers, his words in the first one's Reply not sent. */
const WORDS = 10
/** Two short answers, the later one acknowledged first; and one long answer, read by the card's own key. */
const LAST = 11, WHOLE = 12
/** Two short answers, one he replies to. */
const SENT = 13
/** Two answers each longer than the list, read by the card's own key; the same, and two short ones, written to in the card's field. */
const ALL = 14, ASKED = 15, SHORT = 16
/** Two long answers, the first one acknowledged and cleared with the second in view. */
const CLEARED = 17
/** A long answer and a short one; one more question from the card's field and one from a message's Reply, each answered by the session. */
const ASKS = [18, 19] as const
/** Three short answers to read and one he snoozed, no decision: what its head says as he reads them. */
const HEAD = 20
/** Two short answers, one he replies to and types on. */
const ON = 23
/** An update he replies to, in its own Reply and in the card's field, and which changes as he types. */
const CHANGES = [24, 25] as const
/** The same on a card of a task below. */
const BELOW_TOO = 28, BELOW_JOINS = 29
/** The same in the field of a card of his own. */
const OWN_TOO = 30, OWN_JOINS = 31
const headCard = (w: Width) => ({
  ...base(threadId(w, HEAD), `Bean poles ${w}`), state: 'answered',
  messages: [
    message(msg(w, HEAD, 'short'), 1, 60, 'Are the poles up?', 'All eight, along the south bed.'),
    message(msg(w, HEAD, 'snoozed'), 2, 50, 'When do we sow the beans?', 'In the middle of May.', {}, { snoozed: { until: new Date(now + 6 * 3_600_000).toISOString(), at: at(20), by: 'human' } }),
    message(msg(w, HEAD, 'long'), 3, 40, 'Are they tied at the top?', 'Yes, with the green twine.'),
    message(msg(w, HEAD, 'mine'), 4, 30, 'And the old poles?', 'Stacked behind the shed.'),
  ],
})
/** A decision card with a mixed history: a first post another thread brought, older acknowledged questions from before and after it, a decision asked among them, and an update a newer one took the place of. */
const DONE = 21, DONE_ASKS = 12, ANEW = 22
const doneMsg = (w: Width, n: number) => `tm-0000000d${TAG[w]}21${String(n).padStart(2, '0')}`
const doneCard = (w: Width) => ({
  ...base(threadId(w, DONE), `Fence posts ${w}`), ...decision(`ask-0000000d${TAG[w]}${DONE}`, 'Cedar or larch for the gate?'), createdAt: at(9000), needsAt: at(3000),
  reply: 'The posts are cut and lie by the gate.', replyAt: at(6), replyEarlier: 'Both kinds of wood are priced, and the shop has them.',
  opener: { at: at(5000), from: 'task', by: `task:${lead.below}`, ref: lead.below, text: 'The fence plan moved here: posts first, then the gate.', req: 90, round: 'A', replies: [{ name: 'A1', id: `rp-0000000d${TAG[w]}2190`, at: at(5000), filedAt: at(5000), kind: 'update', text: 'The fence plan moved here: posts first, then the gate.', from: 'opener', acted: { how: 'ack', at: at(4900) } }] },
  entriesRead: { opener: at(5000), description: at(6) },
  messages: Array.from({ length: DONE_ASKS }, (_, i) => message(doneMsg(w, i + 1), i + 1, 8000 - i * 600, `Question ${i + 1} on the fence?`, `Answer ${i + 1}: yes, as planned.`, { readAt: at(7900 - i * 600) }, { acted: { how: i % 2 ? 'reply' : 'ack', at: at(7900 - i * 600) } })),
})
const tallCard = (w: Width) => ({
  ...base(threadId(w, TALL), `Bulb rows ${w}`), state: 'answered',
  messages: [message(msg(w, TALL, 'short'), 1, 30, 'How do the rows go in the south bed?', LONG), message(msg(w, TALL, 'long'), 2, 20, 'And in the north bed?', LONG)],
})
const readCard = (w: Width, card: number, title: string, n: 1 | 2 = 1) => ({
  ...base(threadId(w, card), `${title} ${w}`), state: 'answered',
  messages: [message(msg(w, card, 'short'), 1, 30, 'Is the pond net in place?', 'It is, pegged at the four corners.'), ...(n === 2 ? [message(msg(w, card, 'long'), 2, 20, 'And the pump?', 'Lifted out and dried.')] : [])],
})
const belowCard = (w: Width) => ({
  ...base(threadId(w, BELOW), `Pear trees ${w}`), ...decision(`ask-0000000d${TAG[w]}${BELOW}`, 'Which day do we prune the pears?'), by: `task:${lead.below}`,
  messages: [
    old(msg(w, BELOW, 'old')),
    message(msg(w, BELOW, 'short'), 2, 60, 'Which shears do we take?', 'The long ones from the shed.'),
    message(msg(w, BELOW, 'snoozed'), 3, 50, 'Who holds the ladder?', 'Ask the neighbour, he offered.'),
  ],
})

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Tulip beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  lead.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the pears ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(lead.below)
  writeLeadThreads(walnutHome, lead.task, WIDTHS.flatMap((w) => [nodeCard(w, WALK, `Planting day ${w}`), nodeCard(w, OWN_TOO, `Mulch day ${w}`), readCard(w, OWN_JOINS, 'Mulch sacks'), nodeCard(w, REPLY, `Watering plan ${w}`), asideCard(w), headCard(w), doneCard(w), readCard(w, ANEW, 'Gate hinge', 2), readCard(w, ONE, 'Pond net'), readCard(w, TWO, 'Pond pump', 2), readCard(w, KEPT, 'Pond fence', 2), tallCard(w), readCard(w, WORDS, 'Pond heater', 2), readCard(w, LAST, 'Pond light', 2), readCard(w, SENT, 'Pond cover', 2), readCard(w, ON, 'Pond steps', 2), ...CHANGES.map((n) => ({ ...readCard(w, n, `Pond path ${n}`), reply: 'The path is raked.', replyIs: 'reply', replyAt: at(5) })), ...[ALL, ASKED, CLEARED].map((n) => ({ ...tallCard(w), ...base(threadId(w, n), `Bulb rows ${n} ${w}`), messages: tallCard(w).messages.map((m, i) => ({ ...m, id: msg(w, n, i ? 'long' : 'short') })) })), readCard(w, SHORT, 'Pond gate', 2), ...ASKS.map((n) => { const c = readCard(w, n, `Pond pipe ${n}`, 2); return { ...c, messages: [message(msg(w, n, 'short'), 1, 30, 'Is the pond net in place?', LONG), c.messages[1]!] } }), { ...tallCard(w), ...base(threadId(w, WHOLE), `Bulb order whole ${w}`), messages: [message(msg(w, WHOLE, 'short'), 1, 30, 'How do the rows go by the wall?', LONG)] }]).concat(PAIR.map(pairCard)))
  writeLeadThreads(walnutHome, lead.below, WIDTHS.flatMap((w) => [belowCard(w), { ...nodeCard(w, BELOW_TOO, `Pear crop ${w}`), by: `task:${lead.below}` }, { ...readCard(w, BELOW_JOINS, 'Pear ladder'), by: `task:${lead.below}` }]))
  await send(request, 'patch', `/api/tasks/${lead.below}`, { threads_on: true })
  // The lead's own session, on the stand-in CLI: where his replies go.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

type Stored = { id: string; state: string; options?: unknown[]; messages: Array<{ id: string; text: string; re?: string; readAt?: string; answers?: unknown; replies?: Array<{ acted?: unknown }> }> }
async function stored(request: APIRequestContext, task: string, id: string): Promise<Stored> {
  return (((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Stored[] }).threads).find((x) => x.id === id)!
}
/** The decision is as open as it was, in the store and on the card. */
async function decisionOpen(request: APIRequestContext, card: Locator, task: string, id: string): Promise<void> {
  const t = await stored(request, task, id)
  expect(t.state, 'the decision is still open').toBe('needs')
  expect(t.options, 'with its choices').toHaveLength(CHOICES.length)
  for (const label of CHOICES) await expect(card.getByTestId('org-answer-option').filter({ hasText: label })).toBeEnabled()
}

/** Every message drawn as one line (nothing in it for him) opened whole. */
async function openLines(card: Locator): Promise<void> {
  const lines = card.getByTestId('org-thread-box-line')
  for (let i = 0; i < 40 && (await lines.count()); i++) await lines.first().click()
  await expect(lines).toHaveCount(0)
}

/** The Threads-only page at `width`, and card `id` drawn open on it: its group and its own row opened if folded. */
async function openCard(page: Page, width: Width, id: string, on = true, whole = true): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, on ? [...PAGE_ON, SWITCH] : PAGE_ON, on ? [] : [SWITCH])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  // At 1280 the cards are walked in their wide layout: the column of places beside them (ThreadPlaces.tsx) leaves them a narrow one, walked at 390.
  // Put away once, it stays away on this page.
  if (width === 1280) {
    const away = view.getByTestId('thread-places-away')
    if (await away.count()) await away.click()
    await expect(view.getByTestId('thread-places-column')).toHaveCount(0)
  }
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  if (on && whole) await openLines(card)
  // The card's top at the list's top: none of its long answer's end is in sight yet.
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
const boxOf = (card: Locator, entry: string) => card.locator(`[data-testid="org-thread-entry"][data-entry="${entry}"]`)
const decisionBox = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
const footOf = (box: Locator) => box.locator(':scope > .org-thread-entry-meta')
const replyKey = (box: Locator) => box.getByTestId('org-thread-box-reply')
const replyField = (box: Locator) => box.getByTestId('org-thread-box-reply-field').locator('textarea')
const ackKey = (box: Locator) => box.getByTestId('org-thread-entry-ack')
const batch = (card: Locator) => card.getByTestId('org-thread-ack-all')
/** How many answers the batch key reads now (none yet: no key). */
/** He scrolls through the card: an answer that was not on his screen is read by no key for several (had-on-screen.ts). */
async function looksThrough(card: Locator): Promise<void> {
  const unseen = card.locator('[data-not-on-screen]')
  await expect(async () => {
    if (await unseen.count()) await unseen.first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect(unseen).toHaveCount(0, { timeout: 500 })
  }).toPass({ timeout: 15_000 })
  await expect(batch(card)).toHaveCount(1)
}
const counts = async (card: Locator) => ((await batch(card).count()) ? Number(await batch(card).getAttribute('data-n')) : 0)
/** The card's one field at its end: the node's own card's, or a task below's. */
/** Where he writes on a card: his own answer to the decision it asks, else the card's field at its end. */
const cardField = (card: Locator) => card.locator('[data-decision-box] [data-testid="org-thread-decision-answer"] textarea, .org-thread-follow.is-card-field textarea, .ask-card > .ask-card-answer textarea')
const option = (card: Locator, n: number) => decisionBox(card).getByTestId('org-answer-option').filter({ hasText: CHOICES[n]! })
const nameOf = (card: Locator) => card.getByTestId('org-thread-title').first()

async function showEarlier(card: Locator): Promise<void> {
  const more = card.getByTestId('org-thread-history')
  await expect(more, 'what he acknowledged is behind Load earlier').toBeVisible()
  if ((await more.getAttribute('aria-expanded')) === 'false') await more.click()
  await openLines(card)
}
/** The list scrolled to a message: its middle, its start, or its end clear of the card's own last row (which its row stands on while more of it is below). */
const bring = (box: Locator, to: 'start' | 'center' | 'end' = 'center') => box.evaluate((el, b) => {
  if (b !== 'end') { el.scrollIntoView({ block: b }); return }
  let s = el.parentElement
  while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
  if (s) s.scrollTop += el.getBoundingClientRect().bottom - (s.getBoundingClientRect().top + s.clientHeight * 0.7)
}, to)

/**
 * From now on, every frame: where the card, each of its messages, the box of its field, its Send key and the next card of its
 * list stand. Returns what moved more than a pixel, read for `ms` more (none: nothing moved by itself).
 */
async function watchStands(card: Locator): Promise<(ms?: number) => Promise<string[]>> {
  await card.evaluate((el) => {
    const next = el.nextElementSibling instanceof HTMLElement ? el.nextElementSibling : null
    const parts = [['the card', el], ...Array.from(el.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]'), (b) => [b.dataset.entry!, b] as const), ...(next ? [['what is under the card', next] as const] : [])] as ReadonlyArray<readonly [string, HTMLElement]>
    // The box he sees and its key, found anew each frame: the row round them can keep its height while the box in it drops.
    const field = () => { const at = (css: string) => el.querySelector(css)?.getBoundingClientRect(), box = at('.ask-card > .ask-card-answer .chat-input-box'), key = at('[data-testid="org-thread-popped-send"]'); return [['the top of its field', box?.top], ['the foot of its field', box?.bottom], ['its Send key', key?.height ? key.top : undefined]] as const }
    const was = parts.map(([, b]) => b.getBoundingClientRect().top), fieldWas = field(), stood = { moved: [] as string[], until: Infinity, done: false }
    Object.assign(window, { stood })
    const look = () => {
      parts.forEach(([name, b], i) => { const now = b.isConnected ? b.getBoundingClientRect().top : NaN; if (!(Math.abs(now - was[i]!) <= 1) && stood.moved.length < 8) stood.moved.push(`${name}: ${was[i]} to ${now}`) })
      field().forEach(([name, now], i) => { const then = fieldWas[i]![1]; if (then !== undefined && now !== undefined && !(Math.abs(now - then) <= 1) && stood.moved.length < 8) stood.moved.push(`${name}: ${then} to ${now}`) })
      if (performance.now() < stood.until) requestAnimationFrame(look); else stood.done = true
    }
    requestAnimationFrame(look)
  })
  return async (ms = 2_000) => {
    const page = card.page()
    await page.evaluate((more) => { (window as never as { stood: { until: number } }).stood.until = performance.now() + more }, ms)
    await expect.poll(() => page.evaluate(() => (window as never as { stood: { done: boolean } }).stood.done), { timeout: 30_000 }).toBe(true)
    return page.evaluate(() => (window as never as { stood: { moved: string[] } }).stood.moved)
  }
}

/** What he sees of the page, cut to the card's column, at most 1280 px wide. */
async function still(page: Page, card: Locator, name: string, width: Width): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  const b = (await card.boundingBox())!
  const view = page.viewportSize()!
  const x = Math.max(0, b.x - 8), y = Math.max(0, b.y - 8)
  await page.screenshot({ path: `${STILLS}/${name}-${width}.png`, clip: { x, y, width: Math.min(1280, view.width - x, b.width + 16), height: Math.max(1, Math.min(view.height, b.y + b.height + 8) - y) }, animations: 'disabled' })
}

/** The parts a card draws between its messages and its last row (its tasks, his words on their way, why a send did not go) that stand over the messages' end: one of them would hide the other. */
const betweenFaults = (card: Locator) => card.evaluate((el) => {
  const ground = el.querySelector(':scope > .ask-card > .ask-card-detail, :scope > .org-thread-boxes-ground')!
  const boxes = ground.querySelectorAll('[data-testid="org-thread-entry"]'), end = boxes[boxes.length - 1]!.getBoundingClientRect().bottom
  const out: string[] = []
  for (let x = ground.nextElementSibling; x; x = x.nextElementSibling) {
    const r = x.getBoundingClientRect()
    if (r.height > 1 && getComputedStyle(x).visibility === 'visible' && getComputedStyle(x).position !== 'absolute' && r.top < end - 1) out.push(`${x.className} starts ${Math.round(end - r.top)} px over the last message's end`)
  }
  return out
})

/**
 * What is wrong with one message as it is drawn: its row of status and keys is not its last part, a key is
 * outside that row (its choices aside), a choice is not above it, or two parts of the row lie on each other.
 * `says`: it has a status word of its own; his question that waits has none (WIP is the thread's word).
 */
const messageFaults = (box: Locator, says = true) => box.evaluate((el, says) => {
  const out: string[] = []
  const seen = (x: Element) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(x).visibility === 'visible' }
  const words = (x: Element) => (x.textContent ?? '').trim().slice(0, 30)
  const foot = el.querySelector(':scope > .org-thread-entry-meta')
  if (!foot) return ['no last row']
  const f = foot.getBoundingClientRect(), b = el.getBoundingClientRect()
  if (Array.from(el.children).filter(seen).pop() !== foot) out.push('its row is not its last part')
  if (Math.abs(b.bottom - f.bottom) > 2) out.push(`its row ends ${Math.round(b.bottom - f.bottom)} px above its bottom`)
  if (says && !foot.querySelector('[data-testid="org-conversation-status"]')) out.push('no status in its row')
  if (el.querySelectorAll('[data-testid="org-conversation-status"]').length !== (says ? 1 : 0)) out.push(says ? 'its status is not said once' : 'it says a status of its own')
  for (const k of Array.from(el.querySelectorAll('button.btn, [data-testid="org-thread-box-more"], [data-testid="org-answer-option"]')).filter(seen)) {
    const choice = k.closest('.org-thread-box-choices')
    if (choice && k.getBoundingClientRect().bottom > f.top + 1) out.push(`choice "${words(k)}" is not above its row`)
    if (!choice && !foot.contains(k)) out.push(`key "${words(k)}" is outside its row`)
  }
  const parts = Array.from(foot.querySelectorAll(':scope > :not(.org-thread-box-end), .org-thread-box-end > *')).filter(seen)
  for (const p of parts) { const r = p.getBoundingClientRect(); if (r.left < b.left - 1 || r.right > b.right + 1) out.push(`"${words(p)}" is outside its message`) }
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const p = parts[i]!.getBoundingClientRect(), q = parts[j]!.getBoundingClientRect()
    if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) out.push(`"${words(parts[i]!)}" lies on "${words(parts[j]!)}"`)
  }
  return out
}, says)

/** A card that waits on his decision ends with "Acknowledge n replies" under it: his own answer is in the decision's box. */
async function endsWithBatch(card: Locator): Promise<void> {
  await card.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await expect(cardField(card)).toHaveCount(1)
  await expect(batch(card), 'its answers were on screen by now').toBeVisible()
  const field = (await cardField(card).boundingBox())!, key = (await batch(card).boundingBox())!, last = (await decisionBox(card).boundingBox())!
  expect(field.y + field.height, 'the field is in the decision').toBeLessThanOrEqual(last.y + last.height)
  expect(key.y, 'the key is under the decision').toBeGreaterThanOrEqual(last.y + last.height - 1)
}

/**
 * What is wrong with the card's last row: a node's own card draws it as two parts side by side, and one of
 * another height leaves a band of the message under it; the key beside the field is not on the field's first
 * line; or a message's pinned row stands lower than the row's top (a line came under the field).
 */
const lastRowFaults = (card: Locator) => card.evaluate((el) => {
  const out: string[] = []
  const rect = (sel: string) => el.querySelector(sel)?.getBoundingClientRect()
  const popped = el.classList.contains('is-popped')
  // A card that waits on his decision has its keys alone there: no field (card-foot-field.ts).
  const keys = rect(popped ? ':scope > .ask-card > .ask-card-answer' : ':scope > :is(.ask-card-answer, .ask-card)')!, field = (popped ? keys : rect(':scope > .is-card-field')) ?? keys, tools = keys
  if (Math.abs(field.top - tools.top) > 1 || Math.abs(field.bottom - tools.bottom) > 1) out.push(`the field is ${field.top} to ${field.bottom}, the keys ${tools.top} to ${tools.bottom}`)
  const text = rect(popped ? ':scope > .ask-card > .ask-card-answer textarea' : ':scope > .is-card-field textarea'), key = rect('[data-testid="org-thread-ack-all"]')
  if (key && text) { const off = (key.top + key.bottom) / 2 - (text.top + text.bottom) / 2; if (Math.abs(off) > 3) out.push(`the key is ${Math.round(off)} px off the field's line`) }
  const room = parseFloat(getComputedStyle(el).getPropertyValue('--keys-foot')), tall = Math.max(field.bottom, tools.bottom) - Math.min(field.top, tools.top)
  if (Math.abs(room - tall) > 1) out.push(`the room kept is ${room}, the row ${tall}`)
  return out
})

/** A greyed message longer than the list, its middle on screen: its pinned last row has an opaque ground, the message's own, stands whole above the card's last row (its keys alone, on a card that waits on his decision), and its keys are in the clear. */
const greyedRowFaults = (box: Locator) => box.evaluate((el) => {
  const out: string[] = []
  const row = el.querySelector<HTMLElement>(':scope > .org-thread-entry-meta')!, foot = el.closest('.org-thread')!.querySelector(':scope > :is(.is-card-field, .ask-card-answer, .ask-card)')!
  const at = row.getBoundingClientRect(), under = foot.getBoundingClientRect()
  const ground = getComputedStyle(row).backgroundColor, own = getComputedStyle(el).backgroundColor
  if (ground !== own) out.push(`its ground is ${ground}, the message's ${own}`)
  if (/transparent|, 0(\.\d+)?\)$|\/ 0/.test(ground)) out.push(`the words show through ${ground}`)
  if (at.bottom > under.top + 1) out.push(`it ends at ${at.bottom}, the card's last row starts at ${under.top}`)
  for (const key of Array.from(row.querySelectorAll('button'))) {
    const k = key.getBoundingClientRect()
    if (!k.width || getComputedStyle(key).visibility === 'hidden') continue
    for (const y of [k.top + 2, k.bottom - 2]) { const hit = document.elementFromPoint(k.left + k.width / 2, y); if (!hit || !row.contains(hit)) out.push(`"${key.textContent}" is covered at ${y} by ${hit?.className}`) }
  }
  return out
})

/** One status: its Reply opens one focused field under the row, and Escape closes it with the focus back on the key. */
async function opensThere(page: Page, card: Locator, box: Locator, what: string, shot?: string): Promise<void> {
  await bring(box, 'end')
  await expect(replyKey(box), what).toBeVisible()
  await replyKey(box).click()
  await expect(replyField(box), what).toBeFocused()
  await expect(box.locator('textarea'), `${what}: one field`).toHaveCount(1)
  // It is plain which field he writes in: its own edge a clear grey, no ring (UI rule 19), its key pressed. His own answer
  // to the decision stays as it is.
  await expect(cardField(card), `${what}: the decision's own field stays`).toBeVisible()
  await expect.poll(() => replyField(box).evaluate((el) => {
    const edge = getComputedStyle(el.closest('.wn-input')!), probe = el.closest('.org-thread')!.appendChild(document.createElement('i'))
    probe.style.color = 'var(--fg-muted)'
    const grey = getComputedStyle(probe).color
    probe.remove()
    return [edge.borderTopColor === grey, edge.boxShadow]
  }), `${what}: its edge`).toEqual([true, 'none'])
  if (shot) await still(page, card, shot, page.viewportSize()!.width as Width)
  await page.keyboard.press('Escape')
  await expect(replyField(box), what).toHaveCount(0)
  await expect(replyKey(box), what).toBeFocused()
  await expect(cardField(card), `${what}: closed, the decision's own field stands`).toBeVisible()
}
/** A decision that waits has his own answer in its box, and no Reply. */
async function ownAnswerIn(card: Locator): Promise<void> {
  await expect(decisionBox(card).locator('textarea')).toHaveCount(1)
  await expect(replyKey(decisionBox(card))).toHaveCount(0)
}
/** The answer stored on a decided thread: one message, never filed as a reply under another. */
async function answered(request: APIRequestContext, task: string, id: string, text: string): Promise<void> {
  await expect.poll(async () => { const t = await stored(request, task, id); const m = t.messages.filter((x) => x.text.includes(text.split('\n').pop()!)); return [t.state === 'needs', m.map((x) => x.text), !!m[0]?.re] }, { timeout: 30_000 }).toEqual([false, [text], false])
}
/** His own words in the decision's field answer it: sent as they are, or with the option he presses. */
async function answersThere(page: Page, request: APIRequestContext, card: Locator, task: string, id: string, by: 'send' | 'option'): Promise<void> {
  const words = 'Sunday, once the ground is dry.'
  await bring(decisionBox(card), 'end')
  await cardField(card).pressSequentially(words)
  if (by === 'send') await page.keyboard.press('Enter')
  else await option(card, 1).click()
  await answered(request, task, id, by === 'send' ? words : `${CHOICES[1]}\n\n${words}`)
}
/** Types `words` in the box's Reply and sends them: stored under that message, on the card, the decision open. */
async function repliesUnder(page: Page, request: APIRequestContext, card: Locator, task: string, id: string, re: string, words: string): Promise<void> {
  await replyField(boxOf(card, re)).focus()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await stored(request, task, id)).messages.find((m) => m.text === words)?.re, { timeout: 30_000 }).toBe(re)
  expect((await stored(request, task, id)).messages.find((m) => m.text === words)!.answers, 'never the decision\'s answer').toBeUndefined()
  await expect(card.getByText(words).first()).toBeVisible()
  // The one his next words go to stays till he leaves it, unseen (`data-stays`).
  await expect(replyField(boxOf(card, re)).and(page.locator(':not([data-stays] *)')), 'sent: no field of it in sight').toHaveCount(0)
  await decisionOpen(request, card, task, id)
}

test('the switch off: today\'s card, its status at the top and its count of every unread answer', async ({ page }) => {
  for (const width of WIDTHS) {
    const card = await openCard(page, width, threadId(width, WALK), false)
    await expect(card).not.toHaveClass(/is-keys-below/)
    const box = boxOf(card, msg(width, WALK, 'short'))
    await expect(box.getByTestId('org-thread-entry-head').getByTestId('org-conversation-status')).toBeVisible()
    await expect(footOf(box).getByTestId('org-conversation-status')).toHaveCount(0)
    const below = await openCard(page, width, threadId(width, BELOW), false)
    await expect(decisionBox(below).getByTestId('org-thread-follow-input'), 'its decision has its own field').toBeVisible()
    // The cards above it fill in after it was brought up: brought up again for its picture.
    await bring(below, 'start')
    await afterRest(page)
    await still(page, below, 'off-below', width)
  }
})

test('folded from the middle, the line stands where the head was; shown again, the head where the line was', async ({ page }) => {
  for (const width of WIDTHS) {
    const id = threadId(width, WALK)
    const card = await openCard(page, width, id)
    const top = async () => (await page.locator(`[data-testid="org-thread"][data-thread-id="${id}"] [data-testid="org-thread-title"]`).first().boundingBox())!.y
    await bring(boxOf(card, msg(width, WALK, 'long')))
    const at = await top()
    await card.getByTestId('org-thread-close').click()
    await expect(page.locator(`[data-thread-id="${id}"][data-user-folded]`)).toBeVisible()
    expect(Math.abs(await top() - at), `${width}: folded`).toBeLessThan(12)
    await page.locator(`[data-thread-id="${id}"] [data-testid="org-thread-show"]`).click()
    await expect(boxOf(card, msg(width, WALK, 'short'))).toBeVisible()
    expect(Math.abs(await top() - at), `${width}: shown`).toBeLessThan(12)
  }
})

// A side panel on a wide screen: the card lays out by its list's width, never the window's (the name of a card of a task below was one letter per line).
for (const kind of [WALK, BELOW]) {
  test(`a list 330px wide in a 1440px window (${kind === WALK ? 'own card' : 'card of a task below'}): the name has room beside its status and stays pinned, and the reply field has its own line`, async ({ page }) => {
    const card = await openCard(page, 1280, threadId(1280, kind))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addStyleTag({ content: '.org-threads { width: 330px; }' })
    await expect.poll(async () => (await card.boundingBox())!.width).toBeLessThanOrEqual(330)
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const head = await card.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.querySelector('[data-testid="org-thread-title"]')!)
      const lines = [...range.getClientRects()], state = el.querySelector('.org-thread-state')!.getBoundingClientRect(), box = el.getBoundingClientRect()
      return {
        widest: Math.max(...lines.map((r) => r.width)),
        over: lines.some((r) => r.right > state.left && r.left < state.right && r.bottom > state.top && r.top < state.bottom),
        out: [...lines, state].some((r) => r.right > box.right + 1 || r.left < box.left - 1),
      }
    })
    expect(head.widest, 'a line of the name holds words').toBeGreaterThan(90)
    expect({ over: head.over, out: head.out }).toEqual({ over: false, out: false })
    await still(page, card, `narrow-${kind === WALK ? 'own' : 'below'}`, 1280)
    // Its reply field takes the card's own line, its keys the next.
    const reply = (await cardField(card).boundingBox())!
    // Inside its decision's box.
    expect(reply.width, 'the reply field').toBeGreaterThan(170)
    // Down the card, its name is still at the top of the list.
    await card.evaluate((el) => { let s = el.parentElement!; while (!/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement!; s.scrollTop += Math.min(300, el.getBoundingClientRect().height / 2) })
    await expect(nameOf(card)).toBeInViewport()
  })
}

test('he types in one card, then presses in the one above it: the message under his hand stays where it is', async ({ page }) => {
  const card = await openCard(page, 1280, threadId(1280, PAIR[0]))
  await page.setViewportSize({ width: 1600, height: 1400 })
  const other = page.locator(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${threadId(1280, PAIR[1])}"]:not([data-copy])`)
  const show = other.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  const y = (l: Locator) => l.evaluate((el) => Math.round(el.getBoundingClientRect().top))
  const [upper, lower, id] = (await y(card)) < (await y(other)) ? [card, other, PAIR[0]] as const : [other, card, PAIR[1]] as const
  await upper.evaluate((el) => { el.scrollIntoView({ block: 'start' }); let s = el.parentElement!; while (!/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement!; s.scrollTop -= 60 })
  await expect(cardField(lower), 'both cards are in sight').toBeInViewport({ ratio: 1 })
  await cardField(lower).click()
  await page.keyboard.type('Two crates')
  await ackKey(boxOf(upper, pairMsg(id, 1))).click()
  const under = boxOf(upper, pairMsg(id, 2))
  const was = await y(under)
  await replyKey(under).click()
  await expect(replyField(under)).toBeFocused()
  for (let i = 0; i < 12; i++) { expect(await y(under), `${i * 100} ms after his press`).toBe(was); await page.waitForTimeout(100) }

  // By the keyboard, his pointer away from the list: the card he tabs through stays when the one above it grows.
  await cardField(lower).focus()
  await page.keyboard.type(' more')
  await page.mouse.move(2, 2)
  const field = await y(cardField(lower))
  await page.keyboard.press('Tab')
  await expect(lower.locator(':focus')).toHaveCount(1)
  await upper.evaluate((el) => { el.style.paddingBottom = '120px' })
  for (let i = 0; i < 6; i++) { await page.waitForTimeout(100); expect(Math.abs(await y(cardField(lower)) - field), `${i * 100} ms after the card above grew`).toBeLessThanOrEqual(1) }
})

for (const width of WIDTHS) {
  test(`${width}: each message ends with its status and keys, in sight through a long answer, and the card with its field and its count`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const id = threadId(width, WALK)
    const card = await openCard(page, width, id)
    await expect(card).toHaveClass(/is-keys-below/)
    await still(page, card, '1-top', width)
    await showEarlier(card)
    for (const part of PARTS) {
      const box = boxOf(card, msg(width, WALK, part))
      await bring(box, 'end')
      const word = footOf(box).getByTestId('org-conversation-status')
      const says = STATUS[part]
      if (says) await expect(word, part).toHaveAttribute('data-status', says)
      else await expect(word, part).toHaveCount(0)
      expect(await messageFaults(box, !!STATUS[part]), part).toEqual([])
    }
    const decide = decisionBox(card)
    await bring(decide, 'end')
    await expect(footOf(decide).getByTestId('org-conversation-status')).toHaveAttribute('data-status', 'decide')
    await expect(decide.getByTestId('org-answer-option')).toHaveCount(CHOICES.length)
    expect(await messageFaults(decide), 'decision').toEqual([])
    await still(page, card, '2-decision', width)

    // The middle of the long answer: its row and the card's name both in sight, each on top where it is.
    const long = boxOf(card, msg(width, WALK, 'long'))
    await bring(long)
    const seen = await long.evaluate((el) => {
      const card = el.closest('[data-testid="org-thread"]')!
      const foot = el.querySelector(':scope > .org-thread-entry-meta')!, name = card.querySelector('[data-testid="org-thread-title"]')!
      const f = foot.getBoundingClientRect(), n = name.getBoundingClientRect(), b = el.getBoundingClientRect()
      const onTop = (x: Element, px: number, py: number) => { const hit = document.elementFromPoint(px, py); return !!hit && (x.contains(hit) || hit.contains(x)) }
      return {
        longer: b.top < n.top && b.bottom > f.bottom + 40, apart: n.bottom <= f.top,
        inView: n.top >= 0 && n.bottom <= window.innerHeight && f.top >= 0 && f.bottom <= window.innerHeight,
        nameOnTop: onTop(name, n.left + 12, n.top + n.height / 2), footOnTop: onTop(foot, f.left + 24, f.top + f.height / 2) && onTop(foot, f.left + 24, f.bottom - 4),
      }
    })
    expect(seen).toEqual({ longer: true, apart: true, inView: true, nameOnTop: true, footOnTop: true })
    await expect(ackKey(long), 'pressable from the middle of it').toBeVisible()
    await expect(nameOf(card)).toBeInViewport()
    await still(page, card, '3-middle-of-the-long-answer', width)
    // The list's own bar takes a second line: the pinned name gives it that room too.
    const bar = page.locator('[data-thread-list-bar]').first()
    await expect(bar).toBeVisible()
    const clear = async () => (await nameOf(card).boundingBox())!.y - ((await bar.boundingBox())!.y + (await bar.boundingBox())!.height)
    expect(await clear(), 'the name is under the bar').toBeGreaterThanOrEqual(0)
    await bar.evaluate((el) => { const line = document.createElement('p'); line.id = 'second-line'; line.style.cssText = 'height: 90px; margin: 0; width: 1px'; el.append(line) })
    await expect.poll(async () => (await bar.boundingBox())!.height, { message: 'the bar has its second line' }).toBeGreaterThan(70)
    await expect.poll(clear, { message: 'and the name is under it' }).toBeGreaterThanOrEqual(0)
    await bar.evaluate((el) => el.querySelector('#second-line')!.remove())
    if (width === 1280) expect(await lastRowFaults(card), 'pinned over the long answer').toEqual([])
    // Words for the decision stand in its own box, and no line says what they answer: the rows stay as they were.
    await cardField(card).pressSequentially('Sunday, if it stays dry')
    await expect(decide.locator('textarea')).toHaveValue('Sunday, if it stays dry')
    await expect(card.getByText(/^Answers: /)).toHaveCount(0)
    if (width === 1280) await expect.poll(() => lastRowFaults(card), 'with words for the decision').toEqual([])
    await still(page, card, '3b-typed-for-the-decision', width)
    await cardField(card).fill('')
    await endsWithBatch(card)
    await still(page, card, '4-end', width)
    expect(errors).toEqual([])
  })

  test(`${width}: "Acknowledge n replies" counts every one to read, greys them, and leaves the decision open`, async ({ page, request }) => {
    const id = threadId(width, WALK)
    const card = await openCard(page, width, id, true, false)
    const all = await card.getByTestId('org-thread-entry-ack').count()
    expect(all, 'a short and a long answer to read').toBeGreaterThanOrEqual(2)
    const long = boxOf(card, msg(width, WALK, 'long'))
    // How many there are to read, from the first look: it never changes as he scrolls (2026-12-23).
    await expect(batch(card)).toHaveText(`Acknowledge ${all} replies`)
    await batch(card).click()
    for (const part of ['short', 'long'] as const) await expect(boxOf(card, msg(width, WALK, part)), `${part} greys in place`).toHaveAttribute('data-ack-stay-box', /.*/)
    await expect(decisionBox(card)).not.toHaveAttribute('data-ack-stay-box', /.*/)
    await expect.poll(async () => (await stored(request, lead.task, id)).messages.filter((m) => [msg(width, WALK, 'short'), msg(width, WALK, 'long')].includes(m.id) && m.readAt).length, { timeout: 30_000 }).toBe(2)
    await decisionOpen(request, card, lead.task, id)
    await expect(batch(card), 'none is left').toHaveCount(0)
    await bring(long)
    await expect.poll(() => greyedRowFaults(long), 'greyed by the card\'s key, from the middle of it').toEqual([])
    await bring(boxOf(card, msg(width, WALK, 'short')))
    expect(await messageFaults(boxOf(card, msg(width, WALK, 'short'))), 'the greyed message').toEqual([])
    await still(page, card, '5-acknowledged', width)
    // An option goes with what he typed in the card's field, as one answer (2026-12-23: only the option went), and the field is empty after it.
    const words = 'Only if the ground is not frozen.'
    await cardField(card).pressSequentially(words)
    await bring(decisionBox(card), 'end')
    await option(card, 2).click()
    await answered(request, lead.task, id, `${CHOICES[2]}\n\n${words}`)
    await expect(cardField(card)).toHaveValue('')
    // What he chose among stays, the one he picked marked, and what he did is in the row its keys were in, inside the box.
    const box = decisionBox(card)
    for (let n = 0; n < CHOICES.length; n++) await expect(option(card, n)).toBeVisible()
    await expect(option(card, 2)).toHaveAttribute('data-chosen', 'true')
    await expect(footOf(box).locator('.org-conversation-status')).toBeHidden()
    const [whole, label] = [(await box.boundingBox())!, (await footOf(box).getByTestId('thread-ack-stay-slot').boundingBox())!]
    expect(label.x >= whole.x && label.x + label.width <= whole.x + whole.width && label.y + label.height <= whole.y + whole.height, 'inside its message').toBe(true)
    await still(page, card, '5b-picked-with-words', width)
  })

  test(`${width}: the head asks him to read while a message does, and stops with his last Acknowledge, not at his Hide all`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, HEAD))
    const head = card.getByTestId('org-thread-state').first()
    const parts = ['short', 'long', 'mine'] as const
    await expect(head).toHaveText('Needs you')
    for (const part of parts) {
      await expect(head, `before his Acknowledge of ${part}`).toHaveText('Needs you')
      const box = boxOf(card, msg(width, HEAD, part))
      await bring(box)
      await box.getByTestId('org-thread-entry-ack').click()
      // The last one leaves nothing on the card for him, so once the server took it the card is grey whole, and no box of it by itself.
      if (part === parts.at(-1)) await expect(card, `${part} greys in place, with the card`).toHaveAttribute('data-ack-stay', '')
      else await expect(box, `${part} greys in place`).toHaveAttribute('data-ack-stay-box', '')
    }
    // Every one acknowledged, one snoozed: the greyed card still stands there, and its head says it waits.
    await expect(card).toBeVisible()
    await expect(head).toHaveText('Snoozed')
    await still(page, card, '5c-head-all-read', width)
    // Nothing on it waits for him: greyed whole, its one Undo in its last row. That brings the last one's ask back at once, and his Acknowledge of it ends it again.
    const last = boxOf(card, msg(width, HEAD, 'mine'))
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(head, 'after his Undo').toHaveText('Needs you')
    await last.getByTestId('org-thread-entry-ack').click()
    await expect(head).toHaveText('Snoozed')
    // The same after the List was drawn anew: to the Tree and back.
    const way = (to: 'tree' | 'list') => page.locator('.main-page-session-column').getByTestId(`org-threads-view-${to}`).click()
    await way('tree')
    await expect(page.locator('.main-page-session-column').getByTestId('org-threads-tree')).toBeVisible()
    await way('list')
    await expect(head).toHaveText('Snoozed')
    await bring(last)
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(head, 'after his Undo in a List drawn anew').toHaveText('Needs you')
  })

  test(`${width}: Reply on every status opens there, keeps his words through another Acknowledge, and is filed under that message`, async ({ page, request }) => {
    const id = threadId(width, REPLY)
    const card = await openCard(page, width, id)
    await showEarlier(card)
    for (const part of PARTS) await opensThere(page, card, boxOf(card, msg(width, REPLY, part)), part, part === 'short' ? '6a-reply-message' : undefined)
    await bring(decisionBox(card), 'end')
    await ownAnswerIn(card)

    // A Reply opened, written in and emptied stays open in place, out of sight: the card's own field must still be there, so the card can be replied to.
    const short0 = boxOf(card, msg(width, REPLY, 'short'))
    await bring(short0, 'end')
    await replyKey(short0).click()
    await replyField(short0).pressSequentially('Never mind')
    await replyField(short0).fill('')
    await cardField(card).scrollIntoViewIfNeeded()
    await expect(replyField(short0), 'left open').toHaveCount(1)
    await expect(cardField(card), 'the card can be replied to').toBeInViewport()
    await cardField(card).fill('Kept in the card')
    await cardField(card).fill('')
    await replyField(short0).focus()
    await page.keyboard.press('Escape')
    await expect(cardField(card)).toBeVisible()

    const snoozed = msg(width, REPLY, 'snoozed'), acknowledged = msg(width, REPLY, 'old')
    const words = 'Bone meal, or the compost we have?'
    await bring(boxOf(card, snoozed), 'end')
    await replyKey(boxOf(card, snoozed)).click()
    await replyField(boxOf(card, snoozed)).pressSequentially(words)
    const short = boxOf(card, msg(width, REPLY, 'short'))
    await ackKey(short).click()
    await expect(short).toHaveAttribute('data-ack-stay-box', /.*/)
    await expect(replyKey(short), 'the greyed message still has its Reply').toBeVisible()
    await expect(replyField(boxOf(card, snoozed)), 'his words outlive it').toHaveValue(words)
    await still(page, card, '6-reply-open', width)
    await repliesUnder(page, request, card, lead.task, id, snoozed, words)
    // And one he acknowledged long ago.
    const again = 'From the tip or from the base?'
    await bring(boxOf(card, acknowledged), 'end')
    await replyKey(boxOf(card, acknowledged)).click()
    await replyField(boxOf(card, acknowledged)).pressSequentially(again)
    await repliesUnder(page, request, card, lead.task, id, acknowledged, again)
    await still(page, card, '7-replied', width)
    // A long answer acknowledged from its middle, by its own key.
    const long = boxOf(card, msg(width, REPLY, 'long'))
    await bring(long)
    await ackKey(long).click()
    await expect(long).toHaveAttribute('data-ack-stay-box', /.*/)
    await expect.poll(() => greyedRowFaults(long), 'greyed by its own key, from the middle of it').toEqual([])
    await still(page, card, '7-greyed-middle', width)
    await answersThere(page, request, card, lead.task, id, width === 1280 ? 'send' : 'option')
  })

  test(`${width}: a card he put aside: its tools stand beside the field, with only its start in the list and whole`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, ASIDE))
    await expect(card.getByTestId('org-thread-unsnooze')).toBeVisible()
    if (width === 1280) await expect.poll(() => lastRowFaults(card), 'its middle in the list').toEqual([])
    await card.evaluate((el) => { let box = el.parentElement!; while (box && !(box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement!; box.scrollTop -= box.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 260 })
    await still(page, card, '11-aside-start', width)
    if (width === 1280) await expect.poll(() => lastRowFaults(card), 'its start alone in the list').toEqual([])
  })
  test(`${width}: a card of a task below waiting on his decision: the same rows, field and Reply`, async ({ page, request }) => {
    const id = threadId(width, BELOW)
    const card = await openCard(page, width, id)
    await expect(card).toHaveClass(/is-popped/)
    if (width === 1280) {
      await expect(card.getByTestId('org-thread-id'), 'a source checkout shows the id').toBeVisible()
      const from = card.locator('.ask-card-title > .org-thread-from')
      await expect(from).toContainText('Prune the pears')
      const [line, state] = [(await from.boundingBox())!, (await card.locator('.ask-card-title > .org-thread-state').boundingBox())!]
      expect(line.width, 'room for where it is from').toBeGreaterThan(150)
      expect(line.y, 'under its status, so the name has the row').toBeGreaterThanOrEqual(state.y + state.height - 1)
      expect(Math.abs(line.x + line.width - state.x - state.width), 'both end on one line').toBeLessThan(2)
    }
    await expect(card).toHaveClass(/is-keys-below/)
    await showEarlier(card)
    for (const part of ['old', 'short', 'snoozed'] as const) {
      const box = boxOf(card, msg(width, BELOW, part))
      await bring(box, 'end')
      expect(await messageFaults(box, !!STATUS[part]), part).toEqual([])
    }
    await bring(decisionBox(card), 'end')
    await expect(decisionBox(card).getByTestId('org-answer-option')).toHaveCount(CHOICES.length)
    expect(await messageFaults(decisionBox(card)), 'decision').toEqual([])
    await expect(card.locator('textarea'), 'one field, the decision\'s own').toHaveCount(1)
    await expect(decisionBox(card).locator('textarea'), 'the last of its options').toHaveCount(1)
    await still(page, card, '8-below-decision', width)
    await endsWithBatch(card)
    await still(page, card, '9-below-end', width)
    await ownAnswerIn(card)

    const re = msg(width, BELOW, 'old'), words = 'Then we leave the small one this year.'
    await opensThere(page, card, boxOf(card, msg(width, BELOW, 'short')), 'read')
    await bring(boxOf(card, re), 'end')
    await replyKey(boxOf(card, re)).click()
    await replyField(boxOf(card, re)).pressSequentially(words)
    await repliesUnder(page, request, card, lead.below, id, re, words)
    await still(page, card, '10-below-replied', width)
    // Under the decision itself his words are its answer.
    await answersThere(page, request, card, lead.below, id, width === 1280 ? 'option' : 'send')
  })
}

/**
 * Every frame of the next `ms`: how far any card or message of the list moved, grew or shrank from where it stood, and
 * how far the list scrolled. Read from the page itself, so a jump that is put right a frame later is seen too.
 */
async function movedBy(page: Page, press: () => Promise<void>, ms = 1500): Promise<{ px: number; scroll: number; what: string }> {
  await readsPaint(page)
  await page.evaluate((forMs) => {
    // The list's own cards: the one card above a chat steps on to the next thread as he acknowledges it.
    const inList = '.main-page-session-column [data-testid="org-threads"] '
    const at = `${inList}[data-testid="org-thread"], ${inList}[data-testid="org-thread-entry"]`
    const rows = [...document.querySelectorAll<HTMLElement>(at)].map((el) => ({ el, r: el.getBoundingClientRect(), id: el.dataset.threadId ?? el.dataset.entry ?? '' }))
    let list = rows[0]!.el.parentElement!
    while (!(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement!
    const top = list.scrollTop, out = { px: 0, scroll: 0, what: '' }, end = performance.now() + forMs
    // A card or message drawn anew flashes though it stands where it stood: said with where it left and came.
    const born: string[] = [], name = (n: Node | null) => (n instanceof HTMLElement ? `${n.tagName.toLowerCase()}[${n.dataset.testid ?? ''} ${n.dataset.threadId ?? n.dataset.entry ?? n.dataset.group ?? ''} ${String(n.className).slice(0, 40)}]` : String(n?.nodeName))
    new MutationObserver((recs) => { for (const r of recs) for (const [w, ns] of [['-', r.removedNodes], ['+', r.addedNodes]] as const) for (const n of Array.from(ns)) if (n instanceof HTMLElement && (n.matches(at.replaceAll(inList, '')) || n.querySelector('[data-testid="org-thread"]'))) born.push(`${w}${name(n)} in ${name(r.target)}`) }).observe(list, { childList: true, subtree: true })
    const step = (now: ReadonlyArray<DOMRectReadOnly | null>): void | false => {
      out.scroll = Math.max(out.scroll, Math.abs(list.scrollTop - top))
      for (const [i, { el, r, id }] of rows.entries()) {
        const n = el.isConnected ? now[i] : null
        const by = n ? Math.max(Math.abs(n.top - r.top), Math.abs(n.height - r.height)) : 9999
        if (by > out.px) { out.px = by; out.what = `${id} ${n ? `${r.top}+${r.height} to ${n.top}+${n.height}` : `was drawn anew: ${born.join('; ')}`}` }
      }
      if (performance.now() < end) return
      ;(window as never as { moved: unknown }).moved = out
      return false
    }
    ;(window as never as { moved: unknown }).moved = null
    ;(window as never as PaintReader).onPaint(() => rows.map(({ el }) => el), step)
  }, ms)
  await press()
  await page.waitForFunction(() => (window as never as { moved: unknown }).moved, null, { timeout: ms + 20_000 })
  return page.evaluate(() => (window as never as { moved: { px: number; scroll: number; what: string } }).moved)
}

/** The Acknowledge keys he can press: a greyed message keeps its own, out of use and out of sight. */
const liveAcks = (card: Locator) => card.locator('[data-testid="org-thread-entry-ack"]:not([aria-disabled="true"])')

for (const width of WIDTHS) {
  // A press on Acknowledge greys the message and moves nothing on the page. Until 2026-12-23 the press folded the message
  // or the card to one line and scrolled the list to make up for it.
  test(`${width}: Acknowledge only greys: no card and no message moves in any frame, wherever he pressed from`, async ({ page }) => {
    for (const n of [ONE, TWO, KEPT, LAST, WHOLE, TALL]) {
      const card = await openCard(page, width, threadId(width, n))
      const acks = liveAcks(card)
      if (n === KEPT) await cardField(card).fill('Kept for later')
      const count = await acks.count()
      for (let k = 0; k < count; k++) {
        // The last one first on one card, else from the top; past the start of a long one.
        const key = n === LAST ? acks.last() : acks.first()
        const box = key.locator('xpath=ancestor::*[@data-testid="org-thread-entry"][1]')
        await box.evaluate((el, by) => {
          el.scrollIntoView({ block: 'start' })
          let s = el.parentElement!
          while (!(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement!
          s.scrollTop += by
        }, n === WHOLE || n === TALL ? 300 : -120)
        await afterRest(page)
        const moved = await movedBy(page, () => key.click())
        await page.screenshot({ path: `${STILLS}/grey-${n}-${k}-${width}.png` })
        expect(moved.px, `card ${n}, press ${k + 1}: ${moved.what}`).toBeLessThanOrEqual(1)
        expect(moved.scroll, `card ${n}, press ${k + 1}: the list does not scroll`).toBeLessThanOrEqual(1)
        // A phone's width pins no foot: with the last message read, a tall card's Undo stands at the card's own end.
        await expect.poll(() => card.getByTestId('thread-ack-stay-undo').evaluateAll((els, anywhere) => els.some((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && (anywhere || (r.top >= 0 && r.bottom <= innerHeight)) }), width < 480), 'his Undo').toBe(true)
      }
      await expect(card.getByTestId('org-thread-boxes'), 'its words are all there').toBeVisible()
      await expect(card.getByTestId('org-thread-box-line'), 'none folded').toHaveCount(0)
      if (n === KEPT) await expect(cardField(card)).toHaveValue('Kept for later')
      await card.getByTestId('thread-ack-stay-undo').first().scrollIntoViewIfNeeded()
      await afterRest(page)
      const undone = await movedBy(page, () => card.getByTestId('thread-ack-stay-undo').first().click())
      // Two presses of up to 1 px each (a rounded row) are taken back at once.
      expect(undone.px, `card ${n}, Undo: ${undone.what}`).toBeLessThanOrEqual(2)
      await expect(acks.first(), 'his last press alone comes back').toBeVisible()
    }
  })
  test(`${width}: a card with nothing left for him is one line after a reload, and opens to a Reply`, async ({ page, request }) => {
    for (const n of [ONE, TWO]) {
      const id = threadId(width, n)
      const card = await openCard(page, width, id)
      const line = card.getByTestId('org-thread-folded'), acks = liveAcks(card)
      while (await acks.count()) { const left = await acks.count(); await acks.first().click(); await expect(acks).toHaveCount(left - 1) }
      await expect(line, `card ${n}: greyed, not folded`).toHaveCount(0)
      await expect.poll(async () => (await stored(request, lead.task, id)).messages.every((m) => !!m.readAt || !!m.replies?.every((x) => x.acted)), { timeout: 30_000 }).toBe(true)
      await page.reload()
      await expect(page.locator('.main-page-session-column [data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
      const shut = page.locator('.main-page-session-column [data-testid="org-thread-group-head"][aria-expanded="false"]')
      while (!(await card.count()) && (await shut.count())) await shut.first().click()
      await expect(line, `card ${n}: one line after a reload`).toBeVisible()
      await page.screenshot({ path: `${STILLS}/read-reload-${n}-${width}.png` })
      await card.getByTestId('org-thread-show').click()
      await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
      await showEarlier(card)
      const box = boxOf(card, msg(width, n, n === TWO ? 'long' : 'short'))
      await replyKey(box).click()
      await replyField(box).pressSequentially('Take it off in March.')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await stored(request, lead.task, id)).messages.some((m) => m.text === 'Take it off in March.'), { timeout: 30_000 }).toBe(true)
    }
  })
  // 2026-12-23, QA: with the end of a card taller than the list below the window, the card's key took the card out of view.
  test(`${width}: the card's own key greys it whole and moves nothing, from the start of a card longer than the list; what he sends in its field stands whole`, async ({ page, request }) => {
    for (const [n, press] of [[ALL, 'key'], [ASKED, 'field'], [SHORT, 'field']] as const) {
      const id = threadId(width, n), card = await openCard(page, width, id), words = `And the gate, card ${n}?`
      if (press === 'field') await cardField(card).fill(words)
      if (press === 'key') await looksThrough(card)
      await card.evaluate((el) => {
        el.scrollIntoView({ block: 'start' })
        let s = el.parentElement!
        while (!(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement!
        s.scrollTop += 60
      })
      // On a phone's width the key stands only at the card's end: he scrolls there himself, before his press.
      if (press === 'key') await card.getByTestId('org-thread-ack-all').scrollIntoViewIfNeeded()
      await afterRest(page)
      await page.screenshot({ path: `${STILLS}/card-${press}-${n}-${width}-before.png` })
      const moved = await movedBy(page, async () => {
        if (press === 'key') await card.getByTestId('org-thread-ack-all').click()
        else { await cardField(card).focus(); await page.keyboard.press('Enter') }
      })
      await page.screenshot({ path: `${STILLS}/card-${press}-${n}-${width}-after.png` })
      if (press === 'key') {
        expect(moved.px, `card ${n}, its key: ${moved.what}`).toBeLessThanOrEqual(1)
        expect(moved.scroll, `card ${n}, its key: the list does not scroll`).toBeLessThanOrEqual(1)
      } else {
        // In the line under his field, its one place on a card in the list, until the thread's next words (351bc05e0c).
        const sent = card.getByTestId('org-thread-sending')
        await expect(sent, 'what he sent stands whole').toContainText(words)
        await expect(sent, 'and is not acknowledged').not.toContainText(/Acknowledged|WIP/)
        await expect(card.getByText(words, { exact: true }).and(page.locator(':visible')), 'and stands there once').toHaveCount(1)
      }
      if (press === 'field') await expect.poll(async () => (await stored(request, lead.task, id)).messages.some((m) => m.text === words), { timeout: 30_000 }).toBe(true)
    }
  })
  // On 2026-12-23 a Reply was seen to fold the card again, with a fading copy of the card over the words under it.
  test(`${width}: his Reply only greys its message: what he sent stays whole, nothing folds, no copy lies over the words, and Hide all is what folds`, async ({ page, request }) => {
    const id = threadId(width, SENT), card = await openCard(page, width, id)
    // Longer than the field shows at once (QA, 2026-12-23: the words sent stood 13 px taller than it, 77 px on a phone's width).
    const words = `Then put the net back on Friday. ${'Peg it at the four corners and once in the middle, so no leaf gets under it. '.repeat(4)}`.trim()
    const box = boxOf(card, msg(width, SENT, 'short')), other = boxOf(card, msg(width, SENT, 'long'))
    await replyKey(box).click()
    await replyField(box).fill(words)
    await afterRest(page)
    const head = (await card.boundingBox())!, first = (await box.boundingBox())!
    // Every frame from his press on: a copy that fades over the card, a message folded to a line, one of the two gone.
    await readsPaint(page)
    await page.evaluate(({ id: of, keys }) => {
      const seen = { copies: 0, lines: 0, gone: 0 }, moves: string[] = [], from = performance.now()
      Object.assign(window, { seen, moves, framesSeen: 0, farthest: 0 })
      let last: number[] | null = null
      const cardNow = () => document.querySelector(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${of}"]`)
      ;(window as never as PaintReader).onPaint(() => [cardNow(), cardNow()?.querySelector(`[data-entry="${keys[1]}"]`)], ([at, under]) => {
        const c = cardNow()
        let list = c?.parentElement
        while (list && !(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement
        // The card, the message under the one he replied to, and the card's end: the field he wrote in keeps its place,
        // and the card's own field does not come back under his Send (it grew the card 76 px, 2026-12-24).
        const y = [at?.top, under?.top, at?.bottom].map((n) => n ?? NaN)
        // By the part of a pixel, not the whole ones: a place of 492.49 that reads 492.51 moved nothing he sees.
        const far = Math.max(...y.map((n, i) => Math.abs(n - (last ?? y)[i]!)))
        const w = window as never as { farthest: number }
        w.farthest = Math.max(w.farthest, far)
        if (!(far <= 1)) moves.push(`${Math.round(performance.now() - from)} ms: ${last?.join(' and ')} to ${y.join(' and ')}, card ${at?.height}, scrolled ${list?.scrollTop} of ${list ? list.scrollHeight - list.clientHeight : ''}`)
        last ??= y
        seen.copies = Math.max(seen.copies, document.querySelectorAll('[data-leaving]').length)
        seen.lines = Math.max(seen.lines, c?.querySelectorAll('[data-testid="org-thread-box-line"], [data-testid="org-thread-folded"]').length ?? 0)
        if (keys.some((k) => !c?.querySelector(`[data-entry="${k}"]`))) seen.gone++
        ;(window as never as { framesSeen: number }).framesSeen++
      })
    }, { id, keys: [msg(width, SENT, 'short'), msg(width, SENT, 'long')] })
    await replyField(box).focus()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, lead.task, id)).messages.some((m) => m.text === words), { timeout: 30_000 }).toBe(true)
    await expect(card.getByText(words).first(), 'his words whole').toBeVisible()
    // Read over 180 frames more (3 s of a page that draws each one): nothing folds late either.
    const framesSeen = () => page.evaluate(() => (window as never as { framesSeen: number }).framesSeen)
    const since = await framesSeen()
    await expect.poll(framesSeen, { timeout: 60_000 }).toBeGreaterThanOrEqual(since + 180)
    await expect(card.getByText(words), 'what he sent stands once').toHaveCount(1)
    await page.screenshot({ path: `${STILLS}/reply-sent-${width}.png` })
    expect(await page.evaluate(() => (window as never as { seen: unknown }).seen)).toEqual({ copies: 0, lines: 0, gone: 0 })
    console.log(`his Reply at ${width}: the farthest anything stood from its place: ${await page.evaluate(() => (window as never as { farthest: number }).farthest)} px`)
    expect(await page.evaluate(() => (window as never as { moves: string[] }).moves), 'the card stands where it stood, in every frame').toEqual([])
    expect(Math.abs((await card.boundingBox())!.y - head.y), 'and at the end').toBeLessThanOrEqual(1)
    expect(Math.abs((await box.boundingBox())!.y - first.y), 'and so does the message he replied to').toBeLessThanOrEqual(1)
    // Longer than its field they end in "Show all", which is a key and none of his words.
    await expect(box.getByTestId('org-thread-box-reply-sent').locator('.org-thread-box-sent-words'), 'his words stay greyed where he wrote them').toHaveText(words)
    await expect(other.getByText('Lifted out and dried.')).toBeVisible()
    // Then the other one, by its key; Clear all is his own press, and folds what is read.
    const moved = await movedBy(page, () => ackKey(other).click())
    expect(moved.px, moved.what).toBeLessThanOrEqual(1)
    await page.screenshot({ path: `${STILLS}/reply-then-ack-${width}.png` })
    await card.getByTestId('thread-ack-stay-clear').first().click()
    await expect(other, 'Hide all folds it').toHaveCount(0)
    // Everything else read, the thread waits on the answer to what he sent: his keys acknowledged none of it.
    await expect.poll(async () => (await stored(request, lead.task, id) as unknown as { status5?: { thread: string } }).status5?.thread, { timeout: 30_000 }).toBe('wip')
    await page.screenshot({ path: `${STILLS}/reply-cleared-${width}.png` })
  })
  // 2026-12-23, the Mac app's typing record: a letter typed 85 ms after his Enter landed on the Reply key and was lost.
  test(`${width}: he sends a Reply and types on at once: every letter is in that Reply again`, async ({ page, request }) => {
    const id = threadId(width, ON), card = await openCard(page, width, id)
    const box = boxOf(card, msg(width, ON, 'short')), next = 'And-the-lamp-by-the-gate, is it on?'
    await replyKey(box).click()
    await replyField(box).pressSequentially('Scrub them on Friday.')
    await page.keyboard.press('Enter')
    await page.keyboard.type(next, { delay: 0 })
    await expect(replyField(box)).toHaveValue(next)
    await expect(replyField(box)).toBeFocused()
    await expect.poll(async () => (await stored(request, lead.task, id)).messages.some((m) => m.text === 'Scrub them on Friday.'), { timeout: 30_000 }).toBe(true)
    await afterRest(page)
    await expect(replyField(box), 'the send taken: his next words stay, the caret in them').toHaveValue(next)
    await expect(replyField(box)).toBeFocused()
    await page.screenshot({ path: `${STILLS}/reply-typed-on-${width}.png` })
    const lost = await page.evaluate(() => (window as unknown as { __walnutTypingIntegrity: () => { offBox: number; dropped: number } }).__walnutTypingIntegrity())
    expect({ offBox: lost.offBox, dropped: lost.dropped }).toEqual({ offBox: 0, dropped: 0 })
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, lead.task, id)).messages.find((m) => m.text === next)?.re, { timeout: 30_000 }).toBe(msg(width, ON, 'short'))
  })
  // A send marks as read only the words already seen (2026-12-24): an update that came between the first letter and Enter stays unread.
  for (const from of ['Reply', 'card'] as const) test(`${width}: words that come as he types in the ${from === 'Reply' ? 'update\'s Reply' : 'card\'s field'} stay unread, with their Acknowledge`, async ({ page, request }) => {
    const id = threadId(width, CHANGES[from === 'Reply' ? 0 : 1]), card = await openCard(page, width, id)
    const box = boxOf(card, 'description'), field = from === 'Reply' ? replyField(box) : cardField(card)
    if (from === 'Reply') { await bring(box, 'end'); await replyKey(box).click() }
    await field.click()
    await page.keyboard.type('Which rake')
    await nodeSays(request, lead.task, id, { reply: 'The path is raked, and the steps are loose.', state: 'answered' })
    await expect(box, 'the new words, as he types').toContainText('the steps are loose', { timeout: 30_000 })
    await page.keyboard.type(' was it?')
    await expect(field).toHaveValue('Which rake was it?')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, lead.task, id)).messages.find((m) => m.text === 'Which rake was it?')?.re, { timeout: 30_000 }).toBe('description')
    await afterRest(page)
    await still(page, card, `came-as-he-typed-${from}`, width)
    await expect(ackKey(box), 'the words he had not seen are his to acknowledge').toBeVisible()
    const t = await stored(request, lead.task, id) as unknown as { replyAt: string; entriesRead?: { description?: string } }
    expect((t.entriesRead?.description ?? '') < t.replyAt, `read up to ${t.entriesRead?.description}, said at ${t.replyAt}`).toBe(true)
    await ackKey(box).click()
    await expect(ackKey(box), 'greyed: its room kept, no key').toBeHidden()
    await expect.poll(async () => ((await stored(request, lead.task, id)) as unknown as typeof t).entriesRead?.description, { timeout: 30_000 }).toBe(t.replyAt)
  })
  // 2026-12-24: a press greys its own part alone. Before, his typed decision read and greyed what stood on the card as he began it; now neither answer is read by it.
  for (const [where, on, joins] of [['own', OWN_TOO, OWN_JOINS], ['card', BELOW_TOO, BELOW_JOINS]] as const) test(`${width}: an answer that comes on the card as he types his decision in the ${where === 'own' ? 'decision\'s own field' : 'decision\'s field on a card of a task below'} stays unread, as what stood there does: only the decision greys`, async ({ page, request }) => {
    const id = threadId(width, on), card = await openCard(page, width, id), task = where === 'card' ? lead.below : lead.task
    // On a card of a task below his answer takes two lines or more at every width: its field keeps the height it had as he sent.
    const words = where === 'card' ? 'Saturday, if it stays dry, and the north bed first: the tubs by the gate can wait a week, the ground there is still too wet to walk on, and the barrow has to be mended before anyone moves the soil.' : 'Saturday, if it stays dry.'
    const decision = decisionBox(card), came = boxOf(card, msg(width, joins, 'short')), stood = boxOf(card, msg(width, on, 'short'))
    const field = cardField(card)
    await bring(decision, 'end')
    await field.click()
    await field.pressSequentially('Saturday')
    await send(request, 'patch', `/api/v1/tasks/${task}/threads/${threadId(width, joins)}`, { merge_into: id, left_open: 'none' })
    await expect(ackKey(came), 'on the card, to read, before he sends').toBeVisible({ timeout: 30_000 })
    await field.focus()
    await page.keyboard.press('End')
    await page.keyboard.type(words.slice('Saturday'.length))
    await expect(ackKey(stood), 'to read since before he began').toBeVisible()
    await afterRest(page)
    /** Where the card and each of its messages stand, and the card's height, in pixels of the page. */
    const places = () => card.evaluate((el) => { const r = el.getBoundingClientRect(); return [['the card', r.top], ['its height', r.height], ...Array.from(el.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]'), (b) => [b.dataset.entry!, b.getBoundingClientRect().top])] as Array<[string, number]> })
    const was = await places()
    /** The box of its field as he sees it: the live one, and once he answered the one that holds his words over it (stay-said.tsx HeldField), in pixels of the page. */
    const drawnField = () => card.evaluate((el) => { const { top, height } = (el.querySelector('[data-decision-box] [data-testid="thread-stay-box"]') ?? el.querySelector('[data-decision-box] .chat-input-box'))!.getBoundingClientRect(); return { top, height } })
    const fieldWas = where === 'card' ? await drawnField() : null
    if (fieldWas) expect(fieldWas.height, 'his answer takes two lines or more').toBeGreaterThan(50)
    const moved = where === 'card' ? await watchStands(card) : null
    await page.keyboard.press('Enter')
    await answered(request, task, id, words)
    if (moved) expect(await moved(), 'nothing moved in any frame of his answer').toEqual([])
    await afterRest(page)
    const now = await places()
    expect(now.map(([name]) => name), 'the same messages').toEqual(was.map(([name]) => name))
    expect(now.flatMap(([name, at], i) => (Math.abs(at - was[i]![1]) > 1 ? [`${name}: ${was[i]![1]} to ${at}`] : [])), 'nothing moved at his send').toEqual([])
    if (fieldWas) {
      const is = await drawnField()
      for (const part of ['top', 'height'] as const) expect(Math.abs(is[part] - fieldWas[part]), `the ${part} of the field he sees: ${fieldWas[part]} to ${is[part]}`).toBeLessThanOrEqual(1)
    }
    await expect(decision, 'the decision he answered greys').toHaveAttribute('data-ack-stay-box', '')
    await expect(decision.getByTestId('thread-ack-stay-label'), 'and says what he did').toHaveText(REPLIED_WORD)
    await expect(card.locator('[data-ack-stay-box]'), 'no other message greys').toHaveCount(1)
    await expect(card, 'nor the card').not.toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('org-thread-state').first(), 'its head says what is left for him').toContainText(STATUS5_WORDS.read)
    for (const [box, entry, why] of [[came, msg(width, joins, 'short'), 'it was not there as he began'], [stood, msg(width, on, 'short'), 'it stood there, and he pressed nothing of it']] as const) {
      await expect(ackKey(box), `${why}: his to acknowledge`).toBeVisible()
      const m = (await stored(request, task, id)).messages.find((x) => x.id === entry)!
      expect({ readAt: m.readAt, acted: (m.replies ?? []).some((r) => r.acted) }, `${why}: unread in the store`).toEqual({ readAt: undefined, acted: false })
    }
    await expect(card.getByText(words, { exact: true }).filter({ visible: true }), 'his answer is on the card, once').toHaveCount(1)
    expect(await betweenFaults(card), 'and no message lies over what stands under it').toEqual([])
    await still(page, card, `came-as-he-decided-${where}`, width)
    // The decision's box alone is greyed: its Reply takes his next words, with no click between.
    await page.keyboard.type('And bring tea.')
    await expect(replyField(decision), 'his next keys land in the Reply of the decision').toHaveValue('And bring tea.')
    await expect(replyField(decision)).toBeFocused()
    await afterRest(page)
    const movedNext = where === 'card' ? await watchStands(card) : null
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, task, id)).messages.some((m) => m.text === 'And bring tea.'), { timeout: 30_000 }).toBe(true)
    if (movedNext) {
      expect(await movedNext(), 'nothing moved in any frame of what he sent next').toEqual([])
      await still(page, card, 'came-as-he-decided-card-next', width)
    }
    await afterRest(page)
    // His own card says only the newest on the one line under its field until the grey ends (thread-sending.tsx).
    for (const said of where === 'card' ? [words, 'And bring tea.'] : ['And bring tea.']) await expect(card.getByText(said, { exact: true }).filter({ visible: true }), `"${said}" is on the card, once`).toHaveCount(1)
    if (where === 'card') expect(await card.getByText('And bring tea.', { exact: true }).evaluate((el) => el.scrollWidth - el.clientWidth), 'a few words beside a long answer read whole').toBeLessThanOrEqual(1)
    // What he sends from a decision's Reply is about that decision and reads nothing else (79f3a50764): the newest answer is his to read as it was.
    await expect(ackKey(came), 'the newest answer, of which he said nothing').toBeVisible()
    await expect(card.locator('[data-ack-stay-box]'), 'the decision greyed, no other').toHaveCount(1)
    await expect(card, 'nor the card').not.toHaveAttribute('data-ack-stay', '')
    await expect(ackKey(stood), 'what he has not read keeps its Acknowledge').toBeVisible()
  })
  // 2026-12-23, QA: Clear all pressed at the end of a long greyed answer took the next one, in view, 2200 px up.
  test(`${width}: Hide all folds a long greyed message, and the next one stays where he reads it`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, CLEARED))
    const first = boxOf(card, msg(width, CLEARED, 'short')), next = boxOf(card, msg(width, CLEARED, 'long'))
    await ackKey(first).click()
    await next.evaluate((el) => {
      el.scrollIntoView({ block: 'start' })
      let s = el.parentElement!
      while (!(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement!
      s.scrollTop -= 320
    })
    await afterRest(page)
    const top = (await next.boundingBox())!.y
    await page.screenshot({ path: `${STILLS}/clear-before-${width}.png` })
    await first.getByTestId('thread-ack-stay-clear').click()
    await expect(first, 'Hide all folds it').toHaveCount(0)
    await afterRest(page)
    await page.screenshot({ path: `${STILLS}/clear-after-${width}.png` })
    expect(Math.abs((await next.boundingBox())!.y - top), 'the next message stands where it stood').toBeLessThanOrEqual(1)
  })
  // 2026-12-23: "This session's process is not running" came over the list as he sent a Reply, and pushed every card 50 px down.
  test(`${width}: a notice that comes or goes above the list moves no card`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, CLEARED))
    // At a card's start, at the list's end (the engine pulls the scroll as the box grows), and 20 px from its start with the notice there first.
    for (const [place, steps] of [['card', [true, false]], ['end', [true, false]], ['start', [false, true]]] as const) {
      const notice = (come: boolean) => card.evaluate((el, on) => {
        let list = el.parentElement!
        while (!(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement!
        // Beside the list, or beside the first box around it that stacks its parts.
        while (!/column/.test(getComputedStyle(list.parentElement!).flexDirection) || getComputedStyle(list.parentElement!).display !== 'flex') list = list.parentElement!
        if (on) list.before(Object.assign(document.createElement('div'), { id: 'a-notice', style: 'flex: none; height: 50px' }))
        else document.getElementById('a-notice')!.remove()
      }, come)
      if (!steps[0]) await notice(true)
      await card.evaluate((el, at) => {
        let list = el.parentElement!
        while (!(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement!
        if (at === 'card') el.scrollIntoView({ block: 'start' })
        else list.scrollTop = at === 'end' ? list.scrollHeight : 20
      }, place)
      const box = (await page.locator('.main-page-session-column').boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + (place === 'end' ? 1 : 0))
      await afterRest(page)
      const seen = card.locator('xpath=ancestor::*[@data-testid="org-thread-list"][1]').getByTestId('org-thread')
      const tops = () => seen.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).filter((r) => r.bottom > 0 && r.top < innerHeight).map((r) => Math.round(r.top)))
      const was = await tops()
      for (const come of steps) {
        await notice(come)
        await afterRest(page)
        expect(await tops(), `${place}, ${come ? 'as it comes' : 'as it goes'}`).toEqual(was)
      }
      if (steps[1]) await notice(false)
    }
  })
  // Seen 2026-12-24: a card with ten acknowledged messages had them all spread out and white, not behind Load earlier.
  test(`${width}: every message he is through with is behind Load earlier, and grey wherever it shows`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, DONE), true, false)
    const entries = card.getByTestId('org-thread-entry')
    /** Each message in view: what it says of itself, its time, and whether its ground is the card family's white. */
    const drawn = () => entries.evaluateAll((els) => els.map((el) => ({
      key: (el as HTMLElement).dataset.entry!, at: (el as HTMLElement).dataset.at ?? '', says: el.querySelector('.org-conversation-status')?.textContent?.trim() ?? '',
      white: !el.hasAttribute('data-folded') && getComputedStyle(el).backgroundColor === getComputedStyle(document.querySelector('.org-thread-box.is-decision')!).backgroundColor,
    })))
    await page.screenshot({ path: `${STILLS}/done-${width}.png` })
    const shut = await drawn()
    expect(shut.map((x) => x.key), JSON.stringify(shut)).toEqual(['decision'])
    const more = card.getByTestId('org-thread-history')
    await expect(more).toContainText('Load earlier')
    await more.click()
    await openLines(card)
    await page.screenshot({ path: `${STILLS}/done-open-${width}.png` })
    const all = await drawn()
    expect(all.length, 'all of them are there').toBeGreaterThan(DONE_ASKS + 1)
    expect(all.filter((x) => x.white).map((x) => x.key), 'white is what asks him').toEqual(['decision'])
    const times = all.filter((x) => x.at && x.key !== 'decision').map((x) => x.at)
    expect(times, 'by time, the first post too').toEqual([...times].sort())
    await more.click()
    await expect(entries).toHaveCount(1)
  })
  test(`${width}: what he acknowledges greys where it stands, and is behind Load earlier once the card is drawn anew`, async ({ page }) => {
    const id = threadId(width, ANEW), card = await openCard(page, width, id), box = boxOf(card, msg(width, ANEW, 'short'))
    const moved = await movedBy(page, () => ackKey(box).click())
    expect(moved.px, moved.what).toBeLessThanOrEqual(1)
    await expect(box).toHaveAttribute('data-ack-stay-box', '')
    const again = await openCard(page, width, id)
    await expect(boxOf(again, msg(width, ANEW, 'short'))).toHaveCount(0)
    await expect(boxOf(again, msg(width, ANEW, 'long')), 'the one to read is there').toBeVisible()
    await expect(again.getByTestId('org-thread-history')).toContainText('Load earlier')
  })
  // 2026-12-23, QA: his send and then its answer moved what stood in the card up to 192 px.
  test(`${width}: his question and the answer the session writes move no message already on the card`, async ({ page, request }) => {
    const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
    for (const from of ['card', 'message'] as const) {
      const id = threadId(width, ASKS[from === 'card' ? 0 : 1]), card = await openCard(page, width, id)
      const said = `${fixtureRoot}/pipe-${from}-${width}-${STAMP}.txt`, answer = `The ${from} pipe runs under the path.`
      fs.writeFileSync(said, [`<walnut-card open="${id}"/>`, answer, 'It is a hand deep, and drains to the ditch.', `<walnut-card thread="${id}" state="answered" latest="Under the path"/>`].join('\n'))
      const box = boxOf(card, msg(width, ASKS[from === 'card' ? 0 : 1], 'short'))
      if (from === 'message') await replyKey(box).click()
      const field = from === 'card' ? cardField(card) : replyField(box)
      await field.fill(`chunk-delay:40 stream-partial-sayfile:${said}`)
      await field.evaluate((el) => el.scrollIntoView({ block: 'end' }))
      await afterRest(page)
      await page.screenshot({ path: `${STILLS}/ask-${from}-${width}.png` })
      await readsPaint(page)
      await page.evaluate((at) => {
        const card = document.querySelector(at)!, rows = [...card.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]')].map((el) => el.dataset.entry!)
        // Each message, and the last words of its answer: words that come in above those move nothing either.
        const parts = () => rows.flatMap((k) => { const el = document.querySelector(`${at} [data-entry="${k}"]`); return [el, [...el?.querySelectorAll('p') ?? []].find((p) => /Row 34|Lifted/.test(p.textContent!))] })
        const was = parts().map((el) => el?.getBoundingClientRect().top ?? -9999), steps: string[] = []
        Object.assign(window, { steps })
        ;(window as never as PaintReader).onPaint(parts, (rects) => {
          const now = rects.map((r) => r?.top ?? -9999)
          if (now.some((y, i) => Math.abs(y - was[i]!) > 1) && steps.length < 5) steps.push(`${was.map(Math.round)} to ${now.map(Math.round)}`)
        })
      }, onShownPage(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${id}"]`))
      await field.focus()
      await page.keyboard.press('Enter')
      await expect(card.getByText(answer).first()).toBeAttached({ timeout: 60_000 })
      await expect.poll(async () => JSON.stringify(await stored(request, lead.task, id)).includes(answer), { timeout: 60_000 }).toBe(true)
      // Read in every frame of 3 s more too: nothing moves late.
      await holdsStill(page, async () => { expect(await page.evaluate(() => (window as never as { steps: string[] }).steps), `sent from the ${from}`).toEqual([]) }, 3_000)
      await page.screenshot({ path: `${STILLS}/answer-${from}-${width}.png` })
      expect.soft(await card.getByText(answer).count(), 'the answer stands once').toBe(1)
      expect.soft(await card.getByText('stream-partial-sayfile').count(), 'and so does what he asked').toBe(1)
      if (from === 'message') await expect.soft(box.getByTestId('org-thread-box-reply-sent'), 'its place stays, and says where it is').toHaveText('Sent, see below')
      if (from === 'message') await box.getByTestId('org-thread-box-reply-sent').locator('..').screenshot({ path: `${STILLS}/sent-below-${width}.png` })
    }
  })
  test(`${width}: words of his in a message's Reply stay as the card is read whole, and nothing moves`, async ({ page }) => {
    const card = await openCard(page, width, threadId(width, WORDS))
    const box = boxOf(card, msg(width, WORDS, 'short')), other = boxOf(card, msg(width, WORDS, 'long'))
    await replyKey(box).click()
    await replyField(box).fill('Not sent yet')
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    for (const one of [box, other]) {
      await afterRest(page)
      const moved = await movedBy(page, () => ackKey(one).click())
      expect(moved.px, moved.what).toBeLessThanOrEqual(1)
      await expect(replyField(box)).toHaveValue('Not sent yet')
    }
  })
}
