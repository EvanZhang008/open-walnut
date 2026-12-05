/**
 * A thread's card shows its reply as it is written (experiment threads_card_stream;
 * web/src/components/org/card-stream.ts, thread-reply-entries.tsx ThreadReplyLive; src/lib/card-pairs.ts). 2026-12-04, the
 * user: the chat streams, but a thread's card waited until the whole reply had ended; one tag at the
 * start names the thread, so the thread page can stream it.
 *
 * A task with Threads on and a mock session. He asks in its chat; the reply opens its thread's words
 * with the opening line and the stream pauses half way (the mock CLI's gate):
 *   1. the card beside the chat already shows the first half, marked as being written, and neither
 *      the chat nor the card shows any part of a tag;
 *   2. a reload in the middle leaves no stale words: the card shows what the server's stream holds,
 *      still being written, and nothing else;
 *   3. the stream goes on to the end line and the turn ends: the card holds the whole words once (the
 *      stored answer took the live words' place), with no "Writing" mark and no doubled text.
 * With cards folded by state (threads_fold_by_state) too, a card folded to its one line while its
 * words are written keeps it: the quiet "Writing" mark, never opened by its words; when the turn
 * ends it opens by its word's rule or his Show, and holds the whole words once.
 * Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { mainComposer } from './threads-helpers'
import { setServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${TEST_PORT}`
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardstream/shots`
const FIRST = `The raised bed ${STAMP} takes forty centimetres of soil:`
const SECOND = 'two parts topsoil to one part compost, over a layer of cardboard.'
const made: string[] = []
let restoreFlags: RestoreServerFlags | null = null
let fixture = ''
const gates: string[] = []

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1280, height: 860 } })

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`)
  return (res.status === 204 ? undefined : await res.json()) as T
}

async function shot(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="${API}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
}

/** The words the session says, as the mock CLI reads them: `{thread}` is the thread his message went to. */
function sayDirective(gate: string): string {
  const words = [
    'Here is where the bed stands.', '',
    '<walnut-card open="{thread}"/>',
    `${FIRST} [[gate]]${SECOND}`,
    '<walnut-card thread="{thread}" state="answered" title="Raised bed soil" latest="Forty centimetres of soil"/>', '',
    'Ask me about the hose next.',
  ].join('\n')
  return `chunk-delay:60 stream-partial-say:${Buffer.from(words).toString('base64url')} gate:${gate}`
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  restoreFlags = await setServerFlags(request, { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true })
  fixture = (await discoverBrowserFixture(TEST_PORT)).fixtureRoot
})

/** A gate file of its own for one test's stream: it pauses at [[gate]] until the file is written. */
function newGate(name: string): string {
  const gate = `${fixture}/card-stream-gate-${STAMP}-${name}`
  fs.rmSync(gate, { force: true })
  gates.push(gate)
  return gate
}

test.afterAll(async ({ request }) => {
  for (const gate of gates) fs.rmSync(gate, { force: true })
  await restoreFlags?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/** A mock session's task with Threads on, its Threads view open beside the chat. */
async function helperWithThreads(page: Page): Promise<{ panel: Locator; pane: Locator; sessionId: string }> {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await draftComposer(page).fill('snapshot-clean-turn:Garden helper ready')
  await draftComposer(page).press('Enter')
  const { taskId, sessionId } = (await (await started).json()) as { taskId: string; sessionId: string }
  made.push(taskId)
  await api('PATCH', `/api/tasks/${taskId}`, { title: `Garden helper ${STAMP}` })
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Garden helper ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })

  // Threads on for the task (his switch), then its chip opens the view beside the chat.
  await api('PATCH', `/api/tasks/${taskId}`, { threads_on: true })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await chip.click()
  const pane = page.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible({ timeout: 15_000 })
  return { panel, pane, sessionId }
}

