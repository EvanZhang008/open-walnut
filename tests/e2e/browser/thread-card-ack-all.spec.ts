/**
 * A card drawn as boxes has both: each box's own Acknowledge and the card's own "Acknowledge n replies"
 * (web/src/components/org/CardAckAll.tsx, thread-card-ack.ts boxesAckAll), with every flag production has
 * on, page and server alike, on invented garden cards, in the three places a list is drawn: the Org
 * page's rail, the Threads pane beside a task's chat, and Threads only:
 *
 *  1. a card with three unread boxes: the button reads "Acknowledge 3 replies" beside the three own
 *     Acknowledges; his press is ONE write naming the three boxes, the card stays in the DOM greyed whole
 *     for the stay (ACK_STAY_MS), its height and every row below it where they were (1 px), no receipt row;
 *     the stay ends with the page's clock moved past its end;
 *  2. a second card, its boxes pressed one by one: the button counts 3, 2, then is gone at one box, whose
 *     own Acknowledge is the last; after that press the card is still in the DOM, greyed whole, same height;
 *  3. a write the server refuses (rail and pane): every box live again, the button back with its count,
 *     the card's line saying why;
 *  4. a card taller than its list: the actions row is a row of its own at the card's end, in the flow,
 *     never stuck over the card's words (QA round 2 of 2026-12-20); his press there greys the card with
 *     the row where it was, "Acknowledged" in sight (2026-12-08 review, B1), and the same after the last
 *     of his presses box by box; a box's own Acknowledge reached with Tab is in view;
 *  5. the card of a task below (PoppedThreadCard.tsx) on the rail: the same press, the same facts (N3);
 *  6. a waiting card with reply boxes and the node's update: after his press and the stay, no box he
 *     acknowledged is drawn again, also on a fresh page (D1: the update came back with its Acknowledge);
 *  7. his questions as Requests (threads_request_response), 1568, 390 and 320 wide: the key at the card's foot, on a card of three
 *     Requests, on one whose decision waits with an unread answer over it and on one of a task below, reads every message in one write; nothing
 *     moves at the press or at its Undo, on the card or under it (at 390 the cards under it jumped 32 px, 2026-12-27).
 * The page pins production's switches for itself (page-flags.ts); the shared fixture server holds only
 * the three its reads of a reply card need, inside each test (beforeEach to afterEach), and the card of
 * a task below one more (threads_pop_up) inside its own test; never every_experiment.
 * Every wait is for an end value; no fixed sleeps. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { withCssColor } from './css-color'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, endTimer, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { ACK_STAY_MS } from '../../../web/src/components/org/ack-stay'
import { ackRepliesLabel, ackRequestsLabel } from '../../../web/src/components/org/thread-card-ack'
import { ACK_WORD } from '../../../web/src/components/org/stay-words'
import { atSend, rowPlace, scrollCard, type RowPlace } from './thread-card-ack-all-rows'
import { storedThreads } from '../../helpers/numbered-threads.js'
/** The card's one reply field at its end, and its Send (thread-card-field.tsx). */
const CARD_FIELD = '.org-thread-follow.is-card-field [data-testid="org-thread-follow-input"]'
const CARD_SEND = '.org-thread-follow.is-card-field [data-testid="org-thread-follow-send"]'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Orchard rows ${STAMP}`
const OUT = process.env.ACKALL_OUT ?? 'test-results/ackall'
const V: View = { width: 1440, height: 900, theme: 'light' }
const made: string[] = []
/** What this walk needs of the server (the reply card's reads); everything else the page decides. */
const SERVER_FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']
let walnutHomeOfRun = ''
let releaseServer: RestoreServerFlags | undefined

type Where = 'rail' | 'pane' | 'only'
const WHERES: Where[] = ['rail', 'pane', 'only']
interface Node { task: string; sid: string }
const nodes: Record<Where, Node> = { rail: { task: '', sid: '' }, pane: { task: '', sid: '' }, only: { task: '', sid: '' } }
// Ids the server accepts: a prefix and hex digits only.
const HEX = { rail: 'a1', pane: 'b2', only: 'c3' } as const
const tid = (where: Where, k: string) => `th-${HEX[where]}${k}`.padEnd(15, '0')
const mid = (where: Where, k: string, i: number) => `tm-${HEX[where]}${k}${i}`.padEnd(15, '0')
/** The cards of one place: the whole-card press, the one-by-one press, the refused one, two tall ones, two fillers, a waiting one with the node's update. */
const CARDS = { whole: 'e1', steps: 'e2', refused: 'e3', tall: 'e4', fill1: 'e5', fill2: 'e6', tallSteps: 'e7', waiting: 'e8' } as const
/** The card of a task below the rail's lead (threads_pop_up). */
const BELOW = 'f1'
/** Cards of the Threads-only list whose questions are Requests: three of them, three beside a decision that waits, and three on a task below. */
const REQUESTS = { plain: 'd1', decides: 'd2', below: 'd3' } as const
const REQUEST_FLAGS = ['threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response']
const REQUEST_SERVER = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const PLANTS = ['plum', 'pear', 'quince', 'cherry']

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (now: number, minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const WORDS = 'The ladder is in the barn; the rows are pruned, the loppers are oiled and the ties are replaced, so nothing more is needed here before the frost. '
/** A card of `n` unread boxes, asked before any was answered (a message after an answer reads it). */
function card(where: Where, k: string, title: string, n: number, minAgo: number, long = false, extra: { state?: string; via?: string; update?: string } = {}) {
  const now = Date.now()
  return {
    id: tid(where, k), title: `${title} ${STAMP}`, titled: true, state: extra.state ?? 'answered', createdAt: at(now, minAgo + 90), updatedAt: at(now, minAgo),
    // The node's update, written after the answers: a box of its own with its Acknowledge.
    ...(extra.update ? { reply: extra.update, replyAt: at(now, minAgo - 1) } : {}),
    messages: Array.from({ length: n }, (_, i) => ({
      id: mid(where, k, i + 1), at: at(now, minAgo + 60 - i), text: `How do the ${PLANTS[i % PLANTS.length]} rows look?`, via: extra.via ?? 'chat', readsNothing: true,
      answer: { text: long ? WORDS.repeat(9) : `The ${PLANTS[i % PLANTS.length]} rows are pruned and tied.`, at: at(now, minAgo - i * 0.1), part: true },
    })),
  }
}
/** Three questions of his as Requests, one answer each, none read; `decides`: the second's answer stands over a decision that waits. */
function requests(k: string, title: string, minAgo: number, decides = false) {
  const now = Date.now(), ask = 'Which bed gets the beans?', askId = `ask-beans-${k}`, labels = ['East', 'West'], when = at(now, minAgo)
  const reply = (n: number, i: number, ago: number, text: string, more: object = {}) => ({ name: `A${i}`, id: `rp-0000003e${k}${n}${i}`, at: at(now, ago), filedAt: at(now, ago), kind: 'answer', from: 'answer', placed: true, text, ...more })
  const asked = (n: number, replies: object[]) => ({ id: mid('only', k, n), at: at(now, minAgo + 60 - n * 10), text: `How does the ${PLANTS[n]} row look?`, via: 'chat', req: n, round: 'A', readsNothing: true, asks: `How does the ${PLANTS[n]} row look?`, replies })
  return {
    id: tid('only', k), title: `${title} ${STAMP}`, titled: true, state: decides ? 'needs' : 'answered', createdAt: at(now, minAgo + 90), updatedAt: when,
    ...(decides ? { ask, askId, needsAt: when, options: labels.map((label, i) => ({ id: `o${i + 1}`, label })), reply: ask, replyAt: when } : {}),
    messages: [1, 2, 3].map((n) => asked(n, [reply(n, 1, minAgo + 58 - n * 10, `The ${PLANTS[n]} row is pruned and tied.`), ...(decides && n === 2 ? [reply(n, 2, minAgo, ask, { kind: 'ask', from: 'ask', ask, askId, options: labels })] : [])])),
  }
}
const cardsOf = (where: Where) => [
  ...(where === 'only' ? [requests(REQUESTS.plain, 'Rows as requests', 8), requests(REQUESTS.decides, 'Beans for a bed', 7, true)] : []),
  card(where, CARDS.whole, 'Whole press', 3, 10), card(where, CARDS.steps, 'Press by press', 3, 11), card(where, CARDS.refused, 'Refused press', 3, 12),
  card(where, CARDS.tall, 'Tall card', 4, 13, true), card(where, CARDS.fill1, 'Filler one', 1, 30), card(where, CARDS.fill2, 'Filler two', 1, 31),
  card(where, CARDS.tallSteps, 'Tall press by press', 3, 14, true),
  card(where, CARDS.waiting, 'Waiting with an update', 2, 15, false, { state: 'pending', update: 'The quince rows wait for the new ties from the shop.' }),
]

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  nodes.rail.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(nodes.rail.task)
  for (const where of ['pane', 'only'] as const) {
    nodes[where].task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the ${where} rows ${STAMP}`, project: PROJECT, source: 'local' })).task.id
    made.push(nodes[where].task)
    await send(request, 'patch', `/api/tasks/${nodes[where].task}`, { threads_on: true, ...(where === 'only' ? { threads_only: true } : {}) })
  }
  for (const where of WHERES) {
    fs.writeFileSync(`${walnutHome}/org/threads/${nodes[where].task}.json`, storedThreads({ version: 1, taskId: nodes[where].task, threads: cardsOf(where) }))
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${nodes[where].task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === tid(where, CARDS.whole)) ?? false, { timeout: 30_000 }).toBe(true)
  }
  // A task below the rail's lead, whose card (his follow-ups answered, unread) the lead's rail lists.
  const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Graft the rows ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: nodes.rail.task })).task.id
  made.push(below)
  await send(request, 'patch', `/api/tasks/${below}`, { threads_on: true })
  // A lead lists a thread of a task below while his reply on it is on its way (thread-popup.ts): his
  // newest message waits for the task (no session to take it yet) and reads nothing before it, so the
  // three follow-ups answered before it stay unread and the card owes him an answer: his press on the
  // card reads the three and the card stays listed (a press that closed it would take it off the lead's list).
  const grafts = card('rail', BELOW, 'Grafts below', 3, 16, true, { via: 'follow-up' })
  grafts.messages.push({ id: mid('rail', BELOW, 4), at: at(Date.now(), 2), text: 'And the cherry grafts?', via: 'chat', readsNothing: true, delivery: { state: 'pending' } } as unknown as typeof grafts.messages[number])
  // The same for the Threads-only list, its questions Requests.
  const under = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Stake the rows ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: nodes.only.task })).task.id
  made.push(under)
  await send(request, 'patch', `/api/tasks/${under}`, { threads_on: true })
  const stakes = requests(REQUESTS.below, 'Stakes below', 6)
  stakes.messages.push({ id: mid('only', REQUESTS.below, 4), at: at(Date.now(), 2), text: 'And the cherry stakes?', via: 'chat', req: 4, round: 'A', readsNothing: true, asks: 'And the cherry stakes?', replies: [], delivery: { state: 'pending' } } as unknown as typeof stakes.messages[number])
  fs.writeFileSync(`${walnutHome}/org/threads/${under}.json`, storedThreads({ version: 1, taskId: under, threads: [stakes] }))
  fs.writeFileSync(`${walnutHome}/org/threads/${below}.json`, storedThreads({ version: 1, taskId: below, threads: [grafts] }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${below}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === tid('rail', BELOW)) ?? false, { timeout: 30_000 }).toBe(true)
  for (const where of ['rail', 'pane', 'only'] as const) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: nodes[where].task })
    await expect.poll(async () => (nodes[where].sid = (await (await request.get(`/api/tasks/${nodes[where].task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(OUT, { recursive: true })
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const rootSel = (where: Where): string => {
  if (where === 'rail') return RAIL
  const panel = `.main-page-session-column .session-panel[data-session-id="${nodes[where].sid}"]`
  return where === 'pane' ? `${panel} [data-testid="session-threads-pane"]` : `${panel} [data-testid="threads-only-view"]`
}
const cardSelIn = (where: Where, id: string) => `${rootSel(where)} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

/** The list of `where` open, ready for a press. */
async function openList(page: Page, where: Where): Promise<Locator> {
  await preparePage(page, V, PROD)
  if (where === 'rail') {
    await openLead(page, PROJECT, tid(where, CARDS.fill2))
    return page.locator(rootSel(where))
  }
  await seedColumns(page, [nodes[where].sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${nodes[where].sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  if (where === 'pane') {
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  const list = page.locator(rootSel(where))
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(cardSelIn(where, tid(where, CARDS.fill2)))).toBeVisible({ timeout: 30_000 })
  return list
}

/** The card shown whole (a card folded by its word opens), in view. */
async function openCard(page: Page, where: Where, id: string): Promise<Locator> {
  const card = page.locator(cardSelIn(where, id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 6)
  return card
}

/** The card's height and where every other card of its list stands relative to its top (scroll-free). */
async function layoutOf(card: Locator): Promise<{ height: number; rows: Record<string, number> }> {
  return card.evaluate((el) => {
    const root = el.closest('[data-testid="org-rail"], [data-testid="session-threads-pane"], [data-testid="threads-only-view"]')!
    const top = el.getBoundingClientRect().top
    const rows: Record<string, number> = {}
    root.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])').forEach((c) => { if (c !== el) rows[c.dataset.threadId!] = c.getBoundingClientRect().top - top })
    return { height: el.getBoundingClientRect().height, rows }
  })
}
function sameLayout(a: Awaited<ReturnType<typeof layoutOf>>, b: Awaited<ReturnType<typeof layoutOf>>, what: string): void {
  expect(b.height, `${what}: the card's height`).toBeCloseTo(a.height, 0)
  for (const [id, d] of Object.entries(a.rows)) expect(b.rows[id], `${what}: the row ${id} below or above`).toBeCloseTo(d, 0)
}

/** Every PATCH of the thread's write the page sends, as parsed bodies. */
function patchesOf(page: Page, id: string): Array<{ ack_answers?: Array<{ id: string; at: string }>; [k: string]: unknown }> {
  const out: Array<{ ack_answers?: Array<{ id: string; at: string }> }> = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes(`/threads/${id}`)) out.push(r.postDataJSON() as { ack_answers?: Array<{ id: string; at: string }> }) })
  return out
}
const ownAck = (card: Locator, ackId: string) => card.locator(`[data-testid="org-thread-entry"][data-ack-id="${ackId}"]`).getByTestId('org-thread-entry-ack')
const stills = async (page: Page, target: Locator, name: string): Promise<void> => {
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await target.boundingBox())!
  const vp = page.viewportSize()!
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(1280, r.width, vp.width - Math.max(0, r.x)), height: Math.min(r.height, vp.height - Math.max(0, r.y)) } })
}

