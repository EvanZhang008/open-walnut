/**
 * A thread card that leaves the list fades as a grey box, then the cards below glide up
 * (experiment threads_close_motion: web/src/components/org/close-motion.ts, leave-motion.ts), as
 * the prototype the user picked measured it, frame by frame in the page:
 *  1. His Acknowledge: a clearly grey box by 80 ms, fading out steadily, the cards below moving only
 *     once it is at 0.15 opacity and never more than about 20 px a frame, all gone by about 0.6 s;
 *     the card above and the scroll never move.
 *  2. A close from the server above the card under his pointer: that card stays still, the faded
 *     card keeps its room until the pointer leaves the list, then the list closes up.
 *  3. Two closes in a row (the second pressed on its moving button): both play, both go.
 *  4. A close by keyboard: the focus is on a control in view in the list at every frame.
 *  5. The last card at the end of a scrolled list: the scroll and the cards above stay.
 *  6. Reduce Motion: the card only fades where it is; nothing slides.
 *  7. The switch off: the card is gone in the frame of his action, as before.
 * A task with Threads on, its Threads pane beside its chat (the flat list), Threads leave at once on.
 * Each is judged only on frames dense enough to show it (denseSample): a sparse sample is taken again
 * on fresh cards, and the test fails as "could not measure" when no try is dense. On the built page
 * he runs: through its own config, thread-close-motion.config.ts.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { pinPageFlags } from './page-flags'
import { OUT, STAMP, call, denseSample, frameControl, framesJudged, goneAt, greyAt80, longestFrame, maxMove, peakStep, scrollJump, since, stopFrames, tabKey, threadsOf, watchFrames, type Rec } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = ['threads_one_card', 'threads_leave_at_once']
const ON = [...FLAGS, 'threads_close_motion']
const ids = { task: '', sid: '' }
const made: string[] = []
const measured: Record<string, unknown> = {}

// Each test makes its own cards (fresh), so one that fails never skips the rest.
test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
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

test('his Acknowledge: a grey box by 80 ms that fades out, then the cards below glide up; nothing above moves', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'One', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge on the second card: it turns grey, fades, then the cards below glide up')
  const { r, above, below, from } = await denseSample('his Acknowledge', async (n) => {
    if (n) await fresh(request, `One${n}`, 4)
    const [above, target, below] = await cardIds(page, 4)
    const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
    await ack.scrollIntoViewIfNeeded()
    await ack.hover()
    await startFrames(page, [above!, target!, below!])
    const from = await page.locator(CARD(target!)).boundingBox()
    await ack.click()
    await page.waitForTimeout(1_100)
    return { r: await stopFrames(page), above: above!, below: below!, from: from! }
  }, (x) => [[x.r, 700]])
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/frames-ack.json`, JSON.stringify(r))
  await video.hold(800)
  await video.stop('close-motion-ack')
  // At the end, judged everywhere: it took the place of the card that left; the card above and the scroll never moved.
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(Math.abs(r.frames.at(-1)!.cards[below]! - from.y)).toBeLessThanOrEqual(1.5)
  expect(maxMove(r, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  // A clearly grey box by 80 ms, its words at a third under the grey.
  // Read as the box stands at 80 ms (a frame a busy page drew late is never read at its later opacity).
  const read = greyAt80(r)
  expect(read, 'the card on its way out by 80 ms').toBeTruthy()
  const { frame: grey, ghost: g, painted } = read!
  expect(g.fill, 'the grey layer at full by 80 ms').toBeGreaterThanOrEqual(0.95)
  for (const c of painted) expect(255 - c, `painted ${painted.map(Math.round).join(', ')}: at least 15 below white on each channel`).toBeGreaterThanOrEqual(15)
  // It fades steadily after that, never standing still.
  const fading = r.frames.filter((f) => f.ghosts.length && since(r, f) > 100 && since(r, f) < 290).map((f) => f.ghosts[0]!.opacity)
  expect(fading.length).toBeGreaterThanOrEqual(2)
  // Lower at every frame drawn (a frame is at least 8 ms after the one before: 0.035 of the fade).
  for (let i = 1; i < fading.length; i++) expect(fading[i]!).toBeLessThan(fading[i - 1]! - 0.01)
  // The card below moves only once the box is faint, and never more than about 20 px a frame.
  const early = r.frames.filter((f) => f.ghosts.length && f.ghosts[0]!.opacity > 0.15)
  const start = r.frames[0]!.cards[below]!
  for (const f of early) expect(Math.abs((f.cards[below] ?? start) - start), `the card below at ${Math.round(since(r, f))} ms, box at ${f.ghosts[0]!.opacity.toFixed(2)}`).toBeLessThanOrEqual(2)
  const step = peakStep(r, below)
  expect(step).toBeLessThanOrEqual(21)
  const gone = goneAt(r, below)
  expect(gone, 'gone and at rest by about 0.6 s').toBeLessThan(700)
  measured.ack = { longestFrameMs: Math.round(longestFrame(r)), greyAtMs: Math.round(since(r, grey)), greyFill: g.fill, painted: painted.map(Math.round), peakStepPx: +step.toFixed(1), goneMs: Math.round(gone), aboveMovedPx: maxMove(r, above), scrollJumpPx: scrollJump(r), frames: r.frames.length }
  console.log('close motion, his Acknowledge', JSON.stringify(measured.ack))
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
    await page.waitForTimeout(900)
    const held = await stopFrames(page)
    const was = (await page.locator(CARD(reading!)).boundingBox())!
    await startFrames(page, [above!, reading!])
    await page.evaluate(() => { (window as unknown as { __cm: Rec }).__cm.t0 = performance.now() })
    await page.mouse.move(4, 450)
    await page.waitForTimeout(900)
    return { held, after: await stopFrames(page), above: above!, reading: reading!, was }
  }, (x) => [[x.held, 900], [x.after, 700]])
  await video.hold(800)
  await video.stop('close-motion-background')
  expect(maxMove(held, reading), 'the card under the pointer').toBeLessThanOrEqual(1)
  expect(maxMove(held, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(held)).toBeLessThanOrEqual(1)
  expect(held.frames.at(-1)!.ghosts.length, 'its room is kept while he reads below it').toBe(1)
  // The pointer left the list: the faded card gave its room back.
  expect(after.frames.at(-1)!.ghosts.length).toBe(0)
  expect(after.frames.at(-1)!.cards[reading]!).toBeLessThan(was.y - 50)
  expect(maxMove(after, above)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  expect(peakStep(after, reading)).toBeLessThanOrEqual(21)
  measured.background = { readingMovedPx: maxMove(held, reading), aboveMovedPx: maxMove(held, above), keptRoom: true, closedUpMs: Math.round(goneAt(after, reading)), peakStepPx: +peakStep(after, reading).toFixed(1) }
  console.log('close motion, a close from the server', JSON.stringify(measured.background))
})

test('two closes in a row both play, the second pressed on its moving button', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Three', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge twice in a row: the second card is pressed while it still glides')
  const { r, first, second, third } = await denseSample('two closes in a row', async (n) => {
    if (n) await fresh(request, `Three${n}`, 4)
    const [first, second, third] = await cardIds(page, 4)
    await startFrames(page, [first!, second!, third!])
    const ack1 = page.locator(CARD(first!)).getByTestId('org-thread-ack')
    await ack1.hover()
    await ack1.click()
    // The second card glides now: pressed where it is drawn in this frame, never waiting for it to rest.
    await expect.poll(async () => {
      const f = await page.evaluate(() => (window as unknown as { __cm: Rec }).__cm.frames.slice(-2))
      return f.length === 2 && Math.abs((f[1]!.cards as Record<string, number>)[Object.keys(f[1]!.cards)[1]!]! - (f[0]!.cards as Record<string, number>)[Object.keys(f[0]!.cards)[1]!]!) > 0.5
    }, { timeout: 5_000, intervals: [16] }).toBe(true)
    const box = (await page.locator(CARD(second!)).getByTestId('org-thread-ack').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(1_400)
    return { r: await stopFrames(page), first: first!, second: second!, third: third! }
  }, (x) => [[x.r, 1_100]])
  await video.hold(800)
  await video.stop('close-motion-two')
  const end = r.frames.at(-1)!
  expect(end.cards[first]).toBeNull()
  expect(end.cards[second]).toBeNull()
  expect(end.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  expect(r.frames.some((f) => f.ghosts.length === 2), 'both on their way out at once').toBe(true)
  expect(peakStep(r, third)).toBeLessThanOrEqual(21)
  measured.twoInARow = { bothAtOnce: true, peakStepPx: +peakStep(r, third).toFixed(1), scrollJumpPx: scrollJump(r) }
  console.log('close motion, two in a row', JSON.stringify(measured.twoInARow))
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
    await page.waitForTimeout(1_000)
    return { r: await stopFrames(page), above: above! }
  }, (x) => [[x.r, 900]])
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
    await page.waitForTimeout(1_000)
    return { r: await stopFrames(page), aboves }
  }, (x) => [[x.r, 700]])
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
  await page.waitForTimeout(300)
  expect(Math.round((await card.boundingBox())!.y - y0), 'moved by his scroll alone').toBe(120)
  expect(s0).toBeGreaterThan(0)
  measured.lastAtEnd = { aboveMovedPx: Math.max(...aboves.map((id) => maxMove(r, id))), scrollJumpPx: scrollJump(r), goneMs: Math.round(goneAt(r)) }
  console.log('close motion, last at the end', JSON.stringify(measured.lastAtEnd))
  await video.stop('close-motion-last')
  expect(errors).toEqual([])
})

/** Acknowledge on the second of four fresh cards, recorded: for the plainer checks (Reduce Motion, the switch off). */
async function ackSecond(page: Page, request: Parameters<typeof fresh>[0], label: string, n: number, waitMs: number) {
  if (n) await fresh(request, `${label}${n}`, 4)
  const [above, target, below] = await cardIds(page, 4)
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [above!, target!, below!])
  await ack.click()
  await page.waitForTimeout(waitMs)
  return { r: await stopFrames(page), above: above!, target: target!, below: below! }
}

