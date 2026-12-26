/**
 * A card waiting on his decision, under production's switches (all of them on), seeded through the
 * real routes (a task, its session, its report) with the stored threads written as a node's file:
 *
 * Every decision is one box (round 2, B1): its question where the title does not say it, its
 * description, its choices and its own field ("Reply to this decision…"), the card's tools outside
 * it in the card's foot, and no general "Reply..." field anywhere on the card (S1).
 *  X. a task's ask on a thread whose summary is the node's words for the decision (long), three
 *     options, no follow-ups: the question once (the title says it), the summary once in the decision
 *     box above the options, nothing under its field, Snooze in the foot;
 *  Y. a task's ask with a detail and two follow-ups he typed in its field, the first read, the second
 *     unread: no flat text, the read answer behind Earlier, the unread one a box with no field (one
 *     field per card, 2026-12-19), then the decision box with the ask's detail (B2) and the card's one
 *     field, his bubble without the frame; his words in that field keep it, its words and the focus
 *     while the held ask goes a step behind and back, and over a reload; a question typed in the decision's own field is
 *     his reply (greyed in place saying "Replied" for the stay while the server holds it as
 *     working; then, its word Working, kept in the group it was drawn in while its turn runs and
 *     until his next input in the list, nothing above the box he typed in moving; then in the group
 *     its stored word names; back in Needs you when the task asks again), and
 *     after the re-ask the card holds the decision with its one field there, none in a box (review P4);
 *  N. card V: a thread's own decision (no held ask), old exchanges read, his follow-up typed in its
 *     description box and answered: the decision box first (asked before it) with its question, its
 *     choices and its own field (the card's one), the answer box with an Acknowledge and no field, the
 *     tools in the card's foot; words typed in the decision's field stay there through a remount,
 *     never in the follow-up box (C3);
 *  Z. a card in its review group with an update of the node's and an answered reply, then the task
 *     asks: the same two boxes in the same order and place, the card's one field moving from the newest
 *     box into the decision box after them (B3); the foot keeps Snooze, Watch and the menu (review P3);
 *  W. a task's ask with a detail, then the node's reply on its thread: the reply is the description,
 *     drawn as the chat draws it (headings, lists), and the ask's detail is not drawn;
 *  a letter decision and a Board choice: each one decision box with its buttons and its own field,
 *     the tools outside it (review P5).
 * Then Earlier opened, 800 px, a reload, and box input off. With threads_decision_boxes (Part 2): X's
 * description is its first box (no field, no Acknowledge), the choices and the decision's own field
 * at the bottom, and X folded; on Y a question typed in that field is a new box at the end.
 * Threads stay in their files here (threads_sqlite off): the store under the same API. `DECISION_STILLS` names the folder for
 * the stills, `DECISION_TAG` their prefix (before, part1, a), `DECISION_BOXES=1` turns
 * threads_decision_boxes on, `DECISION_WALK=0` takes the stills alone (a build without the fix).
 * Invented gardening data. Condition waits only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { gates as gateFiles, sayDirective } from './card-stream-helpers'
import { endTimer } from './thread-leave-stay-helpers'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'
import { onShownPage } from './shown-page-helpers'
import { headOf, type ThreadGroup } from '../../../src/core/org/thread-groups'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.DECISION_STILLS ?? 'test-results/decision-stills'
const TAG = process.env.DECISION_TAG ?? 'part1'
const WALK = process.env.DECISION_WALK !== '0'
const PART2 = process.env.DECISION_BOXES === '1'
/** Production's switches as of 2026-12-07, every one on. */
const PRODUCTION = ['every_experiment', 'sessions_attach_read_on', 'threads_ack_stays', 'threads_ask_is_needs', 'threads_box_input', 'threads_card_boxes', 'threads_card_check', 'threads_card_full', 'threads_card_stream', 'threads_card_whole', 'threads_close_motion', 'threads_close_settled', 'threads_done_group', 'threads_done_has_result', 'threads_feed_stable', 'threads_fold_by_state', 'threads_hand_quoted', 'threads_layers', 'threads_layers_auto', 'threads_line_words_current', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up', 'threads_reply_is_card', 'threads_reply_tag', 'threads_sqlite']
const FLAGS: Record<string, boolean> = { ...Object.fromEntries(PRODUCTION.map((f) => [f, true])), threads_sqlite: false, threads_decision_boxes: PART2 }
const START = 'snapshot-clean-turn:Started.'
/** The head's word while his choice is waited on: every experiment is on here, threads_conversation_status with it (thread-status5.ts STATUS5_WORDS). */
const DECIDE_WORD = 'Needs you'

const X_TITLE = `Should the compost go on the vegetable beds this week, or wait ${STAMP}?`
const X_ASK = `Spread the compost on the vegetable beds this week, or wait ${STAMP}?`
const X_MORE = 'The left bin has sat since August at 60 degrees; the right bin is still green. The log is in notes/compost.md.'
const X_REPLY = [
  'The compost in the left bin is ready: it has sat since August and held 60 degrees for weeks, and the log in notes/compost.md shows it cooled last Tuesday. The right bin is still green and needs another month.',
  'Spreading this week feeds the vegetable beds before the first frost and frees the left bin for the autumn leaves. It takes a morning with the wheelbarrow, two inches on each bed, watered in.',
  'Waiting keeps both bins full until March: the leaves and clippings then have nowhere to go, and the beds start the spring hungry. Either way the right bin stays as it is.',
].join('\n\n')
const Y_ASK = `Spread the tomato beds now or wait for spring ${STAMP}?`
const Y_OPTIONS = [{ id: 'now', label: 'Spread it now', recommended: true }, { id: 'spring', label: 'Wait for spring' }]
const TOMATO = 'Spread it on the tomato beds first, two inches deep, then water it in well so it settles before the next frost comes.'
const BEANS = 'The bean rows can take what is left, but only after the last frost, or the young roots burn in the fresh heat of it.'
const Y_MORE = 'The beds were dug last week; the compost bin is full and the frost is due in ten days.'
const FROST_HEAD = 'A hard frost is likely on Friday night,'
const FROST_TAIL = ' so spread the compost before Thursday and water it in.'
/** The latest line Y's answer writes on the card (its head drew none before). */
const Y_LATEST = 'A hard frost is likely on Friday night'
const frame = (ask: string, words: string) => `Answer to "${ask}": ${words}`
const Z_UPDATE = 'The rain barrels are full and the overflow runs onto the path; the second barrel needs a new tap before it can be moved.'
const Z_ANSWER = 'Put the new barrel by the shed: the roof there drains the most, and the path stays dry.'
const Z_ASK = `Buy a third rain barrel for the shed ${STAMP}?`
const N_DESC = [
  'The seed trays for the spring: **deep trays** hold more soil and the seedlings root better; **flat trays** fit the lower shelf and cost less.',
  '- Deep: 7 cm, twelve cells',
  '- Flat: 4 cm, twenty-four cells',
  'My pick is deep; the shelf takes 9 cm.',
].join('\n')

const W_ASK = `Which roof for the shed ${STAMP}?`
const W_MORE = 'Felt again - one day of work - cheapest - lasts five years - tin - two days - lasts twenty years - shingles - need a new frame first.'
const W_REPLY = [
  '**The shed roof leaks at the ridge again**, and the tools on the back wall have started to rust.',
  '### Why it matters',
  '- The felt is five years old and split along the ridge.',
  '- Rain gets in on every westerly wind.',
  '### The choices',
  '1. **Tin**: two days of work, lasts twenty years. My pick.',
  '2. **Felt** again: one day, the cheapest, lasts five years.',
  '3. **Shingles**: they need a new frame first.',
  'The quotes are in `notes/shed-roof.md`.',
].join('\n\n')
const made: string[] = []
const gates = gateFiles(STAMP)
const cards = { x: { task: '', sid: '', id: 'th-00000000d101' }, y: { task: '', sid: '', id: 'th-00000000d102' }, z: { task: '', sid: '', id: 'th-00000000d103' }, n: { task: '', sid: '', id: 'th-00000000d104' }, w: { task: '', sid: '', id: '' } }
let walnutHome = ''
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

type Req = Parameters<typeof send>[0]
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

/** A task with its threads written before anything reads them, then its session (its first turn ended) and Threads on. */
async function taskWithSession(request: Req, title: string, threads: (task: string) => unknown[]): Promise<{ task: string; sid: string }> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Its turn ends first, so its own turn-end report cannot overwrite the ask below.
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? '', { timeout: 90_000 }).toContain('Started')
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: true })
  // Written once the task's own first writes are done; read back before going on.
  const seeded = threads(task) as Array<{ id: string }>
  if (seeded.length) {
    let listed: string[] = []
    const ok = await expect.poll(async () => {
      listed = ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string }> }).threads.map((t) => t.id)
      if (!seeded.every((x) => listed.includes(x.id))) writeThreads(task, seeded)
      return seeded.every((x) => listed.includes(x.id))
    }, { timeout: 30_000, intervals: [500, 1000, 2000] }).toBe(true).then(() => true, () => false)
    if (!ok) {
      const file = `${walnutHome}/org/threads/${task}.json`
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '(none)'
      throw new Error(`seeded threads not listed: home ${walnutHome} file ${file} holds ${text.slice(0, 600)} listed ${JSON.stringify(listed)} dir ${JSON.stringify(fs.readdirSync(`${walnutHome}/org/threads`).slice(0, 20))}`)
    }
  }
  return { task, sid }
}
/** The node's threads as a file it wrote (read back in before the node is used, on either store). */
function writeThreads(task: string, threads: unknown[]): void {
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads }))
}
async function ask(request: Req, task: string, words: string, options: Array<{ id: string; label: string; recommended?: boolean }>, more?: string): Promise<void> {
  expect((await request.patch(`/api/tasks/${task}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  await send(request, 'put', `/api/v1/tasks/${task}/report`, { state: 'needs', ask: words, ...(more ? { ask_more: more } : {}), ask_kind: 'single', ask_options: options })
}
async function heldOn(request: Req, task_: string, id: string): Promise<void> {
  const read = async () => ((await (await request.get(`/api/v1/tasks/${task_}/threads`)).json()) as { threads: Array<{ id: string; state: string; heldAsk?: { id: string }; reportAsk?: unknown }> }).threads
  const ok = await expect.poll(async () => (await read()).find((t) => t.id === id)?.heldAsk?.id ?? '', { timeout: 60_000 }).not.toBe('').then(() => true, () => false)
  if (!ok) {
    const task = await (await request.get(`/api/tasks/${task_}`)).json()
    throw new Error(`the ask is not held on ${id}: ${JSON.stringify((await read()).map((t) => ({ id: t.id, state: t.state, held: t.heldAsk, report: t.reportAsk })))} task ${JSON.stringify({ threads_on: task.task?.threads_on, status: task.task?.user_status, report: task.task?.status_report })}`)
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  ;({ walnutHome } = await discoverBrowserFixture(TEST_PORT))
  // The threads go in as a node's files (the stored shapes need answers no route writes by itself),
  // so Threads stay in their files here: threads_sqlite is the store under the same API, nothing a
  // card draws (threads-backend.ts). Every other switch is production's.
  releaseServer = await holdServerFlags(request, walnutHome, FLAGS)
  const base = (id: string, title: string, minAgo: number) => ({ id, title, titled: true, createdAt: at(minAgo + 60), updatedAt: at(minAgo) })
  // X: the node's summary is its words for the decision.
  Object.assign(cards.x, await taskWithSession(request, 'Compost', () => [
    // His earlier question, answered and read (a thread with no message is not one), then the summary.
    { ...base(cards.x.id, X_TITLE, 20), state: 'answered', reply: X_REPLY, replyAt: at(20), replyIs: 'reply', known: { through: 'tm-00000000d1a1', at: at(33) },
      messages: [{ id: 'tm-00000000d1a1', at: at(40), text: 'Is the left bin ready yet?', via: 'chat', readsNothing: true, readAt: at(33), answer: { text: 'Nearly: it cools this week.', at: at(35), part: true } }] },
  ]))
  // N (card V): the node's own decision (its thread_update: needs, an ask, three options), four old
  // exchanges read behind Earlier, then his follow-up typed in the description box, answered, unread.
  const old = (n: number) => ({ id: `tm-00000000d4b${n}`, at: at(90 - n * 10), text: `Are the ${['pots', 'labels', 'trays', 'seeds'][n - 1]} in yet?`, via: 'chat', readsNothing: true, readAt: at(20), answer: { text: `Yes, the ${['pots', 'labels', 'trays', 'seeds'][n - 1]} came on ${['Monday', 'Tuesday', 'Wednesday', 'Thursday'][n - 1]}.`, at: at(88 - n * 10), part: true } })
  // One thread_update wrote its reply and its needs: one time for both, as the server stamps them.
  const nAsked = at(15)
  Object.assign(cards.n, await taskWithSession(request, 'Seed trays', () => [{
    ...base(cards.n.id, `Which seed trays to order ${STAMP}`, 8), state: 'needs', ask: 'Deep, flat or some of each?', reply: N_DESC, replyAt: nAsked, replyIs: 'reply', needsAt: nAsked,
    options: [{ id: 'o-deep', label: 'Deep trays', recommended: true }, { id: 'o-flat', label: 'Flat trays' }, { id: 'o-both', label: 'Some of each' }],
    known: { through: 'tm-00000000d4b4', at: at(20) },
    messages: [old(1), old(2), old(3), old(4), { id: 'tm-00000000d4a1', at: at(6), text: 'Do the deep ones fit the shelf?', via: 'follow-up', inBox: true, re: 'description', readsNothing: true, notLive: true, answer: { text: 'Yes: the deep trays are 7 cm and the shelf takes 9.', at: at(5), part: true } }],
  }]))
  // Y: two follow-ups typed in the decision's field, the first read, the second unread; the task asks again after both.
  Object.assign(cards.y, await taskWithSession(request, 'Tomato beds', () => [{
    ...base(cards.y.id, Y_ASK, 3), state: 'answered', reply: TOMATO, replyAt: at(40), replyIs: 'reply', known: { through: 'tm-00000000d2a1', at: at(36) },
    messages: [
      { id: 'tm-00000000d2a1', at: at(42), text: frame(Y_ASK, 'Which beds first?'), via: 'follow-up', readsNothing: true, readAt: at(36), answer: { text: TOMATO, at: at(40), part: true } },
      { id: 'tm-00000000d2a2', at: at(36), text: frame(Y_ASK, 'And the beans?'), via: 'follow-up', readsNothing: true, answer: { text: BEANS, at: at(30), part: true } },
    ],
  }]))
  // Z: in review first (an update of the node's, then his reply answered); the task asks in the test.
  Object.assign(cards.z, await taskWithSession(request, 'Rain barrels', () => [{
    ...base(cards.z.id, `Rain barrels ${STAMP}`, 10), state: 'answered', reply: Z_UPDATE, replyAt: at(60), replyIs: 'reply',
    messages: [{ id: 'tm-00000000d3a1', at: at(30), text: 'Where should a third barrel go?', via: 'chat', readsNothing: true, answer: { text: Z_ANSWER, at: at(25), part: true } }],
  }]))
  // W: no thread yet; the task's ask opens one (its detail the task wrote as one line).
  Object.assign(cards.w, await taskWithSession(request, 'Shed roof', () => []))
  await ask(request, cards.x.task, X_ASK, [{ id: 'now', label: 'Spread it this week', recommended: true }, { id: 'wait', label: 'Wait for March' }, { id: 'half', label: 'Spread half now' }], X_MORE)
  await heldOn(request, cards.x.task, cards.x.id)
  await ask(request, cards.y.task, Y_ASK, Y_OPTIONS, Y_MORE)
  await heldOn(request, cards.y.task, cards.y.id)
  // W: the ask with its detail, then the node's reply on the thread it is on, as its session writes it.
  await ask(request, cards.w.task, W_ASK, [{ id: 'tin', label: 'Tin', recommended: true }, { id: 'felt', label: 'Felt' }, { id: 'shingles', label: 'Shingles' }], W_MORE)
  await expect.poll(async () => (cards.w.id = ((await (await request.get(`/api/v1/tasks/${cards.w.task}/threads`)).json()) as { threads: Array<{ id: string; heldAsk?: unknown }> }).threads.find((t) => t.heldAsk)?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  const wrote = await request.patch(`/api/v1/tasks/${cards.w.task}/threads/${cards.w.id}`, { data: { reply: W_REPLY }, headers: { 'x-walnut-caller-sid': cards.w.sid } })
  expect(wrote.ok(), await wrote.text()).toBe(true)
})

test.afterAll(async ({ request }) => {
  gates.clear()
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
/** A field inside a box: none since 2026-12-20 (the one field is the card's, at its end: thread-card-field.tsx). */
const fieldOf = (box: Locator) => box.locator('textarea')
const decisionOf = (card: Locator) => card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
/** The card's one field (2026-12-19: exactly one usable reply place per card; 2026-12-20: the card's own, at its end, right under the decision): beside an open decision its send files under the decision. */
const cardFieldOf = (card: Locator) => card.locator('.org-thread-follow.is-card-field')
const decisionFieldOf = (card: Locator) => cardFieldOf(card).getByTestId('org-thread-follow-input')
const filesUnder = (card: Locator) => cardFieldOf(card).getAttribute('data-files-under')
/** Every field on the card he can type in now. */
const fieldsOf = (card: Locator) => card.locator('textarea:visible')
const DECISION_FIELD = 'Reply to this decision…'
/** One decision box holding its choices and its own field; no general "Reply..." anywhere; the tools outside it. */
async function oneDecisionBox(card: Locator, options: number): Promise<Locator> {
  const box = decisionOf(card)
  await expect(box).toHaveCount(1)
  await expect(box.getByTestId('org-answer-option')).toHaveCount(options)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(options)
  // The card's one field, right under the decision box, says it answers the decision; none inside the box.
  await expect(box.locator('textarea')).toHaveCount(0)
  await expect(card.getByPlaceholder(DECISION_FIELD)).toHaveCount(1)
  await expect(cardFieldOf(card).getByPlaceholder(DECISION_FIELD)).toBeVisible()
  expect(await filesUnder(card)).toBe('decision')
  await expect(card.getByPlaceholder('Reply\u2026')).toHaveCount(0)
  await expect(card.getByPlaceholder('Follow up on this request')).toHaveCount(0)
  await expect(box.locator('[data-testid="action-snooze"], [data-testid="org-thread-snooze"], [data-testid="org-thread-watch"]')).toHaveCount(0)
  await expect(card.locator('[data-testid="action-snooze"], [data-testid="org-thread-snooze"]')).toHaveCount(1)
  return box
}

async function open(page: Page, sid: string, width = 1440, flags: Record<string, boolean> = FLAGS): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags)
  await seedColumns(page, [sid])
  await loadHome(page)
  const view = panelOf(page, sid).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  return view
}
/**
 * The top (or bottom) of the element `sel` names, against the content of the list that scrolls it: its
 * own scroll (his wheel tick) moves nothing here, so only a move of the page under him is read (2026-12-12
 * review F3). Found and read in ONE call in the page, never through a locator: a locator's evaluate finds
 * its element, then reads it in a second round trip, so an element React draws anew in between (the
 * card's boxes are, once, when the turn starts) is read detached, top 0, a "move" of its whole top
 * (2026-12-12: -389 px and -208 px, each box drawn in place throughout). Asked of the page that shows
 * (onShownPage): hidden Home may hold a copy of the card. Null when `sel` names none. The list that
 * scrolls it is chosen once, at his press (`pick`), and marked (SCROLLER; the page itself when none
 * scrolls then): every later read measures against that same element, never a new choice by its
 * height, so content that grows past the list's height later shifts no read (2026-12-12 review G3).
 */
const SCROLLER = 'data-spec-edge-scroller'
const edgeAt = (page: Page, sel: string, edge: 'top' | 'bottom', pick = false) => page.evaluate(([s, which, mark, choose]) => {
  const el = document.querySelector(s)
  if (!el) return null
  if (choose) {
    for (const old of document.querySelectorAll(`[${mark}]`)) old.removeAttribute(mark)
    let p = el.parentElement
    while (p && !(/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)) p = p.parentElement
    ;(p ?? document.documentElement).setAttribute(mark, '')
  }
  const p = el.closest(`[${mark}]`)
  if (!p) throw new Error(`the list chosen at his press no longer holds ${s}`)
  const r = el.getBoundingClientRect()
  return p === document.documentElement ? r[which] + window.scrollY : r[which] - p.getBoundingClientRect().top + p.scrollTop
}, [onShownPage(sel), edge, SCROLLER, pick] as const)
/** A read that must find its element: a missing one fails, saying which read missed it (review G2). */
const found = (v: number | null, what: string, when: string): number => {
  expect(v, `${when}: ${what} is drawn`).not.toBeNull()
  return v as number
}
const cardSel = (id: string) => `[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

async function still(card: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  // A still never moves what a walk measures: the list's scroll is put back after the picture (a card taller
  // than the view's room was scrolled 32 px to be pictured, and read as the list moving under him).
  const scroll = (top?: number) => card.evaluate((el, top) => {
    let b: HTMLElement | null = el.parentElement
    while (b && !/auto|scroll/.test(getComputedStyle(b).overflowY)) b = b.parentElement
    if (b && top !== undefined && b.scrollTop !== top) b.scrollTop = top
    return b?.scrollTop
  }, top)
  const was = await scroll()
  await card.scrollIntoViewIfNeeded()
  await card.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
  if (was !== undefined) await scroll(was)
}
/** The words drawn on the card outside its boxes and its ask's own rows: the flat text. */
async function flatText(card: Locator): Promise<string[]> {
  return card.evaluate((el) => [...el.querySelectorAll('[data-testid="org-thread-reply"], [data-testid="org-thread-held-question"]')]
    .filter((n) => !n.closest('[data-testid="org-thread-boxes"]'))
    .map((n) => (n.textContent ?? '').trim()).filter(Boolean))
}

test('stills of X and Y at 1440 light, 1440 dark and 800 light', async ({ page }) => {
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [800, 'light']] as const) {
    for (const [name, c] of [['X', cards.x], ['Y', cards.y]] as const) {
      const view = await open(page, c.sid, width)
      await page.emulateMedia({ colorScheme: theme })
      const card = cardIn(view, c.id)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByTestId('org-answer-option').first()).toBeVisible({ timeout: 30_000 })
      await still(card, `${TAG}-${name}-${width}-${theme}`)
      await page.emulateMedia({ colorScheme: 'light' })
    }
  }
})

test('W: the node\'s reply is the description, drawn as the chat draws it; the ask\'s detail is not drawn', async ({ page }) => {
  const card = cardIn(await open(page, cards.w.sid), cards.w.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  await still(card, `${TAG}-W-1440-light`)
  test.skip(!WALK, 'stills only')
  await expect(card.locator('h3', { hasText: 'Why it matters' })).toBeVisible()
  await expect(card.locator('.markdown-body li', { hasText: 'Rain gets in on every westerly wind.' })).toBeVisible()
  expect(await card.innerText()).not.toContain('lasts five years - tin')
})

test('X: one decision box: the question once, the summary once above the options, nothing under its field, Snooze outside', async ({ page }) => {
  test.skip(!WALK, 'stills only')
  const card = cardIn(await open(page, cards.x.sid), cards.x.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  const box = PART2 ? decisionOf(card) : await oneDecisionBox(card, 3)
  // The title says the question: no question line of its own.
  await expect(card.getByTestId('action-summary')).toHaveCount(0)
  // The summary once, whole, in the decision box above the options; the ask's detail, which it says, not again.
  // The head's one line may start as the summary does (2026-12-18, the approved rule: the head sums the card up): counted apart.
  const body = await card.innerText()
  const line = (await card.getByTestId('org-thread-tldr').allInnerTexts()).join('\n')
  expect(body.split('held 60 degrees for weeks').length - 1 - (line.split('held 60 degrees for weeks').length - 1)).toBe(1)
  expect(body).not.toContain('the right bin is still green. The log')
  expect(await flatText(card)).toEqual([])
  await expect(box).toContainText('Spreading this week feeds the vegetable beds')
  const optionsTop = (await card.getByTestId('org-answer-option').first().boundingBox())!.y
  const detailTop = (await box.locator('.markdown-body').first().boundingBox())!.y
  expect(detailTop).toBeLessThan(optionsTop)
  // The card's first and only box: nothing else open on X.
  if (!PART2) await expect(boxesOf(card)).toHaveCount(1)
  // Nothing of the decision under its field (with Part 2 the field is in the card's bottom row).
  // The card's one field, after the decision box (thread-card-field.tsx); with Part 2 in the card's bottom row.
  const field = (PART2 ? card.getByTestId('org-thread-decision-bottom') : cardFieldOf(card)).getByPlaceholder(DECISION_FIELD)
  const fieldBottom = (await field.boundingBox())!.y
  const below = await card.evaluate((el, y) => [...el.querySelectorAll('.markdown-body, [data-testid="org-thread-reply"]')].filter((n) => n.getBoundingClientRect().top > y + 40).length, fieldBottom)
  expect(below).toBe(0)
  // At 800 the card fits its column.
  const narrow = cardIn(await open(page, cards.x.sid, 800), cards.x.id)
  await expect(narrow.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  expect(await narrow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test('Y: all boxes, the decision last with the ask\'s detail; Earlier', async ({ page }) => {
  test.skip(!WALK, 'stills only')
  const view = await open(page, cards.y.sid)
  const card = cardIn(view, cards.y.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  expect(await flatText(card)).toEqual([])
  const box = PART2 ? decisionOf(card) : await oneDecisionBox(card, 2)
  const boxes = boxesOf(card)
  // The unread answer, then the decision (asked after it); with Part 2 the decision first.
  await expect(boxes).toHaveCount(2)
  const unread = PART2 ? boxes.last() : boxes.first()
  if (PART2) await expect(boxes.first()).toHaveAttribute('data-kind', 'decision')
  if (!PART2) await expect(boxes.last()).toHaveAttribute('data-kind', 'decision')
  await expect(unread.getByTestId('org-thread-bubble')).toHaveText('And the beans?')
  await expect(unread).toContainText(BEANS)
  // One field per card: none in the unread box, the decision's own in its answer area (2026-12-19).
  await expect(fieldOf(unread)).toHaveCount(0)
  await expect(fieldsOf(card)).toHaveCount(1)
  await expect(decisionFieldOf(card)).toBeVisible()
  // The summary is the first follow-up's answer (behind Earlier): the decision keeps its own words, the ask's detail (B2).
  await expect(box).toContainText('the frost is due in ten days')
  await expect(box).not.toContainText(TOMATO)
  await expect(card.getByTestId('org-thread-history')).toContainText('1')
  // His bubble never carries the frame of the card's answer field.
  expect(await card.locator('[data-testid="org-thread-bubble"]').allInnerTexts()).not.toContainEqual(expect.stringContaining('Answer to'))
  // Earlier opened: the read answer, his words without the frame.
  await card.getByTestId('org-thread-history').click()
  const earlier = card.getByTestId('org-thread-earlier-boxes')
  await expect(earlier).toContainText(TOMATO)
  await expect(earlier.getByTestId('org-thread-bubble')).toHaveText('Which beds first?')
  if (PART2) await still(card, 'a-Y-earlier-open')
})

test('Y: the card\'s one field is the decision\'s; his words in it stay, with the focus, while the held ask goes a step behind and back, and over a reload', async ({ page, request }) => {
  test.skip(!WALK, 'stills only')
  // Before 2026-12-19 each box of a decision card had its own Follow up field, and this test sent a
  // follow-up from the unread box. One field per card now, the card's at its end: no box draws one, and
  // beside the open decision his words file under it (the next test: his reply to the decision). Here: that
  // one field is the same element, keeps his words and the focus when the card's kind changes under him
  // (held, a step behind, held again: review r1 A3), and its words wait over a reload.
  await ask(request, cards.y.task, Y_ASK, Y_OPTIONS, Y_MORE)
  await heldOn(request, cards.y.task, cards.y.id)
  const threadNow = async () => ((await (await request.get(`/api/v1/tasks/${cards.y.task}/threads`)).json()) as { threads: Array<{ id: string; heldAsk?: { id: string } }> }).threads.find((t) => t.id === cards.y.id)!
  const held = (await threadNow()).heldAsk!.id
  const view = await open(page, cards.y.sid)
  const card = cardIn(view, cards.y.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  await expect(card.locator(`[data-item-id="${held}"]`), 'held: the ask card\'s own parts').toHaveCount(1)
  await expect(card.locator('[data-testid="org-thread-entry"] textarea')).toHaveCount(0)
  await expect(fieldsOf(card)).toHaveCount(1)
  expect(await filesUnder(card)).toBe('decision')
  await decisionFieldOf(card).click()
  await page.keyboard.type('How deep for the beans?')
  const field = await decisionFieldOf(card).elementHandle()
  const snooze = (until: string | null) => send(request, 'put', `/api/v1/tasks/${cards.y.task}/actions/${held}/snooze`, { until })
  const kept = async (what: string) => {
    await expect(fieldsOf(card), `${what}: one field`).toHaveCount(1)
    expect(await decisionFieldOf(card).evaluate((el, was) => el === was, field), `${what}: the same field, never drawn anew`).toBe(true)
    await expect(decisionFieldOf(card), `${what}: his words in it`).toHaveValue('How deep for the beans?')
    await expect(decisionFieldOf(card), `${what}: the focus in it`).toBeFocused()
    expect(await filesUnder(card), `${what}: it files under the decision`).toBe('decision')
  }
  // A step behind: the task's ask item put aside, the thread still holding the ask (OrgThreads.tsx heldItem).
  // The threads read after that holds no ask (thread-report-ask.ts taskAskNow), so on a quick read the step
  // is over before it is looked at: the list's reads wait until the ask is back.
  let readOn = () => {}
  const back = new Promise<void>((resolve) => { readOn = resolve })
  const list = (url: URL) => url.pathname === `/api/v1/tasks/${cards.y.task}/threads`
  await page.route(list, async (route) => { if (route.request().method() === 'GET') await back; await route.continue() })
  await snooze(new Date(Date.now() + 3_600_000).toISOString())
  await expect(card.locator(`[data-item-id="${held}"]`), 'a step behind: no item of the ask').toHaveCount(0, { timeout: 30_000 })
  await expect(card).toHaveAttribute('data-held-ask', /.+/)
  await kept('a step behind')
  // And back: held again.
  await snooze(null)
  readOn()
  await expect(card.locator(`[data-item-id="${held}"]`), 'held again').toHaveCount(1, { timeout: 30_000 })
  await kept('held again')
  await still(card, `${TAG}-Y-one-field-kept`)
  // A reload: his words wait in the one field (its draft).
  const key = await decisionFieldOf(card).getAttribute('data-draft-key')
  expect(key).toBeTruthy()
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k) ?? '', key!), { timeout: 10_000 }).toContain('How deep for the beans?')
  const again = cardIn(await open(page, cards.y.sid), cards.y.id)
  await expect(again.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  expect(await flatText(again)).toEqual([])
  await expect(fieldsOf(again)).toHaveCount(1)
  await expect(decisionFieldOf(again)).toHaveValue('How deep for the beans?')
  await decisionFieldOf(again).fill('')
  // The next test, in file order, meets the unread answer read (as the box follow-up here once read it):
  // its own Acknowledge, and the server's read of it.
  const unread = boxesOf(again).filter({ has: page.getByTestId('org-thread-bubble').filter({ hasText: 'And the beans?' }) })
  await unread.getByTestId('org-thread-entry-ack').click()
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${cards.y.task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ id: string; readAt?: string }> }> }).threads
    .find((t) => t.id === cards.y.id)!.messages.find((m) => m.id === 'tm-00000000d2a2')?.readAt ?? '', { timeout: 30_000 }).not.toBe('')
})

test('a question typed in the decision\'s own field is his reply: greyed in place for the stay, kept in its group while the session answers, back in Needs you when the task asks again', async ({ page, request }) => {
  test.skip(!WALK, 'stills only')
  test.setTimeout(900_000)
  // The rule his words of 2026-11-20 set: what he types in the decision's own field is his reply to it,
  // and the session he replied to judges answer or question. The card leaves Needs you while it answers
  // and comes back when the task's report asks again. Review C2's hold is for a follow-up box only.
  // Every act of his on a card leaves it the same way (ack-stay.ts stayChose): greyed in its place for
  // the stay, saying "Replied", then it goes where it belongs; news for him on it ends the grey at once.
  await ask(request, cards.y.task, Y_ASK, Y_OPTIONS, Y_MORE)
  await heldOn(request, cards.y.task, cards.y.id)
  const gate = await gates.make('decision-field')
  // His question, in the words the mock session reads: it answers on the thread, held at the gate until the card is looked at.
  const question = sayDirective(['<walnut-card open="{thread}"/>', `${FROST_HEAD} [[gate]]${FROST_TAIL}`, `<walnut-card thread="{thread}" state="answered" latest="${Y_LATEST}"/>`], gate)
  // His bubble draws the gate's path as a short link: it is matched by the words before it.
  const asked = question.slice(0, 60)
  // The Clear all key off: with it no clock lets a greyed card go (2026-12-23; thread-ack-stays.spec.ts
  // holds that), and this walk is of the stay that ends by its timer while the session still answers.
  const card = cardIn(await open(page, cards.y.sid, 1440, { ...FLAGS, threads_ack_clear: false }), cards.y.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  const field = cardFieldOf(card).getByPlaceholder(DECISION_FIELD)
  await field.fill(question)
  const placed = found(await edgeAt(page, cardSel(cards.y.id), 'top', true), 'the card', 'his press')
  // The group it is drawn in at his press, read, never assumed.
  const drawnIn = await card.evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group') ?? '')
  expect(drawnIn).not.toBe('')
  // Does another box of the card wait for him (drawn with its Acknowledge)? Alone, Y still draws an unread
  // answer; in file order the Follow up test before this one has read it. stayChose has a rule for each.
  const othersWait = (await boxesOf(card).and(card.locator('[data-testid="org-thread-entry"]:not([data-kind="decision"])')).filter({ has: page.getByTestId('org-thread-entry-ack') }).count()) > 0
  test.info().annotations.push({ type: 'others-wait', description: String(othersWait) })
  // The box he reads: the decision box he typed in (alone), else the card's first box (in file order the
  // card greys whole). Its top, the card's top and the head's bottom are read against the list's content,
  // so a scroll of his own is never read as a move. The head drew no latest line before his press.
  const head = card.getByTestId('org-thread-head')
  const headLine = head.getByTestId('org-thread-latest')
  await expect(headLine).toHaveCount(0)
  // The box he reads is followed by its own id (data-entry) from his press on, never by its place in
  // the list: the same box, whatever element draws it.
  let entry = (await (othersWait ? decisionOf(card) : boxesOf(card).first()).getAttribute('data-entry'))!
  expect(entry).toBeTruthy()
  const ySel = cardSel(cards.y.id)
  const boxSel = () => `${ySel} [data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"][data-entry="${entry}"]`
  const sel = { card: ySel, head: `${ySel} [data-testid="org-thread-head"]` }
  // The boxes the card draws now, by id, Earlier's marked: what a missed read names.
  // Each named with the card that draws it (its index among the cards matched, and its nearest named
  // ancestor), so one box drawn by two cards reads apart from one box drawn twice in a card.
  const drawnBoxes = () => page.evaluate((s) => {
    const cards = [...document.querySelectorAll(s)]
    return [...document.querySelectorAll(`${s} [data-testid="org-thread-entry"]`)].map((b) => {
      const c = b.closest('[data-testid="org-thread"]')
      const where = c?.parentElement?.closest('[data-testid]')?.getAttribute('data-testid') ?? '-'
      const nested = b.parentElement?.closest('[data-testid="org-thread-entry"]') ? ' nested' : ''
      return `${b.getAttribute('data-entry')}${b.closest('ol.is-earlier') ? ' (earlier)' : ''} [card ${cards.indexOf(c!)} in ${where}${nested}]`
    }).join(', ')
  }, onShownPage(ySel))
  const read = async (when: string) => ({
    card: found(await edgeAt(page, sel.card, 'top'), 'the card', when),
    head: found(await edgeAt(page, sel.head, 'bottom'), 'the head', when),
    box: found(await edgeAt(page, boxSel(), 'top'), `the box he reads (${entry}; drawn: ${await drawnBoxes()})`, when),
  })
  const at0 = { ...(await read('his press')), card: placed }
  const unmoved = async (when: string) => {
    const now = await read(when)
    const d = { card: now.card - at0.card, head: now.head - at0.head, box: now.box - at0.box }
    console.log(`Y decision field px (${othersWait ? 'decision box' : 'first box'}), ${when}: ${JSON.stringify(d)}`)
    expect(Math.abs(d.card), `${when}: the card's top as at his press`).toBeLessThanOrEqual(1)
    expect(Math.abs(d.head), `${when}: the head's bottom as at his press`).toBeLessThanOrEqual(1)
    expect(Math.abs(d.box), `${when}: the top of the box he reads (${entry}) as when it was first read`).toBeLessThanOrEqual(1)
    return d
  }
  // The top of the bubble that holds his words, against the same list: what he reads, whichever box draws it.
  const wordsAt = () => page.evaluate(([s, words, mark]) => {
    const b = [...document.querySelectorAll(`${s} [data-testid="org-thread-bubble"]`)].find((e) => e.textContent?.includes(words))
    const p = b?.closest(`[${mark}]`)
    if (!b || !p) return null
    const r = b.getBoundingClientRect()
    return p === document.documentElement ? r.top + window.scrollY : r.top - p.getBoundingClientRect().top + p.scrollTop
  }, [onShownPage(ySel), asked, SCROLLER] as const)
  await field.press('Enter')
  const threadNow = async () => ((await (await request.get(`/api/v1/tasks/${cards.y.task}/threads`)).json()) as { threads: Array<{ id: string; state: string; heldAsk?: unknown; messages: Array<{ id: string; text: string; answer?: { text: string } }> }> }).threads.find((t) => t.id === cards.y.id)!
  await expect.poll(async () => (await threadNow()).messages.some((m) => m.text.includes(question)), { timeout: 30_000 }).toBe(true)
  // While the session answers: not in Needs you on the server, his words his message on it.
  await expect.poll(async () => { const t = await threadNow(); return `${t.state}:${!!t.heldAsk}` }, { timeout: 30_000 }).toBe('working:false')
  // On his screen the card stays where he typed, its top as at his press (ack-stay.ts stayChose).
  const decision = decisionOf(card)
  if (othersWait) {
    // Another box still waits for him: only the decision box greys, saying "Replied", and the card keeps
    // its place and its group's word as at his press; the decision box's top held too.
    await expect(decision).toHaveAttribute('data-ack-stay-box', '')
    await expect(decision.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
    await expect(card).not.toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('org-thread-state').first()).toHaveText(DECIDE_WORD)
  } else {
    // Nothing else on it waits for him: the card greys whole in its place, saying "Replied", and its
    // group's head counts it handled: a reply is no Acknowledge, and the head says "acknowledged" only
    // for his Acknowledge, "handled" for any other press (ThreadGroupHead.tsx, the list stay report of
    // 2026-12-10: a Snooze counted as acknowledged; the task owner's decision 2026-12-13).
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText(REPLIED_WORD)
    await expect(card.getByTestId('org-thread-state').first()).toHaveText(REPLIED_WORD)
    await expect.poll(() => card.evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.querySelector('[data-testid="org-thread-group-head"] [data-testid="thread-ack-stay-head"]')?.textContent ?? null)).toBe('\u00b7 1 handled')
  }
  // Nothing above the box he typed in moves at his press or the turn it starts (thread-fold.tsx: the
  // head's latest line is drawn, or not, as it was when the turn began).
  await unmoved('the turn\'s start')

  await still(card, `${TAG}-Y-decision-field-replied`)
  // The stay runs out (the way a page shown again after a sleep sees it). The card's one field never goes
  // (thread-card-field.tsx), so his focus is still in it: a card he is writing in keeps its stay past the
  // timer (stay-writing.ts), and lets go once he leaves that field empty. Then nothing of the card is greyed.
  expect(await endTimer(page)).toBeGreaterThan(0)
  const ycard = `[data-testid="org-thread"][data-thread-id="${cards.y.id}"]`
  const own = decisionFieldOf(card)
  if (await own.evaluate((el) => el === document.activeElement || el.contains(document.activeElement))) {
    await expect(own).toHaveValue('')
    await own.evaluate((el) => (el as HTMLElement).blur())
  }
  await expect(page.locator(`${ycard}[data-ack-stay], ${ycard} [data-ack-stay-box]`)).toHaveCount(0, { timeout: 15_000 })
  const view = panelOf(page, cards.y.sid).getByTestId('threads-only-view')
  // A card in a turn (its session runs with his message waiting on it) stays in the group it was drawn
  // in until the turn ends, then until his next input in the list outside it (turn-groups.ts): the list
  // never jumps under him. So it is where he typed, its top as at his press, its own word Working, with
  // no Working group drawn for it, its options gone and his message drawn once.
  const groupOf = () => card.evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group') ?? '')
  const inGroup = (g: string) => view.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
  // The stay let go, so the card is drawn from its stored row again: the decision he typed in is no box
  // of it any more (the task no longer asks) and a box he had read is behind Earlier. The box he reads
  // from here on is the one that holds his message: followed by its own id, its top read anew now, and
  // held through his input while the turn is live and through the swap. The card's top and the head's
  // bottom are still compared with his press.
  const mine = boxesOf(card).filter({ has: page.getByTestId('org-thread-bubble').filter({ hasText: asked }) })
  await expect(mine, 'after the stay: one box holds his message').toHaveCount(1, { timeout: 15_000 })
  entry = (await mine.getAttribute('data-entry'))!
  expect(entry, 'after the stay: his message\'s box has an id').toBeTruthy()
  at0.box = (await read('after the stay, his message\'s box')).box
  const stillPut = async (when: string) => {
    expect(await groupOf(), `${when}: the group it was drawn in at his press`).toBe(drawnIn)
    await unmoved(when)
    await expect(card.getByTestId('org-thread-state').first()).toHaveText(/WIP/)
    await expect(cardIn(inGroup('working'), cards.y.id)).toHaveCount(0)
    await expect(card.getByTestId('org-answer-option')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-bubble').filter({ hasText: asked })).toHaveCount(1)
  }
  await stillPut('after the stay')
  await still(card, `${TAG}-Y-decision-field-working`)
  // His input in the list outside the card while the turn is live (a wheel tick over its group's head,
  // useLetGoOnInput): the card in a live turn stays where it was drawn. Measured against the list's
  // content (topIn), so the tick's own scroll is no move.
  const tick = async () => {
    const at = (await inGroup(drawnIn).getByTestId('org-thread-group-head').boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.wheel(0, -40)
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  await tick()
  await stillPut('his input while the turn is live')
  const words0 = found(await wordsAt(), 'his words', 'before the swap')
  // The session answers; its report asks the same decision again.
  gates.open(gate)
  // Waits on the work, never a set time (review P10: on a busy host the answer took over a minute):
  // the session's reply, its turn's end, then its answer filed under his message.
  const said = async () => ((await (await request.get(`/api/v1/sessions/${cards.y.sid}/history?tail=12`)).json()) as { messages?: Array<{ role?: string; text?: string }> }).messages ?? []
  const work = { timeout: 240_000, intervals: [500, 1000, 2000] }
  await expect.poll(async () => (await said()).filter((m) => m.role === 'assistant').map((m) => m.text ?? '').join('\n'), work).toContain(FROST_TAIL.trim())
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${cards.y.sid}`)).json().catch(() => ({}))) as { session?: { process_status?: string } }).session?.process_status ?? '', work).not.toBe('running')
  const answered = await expect.poll(async () => (await threadNow()).messages.find((m) => m.text.includes(question))?.answer?.text ?? '', work).toContain(FROST_TAIL.trim()).then(() => true, () => false)
  if (!answered) {
    const t = await threadNow()
    const said = ((await (await request.get(`/api/v1/sessions/${cards.y.sid}/history?tail=12`)).json()) as { messages?: Array<{ role?: string; text?: string }> }).messages?.map((m) => `${m.role}: ${(m.text ?? '').slice(0, 160)}`)
    throw new Error(`no answer under his message: thread ${JSON.stringify({ state: t.state, messages: t.messages.map((m) => ({ id: m.id, text: m.text.slice(0, 50), answer: m.answer?.text?.slice(0, 80) })) })} chat ${JSON.stringify(said)}`)
  }
  // The swap (no live words, the stored answer under his message, its stored word no longer Working).
  // Until his next input outside it (the node writes nothing more on it here), the card waits where it
  // was drawn, nothing above the box he reads moved, and the stored answer's latest line is held undrawn.
  await expect(card.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
  await expect.poll(() => card.getAttribute('data-group'), { timeout: 60_000 }).not.toBe('working')
  await expect(card).toContainText(FROST_TAIL.trim())
  // The group whose head it is drawn under: what he decides and what he reads are one group.
  const stored = headOf((await card.getAttribute('data-group')) as ThreadGroup)
  const ended = await groupOf()
  const afterTurn = `drawn in ${drawnIn}, before his input in ${ended}, its stored group ${stored}`
  test.info().annotations.push({ type: 'after the turn', description: afterTurn })
  expect(ended, 'after the turn, before his next input: the group it was drawn in').toBe(drawnIn)
  await expect(mine, 'the swap: one box holds his message').toHaveCount(1, { timeout: 15_000 })
  const was = entry
  entry = (await mine.getAttribute('data-entry'))!
  const swap = await unmoved('the swap')
  // Logged, not asserted: at the swap the store files the answer under his reply alone, so his earlier
  // follow-ups go behind Earlier and his words move up inside the box that holds them (91 px on
  // 2026-12-12) while the box's top holds. Holding his words there too is the next slice: the card keeps
  // the boxes of his press until his next input elsewhere, also when the answer comes.
  console.log(`Y decision field px, the swap: his message's box ${was} -> ${entry} ${swap.box}, his words ${found(await wordsAt(), 'his words', 'the swap') - words0}, drawn: ${await drawnBoxes()}`)
  await expect(headLine).toHaveCount(0)
  // His next input outside the card lets it go: it goes to the group its stored word names (opened if
  // that group is folded), or stays when that is the same, and the latest line is drawn then.
  await tick()
  await expect(inGroup(stored)).toBeVisible({ timeout: 30_000 })
  const storedHead = inGroup(stored).getByTestId('org-thread-group-head')
  if ((await storedHead.getAttribute('aria-expanded')) !== 'true') await storedHead.click()
  const moved = cardIn(inGroup(stored), cards.y.id)
  await expect(moved).toHaveCount(1, { timeout: 30_000 })
  if (stored !== drawnIn) await expect(cardIn(inGroup(drawnIn), cards.y.id)).toHaveCount(0)
  // Its head's one line says it (threads_conversation_status on with every experiment: the TLDR under the
  // title is the latest line when it has one, with no grey latest line beside it, ConversationStatus.tsx CardHeadName).
  await expect(moved.getByTestId('org-thread-tldr').first()).toHaveText(Y_LATEST)
  await ask(request, cards.y.task, Y_ASK, Y_OPTIONS, Y_MORE)
  await heldOn(request, cards.y.task, cards.y.id)
  // Back in Needs you: the decision box with its choices and field, his exchange a box with its answer and an Acknowledge.
  const back = cardIn(await open(page, cards.y.sid), cards.y.id)
  await expect(back.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  await oneDecisionBox(back, 2)
  await expect(back.getByTestId('org-thread-state')).toHaveText(DECIDE_WORD)
  await expect(back).not.toHaveAttribute('data-ack-stay', '')
  const exchange = boxesOf(back).filter({ has: page.getByTestId('org-thread-bubble').filter({ hasText: asked }) })
  await expect(exchange).toHaveCount(1)
  await expect(exchange).toContainText(FROST_TAIL.trim())
  await expect(exchange.getByTestId('org-thread-entry-ack')).toHaveCount(1)
  // His question and its answer drawn once.
  const body = await back.innerText()
  expect(body.split(FROST_TAIL.trim()).length - 1).toBe(1)
  console.log(`Y decision field, back: ${JSON.stringify(await boxesOf(back).evaluateAll((els) => els.map((e) => e.getAttribute('data-kind'))))}`)
  await still(back, `${TAG}-Y-decision-field-back`)
  // Review P4 sent a follow-up from his exchange's box here. One field per card (2026-12-19): the box
  // draws none; the card's one place is the decision's own field, and the card holds the ask.
  await expect(fieldOf(exchange)).toHaveCount(0)
  await expect(fieldsOf(back)).toHaveCount(1)
  await expect(decisionFieldOf(back)).toBeVisible()
  await expect(back).toHaveAttribute('data-held-ask', /.+/)
})

/** The letter's body (review P7): what he decides, the background, the pick. */
const LETTER_BODY = ['The paths are dry now and the gate has its first coat of paint.', '- Open: visitors come on Saturday morning.\n- Closed: the second coat goes on first.', 'My pick is to keep it closed one more week.'].join('\n\n')
const LETTER_WHY = 'He decides who visits the garden'
const choiceTitleOf = (stamp: string) => `Net the cherries now or in May ${stamp}?`
/** A decision's answer, measured: each option's width and the field's, against the answer's own. */
async function answerRows(answer: Locator): Promise<{ width: number; options: number[]; field: number; fieldBelow: boolean }> {
  return answer.evaluate((el) => {
    const opts = [...el.querySelectorAll('[data-testid="org-answer-option"]')].map((o) => o.getBoundingClientRect())
    // The answer area's own field where the card draws none of its own, else the card's one field right under the decision (thread-card-field.tsx).
    const ta = el.querySelector('textarea') ?? el.closest('[data-testid="org-thread"]')?.querySelector('.org-thread-follow.is-card-field textarea')
    const field = ta?.closest('.reply-composer')?.getBoundingClientRect()
    return {
      width: Math.round(el.getBoundingClientRect().width), options: opts.map((r) => Math.round(r.width)),
      field: Math.round(field?.width ?? 0), fieldBelow: !!field && field.top >= Math.max(...opts.map((r) => r.bottom)) - 1,
    }
  })
}

test('a letter decision and a Board choice: one decision box each, its buttons and its own field, the tools outside (review P5)', async ({ page, request }) => {
  test.skip(!WALK, 'stills only')
  // Two tasks with sessions, three stills each and one press: the work, not a fixed budget, sets its length.
  test.setTimeout(900_000)
  // Both become threads of the task that asks (letters_as_threads, brief_off): held on for this step.
  const more = { brief_off: true, letters_as_threads: true }
  const release = await holdServerFlags(request, walnutHome, more)
  let letter = ''
  try {
    const l = await taskWithSession(request, 'Garden gate', () => [])
    const sent = await request.post('/api/v1/human-inbox', {
      data: { subject: `Open the garden gate to visitors this weekend ${STAMP}?`, type: 'action_required', markdown: LETTER_BODY, actions: [{ id: 'closed', label: 'Keep it closed', recommended: true }, { id: 'open', label: 'Open it' }], user_kind: 'user_own', user_kind_why: LETTER_WHY },
      headers: { 'x-walnut-caller-sid': l.sid },
    })
    expect(sent.ok(), await sent.text()).toBe(true)
    letter = ((await sent.json()) as { id: string }).id
    const threadOf = async (task: string, has: (t: { letter?: { id: string }; choice?: { id: string } }) => boolean) => {
      let id = ''
      await expect.poll(async () => (id = ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; letter?: { id: string }; choice?: { id: string } }> }).threads.find(has)?.id ?? ''), { timeout: 30_000 }).not.toBe('')
      return id
    }
    const letterThread = await threadOf(l.task, (t) => t.letter?.id === letter)
    const c = await taskWithSession(request, 'Cherry nets', () => [])
    await send(request, 'put', `/api/v1/tasks/${c.task}/board`, { html: `<html><body><h1>Orchard</h1><walnut-choice id="net-when" title="${choiceTitleOf(STAMP)}" options="now:Now,may:In May" recommended="may"></walnut-choice></body></html>` })
    const choiceThread = await threadOf(c.task, (t) => t.choice?.id === 'net-when')
    const choiceTitle = choiceTitleOf(STAMP)
    const measured: Record<string, unknown> = {}
    for (const [name, asker, id, testId] of [['letter', l, letterThread, 'org-thread-letter'], ['choice', c, choiceThread, 'org-thread-choice']] as const) {
      const card = cardIn(await open(page, asker.sid, 1440, { ...FLAGS, ...more }), id)
      await expect(card.getByTestId(testId).getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
      await expect(card.getByTestId('org-thread-state')).toHaveText(DECIDE_WORD)
      await expect(card.getByPlaceholder('Reply\u2026')).toHaveCount(0)
      if (!PART2) {
        // Its buttons and its own field in the one decision box; Snooze, Watch and the menu in the card's foot.
        const box = await oneDecisionBox(card, 2)
        await expect(box.getByTestId(testId)).toHaveCount(1)
        await expect(card.getByTestId('org-thread-watch')).toHaveCount(1)
        await expect(box.getByTestId('org-thread-watch')).toHaveCount(0)
      }
      // One layout (review P6): every option a row as wide as the answer, the field on its own row under them, as wide.
      const rows = await answerRows(PART2 ? card.getByTestId('org-thread-decision-bottom') : decisionOf(card).getByTestId('org-thread-decision-answer'))
      measured[name] = rows
      for (const w of rows.options) expect(w, `${name}: ${JSON.stringify(rows)}`).toBeGreaterThanOrEqual(rows.width - 2)
      expect(rows.fieldBelow, `${name}: ${JSON.stringify(rows)}`).toBe(true)
      if (!PART2) expect(rows.field, `${name}: ${JSON.stringify(rows)}`).toBeGreaterThanOrEqual(rows.width - 2)
      const text = await card.innerText()
      if (name === 'letter') {
        // What the letter says, on the card (review P7); the reason it is his is not its description.
        for (const words of ['The paths are dry now and the gate has its first coat of paint.', 'visitors come on Saturday morning', 'My pick is to keep it closed one more week.']) expect(text).toContain(words)
        expect(text).not.toContain(LETTER_WHY)
      } else {
        // The title's words once: no box repeats them (review P8).
        expect(text.split(choiceTitle).length - 1, text).toBe(1)
      }
      for (const [width, theme] of [[1440, 'light'], [800, 'light'], [1440, 'dark']] as const) {
        const at = cardIn(await open(page, asker.sid, width, { ...FLAGS, ...more }), id)
        await page.emulateMedia({ colorScheme: theme })
        await expect(at.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
        await still(at, `${TAG}-${name}-${width}-${theme}`)
        await page.emulateMedia({ colorScheme: 'light' })
      }
      if (name !== 'letter') continue
      // One press on its recommended option (review P11; the Board choice draws the same controls).
      const pressed = cardIn(await open(page, asker.sid, 1440, { ...FLAGS, ...more }), id)
      const pick = pressed.locator('[data-testid="org-thread-letter"] [data-testid="org-answer-option"][data-value="closed"]')
      await expect(pick).toHaveAttribute('data-recommended', 'true', { timeout: 30_000 })
      // Every status row the card draws from the press until it is gone, outside the decision box: none but the stay's own label.
      await page.evaluate((thread) => {
        const seen: string[] = []
        ;(window as unknown as { __statusRows: string[] }).__statusRows = seen
        const scan = () => {
          for (const card of document.querySelectorAll(`[data-testid="org-thread"][data-thread-id="${thread}"]`)) {
            for (const n of card.querySelectorAll('[role="status"], [data-testid$="-sent"]')) {
              const text = (n.textContent ?? '').trim()
              if (text && !n.closest('[data-testid="org-thread-entry"][data-kind="decision"], [data-testid="org-thread-decision-bottom"], [data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]') && !seen.includes(text)) seen.push(text)
            }
          }
        }
        new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, characterData: true })
      }, id)
      await pick.click()
      // It greys where it stands, saying what he picked, its options in sight; since 2026-12-23 (only he clears) no clock
      // takes it: it leaves Needs you at his Clear all.
      const view = panelOf(page, asker.sid).getByTestId('threads-only-view')
      const greyed = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
      await expect(greyed).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
      await expect(greyed.getByTestId('thread-ack-stay-label').first()).toContainText('Chose Keep it closed')
      for (const label of ['Keep it closed', 'Open it']) await expect(greyed.getByTestId('org-answer-option').filter({ hasText: label })).toBeVisible()
      await still(greyed, `${TAG}-${name}-picked`)
      await greyed.getByTestId('thread-ack-stay-clear').first().click()
      await expect(view.locator(`[data-testid="org-thread"][data-thread-id="${id}"][data-state="needs"]`)).toHaveCount(0, { timeout: 30_000 })
      const statusRows = await page.evaluate(() => (window as unknown as { __statusRows: string[] }).__statusRows)
      console.log(`letter press: status rows outside the decision box while it left ${JSON.stringify(statusRows)}`)
      expect(statusRows).toEqual([])
      // The answer is written on the letter and on its thread's card.
      await expect.poll(async () => ((await (await request.get(`/api/v1/human-inbox/${letter}`)).json()) as { letter?: { answered?: { actionId: string } } }).letter?.answered?.actionId ?? '', { timeout: 30_000 }).toBe('closed')
      await expect.poll(async () => {
        const th = ((await (await request.get(`/api/v1/tasks/${l.task}/threads`)).json()) as { threads: Array<{ id: string; state: string; reply?: string }> }).threads.find((t) => t.id === id)
        return `${th?.state}: ${th?.reply ?? ''}`
      }, { timeout: 30_000 }).toBe('answered: You answered: Keep it closed')
    }
    console.log(`letter and choice answers: ${JSON.stringify(measured)}`)
  } finally {
    if (letter) await request.post(`/api/v1/human-inbox/${letter}/archive`, { data: { archived: true } }).catch(() => {})
    await release(request)
  }
})

test('Part 2: X has its description as its first box (no field, no Acknowledge), its choices, field and Snooze at the bottom; folded', async ({ page }) => {
  test.skip(!PART2 || !WALK, 'Part 2 only')
  const card = cardIn(await open(page, cards.x.sid), cards.x.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  const first = boxesOf(card).first()
  await expect(first).toHaveAttribute('data-kind', 'decision')
  await expect(first).toContainText('Spreading this week feeds the vegetable beds')
  await expect(fieldOf(first)).toHaveCount(0)
  await expect(first.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  const optionsTop = (await card.getByTestId('org-answer-option').first().boundingBox())!.y
  const lastBox = (await boxesOf(card).last().boundingBox())!
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(optionsTop + 1)
  const bottom = card.getByTestId('org-thread-decision-bottom')
  await expect(bottom.getByPlaceholder('Reply to this decision…')).toBeVisible()
  await expect(bottom.getByTestId('org-answer-option')).toHaveCount(3)
  await expect(bottom.getByTestId('action-snooze')).toHaveCount(1)
  await expect(first.getByTestId('org-answer-option')).toHaveCount(0)
  await still(card, 'a-X-1440-light')
  // Folded by his x: one line.
  await card.getByTestId('org-thread-close').click()
  await expect(card.getByTestId('org-thread-folded')).toBeVisible()
  await still(card, 'a-X-folded')
})

test('N (card V): a thread\'s own decision: one field, the decision\'s, the decision box first with its question; the tools outside', async ({ page }) => {
  for (const width of [1440, 800]) {
    const card = cardIn(await open(page, cards.n.sid, width), cards.n.id)
    await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
    await still(card, `${TAG}-V-${width}-light`)
  }
  test.skip(!WALK, 'stills only')
  for (const width of [1440, 800]) {
    const card = cardIn(await open(page, cards.n.sid, width), cards.n.id)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
    if (PART2) break
    const box = await oneDecisionBox(card, 3)
    const boxes = boxesOf(card)
    // The decision was asked before his follow-up: it is the first box, his follow-up after it.
    await expect(boxes.first()).toHaveAttribute('data-kind', 'decision')
    // Its question, which the title does not say, in the box (B1), whole: the head's line (what he decides, one plain
    // line cut short) never stands in for it (thread-tldr.ts questionSaysTitle, review r1 of 2026-12-18).
    await expect(card.getByTestId('org-thread-tldr')).toHaveText('Deep, flat or some of each?')
    await expect(box.getByTestId('org-thread-decision-question')).toHaveText('Deep, flat or some of each?')
    // The card's tools in its foot: Snooze and the Watch eye, outside the box.
    await expect(card.getByTestId('org-thread-watch')).toHaveCount(1)
    // One field per card (2026-12-19; before, each box had its own, of one look: S2): the follow-up box
    // draws none, the card's one field under the decision files under it, its send key there at rest.
    const answer = boxes.last()
    await expect(fieldOf(answer)).toHaveCount(0)
    await expect(fieldsOf(card)).toHaveCount(1)
    // The field he sees: the frame around the text and its send key (the nearest one holding both).
    const look = async (b: Locator) => b.locator('textarea').first().evaluate((ta) => {
      let el = ta.parentElement!
      while (el.parentElement && !el.querySelector('.chat-input-controls')) el = el.parentElement
      const cs = getComputedStyle(el), r = el.getBoundingClientRect(), wrap = ta.closest('.reply-composer')!.getBoundingClientRect()
      return { h: Math.round(r.height), bg: cs.backgroundColor, radius: cs.borderRadius, font: getComputedStyle(ta).fontSize, send: getComputedStyle(el.querySelector('.chat-input-controls')!).display !== 'none', wrap: Math.round(wrap.height) }
    })
    const its = await look(cardFieldOf(card))
    console.log(`N field look at ${width}: decision ${JSON.stringify(its)}`)
    expect(its.send, `at ${width}: its send key at rest`).toBe(true)
  }
  if (PART2) return
  const card = cardIn(await open(page, cards.n.sid), cards.n.id)
  const boxes = boxesOf(card)
  const answer = boxes.last()
  await expect(answer).toContainText('the shelf takes 9')
  // Words typed in the card's one field, under the decision, stay there through a remount, never in a box (C3).
  await cardFieldOf(card).getByPlaceholder(DECISION_FIELD).click()
  await page.keyboard.type('Deep, but only twelve')
  // Kept under the card's one key (its field writes it as he types), then the card drawn again.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key) ?? '', `draft:thread-follow:${cards.n.id}`), { timeout: 10_000 }).toContain('Deep, but only twelve')
  const again = cardIn(await open(page, cards.n.sid), cards.n.id)
  await expect(again.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  await expect(decisionFieldOf(again)).toHaveValue('Deep, but only twelve')
  // Never in a box: none draws a field.
  await expect(fieldOf(boxesOf(again).last())).toHaveCount(0)
  await expect(decisionOf(again).locator('textarea')).toHaveCount(0)
  await decisionFieldOf(again).fill('')
  await boxesOf(again).last().getByTestId('org-thread-entry-ack').click()
  await expect(boxesOf(again).last()).toHaveAttribute('data-ack-stay-box', '')
  // The options stay.
  await expect(again.getByTestId('org-answer-option')).toHaveCount(3)
})

test('Z: turning into a decision changes no box: the same two boxes, in the same order and place; the card\'s one field moves into the decision; the decision last', async ({ page, request }) => {
  test.skip(!WALK, 'stills only')
  const view = await open(page, cards.z.sid)
  const card = cardIn(view, cards.z.id)
  await expect(boxesOf(card)).toHaveCount(2, { timeout: 30_000 })
  // One look at the card, taken in the page at one instant. Six reads one after another met a card
  // drawn again between them: a box one read had taken was off the page by the time its place was
  // asked, and `closest` found no card (2026-12-13, this walk red in 2 runs of 3).
  const look = () => card.evaluate((c) => {
    // The card itself drawn again since it was found: look again.
    if (!c.isConnected) return null
    const els = Array.from(c.querySelectorAll<HTMLElement>('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]'))
    const top = c.getBoundingClientRect().top
    const tool: Record<string, string> = { 'action-snooze': 'snooze', 'org-thread-snooze': 'snooze', 'org-thread-watch': 'watch' }
    return {
      kinds: els.map((e) => e.getAttribute('data-kind')),
      fields: els.map((e) => !!e.querySelector('textarea')),
      acks: els.map((e) => !!e.querySelector('[data-testid="org-thread-entry-ack"]')),
      text: els.map((e) => e.innerText),
      // Each box's top from the card's own top, and on the page.
      tops: els.map((e) => { const t = e.getBoundingClientRect().top; return { inCard: Math.round(t - top), page: Math.round(t) } }),
      // The foot's tools, outside the boxes: a held card's Snooze is its ask's (action-snooze), a thread's its own.
      foot: Array.from(c.querySelectorAll('[data-testid="action-snooze"], [data-testid="org-thread-snooze"], [data-testid="org-thread-watch"], [data-testid="org-thread-menu-btn"]'))
        .filter((e) => !e.closest('[data-testid="org-thread-entry"]'))
        .map((e) => tool[e.getAttribute('data-testid')!] ?? 'menu'),
    }
  })
  type Look = Awaited<ReturnType<typeof look>>
  const read = async (): Promise<NonNullable<Look>> => {
    const got: { v: Look } = { v: null }
    await expect.poll(async () => (got.v = await look()) !== null, { timeout: 15_000 }).toBe(true)
    return got.v!
  }
  const before = await read()
  expect(before.kinds).toEqual(['update', 'answer'])
  // One field per card, the card's at its end (2026-12-20): none in a box; it files under the newest box.
  expect(before.fields).toEqual([false, false])
  await expect(fieldsOf(card)).toHaveCount(1)
  await expect(cardFieldOf(card)).toHaveCount(1)
  // No menu: it held only what the AI alone does since 2026-12-24 (merge, split, move).
  expect(before.foot).toEqual(['snooze', 'watch'])
  await still(card, `${TAG}-Z-before-needs-1440-light`)
  await ask(request, cards.z.task, Z_ASK, [{ id: 'yes', label: 'Buy one', recommended: true }, { id: 'no', label: 'Not this year' }])
  await heldOn(request, cards.z.task, cards.z.id)
  await expect(card.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 30_000 })
  const after = await read()
  console.log(`Z boxes before ${JSON.stringify(before.tops)} after ${JSON.stringify(after.tops)}; foot before ${JSON.stringify(before.foot)} after ${JSON.stringify(after.foot)}`)
  const off = PART2 ? 1 : 0
  expect(after.kinds.slice(off, off + 2)).toEqual(before.kinds)
  // The card's one field now files under the decision: no box beside it draws one.
  expect(after.fields.slice(off, off + 2)).toEqual([false, false])
  if (!PART2) expect(await filesUnder(card)).toBe('decision')
  await expect(fieldsOf(card)).toHaveCount(1)
  await expect(decisionFieldOf(card)).toBeVisible()
  expect(after.acks.slice(off, off + 2)).toEqual(before.acks)
  expect(await flatText(card)).toEqual([])
  // The foot keeps every tool it had: Snooze (now the ask's) and Watch (review P3).
  expect(after.foot).toEqual(before.foot)
  if (!PART2) {
    // The decision enters last, and the two boxes he had stay where they were, within a pixel (B3).
    expect(after.kinds).toEqual(['update', 'answer', 'decision'])
    for (const [i, b] of before.tops.entries()) expect(Math.abs(after.tops[i]!.inCard - b.inCard), `box ${i} in its card`).toBeLessThanOrEqual(1)
    await oneDecisionBox(card, 2)
  }
  await still(card, `${TAG}-Z-after-needs-1440-light`)
})

test('box input off: no box field, the decision\'s own field in its box', async ({ page }) => {
  test.skip(!WALK, 'stills only')
  const card = cardIn(await open(page, cards.n.sid, 1440, { ...FLAGS, threads_box_input: false }), cards.n.id)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-answer-option')).toHaveCount(3, { timeout: 30_000 })
  await expect(card.getByTestId('org-thread-box-follow-input')).toHaveCount(0)
  if (!PART2) await expect(decisionOf(card).getByPlaceholder(DECISION_FIELD)).toBeVisible()
})
