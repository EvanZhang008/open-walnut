/**
 * One decision is drawn once above the chat (web/src/components/org/top-thread-model.ts
 * actionsNotThreads, HELD_BY_THREAD). It must not be drawn twice, as the top card and as
 * "1 thread (1 needs you) · Show", nor by Show both in the task's own Action needed strip and in
 * the thread above the chat that holds it.
 *
 *   1. A task with Threads on asks him (its turn-end report), and Walnut puts the ask on its thread:
 *      above the chat the thread card holds the ask, and the strip does not draw it again. One card
 *      of the decision in the whole panel.
 *   1b. A second thread for him: on it, the bar names the decision on the other thread and steps
 *      to it; the strip never redraws it, so the arrows stay where they were.
 *   2. The top hidden to its line: the line names the question, and the strip does not draw it
 *      (a hidden top under the same question in the strip would give one decision two
 *      places); shown again, the thread holds it: still one.
 *   2b. The task's Threads view open beside the chat: the ask is in it once, and the top draws no
 *      thread then.
 *   3. With the top thread off (top_thread), the strip draws the ask alone: nothing is lost.
 *   4. Every line of the top card stacks, none drawn over another (the held ask's summary
 *      line must not sit on the "Conversation · 1 message" toggle), on
 *      every kind of card the top holds (the held ask with its choices, a needs thread with options,
 *      a thread whose words he has not read, a decision letter, an answered one), folded and
 *      unfolded, through a sweep of window heights at 1512 wide (each room level and the steps
 *      between them) and on a phone. The check finds the lines on the live page
 *      (text-overlap-check.ts), so a line added to a card later is held to it too.
 *   5. Answered in the Threads view: the strip never asks it again while the task's status still lists it
 *      (it stood there a second or two, with nothing picked), and what he typed stands once.
 *   6. The same with a second question waiting and the page open in two tabs, the task's status reaching each one seconds after the
 *      card does: neither tab asks the answered question again, on any frame.
 * Real: the fixture server, a mock CLI session, the threads routes, the report route, the status sync.
 * TOP_ASK_DATA=<json> plays a real thread (its title, summary, his words, the ask, the flags and the
 * window size of the user's own); PROOF_VIDEO_DIR=<dir> records it (proof-video.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { PHONE } from './phone-helpers'
import { expectNoTextOverlap } from './text-overlap-check'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { serverFlags } from './server-flags'
import { choiceOptions } from '../../helpers/choice-card'

interface PlayOption { label: string; recommended?: boolean }
/** A real thread to play: what a real task showed (TOP_ASK_DATA). */
interface PlayData { title: string; reply: string; words: string; ask: string; ask_more?: string; options?: PlayOption[]; second?: { title: string; words: string; reply: string }; flags?: Record<string, boolean>; viewport?: { width: number; height: number }; captions?: Partial<Record<CaptionKey, string>> }
/** The video's captions; the data may give them in the user's language. */
const CAPTIONS = {
  once: 'The question the thread holds shows once above the chat',
  other: 'On another thread, the bar says where the question is; the arrows stay put',
  back: 'One click steps back to the question',
  hide: 'The × folds the top to one line',
  hidden: 'Hidden: one line names the question; the strip does not draw it again',
  show: 'Show brings the thread back: still one question',
  off: 'With the top thread switched off, the strip shows it alone',
}
type CaptionKey = keyof typeof CAPTIONS
const DATA: PlayData | null = process.env.TOP_ASK_DATA ? JSON.parse(fs.readFileSync(process.env.TOP_ASK_DATA, 'utf8')) as PlayData : null
const caption = (k: CaptionKey): string => DATA?.captions?.[k] ?? CAPTIONS[k]
/** The flags that this view reads; the rest of the config stays the fixture's. */
const HIS_FLAGS = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'reply_thread_line', 'quiet_rail', 'ack_means_known', 'brief_off', 'change_status', 'org_leaders']

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/top-thread-one-ask`
const ASK = DATA?.ask ?? `Which rate limiter do you put in front of the API ${STAMP}?`
// Two choices: the card needs both to reach the height where its lines can crowd each other.
const OPTIONS: PlayOption[] = DATA?.options ?? [{ label: 'A token bucket per client', recommended: true }, { label: 'A fixed window per route' }]
const made: string[] = []
// Every flag it sets is put back exactly as it was, unset included (server-flags.ts).
const flagLedger = serverFlags()
let taskId = ''
let sid = ''
let threadId = ''
let askId = ''
let letterId = ''
/** The other kinds of card the top holds, made by `otherKinds` (test 4). */
const kinds = { needs: '', unread: '', letter: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: process.env.PROOF_VIDEO_DIR ? 'off' : 'on', viewport: DATA?.viewport ?? { width: 1280, height: 860 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch' | 'put', url: string, data: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await request[method](url, { data, ...(headers ? { headers } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function setFlags(request: APIRequestContext, flags: Record<string, boolean>): Promise<void> {
  await flagLedger.set(request, flags)
}

const askIdOf = async (request: APIRequestContext): Promise<string> =>
  ((((await (await request.get(`/api/tasks/${taskId}`)).json()).task?.user_status?.actions ?? []) as Array<{ kind: string; id: string }>).find((a) => a.kind === 'ask')?.id ?? '')
const heldOf = async (request: APIRequestContext): Promise<string> =>
  (((await (await request.get(`/api/v1/tasks/${taskId}/threads`)).json()) as { threads: Array<{ id: string; heldAsk?: { id: string } }> }).threads.find((t) => t.id === threadId)?.heldAsk?.id ?? '')

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const his = Object.fromEntries(HIS_FLAGS.filter((k) => DATA?.flags && k in DATA.flags).map((k) => [k, DATA!.flags![k]!]))
  await setFlags(request, { ...his, top_thread: true, threads_one_card: true, action_needed_everywhere: true })
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: DATA ? 'Garden plan' : `Garden plan ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  taskId = task.id
  made.push(taskId)
  ;({ sessionId: sid } = await call<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Practice ready ${STAMP}`, taskId }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? '', { timeout: 90_000 }).toContain(`Practice ready ${STAMP}`)
  await call(request, 'patch', `/api/tasks/${taskId}`, { threads_on: true })
  const filed = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads`, { text: DATA?.words ?? 'Quiz me on the seed list' })
  threadId = filed.thread.id
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${threadId}`,
    { title: DATA?.title ?? `Seed list quiz ${STAMP}`, reply: DATA?.reply ?? 'Next question: the runner beans.', state: 'answered' },
    { 'x-walnut-caller-sid': sid })
  expect((await request.patch(`/api/tasks/${taskId}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  await call(request, 'put', `/api/v1/tasks/${taskId}/report`, { state: 'needs', ask: ASK, ask_more: DATA?.ask_more ?? 'One sentence is enough.', ask_kind: 'single', ask_options: OPTIONS })
  await expect.poll(() => askIdOf(request), { timeout: 60_000 }).toMatch(/^ask-/)
  askId = await askIdOf(request)
  await expect.poll(() => heldOf(request), { timeout: 60_000 }).toBe(askId)
})