for (const where of WHERES) {
  if (where !== 'only') {
    test(`${where}: a card with three unread boxes has both; the card's press is one write and greys the card whole, in place`, async ({ page }) => {
      await openList(page, where)
      const id = tid(where, CARDS.whole)
      const msgs = [1, 2, 3].map((i) => mid(where, CARDS.whole, i))
      const card = await openCard(page, where, id)
      const all = card.getByTestId('org-thread-ack-all')
      await expect(all).toHaveText(ackRepliesLabel(3))
      for (const m of msgs) await expect(ownAck(card, m)).toBeVisible()
      await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
      await stills(page, card, `${where}-whole-before`)
      const before = await layoutOf(card)
      const sent = patchesOf(page, id)
      const pressedFrom = await page.evaluate(() => Date.now())
      const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
      await all.click()
      expect((await answered).status()).toBe(200)
      const answeredBy = await page.evaluate(() => Date.now())
      // ONE write, the three boxes as drawn, nothing else.
      expect(sent).toHaveLength(1)
      expect(Object.keys(sent[0]!)).toEqual(['ack_answers'])
      expect(sent[0]!.ack_answers!.map((a) => a.id).sort()).toEqual([...msgs].sort())
      // Greyed whole, in place: in the DOM, its height and every row where it was, no fold, no receipt row.
      await expect(card).toHaveAttribute('data-ack-stay', '')
      await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText(ACK_WORD)
      // The label stands at the boxes' left edge, not at the wider edge of the row that holds it.
      const labelLeft = (await card.getByTestId('thread-ack-stay-label').first().boundingBox())!.x
      const boxLeft = (await card.getByTestId('org-thread-entry').first().boundingBox())!.x
      expect(Math.abs(labelLeft - boxLeft)).toBeLessThanOrEqual(2)
      await expect(all).toBeHidden()
      await framesDrawn(page, 10)
      await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
      await expect(page.locator(cardSelIn(where, id))).toHaveCount(1)
      sameLayout(before, await layoutOf(card), 'greyed whole')
      await stills(page, card, `${where}-whole-after`)
      // The stay is the list's one timer: ACK_STAY_MS from the press.
      const until = Number(await card.getAttribute('data-ack-until'))
      expect(until).toBeGreaterThanOrEqual(pressedFrom + ACK_STAY_MS)
      expect(until).toBeLessThanOrEqual(answeredBy + ACK_STAY_MS)
      // He has the Clear all key (threads_ack_clear, on with every experiment), so no clock ends a grey:
      // the page's clock moves past the stay's end, and the card is greyed still.
      expect(await endTimer(page)).toBeGreaterThan(0)
      await framesDrawn(page, 10)
      await expect(card).toHaveAttribute('data-ack-stay', '')
      // Its end is his Clear all (a card under his pointer keeps its section, so the pointer leaves it): greyed no more.
      await card.getByTestId('thread-ack-stay-clear').first().click()
      await page.mouse.move(5, 5)
      await expect(page.locator(`${cardSelIn(where, id)}[data-ack-stay]`)).toHaveCount(0)
    })

    test(`${where}: pressing the boxes one by one, the button counts 3, 2 and is gone at 1; the card stays greyed whole after the last`, async ({ page }) => {
      await openList(page, where)
      const id = tid(where, CARDS.steps)
      const msgs = [1, 2, 3].map((i) => mid(where, CARDS.steps, i))
      const card = await openCard(page, where, id)
      const all = card.getByTestId('org-thread-ack-all')
      const before = await layoutOf(card)
      const sent = patchesOf(page, id)
      const press = async (m: string) => {
        const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
        await ownAck(card, m).click()
        expect((await answered).status()).toBe(200)
      }
      await expect(all).toHaveText(ackRepliesLabel(3))
      await press(msgs[0]!)
      await expect(card.locator(`[data-ack-stay-box][data-ack-id="${msgs[0]}"]`)).toHaveCount(1)
      await expect(all).toHaveText(ackRepliesLabel(2))
      sameLayout(before, await layoutOf(card), 'one box greyed')
      await press(msgs[1]!)
      // One left: it says that one and stays live (2026-12-11 picture review).
      await expect(all).toHaveText(ackRepliesLabel(1))
      await expect(ownAck(card, msgs[2]!)).toBeVisible()
      sameLayout(before, await layoutOf(card), 'two boxes greyed')
      await press(msgs[2]!)
      // After the last press the card is still there, greyed whole, as tall as before.
      await expect(card).toHaveAttribute('data-ack-stay', '')
      await framesDrawn(page, 10)
      await expect(page.locator(cardSelIn(where, id))).toHaveCount(1)
      sameLayout(before, await layoutOf(card), 'after the last box')
      await stills(page, card, `${where}-steps-after`)
      expect(sent.map((p) => p.ack_answers!.map((a) => a.id))).toEqual(msgs.map((m) => [m]))
    })

    test(`${where}: a card press the server refuses puts every box and the button back, with the line saying why`, async ({ page }) => {
      await openList(page, where)
      const id = tid(where, CARDS.refused)
      const card = await openCard(page, where, id)
      const all = card.getByTestId('org-thread-ack-all')
      await expect(all).toHaveText(ackRepliesLabel(3))
      const refuse = (route: Route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The orchard shed is locked.' }) }) : route.fallback())
      await page.route((u) => u.pathname.includes(`/threads/${id}`), refuse)
      await all.click()
      await expect(card.getByTestId('org-thread-write-failed')).toBeVisible({ timeout: 30_000 })
      await expect(card).not.toHaveAttribute('data-ack-stay', '')
      await expect(card.locator('[data-ack-stay-box]')).toHaveCount(0)
      await expect(all).toHaveText(ackRepliesLabel(3))
      await expect(all).toBeVisible()
      for (const i of [1, 2, 3]) await expect(ownAck(card, mid(where, CARDS.refused, i))).toBeVisible()
      await stills(page, card, `${where}-refused`)
    })
  }

  // 2026-12-19, QA: the card's one field low in it (at its end), its Send under the stuck row. The row is
  // stuck no more (QA round 2 of 2026-12-20): low in the list, nothing lies over its Send. Writes nothing.
  test(`${where}: a field low in a tall card: nothing lies over its Send, and his click on it keeps the focus there`, async ({ page }) => {
    await openList(page, where)
    const card = page.locator(cardSelIn(where, tid(where, CARDS.tall)))
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    const field = card.locator(CARD_FIELD)
    await expect(field, 'the card\'s one field').toHaveCount(1)
    expect((await scrollCard(card, 40)).tall).toBe(true)
    await framesDrawn(page, 4)
    // The field's middle (its Send's) just above the list's bottom edge.
    await scrollCard(card, { at: CARD_FIELD, px: 24 })
    await framesDrawn(page, 4)
    const before = await atSend(card)
    expect(before.hit, `nothing lies over its Send: ${JSON.stringify(before)}`).toBe('send')
    // As he does: a click on the field.
    const f = (await field.boundingBox())!
    await page.mouse.click(f.x + 12, Math.max(f.y, before.fieldTop) + 4)
    await expect(field).toBeFocused()
    await framesDrawn(page, 6)
    const after = await atSend(card)
    expect(after.hit, `its Send is clear: ${JSON.stringify(after)}`).toBe('send')
    expect(after.focused, 'the focus stays in the field').toBe(true)
    await stills(page, page.locator(rootSel(where)), `${where}-send-clear`)
  })

  // Review r1 B1 (2026-12-20): his press on a Send low in the list, its down and up a frame apart (a real
  // press), the field not focused: the press is the click he aimed and his words go. The send is answered
  // here on the page's own socket, never filed.
  test(`${where}: a press on a Send low in the list, down and up a frame apart, sends his words`, async ({ page }) => {
    const sends: string[] = []
    await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
      const server = socket.connectToServer()
      socket.onMessage((message) => {
        let frame: { type?: string; method?: string; id?: string; payload?: Record<string, unknown> } = {}
        try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
        if (frame.type === 'req' && frame.method === 'session:send' && frame.payload?.threadRe) {
          sends.push(JSON.stringify(frame.payload))
          socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Held by the test.' }))
          return
        }
        server.send(message)
      })
      server.onMessage((message) => socket.send(message))
    })
    await openList(page, where)
    const card = page.locator(cardSelIn(where, tid(where, CARDS.tall)))
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    const field = card.locator(CARD_FIELD)
    await field.click()
    await page.keyboard.type('Are the tall rows tied?')
    await field.evaluate((el) => (el as HTMLElement).blur())
    expect((await scrollCard(card, 40)).tall).toBe(true)
    await framesDrawn(page, 4)
    // The Send's middle just above the list's bottom edge.
    await scrollCard(card, { at: CARD_SEND, px: 20 })
    await framesDrawn(page, 4)
    expect((await atSend(card)).hit, 'nothing lies over its Send').toBe('send')
    const send = (await card.locator(CARD_SEND).boundingBox())!
    // His press on it: down, a frame, up.
    await page.mouse.move(send.x + send.width / 2, send.y + send.height / 2)
    await page.mouse.down()
    await framesDrawn(page, 1)
    await page.mouse.up()
    await expect.poll(() => sends.length, { timeout: 10_000 }).toBeGreaterThan(0)
    await framesDrawn(page, 30)
    // One message of his: a refused send is tried once more as the same message (its userUuid, confirmLetterAnswer).
    const messages = new Set(sends.map((x) => (JSON.parse(x) as { userUuid?: string }).userUuid))
    expect(messages.size, JSON.stringify(sends)).toBe(1)
    expect(sends[0]).toContain('Are the tall rows tied?')
  })

  test(`${where}: a card taller than its list has its actions row at its end, never over its words, and there when he presses it`, async ({ page }) => {
    await openList(page, where)
    const id = tid(where, CARDS.tall)
    const card = page.locator(cardSelIn(where, id))
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(4))
    expect((await scrollCard(card, 40)).tall, 'the seeded card is taller than the list').toBe(true)
    await framesDrawn(page, 6)
    const heightAtTop = (await rowPlace(card)).cardHeight
    // The card's end is below the list: the row is there with it, under the last box, out of sight; nothing lies over the words.
    let r = await rowPlace(card)
    expect(r.position).not.toBe('sticky')
    expect(r.cardBottom, 'the card\'s end is out of sight').toBeGreaterThan(r.listBottom + 40)
    expect(r.rowTop, 'under the last box').toBeGreaterThanOrEqual(r.lastBoxBottom - 1)
    expect(r.rowTop, 'below the list, with the card\'s end').toBeGreaterThan(r.listBottom)
    await stills(page, page.locator(rootSel(where)), `${where}-tall-mid`)
    // The card's end in view: the row in its place, under its last box, inside the card, on the card's own ground (N1).
    await scrollCard(card, 'end')
    await framesDrawn(page, 6)
    r = await rowPlace(card)
    expect(r.cardBottom).toBeLessThanOrEqual(r.listBottom)
    expect(r.rowTop, 'under the last box').toBeGreaterThanOrEqual(r.lastBoxBottom - 1)
    expect(r.rowBottom, 'inside the card').toBeLessThanOrEqual(r.cardBottom + 1)
    expect(r.cardHeight, 'the row changes no height').toBeCloseTo(heightAtTop, 0)
    await expect(card.getByTestId('org-thread-ack-all')).toBeInViewport({ ratio: 1 })
    expect(await groundsOf(card), 'the row and the card share one ground').toEqual({ same: true })
    await stills(page, page.locator(rootSel(where)), `${where}-tall-end`)
    // His press there greys the card, the row where it was (B1).
    await pressInPlace(page, card, id, () => pointerClick(page, card.getByTestId('org-thread-ack-all')), `${where}-tall-after-press`, rootSel(where))
  })

  test(`${where}: on a tall card pressed box by box, the actions row stays where it was through the last press`, async ({ page }) => {
    await openList(page, where)
    const id = tid(where, CARDS.tallSteps)
    const msgs = [1, 2, 3].map((i) => mid(where, CARDS.tallSteps, i))
    const card = await openCard(page, where, id)
    const all = card.getByTestId('org-thread-ack-all')
    await expect(all).toHaveText(ackRepliesLabel(3))
    expect((await scrollCard(card, 40)).tall, 'the seeded card is taller than the list').toBe(true)
    const press = async (m: string) => {
      const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
      await ownAck(card, m).click()
      expect((await answered).status()).toBe(200)
    }
    if (where === 'rail') {
      // N2: the first box's own Acknowledge, low in the list, reached with Tab: in view, nothing over it.
      const target = `[data-testid="org-thread-entry"][data-ack-id="${msgs[0]}"] [data-testid="org-thread-entry-ack"]`
      await scrollCard(card, { at: target, px: 18 })
      await framesDrawn(page, 4)
      await focusBefore(card, target)
      await page.keyboard.press('Tab')
      await expect(ownAck(card, msgs[0]!)).toBeFocused()
      await framesDrawn(page, 6)
      const shown = (await ownAck(card, msgs[0]!).boundingBox())!
      const after = await rowPlace(card)
      expect(shown.y + shown.height, 'the focused Acknowledge is inside the list').toBeLessThanOrEqual(after.listBottom + 0.5)
      expect(shown.y, 'and inside the list').toBeGreaterThanOrEqual(after.listTop)
    }
    // From the card's end up: the last box, then the second; the count follows to the one left, the row stays at the card's end.
    await press(msgs[2]!)
    await expect(all).toHaveText(ackRepliesLabel(2))
    await press(msgs[1]!)
    await expect(all).toHaveText(ackRepliesLabel(1))
    expect((await rowPlace(card)).position, 'the row is never stuck').not.toBe('sticky')
    // The first box's Acknowledge in sight: his last press greys the card whole, the row where it was.
    await scrollCard(card, { at: `[data-testid="org-thread-entry"][data-ack-id="${msgs[0]}"] [data-testid="org-thread-entry-ack"]`, px: 200 })
    await stills(page, page.locator(rootSel(where)), `${where}-steps-tall-before-last`)
    await pressInPlace(page, card, id, () => pointerClick(page, ownAck(card, msgs[0]!)), `${where}-steps-tall-after-last`, rootSel(where))
  })
}

