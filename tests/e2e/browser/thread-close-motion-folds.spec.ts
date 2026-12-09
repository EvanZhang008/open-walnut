/**
 * His own leave of an open card with the switches production has on together: the close motion
 * (threads_close_motion), cards that fold by their word (threads_fold_by_state) and leaves at once
 * (threads_leave_at_once), on a node's Threads in their groups (brief_off), the reply as the card.
 * For each kind of card he takes away, whatever group its thread would fold into:
 *  1. For your information (a result): his Acknowledge.
 *  2. Needs you: his choice of its options.
 *  3. Working with an answer to his Follow up (drawn for him, folded by its word: his Show opens it):
 *     his Acknowledge of that answer.
 * The card he took away fades in its place and goes, never under a grey box (retired 2026-12-07): a
 * redraw of the same thread his own action brings (a folded line, a line in another group) never
 * cancels it. The threads are written into the node's file before its first read; invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { afterRest, expectFadesInPlace, listDrawnWhole, stopFrames, untilGone, watchFrames } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard motion ${STAMP}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion']
const made: string[] = []
let lead = ''
const T = { review: 'th-00000000c101', needs: 'th-00000000c102', working: 'th-00000000c103', other: 'th-00000000c104' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pruning ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const threads = [
    {
      id: T.review, title: `Fence paint ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(45),
      messages: [{ id: 'tm-00000000c111', at: at(60), text: 'Did the fence paint come?', via: 'chat', answer: { at: at(45), text: 'Both tins came this morning, the green you picked.' } }],
    },
    {
      id: T.needs, title: `Pear trees ${STAMP}`, titled: true, state: 'needs', createdAt: at(70), updatedAt: at(55),
      reply: 'Plant the pear trees by the wall or by the pond?', replyAt: at(55),
      opener: { text: 'Two places for the pear trees.', at: at(70), from: 'node', by: 'agent' }, messages: [],
      user_kind: 'user_own', user_kind_why: 'It is his own garden.',
      options: [{ id: 'wall', label: `By the wall ${STAMP}`, recommended: true }, { id: 'pond', label: `By the pond ${STAMP}` }],
    },
    {
      id: T.working, title: `Hedge trimming ${STAMP}`, titled: true, state: 'working', createdAt: at(90), updatedAt: at(20),
      opener: { text: 'Trimming the hedge along the lane.', at: at(90), from: 'node', by: 'agent' },
      messages: [{ id: 'tm-00000000c131', at: at(40), text: 'Can you leave the holly as it is?', via: 'follow-up', answer: { at: at(20), text: 'Yes: the holly stays, only the beech gets cut back.', part: true } }],
    },
    {
      id: T.other, title: `Apple harvest ${STAMP}`, titled: true, state: 'answered', createdAt: at(100), updatedAt: at(95),
      messages: [{ id: 'tm-00000000c141', at: at(100), text: 'Are the apples ready?', via: 'chat', answer: { at: at(95), text: 'The early ones are; the rest in two weeks.' } }],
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

const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

/**
 * His action on the open card `id` (`act` finds the control in it), then the close watched frame by
 * frame until no copy is left: what the page drew of the thread meanwhile and its report row.
 */
