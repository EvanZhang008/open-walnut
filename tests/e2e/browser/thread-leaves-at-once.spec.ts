/**
 * His own action on a thread card takes the card out of his sight in the frame of the action
 * (experiment threads_leave_at_once, web/src/components/org/thread-left.ts), and a conversation
 * opens at its newest message (web/src/utils/open-at-newest.ts).
 *
 * A task with Threads on, its Threads pane beside its chat, every write the card makes held back
 * 1.5 s (the thread PATCH over HTTP, the Follow up's session:send over the socket), so a card that
 * waits for the server, an event or a read stays visibly on screen:
 *  1. Flag off (today): his Follow up and a decision button leave only once the server answered;
 *     Acknowledge and Snooze already leave at once. The times are written down.
 *  2. Flag on: Follow up (typed, Enter), a reply typed in a card that waits on him, a decision
 *     button, Acknowledge and Snooze each take the card away within one frame budget, and it never
 *     flashes back while the server catches up. The budget is FRAME_BUDGET_MS grown by the reference
 *     draw on this machine (cpu-reference.ts longTaskBudget): the longest task an action starts is
 *     judged on its CPU (Chromium's trace), and the wall time from the event to the first frame
 *     without the card (measured in the page) only on a machine with a core to spare. Judged on the
 *     production bundle (production-bundle.ts), the one users run.
 *  3. A write that fails brings the card back where it was, with his words in the box and the error.
 *  4. A card he followed up on comes back once its answer arrives (news after his action); a
 *     background change still holds the card under the pointer in its place.
 *  5. A card with 12 messages opens its Conversation with its last message in view: in the Threads
 *     pane (inline) and above the chat (its own scroll area), again after he scrolled up.
 *  6. A conversation whose newest message holds a picture that loads late still ends at its newest;
 *     a reader who scrolled up before it arrived is not moved.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type WebSocketRoute } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { startProofVideo } from './proof-video'
import { pinPageFlags } from './page-flags'
import { chromiumCpuClock, longTaskBudget, machineQuiet, referenceDrawMs, traceTaskTimes, type TaskTime } from './cpu-reference'
import { serveProductionBundle } from './production-bundle'
import { withAfterPick } from '../../helpers/choice-card'
import { anchorSend, clickAt, endWithoutConclusion, installEventStart, startNote, unconcluded, upperFromAnchor, type EventStartFrom, type EventStartPage } from './event-start'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Leave ${STAMP}`
const DELAY_MS = 1_500
const FRAME_BUDGET_MS = 100
const OUT = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/snap`
const BASE_FLAGS = ['threads_one_card']
const made: string[] = []
const ids = { task: '', sid: '' }
const times: Record<string, Record<string, number>> = {}
/** The actions timed in this test: the wall time to the frame without the card, and the CPU of the longest task in it (-1: no trace in this engine). */
const judged: Array<{ what: string; frame: number; cpu: number; from: EventStartFrom; frameUpper?: number }> = []
/** The page's clock just before the last action was sent (event-start.ts anchorSend): an upper bound's start where the action's own time is on another clock. */
let sentAt = Number.NaN
let stopTrace: (() => Promise<TaskTime[]>) | null = null
const isChromium = (page: Page) => page.context().browser()?.browserType().name() === 'chromium'

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}
const threadsUrl = () => `/api/v1/tasks/${ids.task}/threads`

