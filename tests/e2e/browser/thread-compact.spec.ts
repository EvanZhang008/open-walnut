/**
 * Compact on the Threads page (experiment threads_compact; web/src/components/org/ThreadCompactBox.tsx,
 * thread-compact-model.ts, useThreadCompact.ts): several replies he has not read on one thread are
 * drawn as ONE box. Walked as he uses it, on a lead's Threads on the Org page, with every flag
 * production has on, on invented garden threads. Everything is seeded before the server's first read
 * of the node; every later change goes through the server's own routes.
 *
 *   1. the switch off: three boxes as today, and the card's menu offers nothing of Compact;
 *   2. three unread replies and a record: one combined box, "3 replies combined" closed, and one key,
 *      the card's own "Acknowledge 3 replies";
 *   3. the fold open: the three replies whole, newest first, nothing to press inside;
 *   4. the key pressed, on a card that still owes him an answer: one write naming the three, the card
 *      greys in place, the server has exactly the three read, the record is untouched, and the thread
 *      stands as a thread of the same shape without a record does after the same read; on a card
 *      with nothing else, the same key is the card's Acknowledge as on any card of three boxes; the
 *      fold still opens on the greyed card;
 *   5. two unread replies and no record: the menu's "Compact replies" asks the agent that keeps the
 *      thread, once: the card says so and stays two boxes until the agent combines them (here through
 *      the route its own tool uses), then draws one combined box with the fold "1 earlier reply";
 *      "Undo compact" draws two boxes again, nothing read by either;
 *   6. a record, then a new reply the node files: its own box after the combined one with its own key,
 *      and the card's key counts them all and names all four in one write;
 *   7. a card waiting on his decision with a record: the choices are outside the fold and work; the
 *      combined box's own key reads its replies alone and greys that box, the decision still his;
 *   8. parts read one by one through the thread's own write, as another screen sends it: an older
 *      part read, the fold says one fewer and stays open under him; a second, the card is as without
 *      a record. The NEWEST part read: the combined box goes (its words led with that reply), each
 *      reply left is a box of its own with its own Acknowledge. The newest part written anew by the
 *      node: the same. His Follow up typed in the combined box reads the newest reply alone: that
 *      reply greys in its own box, each other reply is its own box with its own Acknowledge, and no
 *      reply is left without a key;
 *   9. a record Walnut wrote by itself that arrives for a card in view is not drawn until that card
 *      has left the view (the record is stored from the start and kept out of the page's first reads,
 *      then let through: the test server runs no automatic compact);
 *  10. 390 px wide, dark and light, the list full screen: nothing of the card runs out sideways and
 *      no two keys overlap; stills of the combined box closed, open and greyed (COMPACT_STILLS);
 *  11. a Compact call the server fails (500): the card says so in plain words on its own line, the
 *      line stays while the menu is open, the menu's row is not left busy, opening the menu again
 *      takes the line away, and a second press asks its agent;
 *  12. the card of a task below on the lead's list, three unread replies and a record: one box, the
 *      fold, its own menu offers "Undo compact", and the card's key reads the three;
 *  12b. the card of a task below, two unread replies and no record: its own menu's "Compact replies"
 *      asks that task's agent (a call the server fails first: said on the card in plain words; then
 *      the real answer, that the task has no session, so nobody was asked and nothing changed); once
 *      its replies are combined the card shows one box, "Undo compact" draws two boxes again, nothing
 *      read by either; stills at 1440 light with the menu open;
 *  12c. the same card at 390 px wide and dark, the list full screen: its menu opens inside the window,
 *      "Undo compact" combined back apart; a still with the menu open;
 *  13. Undo of a record the server replaced since (409 `stale`, the real answer: the page's reads are
 *      held while the server writes a newer record): the card says in plain words that the replies
 *      were combined again and shows the newer version, nothing was undone, and a second Undo works;
 *  14. a compact he undid stays apart: four unread replies, the first two a compact he undid (the
 *      memory is on the thread from the start, as the server keeps it), then a session asks the
 *      server's route to combine the thread: the record names only the two other replies, the card
 *      draws his two as boxes of their own, each with its own Acknowledge, before one combined box
 *      of two, and the combined box's own key reads its two alone.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP, call } from './threads-hold-changes'
import { fetchWholeThreads } from './threads-whole-answer'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, boxesOf, cardSel, holdReads, openCard, openLead, preparePage, press, type View } from './thread-leave-stay-helpers'
import { ackRepliesLabel } from '../../../web/src/components/org/thread-card-ack'
import { COMPACT_ASKED_WORDS, COMPACT_FAILED_WORDS, COMPACT_NO_SESSION_WORDS, COMPACT_WORDS, UNDO_COMPACT_STALE_WORDS, UNDO_COMPACT_WORDS, combinedLabel, earlierLabel } from '../../../web/src/components/org/thread-compact-model'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Greenhouse compact ${STAMP}`
const STILLS = process.env.COMPACT_STILLS ?? 'test-results/compact-stills'
const V: View = { width: 1440, height: 900, theme: 'light' }
/** What the routes and the reads need of the server; the page's own flags are pinned per test. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true }
const made: string[] = []
const lead = { task: '', sid: '' }
/** The task below the lead whose threads the lead's list holds (threads_pop_up). */
const below = { task: '' }
let walnutHomeOfRun = ''
let releaseServer: RestoreServerFlags | undefined

// Ids the server accepts: a prefix and hex digits only.
const tid = (k: string) => `th-c0${k}`.padEnd(15, '0')
const mid = (k: string, i: number) => `tm-c0${k}${i}`.padEnd(15, '0')
const K = { heat: 'a1', menu: 'a2', later: 'a3', decide: 'a4', read: 'a5', auto: 'a6', still: 'a7', press: 'a8', twin: 'a9', fill1: 'b1', fill2: 'b2', fill3: 'b3', fill4: 'b4', fail: 'b5', light: 'b6', below: 'b7', newest: 'b8', anew: 'b9', follow: 'c1', stale: 'c2', apart: 'c3', belowMenu: 'c4', belowNarrow: 'c5', held: 'c6' } as const
const ASKS = ['Why does the heater trip at night?', 'Is it the thermostat?', 'Is it fixed now?']
const SAID = [
  'It trips at about 3 am. I think the old thermostat is at fault.',
  'Correction: the thermostat is fine. The breaker trips when the heater and the pump start together.',
  'Fixed: the pump now starts 10 minutes after the heater. No trip last night.',
]
const COMBINED = '**Fixed.** The breaker tripped when the heater and the pump started together, not the thermostat as I first thought. The pump now starts 10 minutes after the heater; no trip last night.'
const COMBINED_TEXT = 'Fixed. The breaker tripped when the heater and the pump started together, not the thermostat as I first thought. The pump now starts 10 minutes after the heater; no trip last night.'
const LATER = 'The spare fuse is in the shed drawer, in the tin with the red lid.'
const DECIDE = 'When should the farm bring the compost? Saturday fits the bed you clear this week; Wednesday brings enough for the new bed too.'
const OPTIONS = [{ id: 'o-sat', label: 'Saturday, 2 cubic metres', detail: 'Fits the bed you clear this week', recommended: true }, { id: 'o-wed', label: 'Wednesday, 3 cubic metres', detail: 'Enough for the new bed too' }]
const UPDATE = 'The timer is set: the heater comes on at 5 am and goes off at 8.'
const UPDATE_ANEW = 'The timer is set again: the heater now comes on at 4 am, an hour earlier, and goes off at 8.'
const FOLLOW = 'Does the pump need a new fuse too?'
const FILL = 'The seed trays are sown and labelled, the propagator is set to 20 C and the vents open at noon. '