test('rail: the card of a task below draws the button in its own row at its end, and his press there greys it in place', async ({ page, request }) => {
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_pop_up: true })
  try {
    const id = tid('rail', BELOW)
    // The lead's list holds the card of the task below (the server reads it with the switch held).
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${nodes.rail.task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === id) ?? false, { timeout: 30_000 }).toBe(true)
    await openList(page, 'rail')
    const card = await openCard(page, 'rail', id)
    await expect(card).toHaveClass(/\bis-popped\b/)
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
    expect((await scrollCard(card, 40)).tall, 'the seeded card is taller than the list').toBe(true)
    await scrollCard(card, 'end')
    await framesDrawn(page, 6)
    const r = await rowPlace(card)
    expect(r.position, 'the row is never stuck').not.toBe('sticky')
    expect(r.rowTop, 'under the last box').toBeGreaterThanOrEqual(r.lastBoxBottom - 1)
    expect(await groundsOf(card), 'the row and the card share one ground').toEqual({ same: true })
    await stills(page, page.locator(RAIL), 'rail-popped-before-press')
    await pressInPlace(page, card, id, () => pointerClick(page, card.getByTestId('org-thread-ack-all')), 'rail-popped-after-press', RAIL)
  } finally {
    await release(request)
  }
})

test('rail: a waiting card\'s press reads its replies and the node\'s update; after the stay none of them is drawn again', async ({ page, request }) => {
  await openList(page, 'rail')
  const id = tid('rail', CARDS.waiting)
  const card = await openCard(page, 'rail', id)
  // Two replies and the update, each with its own Acknowledge: the card's button reads three.
  await expect(card.locator('[data-testid="org-thread-entry"][data-ack-id="description"]').getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(3))
  const sent = patchesOf(page, id)
  const pressedFrom = await page.evaluate(() => Date.now())
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
  await card.getByTestId('org-thread-ack-all').click()
  expect((await answered).status()).toBe(200)
  expect(sent[0]!.ack_answers!.map((a) => a.id).sort()).toEqual(['description', mid('rail', CARDS.waiting, 1), mid('rail', CARDS.waiting, 2)].sort())
  await expect(card).toHaveAttribute('data-ack-stay', '')
  // The stay's end is written on it (ACK_STAY_MS from the press), but he has the Clear all key (threads_ack_clear,
  // on with every experiment), so no clock ends it: the page's clock moved past that end, the card is greyed still.
  expect(Number(await card.getAttribute('data-ack-until'))).toBeGreaterThanOrEqual(pressedFrom + ACK_STAY_MS)
  expect(await endTimer(page)).toBeGreaterThan(0)
  await framesDrawn(page, 10)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  // His Clear all ends it (a card under his pointer keeps its section, so the pointer leaves it).
  await card.getByTestId('thread-ack-stay-clear').first().click()
  await page.mouse.move(5, 5)
  await expect(page.locator(`${cardSelIn('rail', id)}[data-ack-stay]`)).toHaveCount(0)
  await framesDrawn(page, 10)
  await expect(noAckLeft(page, id)).resolves.toBe(0)
  // The server keeps every read: the update's own mark is stored, and a fresh page draws nothing he acknowledged.
  const stored = async () => ((await (await request.get(`/api/v1/tasks/${nodes.rail.task}/threads`)).json()) as { threads?: Array<{ id: string; entriesRead?: { description?: string } }> }).threads?.find((t) => t.id === id)
  expect((await stored())?.entriesRead?.description, 'the update\'s read mark').toBeTruthy()
  const fresh = await page.context().newPage()
  try {
    await openList(fresh, 'rail')
    await expect(noAckLeft(fresh, id)).resolves.toBe(0)
  } finally {
    await fresh.close()
  }
})

