/**
 * The top of a chat keeps to a half of its panel (experiment top_thread, web/src/styles/top-thread.css).
 * Without a limit, a top thread card with its long summary unfolded, and two strips above it,
 * push the whole chat away and leave only the box. No single element may fill the chat's space;
 * the limit is about a third to a half of it.
 *
 * A task with Threads on in a Home column of a narrow, tall window: two letters with long words in
 * the strip, then three threads, the first waiting on the user with a long summary and two choices.
 *   1. The top block (.session-top: the strip and the card) is at most a half of the panel's body;
 *      the chat history keeps the rest, in sight. The stepper, the card's choices, its box and its
 *      Snooze are inside the window and inside the top block (never pushed out or covered).
 *   2. The long summary shows its first lines and a key to the rest; opened, it scrolls inside the card (its own scroll, not the page's).
 *   3. A shorter window: still a half of the new height (a share of the body, never a fixed size).
 *   4. The × makes the top one line; Show brings the card back, held to the same half.
 *   6. A 1280 x 800 window (the stepper, head, box and buttons can fill a third and leave the
 *      summary 0 px): with the card's boxes, what the card asks reads in its own scroll above its
 *      choices and its field, and the chat keeps its share.
 *   5. A phone with its keyboard up (the body shrinks to a few lines, so a stepper, choices and box
 *      that keep their size would run over the chat): the strip and the card's words fold away, the
 *      box the user types in stays in sight, and nothing runs over the chat.
 * Real: the fixture server, a mock CLI session, the threads and inbox routes, the status sync.
 * PROOF_VIDEO_DIR=<dir> records it (proof-video.ts).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { PHONE, setKeyboardInset } from './phone-helpers'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { pinPageFlags } from './page-flags'
import { serverFlags } from './server-flags'
import { nodeSays } from './thread-reply-card-helpers'
import { DECISION_WORDS_BLOCK, TOP_WORD_BLOCKS_SELECTOR } from '../../../web/src/components/org/top-word-blocks'
import { fadedOverFirstLine } from './top-word-fade'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
// Its cards are the one-card experiment's (threads_one_card): on for this spec, put back after it.
let oneCardWas: OneCardWas | null = null
const ids = { task: '', sid: '', thread: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/top-thread-room`
// Every flag it sets is put back exactly as it was, unset included (server-flags.ts).
const flagLedger = serverFlags()
const WHY = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
/** Tall enough that a half holds the strip, the card's rows and three lines of its words. */
const TALL = { width: 1280, height: 2000 }
test.use({ viewport: TALL })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function setFlags(request: APIRequestContext, flags: Record<string, boolean>): Promise<void> {
  await flagLedger.set(request, flags)
}

// Longer than a half of the tallest window here holds.
const STEPS = 40
const LONG = Array.from({ length: STEPS }, (_, i) => `Step ${i + 1}: the release notes list the memory fix, the signed build and the rollback plan for the ${STAMP} build, with the checks that ran.`).join('\n\n')
/** His long question, in his own words: a summary may not say his message back. */
const ASK = Array.from({ length: 6 }, (_, i) => `Question ${i + 1} from me: is the ${STAMP} app ready for people, and what is still open before we ship it?`).join(' ')

const box = async (l: Locator) => (await l.boundingBox())!

/** The block of the card's words that gives way: the message's box, whose words stand whole inside it. */
const wordsOf = (card: Locator) => card.locator(`:is(${TOP_WORD_BLOCKS_SELECTOR}):not(:is(${TOP_WORD_BLOCKS_SELECTOR}) *)`).first()

/** How much of a block shows, in lines of its own text, and whether it scrolls inside itself. */
async function linesShown(l: Locator): Promise<{ lines: number; scrolls: boolean; overflow: string }> {
  return l.evaluate((el) => {
    const cs = getComputedStyle(el)
    const line = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * 1.45
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
    return { lines: (el.clientHeight - pad) / line, scrolls: el.scrollHeight > el.clientHeight + 1, overflow: cs.overflowY }
  })
}