test('Reduce Motion: the card only fades where it is and nothing slides', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Six', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'reduced')
  await video.caption('Reduce Motion: the card fades in place, then the list is set at once')
  const { r, above, below } = await denseSample('Reduce Motion', (n) => ackSecond(page, request, 'Six', n, 700), (x) => [[x.r, 300]])
  await video.hold(800)
  await video.stop('close-motion-reduced')
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(r.frames.every((f) => f.ghosts.every((g) => g.fill === null)), 'no grey box').toBe(true)
  expect(maxMove(r, above)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  expect(r.frames.some((f) => f.ghosts.length), 'it fades where it is').toBe(true)
  const tops = new Set(r.frames.map((f) => f.cards[below]).filter((x): x is number => typeof x === 'number').map((x) => Math.round(x)))
  expect(tops.size, 'the card below is where it was, then where it goes: never in between').toBeLessThanOrEqual(2)
  const gone = goneAt(r, below)
  expect(gone).toBeLessThan(250)
  measured.reduced = { belowPlaces: tops.size, goneMs: Math.round(gone) }
  console.log('close motion, Reduce Motion', JSON.stringify(measured.reduced))
})

test('the switch off: the card is gone in the frame of his action, as before', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Seven', 4)
  const video = await startProofVideo(page)
  await openPane(page, FLAGS, 'full')
  await video.caption('The switch off: the card is gone at once, as before')
  // Dense until the motion would have ended its fade: a copy, had there been one, is seen.
  const { r, target } = await denseSample('the switch off', (n) => ackSecond(page, request, 'Seven', n, 600), (x) => [[x.r, 400]])
  await video.hold(800)
  await video.stop('close-motion-off')
  expect(r.frames.at(-1)!.cards[target], 'gone').toBeNull()
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(errors).toEqual([])
  if (!framesJudged()) return
  expect(r.frames.every((f) => f.ghosts.length === 0), 'no card on its way out').toBe(true)
  const firstAfter = r.frames.find((f) => since(r, f) > 0)!
  expect(firstAfter.cards[target], 'gone in the first frame after the press').toBeNull()
  measured.off = { ghosts: 0, goneInFirstFrame: true, longestFrameMs: Math.round(longestFrame(r)) }
  console.log('close motion, switch off', JSON.stringify(measured.off))
})

