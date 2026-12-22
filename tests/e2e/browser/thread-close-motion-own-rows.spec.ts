/**
 * What his own acknowledge makes the list draw while the copy of what he acknowledged holds its room
 * (experiment threads_close_motion with threads_fold_by_state and threads_reply_is_card, as on
 * production; web/src/components/org/leave-own-rows.ts), on a node's Threads in their groups:
 *  1. his Acknowledge of the first answer of a card with no "Earlier" line yet: the card draws that
 *     line (and "You asked"), and the other answer's own Acknowledge gives way to the card's;
 *  2. his Acknowledge of a whole card that puts it in a group that did not exist before (its head and
 *     count drawn by the server's answer, about a second into the hold);
 *  3. his Acknowledge of the one answer that kept a card at work in For your information: the card leaves with
 *     it, one close of the whole card timed from his click (2026-12-05, a live recording: the answer
 *     grey, the whole card grey about 340 ms later, gone after about 4.1 s, two report rows);
 *  4. his Acknowledge pressed inside a frame that began before it: the grey box grows from nothing
 *     in that frame and only grows (2026-12-05, a live recording in dark: whole, 83 %, whole).
 * From his click until the copy leaves the flow, nothing below it moves (0 px, read every frame), and
 * what his acknowledge drew shows in the frame the copy left the flow, then stays (2026-12-05, a live
 * recording: 21 to 51 px at the click, 30 px about 0.8 s in). From then until the page is at rest no
 * two rows' words are drawn over each other in the card or below it (the same recording: the card's
 * "Earlier" line at its place while the answer's text above it still glided up from 115 px lower).
 * Invented garden data, written into the node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { noCrossing, pressAndRecord, stillUntilOut } from './thread-own-rows-helpers'
import { framesAfterPress, untilGone } from './thread-close-motion-helpers'
import { apart, boundsFrom, endWithoutConclusion, judgeUnder } from './event-start'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Seed bank ${STAMP}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion']
const made: string[] = []
let lead = ''
const T = { two: 'th-00000000d201', solo: 'th-00000000d202', below: 'th-00000000d203', work: 'th-00000000d204', one: 'th-00000000d205' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sowing ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const threads = [
    {
      // Two questions asked before either answer, each answered, neither read (a message of his after
      // an answer would read it): two answers on the card, no Earlier line.
      id: T.two, title: `Seed order ${STAMP}`, titled: true, state: 'answered', createdAt: at(30), updatedAt: at(4),
      messages: [
        { id: 'tm-00000000d211', at: at(30), text: 'Did the bean seeds come?', via: 'chat', answer: { at: at(25), text: 'They came this morning, two packets of runner beans.' } },
        { id: 'tm-00000000d212', at: at(29), text: 'And the squash?', via: 'chat', answer: { at: at(4), text: 'The squash seeds come on Friday.' } },
      ],
    },
    {
      id: T.solo, title: `Compost bins ${STAMP}`, titled: true, state: 'answered', createdAt: at(40), updatedAt: at(6),
      messages: [{ id: 'tm-00000000d221', at: at(40), text: 'Are the compost bins emptied?', via: 'chat', answer: { at: at(6), text: 'Both are empty and turned.' } }],
    },
    {
      id: T.below, title: `Greenhouse glass ${STAMP}`, titled: true, state: 'answered', createdAt: at(80), updatedAt: at(50),
      messages: [{ id: 'tm-00000000d231', at: at(80), text: 'Is the cracked pane replaced?', via: 'chat', answer: { at: at(50), text: 'Yes, the new pane is in.' } }],
    },
    {
      // At work, its one answer (a reply's part: words for him) unread: drawn in For your information for him, that
      // answer with its own Acknowledge (a card at work has none of its own).
      id: T.one, title: `Hose reel ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(2),
      messages: [{ id: 'tm-00000000d251', at: at(60), text: 'Is the hose reel fixed?', via: 'chat', answer: { at: at(2), text: 'The reel is fixed: a new washer is in and it no longer drips.', part: true } }],
    },
    {
      id: T.work, title: `Shed roof ${STAMP}`, titled: true, state: 'working', createdAt: at(90), updatedAt: at(70),
      opener: { text: 'Mending the shed roof.', at: at(90), from: 'node', by: 'agent' }, messages: [],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page): Promise<Locator> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  return rail
}

/**
 * What to read each frame: every card, every group's head (the ones there now and any that may come),
 * the rows of the acknowledged card, and `~out`: the copy, once it is out of the flow.
 */
