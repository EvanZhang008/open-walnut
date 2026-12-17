/**
 * The duplicate-check record at the end of a node's Threads (experiment threads_dup_record,
 * web/src/components/org/ThreadDupRecord.tsx, route GET /api/v1/tasks/:id/threads/duplicates;
 * 2026-11-29: he saw two cards on one matter and could not see which pairs the thread check judged,
 * who judged, what was done, or why they stayed two).
 *
 * A lead keeps seven cards and the check's record of four judged pairs, written as the check writes
 * it (WALNUT_HOME/org/thread-audit.json, src/core/org/thread-audit-store.ts): one merged by Walnut
 * (its second card now part of the first), one told to the lead and still two, one left as two
 * because a card waits on his answer, and one the judge read as two matters, its second card on a
 * task below.
 *  1. Off: nothing shows and the record is never read; on with the thread check off: nothing shows.
 *  2. On: one quiet line under the last card, "Duplicate checks · 4"; opened, each row reads both
 *     cards, who judged and why, what flagged it, and what came of it, the state first, in the words
 *     table's words; the card merged away is plain text with its cue, the card below names its task; a title click opens that
 *     thread in the list (brought into view, marked); the line stays open across a reload.
 *     A judgment that changes no card is read when the fold opens again, and while it is open,
 *     within a minute.
 *  3. At a phone's width (390 px) the rows wrap: nothing overlaps, nothing runs past the panel, and
 *     each title of a pair is its own row at least 44 px tall.
 *  4. An answer the route's limit cut says so after the rows, and the line counts the whole window.
 * The fixture is shared: this file makes its own project and tasks, removes its record, and puts the
 * switches back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageDate } from './page-clock'
import { expectNoTextOverlap } from './text-overlap-check'
import { serverFlags } from './server-flags'
import { DUP_WORDS, reasonWords } from '../../../src/core/org/thread-dup-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Dup record ${STAMP}`
const BELOW = `Tractor upkeep ${STAMP}`
const made: string[] = []
const ids = { lead: '', below: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/dup-panel`
// The thread check and the record's switch, set per test and put back as they were (server-flags.ts).
const flags = serverFlags()

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
// Real thread ids (hex, THREAD_ID_RE), so the thread routes take them.
const th = (n: number) => `th-d${String(n).padStart(9, "0")}`
const key = (a: number, b: number) => `repeat:${th(a)}+${th(b)}`

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

const setFlags = (request: APIRequestContext, f: { threads_audit: boolean; threads_dup_record: boolean }) => flags.set(request, f)

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const thread = (n: number, title: string, extra: Record<string, unknown> = {}) => ({
  id: th(n), title, titled: true, state: 'answered', reply: `${title}: handled.`, createdAt: ago(300), updatedAt: ago(200 - n),
  messages: [{ id: `tm-dup000000${n}`, at: ago(250), text: `${title}?`, via: 'chat', answer: { at: ago(240), text: `${title}: handled.` } }],
  ...extra,
})
const card = (n: number, title: string, taskId = ids.lead, taskTitle?: string) => ({ id: th(n), title, state: 'answered', taskId, ...(taskTitle ? { taskTitle } : {}) })

/** The lead's cards (the second roof card is already part of the first), and the one on the task below. */
function writeThreads(home: string): void {
  const dir = `${home}/org/threads`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(`${dir}/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    thread(1, 'North barn roof leak', { was: [th(2)] }),
    thread(3, 'Feed order for the spring'),
    thread(4, 'Spring feed delivery date'),
    thread(5, 'Fence repair on the east field', { state: 'needs', reply: 'Wood or steel posts for the east fence?' }),
    thread(6, 'East field fence posts'),
    thread(7, 'Tractor tire pressure'),
  ] }))
  fs.writeFileSync(`${dir}/${ids.below}.json`, JSON.stringify({ version: 1, taskId: ids.below, threads: [thread(8, 'Tractor oil change')] }))
}

/** When writeRecord wrote its times: a test that reads one's age pins the page's Date here. */
let recordAt = Date.now()

/** The check's record of four pairs on the lead, merged into whatever else the shared file holds. */
function writeRecord(home: string): void {
  recordAt = Date.now()
  const ago = (min: number) => new Date(recordAt - min * 60_000).toISOString()
  const file = `${home}/org/thread-audit.json`
  const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, nodes: {}, days: {} }
  cur.nodes ??= {}
  cur.nodes[ids.lead] = {
    lastPassAt: ago(1),
    told: { [key(3, 4)]: { kind: 'repeat', at: ago(120) } },
    judged: {
      [key(1, 2)]: { verdict: 'same', sig: 's1', at: ago(40), reason: 'one roof leak, told twice', by: 'meaning',
        cards: [card(1, 'North barn roof leak'), card(2, 'Wet hay bales in storage')],
        second: { verdict: 'merge', sig: 's1', at: ago(35) }, outcome: { how: 'merged', at: ago(30), by: 'walnut', into: th(1) } },
      [key(3, 4)]: { verdict: 'same', sig: 's2', at: ago(120), reason: 'one spring feed order', by: 'words',
        cards: [card(3, 'Feed order for the spring'), card(4, 'Spring feed delivery date')], outcome: { how: 'told', at: ago(120) } },
      [key(5, 6)]: { verdict: 'same', sig: 's3', at: ago(180), reason: 'one fence job on the east field', by: 'named',
        cards: [card(5, 'Fence repair on the east field'), card(6, 'East field fence posts')], outcome: { how: 'left', at: ago(180), code: 'needs' } },
      [key(7, 8)]: { verdict: 'different', sig: 's4', at: ago(300), reason: 'tire pressure and an oil change are two jobs', by: 'task',
        cards: [card(7, 'Tractor tire pressure'), card(8, 'Tractor oil change', ids.below, BELOW)], outcome: { how: 'left', at: ago(300), code: 'judged_different' } },
    },
  }
  fs.writeFileSync(file, JSON.stringify(cur))
}

/** More cards on a task's Threads file, as its agent writes them. */
function addThreads(home: string, taskId: string, threads: unknown[]): void {
  const file = `${home}/org/threads/${taskId}.json`
  const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
  cur.threads.push(...threads)
  fs.writeFileSync(file, JSON.stringify(cur))
}

/** A field of the lead's record itself (the store's own notes), as a pass writes it. */
function setLeadRecord(home: string, patch: Record<string, unknown>): void {
  const file = `${home}/org/thread-audit.json`
  const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
  Object.assign(cur.nodes[ids.lead], patch)
  fs.writeFileSync(file, JSON.stringify(cur))
}

/** More pairs on the lead's record, as a later pass of the check writes them (no card of the list changes). */
function addPairs(home: string, pairs: Record<string, unknown>): void {
  const file = `${home}/org/thread-audit.json`
  const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
  Object.assign(cur.nodes[ids.lead].judged, pairs)
  fs.writeFileSync(file, JSON.stringify(cur))
}
const laterPair = (a: number, b: number, at: string) => ({
  [`repeat:th-dupnew${a}+th-dupnew${b}`]: { verdict: 'same', sig: `n${a}`, at, reason: 'one gate, told twice', by: 'words',
    cards: [{ id: `th-dupnew${a}`, title: `Gate latch ${a}`, state: 'answered', taskId: ids.lead }, { id: `th-dupnew${b}`, title: `Gate latch ${b}`, state: 'answered', taskId: ids.lead }],
    outcome: { how: 'left', at, code: 'not_told' } },
})

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(page.locator(`[data-testid="org-thread"][data-thread-id="${th(1)}"]`)).toBeVisible({ timeout: 30_000 })
}

/** The rail, scrolled so the record's line is at its top: the line and what it opened in view. */
async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('thread-dup-toggle').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(300)
  await page.getByTestId('org-rail').screenshot({ path: `${SHOTS}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Barn work ${STAMP}`, `Field work ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: BELOW, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  writeThreads(walnutHome)
  writeRecord(walnutHome)
})