let seededAt = 0
const at = (minAgo: number) => new Date(seededAt - minAgo * 60_000).toISOString()
/** A part as its box's Acknowledge names it: his message's id and its answer's time. */
const ref = (k: string, i: number, minAgo: number) => ({ id: mid(k, i + 1), at: at(minAgo + 30 - i * 5) })
/** A thread of `n` unread replies: every question asked before any was answered, the answers oldest first. */
function thread(k: string, title: string, n: number, minAgo: number, extra: Record<string, unknown> = {}) {
  return {
    id: tid(k), title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 90), updatedAt: at(minAgo), ...extra,
    messages: Array.from({ length: n }, (_, i) => ({ id: mid(k, i + 1), at: at(minAgo + 60 - i), text: ASKS[i]!, via: 'chat', readsNothing: true, answer: { text: SAID[i]!, at: ref(k, i, minAgo).at, part: true } })),
  }
}
const record = (k: string, n: number, minAgo: number, extra: Record<string, unknown> = {}) => ({ compact: { text: COMBINED, parts: Array.from({ length: n }, (_, i) => ref(k, i, minAgo)), at: at(minAgo), by: 'human', model: true, ...extra } })
/** Three unread replies and a fourth question of his still waiting for its answer. */
function owing(k: string, title: string, minAgo: number, extra: Record<string, unknown> = {}) {
  const t = thread(k, title, 3, minAgo, extra)
  return { ...t, messages: [...t.messages, { id: mid(k, 4), at: at(minAgo + 56), text: 'Where is the spare fuse?', via: 'chat', readsNothing: true }] }
}
/** Four unread replies: the three of `thread`, and a fourth question with its answer. */
function four(k: string, title: string, minAgo: number) {
  const t = thread(k, title, 3, minAgo)
  return { ...t, messages: [...t.messages, { id: mid(k, 4), at: at(minAgo + 57), text: 'Where is the spare fuse?', via: 'chat', readsNothing: true, answer: { text: LATER, at: ref(k, 3, minAgo).at, part: true } }] }
}
const filler = (k: string, title: string, minAgo: number) => ({ ...thread(k, title, 1, minAgo), messages: [{ id: mid(k, 1), at: at(minAgo + 60), text: 'Are the seed trays ready?', via: 'chat', readsNothing: true, answer: { text: FILL.repeat(6), at: at(minAgo + 30), part: true } }] })

interface Stored { id: string; state: string; closed?: unknown; ackedAt?: string; compact?: { text: string; parts: Array<{ id: string; at: string; h?: string }>; at: string; auto?: boolean; undone?: boolean; apart?: Array<{ id: string; at: string }> }; entriesRead?: { description?: string }; messages: Array<{ id: string; text: string; readAt?: string }> }
async function stored(request: APIRequestContext, k: string, node = lead.task): Promise<Stored> {
  const list = (await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Stored[] }
  const t = list.threads?.find((x) => x.id === tid(k))
  if (!t) throw new Error(`thread ${tid(k)} is not listed`)
  return t
}
const readIds = (t: Stored) => t.messages.filter((m) => m.readAt).map((m) => m.id)
/** A record's parts as an Acknowledge names them: the reply and the time of its words (a stored part also keeps a mark of its words). */
const named = (c: Stored['compact']) => (c?.parts ?? []).map(({ id, at }) => ({ id, at }))

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Greenhouse work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  seededAt = Date.now()
  const threads = [
    { ...thread(K.heat, 'Greenhouse heater trips at night', 3, 10), ...record(K.heat, 3, 10) },
    thread(K.menu, 'Compost and the wall', 2, 12),
    { ...thread(K.later, 'Heater fuse', 3, 14), ...record(K.later, 3, 14) },
    { ...thread(K.decide, 'Compost delivery', 2, 16, { state: 'needs', reply: DECIDE, replyAt: at(16 + 80), options: OPTIONS }), ...record(K.decide, 2, 16) },
    { ...thread(K.read, 'Heater thermostat', 3, 18), ...record(K.read, 3, 18) },
    // Walnut's own record (auto): kept out of the page's first reads by the test, then let through.
    { ...thread(K.auto, 'Heater at dawn', 3, 20), ...record(K.auto, 3, 20, { by: 'agent', auto: true }) },
    { ...thread(K.still, 'Heater in the night', 3, 22), ...record(K.still, 3, 22) },
    { ...thread(K.light, 'Heater in the day', 3, 23), ...record(K.light, 3, 23) },
    { ...thread(K.newest, 'Heater at noon', 3, 32), ...record(K.newest, 3, 32) },
    // Two answers, then the node's own update: the newest of the three parts, which the node writes anew later.
    { ...thread(K.anew, 'Heater timer', 2, 34, { reply: UPDATE, replyAt: at(33) }), compact: { text: COMBINED, parts: [ref(K.anew, 0, 34), ref(K.anew, 1, 34), { id: 'description', at: at(33) }], at: at(32), by: 'human', model: true } },
    { ...thread(K.follow, 'Heater and the pump', 3, 36), ...record(K.follow, 3, 36) },
    { ...thread(K.stale, 'Heater in the frost', 3, 38), ...record(K.stale, 3, 38) },
    // Two unread replies and no record: its Compact call is failed by the test, then let through.
    thread(K.fail, 'Compost and the gate', 2, 13),
    // Four unread replies, the first two a compact he undid: the memory of it, as the server keeps it (no words).
    { ...four(K.apart, 'Heater and the vents', 46), compact: { text: '', parts: [ref(K.apart, 0, 46), ref(K.apart, 1, 46)], at: at(44), by: 'human', undone: true } },
    // A fourth question of his still waits for its answer: the card owes him one, so a read of the three leaves it open.
    owing(K.press, 'Heater breaker', 24, record(K.press, 3, 24)),
    // The same thread without a record: what the server does with the same read, to compare.
    owing(K.twin, 'Heater breaker again', 26),
    // A fallback record (no model's words: the newest reply's own) over three replies, the second of
    // which holds the newest whole, then its own words (one reply filed whole under one message and in
    // part under another).
    (() => {
      const t = thread(K.held, 'Heater and the shed', 3, 48)
      t.messages[1]!.answer.text = `${SAID[2]}\n\n${SAID[1]}`
      return { ...t, ...record(K.held, 3, 48, { text: SAID[2], model: false }) }
    })(),
    filler(K.fill1, 'Seed trays one', 40), filler(K.fill2, 'Seed trays two', 41), filler(K.fill3, 'Seed trays three', 42), filler(K.fill4, 'Seed trays four', 43),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === tid(K.heat)) ?? false, { timeout: 30_000 }).toBe(true)
  // A task below the lead with a thread of its own: three unread replies, a record, and a question of
  // his on its way to it, so the lead's list holds its card (thread-popup.ts) and a read of the three leaves it listed.
  below.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Check the heater wiring ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(below.task)
  await send(request, 'patch', `/api/tasks/${below.task}`, { threads_on: true })
  /** A thread of the task below: its replies came from follow-ups of his, and a question of his is on its way to it. */
  const belowThread = (t: ReturnType<typeof thread>, k: string, n: number) => ({ ...t, messages: [...t.messages.map((m) => ({ ...m, via: 'follow-up' })), { id: mid(k, n + 1), at: at(2), text: 'Is the earth wire sound?', via: 'chat', readsNothing: true, delivery: { state: 'pending' } }] })
  const belowThreads = [
    belowThread({ ...thread(K.below, 'Heater wiring below', 3, 28), ...record(K.below, 3, 28) }, K.below, 3),
    // Two unread replies and no record: combined from the card's own menu on the lead's list.
    belowThread(thread(K.belowMenu, 'Heater cable below', 2, 30), K.belowMenu, 2),
    // A record of three: its Undo at 390 px and dark.
    belowThread({ ...thread(K.belowNarrow, 'Heater socket below', 3, 31), ...record(K.belowNarrow, 3, 31) }, K.belowNarrow, 3),
  ]
  fs.writeFileSync(`${walnutHome}/org/threads/${below.task}.json`, JSON.stringify({ version: 1, taskId: below.task, threads: belowThreads }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${below.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.filter((t) => belowThreads.some((b) => b.id === t.id)).length ?? 0, { timeout: 30_000 }).toBe(belowThreads.length)
  // The record went through the server's own read of the file, with its parts.
  expect((await stored(request, K.heat)).compact?.parts.length).toBe(3)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** The lead's Threads on the Org page; `off`: page flags pinned off. */
async function openList(page: Page, off: readonly string[] = [], v: View = V): Promise<void> {
  await preparePage(page, v, PROD, off)
  // A card no test here changes: the list is open once it shows.
  await openLead(page, PROJECT, tid(K.fill1))
}
const combinedOf = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-combined]')
const fold = (card: Locator) => card.getByTestId('org-thread-compact-fold')
const parts = (card: Locator) => card.getByTestId('org-thread-compact-part')
const ackKeys = (card: Locator) => card.locator('button:visible').filter({ hasText: /^Acknowledge/ })
/** The fold's arrow has finished turning: a still taken before shows it half turned, and it points down while the fold is open. */
async function arrowSettled(card: Locator): Promise<void> {
  const arrow = fold(card).locator('.wn-disclosure-chevron')
  await expect.poll(() => arrow.evaluate((el) => el.getAnimations().filter((a) => a.playState === 'running' || a.playState === 'pending').length), { timeout: 10_000 }).toBe(0)
  const open = (await fold(card).getAttribute('aria-expanded')) === 'true'
  // rotate(90deg) while open, none while closed (choice-controls.css): read as the angle it is drawn at.
  const angle = await arrow.evaluate((el) => { const m = new DOMMatrixReadOnly(getComputedStyle(el).transform); return Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI) })
  expect(angle, `the fold's arrow points ${open ? 'down' : 'right'}`).toBe(open ? 90 : 0)
}
/**
 * How much of the card he sees, in px of its height: the part inside its list's box and the window.
 * The page holds a record Walnut wrote by itself for a card that shows any of itself (useThreadCompact), so a
 * card taller than the list, whose top is above the list's edge, is still in front of him.
 */