test.afterAll(async ({ request }) => {
  await flagLedger.restore(request)
  if (letterId) await request.post(`/api/v1/human-inbox/${letterId}/archive`, { data: { archived: true } }).catch(() => {})
  for (const id of made) {
    const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

test('the decision a thread holds is drawn once above the chat; with the top off the strip still draws it', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await seedColumns(page, [sid])
  const video = await startProofVideo(page)
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const top = panel.getByTestId('top-thread')
  const ofAsk = panel.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)
  const strip = panel.getByTestId('session-action-needed')

  // ── 1. The thread above the chat holds the ask; the strip does not draw it again ──
  await expect(top).toHaveAttribute('data-thread-id', threadId, { timeout: 30_000 })
  await expect(top.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(ofAsk).toHaveCount(1)
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toHaveCount(0)
  await expect(panel.getByText(ASK, { exact: true })).toHaveCount(1)
  await video.caption(caption('once'))
  await top.locator(`[data-testid="action-item"][data-item-id="${askId}"]`).hover()
  await video.hold(1500)
  await shot(page, '1-once')

  // ── 1b. A second thread: on it the bar names the decision and steps to it; the strip never redraws it ──
  const second = DATA?.second ?? { title: 'Potting soil', words: 'And the potting soil?', reply: 'Ordered two 50 L bags, here on Tuesday.' }
  const other = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads`, { text: second.words })
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${other.thread.id}`, { title: second.title, reply: second.reply, state: 'answered' }, { 'x-walnut-caller-sid': sid })
  await expect(top.getByTestId('top-thread-pos')).toHaveText(/\/ 2$/, { timeout: 30_000 })
  if ((await top.getAttribute('data-thread-id')) === threadId) {
    // The top follows the list's one order, newest change first (b0d0906f25): the thread written last stands before the one
    // on show, which stays on show, so it is the arrow back that goes to it.
    await expect(top.getByTestId('top-thread-pos')).toHaveText('2 / 2')
    const before = await top.getByTestId('top-thread-prev').boundingBox()
    await top.getByTestId('top-thread-prev').hover()
    await top.getByTestId('top-thread-prev').click()
    await expect(top).toHaveAttribute('data-thread-id', other.thread.id, { timeout: 15_000 })
    // The arrows stay where they were: nothing above the top grew or shrank.
    expect((await top.getByTestId('top-thread-prev').boundingBox())?.y).toBe(before?.y)
  } else {
    await expect(top).toHaveAttribute('data-thread-id', other.thread.id)
  }
  await expect(ofAsk).toHaveCount(0)
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toHaveCount(0)
  const pointer = top.getByTestId('top-thread-elsewhere')
  await expect(pointer).toBeVisible({ timeout: 15_000 })
  await expect(pointer).toHaveText(/Decision on [12] \/ 2/)
  await video.caption(caption('other'))
  await pointer.hover()
  await video.hold(1500)
  await shot(page, '1b-other')
  await video.caption(caption('back'))
  const atPointer = await top.getByTestId('top-thread-prev').boundingBox()
  await pointer.click()
  await expect(top).toHaveAttribute('data-thread-id', threadId, { timeout: 15_000 })
  expect((await top.getByTestId('top-thread-prev').boundingBox())?.y).toBe(atPointer?.y)
  await expect(ofAsk).toHaveCount(1)
  await expect(pointer).toHaveCount(0)
  await video.hold(1200)

  // ── 2. The top hidden to its line: the line names the ask, the strip does not draw it; shown again, the thread holds it ──
  await video.caption(caption('hide'))
  await top.getByTestId('top-thread-hide').hover()
  await video.hold(800)
  await top.getByTestId('top-thread-hide').click()
  await expect(panel.getByTestId('top-thread-show')).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByTestId('top-thread-hidden-title')).toHaveText(DATA?.title ?? `Seed list quiz ${STAMP}`, { timeout: 15_000 })
  await expect(ofAsk).toHaveCount(0)
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toHaveCount(0)
  await video.caption(caption('hidden'))
  await video.hold(1500)
  await shot(page, '2-hidden')
  await video.caption(caption('show'))
  await panel.getByTestId('top-thread-show').hover()
  await video.hold(800)
  await panel.getByTestId('top-thread-show').click()
  await expect(top.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(ofAsk).toHaveCount(1)
  await video.hold(1500)
  await shot(page, '3-shown')
  // The task's Threads view open beside the chat holds the ask: once, there, and not above the chat.
  await panel.getByTestId('session-threads-chip').click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toHaveCount(1, { timeout: 15_000 })
  await expect(panel.getByTestId('session-top').locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toHaveCount(0)
  await expect(ofAsk).toHaveCount(1)
  await panel.getByTestId('session-threads-chip').click()
  await expect(top.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toBeVisible({ timeout: 15_000 })

  // ── 3. The top thread off: the strip draws the ask, once ──
  await setFlags(request, { top_thread: false })
  await expect(top).toHaveCount(0, { timeout: 30_000 })
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(ofAsk).toHaveCount(1)
  await video.caption(caption('off'))
  await video.hold(1500)
  await shot(page, '4-top-off')
  await video.stop(DATA ? 'top-thread-one-ask-his-data' : 'top-thread-one-ask')
  expect(errors).toEqual([])
})

/** The other kinds of card the top holds, beside the held ask and the answered one of test 1: a
 *  needs thread with options, a thread the node opened that he has not read yet, a decision letter. */
async function otherKinds(request: APIRequestContext): Promise<void> {
  if (kinds.letter) return
  const why = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.', separate_reason: 'Each card here is a decision of its own.', same_ask_reason: 'The day of the paper-boat race, not the runner beans its status asks about.' }
  const caller = { 'x-walnut-caller-sid': sid }
  const days = choiceOptions('Tuesday evening', 'Saturday morning')
  kinds.needs = (await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads/open`, {
    title: `Boat race day ${STAMP}`, text: 'When do you want the boat race?', state: 'needs', from: 'node', ...why,
    options: days,
  }, caller)).thread.id
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${kinds.needs}`, { reply: 'Pick the day for the boat race; Tuesday leaves two days to dry the paint.', state: 'needs', options: days, ...why }, caller)
  // No summary yet: its opener is words he has not read, under their own fold. The shape the cards an
  // older version opened answered with no summary still have: a node opens it with one now
  // (core/org/thread-answered-readable.ts), so the summary comes off again by a write of his own, the
  // one write the rule lets leave a card so.
  kinds.unread = (await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads/open`, {
    title: `Shelf labels ${STAMP}`, text: 'The shelf label check found 8 of 10 in place: the atlas shelf was missing, the rest was clear and well spaced.', reply: 'Checked: 8 of 10.', state: 'answered', from: 'node',
  }, caller)).thread.id
  await call(request, 'patch', `/api/v1/tasks/${taskId}/threads/${kinds.unread}`, { reply: '' })
  await setFlags(request, { letters_as_threads: true })
  letterId = (await call<{ id: string }>(request, 'post', '/api/v1/human-inbox', {
    subject: `Put a book under the lighthouse model ${STAMP}?`, type: 'action_required', markdown: 'The lighthouse model wobbles on its shelf; a thick book under it would keep it level.',
    actions: [{ id: 'book', label: 'Use a book' }, { id: 'wait', label: 'Wait for a stand' }], user_kind: 'user_own', user_kind_why: 'Only he can choose how his own model stands',
    // A decision of its own beside the task's own ask on his Needs you (same-ask-tree.ts ownShownAsk).
    same_ask_reason: 'It asks about the lighthouse model, not the quiz question',
  }, caller)).id
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${taskId}/threads`)).json() as { threads: Array<{ id: string; letter?: { id: string } }> }
    return (kinds.letter = file.threads.find((t) => t.letter?.id === letterId)?.id ?? '')
  }, { timeout: 30_000 }).not.toBe('')
}