/** The top block's height against its panel body's (a half), the summary's lines, and what must stay in sight. */
async function measure(page: Page, panel: Locator): Promise<void> {
  const top = panel.getByTestId('session-top')
  const body = panel.locator('.session-panel-body')
  await expect(top).toBeVisible()
  await page.waitForTimeout(300)
  // The choices are a list of rows (decided 2026-11-21), so in a window
  // 800 px tall the top may take its snug room: the summary's floor drops to two lines, within a half.
  await expect(top).toHaveAttribute('data-room', /full|snug/)
  const [t, b] = [await box(top), await box(body)]
  expect(t.height, `top ${t.height} of body ${b.height}`).toBeLessThanOrEqual(b.height / 2 + 1)
  // The words he must read: at least two lines of the summary, inside the top block.
  const summary = wordsOf(panel.getByTestId('top-thread'))
  await expect(summary).toBeVisible()
  expect((await linesShown(summary)).lines, 'the summary shows at least two lines').toBeGreaterThanOrEqual(2)
  const s = await box(summary)
  expect(s.y + s.height).toBeLessThanOrEqual(t.y + t.height + 1)
  // The chat keeps the rest of the body, in sight.
  const history = panel.locator('.session-history').first()
  await expect(history).toBeVisible()
  expect((await box(history)).height).toBeGreaterThan(b.height / 3)
  // The stepper, the choices, the box and Snooze: in the window and inside the top block.
  const vp = page.viewportSize()!
  const card = panel.getByTestId('top-thread')
  for (const part of [card.getByTestId('top-thread-next'), card.getByTestId('org-answer-option').first(), card.getByTestId('org-thread-follow-input'), card.getByTestId('org-thread-snooze'), card.getByTestId('org-thread-history')]) {
    await expect(part).toBeVisible()
    const p = await box(part)
    expect(p.y).toBeGreaterThanOrEqual(t.y - 1)
    expect(p.y + p.height).toBeLessThanOrEqual(Math.min(t.y + t.height, vp.height) + 1)
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks, threads and settings: run them on a test server, never production')
  oneCardWas = await setOneCard(request, true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await setFlags(request, { top_thread: true, action_needed_everywhere: true, letters_as_threads: false })
  ids.task = (await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Release room ${STAMP}`, project: `Room ${STAMP}`, source: 'local' })).task.id
  made.push(ids.task)
  await call(request, 'patch', `/api/tasks/${ids.task}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Room ready ${STAMP}`, taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Two letters in the strip, long words each.
  for (const subject of [`Approve the new staging budget for the spring release ${STAMP}?`, `Pick the date for the store listing refresh ${STAMP}?`]) {
    const sent = await request.post('/api/v1/human-inbox', {
      headers: { 'x-walnut-caller-sid': ids.sid },
      data: { subject, type: 'action_required', ...WHY, markdown: LONG.slice(0, 900), actions: [{ id: 'yes', label: 'Yes, go ahead' }, { id: 'no', label: 'Not now' }] },
    })
    expect(sent.status(), await sent.text()).toBe(201)
  }
  // Three threads: the first waits on him, a long summary and two choices.
  for (const title of ['Soil test', 'Seed order']) {
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `${title} ${STAMP}, how does it stand?` })
    await nodeSays(request, ids.task, thread.id, { title: `${title} ${STAMP}`, reply: `${title}: done, the notes are in.`, state: 'answered' })
  }
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.task}/threads`, { text: `Release the Mac app ${STAMP}? ${ASK}` })
  ids.thread = thread.id
  await call(request, 'patch', `/api/v1/tasks/${ids.task}/threads/${thread.id}`, {
    title: `Release the Mac app ${STAMP}`, reply: `Release the new Mac app now? I recommend it.\n\n${LONG}`, state: 'needs', ...WHY,
    // The two letters above are other decisions (thread-supersede.ts: one matter is asked in one place).
    separate_reason: 'The two letters ask about the budget and the listing date, not this release.',
    options: [{ id: 'release', label: 'Release it', recommended: true }, { id: 'hold', label: 'Not yet' }],
  }, ids.sid)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.user_status?.actions ?? []).filter((a: { kind: string }) => a.kind === 'letter').length, { timeout: 60_000 }).toBe(2)
})