test.afterAll(async ({ request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const file = `${walnutHome}/org/thread-audit.json`
  if (fs.existsSync(file)) {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
    delete cur.nodes?.[ids.lead]
    fs.writeFileSync(file, JSON.stringify(cur))
  }
  await flags.restore(request)
  for (const id of made.reverse()) await removeTask(request, id)
})

test('off, nothing shows and nothing is read; on with the thread check off, nothing shows', async ({ page, request }) => {
  await setFlags(request, { threads_audit: true, threads_dup_record: false })
  const reads: string[] = []
  page.on('request', (r) => { if (r.url().includes('/threads/duplicates')) reads.push(r.url()) })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  // The list is drawn and settled: still no line and no read.
  await page.waitForTimeout(1_500)
  await expect(page.getByTestId('thread-dup-record')).toHaveCount(0)
  expect(reads).toEqual([])

  // The record's switch on, the thread check off: the route says off, so nothing shows.
  await setFlags(request, { threads_audit: false, threads_dup_record: true })
  await expect.poll(() => reads.length, { timeout: 15_000 }).toBeGreaterThan(0)
  await page.waitForTimeout(1_000)
  await expect(page.getByTestId('thread-dup-record')).toHaveCount(0)
})

test('on, one quiet line under the last card opens every judged pair, and a title opens its thread', async ({ page, request }) => {
  // It waits up to a minute for the read the open record makes on its own.
  test.setTimeout(270_000)
  await setFlags(request, { threads_audit: true, threads_dup_record: true })
  await isolateUiPrefs(page)
  // A pair's time is the page's clock minus the record's: held at the record's writing until it is read,
  // however long the run took to get here since the file's beforeAll wrote it.
  const clock = await pinPageDate(page, recordAt)
  await loadHome(page)
  await openLead(page)
  const record = page.getByTestId('thread-dup-record')
  const toggle = record.getByTestId('thread-dup-toggle')
  await expect(toggle).toHaveText('Duplicate checks · 4', { timeout: 15_000 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  // The list's own fold look, last in the list: under every card, never above one.
  await expect(toggle).toHaveClass(/org-threads-closed-toggle/)
  expect(await page.getByTestId('org-threads').evaluate((root) => {
    const line = root.querySelector('[data-testid="thread-dup-record"]')!.getBoundingClientRect()
    const cards = [...root.querySelectorAll('[data-testid="org-thread"]')].map((c) => c.getBoundingClientRect().bottom)
    return root.lastElementChild?.getAttribute('data-testid') === 'thread-dup-record' && cards.every((b) => b <= line.top + 1)
  })).toBe(true)
  await page.waitForTimeout(600)
  await shot(page, 'closed-line-1280-v3')

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(record.getByTestId('thread-dup-window')).toHaveText('Pairs Walnut\'s thread check judged in the last 7 days.')
  // Whole: no cut line.
  await expect(record.getByTestId('thread-dup-cut')).toHaveCount(0)
  const rows = record.getByTestId('thread-dup-row')
  await expect(rows).toHaveCount(4)
  // Newest first.
  await expect(rows.nth(0)).toHaveAttribute('data-key', key(1, 2))
  await expect(rows.nth(3)).toHaveAttribute('data-key', key(7, 8))

  // Merged by Walnut: the card kept is a link, the one merged into it plain text.
  const merged = record.locator(`[data-key="${key(1, 2)}"]`)
  await expect(merged.getByTestId('thread-dup-card-link')).toHaveText(['North barn roof leak'])
  await expect(merged.getByTestId('thread-dup-card-text')).toHaveText(['Wet hay bales in storage'])
  await expect(merged.getByTestId('thread-dup-card-cue')).toHaveText(['(merged)'])
  // The cue follows its title, never pushed to the line's end.
  expect(await merged.getByTestId('thread-dup-card-cue').evaluate((el) => el.getBoundingClientRect().left - el.previousElementSibling!.getBoundingClientRect().right)).toBeLessThanOrEqual(8)
  await expect(merged.getByTestId('thread-dup-judged')).toHaveText('Walnut\'s check read them as one matter: one roof leak, told twice. Flagged because a quick read by Walnut\'s model found them alike.')
  await expect(merged.getByTestId('thread-dup-outcome-words')).toHaveText('Made one card, by Walnut')
  await expect(merged.getByTestId('thread-dup-time')).toHaveText('30m ago')
  // The dot and the time are one run that never wraps apart.
  expect(await merged.getByTestId('thread-dup-time').evaluate((el) => {
    const run = el.parentElement!
    return run.textContent?.startsWith('\u00b7 ') && getComputedStyle(run).whiteSpace === 'nowrap'
  })).toBe(true)
  // The opening's gap below (DUP_OPEN_GAP_MS) needs the page's time to pass again.
  await clock.release()

  // Told to the lead and still two cards.
  const told = record.locator(`[data-key="${key(3, 4)}"]`)
  await expect(told.getByTestId('thread-dup-card-link')).toHaveText(['Feed order for the spring', 'Spring feed delivery date'])
  await expect(told.getByTestId('thread-dup-judged')).toContainText('Flagged because the two titles share words.')
  await expect(told.getByTestId('thread-dup-outcome-words')).toHaveText(new RegExp(`^Still two cards: Walnut told ${PROJECT}.*, which decides$`))

  // Left as two: a card waits on his answer.
  const left = record.locator(`[data-key="${key(5, 6)}"]`)
  await expect(left.getByTestId('thread-dup-outcome-words')).toHaveText(`Still two cards: ${reasonWords('needs')}`)
  await expect(left.getByTestId('thread-dup-judged')).toContainText(DUP_WORDS.sources.named)

  // Read as two matters, its second card on a task below, which it names.
  const different = record.locator(`[data-key="${key(7, 8)}"]`)
  await expect(different.getByTestId('thread-dup-judged')).toContainText(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.different}: tire pressure and an oil change are two jobs.`)
  await expect(different.getByTestId('thread-dup-outcome-words')).toHaveText(`Still two cards: ${reasonWords('judged_different')}`)
  await expect(different.getByTestId('thread-dup-card-from')).toHaveText(`From ${BELOW}`)
  // Both titles start at the row's left, the task's name right after the second (never a title centred in the line).
  const lefts = await different.getByTestId('thread-dup-card-link').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)))
  expect(Math.abs(lefts[0]! - lefts[1]!)).toBeLessThanOrEqual(1)
  await expectNoTextOverlap(record, 'the opened record at 1280 px')
  await shot(page, 'open-list-1280-v3')

  // A title opens that thread where the list keeps it: brought into view and marked.
  await told.getByTestId('thread-dup-card-link').first().click()
  const target = page.locator(`[data-testid="org-thread"][data-thread-id="${th(3)}"]:not([data-copy])`)
  await expect(target).toHaveAttribute('data-focused', 'true')
  await expect(target).toBeInViewport()

  // Kept open across a reload (usePageView).
  await loadHome(page)
  await openLead(page)
  await expect(page.getByTestId('thread-dup-toggle')).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 })
  await expect(page.getByTestId('thread-dup-row')).toHaveCount(4)

  // A new judgment changes no card of the list: the fold's opening reads it.
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  addPairs(walnutHome, laterPair(1, 2, ago(1)))
  await page.getByTestId('thread-dup-toggle').click()
  await expect(page.getByTestId('thread-dup-toggle')).toHaveAttribute('aria-expanded', 'false')
  // Past the opening's short gap (DUP_OPEN_GAP_MS), so the opening reads at once.
  await page.waitForTimeout(5_500)
  await page.getByTestId('thread-dup-toggle').click()
  await expect(page.getByTestId('thread-dup-row')).toHaveCount(5, { timeout: 5_000 })
  await expect(page.getByTestId('thread-dup-toggle')).toHaveText('Duplicate checks · 5')
  // While it stays open it reads again within a minute.
  addPairs(walnutHome, laterPair(3, 4, ago(0)))
  await expect(page.getByTestId('thread-dup-row')).toHaveCount(6, { timeout: 75_000 })
  await expect(page.getByTestId('thread-dup-row').first()).toHaveAttribute('data-key', 'repeat:th-dupnew3+th-dupnew4')
})

test('at a phone width the rows wrap whole, each title a finger\'s row: nothing overlaps or runs past the panel', async ({ page, request }) => {
  await setFlags(request, { threads_audit: true, threads_dup_record: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const record = page.getByTestId('thread-dup-record')
  const toggle = record.getByTestId('thread-dup-toggle')
  await expect(toggle).toHaveText(/^Duplicate checks · \d+$/, { timeout: 15_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(record.getByTestId('thread-dup-row').first()).toBeVisible()
  // Each title of a pair is its own row a finger can take: at least 44 px tall, the two apart.
  for (const k of [key(3, 4), key(7, 8)]) {
    const boxes = await record.locator(`[data-key="${k}"]`).getByTestId('thread-dup-card-link').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, height: r.height, width: r.width, row: e.parentElement!.getBoundingClientRect().width }
    }))
    expect(boxes).toHaveLength(2)
    for (const b of boxes) expect(b.height, k).toBeGreaterThanOrEqual(44)
    // The whole row is the target, however short the title.
    for (const b of boxes) expect(b.width, k).toBeGreaterThanOrEqual(b.row - 1)
    expect(boxes[1]!.top, k).toBeGreaterThan(boxes[0]!.bottom)
  }
  await record.getByTestId('thread-dup-toggle').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expectNoTextOverlap(record, 'the opened record at 390 px')
  // Measured against the Threads panel the record sits in: the shared fold key reaches a few px into
  // the list's own padding by design (its hover fill), as every fold line of the list does.
  const fit = await record.evaluate((el) => {
    const box = el.closest('[data-testid="org-threads"]')!.getBoundingClientRect()
    const out = [...el.querySelectorAll('*')].filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1) })
      .map((c) => `${c.tagName.toLowerCase()}.${c.getAttribute('class') ?? ''} ${Math.round(c.getBoundingClientRect().left)}..${Math.round(c.getBoundingClientRect().right)} in ${Math.round(box.left)}..${Math.round(box.right)}`)
    return { out, right: box.right, width: window.innerWidth, sideways: el.scrollWidth > el.clientWidth + 1 }
  })
  expect(fit.out).toEqual([])
  expect(fit.sideways).toBe(false)
  expect(fit.right).toBeLessThanOrEqual(fit.width + 1)
  fs.mkdirSync(SHOTS, { recursive: true })
  // The picture shows pairs whose titles are links (the newest are the later gate pairs, plain text).
  await record.locator(`[data-key="${key(1, 2)}"]`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/open-list-390-v3.png`, fullPage: false })
})

test('a closed card opens in the list\'s closed fold, a moved card is plain text, and each says so after its title', async ({ page, request }) => {
  await setFlags(request, { threads_audit: true, threads_dup_record: true })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // A closed card on the lead, and one the lead handed to the task below (moved there with its work).
  addThreads(walnutHome, ids.lead, [
    thread(9, 'Hay delivery schedule', { closed: { how: 'acked', at: ago(20), by: 'human' } }),
    thread(10, 'Hay delivery day'),
    thread(11, 'Barn door hinge', { closed: { how: 'dropped', at: ago(15), by: 'node' }, movedTo: { task: ids.below, title: BELOW, at: ago(15), by: 'node', kind: 'work' } }),
    thread(12, 'Barn door squeak'),
  ])
  addThreads(walnutHome, ids.below, [thread(11, 'Barn door hinge', { movedFrom: { task: ids.lead, title: PROJECT, at: ago(15), by: 'node', kind: 'work' } })])
  const pair = (a: number, b: number, at: string) => ({ [key(a, b)]: { verdict: 'same', sig: `c${a}`, at, reason: 'one matter, told twice', by: 'words',
    cards: [card(a, a === 9 ? 'Hay delivery schedule' : 'Barn door hinge'), card(b, b === 10 ? 'Hay delivery day' : 'Barn door squeak')], outcome: { how: 'left', at, code: 'not_open' } } })
  addPairs(walnutHome, { ...pair(9, 10, ago(0.5)), ...pair(11, 12, ago(0.4)) })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const toggle = page.getByTestId('thread-dup-toggle')
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()

  // Closed: a link with its cue; a click opens the week's closed cards and marks it there.
  const closedRow = page.locator(`[data-testid="thread-dup-row"][data-key="${key(9, 10)}"]`)
  const closedCard = closedRow.locator(`[data-testid="thread-dup-card"][data-card-id="${th(9)}"]`)
  await expect(closedCard).toHaveAttribute('data-now', 'closed')
  await expect(closedCard.getByTestId('thread-dup-card-cue')).toHaveText('(closed)')
  await closedCard.getByTestId('thread-dup-card-link').click()
  const closedThere = page.locator(`[data-testid="org-thread"][data-thread-id="${th(9)}"]:not([data-copy])`)
  await expect(closedThere).toHaveAttribute('data-focused', 'true')
  await expect(closedThere).toBeInViewport()

  // Moved: plain text with its cue. A click on it opened the new task's side panel ("No session yet")
  // and never the thread, so it is no link (review 2026-11-29).
  const movedCard = page.locator(`[data-testid="thread-dup-row"][data-key="${key(11, 12)}"] [data-testid="thread-dup-card"][data-card-id="${th(11)}"]`)
  await expect(movedCard).toHaveAttribute('data-now', 'moved')
  await expect(movedCard.getByTestId('thread-dup-card-cue')).toHaveText('(moved)')
  await expect(movedCard.getByTestId('thread-dup-card-link')).toHaveCount(0)
  await expect(movedCard.getByTestId('thread-dup-card-text')).toHaveText('Barn door hinge')
})

test('the fold\'s opening read runs even when the Threads change in its wait, and a record short of pairs the store dropped says so', async ({ page, request }) => {
  await setFlags(request, { threads_audit: true, threads_dup_record: true })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  setLeadRecord(walnutHome, { judgedDroppedAt: ago(90) })
  await isolateUiPrefs(page)
  await loadHome(page)
  // The read the list makes when it mounts: the fold is opened right after it, inside the opening's gap.
  const mountRead = page.waitForResponse((r) => r.url().includes('/threads/duplicates'))
  await openLead(page)
  await mountRead
  const toggle = page.getByTestId('thread-dup-toggle')
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const before = Number((await toggle.textContent())!.replace(/\D+/g, ''))
  // A judgment no card shows, then the fold opened within the opening's short gap of the last read,
  // and a Threads change in that wait (which used to put the read off to the minute's).
  addPairs(walnutHome, laterPair(7, 8, ago(0.1)))
  await toggle.click()
  const res = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${th(7)}`, { data: { title: 'Tractor tire pressure check' } })
  expect(res.ok(), await res.text()).toBe(true)
  await expect(page.getByTestId('thread-dup-row').first()).toHaveAttribute('data-key', 'repeat:th-dupnew7+th-dupnew8', { timeout: 12_000 })
  await expect(toggle).toHaveText(`Duplicate checks · ${before + 1}`)
  await expect(page.getByTestId('thread-dup-dropped')).toHaveText('Older checks of this week are no longer kept.')
  setLeadRecord(walnutHome, { judgedDroppedAt: undefined })
})

test('an answer cut by the route\'s limit says so, and the line counts the whole window', async ({ page, request }) => {
  await setFlags(request, { threads_audit: true, threads_dup_record: true })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // Past what one read gives (300, what the store keeps a node): the oldest of the window are left out.
  const many: Record<string, unknown> = {}
  for (let i = 0; i < 300; i++) Object.assign(many, laterPair(100 + 2 * i, 101 + 2 * i, ago(400 + i)))
  addPairs(walnutHome, many)
  const { total } = (await (await request.get(`/api/v1/tasks/${ids.lead}/threads/duplicates?all=1&limit=300`)).json()) as { total: number }
  expect(total).toBeGreaterThan(300)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const toggle = page.getByTestId('thread-dup-toggle')
  await expect(toggle).toHaveText(`Duplicate checks · ${total}`, { timeout: 15_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.getByTestId('thread-dup-row')).toHaveCount(300)
  await expect(page.getByTestId('thread-dup-cut')).toHaveText(`Showing the newest 300 of ${total}.`)
})