function shownPx(card: Locator): Promise<number> {
  return card.evaluate((e) => {
    let s = e.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    const b = (s ?? document.documentElement).getBoundingClientRect()
    const r = e.getBoundingClientRect()
    return Math.max(0, Math.min(r.bottom, b.bottom, window.innerHeight) - Math.max(r.top, b.top, 0))
  })
}
/** The agent that keeps the thread combines its unread replies with the newest one's own words, as its tool thread_compact does. */
const agentCombines = (request: APIRequestContext, k: string, node = lead.task) => call<{ compacted: Array<{ thread: string; parts: number; at?: string }>; skipped: unknown[] }>(request, 'post', '/api/v1/org/threads-compact/run', { node, thread: tid(k), keep: 'latest' }, lead.sid)
/** The card's own menu, open. */
async function openMenu(page: Page, card: Locator): Promise<Locator> {
  await card.getByTestId('org-thread-menu-btn').click()
  // Opened again right after it closed, the closing menu's own copy is still fading out: not that one.
  const menu = page.locator('[data-testid="org-thread-menu"]:not([data-overlay-exit])')
  await expect(menu).toBeVisible()
  return menu
}

test('the switch off: three boxes as today, and no menu', async ({ page }) => {
  await openList(page, ['threads_compact'])
  const card = await openCard(page, tid(K.heat))
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(combinedOf(card)).toHaveCount(0)
  await expect(fold(card)).toHaveCount(0)
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(3)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
  await expect(card).not.toContainText('combined')
  // Two unread replies and no record: the card's menu held Compact alone, so it is gone.
  const two = await openCard(page, tid(K.menu))
  await expect(two.getByTestId('org-thread-menu-btn')).toHaveCount(0)
})

test('three unread replies and a record: one combined box, its fold closed, one key', async ({ page }) => {
  await openList(page)
  const card = await openCard(page, tid(K.heat))
  await expect(boxesOf(card)).toHaveCount(1)
  const box = combinedOf(card)
  await expect(box).toHaveAttribute('data-combined', '3')
  await expect(box.getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
  // His oldest question once, above the combined words.
  await expect(box.getByTestId('org-thread-bubble')).toHaveCount(1)
  await expect(box.getByTestId('org-thread-bubble')).toContainText(ASKS[0]!)
  await expect(fold(card)).toHaveText(combinedLabel(3))
  await expect(fold(card)).toHaveAttribute('aria-expanded', 'false')
  await expect(parts(card)).toHaveCount(0)
  // ONE key on the card: its own, reading the three.
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
  await expect(card.getByTestId('org-thread-compact-ack')).toHaveCount(0)
  await expect(ackKeys(card)).toHaveText([ackRepliesLabel(3)])
  // The menu: nothing left to combine, the record can be undone.
  const menu = await openMenu(page, card)
  await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('the fold open: the three replies whole, newest first, nothing to press inside', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.heat))
  const before = await stored(request, K.heat)
  await fold(card).click()
  await expect(fold(card)).toHaveAttribute('aria-expanded', 'true')
  await expect(parts(card)).toHaveCount(3)
  await expect(parts(card).nth(0)).toContainText(SAID[2]!)
  await expect(parts(card).nth(1)).toContainText(SAID[1]!)
  await expect(parts(card).nth(2)).toContainText(SAID[0]!)
  const heads = card.getByTestId('org-thread-compact-part-head')
  await expect(heads.nth(0)).toHaveText(/ · newest$/)
  await expect(heads.nth(1)).not.toContainText('newest')
  await expect(heads.nth(2)).not.toContainText('newest')
  await expect(card.getByTestId('org-thread-compact-parts').locator('button, textarea, input, [contenteditable="true"]')).toHaveCount(0)
  // Nothing scrolls inside the fold and nothing runs out sideways.
  expect(await card.getByTestId('org-thread-compact-parts').evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  // Opening it is no read.
  expect(readIds(await stored(request, K.heat))).toEqual(readIds(before))
  await fold(card).click()
  await expect(parts(card)).toHaveCount(0)
})

test('the key pressed: the card greys in place, exactly the three replies are read and the record stays', async ({ page, request }) => {
  await openList(page)
  // A card that still owes him an answer: the combined box, then his waiting question.
  const card = await openCard(page, tid(K.press))
  await expect(boxesOf(card)).toHaveCount(2)
  await expect(boxesOf(card).nth(0)).toHaveAttribute('data-combined', '3')
  await expect(boxesOf(card).nth(1)).toHaveAttribute('data-kind', 'waiting')
  await expect(ackKeys(card)).toHaveText([ackRepliesLabel(3)])
  const before = await stored(request, K.press)
  expect(readIds(before)).toEqual([])
  const sent: Array<Record<string, unknown>> = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes(`/threads/${tid(K.press)}`)) sent.push(r.postDataJSON() as Record<string, unknown>) })
  expect(await press(page, card.getByTestId('org-thread-ack-all'), tid(K.press))).toBe(200)
  // ONE write, naming exactly the three replies as each was drawn.
  expect(sent.length).toBe(1)
  expect(Object.keys(sent[0]!)).toEqual(['ack_answers'])
  expect(sent[0]!.ack_answers).toEqual(named(before.compact))
  // The card's key read everything unread on it: the card greys whole in place, as after that key on any
  // card; it is still the one combined box, then his waiting question, and the fold still opens.
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(boxesOf(card)).toHaveCount(2)
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await fold(card).click()
  await expect(parts(card)).toHaveCount(3)
  // Each reply his press read says so after its head line, the newest too.
  await expect(card.getByTestId('org-thread-compact-part-acked')).toHaveCount(3)
  await expect(card.getByTestId('org-thread-compact-part-head').nth(0)).toHaveText(/ · newest · Acknowledged$/)
  await expect(card.getByTestId('org-thread-compact-part-head').nth(2)).toHaveText(/ · Acknowledged$/)
  // The greyed card with its fold open, once the fold's arrow has finished turning (1440 px, light).
  await arrowSettled(card)
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-greyed-open-1440-light.png` })
  const after = await stored(request, K.press)
  expect(readIds(after).sort()).toEqual([mid(K.press, 1), mid(K.press, 2), mid(K.press, 3)])
  expect(after.compact).toEqual(before.compact)
  // The record changes nothing in what the server does with that read: a thread of the same shape
  // without one, sent the same read through the thread's own write, stands the same.
  await send(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.twin)}`, { ack_answers: [0, 1, 2].map((i) => ref(K.twin, i, 26)) })
  const twin = await stored(request, K.twin)
  expect(readIds(twin).sort()).toEqual([mid(K.twin, 1), mid(K.twin, 2), mid(K.twin, 3)])
  expect(after.state).toBe(twin.state)
  expect(after.closed).toEqual(twin.closed)
  expect(after.ackedAt === undefined).toBe(twin.ackedAt === undefined)
  // No other thread was read by it.
  expect(readIds(await stored(request, K.later))).toEqual([])
  // A card with nothing else on it: the same key is the card's own Acknowledge, as on any card of three boxes.
  const whole = await openCard(page, tid(K.heat))
  expect(await press(page, whole.getByTestId('org-thread-ack-all'), tid(K.heat))).toBe(200)
  await expect(whole).toHaveAttribute('data-ack-stay', '')
  await expect(combinedOf(whole)).toHaveAttribute('data-combined', '3')
  await fold(whole).click()
  await expect(parts(whole)).toHaveCount(3)
  const done = await stored(request, K.heat)
  expect(!!done.closed || !!done.ackedAt || readIds(done).length === 3, 'the server took the card as acknowledged').toBe(true)
})