test.afterAll(async ({ request }) => {
  await flagLedger.restore(request)
  await restoreOneCard(request, oneCardWas)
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

test('the top keeps to a half of the panel: the long summary scrolls in its card, the chat stays in sight', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const video = await startProofVideo(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const card = panel.getByTestId('top-thread')
  await expect(card).toHaveAttribute('data-thread-id', ids.thread, { timeout: 30_000 })
  await expect(card.getByTestId('top-thread-pos')).toHaveText('1 / 3')
  // The two letters are two pages of one card, one shown at a time (ask-pages.ts).
  const strip = panel.getByTestId('session-action-needed')
  await expect(strip.locator('[data-testid="action-item"][data-kind="letter"]')).toHaveCount(1)
  await expect(strip).toHaveAttribute('data-pages', '2')
  await video.caption('Two letters and a thread with a long summary: the top keeps to a half, the chat stays')

  // 1. A half at most (a third is what a card takes while that holds all of it: top-card-half.spec.ts); the chat, the stepper, the
  // choices, the box and Snooze in sight.
  await measure(page, panel)
  await page.screenshot({ path: `${SHOTS}/1-half.png` })
  await video.hold(1500)

  // 2. The long summary is cut after its first lines, with a key for the rest; opened, it scrolls inside the card.
  const summary = wordsOf(card)
  await card.getByRole('button', { name: /^Show all \(\d+ more lines\)$/ }).click()
  const scroll = await summary.evaluate((el) => ({ h: el.scrollHeight, c: el.clientHeight, y: getComputedStyle(el).overflowY }))
  expect(scroll.h, 'the summary is longer than its room').toBeGreaterThan(scroll.c)
  expect(scroll.y).toBe('auto')
  await video.caption('The long summary scrolls inside the card')
  await summary.hover()
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 180); await page.waitForTimeout(150) }
  expect(await summary.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await measure(page, panel)
  await video.hold(1000)

  // 3. Shorter windows: a share of the new height (a half at most, for the summary's lines). At
  // 1550 px the strip, the card's message rows and three lines of its words take its room.
  await page.setViewportSize({ width: 1280, height: 1550 })
  await measure(page, panel)
  // "Earlier" there opens the long question that started the thread: the list scrolls inside the card, the top still within a half.
  await card.getByTestId('org-thread-history').click()
  const list = card.getByTestId('org-thread-messages')
  await expect(list).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/2-earlier.png` })
  await measure(page, panel)
  const [t, l] = [await box(panel.getByTestId('session-top')), await box(list)]
  expect(l.y + l.height, 'the list ends inside the top').toBeLessThanOrEqual(t.y + t.height + 1)
  const open = await linesShown(list)
  expect(open.lines, 'the list shows at least two lines').toBeGreaterThanOrEqual(2)
  expect(open).toMatchObject({ scrolls: true, overflow: 'auto' })
  await expect.poll(() => fadedOverFirstLine(card)).toEqual([])
  await list.hover()
  await page.mouse.wheel(0, 4000)
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await expect(card.getByTestId('org-thread-follow-input')).toBeInViewport({ ratio: 1 })
  await card.getByTestId('org-thread-history').click()
  await expect(list).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await video.caption('A shorter window: a half of the new height, and the summary keeps its lines')
  await measure(page, panel)
  await page.screenshot({ path: `${SHOTS}/2-shorter.png` })
  await video.hold(1000)
  await page.setViewportSize(TALL)

  // 4. The ×: one line. Show: the card again, held to the same half.
  await video.caption('The × makes it one line; Show brings it back')
  await card.getByTestId('top-thread-hide').click()
  await expect(card).toHaveAttribute('data-hidden', 'true')
  const hiddenTop = await box(panel.getByTestId('session-top'))
  const body = await box(panel.locator('.session-panel-body'))
  expect(hiddenTop.height).toBeLessThan(body.height / 3)
  await page.screenshot({ path: `${SHOTS}/3-hidden.png` })
  await video.hold(1000)
  await card.getByTestId('top-thread-show').click()
  await expect(card.getByTestId('top-thread-pos')).toHaveText('1 / 3')
  await measure(page, panel)
  await video.hold(1200)
  await video.stop('top-thread-room')
  expect(errors).toEqual([])
})

// With the card's boxes (threads_card_boxes), as he runs Threads: at 800 px the decision's box alone stands (lean,
// SessionActionStrip ROOM_LEVELS), its own words in the room its choices and its field leave, at most half of what he sees.
test('a 1280 x 800 window: what the card asks reads in full above its choices and its field, and the chat keeps its share', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await pinPageFlags(page, ['threads_card_boxes'])
  await page.setViewportSize({ width: 1280, height: 800 })
  await isolateUiPrefs(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const card = panel.getByTestId('top-thread')
  await expect(card).toHaveAttribute('data-thread-id', ids.thread, { timeout: 30_000 })
  const top = panel.getByTestId('session-top'), body = panel.locator('.session-panel-body')
  const decision = card.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  const words = decision.locator(DECISION_WORDS_BLOCK), field = decision.getByRole('textbox')
  /** Inside the top block and the window, whole. */
  const inTop = async (part: Locator, name: string) => {
    await expect(part, name).toBeVisible()
    const [t, p] = [await box(top), await box(part)]
    expect(p.y, name).toBeGreaterThanOrEqual(t.y - 1)
    expect(p.y + p.height, name).toBeLessThanOrEqual(Math.min(t.y + t.height, page.viewportSize()!.height) + 1)
  }
  /** The top takes at most `share` of the body, and the chat keeps the rest above the composer, over a quarter of it. */
  const chatKeeps = async (share: number) => {
    const [t, b, h] = [await box(top), await box(body), await box(panel.locator('.session-history').first())]
    expect(t.height, `top ${t.height} of body ${b.height}`).toBeLessThanOrEqual(b.height * share + 1)
    expect(h.height).toBeGreaterThan(b.height / 4)
    expect(t.y + t.height).toBeLessThanOrEqual(h.y + 1)
  }

  /** He scrolls the words to their last line. */
  const toItsEnd = async () => {
    await words.hover()
    await page.mouse.wheel(0, 4000)
    await expect.poll(() => words.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThanOrEqual(1)
  }

  // 6. The question's own words, both choices and the field, in that order; the chat keeps its share.
  await inTop(words, 'the words of the question')
  await expect(words.getByText('Release the new Mac app now? I recommend it.')).toBeInViewport({ ratio: 1 })
  const choices = decision.getByTestId('org-answer-option')
  await expect(choices).toHaveCount(2)
  for (const choice of await choices.all()) await inTop(choice, 'a choice')
  await inTop(field, 'the reply field')
  const [w, first, f] = [await box(words), await box(choices.first()), await box(field)]
  expect(w.y + w.height).toBeLessThanOrEqual(first.y + 1)
  expect(first.y + first.height).toBeLessThanOrEqual(f.y + 1)
  await chatKeeps(0.5)
  // No word block is faded over the first line of its words (top-word-fade.ts).
  await expect.poll(() => fadedOverFirstLine(card)).toEqual([])
  // Longer than its room, it scrolls inside itself, down to its last line.
  const shown = await linesShown(words)
  expect(shown.lines, 'the question shows at least three lines').toBeGreaterThanOrEqual(3)
  expect(shown).toMatchObject({ scrolls: true, overflow: 'auto' })
  await page.screenshot({ path: `${SHOTS}/4-800-question.png` })
  await toItsEnd()
  await inTop(words.getByRole('button', { name: /^Show all/ }), 'the key to the rest of a long question')
  await words.getByRole('button', { name: /^Show all/ }).click()
  await toItsEnd()
  await expect(words.getByText(`Step ${STEPS}:`)).toBeInViewport({ ratio: 1 })
  expect(await box(words)).toEqual(w)
  expect(errors).toEqual([])
})

test.describe('a phone with its keyboard up', () => {
  test.use({ viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent })

  test('the box he types in stays in sight, and the top never runs over the chat', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const video = await startProofVideo(page)
    await isolateUiPrefs(page)
    await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await page.getByRole('region', { name: /Needs you/ }).getByRole('button', { name: new RegExp(`^Release room ${STAMP}`) }).first().click()
    const panel = page.locator(`.session-panel.is-phone-layer[data-session-id="${ids.sid}"]`)
    const card = panel.getByTestId('top-thread')
    await expect(card).toHaveAttribute('data-thread-id', ids.thread, { timeout: 60_000 })
    const top = panel.getByTestId('session-top')
    const body = panel.locator('.session-panel-body')
    const history = panel.locator('.session-history').first()
    const input = card.getByTestId('org-thread-follow-input')

    /** The top ends above the chat, and the box is inside the window and the top. */
    const fits = async (chat = 40) => {
      await page.waitForTimeout(400)
      const [t, h, b, i] = [await box(top), await box(history), await box(body), await box(input)]
      expect(t.y + t.height, `top ends ${t.y + t.height}, chat starts ${h.y}`).toBeLessThanOrEqual(h.y + 1)
      expect(i.y).toBeGreaterThanOrEqual(t.y - 1)
      expect(i.y + i.height).toBeLessThanOrEqual(Math.min(t.y + t.height, b.y + b.height) + 1)
      expect(h.height, 'the chat keeps a line or two').toBeGreaterThan(chat)
    }
    // No keyboard: the card keeps its choices, in at most half the body.
    await expect(top).toHaveAttribute('data-room', /full|lean/)
    await expect(card.getByTestId('org-answer-option').first()).toBeVisible()
    expect((await box(top)).height).toBeLessThanOrEqual((await box(body)).height / 2 + 1)
    await fits()
    await page.screenshot({ path: `${SHOTS}/phone-no-keyboard.png` })
    await video.caption('A phone: the card keeps its title, its choices and its box')
    await video.hold(1200)
    // The keyboard comes up: the body is a few lines now.
    for (const inset of [336, 380]) {
      await setKeyboardInset(page, inset)
      await expect.poll(async () => (await box(body)).height).toBeLessThan(400)
      await expect(top).toHaveAttribute('data-room', /min|box/)
      await expect(panel.getByTestId('session-action-needed')).toBeHidden()
      // The old talk gives way first: the arrows and the choices stay usable, and in the smallest room the chat keeps one line.
      await fits(inset === 380 ? 18 : 40)
      // Its × stays, a finger's size, clear of the box (the bar's other keys go at this size).
      const x = card.getByTestId('top-thread-hide')
      await expect(x).toBeVisible()
      const [xb, ib] = [await box(x), await box(input)]
      expect(Math.min(xb.width, xb.height)).toBeGreaterThanOrEqual(43.5)
      expect(xb.y + xb.height <= ib.y + 1 || xb.x >= ib.x + ib.width - 1, 'the × keeps clear of the box').toBe(true)
      await page.screenshot({ path: `${SHOTS}/phone-keyboard-${inset}.png` })
      await video.caption(`Keyboard up (${inset}px): the box stays in sight, the chat keeps the rest`)
      await video.hold(1200)
    }
    // With the keyboard up its × still folds the card to its line, and Show opens it again.
    await card.getByTestId('top-thread-hide').click()
    await expect(panel.getByTestId('top-thread-show')).toBeVisible()
    // Folded, the lines end above the chat (a share of a few lines is no cap for them).
    await page.waitForTimeout(400)
    {
      const [t, h] = [await box(top), await box(history)]
      expect(t.y + t.height, `folded top ends ${t.y + t.height}, chat starts ${h.y}`).toBeLessThanOrEqual(h.y + 1)
    }
    await panel.getByTestId('top-thread-show').click()
    await expect(input).toBeVisible()
    // He types: the words are in the box he sees.
    await input.click()
    await page.keyboard.type('Hold it')
    await expect(input).toHaveValue('Hold it')
    await fits(18)
    // The keyboard goes down: everything again.
    await setKeyboardInset(page, 0)
    await expect(top).toHaveAttribute('data-room', /full|lean/)
    await expect(input).toHaveValue('Hold it')
    await video.caption('Keyboard down: everything again, his words still in the box')
    await video.hold(1200)
    await video.stop('top-thread-room-phone')
    expect(errors).toEqual([])
  })
})