/** Each card, and the widths it is read at: at 320 the keys of its foot take two lines, and what stands there after his press takes one. */
const FEET: Array<[k: string, what: string, widths: number[]]> = [
  [REQUESTS.plain, 'three Requests', [1568, 390, 320]], [REQUESTS.decides, 'three Requests, a decision waiting in one', [1568, 390]], [REQUESTS.below, 'three Requests of a task below', [1568, 390]],
]
for (const [k, what, widths] of FEET) for (const width of widths) {
  test(`only: ${what}: the foot key reads every message in one write, and neither it nor its Undo moves anything (${width})`, async ({ page, request }) => {
    const release = await holdServerFlags(request, walnutHomeOfRun, { ...REQUEST_SERVER, ...(k === REQUESTS.below ? { threads_pop_up: true } : {}) })
    try {
      const id = tid('only', k), decides = k === REQUESTS.decides
      await preparePage(page, { ...V, width, height: width < 700 ? 844 : 1003 }, [...PROD, ...REQUEST_FLAGS])
      await seedColumns(page, [nodes.only.sid])
      await loadHome(page)
      const card = await openCard(page, 'only', id)
      const all = card.getByTestId('org-thread-ack-all')
      await expect(all).toHaveText(decides ? /^Acknowledge/ : ackRequestsLabel(3))
      await expect(all).toHaveAttribute('data-n', '3')
      const own = card.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true })
      await expect(own).toHaveCount(3)
      await all.scrollIntoViewIfNeeded()
      await stills(page, page.locator(rootSel('only')), `7-${k}-${width}-before`)
      if (width === 320) expect(await card.locator('.ask-card-tools').first().evaluate((el) => el.getBoundingClientRect().top) - await all.evaluate((el) => el.getBoundingClientRect().bottom), 'two lines of keys').toBeGreaterThan(-1)
      const before = await layoutOf(card), tops = () => card.evaluate((el) => el.getBoundingClientRect().top), at0 = await tops()
      const sent = patchesOf(page, id)
      await all.click()
      const undo = card.getByRole('button', { name: 'Undo', exact: true }).filter({ visible: true })
      await expect(undo).toHaveCount(1)
      await expect(own).toHaveCount(0)
      expect(sent, 'one write, whatever it reads').toHaveLength(1)
      await framesDrawn(page, 10)
      await stills(page, page.locator(rootSel('only')), `7-${k}-${width}-after`)
      sameLayout(before, await layoutOf(card), 'his press')
      expect(await tops(), 'the card stands where it stood').toBeCloseTo(at0, 0)
      if (decides) await expect(card.getByTestId('org-thread-options').getByRole('button', { name: 'East' }), 'the decision goes on asking').toBeEnabled()
      // In view first: the press itself scrolls to it.
      await undo.scrollIntoViewIfNeeded()
      const at1 = await tops()
      await undo.click()
      await expect(own).toHaveCount(3)
      await expect(all).toHaveAttribute('data-n', '3')
      await framesDrawn(page, 10)
      sameLayout(before, await layoutOf(card), 'his Undo')
      expect(await tops(), 'the card stands where it stood').toBeCloseTo(at1, 0)
    } finally {
      await release(request)
    }
  })
}

