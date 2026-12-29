/**
 * A thread card that leaves the list fades where it stands from the moment it goes, then the cards
 * below glide up (experiment threads_close_motion: web/src/components/org/close-motion.ts,
 * leave-motion.ts); the solid striped grey box and its 3 s hold were retired on 2026-12-07 (the stay
 * of his Acknowledge is threads_ack_stays, off here). Measured frame by frame in the page:
 *  1. His Acknowledge: no grey layer, the copy in its place fading out steadily from his press, the
 *     cards below moving only once it is at 0.15 opacity and never faster than the glide's plan
 *     (expectGlide), all gone by closeEnd; the card above and the scroll never move.
 *  2. A close from the server above the card under his pointer: that card stays still, the faded
 *     card keeps its room until the pointer leaves the list, then the list closes up.
 *  3. Two leaves a second apart: each fades in its own place, both go.
 *  4. A close by keyboard: the focus is on a control in view in the list at every frame.
 *  5. The last card at the end of a scrolled list: the scroll and the cards above stay.
 *  6. Reduce Motion: it only fades where it is; nothing slides.
 *  7. The switch off: the card is gone in the frame of his action, as before.
 *  8. The card above the chat fades in place, the next thread waiting unseen in its place until then.
 *  9. The only card left: its list goes with it and it still fades whole in its place.
 * 10. A refusal brings the card back as it was, with the reason on the card; news (the answer to his
 *     Follow up) brings it back with the news.
 * 11. Stills of one close (mid fade, after) for a person to look at.
 * 12. A card with a part of a pixel in its height: the cards below drawn the same before his click and
 *     once its copy left the flow (pixel for pixel in Chromium).
 * 13. A card folded to one line (thread-fold.tsx): the fold plays nothing; when its thread closes the
 *     line fades as a card does, the card below still until then, then it takes the line's place.
 * A task with Threads on, its Threads pane beside its chat (the flat list), Threads leave at once on.
 * Each is judged on frames only where they are dense enough to show it (denseSample, in the steps that
 * move: movingWindows): a sparse sample is taken again on fresh cards, and the test fails as "could
 * not measure" when no try is dense. On the built page he runs: the built-page config, agent-text.config.ts.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { pinPageFlags } from './page-flags'
import { clickAt, endWithoutConclusion, judgeUnder, installEventStart, sayStart, unconcluded, type EventStartFrom, type EventStartPage } from './event-start'
import { OUT, STAMP, call, closeEnd, denseSample, afterRest, expectFadesInPlace, frameControl, framesAfterPress, framesDrawn, freezeMidFade, untilRecorded, framesJudged, goneAt, goneBounds, longestFrame, maxMove, movingWindows, expectGlide, scrollJump, since, stopFrames, tabKey, threadsOf, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'
import { FADE_AT_MS, FADE_MS, FLIP_AHEAD_MS } from '../../../web/src/components/org/close-motion'
import { crossingsAfterOut, stopBoxes, watchBoxes } from './thread-close-motion-boxes'
import { copiesHeld, holdCopyClocks, leaveFlowNow, releaseCopyClocks } from './thread-close-motion-clocks'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = ['threads_one_card', 'threads_leave_at_once']
const ON = [...FLAGS, 'threads_close_motion']
const ids = { task: '', sid: '' }
const made: string[] = []
const measured: Record<string, unknown> = {}

// Each test makes its own cards (fresh), so one that fails never skips the rest.
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1280, height: 900 } })

const { url: threadsUrl, fresh } = threadsOf(ids)

const PANE = '.session-threads-pane'
const CARD = (id: string) => `${PANE} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

async function openPane(page: Page, flags: readonly string[], motion: 'full' | 'reduced'): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript((m) => { try { localStorage.setItem('walnut.motion', m) } catch { /* storage blocked */ } }, motion)
  await pinPageFlags(page, flags)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect(page.locator(PANE)).toBeVisible()
}

/** The cards of the open list, top to bottom, once no card is on its way out. */
async function cardIds(page: Page, n: number): Promise<string[]> {
  const list = page.locator(`${PANE} [data-testid="org-thread-list"][data-show="open"] > [data-testid="org-thread"]`)
  await expect(list).toHaveCount(n, { timeout: 30_000 })
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(0)
  return list.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
}

/** Every frame: where each card is, the cards on their way out, the list's scroll and the focus. */
const startFrames = (page: Page, cards: string[]) =>
  watchFrames(page, Object.fromEntries(cards.map((id) => [id, CARD(id)])), { scrollOf: `${PANE} [data-testid="org-threads"]`, focusIn: PANE })

async function scrollBox(page: Page, to: 'end' | number): Promise<number> {
  return page.evaluate((where) => {
    const root = document.querySelector('.session-threads-pane [data-testid="org-threads"]') as HTMLElement
    let box: HTMLElement | null = root.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    box!.scrollTop = where === 'end' ? box!.scrollHeight : where
    return box!.scrollTop
  }, to)
}

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Yard ${STAMP}`, project: `Close ${STAMP}`, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // The control: the same Acknowledge with the motion switch off, so frames are judged only where the page can show them.
  await frameControl(browser, async (page) => {
    await fresh(request, 'Control', 4)
    await openPane(page, FLAGS, 'full')
    return (await ackSecond(page, request, 'Control', 0, 1_000)).r
  })
})

test.afterAll(async ({ request }) => {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/measured-${test.info().project.name}.json`, JSON.stringify(measured, null, 2))
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/** Records his press until the close is over (no copy left), then a moment more for the glide's end. */
/** What the page said of each close (its report rows) and its threads requests, wall clock (ms). */
function watchRows(page: Page): { rows: Array<Record<string, unknown>>; requests: Array<{ what: string; sent: number; answered: number | null }> } {
  const out = { rows: [] as Array<Record<string, unknown>>, requests: [] as Array<{ what: string; sent: number; answered: number | null }> }
  page.on('console', (m) => { if (/card left with the close motion|card he took away: left/.test(m.text())) void m.args()[1]?.jsonValue().then((v) => out.rows.push({ at: Date.now(), ...(v as Record<string, unknown>) }), () => {}) })
  const live = new Map<object, { what: string; sent: number; answered: number | null }>()
  page.on('request', (q) => { if (!/\/threads/.test(q.url())) return; const x = { what: `${q.method()} ${q.url().replace(/^.*\/api/, '/api').replace(/[a-z0-9]{8,}/gi, '<id>')}`, sent: Date.now(), answered: null as number | null }; live.set(q, x); out.requests.push(x) })
  page.on('requestfinished', (q) => { const x = live.get(q); if (x) x.answered = Date.now() })
  return out
}

