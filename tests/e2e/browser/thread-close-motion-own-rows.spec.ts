/**
 * What his own acknowledge makes the list draw while the copy of what he acknowledged holds its room
 * (experiment threads_close_motion with threads_fold_by_state and threads_reply_is_card, as on
 * production; web/src/components/org/leave-own-rows.ts), on a node's Threads in their groups:
 *  1. his Acknowledge of the first answer of a card with no "Earlier" line yet: the card draws that
 *     line (and "You asked"), and the other answer's own Acknowledge gives way to the card's;
 *  2. his Acknowledge of a whole card that puts it in a group that did not exist before (its head and
 *     count drawn by the server's answer, about a second into the hold).
 * From his click until the copy leaves the flow, nothing below it moves (0 px, read every frame), and
 * what his acknowledge drew shows in the frame the copy left the flow, then stays (2026-12-05, a live
 * recording: 21 to 51 px at the click, 30 px about 0.8 s in). Invented garden data, written into the
 * node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { afterRest, stopFrames, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Seed bank ${STAMP}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion']
const made: string[] = []
let lead = ''
const T = { two: 'th-00000000d201', solo: 'th-00000000d202', below: 'th-00000000d203', work: 'th-00000000d204' }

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

/**
 * Frames up to the one the copy left the flow in: every tracked row below `fromTop` stood still (0 px,
 * whole-pixel reads within 0.5), and a row not drawn at the click was not drawn yet. Returns what each
 * moved before and the frame it left the flow.
 */
function stillUntilOut(r: Rec, fromTop: number): { out: number; moved: Record<string, number>; appeared: string[] } {
  const out = r.frames.findIndex((f) => f.cards['~out'] !== null)
  expect(out, 'the copy left the flow').toBeGreaterThan(0)
  const first = r.frames[0]!
  const moved: Record<string, number> = {}
  const appeared: string[] = []
  for (const name of Object.keys(first.cards)) {
    if (name === '~out') continue
    const top0 = first.cards[name]
    const before = r.frames.slice(0, out)
    if (top0 === null) {
      expect(before.every((f) => f.cards[name] === null), `${name}: not drawn at his click, drawn only as the copy leaves the flow`).toBe(true)
      if (r.frames.slice(out).some((f) => f.cards[name] !== null)) appeared.push(name)
      continue
    }
    if (top0 <= fromTop) continue
    moved[name] = Math.max(0, ...before.map((f) => Math.abs((f.cards[name] ?? top0) - top0)))
    expect(moved[name], `${name}: below the copy, it stood still until the copy left the flow`).toBeLessThan(0.5)
  }
  return { out: r.frames[out]!.at - r.t0, moved, appeared }
}

async function press(page: Page, control: Locator, tracks: Record<string, string>, copy: string) {
  const rows: Array<Record<string, unknown>> = []
  page.on('console', (m) => { if (/card left with the close motion|card he took away: left/.test(m.text())) void m.args()[1]?.jsonValue().then((v) => rows.push(v as Record<string, unknown>), () => {}) })
  await control.scrollIntoViewIfNeeded()
  await control.hover()
  await watchFrames(page, tracks)
  await control.click()
  await page.locator(`[data-testid="${copy}"]`).waitFor({ timeout: 5_000 })
  await untilGone(page, 12_000, copy)
  await afterRest(page, 12)
  return { r: await stopFrames(page), rows }
}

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
  const { r, rows } = await press(page, entry.getByTestId('org-thread-entry-ack'), await tracksOf(page, cardSel(T.two), 'thread-entry-leaving'), 'thread-entry-leaving')
  const seen = stillUntilOut(r, fromTop)
  // What his acknowledge drew is there once the copy left the flow, and stays.
  expect(seen.appeared, 'the Earlier line came as the copy left the flow').toContain('its Earlier line')
  await expect(card.getByTestId('org-thread-history')).toContainText('Earlier')
  await expect(card.getByTestId('org-thread-count')).toHaveText('1 message')
  await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
  const row = rows.map((x) => (x.motion ?? x) as Record<string, unknown>).find((x) => x.played === true)
  expect(row, `its report row (${JSON.stringify(rows)})`).toMatchObject({ kind: 'his', part: 'entry', ended: 'done' })
  console.log('close motion, his answer read alone', JSON.stringify({ ...seen, row }))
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
  const { r, rows } = await press(page, card.getByTestId('org-thread-ack'), await tracksOf(page, cardSel(T.solo), 'thread-leaving'), 'thread-leaving')
  const seen = stillUntilOut(r, fromTop)
  const drawnAfter = await groups()
  const added = drawnAfter.filter((g) => !drawnBefore.includes(g))
  expect(added, `a group not drawn before (${JSON.stringify(drawnBefore)} then ${JSON.stringify(drawnAfter)})`).not.toEqual([])
  for (const g of added) expect(seen.appeared, `${g}: its head came as the copy left the flow, or after`).toContain(`head ${g}`)
  await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
  const row = rows.map((x) => (x.motion ?? x) as Record<string, unknown>).find((x) => x.played === true)
  expect(row, `its report row (${JSON.stringify(rows)})`).toMatchObject({ kind: 'his', ended: 'done' })
  console.log('close motion, his whole card into a new group', JSON.stringify({ ...seen, added, row }))
  expect(errors).toEqual([])
})
