/**
 * A thread's card shows its reply as it is written (experiment threads_card_stream;
 * web/src/components/org/card-stream.ts, thread-reply-entries.tsx ThreadReplyLive; src/lib/card-pairs.ts). Seen 2026-12-04:
 * the chat streamed, but a thread's card stayed without the reply until all of it was written. The tag that opens
 * the reply names its thread, so the thread page can show the words as they arrive.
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
 *
 * The switches the server acts on are held (holdServerFlags), never set and put back: another worker
 * running this file or another one put them back while this one's turn ended, and the server wrote no
 * card for the turn (2026-12-06: one run in six with two workers). The fold switch only chooses what
 * the page draws, so it is pinned on its page alone (pinPageFlags).
 * Invented garden data.
 */
import { expect, test, type Locator } from '@playwright/test'
import fs from 'node:fs'
import { REAL_PANEL } from './draft-helpers'
import { mainComposer } from './threads-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { api, gates as gateFiles, helperWithThreads as openHelper, sayDirective as say } from './card-stream-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardstream/shots`
const FIRST = `The raised bed ${STAMP} takes forty centimetres of soil:`
const SECOND = 'two parts topsoil to one part compost, over a layer of cardboard.'
const made: string[] = []
let releaseServer: RestoreServerFlags | null = null
const gates = gateFiles(STAMP)

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1280, height: 860 } })

async function shot(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The words the session says, as the mock CLI reads them: `{thread}` is the thread his message went to. */
function sayDirective(gate: string): string {
  return say([
    'Here is where the bed stands.', '',
    '<walnut-card open="{thread}"/>',
    `${FIRST} [[gate]]${SECOND}`,
    '<walnut-card thread="{thread}" state="answered" title="Raised bed soil" latest="Forty centimetres of soil"/>', '',
    'Ask me about the hose next.',
  ], gate)
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  releaseServer = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, SERVER_ON)
})

/** A gate file of its own for one test's stream: it pauses at [[gate]] until the file is written. */
const newGate = (name: string) => gates.make(name)

test.afterAll(async ({ request }) => {
  gates.clear()
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/** A mock session's task with Threads on, its Threads view open beside the chat. */
const helperWithThreads = (page: Parameters<typeof openHelper>[0]) => openHelper(page, made, `Garden helper ${STAMP}`)

test('the card beside the chat shows the reply as it is written, survives a reload, and swaps to the stored card once', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const { panel, pane, sessionId } = await helperWithThreads(page)
  const gate = await newGate('open')

  // He asks; the reply opens its thread's words and the stream stops half way.
  const composer = mainComposer(panel)
  await composer.fill(sayDirective(gate))
  await composer.press('Enter')
  const live = pane.getByTestId('org-thread-live')
  await expect(live).toContainText(FIRST, { timeout: 60_000 })
  await expect(live).toHaveAttribute('data-writing', '')
  // The live words' own row (the stored row: card-live-words.tsx), its time line saying Writing.
  const liveRow = pane.locator('[data-testid="org-thread-entry"]:has([data-testid="org-thread-live"])')
  await expect(liveRow.getByTestId('org-thread-live-writing')).toHaveText('Writing')
  await expect(live).not.toContainText(SECOND)
  // His message is drawn once on the card, as the stored card draws it: the numbered row of the entry the
  // live words are (review S2; 2026-12-10, no "You asked" line above them that the stored card does not draw).
  const liveCard = pane.locator('[data-testid="org-thread"]').filter({ has: page.getByTestId('org-thread-live') })
  await expect(liveCard.getByTestId('org-thread-asked')).toHaveCount(0)
  await expect(liveRow.getByTestId('org-thread-message'), 'his message is drawn once, in the live entry').toHaveCount(1)
  await expect(liveCard.getByTestId('org-thread-message')).toHaveCount(1)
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
  gates.open(gate)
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

/** The node's threads as the server lists them now: each one's state, and the node's count of written turn ends by session (`cards_read`). */
async function listed(taskId: string): Promise<Array<{ id: string; state: string; cards_read?: Record<string, number> }>> {
  return (await api<{ threads: Array<{ id: string; state: string; cards_read?: Record<string, number> }> }>('GET', `/api/v1/tasks/${taskId}/threads`)).threads
}
const cardsReadFor = async (taskId: string, sessionId: string): Promise<number> => (await listed(taskId)).reduce((n, t) => Math.max(n, t.cards_read?.[sessionId] ?? 0), 0)

test('a card folded by its state keeps its one line while its words are written, with the quiet Writing mark', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  // Only this page folds by state: the switch chooses what the page draws, and another worker's page must not.
  await pinPageFlags(page, ['threads_fold_by_state'])
  const { panel, pane, sessionId, taskId } = await helperWithThreads(page)
  const gate = await newGate('folded')
  const composer = mainComposer(panel)
  await composer.fill(sayDirective(gate))
  await composer.press('Enter')
  // A new thread waits in Pending triage, which starts open: its words show as they are written.
  const live = pane.getByTestId('org-thread-live')
  await expect(live).toContainText(FIRST, { timeout: 60_000 })
  await expect(pane.locator('[data-testid="org-thread-entry"]:has([data-testid="org-thread-live"])').getByTestId('org-thread-live-writing')).toHaveText('Writing')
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
  const readBefore = await cardsReadFor(taskId, sessionId)
  // The turn ends: the mark goes. The card opens by its new word's rule (an answer to read starts
  // open, thread-fold-default.ts) or on his Show, never by its words, and then holds them once.
  gates.open(gate)
  await expect(pane.getByTestId('org-thread-folded-writing')).toHaveCount(0, { timeout: 60_000 })
  await expect(pane.getByTestId('org-thread-live')).toHaveCount(0)
  // Which of the two it is, the server says once the turn's lines are written (its cards_read count
  // moved, turn-cards-read.ts): its line written (answered) opens the card by itself; refused (he
  // wrote while the turn ended: review round 2, L4), the card stays one line for his Show. Read off
  // the server, never off the page's passing frame: a Show seen a moment before the page's read of
  // the written card lands is gone by the click, which then waits for it to the test's end.
  await expect.poll(() => cardsReadFor(taskId, sessionId), { timeout: 60_000 }).toBeGreaterThan(readBefore)
  const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  if ((await listed(taskId)).find((t) => t.id === id)?.state !== 'answered') await own.getByTestId('org-thread-show').click({ timeout: 30_000 })
  const card = pane.locator('[data-testid="org-thread"]').filter({ hasText: FIRST })
  await expect(card).toContainText(SECOND, { timeout: 30_000 })
  expect(((await card.textContent()) ?? '').split(FIRST).length - 1, 'the words are on the card once').toBe(1)
  await expect(card.getByTestId('org-thread-live-writing')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})
