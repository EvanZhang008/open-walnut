/**
 * A send from the chat of an Org node draws each big component only the few times it must.
 *
 * The complaint (2026-12-02, task 9bceb9f2): on the Mac app 21 of 41 sends on /org missed the
 * send budget (client-budgets.ts `send`, 200 ms), against 20 of 80 on Home, though the server
 * answered in 50 to 130 ms. The main-thread blocks 0.1 to 1.3 s after those sends drew
 * SessionPanelBody and SessionChatHistory 6 to 14 times and OrgThreads 4 to 10 times, and the page
 * asked the server for the same `session:get-queue` four times within a millisecond. Causes:
 *  - the node's follow-up sender, the top thread and the task bar each ran the whole send hook
 *    (a queue read on every queue event, a state that drew the host) to use its `send` alone
 *    (useSessionSend `sendOnly`);
 *  - the chat's context carried the node's threads, so every read of them (a send opens a thread,
 *    files its delivery, and the node titles it) drew the panel body and its whole history
 *    (reply-thread-line.tsx, sessions/threads-of-chat.tsx);
 *  - setters given an updater that hands back their own state (a queue read that changed nothing,
 *    a record re-read, the thread tree published again, a task event's second copy) still draw the
 *    panel once to learn that.
 *
 * Here, on the production bundle (production-bundle.ts), /org opens on its Main node: the node's
 * chat on the left, its Threads in the side bar. A send goes out from the chat's composer by a real
 * Enter, and the server's side of it is played into the page as the server plays it (the answer, the
 * delivery, the user line, a turn that starts and ends, the node's task writing a status line, the
 * node's threads opening, moving and being titled). Over the send and what follows it, the draws of
 * each counted component (web/src/utils/render-count.ts) and the `session:get-queue` reads are
 * counted; then the two causes alone, with no send: the node's threads moving, and its task writing.
 * The guard is on those counts, never on times (a loaded runner makes the times its own); on the
 * code before the fix the panel body drew 13 to 14 times a send, its history 11 to 12, and the queue
 * was read twice. The counts and the answer times are printed on a `SEND ORG` line. Chromium only.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerTaskList } from './task-list-stub'
import { DENSE_SESSION } from './threads-fixture'

test.use({ viewport: { width: 1600, height: 900 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

/** The fixture server's own task of the dense session: its Threads (24 of them) are real there. */
const MAIN_TASK = 'pw-task-threads-dense'
const SENDS = 8
const WARMUP = 2
const PROJECTS = ['Atlas', 'Beacon', 'Cedar', 'Delta']

type T = Record<string, unknown> & { id: string }

/** A small org: Main (whose chat is the fixture's dense session), four VPs, some work under each. */
function orgTasks(): T[] {
  const at = new Date(Date.now() - 7 * 60_000).toISOString()
  const base = (id: string, title: string, project: string, phase: string): T => ({
    id, title, project, phase, status: phase === 'COMPLETE' ? 'done' : phase === 'TODO' ? 'todo' : 'in_progress',
    priority: 'none', source: 'local', created_at: at, updated_at: at,
    description: 'x'.repeat(80), summary: 's'.repeat(120), note: '', subtasks: [], tags: [], session_ids: [],
  })
  const out: T[] = [{ ...base(MAIN_TASK, 'Main', 'Inbox', 'IN_PROGRESS'), org_role: 'main', session_id: DENSE_SESSION, session_ids: [DENSE_SESSION] }]
  for (const p of PROJECTS) out.push({ ...base(`org-vp-${p}`, `${p} VP`, p, 'IN_PROGRESS'), org_role: 'lead' })
  for (let i = 0; i < 120; i++) {
    const project = PROJECTS[i % PROJECTS.length]!
    const phase = i % 3 === 0 ? 'COMPLETE' : i % 4 === 0 ? 'TODO' : 'IN_PROGRESS'
    const t = base(`org-work-${i}`, `Work item ${i} of ${project}`, project, phase)
    if (phase === 'IN_PROGRESS') t.user_status = { state: 'working', now: `Step ${i}`, at }
    out.push(t)
  }
  return out
}