test('two unread replies: "Compact replies" asks the agent, whose combined reply is one box; "Undo compact" draws two again', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.menu))
  await expect(boxesOf(card)).toHaveCount(2)
  let menu = await openMenu(page, card)
  await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(0)
  const ran = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/run'), { timeout: 30_000 })
  await menu.getByRole('menuitem', { name: COMPACT_WORDS }).click()
  expect((await ran).status()).toBe(200)
  // Its agent is asked, the card says so, and until it writes one reply the two stay a box each.
  await expect(card.getByTestId('org-thread-write-failed')).toHaveText(COMPACT_ASKED_WORDS)
  await expect(combinedOf(card)).toHaveCount(0)
  await expect(boxesOf(card)).toHaveCount(2)
  expect((await stored(request, K.menu)).compact).toBeUndefined()
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-asked-1280-light.png` })
  // The agent combines them: drawn with the node's next read.
  expect((await agentCombines(request, K.menu)).compacted.length).toBe(1)
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '2', { timeout: 30_000 })
  await expect(boxesOf(card)).toHaveCount(1)
  // The words are the newest reply's own, so the box never says the replies were combined; its fold
  // opens only the reply before it. The key still reads both.
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(SAID[1]!)
  await expect(fold(card)).toHaveText(earlierLabel(1))
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(2))
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-stand-in-closed-1280-light.png` })
  await fold(card).click()
  await expect(parts(card)).toHaveCount(1)
  await expect(parts(card).nth(0)).toContainText(SAID[0]!)
  await expect(card.getByTestId('org-thread-compact-parts')).not.toContainText(SAID[1]!)
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-stand-in-open-1280-light.png` })
  await expect(card.getByTestId('org-thread-write-failed')).toHaveCount(0)
  const combined = await stored(request, K.menu)
  expect(combined.compact?.parts.map((p) => p.id)).toEqual([mid(K.menu, 1), mid(K.menu, 2)])
  expect(readIds(combined)).toEqual([])
  menu = await openMenu(page, card)
  await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(0)
  const undone = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/undo'), { timeout: 30_000 })
  await menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS }).click()
  expect((await undone).status()).toBe(200)
  await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
  await expect(boxesOf(card)).toHaveCount(2)
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(2)
  // Undone: what the thread keeps is the memory of it (which replies he wants separate), with no words; nothing was read.
  const back = await stored(request, K.menu)
  expect(back.compact?.undone).toBe(true)
  expect(back.compact?.text).toBe('')
  expect(readIds(back)).toEqual([])
  // He can ask again, and it is a new record.
  menu = await openMenu(page, card)
  await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('a Compact call the server fails: the card says so in plain words, the line stays while the menu is open, and a second press asks its agent', async ({ page, request }) => {
  await openList(page, [], { width: 1280, height: 900, theme: 'light' })
  const card = await openCard(page, tid(K.fail))
  await expect(boxesOf(card)).toHaveCount(2)
  const line = card.getByTestId('org-thread-write-failed')
  await expect(line).toHaveCount(0)
  // The server's answer to the call is held by the test, then given as a failure (500).
  const run = '**/api/v1/org/threads-compact/run'
  const waiting: Route[] = []
  let failing = false
  const refuse = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The server could not do that.' }) })
  let took: () => void = () => {}
  const asked = new Promise<void>((done) => { took = done })
  await page.route(run, (route) => { if (failing) void refuse(route); else { waiting.push(route); took() } })
  /** The held call, and any after it, answered as a failure. */
  const fail = async () => { failing = true; for (const route of waiting.splice(0)) await refuse(route) }
  let menu = await openMenu(page, card)
  await menu.getByRole('menuitem', { name: COMPACT_WORDS }).click()
  await asked
  // The call is out: the menu's key says so, and its row is off, saying it works.
  await expect(card.getByTestId('org-thread-menu-btn')).toHaveAttribute('aria-busy', 'true')
  menu = await openMenu(page, card)
  const row = menu.getByRole('menuitem', { name: COMPACT_WORDS })
  await expect(row).toBeDisabled()
  await expect(row).toContainText('Working')
  // The failure comes while the menu is open: the card says it on its own line, in plain words.
  await fail()
  await expect(line).toHaveText(COMPACT_FAILED_WORDS)
  await expect(line).toHaveAttribute('role', 'alert')
  expect(await line.textContent()).not.toMatch(/500|error|\{|_/i)
  // Nothing was drawn as done, and nothing was read.
  await expect(combinedOf(card)).toHaveCount(0)
  await expect(boxesOf(card)).toHaveCount(2)
  expect((await stored(request, K.fail)).compact).toBeUndefined()
  // It stays while the menu is open (it used to be taken away the moment it came), and the row is not left busy.
  await framesDrawn(page, 30)
  await expect(menu).toBeVisible()
  await expect(line).toHaveText(COMPACT_FAILED_WORDS)
  await expect(row).toBeEnabled()
  await expect(row).not.toContainText('Working')
  await expect(card.getByTestId('org-thread-menu-btn')).not.toHaveAttribute('aria-busy', 'true')
  // The line and the open menu together (1280 px, light).
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  await page.screenshot({ path: `${STILLS}/compact-failed-line-menu-open-1280-light.png` })
  // Closing the menu leaves it; the card with its line alone.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(line).toHaveText(COMPACT_FAILED_WORDS)
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-failed-line-1280-light.png` })
  const c = (await card.boundingBox())!
  const l = (await line.boundingBox())!
  expect(l.x, 'the line starts inside the card').toBeGreaterThanOrEqual(c.x)
  expect(l.x + l.width, 'the line ends inside the card').toBeLessThanOrEqual(c.x + c.width + 1)
  // Opening the menu again is his next act on the card: the line goes.
  await page.unroute(run)
  menu = await openMenu(page, card)
  await expect(line).toHaveCount(0)
  // The second press goes through: the line says its agent was asked, and the replies stay a box each.
  const ran = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/run'), { timeout: 30_000 })
  await menu.getByRole('menuitem', { name: COMPACT_WORDS }).click()
  expect((await ran).status()).toBe(200)
  await expect(line).toHaveText(COMPACT_ASKED_WORDS)
  await expect(boxesOf(card)).toHaveCount(2)
  expect((await stored(request, K.fail)).compact).toBeUndefined()
})