/** Steps the top from its first card to its last, running `each` on every one; the ids it showed. */
async function eachCard(top: Locator, each: (id: string) => Promise<void>): Promise<string[]> {
  const prev = top.getByTestId('top-thread-prev')
  while (await prev.isEnabled()) await prev.click()
  const seen: string[] = []
  for (;;) {
    const id = (await top.getAttribute('data-thread-id')) ?? ''
    seen.push(id)
    await each(id)
    const next = top.getByTestId('top-thread-next')
    if (!(await next.isEnabled())) return seen
    await next.click()
    await expect(top).not.toHaveAttribute('data-thread-id', id)
  }
}

/** Steps the top to the card of thread `id`. */
async function stepTo(top: Locator, id: string): Promise<void> {
  const prev = top.getByTestId('top-thread-prev')
  while (await prev.isEnabled()) await prev.click()
  while ((await top.getAttribute('data-thread-id')) !== id && await top.getByTestId('top-thread-next').isEnabled()) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', id)
}

/** The card on show, folded and then unfolded (its unread words, its conversation), at each size:
 *  no line of the whole top (the strip and the card) is drawn over another. */
async function stacksAtEverySize(page: Page, panel: Locator, sizes: ReadonlyArray<{ width: number; height: number }>, id: string): Promise<void> {
  const room = panel.getByTestId('session-top')
  const top = panel.getByTestId('top-thread')
  for (const folded of [true, false]) {
    if (!folded) {
      // Unfolded where everything shows (the tallest size), then held through the sweep.
      await page.setViewportSize(sizes[0]!)
      for (const toggle of [top.getByTestId('org-thread-unread-toggle'), top.getByTestId('org-thread-history')]) {
        if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
      }
    }
    for (const size of sizes) {
      await page.setViewportSize(size)
      await expectNoTextOverlap(room, `${folded ? 'folded' : 'unfolded'} card ${id} at ${size.width} x ${size.height}`)
    }
  }
  // Back to the tallest size: the shortest folds the stepper away (data-room min), and the next card is a step away.
  await page.setViewportSize(sizes[0]!)
}