/** A thread from his message, answered by its session with a short summary. */
async function answered(request: APIRequestContext, name: string): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', threadsUrl(), { text: `How is the ${name} doing ${STAMP}?` })
  await call(request, 'patch', `${threadsUrl()}/${thread.id}`, { title: `The ${name} ${STAMP}`, reply: `The ${name} is checked: all fine, nothing else needed.`, state: 'answered' }, ids.sid)
  return thread.id
}
/** A thread that waits on his decision, with two choices as buttons. */
async function needs(request: APIRequestContext, name: string): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', threadsUrl(), { text: `Which ${name} should we take ${STAMP}?` })
  await call(request, 'patch', `${threadsUrl()}/${thread.id}`, {
    title: `Pick the ${name} ${STAMP}`, reply: withAfterPick(`Two ${name}s fit: the small one or the big one.`), state: 'needs',
    user_kind: 'user_own', user_kind_why: 'He picks what he pays for',
    options: [{ id: 'small', label: `Small ${name}`, recommended: true }, { id: 'big', label: `Big ${name}` }],
  }, ids.sid)
  return thread.id
}
async function threadOf(request: APIRequestContext, id: string) {
  const file = await (await request.get(threadsUrl())).json() as { threads: Array<{ id: string; state: string; closed?: unknown; snoozed?: unknown; messages: Array<{ text: string }> }> }
  return file.threads.find((t) => t.id === id)
}

/** The writes a card makes, held back or refused on demand. */
interface Writes { delay: number; failSend: boolean; failPatch: boolean; sockets: WebSocketRoute[] }
async function holdWrites(page: Page): Promise<Writes> {
  const w: Writes = { delay: DELAY_MS, failSend: false, failPatch: false, sockets: [] }
  await page.route(/\/api\/v1\/tasks\/[^/]+\/threads(\/[^/?]+)?(\?.*)?$/, async (route) => {
    const method = route.request().method()
    if (method === 'GET') return route.continue()
    await new Promise((r) => setTimeout(r, w.delay))
    if (w.failPatch) return route.fulfill({ status: 500, json: { error: { code: 'test', message: 'refused by the test' } } })
    return route.continue()
  })
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer()
    server.onMessage((m) => ws.send(m))
    ws.onMessage((m) => {
      const frame = typeof m === 'string' && m.includes('"session:send"') ? JSON.parse(m) as { id: string; method: string } : null
      if (!frame || frame.method !== 'session:send') { server.send(m); return }
      setTimeout(() => {
        if (w.failSend) ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'refused by the test' }))
        else server.send(m)
      }, w.delay)
    })
    w.sockets.push(ws)
  })
  return w
}

const CARD = (id: string) => `.session-threads-pane [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const paneOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`).getByTestId('session-threads-pane')
const cardOf = (page: Page, id: string) => page.locator(CARD(id))

/**
 * Page side: the next click or Enter starts a clock; the first DOM change and the first frame
 * without the card stop it; a card that shows again after that is a flash back.
 */