test('a new reply after the record is its own box after the combined one; the card\'s key reads them all', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.later))
  await expect(boxesOf(card)).toHaveCount(1)
  // The node files an update on the thread, through the thread's own write, as its session.
  await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.later)}`, { reply: LATER, state: 'answered' }, lead.sid)
  await expect(boxesOf(card)).toHaveCount(2, { timeout: 30_000 })
  await expect(boxesOf(card).nth(0)).toHaveAttribute('data-combined', '3')
  const update = boxesOf(card).nth(1)
  await expect(update).not.toHaveAttribute('data-combined')
  await expect(update).toContainText(LATER)
  await expect(update.getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge')
  // The card's key counts all four; the combined box draws its own for its three: no two keys with the same words.
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(4))
  await expect(combinedOf(card).getByTestId('org-thread-compact-ack')).toHaveText(ackRepliesLabel(3))
  const said = await ackKeys(card).allTextContents()
  expect(new Set(said).size).toBe(said.length)
  const drawn = named((await stored(request, K.later)).compact)
  const sent: Array<{ ack_answers?: Array<{ id: string; at: string }> }> = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes(`/threads/${tid(K.later)}`)) sent.push(r.postDataJSON() as { ack_answers?: Array<{ id: string; at: string }> }) })
  expect(await press(page, card.getByTestId('org-thread-ack-all'), tid(K.later))).toBe(200)
  // ONE write naming all four: the record's three parts as each was drawn, and the later reply.
  expect(sent.length).toBe(1)
  const read = sent[0]!.ack_answers ?? []
  expect(read.length).toBe(4)
  for (const p of drawn) expect(read).toContainEqual(p)
  // Every unread reply of the card is named, so the server takes it as the card's Acknowledge.
  const after = await stored(request, K.later)
  expect(!!after.closed || !!after.ackedAt || (readIds(after).length === 3 && !!after.entriesRead?.description), 'the server took all four as read').toBe(true)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
})

test('a card waiting on his decision: the choices are outside the fold and work', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.decide))
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '2')
  const decision = card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  await expect(decision).toHaveCount(1)
  await expect(decision).not.toHaveAttribute('data-combined')
  const options = decision.getByTestId('org-thread-options')
  await expect(options.getByRole('button')).toHaveCount(2)
  await fold(card).click()
  await expect(parts(card)).toHaveCount(2)
  // Nothing of the decision is inside the fold or inside the combined box.
  await expect(combinedOf(card).getByTestId('org-thread-options')).toHaveCount(0)
  // The card's decision answers it, so it draws no key of its own: the combined box has its own.
  await expect(card.getByTestId('org-thread-ack-all')).toHaveCount(0)
  await expect(combinedOf(card).getByTestId('org-thread-compact-ack')).toHaveText(ackRepliesLabel(2))
  // Its own key reads its two replies alone: the box greys in place, the decision is still his.
  expect(await press(page, combinedOf(card).getByTestId('org-thread-compact-ack'), tid(K.decide))).toBe(200)
  await expect(combinedOf(card)).toHaveAttribute('data-ack-stay-box', '')
  await expect(card).not.toHaveAttribute('data-ack-stay')
  await expect(combinedOf(card).getByTestId('org-thread-compact-ack')).toBeHidden()
  const read = await stored(request, K.decide)
  expect(readIds(read).sort()).toEqual([mid(K.decide, 1), mid(K.decide, 2)])
  expect(read.state).toBe('needs')
  await expect(options.getByRole('button')).toHaveCount(2)
  await options.getByRole('button', { name: /Saturday/ }).click()
  await expect.poll(async () => (await stored(request, K.decide)).messages.some((m) => m.text === OPTIONS[0]!.label), { timeout: 30_000 }).toBe(true)
})

/** Every reply box of the card that waits for him has its own Acknowledge, pressable: none is left without a key. */
async function everyReplyHasItsKey(card: Locator, replies: number): Promise<void> {
  const waiting = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"][data-ack-id]:not([data-ack-stay-box])')
  await expect(waiting).toHaveCount(replies)
  for (let i = 0; i < replies; i++) {
    await expect(waiting.nth(i)).not.toHaveAttribute('data-combined')
    await expect(waiting.nth(i).getByTestId('org-thread-entry-ack')).toBeVisible()
    await expect(waiting.nth(i).getByTestId('org-thread-entry-ack')).toBeEnabled()
  }
}

test('an older part read elsewhere: the fold says one fewer and stays open; a second: the card is as without a record', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.read))
  await expect(fold(card)).toHaveText(combinedLabel(3))
  const refs = named((await stored(request, K.read)).compact)
  // He has the fold open when a part is read.
  await fold(card).click()
  await expect(parts(card)).toHaveCount(3)
  // The oldest, read through the thread's own write, as another screen sends it.
  await send(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.read)}`, { ack_answers: [refs[0]] })
  await expect(fold(card)).toHaveText(combinedLabel(2), { timeout: 30_000 })
  // The fold did not close under him: it is the same box, in the place of the newest reply.
  await expect(fold(card)).toHaveAttribute('aria-expanded', 'true')
  await expect(parts(card)).toHaveCount(2)
  await expect(parts(card).nth(0)).toContainText(SAID[2]!)
  await expect(parts(card).nth(1)).toContainText(SAID[1]!)
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(2))
  await expect(boxesOf(card)).toHaveCount(1)
  // The one he read is where a read reply is: behind Earlier.
  await expect(card.getByTestId('org-thread-history').getByTestId('org-thread-count')).toHaveText('1')
  await send(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.read)}`, { ack_answers: [refs[1]] })
  // Fewer than two parts left: no combined box, the last reply its own box with its own Acknowledge.
  await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
  await expect(fold(card)).toHaveCount(0)
  await expect(boxesOf(card)).toHaveCount(1)
  await expect(boxesOf(card).first()).toContainText(SAID[2]!)
  await expect(card).not.toContainText(COMBINED_TEXT)
  await everyReplyHasItsKey(card, 1)
  // The record is still stored: only the drawing ignores it.
  expect((await stored(request, K.read)).compact?.parts.length).toBe(3)
})

test('the NEWEST part read elsewhere: the combined box goes, each reply left is its own box with its own key', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.newest))
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
  const refs = named((await stored(request, K.newest)).compact)
  await send(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.newest)}`, { ack_answers: [refs[2]] })
  // The combined words led with that reply: with it read they stand for nothing drawn, so the card is as without a record.
  await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
  await expect(fold(card)).toHaveCount(0)
  await expect(card).not.toContainText(COMBINED_TEXT)
  // A formal thread (threads_conversation_status, on with every experiment) is ONE time line, oldest
  // first, read or not (thread-card-boxes-model.ts timeLineOf): the newest, read, stays in its place
  // at the end with no Acknowledge, and nothing is behind Load earlier (no read box is older than
  // every box shown). The two left unread are each their own box with their own key.
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(boxesOf(card).nth(0)).toContainText(SAID[0]!)
  await expect(boxesOf(card).nth(1)).toContainText(SAID[1]!)
  await expect(boxesOf(card).nth(2)).toContainText(SAID[2]!)
  await expect(boxesOf(card).nth(2).getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await everyReplyHasItsKey(card, 2)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(2))
  await expect(card.getByTestId('org-thread-history')).toHaveCount(0)
  // The record is stored still, and only that reply was read.
  const after = await stored(request, K.newest)
  expect(after.compact?.parts.length).toBe(3)
  expect(readIds(after)).toEqual([mid(K.newest, 3)])
  // Nothing of it in the menu to undo; the two left can be combined when he asks.
  const menu = await openMenu(page, card)
  await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('the newest part written anew by the node: the combined box goes, every reply its own box with its own key', async ({ page, request }) => {
  await openList(page)
  const card = await openCard(page, tid(K.anew))
  // Two answers and the node's update, combined: the update is the newest of the three.
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await expect(boxesOf(card)).toHaveCount(1)
  await fold(card).click()
  await expect(parts(card)).toHaveCount(3)
  await expect(parts(card).nth(0)).toContainText(UPDATE)
  // The node writes its update anew, through the thread's own write, as its session.
  await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.anew)}`, { reply: UPDATE_ANEW, state: 'answered' }, lead.sid)
  await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
  await expect(fold(card)).toHaveCount(0)
  await expect(card).not.toContainText(COMBINED_TEXT)
  // The two answers and the update as it reads now, each a box of its own with its own Acknowledge.
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(boxesOf(card).nth(0)).toContainText(SAID[0]!)
  await expect(boxesOf(card).nth(1)).toContainText(SAID[1]!)
  await expect(boxesOf(card).nth(2)).toContainText(UPDATE_ANEW)
  await everyReplyHasItsKey(card, 3)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
  // Nothing was read by it.
  expect(readIds(await stored(request, K.anew))).toEqual([])
})

test('his Follow up in the card\'s field, filed under the combined box, reads the newest reply alone: no reply is left without a key', async ({ page, request }) => {
  // The server files his words with the box they follow, and reads that box, with this switch (held for this test alone).
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_box_input: true })
  try {
    await openList(page)
    const card = await openCard(page, tid(K.follow))
    await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
    // The card's one field after its last box (thread-card-field.tsx): the combined box draws none, and a send
    // from the card's field files under it, the newest box (data-files-under, read at the send).
    await expect(combinedOf(card).locator('textarea')).toHaveCount(0)
    const own = card.locator('.org-thread-follow.is-card-field')
    await expect(own).toHaveAttribute('data-files-under', (await combinedOf(card).getAttribute('data-entry'))!)
    const field = own.getByTestId('org-thread-follow-input')
    await expect(field).toBeVisible()
    await field.click()
    await page.keyboard.type(FOLLOW)
    await page.keyboard.press('Enter')
    // His words read the newest reply, the one the field stands under: it greys in its own box, saying so.
    const newest = card.locator(`[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"][data-ack-id="${mid(K.follow, 3)}"]`)
    await expect(newest).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
    await expect(newest).not.toHaveAttribute('data-combined')
    await expect(newest.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
    await expect(newest).toContainText(SAID[2]!)
    // The card is drawn without the record: no combined box, no words of it.
    await expect(combinedOf(card)).toHaveCount(0)
    await expect(fold(card)).toHaveCount(0)
    await expect(card).not.toContainText(COMBINED_TEXT)
    // Each reply he has not read is a box of its own with its own Acknowledge: none is left without a key.
    await everyReplyHasItsKey(card, 2)
    const left = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"][data-ack-id]:not([data-ack-stay-box])')
    await expect(left.nth(0)).toContainText(SAID[0]!)
    await expect(left.nth(1)).toContainText(SAID[1]!)
    // His words are on the card, once: in the line under the field while the greyed reply stands, no box of their own (351bc05e0c).
    await expect(own.getByTestId('org-thread-sending')).toContainText(FOLLOW)
    await expect(card.getByText(FOLLOW)).toHaveCount(1)
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    await card.screenshot({ path: `${STILLS}/compact-follow-up-1440-light.png` })
    // The server read exactly the newest reply; the two others are still his to read.
    await expect.poll(async () => readIds(await stored(request, K.follow)).filter((id) => [1, 2, 3].some((i) => id === mid(K.follow, i))), { timeout: 30_000 }).toEqual([mid(K.follow, 3)])
    // A key of a reply left works: its own Acknowledge reads that reply alone.
    expect(await press(page, left.nth(0).getByTestId('org-thread-entry-ack'), tid(K.follow))).toBe(200)
    await expect.poll(async () => readIds(await stored(request, K.follow)).filter((id) => [1, 2, 3].some((i) => id === mid(K.follow, i))).sort(), { timeout: 30_000 }).toEqual([mid(K.follow, 1), mid(K.follow, 3)])
  } finally {
    await release(request)
  }
})