async function tracksOf(page: Page, card: string, copy: string): Promise<Record<string, string>> {
  const ids = await page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id]:not([data-copy])`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
  const tracks: Record<string, string> = { '~out': `[data-testid="${copy}"][style*="position: absolute"]` }
  for (const id of ids) tracks[`card ${id}`] = cardSel(id)
  for (const g of ['needs', 'read', 'triage', 'working', 'waiting', 'known', 'finished', 'done', 'archived']) tracks[`head ${g}`] = `${RAIL} [data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`
  tracks['its actions'] = `${card} .org-thread-actions`
  tracks['its Earlier line'] = `${card} [data-testid="org-thread-history"]`
  tracks['its You asked'] = `${card} [data-testid="org-thread-asked"]`
  tracks['its second answer'] = `${card} [data-testid="org-thread-entry"][data-ack-id="tm-00000000d212"]`
  return tracks
}

/** His press, every frame read (thread-own-rows-helpers.ts), in the lead's rail. */
const press = (page: Page, control: Locator, tracks: Record<string, string>, copy: string, fromTop: number) => pressAndRecord(page, RAIL, control, tracks, copy, fromTop)

test('his Acknowledge of the first answer of a card with no Earlier line: nothing below moves until the answer leaves the flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  const card = page.locator(cardSel(T.two))
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-entry')).toHaveCount(2)
  await expect(card.getByTestId('org-thread-history'), 'no Earlier line yet').toHaveCount(0)
  const entry = card.locator('[data-testid="org-thread-entry"][data-ack-id="tm-00000000d211"]')
  const fromTop = (await entry.boundingBox())!.y
  const { r, rows, changes, boxes } = await press(page, entry.getByTestId('org-thread-entry-ack'), await tracksOf(page, cardSel(T.two), 'thread-entry-leaving'), 'thread-entry-leaving', (await card.boundingBox())!.y)
  const seen = stillUntilOut(r, fromTop, changes)
  // What his acknowledge drew is there once the copy left the flow, and stays.
  expect(seen.appeared, 'the Earlier line came as the copy left the flow').toContain('its Earlier line')
  await expect(card.getByTestId('org-thread-history')).toContainText('Earlier')
  await expect(card.getByTestId('org-thread-count')).toHaveText('1 message')
  await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
  const row = rows.map((x) => (x.motion ?? x) as Record<string, unknown>).find((x) => x.played === true)
  expect(row, `its report row (${JSON.stringify(rows)})`).toMatchObject({ kind: 'his', part: 'entry', ended: 'done' })
  console.log('close motion, his answer read alone', JSON.stringify({ ...seen, row, boxes }))
  noCrossing(boxes)
  expect(errors).toEqual([])
})

test('his Acknowledge of a whole card that puts it in a group not drawn before: nothing below moves until the card leaves the flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  const card = page.locator(cardSel(T.solo))
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const groups = () => rail.locator('[data-testid="org-thread-group"]').evaluateAll((els) => els.map((g) => (g as HTMLElement).dataset.group!))
  const drawnBefore = await groups()
  const fromTop = (await card.boundingBox())!.y
  const { r, rows, changes, boxes } = await press(page, card.getByTestId('org-thread-ack'), await tracksOf(page, cardSel(T.solo), 'thread-leaving'), 'thread-leaving', fromTop)
  const seen = stillUntilOut(r, fromTop, changes)
  const drawnAfter = await groups()
  const added = drawnAfter.filter((g) => !drawnBefore.includes(g))
  expect(added, `a group not drawn before (${JSON.stringify(drawnBefore)} then ${JSON.stringify(drawnAfter)})`).not.toEqual([])
  for (const g of added) expect(seen.appeared, `${g}: its head came as the copy left the flow, or after`).toContain(`head ${g}`)
  await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
  const row = rows.map((x) => (x.motion ?? x) as Record<string, unknown>).find((x) => x.played === true)
  expect(row, `its report row (${JSON.stringify(rows)})`).toMatchObject({ kind: 'his', ended: 'done' })
  console.log('close motion, his whole card into a new group', JSON.stringify({ ...seen, added, row, boxes }))
  noCrossing(boxes)
  expect(errors).toEqual([])
})

test('his Acknowledge of the one answer that kept a card at work in For your information: one close of the whole card, timed from his click', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openLead(page)
  const card = page.locator(cardSel(T.one))
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const entry = card.locator('[data-testid="org-thread-entry"][data-ack-id="tm-00000000d251"]')
  await expect(entry.getByTestId('org-thread-entry-ack'), 'the answer\'s own Acknowledge').toBeVisible()
  await expect(card.getByTestId('org-thread-ack'), 'no Acknowledge of the card: it is at work').toHaveCount(0)
  const fromTop = (await card.boundingBox())!.y
  const tracks = { ...(await tracksOf(page, cardSel(T.one), 'thread-leaving')), '~answer copy': '[data-testid="thread-entry-leaving"]', '~card copy': '[data-testid="thread-leaving"]' }
  const { r, rows, changes, boxes, copyStart } = await press(page, entry.getByTestId('org-thread-entry-ack'), tracks, 'thread-leaving', fromTop)
  const { lower: after, upper: afterSent } = framesAfterPress(r)
  const firstCopy = (frames: typeof after) => frames.findIndex((f) => f.cards['~card copy'] !== null)
  const cardFrame = firstCopy(after)
  const cardGone = [...after].reverse().find((f) => f.cards['~card copy'] !== null)
  const answerCopy = after.filter((f) => f.cards['~answer copy'] !== null).length
  // Its close clock against his press: two readings of the one click on the page's own clock.
  const clockFromClick = copyStart === null ? null : copyStart - r.t0
  await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
  // Every row said for the thread: one, its close (a card's: no part), the mark's row carrying it.
  const said = rows.filter((x) => x.threadId === T.one).map((x) => (x.motion ?? x) as Record<string, unknown>).filter((x) => x.played === true)
  const measured = { cardFrame, clockFromClick, goneAfterClick: cardGone ? Math.round(cardGone.at - r.t0) : null, answerCopyFrames: answerCopy, rows: said }
  console.log('close motion, the one answer that kept its card', JSON.stringify({ ...measured, boxes }))
  const seen = stillUntilOut(r, fromTop, changes)
  console.log('close motion, the one answer that kept its card: below it', JSON.stringify(seen))
  expect(answerCopy, 'no copy of the answer alone: what he acknowledged is the card').toBe(0)
  // The whole card is the grey box in the first frames after his press (a count of frames, not a time).
  expect(cardFrame, 'the whole card is the grey box from his click').toBeGreaterThanOrEqual(0)
  const reasons: string[] = []
  judgeUnder(reasons, 'the whole card is the grey box from his click', { lower: cardFrame, upper: firstCopy(afterSent) }, 3, 'frames')
  // Its hold is counted from his click, not from when the server's answer came (about 340 ms later).
  expect(clockFromClick, 'its close clock read').not.toBeNull()
  // Two readings of one click on the page's clock: the copy's fade start and the press.
  judgeUnder(reasons, 'its close clock starts at his click', apart(boundsFrom({ t0: r.t0, from: r.t0From }, copyStart!, r.sentAt)), 100)
  expect(said, `one report row, the card's (${JSON.stringify(rows)})`).toHaveLength(1)
  expect(said[0], 'the report row: his own close of the card').toMatchObject({ kind: 'his', ended: 'done' })
  expect(said[0]!.part, 'a card\'s row, not an answer\'s').toBeUndefined()
  noCrossing(boxes)
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

// 2026-12-05, a live recording in dark: the commit of his Acknowledge ended after the frame had
// begun, so that frame's clock read before his action's stamp; the grey layer had no keyframe there
// and was drawn whole (its own style), then 83 % in the next frame, then whole again. Since the grey
// box was retired (2026-12-07) the copy fades from his press: it never grows back between frames.
test('his Acknowledge inside a frame begun before it: no grey box, the copy only grows fainter, never drawn whole again', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openLead(page)
  const card = page.locator(cardSel(T.below))
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const ack = card.getByTestId('org-thread-ack')
  await ack.scrollIntoViewIfNeeded()
  await ack.hover()
  // One frame: its first callback works 40 ms, then he presses (the commit lands inside the frame);
  // its second reads the copy in that same frame; then twelve frames more (-1: no copy; -2: a grey layer).
  const seen = await page.evaluate((sel) => new Promise<number[]>((done) => {
    const out: number[] = []
    const read = () => {
      const c = document.querySelector<HTMLElement>('[data-testid="thread-leaving"]')
      out.push(document.querySelector('.thread-leaving-fill') ? -2 : c ? Number(getComputedStyle(c).opacity) : -1)
    }
    requestAnimationFrame(() => {
      const end = performance.now() + 40 // wall-clock-ok: a busy frame made on purpose; nothing is judged by time
      while (performance.now() < end) { /* the frame's clock stays where it began */ }
      ;(document.querySelector(sel) as HTMLElement).click()
    })
    requestAnimationFrame(() => {
      read()
      let n = 0
      const next = () => { read(); if (++n < 12) requestAnimationFrame(next); else done(out) }
      requestAnimationFrame(next)
    })
  }), `${cardSel(T.below)} [data-testid="org-thread-ack"]`)
  console.log('close motion, the copy frame by frame from a press inside a begun frame', JSON.stringify(seen))
  expect(seen.includes(-2), 'never a grey layer').toBe(false)
  expect(seen.some((o) => o >= 0), 'a copy fades').toBe(true)
  const drawn = seen.filter((o) => o >= 0)
  for (let i = 1; i < drawn.length; i++) expect(drawn[i], `frame ${i}: it only grows fainter`).toBeLessThanOrEqual(drawn[i - 1]! + 0.01)
  await untilGone(page)
  expect(errors).toEqual([])
})