async function armLeave(page: Page, id: string): Promise<void> {
  // The CPU of each task from here to the frame, from Chrome's trace (Chromium only).
  stopTrace = isChromium(page) ? await traceTaskTimes(page, 10) : null
  sentAt = Number.NaN
  await installEventStart(page)
  // The page idle first (the pointer just moved onto the control): the clock times his action, not the hover's work.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const idle = (window as unknown as { requestIdleCallback?: (fn: () => void, o: { timeout: number }) => void }).requestIdleCallback
    if (idle) idle(() => resolve(), { timeout: 1_000 }); else setTimeout(resolve, 0)
  }))))
  await page.evaluate((sel) => {
    const rec = { t0: 0, from: 'event' as EventStartFrom, handler: 0, gone: 0, frame: 0, back: 0, longest: 0, write: 0, tasks: [] as Array<[number, number]> }
    const was = (window as unknown as { __leave?: { reads: number } }).__leave
    ;(rec as unknown as { reads: number }).reads = was?.reads ?? 0
    ;(window as unknown as { __leave: typeof rec }).__leave = rec
    // When the write left the page (a thread write over HTTP, a send over the socket): the handler's own timing.
    const w = window as unknown as { __leaveWrap?: boolean; fetch: typeof fetch }
    if (!w.__leaveWrap) {
      w.__leaveWrap = true
      const f = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const r = (window as unknown as { __leave: typeof rec }).__leave
        if (r.t0 && !r.write && init?.method && init.method !== 'GET') r.write = performance.now()
        const read = (!init?.method || init.method === 'GET') && /\/threads(\?|$)/.test(String(input instanceof Request ? input.url : input))
        const p = f(input, init)
        // The page's reads of the threads, counted as they come back (a read after the server caught up).
        if (read) void p.then(() => { const now = (window as unknown as { __leave: { reads: number } }).__leave; now.reads = (now.reads ?? 0) + 1 }, () => {})
        return p
      }
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (this: WebSocket, data) {
        const r = (window as unknown as { __leave: typeof rec }).__leave
        if (r.t0 && !r.write && typeof data === 'string' && data.includes('"session:send"')) r.write = performance.now()
        return send.call(this, data)
      }
    }
    const present = () => { const el = document.querySelector(sel); return !!el && el.getClientRects().length > 0 }
    // The longest task on the main thread between the action and the first frame without the card.
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) (rec as unknown as { tasks: Array<[number, number]> }).tasks.push([e.startTime, e.duration])
      }).observe({ type: 'longtask', buffered: false })
    } catch { /* no long task timing */ }
    const start = (e: Event) => {
      if (rec.t0 || (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Enter')) return
      // On the page's clock (event-start.ts): from the listener where the event's own time is on another.
      const s = (window as unknown as EventStartPage).__walnutEventStart(e)
      rec.t0 = s.t0
      rec.from = s.from
      // How long the event waited before the page handled it (work an earlier input started; 0 from the listener).
      rec.handler = performance.now()
      document.removeEventListener('click', start, true)
      document.removeEventListener('keydown', start, true)
    }
    document.addEventListener('click', start, true)
    document.addEventListener('keydown', start, true)
    const look = () => {
      if (!rec.t0) return
      const here = present()
      if (!rec.gone && !here) rec.gone = performance.now()
      else if (rec.gone && !rec.back && here) rec.back = performance.now()
    }
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true })
    const tick = () => {
      look()
      if (rec.t0 && !rec.frame && !present()) rec.frame = performance.now()
      if (!rec.back) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, CARD(id))
}
/**
 * How long the card stayed after the action (ms to the first frame without it), and whether it came
 * back. `what`: this action is judged at the end of its test (judgeFrames).
 */
async function leaveTime(page: Page, what?: string): Promise<{ input: number; frame: number; gone: number; longest: number; write: number; back: boolean; cpu: number; from: EventStartFrom; frameUpper: number }> {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __leave: { frame: number } }).__leave.frame), { timeout: 20_000 }).toBeGreaterThan(0)
  // Long tasks are reported a moment after they end: give them that moment, then read the ones between the action and the frame.
  await page.evaluate(() => new Promise<void>((resolve) => {
    const idle = (window as unknown as { requestIdleCallback?: (fn: () => void, o: { timeout: number }) => void }).requestIdleCallback
    if (idle) idle(() => resolve(), { timeout: 1_000 }); else requestAnimationFrame(() => resolve())
  }))
  const r = await page.evaluate(() => (window as unknown as { __leave: { t0: number; from: EventStartFrom; handler: number; gone: number; frame: number; back: number; longest: number; write: number; tasks: Array<[number, number]> } }).__leave)
  r.longest = Math.max(0, ...r.tasks.filter(([at, d]) => at + d >= r.t0 && at <= r.frame).map(([, d]) => d))
  const tasks = stopTrace ? await stopTrace() : null
  stopTrace = null
  const cpu = tasks ? Math.max(0, ...tasks.map((t) => t.cpu)) : -1
  const frame = Math.round(r.frame - r.t0)
  // From the listener `frame` is a lower bound; the upper one is from the read before the send.
  const frameUpper = r.from === 'listener' ? Math.round(upperFromAnchor(r.frame, sentAt)) : frame
  if (what) judged.push({ what, frame, cpu, from: r.from, ...(r.from === 'listener' ? { frameUpper } : {}) })
  return { from: r.from, frameUpper, input: Math.round(r.handler - r.t0), frame, gone: Math.round(r.gone - r.t0), longest: Math.round(r.longest), write: r.write ? Math.round(r.write - r.t0) : -1, back: r.back > 0, cpu }
}