test('Undo of a record replaced since: the card says the replies were combined again and shows the newer version; a second Undo works', async ({ page, request }) => {
  await openList(page, [], { width: 1280, height: 900, theme: 'light' })
  const card = await openCard(page, tid(K.stale))
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
  const first = (await stored(request, K.stale)).compact!
  // The page's reads of the node are held: it goes on drawing the record it has while the server gets a newer one.
  const reads = await holdReads(page, lead.task)
  const node = { node: lead.task, thread: tid(K.stale) }
  expect((await send<{ undone: boolean }>(request, 'post', '/api/v1/org/threads-compact/undo', node)).undone).toBe(true)
  expect((await send<{ compacted: unknown[] }>(request, 'post', '/api/v1/org/threads-compact/run', { ...node, keep: 'latest' })).compacted.length).toBe(1)
  const newer = (await stored(request, K.stale)).compact!
  expect(newer.undone).toBeFalsy()
  expect(newer.at).not.toBe(first.at)
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
  // His Undo names the record he sees: the server refuses it and changes nothing.
  const line = card.getByTestId('org-thread-write-failed')
  let menu = await openMenu(page, card)
  const refused = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/undo'), { timeout: 30_000 })
  await menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS }).click()
  const answer = await refused
  expect(answer.status()).toBe(409)
  expect(answer.request().postDataJSON()).toEqual({ ...node, at: first.at })
  // Said on the card, in plain words; the menu's key is not left busy.
  await expect(line).toHaveText(UNDO_COMPACT_STALE_WORDS)
  expect(await line.textContent()).not.toMatch(/409|stale|error|\{|_/i)
  await expect(card.getByTestId('org-thread-menu-btn')).not.toHaveAttribute('aria-busy', 'true')
  expect((await stored(request, K.stale)).compact).toEqual(newer)
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-undo-stale-line-1280-light.png` })
  // The page's reads go on: the card shows the newer version (the newest reply's own words).
  await reads.release()
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(SAID[2]!, { timeout: 30_000 })
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  // A second Undo names the newer record and takes it off: three boxes, nothing read.
  menu = await openMenu(page, card)
  await expect(line).toHaveCount(0)
  const undone = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/undo'), { timeout: 30_000 })
  await menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS }).click()
  const took = await undone
  expect(took.status()).toBe(200)
  expect(took.request().postDataJSON()).toEqual({ ...node, at: newer.at })
  await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
  await expect(boxesOf(card)).toHaveCount(3)
  await everyReplyHasItsKey(card, 3)
  const back = await stored(request, K.stale)
  expect(back.compact?.undone).toBe(true)
  expect(readIds(back)).toEqual([])
})

test('a record Walnut wrote by itself is not drawn while the card is in view, and is once it left the view', async ({ page, request }) => {
  // The page's reads of the node carry no record for this thread at first: as before Walnut combined it.
  const reads = `**/api/v1/tasks/${lead.task}/threads**`
  let strip = true
  await page.route(reads, async (route) => {
    if (route.request().method() !== 'GET' || !strip) return route.fallback()
    // Whole every time: the page's `known` digest would have the server answer "unchanged", and the rewrite below never read.
    const res = await fetchWholeThreads(route)
    const body = (await res.json()) as { threads?: Array<Record<string, unknown>>; thread?: Record<string, unknown> }
    for (const t of [...(body.threads ?? []), ...(body.thread ? [body.thread] : [])]) if (t.id === tid(K.auto)) delete t.compact
    await route.fulfill({ response: res, json: body })
  })
  await openList(page)
  const card = await openCard(page, tid(K.auto))
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(combinedOf(card)).toHaveCount(0)
  // Now the record arrives with the node's next read, started by a change elsewhere on the node.
  strip = false
  const title = `Seed trays renamed ${STAMP}`
  const read = page.waitForResponse(async (r) => {
    if (r.request().method() !== 'GET' || !/\/api\/v1\/tasks\/[^/]+\/threads(\?|$)/.test(r.url()) || !r.ok()) return false
    const body = (await r.json().catch(() => ({}))) as { threads?: Array<{ id: string; compact?: { auto?: boolean } }> }
    return !!body.threads?.find((t) => t.id === tid(K.auto))?.compact?.auto
  }, { timeout: 60_000 })
  await send(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${tid(K.fill4)}`, { title })
  await read
  await expect(page.locator(cardSel(tid(K.fill4)))).toContainText(title, { timeout: 30_000 })
  await framesDrawn(page, 10)
  // In front of him: the card is as it was, three boxes.
  expect(await shownPx(card), 'part of the card is in front of him').toBeGreaterThan(100)
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(combinedOf(card)).toHaveCount(0)
  // The card leaves his view: the record is taken, and it is the combined box when he comes back.
  await page.locator(cardSel(tid(K.fill4))).evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await expect.poll(() => card.evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom <= 0 || r.top >= window.innerHeight }), { timeout: 10_000 }).toBe(true)
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3', { timeout: 15_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(boxesOf(card)).toHaveCount(1)
  await expect(fold(card)).toHaveText(combinedLabel(3))
  await page.unroute(reads)
})

test('the card of a task below: one combined box, its fold, and the card\'s key reads the three', async ({ page, request }) => {
  // The lead's list holds cards of the tasks below it with this switch (held for this test alone).
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_pop_up: true })
  try {
    const id = tid(K.below)
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === id) ?? false, { timeout: 30_000 }).toBe(true)
    await openList(page)
    const card = await openCard(page, id)
    await expect(card).toHaveClass(/\bis-popped\b/)
    // One box where three replies stand, then his question on its way.
    await expect(combinedOf(card)).toHaveCount(1)
    await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
    await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(COMBINED_TEXT)
    await expect(boxesOf(card).filter({ hasText: SAID[0]! })).toHaveCount(0)
    await expect(fold(card)).toHaveText(combinedLabel(3))
    await expect(fold(card)).toHaveAttribute('aria-expanded', 'false')
    // ONE key reads the three: the card's own, no second key with the same words.
    await expect(ackKeys(card)).toHaveText([ackRepliesLabel(3)])
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
    await expect(card.getByTestId('org-thread-compact-ack')).toHaveCount(0)
    // Its own menu, as on the lead's own cards: nothing left to combine, the record can be undone.
    const menu = await openMenu(page, card)
    await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(0)
    await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(1)
    // Nothing of the layers: they move only the lead's own threads.
    await expect(menu.getByRole('menuitem', { name: /Move under|Ungroup/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // The fold: the three replies whole, newest first, nothing to press inside.
    await fold(card).click()
    await expect(parts(card)).toHaveCount(3)
    await expect(parts(card).nth(0)).toContainText(SAID[2]!)
    await expect(parts(card).nth(2)).toContainText(SAID[0]!)
    await expect(card.getByTestId('org-thread-compact-parts').locator('button, textarea, input, [contenteditable="true"]')).toHaveCount(0)
    await arrowSettled(card)
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    await card.screenshot({ path: `${STILLS}/compact-below-open-1440-light.png` })
    // The key: one write naming exactly the three, the card greys in place, still the one combined box.
    const sent: Array<{ ack_answers?: Array<{ id: string; at: string }> }> = []
    page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes(`/threads/${id}`)) sent.push(r.postDataJSON() as { ack_answers?: Array<{ id: string; at: string }> }) })
    expect(await press(page, card.getByTestId('org-thread-ack-all'), id)).toBe(200)
    expect(sent.length).toBe(1)
    expect(sent[0]!.ack_answers).toEqual([0, 1, 2].map((i) => ref(K.below, i, 28)))
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
    await expect(parts(card)).toHaveCount(3)
    await expect(card.getByTestId('org-thread-compact-part-acked')).toHaveCount(3)
  } finally {
    await release(request)
  }
})