/**
 * From his next press (a click or Enter): when the live card `card` was put in the page again, when
 * its grey copy went, and whether a commit held both, on the page's clock (ms from the press).
 */
async function watchBack(page: Page, card: string): Promise<void> {
  await page.evaluate((card) => {
    const rec = { t0: 0, backAt: null as number | null, greyGoneAt: null as number | null, greySeen: false, greyAtBack: false }
    ;(window as unknown as { __back: typeof rec }).__back = rec
    const start = (e: Event) => { if (!rec.t0 && (e.type === 'click' || (e as KeyboardEvent).key === 'Enter')) rec.t0 = performance.now() }
    document.addEventListener('click', start, true)
    document.addEventListener('keydown', start, true)
    new MutationObserver(() => {
      if (!rec.t0 || rec.backAt !== null) return
      const t = performance.now() - rec.t0
      const grey = !!document.querySelector('[data-testid="thread-leaving"]')
      if (grey) rec.greySeen = true
      else if (rec.greySeen && rec.greyGoneAt === null) rec.greyGoneAt = t
      const live = Array.from(document.querySelectorAll(card)).some((e) => !e.closest('[data-leaving]'))
      if (live && rec.greySeen) { rec.backAt = t; rec.greyAtBack = grey }
    }).observe(document.body, { childList: true, subtree: true })
  }, card)
}
const backOf = (page: Page) => page.evaluate(() => (window as unknown as { __back: { backAt: number | null; greyGoneAt: number | null; greySeen: boolean; greyAtBack: boolean } }).__back)

async function untilClosed(page: Page, restFrames = 27, sentAt?: number): Promise<Rec> {
  await untilGone(page, 10_000)
  await afterRest(page, restFrames)
  return stopFrames(page, sentAt)
}