/** The node's Threads: twelve open ones, and one for each of the `sends` so far (newest first). */
function threadsList(sends: number, version: number): Array<Record<string, unknown>> {
  const at = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString()
  const thread = (id: string, title: string, state: string, ago: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, createdAt: at(ago + 5), updatedAt: at(ago), by: 'user',
    messages: [{ id: `${id}-m1`, at: at(ago + 5), text: `Please look at ${title} and tell me what is off.`, via: 'chat' }],
    ...extra,
  })
  const mine = Array.from({ length: sends }, (_, k) => {
    const last = k === sends - 1
    const id = `th-pw-send-${k}`
    return thread(id, last && version < 3 ? 'New thread' : `Thread of send ${k}`, last && version < 2 ? 'waiting' : 'working', 0, {
      titled: !(last && version < 3),
      messages: [{
        id: `${id}-m1`, at: at(0), text: `org send number ${k} now`, via: 'chat',
        ...(last && version >= 2 ? { delivery: { state: 'delivered', at: at(0) } } : {}),
      }],
    })
  }).reverse()
  const rest = Array.from({ length: 12 }, (_, i) => thread(`th-pw-base-${i}`, `Storage notes part ${i}`, i % 3 === 0 ? 'ready' : 'working', 30 + i * 10, {
    reply: `Part ${i} is read with a wider window and the totals agree with the log.`, replyAt: at(20 + i * 10),
  }))
  return [...mine, ...rest]
}

/**
 * Before the page loads: the draw counters; the Enter's time; and the server's side of a send,
 * played into the page's socket (the page's own `session:send` is answered here, as the host
 * answers it, and the events the server emits for it follow). Every `session:get-queue` is
 * counted by session and answered with an empty queue.
 */
async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any
    w.__walnutRenderCounts = {}
    w.__queueReads = [] as string[]
    w.__rootCommits = 0
    w.__sends = [] as string[]
    w.__mainTask = 'pw-task-threads-dense'
    w.__threadsVersion = 0
    const prevHook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = prevHook ?? {
      supportsFiber: true, isDisabled: false, renderers: new Map(),
      inject(r: unknown) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id },
      checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
      onCommitFiberRoot() { if (w.__countOn) w.__rootCommits++ },
    }
    // A task row this spec plays as the server's (a task:updated frame) goes to the list's answer too (answerAsPlayed).
    w.__played = (task: Record<string, unknown>) => { void w.__pwRowPlayed?.(task); return task }
    const ch = new MessageChannel()
    const q: Array<() => void> = []
    ch.port1.onmessage = () => { q.shift()?.() }
    w.__afterPaint = (cb: (t: number) => void) => requestAnimationFrame(() => { q.push(() => cb(performance.now())); ch.port2.postMessage(0) })
    window.addEventListener('keydown', (e) => { if (e.key === 'Enter') w.__enterAt = e.timeStamp }, true)

    const Orig = window.WebSocket
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const u = new URL(String(url), window.location.href)
        if (u.pathname !== '/ws') return
        w.__ws = this
        w.__emit = (name: string, data: Record<string, unknown>) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, seq: 1, data }) }))
        const origSend = this.send.bind(this)
        const deliver = (frame: unknown, after: number) => setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })), after)
        const event = (name: string, data: Record<string, unknown>, after: number) => deliver({ type: 'event', name, seq: 1, data }, after)
        let n = 0
        this.send = (data: any) => {
          try {
            const p = JSON.parse(data as string)
            if (p.type === 'req' && p.method === 'session:get-queue') {
              w.__queueReads.push(p.payload?.sessionId)
              deliver({ type: 'res', id: p.id, ok: true, payload: { messages: [] } }, 5)
              return
            }
            if (p.type === 'req' && p.method === 'session:send') {
              const sessionId = p.payload.sessionId as string
              const messageId = `qm-org${++n}`
              const uuid = p.payload.userUuid as string
              w.__sends.push(p.payload.message)
              deliver({ type: 'res', id: p.id, ok: true, payload: { messageId } }, 10)
              // What the server then says of it: queued, taken by the CLI, its user line, a turn started.
              event('session:message-queued', { sessionId, messageId, message: p.payload.message, source: 'ui', enqueuedAt: new Date().toISOString() }, 12)
              event('session:messages-delivered', { sessionId, count: 1, messageIds: [messageId] }, 40)
              event('session:user-line', { sessionId, uuid, rowIds: [] }, 45)
              // A turn starts: the session's status runs and the node's task says what it does now.
              const rev = (w.__revision = (w.__revision ?? w.__status.statusRevision) + 2)
              const status = (state: string, delta: number) => ({ sessionId, status: { ...w.__status, process_status: state, statusRevision: rev + delta, statusUpdatedAt: new Date().toISOString() } })
              event('session:status-changed', status('running', 0), 60)
              event('task:updated', { task: w.__played({ ...w.__task, updated_at: new Date().toISOString(), user_status: { state: 'working', now: `Reading the notes for send ${n}`, at: new Date().toISOString() } }) }, 120)
              event('session:status-changed', status('idle', 1), 900)
              // The node's Threads: the ask opens a thread at once, the delivery moves it, the lead titles it a moment later.
              for (const [version, after] of [[1, 14], [2, 48], [3, 700]] as const) {
                setTimeout(() => { w.__threadsVersion = version }, after - 1)
                event('org-threads:changed', { taskId: w.__mainTask, kind: 'thread' }, after)
              }
              return
            }
          } catch { /* not JSON */ }
          origSend(data)
        }
        // The answer's frame: the one the budget ends on (client-budgets.ts ends a frame later).
        const orig = this.dispatchEvent.bind(this)
        this.dispatchEvent = (e: Event) => {
          const isAck = e.type === 'message' && typeof (e as MessageEvent).data === 'string' && (e as MessageEvent).data.includes('"messageId":"qm-org')
          const out = orig(e)
          if (isAck) w.__afterPaint((t: number) => { w.__ackPainted = t })
          return out
        }
      }
    } as any
    for (const key of Object.getOwnPropertyNames(Orig)) {
      if (key !== 'prototype' && key !== 'length' && key !== 'name') {
        try { (window.WebSocket as any)[key] = (Orig as any)[key] } catch { /* read-only */ }
      }
    }
  })
}