test('the card of a task below: its own menu asks the agent of its task, a combined reply is drawn and undone; a failed call is said on the card', async ({ page, request }) => {
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_pop_up: true })
  try {
    const id = tid(K.belowMenu)
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === id) ?? false, { timeout: 30_000 }).toBe(true)
    await openList(page)
    const card = await openCard(page, id)
    await expect(card).toHaveClass(/\bis-popped\b/)
    // Its two replies, then his question on its way: a box of its own, which no compact takes.
    await expect(boxesOf(card)).toHaveCount(3)
    await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(2)
    const line = card.getByTestId('org-thread-write-failed')
    await expect(line).toHaveCount(0)
    // The first call is failed by the test (500): the card says so in plain words, and nothing changes.
    const run = '**/api/v1/org/threads-compact/run'
    await page.route(run, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The server could not do that.' }) }))
    let menu = await openMenu(page, card)
    await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(0)
    await menu.getByRole('menuitem', { name: COMPACT_WORDS }).click()
    await expect(line).toHaveText(COMPACT_FAILED_WORDS)
    await expect(line).toHaveAttribute('role', 'alert')
    expect(await line.textContent()).not.toMatch(/500|error|\{|_/i)
    await expect(combinedOf(card)).toHaveCount(0)
    await expect(boxesOf(card)).toHaveCount(3)
    expect((await stored(request, K.belowMenu, below.task)).compact).toBeUndefined()
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    await card.screenshot({ path: `${STILLS}/compact-below-failed-line-1440-light.png` })
    const c = (await card.boundingBox())!
    const l = (await line.boundingBox())!
    expect(l.x, 'the line starts inside the card').toBeGreaterThanOrEqual(c.x)
    expect(l.x + l.width, 'the line ends inside the card').toBeLessThanOrEqual(c.x + c.width + 1)
    await page.unroute(run)
    // Opening the menu again takes the line away; the second press asks the agent of the task below.
    menu = await openMenu(page, card)
    await expect(line).toHaveCount(0)
    const ran = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/run'), { timeout: 30_000 })
    await menu.getByRole('menuitem', { name: COMPACT_WORDS }).click()
    const answer = await ran
    expect(answer.status()).toBe(200)
    // The call names the lead whose list he reads and the task whose card it is (`owner`, web/src/api/thread-owner.ts):
    // the server asks for it on the task below, where it lives, never on a record of the lead by that id.
    expect(answer.request().postDataJSON()).toEqual({ node: lead.task, thread: id, owner: below.task })
    // That task has no session: nobody was asked, the card says why, and nothing changed.
    await expect(line).toHaveText(COMPACT_NO_SESSION_WORDS)
    await expect(boxesOf(card)).toHaveCount(3)
    expect((await stored(request, K.belowMenu, below.task)).compact).toBeUndefined()
    // Its replies are combined on the task below: the record comes with the lead's next read (that change is told to the lists above it).
    expect((await agentCombines(request, K.belowMenu, below.task)).compacted.length).toBe(1)
    await expect(combinedOf(card)).toHaveAttribute('data-combined', '2', { timeout: 30_000 })
    await expect(boxesOf(card)).toHaveCount(2)
    // The words are the newest reply's own.
    await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(SAID[1]!)
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(2))
    const combined = await stored(request, K.belowMenu, below.task)
    expect(combined.compact?.parts.map((p) => p.id)).toEqual([mid(K.belowMenu, 1), mid(K.belowMenu, 2)])
    expect(readIds(combined)).toEqual([])
    // Its menu now: nothing left to combine, Undo offered (a still with the menu open).
    menu = await openMenu(page, card)
    await expect(menu.getByRole('menuitem', { name: COMPACT_WORDS })).toHaveCount(0)
    await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toHaveCount(1)
    await framesDrawn(page, 6)
    await page.screenshot({ path: `${STILLS}/compact-below-menu-open-1440-light.png` })
    const undone = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/undo'), { timeout: 30_000 })
    await menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS }).click()
    const back = await undone
    expect(back.status()).toBe(200)
    expect(back.request().postDataJSON()).toMatchObject({ node: lead.task, thread: id, owner: below.task })
    await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
    await expect(boxesOf(card)).toHaveCount(3)
    await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(2)
    const after = await stored(request, K.belowMenu, below.task)
    expect(after.compact?.undone).toBe(true)
    expect(readIds(after)).toEqual([])
  } finally {
    await release(request)
  }
})

test('the card of a task below at 390 px wide and dark: its menu opens inside the window and its Undo works', async ({ page, request }) => {
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_pop_up: true })
  try {
    const id = tid(K.belowNarrow)
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === id) ?? false, { timeout: 30_000 }).toBe(true)
    await openList(page, [], { ...V, theme: 'dark' })
    const card = await openCard(page, id)
    await page.setViewportSize({ width: 390, height: 844 })
    await framesDrawn(page, 10)
    await page.getByTestId('org-rail-fullscreen').click()
    await expect(page.getByTestId('org-rail')).toHaveAttribute('data-fullscreen', '1')
    await framesDrawn(page, 10)
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect(card).toHaveClass(/\bis-popped\b/)
    await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
    const button = card.getByTestId('org-thread-menu-btn')
    const b = (await button.boundingBox())!
    const c = (await card.boundingBox())!
    expect(b.x + b.width, 'the menu button is inside the card').toBeLessThanOrEqual(c.x + c.width + 1)
    const menu = await openMenu(page, card)
    const m = (await menu.boundingBox())!
    expect(m.x, 'the menu starts inside the window').toBeGreaterThanOrEqual(0)
    expect(m.x + m.width, 'the menu ends inside the window').toBeLessThanOrEqual(390 + 1)
    await expect(menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS })).toBeVisible()
    await framesDrawn(page, 6)
    await page.screenshot({ path: `${STILLS}/compact-below-menu-open-390-dark.png` })
    const undone = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/api/v1/org/threads-compact/undo'), { timeout: 30_000 })
    await menu.getByRole('menuitem', { name: UNDO_COMPACT_WORDS }).click()
    expect((await undone).status()).toBe(200)
    await expect(combinedOf(card)).toHaveCount(0, { timeout: 30_000 })
    // Its three replies apart again, each with its own key, and his question on its way.
    await expect(boxesOf(card)).toHaveCount(4)
    await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(3)
    expect((await stored(request, K.belowNarrow, below.task)).compact?.undone).toBe(true)
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    await card.screenshot({ path: `${STILLS}/compact-below-undone-390-dark.png` })
  } finally {
    await release(request)
  }
})