test('his Acknowledge: the card fades in its place at once, never a grey box, then the cards below glide up; nothing above moves', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'One', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge on the second card: it fades in its place, then the cards below glide up')
  const { r, above, below, from } = await denseSample('his Acknowledge', async (n) => {
    if (n) await fresh(request, `One${n}`, 4)
    const [above, target, below] = await cardIds(page, 4)
    const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
    await ack.scrollIntoViewIfNeeded()
    await ack.hover()
    await startFrames(page, [above!, target!, below!])
    const from = await page.locator(CARD(target!)).boundingBox()
    const sentAt = await clickAt(page, ack)
    return { r: await untilClosed(page, 27, sentAt), above: above!, below: below!, from: from! }
  }, (x) => movingWindows(x.r, closeEnd(x.r, [x.below])))
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/frames-ack.json`, JSON.stringify(r))
  await video.hold(800)
  await video.stop('close-motion-ack')
  // At the end, judged everywhere: it took the place of the card that left; the card above and the scroll never moved.
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(Math.abs(r.frames.at(-1)!.cards[below]! - from.y)).toBeLessThanOrEqual(1.5)
  expect(maxMove(r, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  // No grey layer; the copy in its place and size, only growing fainter, until the glide: judged everywhere.
  const held = expectFadesInPlace(r)
  // Nothing below moved until the copy is faint.
  const start = r.frames[0]!.cards[below]!
  for (const f of r.frames.filter((x) => x.ghosts.length && x.ghosts[0]!.opacity > 0.15)) {
    expect(Math.abs((f.cards[below] ?? start) - start), `the card below at ${Math.round(since(r, f))} ms, box at ${f.ghosts[0]!.opacity.toFixed(2)}`).toBeLessThanOrEqual(2)
  }
  const reasons: string[] = []
  const gone = goneAt(r, below)
  // The allowance has the frame the press waited in, so from the listener the wait is in the limit and
  // not in the reading: judged at both ends.
  judgeUnder(reasons, 'gone and at rest by its plan\'s end', goneBounds(r, below), closeEnd(r, [below]) + Math.max(0, longestFrame(r) - 50))
  expect(gone, 'never before the fade').toBeGreaterThan(FADE_AT_MS)
  expect(errors).toEqual([])
  if (!framesJudged()) return endWithoutConclusion(test, reasons)
  // From his press it fades steadily, never standing still.
  const fading = r.frames.filter((f) => f.ghosts.length && since(r, f) > FADE_AT_MS + 20 && since(r, f) < FADE_MS - 20).map((f) => f.ghosts[0]!.opacity)
  expect(fading.length).toBeGreaterThanOrEqual(2)
  for (let i = 1; i < fading.length; i++) expect(fading[i]!).toBeLessThan(fading[i - 1]! - 0.01)
  const step = expectGlide(r, below)
  measured.ack = { longestFrameMs: Math.round(longestFrame(r)), held, glide: step, goneMs: Math.round(gone), aboveMovedPx: maxMove(r, above), scrollJumpPx: scrollJump(r), frames: r.frames.length }
  console.log('close motion, his Acknowledge', JSON.stringify(measured.ack))
  endWithoutConclusion(test, reasons)
})

test('a close from the server above the card under his pointer keeps that card still until he leaves', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Two', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('The agent closes the second card while the pointer rests on the third: the third stays still')
  const { held, after, above, reading, was } = await denseSample('a close from the server', async (n) => {
    if (n) await fresh(request, `Two${n}`, 4)
    const [above, target, reading] = await cardIds(page, 4)
    const title = page.locator(CARD(reading!)).getByTestId('org-thread-title')
    await title.scrollIntoViewIfNeeded()
    await title.hover()
    await startFrames(page, [above!, target!, reading!])
    await page.evaluate(() => { (window as unknown as { __cm: Rec }).__cm.t0 = performance.now() })
    await call(request, 'patch', `${threadsUrl()}/${target}`, { close: 'acked' })
    await expect.poll(() => page.evaluate(() => (window as unknown as { __cm: Rec }).__cm.frames.some((f) => f.ghosts.length > 0)), { timeout: 15_000 }).toBe(true)
    // Past its fade, the pointer still resting: the faded card keeps its room.
    await expect.poll(() => page.evaluate(() => { const f = (window as unknown as { __cm: Rec }).__cm.frames.at(-1); return f?.ghosts[0]?.opacity ?? 1 }), { timeout: 10_000 }).toBeLessThan(0.02)
    await framesDrawn(page, 18)
    const held = await stopFrames(page)
    const was = (await page.locator(CARD(reading!)).boundingBox())!
    await startFrames(page, [above!, reading!])
    await page.evaluate(() => { (window as unknown as { __cm: Rec }).__cm.t0 = performance.now() })
    await page.mouse.move(4, 450)
    return { held, after: await untilClosed(page), above: above!, reading: reading!, was }
  }, (x) => [[x.after, 700]])
  await video.hold(800)
  await video.stop('close-motion-background')
  expect(maxMove(held, reading), 'the card under the pointer').toBeLessThanOrEqual(1)
  expect(maxMove(held, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(held)).toBeLessThanOrEqual(1)
  expect(held.frames.at(-1)!.ghosts.length, 'its room is kept while he reads below it').toBe(1)
  expectFadesInPlace(held)
  // The pointer left the list: the faded card gave its room back.
  expect(after.frames.at(-1)!.ghosts.length).toBe(0)
  expect(after.frames.at(-1)!.cards[reading]!).toBeLessThan(was.y - 50)
  expect(maxMove(after, above)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  const glide = expectGlide(after, reading)
  measured.background = { readingMovedPx: maxMove(held, reading), aboveMovedPx: maxMove(held, above), keptRoom: true, closedUpMs: Math.round(goneAt(after, reading)), glide }
  console.log('close motion, a close from the server', JSON.stringify(measured.background))
})

test('two leaves a second apart: each fades in its own place, then each goes', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Three', 4)
  const seen = watchRows(page)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge on two cards a second apart: each fades in its place, then each goes')
  let clickedAt = 0
  const { r, first, second, third, gap, boxes } = await denseSample('two leaves a second apart', async (n) => {
    if (n) await fresh(request, `Three${n}`, 4)
    const [first, second, third] = await cardIds(page, 4)
    await startFrames(page, [first!, second!, third!])
    const ack1 = page.locator(CARD(first!)).getByTestId('org-thread-ack')
    await ack1.hover()
    seen.rows.length = 0
    seen.requests.length = 0
    clickedAt = Date.now()
    // The words of the list from the first card down, every frame (thread-close-motion-boxes.ts).
    await watchBoxes(page, PANE, (await page.locator(CARD(first!)).boundingBox())!.y, 'thread-leaving')
    await ack1.click()
    // A second later (the first gone by then), the second card, where the list now has it.
    await untilRecorded(page, 1_000)
    const ack2 = page.locator(CARD(second!)).getByTestId('org-thread-ack')
    await ack2.hover()
    const at2 = await page.evaluate(() => performance.now())
    await ack2.click()
    await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(1)
    const r = await untilClosed(page)
    return { r, first: first!, second: second!, third: third!, gap: at2 - r.t0, boxes: await stopBoxes(page) }
  }, (x) => {
    const end = closeEnd(x.r, [x.third])
    return [[x.r, 0, end], [x.r, x.gap, x.gap + end]]
  })
  await video.hold(800)
  await video.stop('close-motion-two')
  const end = r.frames.at(-1)!
  expect(end.cards[first]).toBeNull()
  expect(end.cards[second]).toBeNull()
  expect(end.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  // 2026-12-05, a live recording: a probe counted up to 227 pairs of boxes "over each other" while the
  // second card's copy, faded out, was glided over. Counted as drawn (words seen, copies aside), no
  // row is drawn over another from the frame the first copy left the flow to the end.
  const crossed = crossingsAfterOut(boxes)
  expect(crossed.judged, 'frames read').toBeGreaterThan(10)
  expect(crossed.frames, `words drawn over others: ${JSON.stringify(crossed.first)}`).toBe(0)
  expect(errors).toEqual([])
  const rel = (t: number | null) => (t === null ? null : t - clickedAt)
  console.log('close motion, two a second apart: what the page said', JSON.stringify({ rows: seen.rows.map((x) => ({ ...x, at: rel(x.at as number) })), requests: seen.requests.map((x) => ({ ...x, sent: rel(x.sent), answered: rel(x.answered) })) }))
  // Each its own copy, never two grey boxes: the first gone before the second press, each its own row.
  expect(r.frames.every((f) => f.ghosts.every((g) => g.fill === null)), 'no grey layer').toBe(true)
  const firstGone = r.frames.findIndex((f, i) => i > 0 && f.ghosts.length === 0 && r.frames.slice(0, i).some((x) => x.ghosts.length > 0))
  expect(firstGone, 'the first gone').toBeGreaterThan(0)
  await expect.poll(() => seen.rows.filter((x) => (x.motion as { played?: boolean } | undefined)?.played).length, { timeout: 10_000 }).toBe(2)
  const played = seen.rows.map((x) => x.motion as { holdMs: number; ms: number; ended: string })
  for (const m of played) expect(m).toMatchObject({ ended: 'done' })
  if (!framesJudged()) return
  expect(since(r, r.frames[firstGone]!), 'the first gone before the second press').toBeLessThan(gap)
  measured.twoApart = { gapMs: Math.round(gap), firstGoneMs: Math.round(since(r, r.frames[firstGone]!)), glide: expectGlide(r, third), scrollJumpPx: scrollJump(r) }
  console.log('close motion, two a second apart', JSON.stringify(measured.twoApart))
})

test('a close by keyboard leaves the focus on a control in view, at every frame', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Four', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge from the keyboard: the focus goes to the next card in view')
  const { r, above } = await denseSample('a close by keyboard', async (n) => {
    if (n) await fresh(request, `Four${n}`, 4)
    const [above, target, below] = await cardIds(page, 4)
    const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
    await ack.scrollIntoViewIfNeeded()
    await ack.focus()
    // Away and back by the keyboard, so the focus is the keyboard's (:focus-visible) as Enter comes.
    await page.keyboard.press(`Shift+${tabKey()}`)
    await page.keyboard.press(tabKey())
    await expect(ack).toBeFocused()
    await startFrames(page, [above!, target!, below!])
    await page.keyboard.press('Enter')
    return { r: await untilClosed(page), above: above! }
  }, (x) => movingWindows(x.r, closeEnd(x.r, [])))
  await video.hold(800)
  await video.stop('close-motion-keyboard')
  const after = r.frames.filter((f) => since(r, f) > 20)
  expect(maxMove(r, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(after.at(-1)!.active, 'in the list and in view at the end').toMatchObject({ inPane: true, visible: true })
  expect(after.at(-1)!.active!.testid, 'on the head of the card that took its place').toBe('org-thread-head')
  expect(errors).toEqual([])
  if (!framesJudged()) return
  for (const f of after) {
    expect(f.active, `focus at ${Math.round(since(r, f))} ms`).not.toBeNull()
    expect(f.active!.inPane && f.active!.visible, `focus on ${f.active!.tag} ${f.active!.testid} at ${Math.round(since(r, f))} ms: in the list and in view`).toBe(true)
  }
  measured.keyboard = { focusOn: after.at(-1)!.active, frames: after.length }
  console.log('close motion, by keyboard', JSON.stringify(measured.keyboard))
})

test('the last card at the end of a scrolled list: the scroll and the cards above stay', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Five', 8)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('At the end of the list, Acknowledge on the last card: nothing above jumps')
  const { r, aboves } = await denseSample('the last card at the end', async (n) => {
    if (n) await fresh(request, `Five${n}`, 8)
    const list = await cardIds(page, 8)
    const top = await scrollBox(page, 'end')
    expect(top, 'the list scrolls').toBeGreaterThan(50)
    const last = list.at(-1)!
    const aboves = list.slice(-3, -1)
    const ack = page.locator(CARD(last)).getByTestId('org-thread-ack')
    await ack.hover()
    await startFrames(page, [...aboves, last])
    await ack.click()
    return { r: await untilClosed(page), aboves }
  }, (x) => movingWindows(x.r, closeEnd(x.r, [])))
  await video.hold(800)
  for (const id of aboves) expect(maxMove(r, id), id).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  // The room kept at the bottom goes only with his own scroll: the cards move by his scroll alone.
  const card = page.locator(CARD(aboves.at(-1)!))
  const y0 = (await card.boundingBox())!.y
  const s0 = r.frames.at(-1)!.scrollTop
  await card.hover()
  await page.mouse.wheel(0, -120)
  await expect.poll(async () => Math.round((await card.boundingBox())!.y - y0), { timeout: 5_000 }).toBe(120)
  await framesDrawn(page, 18)
  expect(Math.round((await card.boundingBox())!.y - y0), 'moved by his scroll alone').toBe(120)
  expect(s0).toBeGreaterThan(0)
  measured.lastAtEnd = { aboveMovedPx: Math.max(...aboves.map((id) => maxMove(r, id))), scrollJumpPx: scrollJump(r), goneMs: Math.round(goneAt(r)) }
  console.log('close motion, last at the end', JSON.stringify(measured.lastAtEnd))
  await video.stop('close-motion-last')
  expect(errors).toEqual([])
})

/** Acknowledge on the second of four fresh cards, recorded: for the plainer checks (Reduce Motion, the switch off). `waitMs` null: until the close is over. */
async function ackSecond(page: Page, request: Parameters<typeof fresh>[0], label: string, n: number, waitMs: number | null) {
  if (n) await fresh(request, `${label}${n}`, 4)
  const [above, target, below] = await cardIds(page, 4)
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [above!, target!, below!])
  const sentAt = await clickAt(page, ack)
  if (waitMs === null) return { r: await untilClosed(page, 18, sentAt), above: above!, target: target!, below: below! }
  await untilRecorded(page, waitMs)
  return { r: await stopFrames(page, sentAt), above: above!, target: target!, below: below! }
}

test('Reduce Motion: it only fades where it is and nothing slides', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Six', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'reduced')
  await video.caption('Reduce Motion: the card fades in place, then the list is set at once')
  const { r, above, below } = await denseSample('Reduce Motion', (n) => ackSecond(page, request, 'Six', n, null), (x) => [[x.r, 0, FADE_AT_MS + 300]])
  await video.hold(800)
  await video.stop('close-motion-reduced')
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(maxMove(r, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  const held = expectFadesInPlace(r)
  const tops = new Set(r.frames.map((f) => f.cards[below]).filter((x): x is number => typeof x === 'number').map((x) => Math.round(x)))
  expect(tops.size, 'the card below is where it was, then where it goes: never in between').toBeLessThanOrEqual(2)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  const reasons: string[] = []
  const gone = goneAt(r, below)
  expect(gone).toBeGreaterThan(FADE_AT_MS)
  judgeUnder(reasons, 'gone and the list set at once after the fade', goneBounds(r, below), FADE_AT_MS + 250)
  measured.reduced = { belowPlaces: tops.size, goneMs: Math.round(gone), held }
  console.log('close motion, Reduce Motion', JSON.stringify(measured.reduced))
  endWithoutConclusion(test, reasons)
})

test('the switch off: the card is gone in the frame of his action, as before', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Seven', 4)
  const video = await startProofVideo(page)
  await openPane(page, FLAGS, 'full')
  await video.caption('The switch off: the card is gone at once, as before')
  // Dense until well into what would have been its hold: a copy, had there been one, is seen.
  const { r, target } = await denseSample('the switch off', (n) => ackSecond(page, request, 'Seven', n, 600), (x) => [[x.r, 400]])
  await video.hold(800)
  await video.stop('close-motion-off')
  expect(r.frames.at(-1)!.cards[target], 'gone').toBeNull()
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  expect(r.frames.every((f) => f.ghosts.length === 0), 'no card on its way out').toBe(true)
  const after = framesAfterPress(r)
  const goneFirst = (frames: typeof r.frames) => frames[0]?.cards[target] === null
  expect(after.lower[0]!.cards[target], 'gone in the first frame after the press').toBeNull()
  // From the listener the frames drawn while the press waited are not after it: gone in the first one
  // after the press was sent, or not known.
  const reasons: string[] = []
  unconcluded(reasons, 'gone in the first frame after the press', goneFirst(after.lower), goneFirst(after.upper), `${after.upper.length - after.lower.length} frame(s) between the press sent and its handler`)
  measured.off = { ghosts: 0, goneInFirstFrame: true, longestFrameMs: Math.round(longestFrame(r)) }
  console.log('close motion, switch off', JSON.stringify(measured.off))
  endWithoutConclusion(test, reasons)
})

interface TopFrame { at: number; ghost: { opacity: number; fill: number | null; top: number; height: number } | null; card: string | null; cardShown: boolean | null; chat: number | null }

test('the card above the chat fades in place, the next thread waiting unseen in its place until it is gone', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Eight', 2)
  const video = await startProofVideo(page)
  await openPane(page, [...ON, 'top_thread'], 'full')
  // The top of the chat shows a thread only while the Threads pane is closed.
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await panel.getByTestId('session-threads-chip').click()
  await expect(page.locator(PANE)).toHaveCount(0)
  const top = panel.getByTestId('top-thread')
  await video.caption('Above the chat: Acknowledge on the card, it fades in place, then the next thread takes its place')
  const { r, first } = await denseSample('the card above the chat', async (n) => {
    if (n) await fresh(request, `Eight${n}`, 2)
    await expect(top).toBeVisible({ timeout: 15_000 })
    await expect(top.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    const first = await top.getAttribute('data-thread-id')
    const ack = top.getByTestId('org-thread-ack')
    await ack.hover()
    await installEventStart(page)
    await page.evaluate(() => {
      const rec = { t0: 0, t0From: 'event' as EventStartFrom, frames: [] as TopFrame[], stop: false }
      ;(window as unknown as { __top: typeof rec }).__top = rec
      // On the page's clock, as watchFrames reads it (event-start.ts): macOS WebKit stamps an automated click on another.
      document.addEventListener('click', (e) => { if (!rec.t0) { const s = (window as unknown as EventStartPage).__walnutEventStart(e); rec.t0 = s.t0; rec.t0From = s.from } }, true)
      const tick = (ts: number) => {
        if (rec.stop) return
        const topEl = document.querySelector('[data-testid="top-thread"]')
        const g = topEl?.querySelector<HTMLElement>('[data-testid="thread-leaving"]') ?? null
        const fill = g?.querySelector('.thread-leaving-fill') ?? null
        const live = topEl?.querySelector('[data-testid="org-thread"][data-thread-id]') as HTMLElement | null
        const gr = g?.getBoundingClientRect()
        rec.frames.push({
          at: ts, ghost: g && gr ? { opacity: Number(getComputedStyle(g).opacity), fill: fill ? Number(getComputedStyle(fill).opacity) : null, top: gr.top, height: gr.height } : null,
          card: live?.dataset.threadId ?? null, cardShown: live ? live.getClientRects().length > 0 : null, chat: document.querySelector('.session-panel-body')?.getBoundingClientRect().top ?? null,
        })
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await ack.click()
    await expect(top.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 10_000 })
    await afterRest(page, 18)
    const r = await page.evaluate(() => { const x = (window as unknown as { __top: { stop: boolean; t0: number; t0From: EventStartFrom; frames: TopFrame[] } }).__top; x.stop = true; return x })
    sayStart('the top thread\'s frames', r.t0From)
    return { r, first }
  }, (x) => [[x.r, 0, FADE_MS + 200]])
  await video.hold(800)
  await video.stop('close-motion-top')
  const end = r.frames.at(-1)!
  expect(end.ghost).toBeNull()
  expect(end.card, 'the next thread in its place').not.toBe(first)
  expect(end.card).not.toBeNull()
  expect(end.cardShown, 'the next thread shown in its place').toBe(true)
  // While its copy fades: no grey layer, in its place and size, the next thread unseen (no click lands
  // on it), the chat below never moved.
  const at = r.frames.filter((f) => f.at - r.t0 > 0 && f.ghost && f.ghost.opacity > 0.15)
  expect(at.length).toBeGreaterThan(0)
  const g0 = at[0]!.ghost!
  const chat0 = r.frames[0]!.chat
  for (const f of at) {
    expect(f.ghost!.fill, 'no grey layer').toBeNull()
    expect(Math.abs(f.ghost!.top - g0.top) + Math.abs(f.ghost!.height - g0.height), 'in its place and size').toBeLessThanOrEqual(1)
    if (f.card) expect(f.cardShown, 'the next thread waits unseen').toBe(false)
    if (chat0 !== null && f.chat !== null) expect(Math.abs(f.chat - chat0), 'the chat below holds still').toBeLessThanOrEqual(1)
  }
  expect(errors).toEqual([])
  if (!framesJudged()) return
  const gone = r.frames.find((f, i) => f.at > r.t0 && !f.ghost && r.frames.slice(i).every((x) => !x.ghost))!
  measured.top = { fadeFrames: at.length, goneMs: Math.round(gone.at - r.t0) }
  console.log('close motion, above the chat', JSON.stringify(measured.top))
})

test('the only card left: its list goes with it, and the card still fades whole in its place', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Nine', 1)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge on the only card: the list it was in goes too, and the card still fades in its place')
  const { r } = await denseSample('the only card left', async (n) => {
    if (n) await fresh(request, `Nine${n}`, 1)
    const [only] = await cardIds(page, 1)
    const ack = page.locator(CARD(only!)).getByTestId('org-thread-ack')
    await ack.hover()
    await startFrames(page, [only!])
    await ack.click()
    return { r: await untilClosed(page, 300) }
  }, (x) => movingWindows(x.r, FADE_MS + 200))
  await video.hold(800)
  await video.stop('close-motion-only')
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  await expect(page.locator(PANE).getByTestId('org-threads-empty')).toBeVisible()
  // Still there, fading in its place, after the commit that took its list away.
  expectFadesInPlace(r)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  measured.onlyCard = { goneMs: Math.round(goneAt(r)) }
  console.log('close motion, the only card', JSON.stringify(measured.onlyCard))
})

test('the truth wins: a refusal brings the card back as it was, with the reason on the card; news brings it back with the news', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const [refused, answered] = await fresh(request, 'Ten', 3)
  // His Acknowledge of the first is refused a second after his press.
  await page.route(/\/api\/v1\/tasks\/[^/]+\/threads\/[^/?]+$/, async (route) => {
    if (route.request().method() !== 'PATCH' || !route.request().url().endsWith(refused!)) return route.continue()
    await new Promise((res) => setTimeout(res, 1_000))
    // A refusal the server means (4xx). A 5xx is sent again for about 15 s before the card comes back
    // (web/src/api/kept-writes.ts, since 2026-12-28), and three nightly tries waited 5 s for it.
    return route.fulfill({ status: 400, json: { error: { code: 'test', message: 'refused by the test' } } })
  })
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await cardIds(page, 3)
  await video.caption('An Acknowledge the server refuses a second in: the card comes back as it was, with the reason')
  const boxBefore = (await page.locator(CARD(refused!)).boundingBox())!
  const nextBoxBefore = (await page.locator(CARD(answered!)).boundingBox())!
  const ack = page.locator(CARD(refused!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [refused!])
  await ack.click()
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(1)
  await expect(page.locator(CARD(refused!))).toBeVisible({ timeout: 5_000 })
  const back = await stopFrames(page)
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(0)
  await expect(page.locator(CARD(refused!)).locator('.thread-leaving-fill')).toHaveCount(0)
  // The reason on the card itself, beside its Acknowledge (thread-write-failure.tsx), never a line above the list.
  await expect(page.locator(CARD(refused!)).getByTestId('org-thread-write-failed')).toHaveText('Not saved. Try again.')
  await expect(page.locator(PANE).getByTestId('org-threads-error')).toHaveCount(0)
  // In its place: the card below it as far from it as before.
  const boxAfter = (await page.locator(CARD(refused!)).boundingBox())!
  const nextBoxAfter = (await page.locator(CARD(answered!)).boundingBox())!
  expect(Math.abs((nextBoxAfter.y - boxAfter.y) - (nextBoxBefore.y - boxBefore.y)), 'back in its place').toBeLessThanOrEqual(1)
  // At its size, with the reason's line in its answer row: it may add that one line's height, read
  // from the line as drawn (its own height and its margins), never more.
  const line = await page.locator(CARD(refused!)).getByTestId('org-thread-write-failed').evaluate((el) => {
    const cs = getComputedStyle(el)
    return el.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0)
  })
  const grew = boxAfter.height - boxBefore.height
  console.log('close-motion refused card height', JSON.stringify({ before: boxBefore.height, after: boxAfter.height, line }))
  expect(grew, 'at its size, or taller by the reason').toBeGreaterThanOrEqual(-1)
  expect(grew, 'taller by at most the reason\'s one line').toBeLessThanOrEqual(line + 1)
  const backAt = back.frames.find((f) => since(back, f) > 0 && f.cards[refused!] !== null && f.ghosts.length === 0)
  expect(backAt, 'back, no copy beside it, in one frame').toBeTruthy()
  // No frame drew both the card back and its grey copy.
  expect(back.frames.some((f) => f.cards[refused!] !== null && f.ghosts.length > 0 && since(back, f) > 0)).toBe(false)
  await video.hold(1_000)

  await video.caption('A Follow up answered: the card comes back with the answer')
  const words = `Is the water clear ${STAMP}?`
  const box = page.locator(CARD(answered!)).getByTestId('org-thread-follow-input')
  await box.scrollIntoViewIfNeeded()
  await box.fill(words)
  await startFrames(page, [answered!])
  await watchBack(page, CARD(answered!))
  const t0 = Date.now()
  await box.press('Enter')
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(1)
  await expect.poll(async () => ((await (await request.get(threadsUrl())).json()).threads as Array<{ id: string; messages: Array<{ text: string }> }>).find((t) => t.id === answered)?.messages.some((m) => m.text.includes('water clear')), { timeout: 30_000 }).toBe(true)
  await call(request, 'patch', `${threadsUrl()}/${answered}`, { reply: `The water is clear ${STAMP}: tested this morning.`, state: 'answered' }, ids.sid)
  await expect(page.locator(CARD(answered!)).getByTestId('org-thread-reply')).toContainText('The water is clear', { timeout: 15_000 })
  const news = await stopFrames(page)
  const newsMs = Date.now() - t0
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/frames-truth-news-${test.info().project.name}.json`, JSON.stringify(news))
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(0)
  // Read off the page's commits, not its frames: Linux WebKit draws a frame in 400 ms and more here.
  const came = await backOf(page)
  expect(came.backAt, 'back with the news').not.toBeNull()
  console.log('close motion, truth in the hold', JSON.stringify({ refusedBackMs: Math.round(since(back, backAt!)), newsBackMs: Math.round(came.backAt!), newsWallMs: newsMs, greyUntilMs: came.greyGoneAt === null ? null : Math.round(came.greyGoneAt), frames: news.frames.length }))
  expect(came.greySeen, 'it went as a copy first').toBe(true)
  // The copy was gone by the time the card came back: never both drawn.
  expect(came.greyGoneAt, 'the copy gone').not.toBeNull()
  expect(came.greyGoneAt!).toBeLessThanOrEqual(came.backAt!)
  expect(came.greyAtBack, 'never both drawn').toBe(false)
  await video.hold(1_000)
  await video.stop('close-motion-truth')
  expect(errors).toEqual([])
})