const heights = (from: number, to: number, step: number) => Array.from({ length: Math.floor((from - to) / step) + 1 }, (_, i) => from - i * step)

test('every line of the top card stacks, on every kind of card, in every room at 1512 wide', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await setFlags(request, { top_thread: true })
  await otherKinds(request)
  await page.setViewportSize({ width: 1512, height: 900 })
  await isolateUiPrefs(page)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const top = panel.getByTestId('top-thread')
  await expect(top.getByTestId('top-thread-pos')).toHaveText(/\/ [4-9]$/, { timeout: 30_000 })
  // His window: the card that holds the ask, as he saw it.
  await stepTo(top, threadId)
  await expect(top.locator(`[data-testid="action-item"][data-item-id="${askId}"]`)).toBeVisible()
  await expectNoTextOverlap(panel.getByTestId('session-top'), 'the held ask at 1512 x 900')
  fs.mkdirSync(SHOTS, { recursive: true })
  await top.screenshot({ path: `${SHOTS}/5-stacks-1512x900.png` })
  const sizes = heights(1000, 600, 25).map((height) => ({ width: 1512, height }))
  const seen = await eachCard(top, (id) => stacksAtEverySize(page, panel, sizes, id))
  expect(seen).toEqual(expect.arrayContaining([threadId, kinds.needs, kinds.unread, kinds.letter]))
  expect(errors).toEqual([])
})