for (const narrow of [{ theme: 'dark', k: K.still }, { theme: 'light', k: K.light }] as const) test(`390 px wide and ${narrow.theme}: the combined box closed, open and greyed`, async ({ page }) => {
  // Opened wide (the sidebar leads to the node), then narrowed.
  await openList(page, [], { ...V, theme: narrow.theme })
  // A card of one plain reply box, to compare with.
  const plain = await openCard(page, tid(K.fill2))
  const card = await openCard(page, tid(narrow.k))
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 10)
  // The list full screen, as he reads Threads on a narrow window, and tall enough to show a card whole in one still.
  await page.getByTestId('org-rail-fullscreen').click()
  await expect(page.getByTestId('org-rail')).toHaveAttribute('data-fullscreen', '1')
  await page.setViewportSize({ width: 390, height: 1500 })
  await framesDrawn(page, 10)
  const shot = async (name: string) => {
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.mouse.move(0, 0)
    await arrowSettled(card)
    await framesDrawn(page, 6)
    await card.screenshot({ path: `${STILLS}/${name}-390-${narrow.theme}.png` })
  }
  /** Nothing of the card runs out of it sideways, and the fold, the Acknowledge keys and a greyed box's word never overlap. */
  const fits = async (where: string) => {
    const c = (await card.boundingBox())!
    expect(c.x, `${where}: the card starts inside the window`).toBeGreaterThanOrEqual(0)
    expect(c.x + c.width, `${where}: the card ends inside the window`).toBeLessThanOrEqual(390 + 1)
    const out = await card.evaluate((el) => {
      const c = el.getBoundingClientRect()
      const past = Array.from(el.querySelectorAll('*')).flatMap((e) => {
        const r = e.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0 || (r.right <= c.right + 1 && r.left >= c.left - 1)) return []
        return [`${e.tagName.toLowerCase()}.${String(e.getAttribute('class') ?? '')}[${e.getAttribute('data-testid') ?? ''}] ${Math.round(r.left)}..${Math.round(r.right)} of ${Math.round(c.left)}..${Math.round(c.right)}`]
      })
      return { past: past.slice(0, 8), spare: el.scrollWidth - el.clientWidth }
    })
    expect(out.past, `${where}: nothing runs out sideways`).toEqual([])
    // A card's own scroll width is a few pixels over its width whatever it holds: the combined box adds none.
    expect(out.spare, `${where}: no more sideways scroll than a card of one plain box`).toBeLessThanOrEqual(await plain.evaluate((el) => el.scrollWidth - el.clientWidth))
    const boxes = await card.locator('[data-testid="org-thread-compact-fold"]:visible, [data-testid="org-thread-compact-ack"]:visible, [data-testid="org-thread-ack-all"]:visible, [data-testid="org-thread-entry-ack"]:visible, .thread-ack-stay-label:visible').evaluateAll((all) => all.filter((e) => !all.some((o) => o !== e && o.contains(e))).map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, name: (e.textContent ?? e.getAttribute('aria-label') ?? '').trim() } }).filter((r) => r.w > 0 && r.h > 0))
    for (const [i, p] of boxes.entries()) for (const q of boxes.slice(i + 1)) {
      const apart = p.x + p.w <= q.x + 0.5 || q.x + q.w <= p.x + 0.5 || p.y + p.h <= q.y + 0.5 || q.y + q.h <= p.y + 0.5
      expect(apart, `${where}: "${p.name}" and "${q.name}" do not overlap`).toBe(true)
    }
    for (const b of boxes) expect(b.x + b.w, `${where}: "${b.name}" inside the card`).toBeLessThanOrEqual(c.x + c.width + 1)
  }
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await expect(ackKeys(card)).toHaveText([ackRepliesLabel(3)])
  await fits('closed')
  await shot('compact-closed')
  await fold(card).click()
  await expect(parts(card)).toHaveCount(3)
  // The fold's replies are set in from the combined words.
  const words = (await combinedOf(card).getByTestId('org-thread-compact-words').boundingBox())!
  const part = (await parts(card).first().boundingBox())!
  expect(part.x, 'the replies are set in').toBeGreaterThan(words.x + 4)
  expect(part.x + part.width, 'and end inside the box').toBeLessThanOrEqual(words.x + words.width + 1)
  await fits('open')
  await shot('compact-open')
  expect(await press(page, card.getByTestId('org-thread-ack-all'), tid(narrow.k))).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(parts(card)).toHaveCount(3)
  // Each reply says "Acknowledged" after its head line, inside the card's width.
  await expect(card.getByTestId('org-thread-compact-part-acked')).toHaveCount(3)
  await fits('greyed')
  await shot('compact-greyed-open')
  await fold(card).click()
  await expect(parts(card)).toHaveCount(0)
  await shot('compact-greyed')
})

test('a compact he undid stays apart: a newer record names only the other replies, and his two stay a box each', async ({ page, request }) => {
  const id = tid(K.apart)
  const his = [ref(K.apart, 0, 46), ref(K.apart, 1, 46)]
  const others = [ref(K.apart, 2, 46), ref(K.apart, 3, 46)]
  // From the start: four unread replies and the memory of his Undo over the first two; nothing is combined.
  const before = await stored(request, K.apart)
  expect(before.compact?.undone).toBe(true)
  expect(named(before.compact)).toEqual(his)
  await openList(page)
  const card = await openCard(page, id)
  await expect(boxesOf(card)).toHaveCount(4)
  await expect(combinedOf(card)).toHaveCount(0)
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(4)
  // A session asks the server to combine this thread (never his own ask): the route's real answer.
  const ran = await agentCombines(request, K.apart)
  expect(ran.compacted.map((c) => [c.thread, c.parts])).toEqual([[id, 2]])
  // The record names only the two replies outside what he undid, and keeps his two beside it.
  const after = await stored(request, K.apart)
  expect(after.compact?.undone).toBeFalsy()
  expect(named(after.compact)).toEqual(others)
  expect((after.compact?.apart ?? []).map(({ id: part, at: when }) => ({ id: part, at: when }))).toEqual(his)
  expect(ran.compacted[0]!.at).toBe(after.compact?.at)
  expect(readIds(after)).toEqual([])
  // The card: his two replies each a box of its own, in time order, then ONE combined box of two.
  await expect(boxesOf(card)).toHaveCount(3, { timeout: 30_000 })
  await expect(boxesOf(card).nth(0)).toContainText(SAID[0]!)
  await expect(boxesOf(card).nth(1)).toContainText(SAID[1]!)
  for (const i of [0, 1]) {
    await expect(boxesOf(card).nth(i)).not.toHaveAttribute('data-combined')
    await expect(boxesOf(card).nth(i).getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge')
  }
  await expect(boxesOf(card).nth(2)).toHaveAttribute('data-combined', '2')
  // The words are the newest reply's own, so the fold says the one before it.
  await expect(fold(card)).toHaveText(earlierLabel(1))
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(LATER)
  // The fold holds the reply before the one shown, and neither of his.
  await fold(card).click()
  await expect(parts(card)).toHaveCount(1)
  await expect(parts(card).nth(0)).toContainText(SAID[2]!)
  await expect(card.getByTestId('org-thread-compact-parts')).not.toContainText(LATER)
  await expect(card.getByTestId('org-thread-compact-parts')).not.toContainText(SAID[0]!)
  await expect(card.getByTestId('org-thread-compact-parts')).not.toContainText(SAID[1]!)
  // The keys: the card's reads all four, the combined box its two, his two each their own; no two with the same words.
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(4))
  await expect(combinedOf(card).getByTestId('org-thread-compact-ack')).toHaveText(ackRepliesLabel(2))
  const said = await ackKeys(card).allTextContents()
  expect(said.filter((w) => w === 'Acknowledge').length).toBe(2)
  expect(new Set(said.filter((w) => w !== 'Acknowledge')).size).toBe(said.length - 2)
  await arrowSettled(card)
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-apart-open-1440-light.png` })
  // The combined box's own key reads exactly its two: his two stay unread, each still with its key.
  const sent: Array<{ ack_answers?: Array<{ id: string; at: string }> }> = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes(`/threads/${id}`)) sent.push(r.postDataJSON() as { ack_answers?: Array<{ id: string; at: string }> }) })
  expect(await press(page, combinedOf(card).getByTestId('org-thread-compact-ack'), id)).toBe(200)
  expect(sent.length).toBe(1)
  expect(sent[0]!.ack_answers).toEqual(others)
  expect(readIds(await stored(request, K.apart))).toEqual([mid(K.apart, 3), mid(K.apart, 4)])
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(2)
})

test('a fallback card whose older reply holds the newest one: the newest reply drawn once, the fold its own words', async ({ page }) => {
  await openList(page)
  const card = await openCard(page, tid(K.held))
  await expect(combinedOf(card)).toHaveAttribute('data-combined', '3')
  await expect(combinedOf(card).getByTestId('org-thread-compact-words')).toHaveText(SAID[2]!)
  await expect(fold(card)).toHaveText(earlierLabel(2))
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-held-closed-1280-light.png` })
  await fold(card).click()
  await expect(parts(card)).toHaveCount(2)
  await expect(parts(card).nth(0)).toContainText(SAID[1]!)
  await expect(parts(card).nth(0)).not.toContainText(SAID[2]!)
  await expect(parts(card).nth(1)).toContainText(SAID[0]!)
  // The newest reply once on the whole card.
  const said = await combinedOf(card).innerText()
  expect(said.split(SAID[2]!).length - 1).toBe(1)
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  await card.screenshot({ path: `${STILLS}/compact-held-open-1280-light.png` })
})