/** A still of the pane, at most 1280 wide, cropped to it. */
const STILLS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/ackhold/stills`
async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await page.locator(PANE).screenshot({ path: `${STILLS}/${test.info().project.name}-${name}.png` })
}

test('stills of one close: mid fade, after', async ({ page, request }) => {
  await fresh(request, 'Still', 4)
  await openPane(page, ON, 'full')
  const [, target] = await cardIds(page, 4)
  await still(page, 'list-0-before')
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  await ack.click()
  const copy = page.locator(`${PANE} [data-testid="thread-leaving"]`)
  await expect(copy).toHaveCount(1)
  await page.mouse.move(4, 450)
  // Mid fade, held still for the picture: the copy's own animations stopped at that time, then played on.
  const frozen = await freezeMidFade(copy)
  await still(page, 'list-2-mid-fade')
  await frozen.play()
  await untilGone(page)
  await afterRest(page, 30)
  await still(page, 'list-3-after')
})

/**
 * Two stills of the cards below compared pixel for pixel, and a device pixel up and down (what a shift
 * of the cards would look like). In Chromium no pixel may be more than one level apart, and at most
 * RASTER_NOISE one level apart. The bound is chosen between what each fault measured on this card
 * (2026-12-05): the cards below moved by a device pixel differ on about 14,000 pixels; put on a layer
 * of their own, on 122, up to 40 levels apart; drawn the same, on 0, or on 2 one level apart (a part
 * of the page drawn again rounds the corners of a button a level apart, 3 runs of 7). Linux WebKit
 * draws a line of words on a layer with its own smoothing (0.16 percent of the pixels, one bold title
 * line), so there nothing moved, which a shift by a device pixel would show.
 */
const RASTER_NOISE = 20
async function drawnSame(name: string, a0: Buffer, b0: Buffer, region: object): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/${test.info().project.name}-${name}-a.png`, a0)
  fs.writeFileSync(`${STILLS}/${test.info().project.name}-${name}-b.png`, b0)
  const sharp = (await import('sharp')).default
  const [a, b] = await Promise.all([a0, b0].map((x) => sharp(x).raw().toBuffer({ resolveWithObject: true })))
  let differ = 0
  let apart = 0
  for (let i = 0; i < a!.data.length; i += a!.info.channels) {
    const d = Math.max(Math.abs(a!.data[i]! - b!.data[i]!), Math.abs(a!.data[i + 1]! - b!.data[i + 1]!), Math.abs(a!.data[i + 2]! - b!.data[i + 2]!))
    if (d) differ++
    if (d > 1) apart++
  }
  const shifted = (dy: number) => { let n = 0; const w = a!.info.width * a!.info.channels; for (let i = w; i < a!.data.length - w; i += a!.info.channels) { const j = i + dy * w; if (a!.data[i] !== b!.data[j] || a!.data[i + 1] !== b!.data[j + 1] || a!.data[i + 2] !== b!.data[j + 2]) n++ } return n }
  const px = a!.info.width * a!.info.height
  console.log(`close motion, ${name}`, JSON.stringify({ engine: test.info().project.name, px, differ, apart, shiftedUp: shifted(-1), shiftedDown: shifted(1), region }))
  if (test.info().project.name === 'chromium') {
    expect(apart, `${name}: the cards below drawn the same, no pixel more than a level apart`).toBe(0)
    expect(differ, `${name}: the cards below drawn the same, pixel for pixel but a level of raster noise`).toBeLessThanOrEqual(RASTER_NOISE)
  } else {
    expect(differ / px, `${name}: nothing below moved`).toBeLessThan(0.005)
    expect(differ * 10, `${name}: far from a shift by a pixel`).toBeLessThan(Math.min(shifted(-1), shifted(1)))
  }
}