/**
 * The task list answered as the server would answer it now: each row as the last task:updated
 * frame this spec played for it (`__played`), else as the spec made it. The page reads the list
 * again on its own (a `task:groups-changed` from the fixture server asks for it 2 s later,
 * useTasks.ts scheduleBulkRefetch), and a list answered with the rows as they were before the
 * spec's frames is a real change of the Main task's row: it drew the page's roots, the node and
 * its chat panel inside whichever count was open (2026-12-13, task 9bceb9f2: the threads step's
 * SessionPanelBody 1 in 1 of 2 runs on a loaded host; the frame came from the fixture's own
 * imported session). A server's answer holds the row its last frame carried, which the store
 * keeps as it is (task-list-merge.ts mergeFetchedTasks: an equal row stays the same object).
 */
async function answerAsPlayed(page: Page, tasks: T[]): Promise<void> {
  const played = new Map<string, T>()
  await page.exposeFunction('__pwRowPlayed', (row: T) => { played.set(row.id, row) })
  await answerTaskList(page, () => tasks.map((t) => played.get(t.id) ?? t), { pageSendsTaskFrames: true })
}

/** Until the page draws nothing for 600 ms. */
async function quiet(page: Page): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const was = await page.evaluate(() => JSON.stringify((window as any).__walnutRenderCounts))
    await page.waitForTimeout(600)
    if (was === await page.evaluate(() => JSON.stringify((window as any).__walnutRenderCounts))) return
  }
  throw new Error('the page kept drawing with nothing happening')
}

/**
 * Clear of the Threads list's own minute: the list draws once a wall minute, on its own clock
 * (OrgThreads.tsx `useMinuteNow`, minute-clock.ts: 50 ms past the minute), whatever any task does.
 * A count that the next minute could fall into (or that starts within 3 s after one, whose tick
 * may still be on its way: a late timer) first waits for a draw of the list after that minute (or
 * for the minute to be 3 s past, should the list draw nothing for it), then for the page to go quiet.
 * Before (2026-12-13, task 9bceb9f2): a write whose window held the minute counted that draw as
 * the write's, OrgThreads 1 in 2 of 20 runs; started 500 ms before a minute, in 4 of 4.
 * Every count of this spec starts here: it runs on the wall clock (a send's ack is timed), so a
 * count that skips this takes the minute's draw one run in about ten.
 */
async function clearOfTheMinute(page: Page, need = 10_000): Promise<void> {
  const { at, left, drew } = await page.evaluate(() => {
    const now = Date.now()
    // The minute 3 s ago or less counts as the next one: its tick may not have drawn yet.
    const next = Math.ceil((now - 3_000) / 60_000) * 60_000
    return { at: next, left: next - now, drew: ((window as any).__walnutRenderCounts.OrgThreads ?? 0) as number }
  })
  if (left > need) return
  await page.waitForFunction(({ at, drew }) => {
    const now = Date.now()
    return now >= at && (((window as any).__walnutRenderCounts.OrgThreads ?? 0) > drew || now >= at + 3_000)
  }, { at, drew }, { timeout: Math.max(0, left) + 15_000 })
  await quiet(page)
}