test.describe('on a phone', () => {
  test.use({ viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent })

  test('every line of the top card stacks, on every kind of card, at a phone width', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await setFlags(request, { top_thread: true })
    await otherKinds(request)
    await isolateUiPrefs(page)
    await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    const title = DATA ? 'Garden plan' : `Garden plan ${STAMP}`
    await page.getByRole('region', { name: /Needs you/ }).getByRole('button', { name: new RegExp(`^${title}`) }).first().click()
    const panel = page.locator(`.session-panel.is-phone-layer[data-session-id="${sid}"]`)
    const top = panel.getByTestId('top-thread')
    await expect(top.getByTestId('top-thread-pos')).toHaveText(/\/ [4-9]$/, { timeout: 60_000 })
    // A 390-wide phone, its full height down to a short one (the room folds level by level).
    const sizes = heights(844, 564, 40).map((height) => ({ width: 390, height }))
    const seen = await eachCard(top, (id) => stacksAtEverySize(page, panel, sizes, id))
    expect(seen).toEqual(expect.arrayContaining([threadId, kinds.needs, kinds.unread, kinds.letter]))
    // The card that holds the ask, as he reads it on the phone.
    await stepTo(top, threadId)
    await top.screenshot({ path: `${SHOTS}/6-stacks-phone.png` })
    expect(errors).toEqual([])
  })
})