test('a card with a part of a pixel in its height: nothing below moves at the click or as it leaves the flow', async ({ page, request }) => {
  await fresh(request, 'Flip', 4)
  await openPane(page, ON, 'full')
  const [, target] = await cardIds(page, 4)
  // Its height with a part of a pixel, on the card and on its copy (the copy carries data-leaving-id).
  const h0 = (await page.locator(CARD(target!)).boundingBox())!.height
  await page.addStyleTag({ content: `[data-thread-id="${target}"], [data-leaving-id="${target}"] { box-sizing: border-box; height: ${Math.floor(h0) + 0.4}px; }` })
  await framesDrawn(page, 2)
  const h = (await page.locator(CARD(target!)).boundingBox())!.height
  expect(h % 1, `a height with a part of a pixel: ${h}`).toBeGreaterThan(0.1)
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  const box = (await page.locator(CARD(target!)).boundingBox())!
  const pane = (await page.locator(PANE).boundingBox())!
  const below = { x: pane.x, y: box.y + box.height, width: pane.width, height: Math.min(pane.y + pane.height, 900) - (box.y + box.height) }
  // Every picture is of the pane drawn whole again (on a layer of its own and back). Chromium draws again only what
  // changed, and a curve drawn in part comes out up to 4 levels of 255 apart from the same curve drawn whole
  // (2026-12-24: the same 19 pixels of the icons in about half of the runs, every card at the same place).
  const drawnWhole = async () => {
    for (const layer of ['opacity', '']) {
      await page.locator(PANE).evaluate((el, v) => { (el as HTMLElement).style.willChange = v }, layer)
      await framesDrawn(page, 2)
    }
    return page.screenshot({ clip: below })
  }
  await framesDrawn(page, 2)
  // Before his click, and once its copy left the flow: nothing of the cards below changed.
  const beforeClick = await drawnWhole()
  // The copy's clocks move only when the test moves them (thread-close-motion-clocks.ts): no frame
  // of a loaded host carries it past a moment the test reads (2026-12-05, Linux WebKit at load 20).
  await holdCopyClocks(page, PANE)
  await ack.click()
  const copy = page.locator(`${PANE} [data-testid="thread-leaving"]`)
  await expect(copy).toHaveCount(1)
  expect(await copiesHeld(page), 'its clocks held from the start').toBe(1)
  expect((await copy.boundingBox())!.height, 'its exact height').toBeCloseTo(h, 2)
  // At his click, its clocks held at their start (still in the flow): nothing below changed yet.
  await framesDrawn(page, 2)
  const atClick = await drawnWhole()
  await drawnSame('click', beforeClick, atClick, below)
  // The fade starts at once (no hold since 2026-12-07), so it leaves the flow at once too: its clock
  // to do so (FLIP_AHEAD_MS before the fade, at least 0) ends now, every other clock held at its start.
  // Only that clock moves (leaveFlowNow, which finds it among the held ones: a clock of no length
  // stopped at its end is no longer listed by the page), every other clock stopped in that frame.
  // Releasing them all instead left that clock stopped, so the copy left the flow only at its fade's
  // end, its rows gliding on a layer (2026-12-08: 57 pixels of their icons more than a level apart; on
  // the base, whose test moved that one clock, none).
  await leaveFlowNow(copy)
  expect(FADE_AT_MS - FLIP_AHEAD_MS, 'it leaves the flow at once').toBeLessThanOrEqual(0)
  await framesDrawn(page, 2)
  // Out of the flow, its part of a pixel kept in it: the cards below moved by whole pixels, if at all.
  const keeper = page.locator(`${PANE} [data-testid="thread-leaving-keeper"]`)
  await expect(keeper).toHaveCount(1)
  const after = await drawnWhole()
  await drawnSame('flip', atClick, after, below)
  await releaseCopyClocks(page)
  await untilGone(page)
  await expect(keeper).toHaveCount(0)
})