/** The card shown whole if it is folded, then every Acknowledge drawn for it anywhere on the page (its boxes', the card's). */
async function noAckLeft(page: Page, id: string): Promise<number> {
  const cards = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  for (const c of await cards.all()) if (await c.getByTestId('org-thread-folded').count()) await c.getByTestId('org-thread-show').click()
  await framesDrawn(page, 4)
  return page.locator(`[data-thread-id="${id}"] :is([data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"])`).count()
}

/**
 * His press on a card with "Acknowledge n replies" in its own row at its end: the card greys whole in
 * place, the row's top where it was (1 px), "Acknowledged" inside the viewport when the row was in sight,
 * and the card's height and every other row where they were (B1).
 */
async function pressInPlace(page: Page, card: Locator, id: string, click: () => Promise<void>, still: string, root: string): Promise<void> {
  const before: RowPlace = await rowPlace(card)
  const rows = await layoutOf(card)
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/threads/${id}`), { timeout: 30_000 })
  await click()
  expect((await answered).status()).toBe(200)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await framesDrawn(page, 10)
  const after = await rowPlace(card)
  expect(after.position, 'the row is never stuck, in the stay too').not.toBe('sticky')
  expect(Math.abs(after.rowTop - before.rowTop), 'the row\'s top moved').toBeLessThanOrEqual(1)
  expect(Math.abs(after.cardTop - before.cardTop), `the card moved: ${JSON.stringify({ before, after })}`).toBeLessThanOrEqual(1)
  const label = card.locator('.org-thread-actions, .ask-card-answer').filter({ has: page.locator('.org-thread-ack-all') }).getByTestId('thread-ack-stay-label')
  await expect(label).toHaveText(ACK_WORD)
  // In sight when the row was: a press low on a tall card leaves the row at the card's end, out of sight.
  if (before.rowTop >= before.listTop && before.rowBottom <= before.listBottom) await expect(label).toBeInViewport({ ratio: 1 })
  sameLayout(rows, await layoutOf(card), 'greyed whole, the row in its place')
  expect(await groundsOf(card), 'the greyed row and the greyed card share one ground').toEqual({ same: true })
  await stills(page, page.locator(root), still)
}

/**
 * The ground the stuck row paints and the card's own ground under it, the same colour (N1). The row
 * must really paint it: a hidden row has a colour and draws nothing, so the card's words show through
 * beside "Acknowledged" (seen on the greyed stay).
 */
function groundsOf(card: Locator): Promise<{ same: boolean; row?: string; card?: string }> {
  return card.evaluate(withCssColor((toRgba) => (el: Element) => {
    const row = el.querySelector<HTMLElement>('.org-thread-ack-all')!.closest<HTMLElement>('.org-thread-actions, .ask-card-answer')!
    // The card's ground: the nearest box up from the row that paints one (a ground with no alpha paints nothing).
    let g: HTMLElement | null = row.parentElement
    while (g && g !== el.parentElement && toRgba(getComputedStyle(g).backgroundColor)[3] === 0) g = g.parentElement
    const a = getComputedStyle(row).backgroundColor
    const b = g ? getComputedStyle(g).backgroundColor : ''
    const painted = getComputedStyle(row).visibility === 'visible' && toRgba(a)[3] > 0
    return a === b && painted ? { same: true } : { same: false, row: `${a} ${getComputedStyle(row).visibility}`, card: b }
  }))
}

/**
 * His pointer's press on a key where it is on screen: the mouse at its middle, as he presses it.
 * Playwright's own click first scrolls the key into view by the list's scroll padding, which a
 * person's press never does, and that scroll is what these steps measure.
 */
async function pointerClick(page: Page, key: Locator): Promise<void> {
  await expect(key).toBeInViewport({ ratio: 1 })
  const b = (await key.boundingBox())!
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
}

/** Focuses the control that comes before `sel` in the tab order, without scrolling. */
async function focusBefore(card: Locator, sel: string): Promise<void> {
  await card.evaluate((el, sel) => {
    const target = el.querySelector<HTMLElement>(sel)!
    const all = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'))
      .filter((x) => x.tabIndex >= 0 && !(x as HTMLButtonElement).disabled && x.getClientRects().length > 0 && getComputedStyle(x).visibility !== 'hidden')
    all[all.indexOf(target) - 1]!.focus({ preventScroll: true })
  }, sel)
}
