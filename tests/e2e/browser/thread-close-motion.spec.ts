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
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/closemotion`
const FLAGS = ['threads_one_card', 'threads_leave_at_once']
const ON = [...FLAGS, 'threads_close_motion']
const ids = { task: '', sid: '' }
const made: string[] = []
const measured: Record<string, unknown> = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}
const threadsUrl = () => `/api/v1/tasks/${ids.task}/threads`

/** A thread from his message, answered with a short summary: a card with Acknowledge. */
async function answered(request: APIRequestContext, name: string): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', threadsUrl(), { text: `How is the ${name} doing ${STAMP}?` })
  await call(request, 'patch', `${threadsUrl()}/${thread.id}`, { title: `The ${name} ${STAMP}`, reply: `The ${name} is checked: all fine, nothing else needed. It was looked at twice this week.`, state: 'answered' }, ids.sid)
  return thread.id
}
/** Every open thread of the task closed, so each check starts from its own cards only. */
async function closeAll(request: APIRequestContext): Promise<void> {
  const file = await (await request.get(threadsUrl())).json() as { threads: Array<{ id: string; closed?: unknown }> }
  for (const t of file.threads) if (!t.closed) await call(request, 'patch', `${threadsUrl()}/${t.id}`, { close: 'acked' })
}
async function fresh(request: APIRequestContext, label: string, n: number): Promise<void> {
  await closeAll(request)
  for (let i = 0; i < n; i++) await answered(request, `${label} ${['fence', 'lamp', 'roof', 'gate', 'shed', 'well', 'barn', 'path'][i]}`)
}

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

/** The cards of the open list, top to bottom. */
async function cardIds(page: Page, n: number): Promise<string[]> {
  const list = page.locator(`${PANE} [data-testid="org-thread-list"][data-show="open"] > [data-testid="org-thread"]`)
  await expect(list).toHaveCount(n, { timeout: 30_000 })
  return list.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
}

interface Ghost { id: string | null; top: number; opacity: number; fill: number | null; color: number[] | null }
interface Frame { at: number; cards: Record<string, number | null>; ghosts: Ghost[]; scrollTop: number; active: { inPane: boolean; visible: boolean; testid: string | null; tag: string } | null }
interface Rec { t0: number; frames: Frame[] }

/** Page side: every frame, where each card is, the card on its way out, the scroll and the focus. */
async function startFrames(page: Page, cards: string[]): Promise<void> {
  await page.evaluate((list) => {
    const pane = document.querySelector('.session-threads-pane')!
    const root = pane.querySelector('[data-testid="org-threads"]') as HTMLElement
    let box: HTMLElement | null = root.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const rec = { t0: 0, frames: [] as unknown[], stop: false }
    ;(window as unknown as { __cm: typeof rec }).__cm = rec
    const start = (e: Event) => {
      if (rec.t0 || (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Enter')) return
      rec.t0 = e.timeStamp
    }
    document.addEventListener('click', start, true)
    document.addEventListener('keydown', start, true)
    const rgb = (s: string): number[] | null => {
      const m = s.match(/rgba?\(([^)]+)\)/)
      if (m) return m[1]!.split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number)
      const c = s.match(/color\(srgb ([^)]+)\)/)
      return c ? c[1]!.trim().split(/\s+/).slice(0, 3).map((x) => Number(x) * 255) : null
    }
    // Each frame is read at its own time (the rAF stamp: the time the frame's animations show), so a
    // frame the page's own render held back reads as the moment it stands for.
    const tick = (ts: number) => {
      if (rec.stop) return
      const at: Record<string, number | null> = {}
      for (const id of list) {
        const el = pane.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
        at[id] = el && el.getClientRects().length ? el.getBoundingClientRect().top : null
      }
      const ghosts = Array.from(pane.querySelectorAll<HTMLElement>('[data-testid="thread-leaving"]')).map((g) => {
        const fill = g.querySelector('.thread-leaving-fill')
        return {
          id: g.dataset.leavingId ?? g.querySelector('[data-leaving-id]')?.getAttribute('data-leaving-id') ?? null,
          top: g.getBoundingClientRect().top, opacity: Number(getComputedStyle(g).opacity),
          fill: fill ? Number(getComputedStyle(fill).opacity) : null, color: fill ? rgb(getComputedStyle(fill).backgroundColor) : null,
        }
      })
      const a = document.activeElement as HTMLElement | null
      const br = box!.getBoundingClientRect()
      const ar = a && a !== document.body ? a.getBoundingClientRect() : null
      rec.frames.push({
        at: ts, cards: at, ghosts, scrollTop: box!.scrollTop,
        active: a && ar ? { tag: a.tagName, testid: a.dataset.testid ?? null, inPane: pane.contains(a), visible: ar.height > 0 && ar.top >= Math.max(br.top, 0) && ar.bottom <= Math.min(br.bottom, window.innerHeight) } : null,
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, cards)
}
async function stopFrames(page: Page): Promise<Rec> {
  return page.evaluate(() => {
    const r = (window as unknown as { __cm: Rec & { stop: boolean } }).__cm
    r.stop = true
    return { t0: r.t0, frames: r.frames }
  })
}
async function scrollBox(page: Page, to: 'end' | number): Promise<number> {
  return page.evaluate((where) => {
    const root = document.querySelector('.session-threads-pane [data-testid="org-threads"]') as HTMLElement
    let box: HTMLElement | null = root.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    box!.scrollTop = where === 'end' ? box!.scrollHeight : where
    return box!.scrollTop
  }, to)
}

const since = (r: Rec, f: Frame) => f.at - r.t0
const maxMove = (r: Rec, id: string) => {
  const tops = r.frames.map((f) => f.cards[id]).filter((x): x is number => typeof x === 'number')
  return tops.length ? Math.max(...tops.map((t) => Math.abs(t - tops[0]!))) : 0
}
/** The longest wait between two frames from the action on (the page's own work), in ms. */
const longestFrame = (r: Rec) => Math.max(0, ...r.frames.slice(1).map((f, i) => (f.at >= r.t0 ? f.at - r.frames[i]!.at : 0)))
const scrollJump = (r: Rec) => Math.max(...r.frames.map((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop)))
/** The most a card moved in one frame, at 60 frames a second (a slow frame counts by its length). */
function peakStep(r: Rec, id: string): number {
  let peak = 0
  for (let i = 1; i < r.frames.length; i++) {
    const a = r.frames[i - 1]!, b = r.frames[i]!
    const ta = a.cards[id], tb = b.cards[id]
    if (typeof ta !== 'number' || typeof tb !== 'number' || b.at <= a.at) continue
    peak = Math.max(peak, Math.abs(tb - ta) / Math.max(1, (b.at - a.at) / (1000 / 60)))
  }
  return peak
}
/** When the close was over: no copy left and the card below at rest. */
function goneAt(r: Rec, below?: string): number {
  const end = r.frames.at(-1)!
  const rest = below ? end.cards[below] : null
  const i = r.frames.findIndex((f, k) => k > 0 && f.ghosts.length === 0 && (rest == null || Math.abs((f.cards[below!] ?? NaN) - rest) < 0.5)
    && r.frames.slice(k).every((g) => g.ghosts.length === 0))
  return i < 0 ? Infinity : since(r, r.frames[i]!)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Yard ${STAMP}`, project: `Close ${STAMP}`, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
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
  const [above, target, below] = await cardIds(page, 4)
  await video.caption('Acknowledge on the second card: it turns grey, fades, then the cards below glide up')
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.scrollIntoViewIfNeeded()
  await ack.hover()
  await startFrames(page, [above!, target!, below!])
  const from = await page.locator(CARD(target!)).boundingBox()
  await ack.click()
  await page.waitForTimeout(1_100)
  const r = await stopFrames(page)
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/frames-ack.json`, JSON.stringify(r))
  await video.hold(800)
  // A clearly grey box by 80 ms, its words at a third under the grey.
  const grey = r.frames.find((f) => since(r, f) >= 80 && f.ghosts.length)!
  expect(grey, 'the card on its way out by 80 ms').toBeTruthy()
  const g = grey.ghosts[0]!
  expect(g.fill, 'the grey layer at full by 80 ms').toBeGreaterThanOrEqual(0.95)
  const painted = g.color!.map((c) => 255 - g.opacity * g.fill! * (255 - c))
  for (const c of painted) expect(255 - c, `painted ${painted.map(Math.round).join(', ')}: at least 15 below white on each channel`).toBeGreaterThanOrEqual(15)
  // It fades steadily after that, never standing still.
  const fading = r.frames.filter((f) => f.ghosts.length && since(r, f) > 100 && since(r, f) < 290).map((f) => f.ghosts[0]!.opacity)
  expect(fading.length).toBeGreaterThanOrEqual(2)
  // Lower at every frame drawn (a frame is at least 8 ms after the one before: 0.035 of the fade).
  for (let i = 1; i < fading.length; i++) expect(fading[i]!).toBeLessThan(fading[i - 1]! - 0.01)
  // The card below moves only once the box is faint, and never more than about 20 px a frame.
  const early = r.frames.filter((f) => f.ghosts.length && f.ghosts[0]!.opacity > 0.15)
  const start = r.frames[0]!.cards[below!]!
  for (const f of early) expect(Math.abs((f.cards[below!] ?? start) - start), `the card below at ${Math.round(since(r, f))} ms, box at ${f.ghosts[0]!.opacity.toFixed(2)}`).toBeLessThanOrEqual(2)
  const step = peakStep(r, below!)
  expect(step).toBeLessThanOrEqual(21)
  // It took the place of the card that left; the card above and the scroll never moved.
  expect(Math.abs(r.frames.at(-1)!.cards[below!]! - from!.y)).toBeLessThanOrEqual(1.5)
  expect(maxMove(r, above!)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  const gone = goneAt(r, below)
  expect(gone, 'gone and at rest by about 0.6 s').toBeLessThan(700)
  measured.ack = { longestFrameMs: Math.round(longestFrame(r)), greyAtMs: Math.round(since(r, grey)), greyFill: g.fill, painted: painted.map(Math.round), peakStepPx: +step.toFixed(1), goneMs: Math.round(gone), aboveMovedPx: maxMove(r, above!), scrollJumpPx: scrollJump(r), frames: r.frames.length }
  console.log('close motion, his Acknowledge', JSON.stringify(measured.ack))
  await video.stop('close-motion-ack')
  expect(errors).toEqual([])
})

test('a close from the server above the card under his pointer keeps that card still until he leaves', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Two', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  const [above, target, reading] = await cardIds(page, 4)
  await video.caption('The agent closes the second card while the pointer rests on the third: the third stays still')
  const title = page.locator(CARD(reading!)).getByTestId('org-thread-title')
  await title.scrollIntoViewIfNeeded()
  await title.hover()
  await startFrames(page, [above!, target!, reading!])
  await call(request, 'patch', `${threadsUrl()}/${target}`, { close: 'acked' })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cm: Rec }).__cm.frames.some((f) => f.ghosts.length > 0)), { timeout: 15_000 }).toBe(true)
  await page.waitForTimeout(900)
  const held = await stopFrames(page)
  expect(maxMove(held, reading!), 'the card under the pointer').toBeLessThanOrEqual(1)
  expect(maxMove(held, above!)).toBeLessThanOrEqual(1)
  expect(scrollJump(held)).toBeLessThanOrEqual(1)
  expect(held.frames.at(-1)!.ghosts.length, 'its room is kept while he reads below it').toBe(1)
  await video.caption('The pointer leaves the list: the faded card gives its room back')
  const was = await page.locator(CARD(reading!)).boundingBox()
  await startFrames(page, [above!, reading!])
  await page.evaluate(() => { (window as unknown as { __cm: Rec }).__cm.t0 = performance.now() })
  await page.mouse.move(4, 450)
  await page.waitForTimeout(900)
  const after = await stopFrames(page)
  await video.hold(800)
  expect(after.frames.at(-1)!.ghosts.length).toBe(0)
  expect(after.frames.at(-1)!.cards[reading!]!).toBeLessThan(was!.y - 50)
  expect(maxMove(after, above!)).toBeLessThanOrEqual(1)
  expect(peakStep(after, reading!)).toBeLessThanOrEqual(21)
  measured.background = { readingMovedPx: maxMove(held, reading!), aboveMovedPx: maxMove(held, above!), keptRoom: true, closedUpMs: Math.round(goneAt(after, reading)), peakStepPx: +peakStep(after, reading!).toFixed(1) }
  console.log('close motion, a close from the server', JSON.stringify(measured.background))
  await video.stop('close-motion-background')
  expect(errors).toEqual([])
})

test('two closes in a row both play, the second pressed on its moving button', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Three', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  const [first, second, third] = await cardIds(page, 4)
  await video.caption('Acknowledge twice in a row: the second card is pressed while it still glides')
  await startFrames(page, [first!, second!, third!])
  const ack1 = page.locator(CARD(first!)).getByTestId('org-thread-ack')
  await ack1.hover()
  await ack1.click()
  // The second card glides now: pressed where it is drawn in this frame, never waiting for it to rest.
  await expect.poll(async () => {
    const r = await page.evaluate(() => (window as unknown as { __cm: Rec }).__cm.frames.slice(-2))
    return r.length === 2 && Math.abs((r[1]!.cards as Record<string, number>)[Object.keys(r[1]!.cards)[1]!]! - (r[0]!.cards as Record<string, number>)[Object.keys(r[0]!.cards)[1]!]!) > 0.5
  }, { timeout: 5_000, intervals: [16] }).toBe(true)
  const box = (await page.locator(CARD(second!)).getByTestId('org-thread-ack').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(1_400)
  const r = await stopFrames(page)
  await video.hold(800)
  expect(r.frames.some((f) => f.ghosts.length === 2), 'both on their way out at once').toBe(true)
  const end = r.frames.at(-1)!
  expect(end.cards[first!]).toBeNull()
  expect(end.cards[second!]).toBeNull()
  expect(end.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(peakStep(r, third!)).toBeLessThanOrEqual(21)
  measured.twoInARow = { bothAtOnce: true, peakStepPx: +peakStep(r, third!).toFixed(1), scrollJumpPx: scrollJump(r) }
  console.log('close motion, two in a row', JSON.stringify(measured.twoInARow))
  await video.stop('close-motion-two')
  expect(errors).toEqual([])
})

test('a close by keyboard leaves the focus on a control in view, at every frame', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Four', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  const [above, target, below] = await cardIds(page, 4)
  await video.caption('Acknowledge from the keyboard: the focus goes to the next card in view')
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.scrollIntoViewIfNeeded()
  await ack.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(ack).toBeFocused()
  await startFrames(page, [above!, target!, below!])
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1_000)
  const r = await stopFrames(page)
  await video.hold(800)
  const after = r.frames.filter((f) => since(r, f) > 20)
  expect(after.length).toBeGreaterThan(20)
  for (const f of after) {
    expect(f.active, `focus at ${Math.round(since(r, f))} ms`).not.toBeNull()
    expect(f.active!.inPane && f.active!.visible, `focus on ${f.active!.tag} ${f.active!.testid} at ${Math.round(since(r, f))} ms: in the list and in view`).toBe(true)
  }
  expect(maxMove(r, above!)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(after.at(-1)!.active!.testid, 'on the head of the card that took its place').toBe('org-thread-head')
  measured.keyboard = { focusOn: after.at(-1)!.active, frames: after.length }
  console.log('close motion, by keyboard', JSON.stringify(measured.keyboard))
  await video.stop('close-motion-keyboard')
  expect(errors).toEqual([])
})

test('the last card at the end of a scrolled list: the scroll and the cards above stay', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Five', 8)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  const list = await cardIds(page, 8)
  const top = await scrollBox(page, 'end')
  expect(top, 'the list scrolls').toBeGreaterThan(50)
  const last = list.at(-1)!
  const aboves = list.slice(-3, -1)
  await video.caption('At the end of the list, Acknowledge on the last card: nothing above jumps')
  const ack = page.locator(CARD(last)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [...aboves, last])
  await ack.click()
  await page.waitForTimeout(1_000)
  const r = await stopFrames(page)
  await video.hold(800)
  for (const id of aboves) expect(maxMove(r, id), id).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  // The room kept at the bottom goes only with his own scroll: the cards move by his scroll alone.
  const card = page.locator(CARD(aboves.at(-1)!))
  const y0 = (await card.boundingBox())!.y
  const s0 = await page.evaluate(() => (window as unknown as { __cm: Rec }).__cm.frames.at(-1)!.scrollTop)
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

test('Reduce Motion: the card only fades where it is and nothing slides', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Six', 4)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'reduced')
  const [above, target, below] = await cardIds(page, 4)
  await video.caption('Reduce Motion: the card fades in place, then the list is set at once')
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [above!, target!, below!])
  await ack.click()
  await page.waitForTimeout(700)
  const r = await stopFrames(page)
  await video.hold(800)
  expect(r.frames.some((f) => f.ghosts.length), 'it fades where it is').toBe(true)
  expect(r.frames.every((f) => f.ghosts.every((g) => g.fill === null)), 'no grey box').toBe(true)
  const tops = new Set(r.frames.map((f) => f.cards[below!]).filter((x): x is number => typeof x === 'number').map((x) => Math.round(x)))
  expect(tops.size, 'the card below is where it was, then where it goes: never in between').toBeLessThanOrEqual(2)
  expect(maxMove(r, above!)).toBeLessThanOrEqual(1)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  const gone = goneAt(r, below)
  expect(gone).toBeLessThan(250)
  measured.reduced = { belowPlaces: tops.size, goneMs: Math.round(gone) }
  console.log('close motion, Reduce Motion', JSON.stringify(measured.reduced))
  await video.stop('close-motion-reduced')
  expect(errors).toEqual([])
})

test('the switch off: the card is gone in the frame of his action, as before', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Seven', 4)
  const video = await startProofVideo(page)
  await openPane(page, FLAGS, 'full')
  const [above, target, below] = await cardIds(page, 4)
  await video.caption('The switch off: the card is gone at once, as before')
  const ack = page.locator(CARD(target!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [above!, target!, below!])
  await ack.click()
  await page.waitForTimeout(600)
  const r = await stopFrames(page)
  await video.hold(800)
  expect(r.frames.every((f) => f.ghosts.length === 0), 'no card on its way out').toBe(true)
  const firstAfter = r.frames.find((f) => since(r, f) > 0)!
  expect(firstAfter.cards[target!], 'gone in the first frame after the press').toBeNull()
  measured.off = { ghosts: 0, goneInFirstFrame: true, longestFrameMs: Math.round(longestFrame(r)) }
  console.log('close motion, switch off', JSON.stringify(measured.off))
  await video.stop('close-motion-off')
  expect(errors).toEqual([])
})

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
  await expect(top).toBeVisible({ timeout: 15_000 })
  const first = await top.getAttribute('data-thread-id')
  await video.caption('Above the chat: Acknowledge on the card, it fades as a grey box over the next thread')
  const ack = top.getByTestId('org-thread-ack')
  await ack.hover()
  await page.evaluate(() => {
    const rec = { t0: 0, frames: [] as Array<{ at: number; ghost: { opacity: number; fill: number | null } | null; card: string | null }>, stop: false }
    ;(window as unknown as { __top: typeof rec }).__top = rec
    document.addEventListener('click', (e) => { if (!rec.t0) rec.t0 = e.timeStamp }, true)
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
  const r = await page.evaluate(() => { const x = (window as unknown as { __top: { stop: boolean; t0: number; frames: Array<{ at: number; ghost: { opacity: number; fill: number | null } | null; card: string | null }> } }).__top; x.stop = true; return x })
  await video.hold(800)
  const grey = r.frames.find((f) => f.at - r.t0 >= 80 && f.ghost)
  expect(grey, 'its card on its way out by 80 ms').toBeTruthy()
  expect(grey!.ghost!.fill).toBeGreaterThanOrEqual(0.95)
  const end = r.frames.at(-1)!
  expect(end.ghost).toBeNull()
  expect(end.card, 'the next thread in its place').not.toBe(first)
  expect(end.card).not.toBeNull()
  const gone = r.frames.find((f, i) => f.at > r.t0 && !f.ghost && r.frames.slice(i).every((x) => !x.ghost))!
  measured.top = { greyAtMs: Math.round(grey!.at - r.t0), goneMs: Math.round(gone.at - r.t0) }
  console.log('close motion, above the chat', JSON.stringify(measured.top))
  await video.stop('close-motion-top')
  expect(errors).toEqual([])
})

test('the only card left: its list goes with it, and the card still fades whole', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fresh(request, 'Nine', 1)
  const video = await startProofVideo(page)
  await openPane(page, ON, 'full')
  const [only] = await cardIds(page, 1)
  await video.caption('Acknowledge on the only card: the list it was in goes too, and the card still fades whole')
  const ack = page.locator(CARD(only!)).getByTestId('org-thread-ack')
  await ack.hover()
  await startFrames(page, [only!])
  await ack.click()
  await page.waitForTimeout(900)
  const r = await stopFrames(page)
  await video.hold(800)
  // Still there, a grey box, after the commit that took its list away (the lists follow a frame later).
  const late = r.frames.filter((f) => since(r, f) > 120 && since(r, f) < 250)
  expect(late.length).toBeGreaterThan(0)
  for (const f of late) expect(f.ghosts.length, `at ${Math.round(since(r, f))} ms`).toBe(1)
  expect(Math.max(...late.map((f) => f.ghosts[0]!.fill ?? 0))).toBeGreaterThanOrEqual(0.95)
  expect(r.frames.at(-1)!.ghosts.length).toBe(0)
  expect(scrollJump(r)).toBeLessThanOrEqual(1)
  await expect(page.locator(PANE).getByTestId('org-threads-empty')).toBeVisible()
  measured.onlyCard = { goneMs: Math.round(goneAt(r)) }
  console.log('close motion, the only card', JSON.stringify(measured.onlyCard))
  await video.stop('close-motion-only')
  expect(errors).toEqual([])
})