interface TopFrame { at: number; ghost: { opacity: number; fill: number | null } | null; card: string | null }

test('the card above the chat fades as a grey box too, over the next thread', async ({ page, request }) => {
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
  await video.caption('Above the chat: Acknowledge on the card, it fades as a grey box over the next thread')
  const { r, first } = await denseSample('the card above the chat', async (n) => {
    if (n) await fresh(request, `Eight${n}`, 2)
    await expect(top).toBeVisible({ timeout: 15_000 })
    await expect(top.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    const first = await top.getAttribute('data-thread-id')
    const ack = top.getByTestId('org-thread-ack')
    await ack.hover()
    await page.evaluate(() => {
      const rec = { t0: 0, frames: [] as TopFrame[], stop: false }
      ;(window as unknown as { __top: typeof rec }).__top = rec
      // On the page's clock, as watchFrames reads it: macOS WebKit stamps an automated click on another.
      document.addEventListener('click', (e) => { const now = performance.now(); if (!rec.t0) rec.t0 = e.timeStamp > 0 && e.timeStamp <= now ? e.timeStamp : now }, true)
      const tick = (ts: number) => {
        if (rec.stop) return
        const topEl = document.querySelector('[data-testid="top-thread"]')
        const g = topEl?.querySelector<HTMLElement>('[data-testid="thread-leaving"]') ?? null
        const fill = g?.querySelector('.thread-leaving-fill') ?? null
        const live = topEl?.querySelector('[data-testid="org-thread"][data-thread-id]') as HTMLElement | null
        rec.frames.push({ at: ts, ghost: g ? { opacity: Number(getComputedStyle(g).opacity), fill: fill ? Number(getComputedStyle(fill).opacity) : null } : null, card: live?.dataset.threadId ?? null })
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await ack.click()
    await page.waitForTimeout(900)
    const r = await page.evaluate(() => { const x = (window as unknown as { __top: { stop: boolean; t0: number; frames: TopFrame[] } }).__top; x.stop = true; return x })
    return { r, first }
  }, (x) => [[x.r, 600]])
  await video.hold(800)
  await video.stop('close-motion-top')
  const end = r.frames.at(-1)!
  expect(end.ghost).toBeNull()
  expect(end.card, 'the next thread in its place').not.toBe(first)
  expect(end.card).not.toBeNull()
  expect(errors).toEqual([])
  if (!framesJudged()) return
  const grey = r.frames.find((f) => f.at - r.t0 >= 80 && f.ghost)
  expect(grey, 'its card on its way out by 80 ms').toBeTruthy()
  expect(grey!.ghost!.fill).toBeGreaterThanOrEqual(0.95)
  const gone = r.frames.find((f, i) => f.at > r.t0 && !f.ghost && r.frames.slice(i).every((x) => !x.ghost))!
  measured.top = { greyAtMs: Math.round(grey!.at - r.t0), goneMs: Math.round(gone.at - r.t0) }
  console.log('close motion, above the chat', JSON.stringify(measured.top))
})

test('the only card left: its list goes with it, and the card still fades whole', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Nine', 1)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  await video.caption('Acknowledge on the only card: the list it was in goes too, and the card still fades whole')
  const { r } = await denseSample('the only card left', async (n) => {
    if (n) await fresh(request, `Nine${n}`, 1)
    const [only] = await cardIds(page, 1)
    const ack = page.locator(CARD(only!)).getByTestId('org-thread-ack')
    await ack.hover()
    await startFrames(page, [only!])
    await ack.click()
    await page.waitForTimeout(900)
    return { r: await stopFrames(page) }
  }, (x) => [[x.r, 600]])
  await video.hold(800)
  await video.stop('close-motion-only')
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  await expect(page.locator(PANE).getByTestId('org-threads-empty')).toBeVisible()
  expect(errors).toEqual([])
  if (!framesJudged()) return
  // Still there, a grey box, after the commit that took its list away (the lists follow a frame later).
  const late = r.frames.filter((f) => since(r, f) > 120 && since(r, f) < 250)
  expect(late.length).toBeGreaterThan(0)
  for (const f of late) expect(f.ghosts.length, `at ${Math.round(since(r, f))} ms`).toBe(1)
  expect(Math.max(...late.map((f) => f.ghosts[0]!.fill ?? 0))).toBeGreaterThanOrEqual(0.95)
  measured.onlyCard = { goneMs: Math.round(goneAt(r)) }
  console.log('close motion, the only card', JSON.stringify(measured.onlyCard))
})