/**
 * The actions this test timed, against the frame budget as it holds on this machine
 * (cpu-reference.ts): FRAME_BUDGET_MS grown by the reference draw. The longest task an action
 * started is judged on its CPU always (Chromium's trace), the wall time to the frame without the
 * card only on a machine with a core to spare: on a busy one it counts the wait for a core too.
 * WebKit has no CPU clock or trace: its reference is drawn on the wall clock, and its frames are
 * judged on a quiet machine only.
 */
async function judgeFrames(page: Page): Promise<string[]> {
  const steps = judged.splice(0)
  const clock = isChromium(page) ? await chromiumCpuClock(page) : async () => page.evaluate(() => performance.now())
  const reference = await referenceDrawMs(page, clock)
  const budget = longTaskBudget(FRAME_BUDGET_MS, reference)
  const quiet = machineQuiet()
  const reasons: string[] = []
  const why = `frames ${JSON.stringify(steps)} (budget ${budget} ms, reference ${reference} ms, quiet ${quiet})${startNote(steps.map((s) => s.from))}`
  console.log('leave frames', why)
  for (const s of steps) {
    if (s.cpu >= 0) expect(s.cpu, `${s.what}: the longest task the action started, its CPU; ${why}`).toBeLessThanOrEqual(budget)
    if (quiet) expect(s.frame, `${s.what}: gone within one frame budget; ${why}`).toBeLessThanOrEqual(budget)
    // From the listener it passes on the upper bound only (event-start.ts); NaN (no send read) never does.
    if (quiet) unconcluded(reasons, `${s.what}: gone within one frame budget`, s.frame <= budget, (s.frameUpper ?? s.frame) <= budget, why)
  }
  return reasons
}
const cameBack = (page: Page) => page.evaluate(() => (window as unknown as { __leave: { back: number } }).__leave.back > 0)

async function openPane(page: Page, flags: readonly string[]): Promise<{ pane: Locator; writes: Writes }> {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...BASE_FLAGS, ...flags])
  const writes = await holdWrites(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = paneOf(page)
  await expect(pane).toBeVisible()
  return { pane, writes }
}

async function followUp(page: Page, id: string, words: string): Promise<void> {
  const box = cardOf(page, id).getByTestId('org-thread-follow-input')
  await box.scrollIntoViewIfNeeded()
  await box.fill(words)
  await armLeave(page, id)
  await box.focus()
  sentAt = await anchorSend(page)
  await page.keyboard.press('Enter')
}
async function decide(page: Page, id: string): Promise<void> {
  const button = cardOf(page, id).getByTestId('org-thread-options').getByTestId('org-answer-option').first()
  await button.scrollIntoViewIfNeeded()
  await button.hover()
  await armLeave(page, id)
  sentAt = await clickAt(page, button)
}
async function acknowledge(page: Page, id: string): Promise<void> {
  const button = cardOf(page, id).getByTestId('org-thread-ack')
  await button.scrollIntoViewIfNeeded()
  await button.hover()
  await armLeave(page, id)
  sentAt = await clickAt(page, button)
}
async function snooze(page: Page, id: string): Promise<void> {
  const button = cardOf(page, id).getByTestId('org-thread-snooze')
  await button.scrollIntoViewIfNeeded()
  await button.click()
  const menu = page.getByTestId('org-thread-snooze-menu')
  await expect(menu).toBeVisible()
  const pick = menu.getByRole('button', { name: '2h', exact: true })
  await pick.hover()
  await armLeave(page, id)
  sentAt = await clickAt(page, pick)
}