interface Send { ackMs: number; draws: Record<string, number>; commits: number; queueReads: number }

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!) }

test('a send from the chat of an Org node draws each big component a few times and reads the queue once', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the draw counters and the trace: Chromium only')
  const tasks = orgTasks()
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await instrument(page)
  await answerAsPlayed(page, tasks)
  // The node's Threads (the fixture server does not take this task for a Main): a dozen of them, a
  // thread more for each send so far, whose title and state move as the lead works on it, so every
  // read after a send answers something new.
  let sendNo = 0
  await page.route(`**/api/v1/tasks/${MAIN_TASK}/threads*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const version = await page.evaluate(() => (window as any).__threadsVersion as number)
    await route.fulfill({ json: { threads: threadsList(sendNo, version) } })
  })
  await page.goto('/org')
  await page.evaluate(async ([sid, task]) => {
    const w = window as any
    w.__status = (await (await fetch(`/api/sessions/status?ids=${encodeURIComponent(sid as string)}`)).json()).statuses[sid as string]
    w.__task = task
  }, [DENSE_SESSION, tasks[0]] as const)
  // Main is the CEO row.
  await page.getByTestId('org-channel-main').click()
  const chat = page.getByTestId('org-chat')
  await expect(chat.locator('.markdown-body').first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads', { timeout: 30_000 })
  const input = chat.locator('.chat-input-textarea').first()
  const sends: Send[] = []
  for (let i = 0; i < SENDS + WARMUP; i++) {
    await quiet(page)
    // The list's own minute is no send's draw (clearOfTheMinute).
    await clearOfTheMinute(page)
    const words = `org send number ${i} now`
    await input.fill(words)
    sendNo++
    await page.evaluate(() => {
      const w = window as any
      w.__threadsVersion = 0
      w.__walnutRenderCounts = {}
      w.__queueReads = []
      w.__rootCommits = 0
      w.__ackPainted = undefined
      w.__countOn = true
    })
    await input.press('Enter')
    await page.waitForFunction(() => (window as any).__ackPainted !== undefined, null, { timeout: 30_000 })
    // What the server's events set off (the queue read waits a quarter second to coalesce).
    await page.waitForTimeout(2_500)
    await quiet(page)
    const s = await page.evaluate(() => {
      const w = window as any
      w.__countOn = false
      return { ackMs: Math.round(w.__ackPainted - w.__enterAt), draws: { ...w.__walnutRenderCounts }, commits: w.__rootCommits as number, queueReads: (w.__queueReads as string[]).length }
    })
    if (i >= WARMUP) sends.push(s)
  }
  const names = [...new Set(sends.flatMap((s) => Object.keys(s.draws)))].sort()
  const per = (name: string) => sends.map((s) => s.draws[name] ?? 0)

  // Causes on their own, with no send: what the node's Threads moving, and its own task writing a
  // status line, draw (a send sets off both, several times).
  const step = async (act: () => Promise<void>): Promise<Record<string, number>> => {
    await quiet(page)
    await clearOfTheMinute(page)
    await page.evaluate(() => { (window as any).__walnutRenderCounts = {} })
    await act()
    await page.waitForTimeout(1_000)
    await quiet(page)
    return page.evaluate(() => ({ ...(window as any).__walnutRenderCounts }))
  }
  sendNo++
  const threadsMoved = await step(async () => {
    await page.evaluate((id) => (window as any).__emit('org-threads:changed', { taskId: id, kind: 'thread' }), MAIN_TASK)
  })
  const taskWrote = await step(async () => {
    await page.evaluate(() => (window as any).__emit('task:updated', { task: (window as any).__played({ ...(window as any).__task, updated_at: new Date().toISOString(), user_status: { state: 'working', now: 'Reading another file', at: new Date().toISOString() } }) }))
  })

  const report = {
    n: sends.length,
    ack: { p50: quantile(sends.map((s) => s.ackMs), 0.5), all: sends.map((s) => s.ackMs) },
    commits: sends.map((s) => s.commits),
    queueReads: sends.map((s) => s.queueReads),
    draws: Object.fromEntries(names.map((n) => [n, per(n)])),
    threadsMoved, taskWrote,
  }
  console.log('SEND ORG ' + JSON.stringify(report))

  // The controls: the same page still draws what shows the change.
  expect(sum(per('SessionPanelBody')), 'the chat panel draws for a send').toBeGreaterThan(0)
  expect(sum(per('SessionChatHistory')), 'the chat history draws for a send').toBeGreaterThan(0)
  expect(threadsMoved.OrgThreads ?? 0, `the node's threads draw for a read of them: ${JSON.stringify(threadsMoved)}`).toBeGreaterThanOrEqual(1)
  expect(taskWrote.OrgNodeDetail ?? 0, `the node draws for its task's write: ${JSON.stringify(taskWrote)}`).toBeGreaterThanOrEqual(1)

  // Before (2026-12-02, this fixture): a send drew the panel 13 to 14 times and its history 10 to
  // 12, and asked for the queue twice (on the Mac four times). Now: the bubble, the answer, the
  // delivery, the turn's start and end, the task's write, and one more for the thread lines.
  expect(Math.max(...per('SessionPanelBody')), `the panel body drew per send: ${JSON.stringify(per('SessionPanelBody'))}`).toBeLessThanOrEqual(9)
  expect(Math.max(...sends.map((s) => (s.draws.SessionPanelBody ?? 0) + (s.draws.SessionChatHistory ?? 0))), `the panel and its history drew per send: ${JSON.stringify(report.draws)}`).toBeLessThanOrEqual(20)
  expect(sends.map((s) => s.queueReads), 'one read of the queue for a send, the panel\'s').toEqual(sends.map(() => 1))
  // A read of the node's threads draws the node's Threads, never the chat beside them (before: the
  // panel body and the history, each time: the threads rode the chat's context).
  expect(threadsMoved.SessionPanelBody ?? 0, JSON.stringify(threadsMoved)).toBe(0)
  expect(threadsMoved.SessionChatHistory ?? 0, JSON.stringify(threadsMoved)).toBe(0)
  // The node's task writing a status line draws the panel once, for the task it shows (before: twice,
  // the store's copy and then the panel's own copy of the same event).
  expect(taskWrote.SessionPanelBody ?? 0, JSON.stringify(taskWrote)).toBeLessThanOrEqual(1)
  expect(taskWrote.SessionChatHistory ?? 0, JSON.stringify(taskWrote)).toBe(0)
})