test('answered in the Threads view: nothing above the chat asks it again, and what he typed stands once', async ({ page, request }) => {
  await setFlags(request, { top_thread: true })
  await page.setViewportSize({ width: 1512, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, dailyPageFlags()) // as in daily use: what he answered stays on its card while he looks
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('session-threads-pane')
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await panel.getByTestId('session-threads-chip').click()
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`), field = card.getByPlaceholder(/Reply to this decision|Write my own answer/), typed = `The first one, for a week ${STAMP}`
  await expect(field).toBeVisible({ timeout: 30_000 })
  const above = panel.getByTestId('session-top').locator(`[data-testid="action-item"][data-item-id="${askId}"]`)
  await expect(above).toHaveCount(0)
  await field.click()
  await page.keyboard.type(typed)
  // Every frame from his Enter on, for it was there a second or two: what asks it above the chat, and how often his sentence is drawn in the pane.
  await page.evaluate(([ask, words]) => {
    const seen = { asked: 0, said: 0, frames: 0 }, drawn = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden="true"]')
    const own = (e: Element) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
    const look = () => {
      seen.frames++
      seen.asked = Math.max(seen.asked, [...document.querySelectorAll(`[data-testid="session-top"] [data-item-id="${ask}"]`)].filter(drawn).length)
      seen.said = Math.max(seen.said, [...document.querySelectorAll('[data-testid="session-threads-pane"] *')].filter((e) => own(e).endsWith(words!) && drawn(e)).length)
      requestAnimationFrame(look)
    }
    ;(window as unknown as { __seen: typeof seen }).__seen = seen
    requestAnimationFrame(look)
  }, [askId, typed])
  await page.keyboard.press('Enter')
  await expect(pane.getByTestId('thread-stay-said-words')).toHaveText(typed, { timeout: 15_000 })
  // The server has filed it and the task asks it no more.
  await expect.poll(() => askIdOf(request), { timeout: 60_000 }).not.toBe(askId)
  await expect(card.getByTestId('thread-stay-sent')).toHaveText('Sent', { timeout: 15_000 })
  const seen = await page.evaluate(() => (window as unknown as { __seen: { asked: number; said: number; frames: number } }).__seen)
  expect(seen.frames).toBeGreaterThan(5)
  expect(seen, 'above the chat, and in the pane').toMatchObject({ asked: 0, said: 1 })
})

for (const width of [1568, 390]) test(`answered with the page open in two tabs: neither asks it again above the chat while the task's status is late, ${width}`, async ({ page, request }) => {
  const other = await page.context().newPage(), tabs = [page, other], question = `Which rake do you want, ${width} ${STAMP}?`, options = ['The wide one', 'The short one']
  await setFlags(request, { top_thread: true, ask_threads: true, threads_request_response: true, threads_requests: true })
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rake plan ${width} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  made.push(task.id)
  const { sessionId } = await call<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Practice ready ${STAMP}`, taskId: task.id }), mine = { 'x-walnut-caller-sid': sessionId }
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sessionId}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? '', { timeout: 90_000 }).toContain(`Practice ready ${STAMP}`)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  const open = async (text: string, patch: object): Promise<string> => {
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${task.id}/threads`, { text })
    await call(request, 'patch', `/api/v1/tasks/${task.id}/threads/${thread.id}`, patch, mine)
    return thread.id
  }
  // A second question waits on a card of its own; the task's report asks the first.
  await open('And the hose?', { title: 'Hose', state: 'needs', decision: 'new', ask: 'Which hose do you want?', reply: 'Both are in the shed.', options: ['The long hose', 'The light hose'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
  await open('Find me a rake', { title: 'Rake', state: 'answered', reply: 'I looked in the shed.' })
  await request.patch(`/api/tasks/${task.id}`, { data: { phase: 'NEED_ACTION' } })
  await call(request, 'put', `/api/v1/tasks/${task.id}/report`, { state: 'needs', ask: question, ask_more: 'One sentence is enough.', ask_kind: 'single', ask_options: options.map((label) => ({ label })) })
  type Held = { id: string; heldAsk?: unknown }
  let holder = ''
  await expect.poll(async () => (holder = ((await (await request.get(`/api/v1/tasks/${task.id}/threads`)).json()) as { threads: Held[] }).threads.find((t) => t.heldAsk)?.id ?? ''), { timeout: 60_000 }).not.toBe('')
  const late: Array<() => void> = []
  let hold = false
  for (const tab of tabs) {
    // What the page hears of the task itself is held once he answers, as on a slow machine; the card's own read goes on.
    await tab.routeWebSocket(/\/ws/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((m) => server.send(m))
      server.onMessage((m) => { if (hold && String(m).includes('"user_status"') && String(m).includes(task.id)) late.push(() => ws.send(m)); else ws.send(m) })
    })
    await tab.setViewportSize({ width: 1568, height: 980 })
    await isolateUiPrefs(tab)
    await pinPageFlags(tab, dailyPageFlags())
    await seedColumns(tab, [sessionId])
    await loadHome(tab)
    const panel = tab.locator(`.main-page-session-column .session-panel[data-session-id="${sessionId}"]`)
    await expect(panel).toBeVisible({ timeout: 30_000 })
    // Opened in one tab, the pane is open in the next one too. A narrow window shows the pane or the chat: the other tab stands on the chat.
    const pane = panel.getByTestId('session-threads-pane'), onChat = width < 600 && tab === other
    if ((await pane.isVisible()) === onChat) await panel.getByTestId('session-threads-chip').click()
    await expect(pane).toBeVisible({ visible: !onChat })
    await tab.setViewportSize({ width, height: 980 })
    await expect(onChat ? panel.getByTestId('session-top') : pane.locator(`[data-testid="org-thread"][data-thread-id="${holder}"]`).getByRole('button', { name: options[0]! })).toBeVisible({ timeout: 30_000 })
    await tab.evaluate((ask) => {
      const seen = { asked: 0, frames: 0 }
      const look = () => {
        seen.frames++
        // The task's own bar, or the key to it where a low or narrow room has no place for it; the question on its thread's card there is that card's, till he answers.
        if ([...document.querySelectorAll('[data-testid="action-strip-key"]')].some((e) => e.getClientRects().length > 0) || [...document.querySelectorAll('[data-testid="session-top"] [data-item-id]')].some((e) => !e.closest('[data-testid="top-thread"]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.textContent?.includes(ask))) seen.asked++
        requestAnimationFrame(look)
      }
      ;(window as unknown as { __asked: typeof seen }).__asked = seen
      requestAnimationFrame(look)
    }, question)
  }
  await page.bringToFront()
  hold = true
  const pressed = Date.now(), heard = other.waitForResponse(async (x) => new RegExp(`/api/v1/tasks/${task.id}/threads(\\?|$)`).test(x.url()) && /"how":"choice"/.test(await x.text().catch(() => '')), { timeout: 30_000 })
  await page.locator(`.session-panel[data-session-id="${sessionId}"]`).getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${holder}"]`).getByRole('button', { name: options[0]! }).click()
  // The other tab has the card's own read with his answer, while the task's status still asks.
  await heard
  await expect.poll(() => late.length, { timeout: 30_000 }).toBeGreaterThan(0)
  await expect.poll(() => Date.now() - pressed, { timeout: 12_000 }).toBeGreaterThan(4_000)
  await shot(other, `7-other-tab-status-late-${width}`)
  hold = false
  for (const go of late.splice(0)) go()
  await expect.poll(() => Date.now() - pressed, { timeout: 15_000 }).toBeGreaterThan(8_000)
  for (const [i, tab] of tabs.entries()) {
    const seen = await tab.evaluate(() => (window as unknown as { __asked: { asked: number; frames: number } }).__asked)
    expect(seen.frames, `tab ${i + 1}`).toBeGreaterThan(5)
    expect(seen.asked, `frames of tab ${i + 1} that ask it again`).toBe(0)
  }
  await other.close()
})