/** Every own action on its own card, timed: Follow up, a typed reply on a decision, a decision button, Acknowledge, Snooze. */
async function timeEach(page: Page, request: APIRequestContext, label: string, video: Awaited<ReturnType<typeof startProofVideo>>): Promise<Record<string, number>> {
  const set = {
    follow: await answered(request, `${label} fence`), reply: await needs(request, `${label} lamp`), decide: await needs(request, `${label} chair`),
    ack: await answered(request, `${label} roof`), snooze: await answered(request, `${label} gate`),
  }
  // A thread the node writes on after each action: the read it causes is one the server answers after his action.
  const bystander = await answered(request, `${label} shed`)
  for (const id of [...Object.values(set), bystander]) await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  const out: Record<string, number> = {}
  const steps: Array<[keyof typeof set, string, () => Promise<void>]> = [
    ['follow', 'He sends a Follow up', () => followUp(page, set.follow, `Please check it again ${STAMP}`)],
    ['reply', 'He types his answer on a decision', () => followUp(page, set.reply, `The small one ${STAMP}`)],
    ['decide', 'He clicks a choice', () => decide(page, set.decide)],
    ['ack', 'He clicks Acknowledge', () => acknowledge(page, set.ack)],
    ['snooze', 'He snoozes it for 2 hours', () => snooze(page, set.snooze)],
  ]
  for (const [key, words, act] of steps) {
    await video.caption(`${label}: ${words} (the server answers 1.5 s late)`)
    await act()
    const t = await leaveTime(page, `${label} ${key}`)
    out[key] = t.frame
    out[`${key}Cpu`] = t.cpu
    // Where the time went: to the DOM change (the event's own work and the render), and the longest task.
    out[`${key}Dom`] = t.gone
    out[`${key}LongTask`] = t.longest
    out[`${key}Write`] = t.write
    out[`${key}Input`] = t.input
    if (t.from === 'listener') out[`${key}Upper`] = t.frameUpper
    // The server catches up (its answer, the event, a read the page makes after it): the card stays away.
    await expect.poll(async () => {
      const t = await threadOf(request, set[key])
      return key === 'ack' ? !!t?.closed : key === 'snooze' ? !!t?.snoozed : t?.state === 'working'
    }, { timeout: 30_000 }).toBe(true)
    const reads = () => page.evaluate(() => (window as unknown as { __leave: { reads: number } }).__leave.reads)
    const n = await reads()
    await call(request, 'patch', `${threadsUrl()}/${bystander}`, { reply: `The ${label} shed: checked after the ${key} step.`, state: 'answered' }, ids.sid)
    await expect.poll(reads, { timeout: 30_000 }).toBeGreaterThan(n)
    out[`${key}Back`] = (await cameBack(page)) ? 1 : 0
    await video.hold(600)
  }
  return out
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Yard ${STAMP}`, project: PROJECT, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

// Each test judges only the actions it timed itself.
test.beforeEach(() => { judged.length = 0 })

test.afterAll(async ({ request }) => {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/leave-times-${test.info().project.name}.json`, JSON.stringify(times, null, 2))
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

