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
 *  4. a card taller than its list: the actions row stays in sight at the list's bottom edge and takes its
 *     normal place once the card's end is in view (position: sticky, never a fixed overlay).
 * The page pins production's switches for itself (page-flags.ts); the shared fixture server holds only
 * the three its reads of a reply card need, inside each test (beforeEach to afterEach), never every_experiment.
 * Every wait is for an end value; no fixed sleeps. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, endTimer, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { ACK_STAY_MS } from '../../../web/src/components/org/ack-stay'
import { ackRepliesLabel } from '../../../web/src/components/org/thread-card-ack'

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
/** The cards of one place: the whole-card press, the one-by-one press, the refused one, the tall one, two fillers. */
const CARDS = { whole: 'e1', steps: 'e2', refused: 'e3', tall: 'e4', fill1: 'e5', fill2: 'e6' } as const
const PLANTS = ['plum', 'pear', 'quince', 'cherry']

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const at = (now: number, minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const WORDS = 'The ladder is in the barn; the rows are pruned, the loppers are oiled and the ties are replaced, so nothing more is needed here before the frost. '
/** A card of `n` unread boxes, asked before any was answered (a message after an answer reads it). */
function card(where: Where, k: string, title: string, n: number, minAgo: number, long = false) {
  const now = Date.now()
  return {
    id: tid(where, k), title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(now, minAgo + 90), updatedAt: at(now, minAgo),
    messages: Array.from({ length: n }, (_, i) => ({
      id: mid(where, k, i + 1), at: at(now, minAgo + 60 - i), text: `How do the ${PLANTS[i % PLANTS.length]} rows look?`, via: 'chat', readsNothing: true,
      answer: { text: long ? WORDS.repeat(9) : `The ${PLANTS[i % PLANTS.length]} rows are pruned and tied.`, at: at(now, minAgo - i * 0.1), part: true },
    })),
  }
}
const cardsOf = (where: Where) => [
  card(where, CARDS.whole, 'Whole press', 3, 10), card(where, CARDS.steps, 'Press by press', 3, 11), card(where, CARDS.refused, 'Refused press', 3, 12),
  card(where, CARDS.tall, 'Tall card', 4, 13, true), card(where, CARDS.fill1, 'Filler one', 1, 30), card(where, CARDS.fill2, 'Filler two', 1, 31),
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
    fs.writeFileSync(`${walnutHome}/org/threads/${nodes[where].task}.json`, JSON.stringify({ version: 1, taskId: nodes[where].task, threads: cardsOf(where) }))
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${nodes[where].task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === tid(where, CARDS.whole)) ?? false, { timeout: 30_000 }).toBe(true)
  }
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
      await expect(card.getByTestId('thread-ack-stay-label').first()).toHaveText('Acknowledged')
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
      // Its end: the page's clock moves past it; the card is greyed no more.
      expect(await endTimer(page)).toBeGreaterThan(0)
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
      await expect(all).toHaveCount(0)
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

  test(`${where}: a card taller than its list keeps its actions row at the list's bottom edge, and in its place at the card's end`, async ({ page }) => {
    await openList(page, where)
    const id = tid(where, CARDS.tall)
    const card = page.locator(cardSelIn(where, id))
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText(ackRepliesLabel(4))
    const row = card.locator('.org-thread-actions, .ask-card-answer').filter({ has: page.getByTestId('org-thread-ack-all') }).first()
    // Where the list ends on screen, and the scroller it scrolls in.
    const seeAt = (offset: number | 'end') => card.evaluate((el, offset) => {
      let s = el.parentElement
      while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
      const box = s ?? document.documentElement
      const bounds = box.getBoundingClientRect()
      const bottom = Math.min(bounds.bottom, window.innerHeight)
      const c = el.getBoundingClientRect()
      box.scrollTop += offset === 'end' ? c.bottom - (bottom - 24) : c.top - (bounds.top + offset)
      return { tall: c.height > bottom - bounds.top }
    }, offset)
    const read = () => card.evaluate((el) => {
      let s = el.parentElement
      while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
      const bounds = (s ?? document.documentElement).getBoundingClientRect()
      const bottom = Math.min(bounds.bottom, window.innerHeight)
      const r = el.querySelector<HTMLElement>('[data-testid="org-thread-ack-all"]')!.closest<HTMLElement>('.org-thread-actions, .ask-card-answer')!
      const rr = r.getBoundingClientRect()
      const boxes = el.querySelectorAll('[data-testid="org-thread-entry"]')
      const last = boxes[boxes.length - 1]!.getBoundingClientRect()
      const c = el.getBoundingClientRect()
      return { position: getComputedStyle(r).position, rowTop: rr.top, rowBottom: rr.bottom, listBottom: bottom, listTop: bounds.top, lastBoxBottom: last.bottom, cardBottom: c.bottom, cardTop: c.top, cardHeight: c.height }
    })
    expect((await seeAt(40)).tall, 'the seeded card is taller than the list').toBe(true)
    await framesDrawn(page, 6)
    const heightAtTop = (await read()).cardHeight
    // The card's end is below the list: the row sits on the list's bottom edge, in sight.
    let r = await read()
    expect(r.position).toBe('sticky')
    expect(r.cardBottom, 'the card\'s end is out of sight').toBeGreaterThan(r.listBottom + 40)
    await expect.poll(async () => { const x = await read(); return Math.round(x.rowBottom - x.listBottom) }, { timeout: 5_000 }).toBeLessThanOrEqual(0)
    r = await read()
    await stills(page, page.locator(rootSel(where)), `${where}-sticky-mid`)
    expect(r.rowTop, 'the row is inside the list').toBeGreaterThanOrEqual(r.listTop)
    expect(r.listBottom - r.rowBottom, 'the row is at the list\'s bottom edge').toBeLessThanOrEqual(2)
    await expect(card.getByTestId('org-thread-ack-all')).toBeInViewport({ ratio: 1 })
    // The card's end in view: the row is in its normal place, under its last box, inside the card.
    await seeAt('end')
    await framesDrawn(page, 6)
    r = await read()
    expect(r.cardBottom).toBeLessThanOrEqual(r.listBottom)
    expect(r.rowTop, 'under the last box').toBeGreaterThanOrEqual(r.lastBoxBottom - 1)
    expect(r.rowBottom, 'inside the card').toBeLessThanOrEqual(r.cardBottom + 1)
    expect(r.cardHeight, 'the sticky row changes no height').toBeCloseTo(heightAtTop, 0)
    await stills(page, page.locator(rootSel(where)), `${where}-sticky-end`)
  })
}