test('a card folded to one line: the fold plays nothing; when its thread closes, the line fades as a card does, then goes', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Fold', 4)
  await openPane(page, ON, 'full')
  const [, target, next] = await cardIds(page, 4)
  const card = page.locator(CARD(target!))
  await card.hover()
  // His x folds the card to its line (thread-fold.tsx): the thread stays as it is, so nothing leaves.
  await card.getByTestId('org-thread-close').click()
  await expect(card.getByTestId('org-thread-folded')).toBeVisible()
  await afterRest(page, 6)
  const copy = page.locator(`${PANE} [data-testid="thread-leaving"]`)
  await expect(copy, 'a fold is no leave').toHaveCount(0)
  // The line has no Acknowledge of its own: its thread closes elsewhere (the agent, another of his views).
  await page.mouse.move(4, 450)
  await startFrames(page, [target!, next!])
  await page.evaluate(() => { (window as unknown as { __cm: Rec }).__cm.t0 = performance.now() })
  await call(request, 'patch', `${threadsUrl()}/${target}`, { close: 'acked' })
  await expect(copy).toHaveCount(1, { timeout: 15_000 })
  expect(await copy.evaluate((el) => el.classList.contains('org-thread-folded')), 'the copy is the folded line').toBe(true)
  const r = await untilClosed(page)
  expectFadesInPlace(r)
  // The card below stands still while the line fades, then takes the line's place.
  const held = r.frames.filter((f) => f.ghosts.length > 0 && f.ghosts[0]!.opacity > 0.15)
  expect(held.length).toBeGreaterThan(0)
  const at0 = held[0]!.cards[next!]!
  for (const f of held) expect(Math.abs(f.cards[next!]! - at0), `the card below, the line at ${f.ghosts[0]!.opacity.toFixed(2)}`).toBeLessThanOrEqual(1)
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(r.frames.at(-1)!.cards[next!]!).toBeLessThan(at0 - 10)
  expect(errors).toEqual([])
})