test('flag off: today\'s times, each own action timed with the server 1.5 s late', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const video = await startProofVideo(page)
  const { writes } = await openPane(page, [])
  times.off = await timeEach(page, request, 'Off', video)
  console.log('leave times, flag off', JSON.stringify(times.off))
  // Acknowledge and Snooze left without waiting for the server; a Follow up waited for it. Each is
  // asserted at the end of its bounds that passes it (from the listener: the lower bound for "less
  // than", the upper for "more than"), and concluded only if the other end holds too (event-start.ts).
  const off = times.off
  const upperOf = (key: string) => off[`${key}Upper`] ?? off[key]!
  const reasons: string[] = []
  expect(off.ack).toBeLessThan(DELAY_MS)
  unconcluded(reasons, 'Acknowledge left before the server answered', off.ack! < DELAY_MS, upperOf('ack') < DELAY_MS, JSON.stringify(off))
  expect(off.snooze).toBeLessThan(DELAY_MS)
  unconcluded(reasons, 'Snooze left before the server answered', off.snooze! < DELAY_MS, upperOf('snooze') < DELAY_MS, JSON.stringify(off))
  expect(upperOf('follow')).toBeGreaterThan(DELAY_MS)
  unconcluded(reasons, 'a Follow up waited for the server', upperOf('follow') > DELAY_MS, off.follow! > DELAY_MS, JSON.stringify(off))
  // The same with the server answering at once: what is left is the event, the read and the render.
  writes.delay = 0
  times.offFast = await timeEach(page, request, 'Off fast', video)
  console.log('leave times, flag off, no delay', JSON.stringify(times.offFast))
  await video.stop('thread-leaves-off')
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

test('flag on: every own action takes its card away in the frame of the action, and it stays away', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const video = await startProofVideo(page)
  await openPane(page, ['threads_leave_at_once'])
  times.on = await timeEach(page, request, 'On', video)
  console.log('leave times, flag on', JSON.stringify(times.on))
  for (const key of ['follow', 'reply', 'decide', 'ack', 'snooze']) {
    expect(times.on[`${key}Back`], `${key}: no flash back while the server caught up`).toBe(0)
  }
  const reasons = await judgeFrames(page)
  await video.stop('thread-leaves-on')
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

test('flag on: a write that fails brings the card back with his words and the error', async ({ page, request }) => {
  const video = await startProofVideo(page)
  const { writes } = await openPane(page, ['threads_leave_at_once'])
  const follow = await answered(request, 'Failed porch')
  const ack = await answered(request, 'Failed shed')
  await expect(cardOf(page, follow)).toBeVisible({ timeout: 30_000 })
  await expect(cardOf(page, ack)).toBeVisible({ timeout: 30_000 })

  writes.failSend = true
  const words = `Paint it green ${STAMP}`
  await video.caption('A Follow up the server refuses')
  await followUp(page, follow, words)
  await leaveTime(page, 'a refused Follow up')
  await expect(cardOf(page, follow)).toBeVisible({ timeout: 15_000 })
  await expect(cardOf(page, follow).getByTestId('org-thread-follow-input')).toHaveValue(words)
  await expect(cardOf(page, follow).getByTestId('org-thread-follow-failed')).toBeVisible()
  await video.caption('It comes back with his words in the box and the error')
  await video.hold(1500)
  writes.failSend = false

  writes.failPatch = true
  await video.caption('An Acknowledge the server refuses')
  await acknowledge(page, ack)
  await leaveTime(page, 'a refused Acknowledge')
  await expect(cardOf(page, ack)).toBeVisible({ timeout: 15_000 })
  // Said on the card itself, beside its Acknowledge (thread-write-failure.tsx), never above the list.
  await expect(cardOf(page, ack).getByTestId('org-thread-write-failed')).toHaveText('Not saved. Try again.')
  await expect(paneOf(page).getByTestId('org-threads-error')).toHaveCount(0)
  await video.caption('It comes back, and the card says it did not save')
  await video.hold(1500)
  writes.failPatch = false
  const reasons = await judgeFrames(page)
  await video.stop('thread-leaves-failed')
  endWithoutConclusion(test, reasons)
})

test('flag on: an answer after his Follow up brings the card back; a background change holds the card under the pointer', async ({ page, request }) => {
  const video = await startProofVideo(page)
  const { pane, writes } = await openPane(page, ['threads_leave_at_once'])
  writes.delay = 0
  const asked = await answered(request, 'Answered well')
  await expect(cardOf(page, asked)).toBeVisible({ timeout: 30_000 })
  await followUp(page, asked, `Is the water clear ${STAMP}?`)
  await leaveTime(page, 'a Follow up answered later')
  await expect.poll(async () => (await threadOf(request, asked))?.messages.some((m) => m.text.includes('water clear')), { timeout: 30_000 }).toBe(true)
  await call(request, 'patch', `${threadsUrl()}/${asked}`, { reply: `The water is clear ${STAMP}: tested this morning.`, state: 'answered' }, ids.sid)
  await expect(cardOf(page, asked)).toBeVisible({ timeout: 15_000 })
  await expect(cardOf(page, asked).getByTestId('org-thread-reply')).toContainText('The water is clear')
  await video.caption('Its answer came after his Follow up: the card is back, with the answer')
  await video.hold(1500)

  // The pointer rests on a card; another card is written again (newest change first would move it).
  const order = () => pane.locator('[data-testid="org-thread"]:not([data-copy])').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
  const held = await order()
  const reading = held[0]!
  await cardOf(page, reading).getByTestId('org-thread-title').hover()
  const below = held[held.length - 1]!
  await call(request, 'patch', `${threadsUrl()}/${below}`, { reply: `News on it ${STAMP}: done twice over.`, state: 'answered' }, ids.sid)
  // Beside its first answer, which he has not read: each is a message of its own.
  await expect(cardOf(page, below).getByTestId('org-thread-reply').filter({ hasText: 'done twice over' })).toHaveCount(1, { timeout: 15_000 })
  expect(await order()).toEqual(held)
  await video.caption('A change he did not make: the card under the pointer keeps its place')
  await video.hold(1500)
  const reasons = await judgeFrames(page)
  await video.stop('thread-leaves-hold')
  endWithoutConclusion(test, reasons)
})

/** The last message's end against the visible part of every box that clips it, and of the window. */
async function lastInView(page: Page, list: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const items = document.querySelectorAll(`${sel} [data-testid="org-thread-message"]`)
    const last = items[items.length - 1]
    if (!last) return false
    const r = last.getBoundingClientRect()
    let top = 0
    let bottom = window.innerHeight
    for (let p = last.parentElement; p; p = p.parentElement) {
      const y = getComputedStyle(p).overflowY
      if (y === 'auto' || y === 'scroll' || y === 'hidden') { const b = p.getBoundingClientRect(); top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) }
    }
    // Its end is in view (a message taller than a short box shows its end, never all of it).
    return r.bottom <= bottom + 1 && r.bottom > top
  }, list)
}