/**
 * A write of a task no thread names draws no Threads list; one of a task a thread names does.
 * Before (2026-12-10, the Mac app): the list took the whole task list, so every task write anywhere
 * (an agent's status line) drew it and all its cards, 260 to 360 ms a time in WebKit, in 54 of the
 * 253 main-thread blocks of two hours (thread-tasks.ts).
 */
test('a task write the Threads do not name draws no Threads list', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the draw counters: Chromium only')
  const tasks = orgTasks()
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await instrument(page)
  await answerAsPlayed(page, tasks)
  // The dozen threads, one of them handed to a task below (org-work-7).
  await page.route(`**/api/v1/tasks/${MAIN_TASK}/threads*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const list = threadsList(0, 3)
    list[0] = { ...list[0], tasks: ['org-work-7'] }
    await route.fulfill({ json: { threads: list } })
  })
  await page.goto('/org')
  await page.getByTestId('org-channel-main').click()
  await expect(page.getByTestId('org-chat').locator('.markdown-body').first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads', { timeout: 30_000 })
  await expect(page.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  const write = async (id: string): Promise<Record<string, number>> => {
    await quiet(page)
    // The list's own minute is no write's draw.
    await clearOfTheMinute(page)
    await page.evaluate(() => { (window as any).__walnutRenderCounts = {} })
    const task = tasks.find((t) => t.id === id)!
    await page.evaluate((t) => (window as any).__emit('task:updated', { task: (window as any).__played({ ...t, updated_at: new Date().toISOString(), user_status: { state: 'working', now: `Reading file ${Date.now()}`, at: new Date().toISOString() } }) }), task)
    await page.waitForTimeout(1_000)
    await quiet(page)
    return page.evaluate(() => ({ ...(window as any).__walnutRenderCounts }))
  }
  const unnamed = [await write('org-work-5'), await write('org-work-10'), await write('org-work-14')]
  const named = await write('org-work-7')
  console.log('THREADS TASK WRITES ' + JSON.stringify({ unnamed, named }))
  // The control: the counters see the list draw for a write of a task its thread names.
  expect(named.OrgThreads ?? 0, `a write of the task a thread was handed to draws the list: ${JSON.stringify(named)}`).toBeGreaterThanOrEqual(1)
  for (const c of unnamed) expect(c.OrgThreads ?? 0, `a write of a task no thread names: ${JSON.stringify(unnamed)}`).toBe(0)
})