async function takeAway(page: Page, rail: Locator, id: string, act: (card: Locator) => Locator) {
  const card = cardIn(rail, id)
  await expect(card).toBeVisible({ timeout: 30_000 })
  // Open: a card folded by its word opens with his Show.
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-head')).toBeVisible()
  await expect(page.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
  await listDrawnWhole(page, '[data-testid="org-rail"]')
  const rows: Array<Record<string, unknown>> = []
  page.on('console', (m) => { if (/card left with the close motion|card he took away: left/.test(m.text())) void m.args()[1]?.jsonValue().then((v) => rows.push(v as Record<string, unknown>), () => {}) })
  const control = act(card)
  await control.scrollIntoViewIfNeeded()
  await control.hover()
  await watchFrames(page, { card: `[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])` })
  await control.click()
  const copied = await page.locator('[data-testid="thread-leaving"]').waitFor({ timeout: 5_000 }).then(() => true, () => false)
  if (!copied) {
    await page.waitForTimeout(1_000) // fixed-sleep-ok: the report rows of a close that never began, for the message below
    const drawn = await page.evaluate((id) => Array.from(document.querySelectorAll(`[data-testid="org-rail"] [data-thread-id="${id}"]`)).map((e) => `${(e as HTMLElement).dataset.testid}:${(e as HTMLElement).className}`), id)
    expect(copied, `a copy of ${id} (rows ${JSON.stringify(rows)}, drawn ${JSON.stringify(drawn)})`).toBe(true)
  }
  await page.mouse.move(4, 450)
  // What else draws the thread while the copy holds: its lines his leave drew, waiting unseen.
  const meanwhile = await page.evaluate((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="org-rail"] [data-thread-id="${id}"], [data-testid="org-rail"] [data-moved-id="${id}"]`))
    .filter((e) => !e.closest('[data-leaving]')).map((e) => `${e.dataset.testid}${e.style.display === 'none' ? ' (unseen)' : ''}`), id)
  await untilGone(page, 10_000)
  await afterRest(page, 12)
  const r = await stopFrames(page)
  return { r, rows, meanwhile }
}

test('his own leave of an open card of each kind fades in its place, never a grey box, whatever group its thread folds into', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rail = await openLead(page)
  await expect(cardIn(rail, T.other)).toBeVisible({ timeout: 30_000 })
  const groups = await rail.locator('[data-testid="org-thread-group"]').evaluateAll((els) => els.map((g) => `${(g as HTMLElement).dataset.group}: ${Array.from(g.querySelectorAll<HTMLElement>('[data-testid="org-thread"]')).map((c) => c.dataset.threadId).join(' ')}`))
  console.log('close motion, the groups', JSON.stringify(groups))
  const kinds: Array<[string, string, (card: Locator) => Locator]> = [
    ['For your information, his Acknowledge', T.review, (c) => c.getByTestId('org-thread-ack')],
    ['Needs you, his choice', T.needs, (c) => c.getByTestId('org-answer-option').first()],
    ['Working with an answer to his Follow up, his Acknowledge of it', T.working, (c) => c.locator('[data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first()],
  ]
  const seen: Record<string, unknown> = {}
  for (const [name, id, act] of kinds) {
    const { r, rows, meanwhile } = await takeAway(page, rail, id, act)
    for (const look of meanwhile) expect(look, `${name}: a line of the thread waits unseen while the copy holds`).toMatch(/\(unseen\)$/)
    const held = await test.step(`${name}: fades in place`, () => expectFadesInPlace(r))
    expect(r.frames.at(-1)!.ghosts.length, `${name}: no copy left`).toBe(0)
    await expect.poll(() => rows.length, { timeout: 5_000 }).toBeGreaterThan(0)
    // His leave's row carries the motion's fields under `motion`; a leave of one answer alone, its own row.
    const row = rows.map((x) => (x.motion ?? x) as Record<string, unknown>).find((x) => x.played === true)
    expect(row, `${name}: its report row says it played (${JSON.stringify(rows)})`).toBeTruthy()
    expect(row!.ended, `${name}: it ran to its end`).toBe('done')
    // Where the thread is drawn after it: gone from the list, or its line elsewhere (another group).
    const after = await page.evaluate((id) => Array.from(document.querySelectorAll(`[data-testid="org-rail"] [data-thread-id="${id}"]`)).map((e) => `${(e as HTMLElement).dataset.testid}:${(e as HTMLElement).className}`), id)
    seen[name] = { meanwhile, held, row: { kind: row!.kind, ms: row!.ms, holdMs: row!.holdMs, ended: row!.ended, part: row!.part }, drawnAfter: after }
  }
  console.log('close motion, his leave with the fold by state', JSON.stringify(seen))
  expect(errors).toEqual([])
})