test('a conversation of 12 messages opens at its newest, in the pane and above the chat', async ({ page, request }) => {
  const video = await startProofVideo(page)
  const long = await answered(request, 'Long talk')
  for (let k = 2; k <= 12; k++) {
    await call(request, 'post', threadsUrl(), { thread: long, text: `Message ${k} on the long talk ${STAMP}: ${'the hedge needs a trim along the north side, past the gate and round the old pear tree, '.repeat(4)}` })
  }
  await call(request, 'patch', `${threadsUrl()}/${long}`, { reply: `The long talk ${STAMP} is summed up here.`, state: 'answered' }, ids.sid)
  const { pane } = await openPane(page, ['top_thread'])
  const card = cardOf(page, long)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-thread-count')).toHaveText('12 messages')
  const list = `${CARD(long)} [data-testid="org-thread-messages"]`

  // In the pane: the conversation unfolds in place, its newest message brought into view.
  await card.getByTestId('org-thread-history').scrollIntoViewIfNeeded()
  await video.caption('He opens the conversation of a card with 12 messages')
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages')).toBeVisible()
  await expect.poll(() => lastInView(page, list), { timeout: 1_000 }).toBe(true)
  await video.caption('Its newest message is in view at once')
  await video.hold(1500)
  // Scrolled up, closed and opened again: the newest again.
  await pane.locator('.session-threads-body').evaluate((el) => { el.scrollTop = 0 })
  await card.getByTestId('org-thread-history').scrollIntoViewIfNeeded()
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages')).toHaveCount(0)
  await card.getByTestId('org-thread-history').click()
  await expect.poll(() => lastInView(page, list), { timeout: 1_000 }).toBe(true)
  await video.caption('Opened again after scrolling up: the newest again')
  await video.hold(1200)
  await card.getByTestId('org-thread-history').click()

  // Above the chat (top_thread): the card's conversation scrolls in its own box, which starts at its end.
  // The top of the chat shows a thread only while the Threads pane is closed.
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await panel.getByTestId('session-threads-chip').click()
  await expect(pane).toHaveCount(0)
  const top = panel.getByTestId('top-thread')
  await expect(top).toBeVisible({ timeout: 15_000 })
  // Its first thread is the newest change: the long talk, just answered (or step to it).
  for (let k = 0; k < 60 && (await top.getAttribute('data-thread-id')) !== long; k++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', long)
  await top.getByTestId('org-thread-history').click()
  await expect.poll(() => lastInView(page, '[data-testid="top-thread"]'), { timeout: 1_000 }).toBe(true)
  await video.caption('Above the chat: its own box starts at the newest message')
  await video.hold(1500)
  await video.stop('thread-conversation-newest')
})

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const TALL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="480"><rect width="240" height="480" fill="#8a8"/></svg>'
const LATE_MS = 1_500

test('a conversation whose newest message has a picture that loads late still ends at its newest; a reader who scrolled up is not moved', async ({ page, request }) => {
  const video = await startProofVideo(page)
  const pic = await answered(request, 'Picture talk')
  for (let k = 2; k <= 11; k++) {
    await call(request, 'post', threadsUrl(), { thread: pic, text: `Message ${k} on the picture talk ${STAMP}: ${'the gate post leans a little to the left after the storm, '.repeat(4)}` })
  }
  await call(request, 'post', threadsUrl(), { thread: pic, text: `The photo of the gate ${STAMP}`, images: [{ data: PNG_1PX, mediaType: 'image/png' }] })
  await call(request, 'patch', `${threadsUrl()}/${pic}`, { reply: `The picture talk ${STAMP} is summed up here.`, state: 'answered' }, ids.sid)
  // Every picture arrives late, and is never served from the cache, so each open waits for it.
  await page.route((url) => /\/api\/(local-image|images\/)/.test(url.pathname), async (route) => {
    await new Promise((r) => setTimeout(r, LATE_MS))
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'cache-control': 'no-store' }, body: TALL_SVG }).catch(() => {})
  })
  const { pane } = await openPane(page, [])
  const card = cardOf(page, pic)
  await expect(card).toBeVisible({ timeout: 30_000 })
  const list = `${CARD(pic)} [data-testid="org-thread-messages"]`
  const picture = card.getByTestId('org-thread-messages').locator('img').last()
  const loaded = () => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalHeight > 0).catch(() => false)

  await card.getByTestId('org-thread-history').scrollIntoViewIfNeeded()
  await video.caption('He opens a conversation whose newest message holds a picture that loads late')
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages')).toBeVisible()
  await expect.poll(loaded, { timeout: 10_000 }).toBe(true)
  await expect.poll(() => lastInView(page, list), { timeout: 1_000 }).toBe(true)
  await video.caption('The picture came in: the newest message is still in view')
  await video.hold(1200)

  // Closed and opened again; he scrolls up before the picture arrives: it never moves him.
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages')).toHaveCount(0)
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages')).toBeVisible()
  const body = pane.locator('.session-threads-body')
  const box = (await body.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(0)
  const before = await body.evaluate((el) => el.scrollTop)
  await expect.poll(loaded, { timeout: 10_000 }).toBe(true)
  await page.waitForTimeout(300)
  expect(await body.evaluate((el) => el.scrollTop), 'a reader who scrolled up stays where he is').toBeLessThanOrEqual(before + 1)
  await video.caption('He scrolled up before it came: he stays where he is')
  await video.hold(1200)
  await video.stop('thread-conversation-late-picture')
})