test('the card beside the chat shows the reply as it is written, survives a reload, and swaps to the stored card once', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const { panel, pane, sessionId } = await helperWithThreads(page)
  const gate = newGate('open')

  // He asks; the reply opens its thread's words and the stream stops half way.
  const composer = mainComposer(panel)
  await composer.fill(sayDirective(gate))
  await composer.press('Enter')
  const live = pane.getByTestId('org-thread-live')
  await expect(live).toContainText(FIRST, { timeout: 60_000 })
  await expect(live).toHaveAttribute('data-writing', '')
  await expect(live.getByTestId('org-thread-live-writing')).toHaveText('Writing')
  await expect(live).not.toContainText(SECOND)
  // His message is drawn once on the card, in its "You asked" line, never again inside the live words (review S2).
  const liveCard = pane.locator('[data-testid="org-thread"]').filter({ has: page.getByTestId('org-thread-live') })
  await expect(liveCard).toContainText('You asked')
  await expect(live, 'his message is not drawn a second time').not.toContainText('stream-partial-say:')
  // The chat streams the same words, and no part of a tag shows anywhere.
  await expect(panel.locator('.session-panel-chat-col')).toContainText(FIRST)
  for (const where of [panel.locator('.session-panel-chat-col'), pane]) await expect(where).not.toContainText('walnut-c')
  await shot(page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`), '1-half-written')

  // A reload in the middle: the card shows what the stream holds now, still being written, nothing stale.
  await page.reload()
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
  const paneAgain = page.getByTestId('session-threads-pane')
  const chipAgain = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`).getByTestId('session-threads-chip')
  await expect(chipAgain).toBeVisible({ timeout: 60_000 })
  if ((await chipAgain.getAttribute('aria-pressed')) !== 'true') await chipAgain.click()
  await expect(paneAgain).toBeVisible({ timeout: 30_000 })
  const liveAgain = paneAgain.getByTestId('org-thread-live')
  await expect(liveAgain).toContainText(FIRST, { timeout: 30_000 })
  await expect(liveAgain).not.toContainText(SECOND)
  await expect(paneAgain).not.toContainText('walnut-c')
  expect(await paneAgain.getByTestId('org-thread-live').count()).toBe(1)

  // The stream goes on to its end line and the turn ends: the stored card takes the live words' place.
  // Every change of the pane from here on counts the words: never twice, never gone, in any frame.
  await page.evaluate((first) => {
    const w = window as unknown as { __seen: number[] }
    w.__seen = []
    const root = document.querySelector('[data-testid="session-threads-pane"]')!
    const count = () => (root.textContent ?? '').split(first).length - 1
    new MutationObserver(() => w.__seen.push(count())).observe(root, { childList: true, subtree: true, characterData: true })
    const frame = () => { w.__seen.push(count()); requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
  }, FIRST)
  fs.writeFileSync(gate, 'open')
  const card = paneAgain.locator('[data-testid="org-thread"]').filter({ hasText: FIRST })
  await expect(card.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
  await expect(card).toContainText(SECOND, { timeout: 30_000 })
  const text = (await card.textContent()) ?? ''
  expect(text.split(FIRST).length - 1, 'the words are on the card once').toBe(1)
  expect(text).not.toContain('Here is where the bed stands.')
  expect(text).not.toContain('Ask me about the hose next.')
  expect(text).not.toContain('walnut-c')
  await expect(card.getByTestId('org-thread-live-writing')).toHaveCount(0)
  const seen = await page.evaluate(() => (window as unknown as { __seen: number[] }).__seen)
  expect(seen.length).toBeGreaterThan(10)
  expect(Math.max(...seen), 'never doubled').toBe(1)
  expect(Math.min(...seen), 'never gone').toBe(1)
  await shot(card, '2-final-card')
  expect(pageErrors).toEqual([])
})

test('a card folded by its state keeps its one line while its words are written, with the quiet Writing mark', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const restoreFold = await setServerFlags(request, { threads_fold_by_state: true })
  try {
    const { panel, pane } = await helperWithThreads(page)
    const gate = newGate('folded')
    const composer = mainComposer(panel)
    await composer.fill(sayDirective(gate))
    await composer.press('Enter')
    // A new thread waits in Pending triage, which starts open: its words show as they are written.
    const live = pane.getByTestId('org-thread-live')
    await expect(live).toContainText(FIRST, { timeout: 60_000 })
    await expect(live.getByTestId('org-thread-live-writing')).toHaveText('Writing')
    // He folds it to its one line (its x) while the words are still written: the line keeps one line,
    // with the quiet "Writing" mark, and never opens by itself.
    await pane.locator('[data-testid="org-thread"]').filter({ has: page.getByTestId('org-thread-live') }).getByTestId('org-thread-close').click()
    const line = pane.locator('[data-testid="org-thread"][data-writing="true"]')
    await expect(line).toHaveCount(1)
    await expect(line.getByTestId('org-thread-folded-writing')).toHaveText('Writing')
    await expect(line.getByTestId('org-thread-folded')).toBeVisible()
    await expect(pane.getByTestId('org-thread-live'), 'no words drawn under a folded line').toHaveCount(0)
    await expect(panel.locator('.session-panel-chat-col')).toContainText(FIRST)
    await expect(pane).not.toContainText(FIRST)
    await expect(pane).not.toContainText('walnut-c')
    await shot(line, '3-folded-writing')

    const id = (await line.getAttribute('data-thread-id'))!
    // The turn ends: the mark goes. The card opens by its new word's rule (an answer to read starts
    // open, thread-fold-default.ts) or on his Show, never by its words, and then holds them once.
    fs.writeFileSync(gate, 'open')
    await expect(pane.getByTestId('org-thread-folded-writing')).toHaveCount(0, { timeout: 60_000 })
    await expect(pane.getByTestId('org-thread-live')).toHaveCount(0)
    // The stored card is written once the turn ended. Its line may be refused (he wrote while the turn
    // ended: the race the bare timing shows, review round 2, L4), so the card may stay folded; either
    // way its words are filed. Open it by his Show where it is still one line.
    const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
    const show = own.getByTestId('org-thread-show')
    await expect.poll(async () => (await own.filter({ hasText: SECOND }).count()) > 0 || (await show.isVisible()), { timeout: 30_000 }).toBe(true)
    if (await show.isVisible()) await show.click()
    const card = pane.locator('[data-testid="org-thread"]').filter({ hasText: FIRST })
    await expect(card).toContainText(SECOND, { timeout: 30_000 })
    expect(((await card.textContent()) ?? '').split(FIRST).length - 1, 'the words are on the card once').toBe(1)
    await expect(card.getByTestId('org-thread-live-writing')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  } finally {
    await restoreFold(request)
  }
})
