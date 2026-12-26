/**
 * His own acknowledge on a boxed card with the close motion (experiments threads_card_boxes and
 * threads_close_motion, with threads_fold_by_state and threads_reply_is_card as on production;
 * web/src/components/org/leave-own-rows.ts), on a node's Threads in their groups:
 *  1. his Acknowledge of one box of a card with two open boxes: the box goes behind "Earlier", whose
 *     count goes from 1 to 2;
 *  2. the card's own Acknowledge of a boxed card no box of which has one (state K): the card goes;
 *  3. his Acknowledge of the last open box of a card: every answer read, the card goes.
 * From his click until the copy leaves the flow nothing below it moves (0 px, read every frame),
 * "Earlier · N" changes only in the frame the copy leaves the flow, and after it no two rows' words
 * are drawn over each other (the same class as the bug the
 * close motion's own-rows fix closed: tests/e2e/browser/thread-close-motion-own-rows.spec.ts).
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

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Tool shed ${STAMP}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion', 'threads_card_boxes']
const made: string[] = []
let lead = ''
const T = { two: 'th-00000000e301', k: 'th-00000000e302', last: 'th-00000000e303', fill1: 'th-00000000e304', fill2: 'th-00000000e305', fillK: 'th-00000000e306' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shed work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  type A = { text: string; minAgo: number }
  // His message with its answer; `read`: he read it (behind Earlier on a boxed card).
  const m = (id: string, minAgo: number, text: string, a: A, read = false) => ({
    id, at: at(minAgo), text, via: 'chat', answer: { text: a.text, at: at(a.minAgo) }, ...(read ? { readAt: at(a.minAgo - 1) } : { readsNothing: true }),
  })
  const card = (id: string, title: string, minAgo: number, messages: unknown[], tasks?: string[]) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo), messages, ...(tasks ? { tasks } : {}) })
  const threads = [
    // 1: one read answer behind Earlier, two open boxes after it (both asked before either answer: a
    // message of his after an answer reads it).
    card(T.two, 'Hose and tap', 3, [
      m('tm-00000000e311', 60, 'Did the rake come back?', { text: 'Yes, it hangs by the door.', minAgo: 58 }, true),
      m('tm-00000000e312', 40, 'Is the hose mended?', { text: 'Mended with a new clip.', minAgo: 38 }),
      m('tm-00000000e313', 39, 'And the tap by the wall?', { text: 'It drips; a new washer comes on Monday.', minAgo: 3 }),
    ]),
    // 3: one read answer behind Earlier, one open box.
    card(T.last, 'Wheelbarrow tyre', 4, [
      m('tm-00000000e331', 50, 'Is the wheelbarrow tyre flat?', { text: 'It was; pumped up this morning.', minAgo: 48 }, true),
      m('tm-00000000e332', 30, 'Will it hold?', { text: 'Yes, the valve is new.', minAgo: 4 }),
    ]),
    // Below them in the same group: an open box each.
    card(T.fill1, 'Watering cans', 30, [m('tm-00000000e341', 40, 'Are the cans filled?', { text: 'Both full, by the bench.', minAgo: 30 })]),
    card(T.fill2, 'Shears', 35, [m('tm-00000000e351', 45, 'Are the shears sharp?', { text: 'Sharpened on Sunday.', minAgo: 35 })]),
    // 2 (K): every answer read, no box with an Acknowledge, the card's own in the answer row. Its task still runs:
    // a read card with nothing running closes by itself (thread-settle.ts waitsOnHim), before he could press it.
    card(T.k, 'Bench paint', 60, [m('tm-00000000e321', 80, 'Which paint for the bench?', { text: 'The clear varnish on the top shelf.', minAgo: 70 }, true)], [made[0]!]),
    card(T.fillK, 'Shed door', 90, [m('tm-00000000e361', 120, 'Does the shed door lock?', { text: 'Yes, with the brass key.', minAgo: 100 }, true)], [made[0]!]),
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

/** The card shown whole (a quiet card starts folded by its word: threads_fold_by_state). */
async function shown(page: Page, rail: Locator, id: string): Promise<Locator> {
  const card = page.locator(cardSel(id))
  if (!(await card.count())) {
    // In a folded group (a result he already read is in Waiting): opened as he would.
    for (const fold of await rail.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').all()) {
      await fold.click()
      if (await card.count()) break
    }
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  return card
}

/** What to read each frame: every card, every group's head, the acted card's rows, and `~out`: the copy, once out of the flow. */
async function tracksOf(page: Page, card: string, copy: string): Promise<Record<string, string>> {
  const ids = await page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id]:not([data-copy])`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
  const tracks: Record<string, string> = { '~out': `[data-testid="${copy}"][style*="position: absolute"]` }
  for (const id of ids) tracks[`card ${id}`] = cardSel(id)
  for (const g of ['needs', 'read', 'triage', 'working', 'waiting', 'known', 'finished', 'done', 'archived']) tracks[`head ${g}`] = `${RAIL} [data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`
  tracks['its actions'] = `${card} .org-thread-actions`
  tracks['its Earlier line'] = `${card} [data-testid="org-thread-history"]`
  tracks['its footer Acknowledge'] = `${card} [data-testid="org-thread-ack"]`
  return tracks
}

/** "Earlier · N" of `card` as he reads it, each frame from now (innerText: a held row is not read), in the card or its leaving copy. */
async function watchEarlier(page: Page, card: string): Promise<void> {
  await page.evaluate((card) => {
    const rec = { stop: false, frames: [] as Array<{ at: number; text: string | null }> }
    ;(window as unknown as { __earlier: typeof rec }).__earlier = rec
    const tick = (ts: number) => {
      if (rec.stop) return
      // In the live card, or in its copy while a whole card leaves (the copy keeps the card's rows as they
      // stood, their test ids taken off: read by the row's class there).
      const el = Array.from(document.querySelectorAll<HTMLElement>(`${card} [data-testid="org-thread-history"], [data-testid="thread-leaving"] .org-thread-boxes-earlier-row .org-thread-toggle`))
        .find((e) => e.getClientRects().length > 0 && (!e.closest('[data-leaving]') || !!e.closest('[data-testid="thread-leaving"]')))
      rec.frames.push({ at: ts, text: el ? el.innerText.replace(/\s+/g, ' ').trim() : null })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, card)
}

async function earlierFrames(page: Page): Promise<Array<{ at: number; text: string | null }>> {
  return page.evaluate(() => { const r = (window as unknown as { __earlier: { stop: boolean; frames: Array<{ at: number; text: string | null }> } }).__earlier; r.stop = true; return r.frames })
}

/** "Earlier · N" read the same in every frame before the copy left the flow (its first change, if any, in that frame or after). */
function earlierHeldUntil(frames: Array<{ at: number; text: string | null }>, outAt: number, t0: number): { was: string | null; changedAt: number | null } {
  const before = frames.filter((f) => f.at <= t0)
  const was = (before.at(-1) ?? frames[0])!.text
  const change = frames.find((f) => f.at > t0 && f.text !== was)
  if (change) expect(change.at, `"Earlier" read ${JSON.stringify(was)}, then ${JSON.stringify(change.text)} ${Math.round(change.at - t0)} ms after his press, before the copy left the flow at ${Math.round(outAt - t0)} ms`).toBeGreaterThanOrEqual(outAt - 0.5)
  return { was, changedAt: change ? Math.round(change.at - t0) : null }
}

test('his Acknowledge of one of two open boxes: nothing below moves and "Earlier · N" holds until the box leaves the flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  const card = await shown(page, rail, T.two)
  const open = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
  await expect(open).toHaveCount(2)
  await expect(card.getByTestId('org-thread-history')).toHaveText('Earlier · 1')
  const box = card.locator('[data-testid="org-thread-entry"][data-ack-id="tm-00000000e312"]')
  const fromTop = (await box.boundingBox())!.y
  await watchEarlier(page, cardSel(T.two))
  const { r, changes, boxes } = await press(page, box.getByTestId('org-thread-entry-ack'), await tracksOf(page, cardSel(T.two), 'thread-entry-leaving'), 'thread-entry-leaving', fromTop)
  const seen = stillUntilOut(r, fromTop, changes)
  expect(Object.keys(seen.moved).length, 'rows below the box were read').toBeGreaterThan(2)
  const earlier = earlierHeldUntil(await earlierFrames(page), seen.outAt, r.t0)
  expect(earlier.was).toBe('Earlier · 1')
  await expect(card.getByTestId('org-thread-history')).toHaveText('Earlier · 2')
  await expect(open).toHaveCount(1)
  console.log('boxes, one of two open boxes', JSON.stringify({ ...seen, earlier }))
  // From the frame the copy left the flow until the page rests, no two rows' words over each other.
  noCrossing(boxes)
  expect(errors).toEqual([])
})

test('the card\'s own Acknowledge of a boxed card (state K): nothing below moves until the card leaves the flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  const card = await shown(page, rail, T.k)
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  const ack = card.getByTestId('org-thread-ack')
  await expect(ack).toHaveClass(/\borg-thread-entry-ack\b/)
  const fromTop = (await card.boundingBox())!.y
  await watchEarlier(page, cardSel(T.k))
  const { r, changes, boxes } = await press(page, ack, await tracksOf(page, cardSel(T.k), 'thread-leaving'), 'thread-leaving', fromTop)
  const seen = stillUntilOut(r, fromTop, changes)
  expect(Object.keys(seen.moved).length, 'rows below the card were read').toBeGreaterThan(0)
  const earlier = earlierHeldUntil(await earlierFrames(page), seen.outAt, r.t0)
  expect(earlier.was).toBe('Earlier · 1')
  await expect(page.locator(cardSel(T.k))).toHaveCount(0)
  console.log('boxes, the card\'s own Acknowledge (K)', JSON.stringify({ ...seen, earlier }))
  // From the frame the copy left the flow until the page rests, no two rows' words over each other.
  noCrossing(boxes)
  expect(errors).toEqual([])
})

test('his Acknowledge of the last open box: nothing below moves and "Earlier · N" holds until the card leaves the flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  const card = await shown(page, rail, T.last)
  const open = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
  await expect(open).toHaveCount(1)
  await expect(card.getByTestId('org-thread-history')).toHaveText('Earlier · 1')
  const fromTop = (await card.boundingBox())!.y
  await watchEarlier(page, cardSel(T.last))
  const { r, changes, boxes } = await press(page, open.first().getByTestId('org-thread-entry-ack'), await tracksOf(page, cardSel(T.last), 'thread-leaving'), 'thread-leaving', fromTop)
  const seen = stillUntilOut(r, fromTop, changes)
  expect(Object.keys(seen.moved).length, 'rows below the card were read').toBeGreaterThan(2)
  const earlier = earlierHeldUntil(await earlierFrames(page), seen.outAt, r.t0)
  expect(earlier.was).toBe('Earlier · 1')
  console.log('boxes, the last open box', JSON.stringify({ ...seen, earlier }))
  // From the frame the copy left the flow until the page rests, no two rows' words over each other.
  noCrossing(boxes)
  expect(errors).toEqual([])
})

/** His press, every frame read (thread-own-rows-helpers.ts), in the lead's rail. */
function press(page: Page, control: Locator, tracks: Record<string, string>, copy: string, fromTop: number) {
  return pressAndRecord(page, RAIL, control, tracks, copy, fromTop)
}
