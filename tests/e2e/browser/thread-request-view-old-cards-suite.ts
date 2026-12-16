/**
 * The body of the old cards walk, one spec file per width (thread-request-view-old-cards.spec.ts is 1440 px,
 * -800 and -390 the others): the whole walk in one file took 21 minutes and ran a CI browser shard past its limit
 * (2026-12-16). Each file sets up its own lead, threads and session.
 *
 * The new Threads screen (threads_request_view) with production's flags: every press of his on an old
 * card in "From tasks below and approvals" keeps the card where it is, greyed, its height and the card
 * below it unmoved, for the whole stay, while the server files the press as taking the card out of the
 * section (QA recheck 2026-12-10: his choice moved the card far down the list, reading Waiting, within
 * half a second). Only the stay's end lets it go. Walked with real clicks at 1440, 800 and 390 px on invented
 * garden threads of tasks below popped up on a lead (the lead's Threads read as the server sends them,
 * each write answered as the server files it). The guard over every press kind is
 * tests/web/request-view-old-cards-stay.test.ts. Never production.
 */
import { fetchWholeThreads } from './threads-whole-answer'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { PROD, endTimer, preparePage } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdApprovalsLock } from './approvals-lock'
import { armStayLookGuard, armStayLookGuardNow, expectNoStayLookFaults, stayLookFaults } from './stay-look-guard'
import { keepSocket } from './threads-hold-page'
import { dropFakes } from './route-teardown'
import { stopOverlaps, watchOverlaps } from './card-overlap-watch'
import { framesDrawn } from './thread-close-motion-helpers'

/** Registers the walk of the old cards for these widths: its hooks, its cases, its guard check (390). */
export function oldCardsSuite(widths: readonly number[]): void {
  const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
  const PROJECT = `Potting shed ${widths.join(' ')} ${STAMP}`
  const STILLS = process.env.OLD_CARDS_STILLS ?? 'test-results/request-view-old-cards'
  const made: string[] = []
  let releaseServer: RestoreServerFlags | undefined
  let walnutHomeOfRun = ''
  const ids = { lead: '', below: '' }
  const ABOVE = 'th-0c0000000a1'
  const PRESSED = 'th-0c0000000a2'
  const NEXT = 'th-0c0000000a3'
  /** The lead's own thread the real-server walk asks a real approval on (its work is the task below). */
  const REAL = 'th-0c0000000c1'
  let cwdOfRun = ''

  test.describe.configure({ mode: 'serial' })
  test.setTimeout(300_000)
  // Its approval cases read the approvals routes (answered in the page): the corner is this file's alone meanwhile.
  holdApprovalsLock('file')
  // The 2026-12-11 03:10Z amendment's guard over every press on the new screen's old cards (stay-look-guard.ts).
  test.beforeEach(async ({ page }) => { await armStayLookGuard(page) })
  // Then the page's routes go before it closes: a GET of the lead's threads still in flight in serve's
  // route.fetch failed a passed case with "Target page, context or browser has been closed" and stopped
  // the serial file (round 16, case 10 at 1440 px). dropFakes waits for none and lets no write past.
  test.afterEach(async ({ page }) => {
    try { await expectNoStayLookFaults(page) } finally { await dropFakes(page) }
  })

  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000)
    if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
    const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
    walnutHomeOfRun = walnutHome
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Repot the seedlings ${STAMP}`, project: PROJECT, source: 'local' })).task.id
    made.push(ids.below)
    ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
    made.push(ids.lead)
    // One thread of the lead's own, so its list is drawn as the new screen's groups.
    const own = {
      id: 'th-0c0000000b1', title: `Compost turn ${STAMP}`, titled: true, state: 'answered', tno: 31, createdAt: at(90), updatedAt: at(30),
      messages: [{ id: 'tm-0c00b001', at: at(90), text: 'Is the compost ready to turn?', via: 'chat', readsNothing: true, req: 11, round: 'A',
        replies: [{ name: 'A1', at: at(30), filedAt: at(30), kind: 'update', text: 'Turned it this morning; it is warm inside.', from: 'answer' }] }],
    }
    // The real-server walk's thread: the task below works for it, nothing on it is his until an approval comes.
    const real = {
      id: REAL, title: `Seed order ${STAMP}`, titled: true, state: 'working', tno: 32, createdAt: at(80), updatedAt: at(20), tasks: [ids.below],
      messages: [{ id: 'tm-0c00c001', at: at(80), text: 'Order the basil seeds.', via: 'chat', answer: { text: 'Ordering them now.', at: at(20) }, readAt: at(19) }],
    }
    fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [own, real] }))
    cwdOfRun = `${fixtureRoot}/projects/walnut`
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
    await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  })

  test.beforeEach(async ({ request }) => {
    releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_pop_up: true })
  })
  test.afterEach(async ({ request }) => {
    await releaseServer?.(request)
    releaseServer = undefined
  })
  test.afterAll(async ({ request }) => {
    for (const id of made) await removeTask(request, id)
  })

  /** `approval`: the lead's own thread an approval waits on, its choice his too; `approval-only`: nothing else on it is his. */
  type Kind = 'needs' | 'carries' | 'approval' | 'approval-only'
  /** The invented approval the lead's own thread PRESSED waits on (kind 'approval'): its task is the task below, which only that thread names. */
  const APPROVAL_ID = 'ap-0c0000000001'
  /** The approval that arrives mid-test on the same thread (serve's `arrive`), after the page drew the first. */
  const LATER_ID = 'ap-0c0000000002'
  function approval(id = APPROVAL_ID): Record<string, unknown> {
    const what = id === APPROVAL_ID ? `Send the seed order to the garden centre ${STAMP}` : `Pay for the seed order ${STAMP}`
    return {
      id, what, digest: `dg-${id.slice(3)}`, mode: 'tap', status: 'pending',
      requester: { host: '__local__', taskId: ids.below, taskTitle: `Repot the seedlings ${STAMP}` },
      context: { why: 'The basil seedlings need new pots before Friday.' },
      createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    }
  }
  /** The lead's own thread an approval waits on (its work is the task below): drawn with its old card for the approval's keys. */
  function waitsOnApproval(id: string, title: string, minAgo: number, only = false): Record<string, unknown> {
    const ask = `${title}: clay pots or wooden crates?`
    if (only) {
      return { id, title: `${title} ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(minAgo), tasks: [ids.below],
        messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `Order the seeds for the ${title.toLowerCase()}.`, via: 'chat', readAt: at(minAgo), answer: { text: 'Ordering them now.', at: at(minAgo), readAt: at(minAgo) } }] }
    }
    return { id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(minAgo), needsAt: at(minAgo), tasks: [ids.below], reply: ask, ask,
      options: [{ id: 'o-clay', label: 'Clay pots', recommended: true }, { id: 'o-wood', label: 'Wooden crates' }],
      messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `How should the ${title.toLowerCase()} be potted?`, via: 'chat' }] }
  }
  /** A thread of the task below popped up on the lead: waiting on his choice, or carrying its result for his thread (Acknowledge). */
  function popped(id: string, title: string, kind: Kind, minAgo: number): Record<string, unknown> {
    // Beside an approval's thread, its neighbours are of another task below (one the server cannot read), so the approval names only that thread.
    const owner = kind === 'approval' || kind === 'approval-only' ? { task_id: 'mx9other-0001', title: 'mx9other-0001' } : { task_id: ids.below, title: `Repot the seedlings ${STAMP}` }
    const base = { id, title: `${title} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(minAgo), owner }
    const ask = `${title}: clay pots or wooden crates?`
    return kind !== 'carries'
      ? { ...base, state: 'needs', needsAt: at(minAgo), reply: ask, ask, options: [{ id: 'o-clay', label: 'Clay pots', recommended: true }, { id: 'o-wood', label: 'Wooden crates' }],
          messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `How should the ${title.toLowerCase()} be potted?`, via: 'chat' }] }
      : { ...base, state: 'answered', carries: 'th-0c0000000b1', reply: `The ${title.toLowerCase()} are in clay pots now.`,
          messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `Pot the ${title.toLowerCase()}?`, via: 'chat', answer: { text: `The ${title.toLowerCase()} are in clay pots now.`, at: at(minAgo) } }] }
  }
  /** As the server files his press: no longer a thread popped up here (its owner gone from the row), the node's turn. */
  function filedOf(t: Record<string, unknown>, how: 'words' | 'ack' | 'snooze'): Record<string, unknown> {
    const { owner: _o, needsAt: _n, ask: _a, options: _p, carries: _c, ...rest } = t
    return {
      ...rest, state: 'waiting', updatedAt: new Date().toISOString(),
      // The server's record of his Acknowledge (thread-ack-undo.ts ackUndo: its time and the boxes it named, none for the card's own), which its Undo names.
      ...(how === 'ack' ? { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' }, ackUndo: [{ at: new Date().toISOString(), boxes: [] }] } : {}),
      ...(how === 'snooze' ? { snoozed: { until: new Date(Date.now() + 2 * 3600_000).toISOString(), at: new Date().toISOString(), by: 'human' } } : {}),
    }
  }

  /** The lead's Threads with three popped threads; each write to PRESSED answered as filed, and read so from then on. */
  async function serve(page: Page, kind: Kind, opts: { refuse?: number; alone?: boolean; undo?: { refuse?: true }; lateMs?: number } = {}): Promise<{ writes: () => number; arrive: () => Promise<void>; settle: () => Promise<void>; answerUndo: () => void; answerPress: () => void }> {
    const approves = kind === 'approval' || kind === 'approval-only'
    let pressed = approves ? waitsOnApproval(PRESSED, 'Basil seedlings', 4, kind === 'approval-only') : popped(PRESSED, 'Basil seedlings', kind, 4)
    let writes = 0
    // `undo`: his Undo's write is answered only once the test lets it (answerUndo), as on a host busy for longer than the test looks.
    let answerUndo = () => {}
    const undoHeld = new Promise<void>((r) => { answerUndo = r })
    // `lateMs`: his press's own write is answered that late (QA measured 2.5 s on a busy host), or once the test lets it go (answerPress, its cleanup).
    let answerPress = () => {}
    const pressHeld = new Promise<void>((r) => { answerPress = r })
    // The invented approvals as a server would list them, each until he answers it in the page.
    const listed = approves ? [APPROVAL_ID] : []
    // His answer is answered here as a server files it (the test server never sees the approval or the answer).
    const answered = new Set<string>()
    if (approves) {
      await page.route('**/api/v1/approvals**', async (route: Route) => {
        const req = route.request()
        if (req.method() === 'GET') return route.fulfill({ json: { approvals: listed.filter((id) => !answered.has(id)).map((id) => approval(id)), askMe: true } })
        const id = listed.find((x) => req.url().includes(`/${x}/`))
        if (req.method() === 'POST' && id) {
          writes++
          // His first answers refused (`refuse`), as a server refuses one whose request changed meanwhile.
          if (writes <= (opts.refuse ?? 0)) return route.fulfill({ status: 409, json: { error: 'The seed order changed since it was shown.' } })
          const decision = (req.postDataJSON() as { decision: 'approve' | 'deny' }).decision
          answered.add(id)
          return route.fulfill({ json: { approval: { ...approval(id), status: decision === 'approve' ? 'approved' : 'denied', answer: { decision, at: new Date().toISOString(), mode: 'tap', device: { name: 'Chromium', kind: 'web' } } } } })
        }
        return route.continue()
      })
      // The page's socket, so an approval can arrive mid-test as the server tells one (approval:changed).
      await keepSocket(page)
    }
    /** A second approval on the same thread arrives, told to the page as the server tells it (QA r3 did it with a real POST). */
    const arrive = async () => {
      listed.push(LATER_ID)
      await page.evaluate((a) => {
        const sock = (window as Window & { holdTestSocket?: WebSocket }).holdTestSocket
        sock?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'approval:changed', data: { approval: a } }) }))
      }, approval(LATER_ID))
    }
    /** The approval answered on another device, told to the page as the server tells it: nothing of his on this page. */
    const settle = async () => {
      answered.add(APPROVAL_ID)
      await page.evaluate((a) => {
        const sock = (window as Window & { holdTestSocket?: WebSocket }).holdTestSocket
        sock?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'approval:changed', data: { approval: a } }) }))
      }, { ...approval(APPROVAL_ID), status: 'approved', answer: { decision: 'approve', at: new Date().toISOString(), mode: 'tap', device: { name: 'Phone', kind: 'ios' } } })
    }
    // `alone`: the pressed card is the section's only one (its last card's move, UI review r2 blocker 1).
    const list = () => (opts.alone ? [pressed] : [popped(ABOVE, 'Tomato seedlings', kind, 2), pressed, popped(NEXT, 'Pepper seedlings', kind, 6)])
    await page.route(`**/api/v1/tasks/${ids.lead}/threads**`, async (route: Route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname.endsWith('/threads')) {
        const res = await fetchWholeThreads(route)
        const body = await res.json() as { threads?: unknown[] }
        return route.fulfill({ response: res, json: { ...body, threads: [...(body.threads ?? []), ...list()] } })
      }
      const data = req.postDataJSON() as Record<string, unknown> | null
      // His reply or choice on a thread of a task below (replyOnOrgThread).
      if (req.method() === 'POST' && url.pathname.endsWith('/threads') && data?.thread === PRESSED) {
        writes++
        const message = { id: 'tm-0c0his01', at: new Date().toISOString(), text: String(data.text), via: 'chat' }
        pressed = filedOf(pressed, 'words')
        pressed = { ...pressed, messages: [...(pressed.messages as unknown[]), message] }
        return route.fulfill({ json: { thread: pressed, message } })
      }
      if (req.method() === 'PATCH' && url.pathname.endsWith(`/threads/${PRESSED}`)) {
        writes++
        // His Undo (the snooze taken off, or an unack): `undo` answers it late, as a busy host does, or refuses it.
        const undoes = !!data && (('snooze' in data && data.snooze === '') || 'unack' in data)
        if (undoes && opts.undo) {
          await undoHeld
          if (opts.undo.refuse) return route.fulfill({ status: 500, json: { error: 'The potting shed is locked.' } })
        }
        // Taken back: the thread as it was before his press (the server's answer to an Undo, thread-ack-undo.ts).
        if (undoes) { pressed = popped(PRESSED, 'Basil seedlings', kind, 4); return route.fulfill({ json: { thread: pressed } }) }
        if (opts.lateMs) await Promise.race([pressHeld, new Promise((r) => setTimeout(r, opts.lateMs))])
        pressed = filedOf(pressed, data && 'snooze' in data ? 'snooze' : 'ack')
        return route.fulfill({ json: { thread: pressed } })
      }
      return route.continue()
    })
    return { writes: () => writes, arrive, settle, answerUndo, answerPress }
  }

  async function openLeadThreads(page: Page, width: number): Promise<Locator> {
    // A phone has no sidebar: the Org page is opened wide, then the window narrowed (as thread-request-view-qa.spec.ts does).
    await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, [...PROD, 'threads_request_view'], [])
    await loadHome(page)
    await page.getByTestId('sidebar-org').click()
    await expect(page.getByTestId('org-page')).toBeVisible()
    const key = `project:${PROJECT.trim().toLowerCase()}`
    await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
    const detail = page.getByTestId('org-detail')
    await expect(detail).toHaveAttribute('data-key', key)
    if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
    const view = page.getByTestId('org-rail').locator('[data-testid="org-requests"][data-view="list"]')
    await expect(view).toBeVisible({ timeout: 30_000 })
    if (width < 800) await page.setViewportSize({ width, height: 844 })
    return view
  }

  const oldCard = (view: Locator, id: string) => view.getByTestId('org-request-old').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  /** Where a card stands (its top and height, in the page's coordinates, so a scroll of the list moves nothing). */
  const placeOf = (card: Locator) => card.evaluate((el) => { const r = el.getBoundingClientRect(); const box = el.closest('.org-requests')!.getBoundingClientRect(); return { top: Math.round(r.top - box.top), height: Math.round(r.height) } })

  /** The view of the box the section scrolls in (the first box above it that scrolls), in window px, and its scroll. */
  const listViewOf = (view: Locator) => view.evaluate((el) => {
    let box: HTMLElement = el.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    const v = box.getBoundingClientRect()
    return { top: v.top, bottom: v.top + box.clientHeight, scrollTop: box.scrollTop, max: box.scrollHeight - box.clientHeight }
  })
  /** Every frame from now for `ms`: the most the list's box was scrolled from where it stood (px). */
  const watchScroll = (view: Locator, ms: number) => view.evaluate((el, ms) => {
    let box: HTMLElement = el.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    const at = box.scrollTop
    const w = window as unknown as { __scrolled?: number }
    w.__scrolled = 0
    const end = performance.now() + ms
    const tick = () => { w.__scrolled = Math.max(w.__scrolled ?? 0, Math.abs(box.scrollTop - at)); if (performance.now() < end) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }, ms)
  const scrolledOf = (page: Page) => page.evaluate(() => Math.round((window as unknown as { __scrolled: number }).__scrolled))

  /** The rows the frame watch reads (card-overlap-watch.ts): the section's cards, fold rows and copies, and the request groups' cards. */
  const LIST_ROWS = '[data-testid="org-request-old"] > ul > li, [data-testid="org-request-thread"]'
  const LIST_SCOPE = '[data-testid="org-rail"] [data-testid="org-requests"][data-view="list"]'

  /** A still of the side panel as he sees it (the section scrolls inside it). */
  async function still(page: Page, name: string): Promise<void> {
    fs.mkdirSync(STILLS, { recursive: true })
    await page.getByTestId('org-rail').screenshot({ path: `${STILLS}/${name}.png` })
  }

  /**
   * Every frame from now for `ms`: how far the card's top and height and the next card's top strayed
   * from where they stood (px), read in the page so no frame between two reads is missed.
   */
  async function watchPlace(page: Page, ids: { card: string; next: string }, ms: number): Promise<void> {
    await page.evaluate(([card, next, ms]) => {
      const sel = (id: string) => `[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${id}"]`
      const place = (id: string) => { const el = document.querySelector<HTMLElement>(sel(id)); const box = el?.closest('.org-requests')?.getBoundingClientRect(); const r = el?.getBoundingClientRect(); return el && box && r ? { top: r.top - box.top, height: r.height } : null }
      const a0 = place(card)!
      const b0 = place(next)!
      const w = window as unknown as { __placeDrift?: { card: number; height: number; next: number; gone: number } }
      const d = (w.__placeDrift = { card: 0, height: 0, next: 0, gone: 0 })
      const end = performance.now() + ms
      const tick = () => {
        const a = place(card)
        const b = place(next)
        if (!a || !b) d.gone++
        else { d.card = Math.max(d.card, Math.abs(a.top - a0.top)); d.height = Math.max(d.height, Math.abs(a.height - a0.height)); d.next = Math.max(d.next, Math.abs(b.top - b0.top)) }
        if (performance.now() < end) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, [ids.card, ids.next, ms] as const)
  }
  const driftOf = (page: Page) => page.evaluate(() => (window as unknown as { __placeDrift: { card: number; height: number; next: number; gone: number } }).__placeDrift)

  /**
   * Every frame from now for `ms`, in the box that really scrolls (the list's own .org-requests sizes to its rows,
   * so a growth above and the scroll that answers it move it too, and placeOf reads nothing): how far the content
   * above the card grew or shrank (its top in the scrolled content) and the most the box's total height changed (px).
   * QA 1215e: Chromium's own scroll anchoring hid a 38 px growth above (nothing moved on screen); WebKit's total
   * height jumped by 7,000 to 28,000 px after Snooze and Choose.
   */
  async function watchContent(page: Page, id: string, ms: number): Promise<void> {
    await page.evaluate(([id, ms]) => {
      const card = document.querySelector<HTMLElement>(`[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${id}"]`)!
      let box: HTMLElement = card.parentElement!
      while (box !== document.body && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
      const above = () => card.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
      const a0 = above()
      const h0 = box.scrollHeight
      const w = window as unknown as { __content?: { above: number; total: number } }
      const d = (w.__content = { above: 0, total: 0 })
      const end = performance.now() + ms
      const tick = () => {
        if (card.isConnected) { d.above = Math.max(d.above, Math.abs(above() - a0)); d.total = Math.max(d.total, Math.abs(box.scrollHeight - h0)) }
        if (performance.now() < end) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, [id, ms] as const)
  }
  const contentOf = (page: Page) => page.evaluate(() => { const c = (window as unknown as { __content: { above: number; total: number } }).__content; return { above: Math.round(c.above), total: Math.round(c.total) } })
  /** The most the list's total height may change while a press stays (px): a label's part of a line, never a hidden block. */
  const TOTAL_BOUND_PX = 4

  /** `says`: the word the stay says for the press (web/src/components/org/stay-words.ts). */
  /** `key`: what his press is on, in his sight before he presses it (else Playwright's click scrolls the list to it first, which the every-frame scroll check would count). */
  interface Act { name: string; kind: Kind; writes: boolean; key: (card: Locator) => Locator; prep?: (card: Locator) => Promise<void>; press: (card: Locator, page: Page) => Promise<void>; greys?: (card: Locator) => Locator; undoes?: true; says?: string }
  /** Where the Undo would be on a press no Undo takes back (web/src/components/org/stay-words.ts NO_UNDO_WORDS). */
  const NO_UNDO_WORDS = "Can't be undone"
  /** His answer greys that approval alone while the card's choice is still his (review M1): drawn as at his press (M2). */
  const heldApproval = (card: Locator) => card.locator('[data-testid="thread-approval"][data-approval-held][data-ack-stay-box]')
  /** Every key an old card of a task below offers him (the guard over every press kind is the unit test named above). */
  const ACTS: readonly Act[] = [
    // An invented approval on the lead's own thread: Approve, Deny, and "Approve, and stop asking me" (the switch's write answered in the page, never made).
    { name: 'approve', kind: 'approval', writes: true, key: (card) => card.getByTestId('thread-approval').getByTestId('approval-approve'), greys: heldApproval, press: async (card) => { await card.getByTestId('thread-approval').getByTestId('approval-approve').click() } },
    { name: 'deny', kind: 'approval', writes: true, key: (card) => card.getByTestId('thread-approval').getByRole('button', { name: 'Deny', exact: true }), greys: heldApproval, press: async (card) => { await card.getByTestId('thread-approval').getByRole('button', { name: 'Deny', exact: true }).click() } },
    { name: 'stop-asking', kind: 'approval', writes: true, key: (card) => card.getByTestId('thread-approval').getByTestId('approval-stop-asking'), greys: heldApproval, press: async (card, page) => {
      await page.route('**/api/config', async (route) => (route.request().method() === 'PUT' ? route.fulfill({ json: { ok: true } }) : route.fallback()))
      await card.getByTestId('thread-approval').getByTestId('approval-stop-asking').click()
    } },
    // Nothing else on the card is his: it greys whole, the approval drawn in it as at his press.
    { name: 'approve-only', kind: 'approval-only', writes: true, key: (card) => card.getByTestId('thread-approval').getByTestId('approval-approve'), press: async (card) => { await card.getByTestId('thread-approval').getByTestId('approval-approve').click() } },
    // From the dialog its title opens (mounted under App, outside the card): the card greys all the same (review M3).
    { name: 'approve-in-dialog', kind: 'approval-only', writes: true, key: (card) => card.getByTestId('thread-approval').getByTestId('approval-what'), press: async (card, page) => {
      await card.getByTestId('thread-approval').getByTestId('approval-what').click()
      await page.getByTestId('approval-dialog').getByTestId('approval-approve').click()
    } },
    { name: 'option', kind: 'needs', writes: true, key: (card) => card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' }), press: async (card) => { await card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' }).click() } },
    { name: 'reply', kind: 'needs', writes: true, says: 'Replied', key: (card) => card.getByTestId('org-thread-popped-send').first(), press: async (card) => {
      const box = card.getByTestId('org-thread-popped-input').first()
      await box.click()
      await box.pressSequentially('Use the crates by the water butt')
      await card.getByTestId('org-thread-popped-send').first().click()
    } },
    // His Follow up on an answer he read (the card's own field on a card that carries one): his words, no Undo.
    // Typed before the watch starts: at 390 px the narrow field grows a line per word as he types (128 px),
    // which is his typing, not the stay; the press is the send.
    // Its stay says "Followed up", as the field says Follow up, never "Replied" (2026-12-12 walk).
    { name: 'follow-up', kind: 'carries', writes: true, says: 'Followed up', key: (card) => card.getByTestId('org-thread-popped-send').first(), prep: async (card) => {
      const box = card.getByTestId('org-thread-popped-input').first()
      await box.click()
      await box.pressSequentially('Water them twice a week')
    }, press: async (card) => { await card.getByTestId('org-thread-popped-send').first().click() } },
    { name: 'acknowledge', kind: 'carries', writes: true, undoes: true, key: (card) => card.getByTestId('org-thread-ack'), press: async (card) => { await card.getByTestId('org-thread-ack').click() } },
    { name: 'snooze', kind: 'needs', writes: true, undoes: true, key: (card) => card.getByTestId('org-thread-snooze'), press: async (card, page) => {
      await card.getByTestId('org-thread-snooze').click()
      await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
    } },
  ]

  /** Where the focus is after a press on the card `id`: its own label, a card head in or out of the view that really scrolls, or elsewhere. */
  const focusPlace = (page: Page, id: string): Promise<string> => page.evaluate((id) => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return 'the page'
    const card = el.closest<HTMLElement>('[data-testid="org-thread"]')
    if (card?.dataset.threadId === id) return el.closest('[data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"]') ? 'own label' : `in the card: ${el.dataset.testid ?? el.tagName}`
    if (el.matches('[data-testid="org-thread-head"]')) {
      // The box that really scrolls (the list's own .org-requests sizes to its rows: overflow-x hidden makes its overflowY auto).
      let box: HTMLElement = el.parentElement!
      while (box !== document.body && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
      const r = el.getBoundingClientRect(); const v = box.getBoundingClientRect()
      return r.top >= v.top && r.bottom <= v.bottom ? 'a head in view' : 'a head out of view'
    }
    return `elsewhere: ${el.dataset.testid ?? el.tagName}`
  }, id)

  /**
   * Where the focus settles after a press on the card `id` (focusPlace): read every other frame until it holds the
   * same place, not the page, for 5 reads in a row. A focus left on the page never settles, so the poll fails with it.
   */
  const settledFocus = async (page: Page, id: string): Promise<string> => {
    let last = ''
    let same = 0
    await expect.poll(async () => {
      const at = await focusPlace(page, id)
      same = at === last ? same + 1 : 0
      last = at
      await framesDrawn(page, 2)
      return same >= 5 && at !== 'the page' ? 'settled' : `${at} (${same + 1} reads)`
    }, { message: 'the focus settles on one place, never the page', timeout: 30_000 }).toBe('settled')
    return last
  }

  /** The card's own label (ack-stay-focus.ts OWN_LABEL): its Undo or Reopen, its slot, its word, "Undone". */
  const OWN_LABEL = '[data-testid="thread-ack-stay-undo"], [data-testid="thread-stay-reopen"], [data-testid="thread-ack-stay-slot"], [data-testid="thread-ack-stay-label"], [data-testid="thread-stay-undone"]'

  /**
   * After any Undo of his on an old card (his x, his Snooze, his Acknowledge): his Undo key went with the grey, so
   * the focus stays on the card's own label, never the page (review ov6 r1 m1; QA 1215e: after Close's Undo it
   * fell to the page at every width and engine, while Snooze's and Acknowledge's stayed in the card). Every Undo
   * of this file is checked through here.
   */
  const expectFocusOnOwnLabel = (card: Locator) => expect.poll(() => card.evaluate((el, own) => { const a = document.activeElement; return !!a && a !== document.body && el.contains(a) && !!a.closest(own) }, OWN_LABEL), 'the focus on the card\'s own label after his Undo').toBe(true)

  for (const width of ([1440, 800, 390] as const).filter((w) => widths.includes(w))) {
    for (const a of ACTS) {
      test(`on, ${width} px: ${a.name} on an old card greys it in place for the stay, then it leaves`, async ({ page }) => {
        const served = await serve(page, a.kind)
        const view = await openLeadThreads(page, width)
        const card = oldCard(view, PRESSED)
        await expect(card).toBeVisible({ timeout: 30_000 })
        await card.scrollIntoViewIfNeeded()
        await still(page, `${width}-${a.name}-1-before`)
        await a.prep?.(card)
        // The key he presses in his sight first, as he sees it: else Playwright's click scrolls the list to it
        // (Follow up, 7 px at 1440 and 14 at 390: the driver's scroll, logged before any script of the page ran,
        // no writer of scrollTop and no change of height), which the scroll check below would count.
        await a.key(card).scrollIntoViewIfNeeded()
        await framesDrawn(page, 2)
        await watchPlace(page, { card: PRESSED, next: NEXT }, 4_000)
        await watchContent(page, PRESSED, 4_000)
        // From his press on, the list is never scrolled for the stay (the task owner, 2026-12-14: "no change just
        // grey out overlay"; QA saw 32 to 39 px on Choose and Reply at 800 px): read every frame for the 4 s.
        await watchScroll(view, 4_000)
        await a.press(card, page)
        await expect(a.greys?.(card) ?? card, 'greyed in place').toHaveAttribute(a.greys ? 'data-ack-stay-box' : 'data-ack-stay', '', { timeout: 2_000 })
        if (a.writes) await expect.poll(served.writes, { timeout: 10_000 }).toBeGreaterThan(0)
        await still(page, `${width}-${a.name}-2-pressed`)
        // The server filed it as no card of this section, the node's turn: every frame, the card holds its place and height, and the card below it stays.
        await page.waitForTimeout(4_200)
        const drift = await driftOf(page)
        expect(drift.gone, 'never out of the section').toBe(0)
        expect(drift, 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
        // Nothing above it grows (not only nothing moves on screen: an engine's anchoring can hide a growth), and the list's
        // total height holds (QA 1215e items 2 and 3).
        const content = await contentOf(page)
        expect(content.above, 'the content above the card, in the box that scrolls (px, every frame for 4 s)').toBe(0)
        expect(content.total, `the list's total height (px, every frame for 4 s; at most ${TOTAL_BOUND_PX})`).toBeLessThanOrEqual(TOTAL_BOUND_PX)
        // The focus after a press that greys the card whole (the task owner, 2026-12-14; QA: on the page after his
        // Follow up): main's rule, on to the head of the next card he can act on (ack-stay-focus.ts focusOnward),
        // here only one in his view, else on this card's own label; never the page, never another card's field.
        // An answered approval while the card's choice is still his: the same rule from its box, its own label
        // the held box's (review ov6 r3 B1: the box drawn anew at his press left the focus on the page).
        if (['approve', 'deny', 'stop-asking', 'option', 'reply', 'follow-up', 'acknowledge'].includes(a.name)) {
          const at = await focusPlace(page, PRESSED)
          expect(['own label', 'a head in view'], `the focus after his ${a.name}: ${at}`).toContain(at)
        }
        // The menu's pick of a Snooze or the dialog of an approval is drawn over the list: its own scroll counts too.
        expect(await scrolledOf(page), 'the list never scrolled by itself (px, every frame for 4 s)').toBe(0)
        await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${PRESSED}"]`), 'never drawn in a group meanwhile').toHaveCount(0)
        // Nothing appears beside it either: a Snooze held here draws no Snoozed group until the stay ends (ov6i).
        await expect(view.getByTestId('org-request-snoozed-toggle'), 'no Snoozed group meanwhile').toHaveCount(0)
        await expect(card.getByTestId('thread-ack-stay-label')).toBeVisible()
        if (a.says) await expect(card.getByTestId('thread-ack-stay-label'), 'the stay says what he did').toContainText(a.says)
        // The stay's keys in his sight (2026-12-12 UI review r2, blocker 2): a press he can take back has its
        // Undo whole inside the window; one no Undo takes back (his choice, his words, his answer to an
        // approval) says so in words where the Undo would be, never a key that is only missing.
        const labelled = a.greys?.(card) ?? card
        if (a.undoes) await expect(labelled.getByTestId('thread-ack-stay-undo'), 'its Undo inside his view').toBeInViewport({ ratio: 1 })
        else {
          await expect(labelled.getByTestId('thread-ack-stay-final'), 'says it cannot be undone').toHaveText(NO_UNDO_WORDS)
          // Brought into his view by the same rule as an Undo (2026-12-12: at 390 px an approval's stay sat below the view).
          await expect(labelled.getByTestId('thread-ack-stay-label'), 'its status inside his view').toBeInViewport({ ratio: 1 })
          await expect(labelled.getByTestId('thread-ack-stay-final'), 'its "Can\'t be undone" inside his view').toBeInViewport({ ratio: 1 })
        }
        await expect(labelled.getByTestId('thread-ack-stay-final'), 'one way or the other').toHaveCount(a.undoes ? 0 : 1)
        // His own scroll of the list moves the label with its card, wherever it was drawn (stay-label.tsx StayLabel:
        // a label out of his view is drawn in the card's root at his press, never fixed to the window).
        if (a.undoes) {
          const undo = labelled.getByTestId('thread-ack-stay-undo')
          const onCard = () => undo.evaluate((el) => { const c = el.closest('[data-testid="org-thread"]')!.getBoundingClientRect(); const u = el.getBoundingClientRect(); return { dy: Math.round(u.top - c.top), dx: Math.round(u.left - c.left) } })
          const was = await onCard()
          const list = await listViewOf(view)
          // Up when he can, else down: a list that does not scroll at all leaves nothing to check.
          const by = list.scrollTop >= 40 ? -40 : list.max - list.scrollTop >= 40 ? 40 : 0
          console.log(`SCROLL-CHECK ${width} ${a.name}: ${by ? `ran, by ${by} px` : 'not run, the list cannot scroll 40 px'}`)
          if (by) {
            const at = await card.boundingBox()
            await page.mouse.move(at!.x + at!.width / 2, Math.max(at!.y, list.top) + 20)
            await page.mouse.wheel(0, by)
            await expect.poll(async () => (await listViewOf(view)).scrollTop, 'his scroll went').not.toBe(list.scrollTop)
            await framesDrawn(page, 2)
            expect(await onCard(), 'the Undo where it was on its card after his scroll').toEqual(was)
            await page.mouse.wheel(0, -by)
            await framesDrawn(page, 2)
          }
        }
        // A decision greyed whole keeps its choices in sight, as keys that are off (UI review r2, medium):
        // the stay-look guard holds their look (the family's off grey), this their words.
        if (a.kind === 'needs') {
          for (const label of ['Clay pots', 'Wooden crates']) {
            const option = card.getByTestId('org-answer-option').filter({ hasText: label })
            await expect(option, `its choice "${label}" in sight`).toBeVisible()
            await expect(option).toHaveAttribute('aria-disabled', 'true')
          }
        }
        // The head says one status whole (UI review r2: "Appr..." in the head beside "Approved" below).
        const word = card.locator('.org-thread-state-stay > span')
        if (a.kind === 'approval-only') await expect(word, 'the head says the stay\'s word').toHaveCount(1)
        if (await word.count()) expect(await word.evaluate((el) => el.scrollWidth - el.clientWidth), 'the head\'s word read whole, never cut').toBeLessThanOrEqual(0)
        // Drawn as at his press, never an empty box (review M2): the request he answered is still there to read.
        if (a.kind !== 'needs' && a.kind !== 'carries') await expect(card.getByTestId('thread-approval').getByTestId('approval-what')).toContainText('Send the seed order')
        if (a.greys) {
          // Only that approval greys: the card's own choice is still his (review M1).
          await expect(card).not.toHaveAttribute('data-ack-stay', '')
          await expect(a.greys(card).getByTestId('thread-ack-stay-label')).toContainText(a.name === 'deny' ? 'Denied' : 'Approved')
        }
        await still(page, `${width}-${a.name}-3-stay`)
        // The stay's end lets it go (the clock moved past it, as thread-ack-stays.spec.ts does).
        expect(await endTimer(page)).toBeGreaterThan(0)
        await expect(card, 'gone from the section once the stay ends').toHaveCount(0, { timeout: 10_000 })
        // His Snooze is drawn where snoozed threads are once the stay let it go, not before.
        if (a.name === 'snooze') await expect(view.getByTestId('org-request-snoozed-toggle'), 'in Snoozed once the stay ends').toHaveCount(1)
        await still(page, `${width}-${a.name}-4-after`)
      })
    }

    test(`on, ${width} px: after his Approve on a card whose choice is still his, the choice greys it in place`, async ({ page }) => {
      const served = await serve(page, 'approval')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
      await expect(heldApproval(card)).toBeVisible({ timeout: 2_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      const was = await placeOf(card)
      // The lead's own thread: his choice goes to the lead's session as his words (the test server's own path, not the mocked route).
      await card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' }).click()
      await expect(card.locator('[data-testid="thread-ack-stay-label"]').filter({ hasText: 'Chose' })).toBeVisible({ timeout: 5_000 })
      expect((await placeOf(card)).top).toBe(was.top)
      await still(page, `${width}-approve-then-option`)
    })

    test(`on, ${width} px: an Approve the server refuses says so on the card, which can be pressed again (review M-B)`, async ({ page }) => {
      const served = await serve(page, 'approval-only', { refuse: 1 })
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      const was = await placeOf(card)
      await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      // Refused: never "Approved"; the card is live in its place, the refusal said on it, its keys live.
      await expect(card.getByTestId('thread-approval').locator('.approval-error')).toContainText('changed since it was shown', { timeout: 5_000 })
      await expect(card).not.toHaveAttribute('data-ack-stay', '')
      await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
      expect((await placeOf(card)).top).toBe(was.top)
      await still(page, `${width}-refused-1-error`)
      await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(2)
      expect((await placeOf(card)).top).toBe(was.top)
      await still(page, `${width}-refused-2-approved`)
    })

    test(`on, ${width} px: "Approve, and stop asking me" whose switch cannot be turned off says so on the greyed card (review M-B)`, async ({ page }) => {
      const served = await serve(page, 'approval-only')
      const view = await openLeadThreads(page, width)
      // After the page's own routes (preparePage routes the config too): the switch's write refused here, never made.
      await page.route('**/api/config', async (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'The settings file is read only.' } }) : route.fallback()))
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      await card.getByTestId('thread-approval').getByTestId('approval-stop-asking').click()
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      // Approved (true), greyed whole in place; the switch's failure is read on it, never hidden under the picture.
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
      await expect(card.getByTestId('thread-approval').locator('.approval-error')).toContainText('could not be turned off', { timeout: 5_000 })
      // The keys of the approval drawn as at his press are hidden under the grey (review L-d).
      await expect(card.getByTestId('thread-approval').getByTestId('approval-approve')).toBeHidden()
      await still(page, `${width}-stop-asking-failed`)
    })

    test(`on, ${width} px, the real server: his Approve greys the card in place; the node's words after it end the grey, never its place`, async ({ page, request }) => {
      test.skip(width !== 800, 'one walk: the server paths are the same at every width')
      // A real approval from the task below's own session (no route answered in the page).
      const { sessionId } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: cwdOfRun, message: 'snapshot-clean-turn:Started.', taskId: ids.below })
      const asked = await request.post('/api/v1/approvals', { data: { what: `Send the seed order to the garden centre ${STAMP}`, why: 'The basil needs sowing this week.' }, headers: { 'x-walnut-caller-sid': sessionId } })
      expect(asked.ok(), await asked.text()).toBe(true)
      const askedId = ((await asked.json()) as { approval: { id: string } }).approval.id
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, REAL)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      await still(page, `${width}-real-1-before`)
      await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
      await expect(card, 'greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
      // Settled on the server: no approval waits on the thread now, and the card is still in the section, greyed.
      await expect.poll(async () => ((await (await request.get('/api/v1/approvals')).json()) as { approvals?: Array<{ id: string }> }).approvals?.some((a) => a.id === askedId) ?? false, { timeout: 15_000 }).toBe(false)
      await page.waitForTimeout(3_000)
      await expect(card).toHaveAttribute('data-ack-stay', '')
      await still(page, `${width}-real-2-stay`)
      // A second approval comes on the card greyed whole: news for him (review M-C). Its grey ends, the card
      // keeps its place, and the new approval is drawn live and answered there.
      // Its place in the section: the old cards' order (the new approval may scroll the list to it: useRevealApprovalThreads).
      const order = () => view.getByTestId('org-request-old').locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
      const placed = await order()
      const again = await request.post('/api/v1/approvals', { data: { what: `Pay for the seed order ${STAMP}`, why: 'The garden centre wants it before Friday.' }, headers: { 'x-walnut-caller-sid': sessionId } })
      expect(again.ok(), await again.text()).toBe(true)
      const againId = ((await again.json()) as { approval: { id: string } }).approval.id
      await expect(card, 'the new approval ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
      const fresh = card.locator(`[data-testid="thread-approval"][data-approval-id="${againId}"]`)
      await expect(fresh).toContainText('Pay for the seed order')
      expect(await order(), 'in its place').toEqual(placed)
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${REAL}"]`)).toHaveCount(0)
      await still(page, `${width}-real-2b-new-approval`)
      await fresh.getByTestId('approval-approve').click()
      await expect(card, 'his Approve of it greys the card again').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect.poll(async () => ((await (await request.get('/api/v1/approvals')).json()) as { approvals?: Array<{ id: string }> }).approvals?.some((a) => a.id === againId) ?? false, { timeout: 15_000 }).toBe(false)
      expect(await order()).toEqual(placed)
      await still(page, `${width}-real-2c-approved-again`)
      // When the stay ends, read while the card still says it (a card live in its place carries no grey to read it from).
      const until = Number(await card.getAttribute('data-ack-until'))
      expect(until).toBeGreaterThan(Date.now())
      // The node writes on the thread (as the session that asked does once told the answer): news for him.
      const lead = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id as string
      const wrote = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${REAL}`, { data: { reply: `Seed order sent ${STAMP}: basil and coriander, here Friday.` }, headers: { 'x-walnut-caller-sid': lead } })
      expect(wrote.ok(), await wrote.text()).toBe(true)
      await expect(card, 'the news ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
      await expect(card, 'drawn live, in its place in the section').toContainText('Seed order sent')
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${REAL}"]`), 'never drawn in a group meanwhile').toHaveCount(0)
      await still(page, `${width}-real-3-news`)
      // The page's clock moved past the stay's end (as endTimer does).
      await page.evaluate((end) => {
        const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
        if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
        w.__ackShift! += Math.max(0, end + 50 - Date.now())
        document.dispatchEvent(new Event('visibilitychange'))
      }, until)
      await expect(card, 'gone from the section once the stay ends').toHaveCount(0, { timeout: 10_000 })
      await still(page, `${width}-real-4-after`)
      // Closed, so the invented approvals of the cases after it go to their own thread (one card per approval: the newest thread).
      const closed = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${REAL}`, { data: { close: 'acked' } })
      expect(closed.ok(), await closed.text()).toBe(true)
    })

    for (const answer of ['deny', 'stop-asking'] as const) {
      test(`on, ${width} px: a second approval that arrives after his answer to the first holds its box after his ${answer}, the card unmoved for the stay (QA r3 item 2)`, async ({ page }) => {
        const served = await serve(page, 'approval')
        const view = await openLeadThreads(page, width)
        const card = oldCard(view, PRESSED)
        await expect(card).toBeVisible({ timeout: 30_000 })
        await card.scrollIntoViewIfNeeded()
        await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
        await expect(heldApproval(card)).toBeVisible({ timeout: 2_000 })
        await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
        // The second one arrives while the first is held: drawn live on the same card.
        await served.arrive()
        const later = card.locator(`[data-testid="thread-approval"][data-approval-id="${LATER_ID}"]`)
        await expect(later).toContainText('Pay for the seed order', { timeout: 10_000 })
        await expect(later).not.toHaveAttribute('data-approval-held')
        await still(page, `${width}-later-${answer}-1-arrived`)
        await watchPlace(page, { card: PRESSED, next: NEXT }, 4_000)
        if (answer === 'deny') await later.getByRole('button', { name: 'Deny', exact: true }).click()
        else {
          await page.route('**/api/config', async (route) => (route.request().method() === 'PUT' ? route.fulfill({ json: { ok: true } }) : route.fallback()))
          await later.getByTestId('approval-stop-asking').click()
        }
        await expect(later).toHaveAttribute('data-ack-stay-box', '', { timeout: 2_000 })
        await expect.poll(served.writes, { timeout: 10_000 }).toBe(2)
        await page.waitForTimeout(4_200)
        // QA r3: the box greyed, then 2 to 4 s later it was gone and the card shrank 180 px.
        expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
        await expect(later.getByTestId('thread-ack-stay-label')).toContainText(answer === 'deny' ? 'Denied' : 'Approved')
        await expect(heldApproval(card)).toHaveCount(2)
        await still(page, `${width}-later-${answer}-2-held`)
      })
    }

    test(`on, ${width} px: an approval that arrives on a card greyed whole ends its grey and is drawn on it live, in its place (QA r3 item 3)`, async ({ page }) => {
      const served = await serve(page, 'approval-only')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
      await expect(card, 'greyed whole').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      const was = await placeOf(card)
      const order = () => view.getByTestId('org-request-old').locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
      const placed = await order()
      await served.arrive()
      // QA r3: the card stayed grey and the approval showed only in the corner.
      await expect(card, 'the new approval ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
      const later = card.locator(`[data-testid="thread-approval"][data-approval-id="${LATER_ID}"]`)
      await expect(later).toContainText('Pay for the seed order')
      expect(await order(), 'in its place').toEqual(placed)
      expect((await placeOf(card)).top).toBe(was.top)
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${PRESSED}"]`)).toHaveCount(0)
      await still(page, `${width}-arrives-on-grey-1-live`)
      await later.getByTestId('approval-approve').click()
      await expect(card, 'his Approve of it greys the card again').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(2)
      expect(await order()).toEqual(placed)
      await still(page, `${width}-arrives-on-grey-2-approved`)
    })

    // UI review 2 (2026-12-10): a card the node takes out of the section goes as one goes from the old list,
    // through the same copy (request-view-old-cards.tsx useLeaveMotion with thread-went.ts useWentOf): greyed
    // where it stood, "Moved to" the request group it is drawn in now, that name a link to its page.
    test(`on, ${width} px: an approval answered elsewhere takes the card out of the section: its greyed copy says where it went`, async ({ page }) => {
      const served = await serve(page, 'approval-only')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      const was = await placeOf(card)
      await still(page, `${width}-moved-out-1-before`)
      await served.settle()
      const copy = view.getByTestId('org-request-old').getByTestId('thread-stay-went')
      await expect(copy, 'the copy says where it went').toHaveText(/^Moved to (Needs you|For your information|In progress|Done)$/, { timeout: 10_000 })
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${PRESSED}"]`).first(), 'the thread drawn in its request group').toBeAttached()
      const line = await copy.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.org-requests')!.getBoundingClientRect().top))
      expect(line, 'where the card stood').toBeGreaterThanOrEqual(was.top - 2)
      expect(line, 'where the card stood').toBeLessThanOrEqual(was.top + was.height)
      // And in his view (round j's rule, decided for this move too on 2026-12-12, round 17 finding B: at 800
      // and 390 px the line sat above the view, which showed the next section): the line inside the list's view.
      await framesDrawn(page, 10)
      const sight = await listViewOf(view)
      const at = (await copy.boundingBox())!
      expect(at.y >= sight.top - 1 && at.y + at.height <= sight.bottom + 1, `the "Moved to" line in the list's view (${JSON.stringify({ line: at, view: sight })})`).toBe(true)
      await expect(copy.getByTestId('thread-stay-went-link')).toHaveClass(/btn-link/)
      expect(served.writes(), 'nothing of his was written').toBe(0)
      await still(page, `${width}-moved-out-2-copy`)
    })

    // UI review r2 blocker 1: the section's LAST card moving out took the section with it (no card left to
    // draw it), and the copy saying where the card went with it. The section stays drawn, its list empty,
    // until that copy has played.
    test(`on, ${width} px: the section's last card answered elsewhere leaves its "Moved to" copy in his view`, async ({ page }) => {
      const served = await serve(page, 'approval-only', { alone: true })
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(view.getByTestId('org-request-old').locator('[data-testid="org-thread"]'), 'the section\'s one card').toHaveCount(1)
      await card.scrollIntoViewIfNeeded()
      await still(page, `${width}-last-moved-1-before`)
      await served.settle()
      const copy = view.getByTestId('org-request-old').getByTestId('thread-stay-went')
      await expect(copy, 'the copy says where it went').toHaveText(/^Moved to (Needs you|For your information|In progress|Done)$/, { timeout: 10_000 })
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${PRESSED}"]`).first(), 'the thread drawn in its request group').toBeAttached()
      await framesDrawn(page, 10)
      const sight = await listViewOf(view)
      const at = (await copy.boundingBox())!
      const vp = page.viewportSize()!
      expect(at.y >= Math.max(0, sight.top - 1) && at.y + at.height <= Math.min(vp.height, sight.bottom) + 1, `the "Moved to" line in his view (${JSON.stringify({ line: at, view: sight, vp })})`).toBe(true)
      await page.waitForTimeout(1_500)
      await expect(copy, 'the copy still stays, its section with it').toBeVisible()
      expect(served.writes(), 'nothing of his was written').toBe(0)
      await still(page, `${width}-last-moved-2-copy`)
    })

    // Finding B's other half: his own scroll during the copy's stay is his. Nothing brings the line back
    // into view over it, not a fresh read of the threads nor a commit on the page, until the stay ends.
    test(`on, ${width} px: his own scroll during the "Moved to" copy's stay is kept`, async ({ page }) => {
      const served = await serve(page, 'approval-only')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      const reread = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith(`/tasks/${ids.lead}/threads`), { timeout: 10_000 })
      await served.settle()
      const copy = view.getByTestId('org-request-old').getByTestId('thread-stay-went')
      await expect(copy).toHaveText(/^Moved to /, { timeout: 10_000 })
      await reread.catch(() => {})
      await framesDrawn(page, 10)
      // He scrolls with the wheel over the list, down where the list has room below, else up.
      const v = await listViewOf(view)
      const dy = v.max - v.scrollTop > 140 ? 260 : -260
      await page.mouse.move((await view.boundingBox())!.x + 40, v.top + 40)
      await page.mouse.wheel(0, dy)
      await expect.poll(async () => Math.abs((await listViewOf(view)).scrollTop - v.scrollTop), { timeout: 5_000 }).toBeGreaterThan(100)
      await framesDrawn(page, 10)
      const his = (await listViewOf(view)).scrollTop
      // The page reads the threads again (focus back on the window, as after a visit elsewhere), then a beat.
      const again = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith(`/tasks/${ids.lead}/threads`), { timeout: 10_000 }).catch(() => null)
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
      await again
      await page.waitForTimeout(1_500)
      await expect(copy, 'the copy still stays').toHaveText(/^Moved to /)
      expect(Math.abs((await listViewOf(view)).scrollTop - his), 'his scroll is kept (px)').toBeLessThanOrEqual(2)
      await still(page, `${width}-moved-out-3-his-scroll`)
    })

    // QA 2026-12-14 on 8d99802cf: his x scrolled the list 446 to 680 px to bring the Undo (drawn in the card's
    // answer row) into view, and his Undo then left the card folded to one line (900 px to 50 px). The task
    // owner's rule: the Undo is drawn where his press was, nothing scrolls; after Undo the card is whole, in place.
    test(`on, ${width} px: his x greys the card with "Folded" and its Undo where the x was, nothing scrolled; Undo brings it back whole in place`, async ({ page }) => {
      const served = await serve(page, 'needs')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      // A short window, the card's top at the list's top edge: its foot (where the row's label stood) below his view.
      await page.setViewportSize({ width, height: 520 })
      await card.evaluate((el) => {
        let box: HTMLElement = el.parentElement!
        // The box that scrolls (the list's own box has auto but only sizes to its rows).
        while (box !== document.body && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 4
      })
      await page.waitForTimeout(300)
      const v = await listViewOf(view)
      const was = await placeOf(card)
      const foot = await card.evaluate((el) => el.getBoundingClientRect().bottom)
      expect(foot, 'the card\'s foot is below his view').toBeGreaterThan(v.bottom)
      const x = card.getByTestId('org-thread-close').first()
      const xBox = (await x.boundingBox())!
      await watchScroll(view, 3_000)
      await x.click()
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      const undo = card.getByTestId('thread-ack-stay-undo')
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Folded')
      await expect(undo, 'its Undo inside his view').toBeInViewport({ ratio: 1 })
      // Where the x was: the Undo's box holds the x's middle line, at the card's right.
      const u = (await undo.boundingBox())!
      expect(Math.abs((u.y + u.height / 2) - (xBox.y + xBox.height / 2)), 'the Undo on the x\'s line (px)').toBeLessThanOrEqual(u.height / 2)
      expect(u.x + u.width, 'the Undo at the card\'s right, where the x was').toBeGreaterThan(xBox.x)
      await page.waitForTimeout(3_200)
      expect(await scrolledOf(page), 'the list never scrolled (px, every frame for 3 s)').toBe(0)
      await still(page, `${width}-x-undo-1-stay`)
      await undo.click()
      await expect(card).not.toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expectFocusOnOwnLabel(card)
      // Back whole, as before his x, in the same place; never its one line.
      await page.waitForTimeout(800)
      await expect(view.getByTestId('org-request-old').locator('[data-testid="org-thread-folded"]'), 'no one line').toHaveCount(0)
      expect(await placeOf(card), 'whole, in its place').toEqual(was)
      await expect(card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' })).toBeVisible()
      await still(page, `${width}-x-undo-2-back`)
      expect(served.writes(), 'his x and its Undo write nothing').toBe(0)
    })

    test(`on, ${width} px: his Undo of a Snooze brings the old card back live, and its x greys it in place for the stay, then folds it to one line there`, async ({ page }) => {
      const served = await serve(page, 'needs')
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      // Snooze, then its Undo: the snooze taken off, the card live again where it was.
      const was = await placeOf(card)
      await card.getByTestId('org-thread-snooze').click()
      await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Snoozed')
      // The card keeps its element through the Undo and the read after it (QA r4: it was drawn anew twice,
      // as the node's own card then as the task's again: the row the Snooze left had lost its owner).
      await card.evaluate((el) => { (el as HTMLElement & { keptMark?: true }).keptMark = true })
      const reread = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(`/threads/${PRESSED}`))
        .then(() => page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/threads')))
      await card.getByTestId('thread-ack-stay-undo').click()
      await expect(card).not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
      // Its place is held after the Undo (placeAfterUndo), read at once.
      expect((await placeOf(card)).top).toBe(was.top)
      await expectFocusOnOwnLabel(card)
      await reread
      // Counted once the Undo's write went: the grey ends at once, before the write reaches the server (QA 2026-12-14,
      // undoAtOnce), so a count read at the grey's end raced it (800 px, load 139: 1).
      expect(served.writes()).toBe(2)
      await page.waitForTimeout(500)
      expect(await card.evaluate((el) => !!(el as HTMLElement & { keptMark?: true }).keptMark), 'the same element, never drawn anew').toBe(true)
      expect((await placeOf(card)).top).toBe(was.top)
      await expect(card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' })).toBeVisible()
      // Its x greys it in place, saying "Folded", its height and the card below unmoved for the stay
      // (QA 2026-12-10 r3: it shrank to its line at once and the card below jumped up); it writes nothing.
      const open = await placeOf(card)
      await watchPlace(page, { card: PRESSED, next: NEXT }, 4_000)
      // From his x until the fold's motion ends, every frame: no two cards drawn over each other (round 17
      // finding A: the greyed copy faded out on top of its fold row and of the next card).
      await watchOverlaps(page, LIST_SCOPE, LIST_ROWS)
      await card.getByTestId('org-thread-close').click()
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Folded')
      await still(page, `${width}-fold-1-stay`)
      await page.waitForTimeout(4_200)
      expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
      expect((await placeOf(card)).height).toBe(open.height)
      // The stay's end folds it to one line in this list, in the same place.
      expect(await endTimer(page)).toBeGreaterThan(0)
      const line = view.getByTestId('org-request-old').locator(`[data-testid="org-thread-folded"]`).first()
      await expect(line).toBeVisible({ timeout: 10_000 })
      expect((await placeOf(view.getByTestId('org-request-old').locator(`[data-thread-id="${PRESSED}"]`).first())).top).toBe(was.top)
      await still(page, `${width}-fold-2-after`)
      // The fold's motion: the copy's fade and the glide of the rows below, well under 2 s (close-motion.ts).
      await page.waitForTimeout(2_000)
      await expect(view.locator('[data-leaving]'), 'the copy is gone').toHaveCount(0)
      const over = await stopOverlaps(page)
      expect(over.frames, 'frames read').toBeGreaterThan(30)
      expect(over.first, `no two cards drawn over each other in any frame (worst ${over.worst} px)`).toBeNull()
      await still(page, `${width}-fold-3-rest`)
      expect(served.writes()).toBe(2)
    })
  }

  // QA 2026-12-14 on 8d99802cf: after his Undo the card was still grey 2.5 s later (1440 Snooze, 800 Acknowledge,
  // 2 of 6), and once in WebKit 800 it shrank 511 to 200 px. The grey waited for the server's answer to the
  // Undo; the card-stays rule says the card is back at once. Here the Undo's write is answered 2.5 s late.
  for (const [width, how] of ([[1440, 'snooze'], [800, 'acknowledge']] as const).filter(([w]) => widths.includes(w))) {
    const kind: Kind = how === 'snooze' ? 'needs' : 'carries'
    const press = async (card: Locator, page: Page) => {
      if (how === 'acknowledge') return card.getByTestId('org-thread-ack').click()
      await card.getByTestId('org-thread-snooze').click()
      await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
    }
    /** Every frame from now: when his Undo was pressed and the card's grey ended (Date.now ms), its least and most height (px), frames it was not drawn. */
    const watchUndo = (page: Page) => page.evaluate((id) => {
      const w = window as unknown as { __undo: { clicked: number; greyEnd: number | null; min: number; max: number; gone: number; stop?: true } }
      const u = (w.__undo = { clicked: 0, greyEnd: null, min: Infinity, max: 0, gone: 0 })
      document.addEventListener('pointerdown', () => { if (!u.clicked) u.clicked = Date.now() }, { capture: true, once: true })
      const tick = () => {
        const el = document.querySelector<HTMLElement>(`[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
        if (!el) u.gone++
        else {
          const h = Math.round(el.getBoundingClientRect().height)
          u.min = Math.min(u.min, h); u.max = Math.max(u.max, h)
          if (u.greyEnd === null && !el.hasAttribute('data-ack-stay')) u.greyEnd = Date.now()
        }
        if (!u.stop) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, PRESSED)
    const undoRead = (page: Page) => page.evaluate(() => { const w = window as unknown as { __undo: { clicked: number; greyEnd: number | null; min: number; max: number; gone: number; stop?: true } }; w.__undo.stop = true; return w.__undo })
    /** The Undo's write: when it went and when it was answered (Date.now ms). */
    const undoWrite = (page: Page) => {
      const t: { start?: number; answer?: number } = {}
      const mine = (u: string, m: string) => m === 'PATCH' && new URL(u).pathname.endsWith(`/threads/${PRESSED}`)
      page.on('request', (r) => { if (mine(r.url(), r.method()) && t.start === undefined) t.start = Date.now() })
      page.on('requestfinished', (r) => { if (mine(r.url(), r.method()) && t.start !== undefined && t.answer === undefined) t.answer = Date.now() })
      page.on('requestfailed', (r) => { if (mine(r.url(), r.method()) && t.start !== undefined && t.answer === undefined) t.answer = Date.now() })
      return t
    }

    test(`on, ${width} px: his Undo of his ${how} ends the grey at once, the card whole in its place, while the server's answer is out`, async ({ page }) => {
      const served = await serve(page, kind, { undo: {} })
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      const was = await placeOf(card)
      await press(card, page)
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      const undo = card.getByTestId('thread-ack-stay-undo')
      await expect(undo).toBeInViewport({ ratio: 1 })
      const write = undoWrite(page)
      await watchUndo(page)
      await undo.click()
      // His Undo's write is held unanswered for as long as the test looks: the grey that waited for it never ends.
      await expect(card, 'live again while the server has not answered').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(2)
      expect(write.answer, 'the Undo\'s write still out').toBeUndefined()
      // His Undo key went with the grey: the focus stays on the card's own label, never the page (review ov6 r1 m1).
      await expectFocusOnOwnLabel(card)
      if (how === 'snooze') await expect(card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' })).not.toHaveAttribute('aria-disabled', 'true')
      else await expect(card.getByTestId('org-thread-ack')).toBeEnabled()
      expect(await placeOf(card), 'whole, in its place, while it is out').toEqual(was)
      served.answerUndo()
      await expect.poll(() => write.answer ?? 0, { timeout: 10_000 }).toBeGreaterThan(0)
      await framesDrawn(page, 30)
      const u = await undoRead(page)
      const row = await card.evaluate((el) => ({ state: el.dataset.state, owner: el.dataset.owner }))
      // The probe the brief asked for: the Undo's write beside the end of the grey, and the row drawn after it.
      console.log(`UNDO ${width} ${how}: write at +${write.start! - u.clicked} ms, answered when let go at +${write.answer! - u.clicked} ms; grey ended +${u.greyEnd === null ? 'never' : u.greyEnd - u.clicked} ms; height ${was.height} px, from the Undo on ${u.min} to ${u.max} px, ${u.gone} frames not drawn; row ${JSON.stringify(row)}`)
      expect({ min: u.min, max: u.max, gone: u.gone }, 'its height as before his press, every frame from his Undo on').toEqual({ min: was.height, max: was.height, gone: 0 })
      expect(await placeOf(card), 'whole, in its place, once answered').toEqual(was)
      await expect(card).not.toHaveAttribute('data-ack-stay', '')
      expect(served.writes()).toBe(2)
    })

    test(`on, ${width} px: his Undo of his ${how} the server refuses greys the card again, in its place, and says so`, async ({ page }) => {
      const served = await serve(page, kind, { undo: { refuse: true } })
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      const was = await placeOf(card)
      await press(card, page)
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
      // Nothing else on the list appears or goes until the grey ends: no Snoozed group for the snooze this card holds
      // (ov6i: WebKit drew it at the grey, took it off at the Undo and drew it again at the refusal; the list's height
      // went with it, which moved the card when the list stood at its end).
      const snoozedGroup = view.getByTestId('org-request-snoozed-toggle')
      await expect(snoozedGroup, 'no Snoozed group while it is greyed').toHaveCount(0)
      await card.getByTestId('thread-ack-stay-undo').click()
      await expect.poll(served.writes, { timeout: 10_000 }).toBe(2)
      served.answerUndo()
      // Refused: the press still stands, so the card is grey again with its word, and the failure said on it.
      await expect(card, 'greyed again').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText(how === 'snooze' ? 'Snoozed' : 'Acknowledged')
      await expect(card.locator('[role="alert"]').first(), 'the failure said on the card').toBeVisible({ timeout: 5_000 })
      expect((await placeOf(card)).top, 'in its place').toBe(was.top)
      await framesDrawn(page, 30)
      await expect(snoozedGroup, 'no Snoozed group after the refusal, while it is greyed again').toHaveCount(0)
    })
  }

  // Review ov6 r2 M2: the server files his press late (QA measured 2.5 s on a busy host), so its Undo comes after the
  // focus was placed on the card's label. The label is one element with or without its keys and carries its focus into
  // the slot at his press (stay-label.tsx StayLabel), so the focus stays on it and goes on to its Undo, never the page.
  for (const width of ([800, 390] as const).filter((w) => widths.includes(w))) {
    test(`on, ${width} px: his Acknowledge filed 2.5 s late: the focus stays on the card's own label, then on its Undo once it comes`, async ({ page }) => {
      const served = await serve(page, 'carries', { lateMs: 2_500 })
      try {
        const view = await openLeadThreads(page, width)
        const card = oldCard(view, PRESSED)
        await expect(card).toBeVisible({ timeout: 30_000 })
        await card.scrollIntoViewIfNeeded()
        await card.getByTestId('org-thread-ack').scrollIntoViewIfNeeded()
        await card.getByTestId('org-thread-ack').click()
        await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
        const undo = card.getByTestId('thread-ack-stay-undo')
        expect(await undo.count(), 'no Undo yet: the server has not filed his press').toBe(0)
        const before = await settledFocus(page, PRESSED)
        console.log(`LATE ${width}: the focus before the server filed it: ${before}; Undo drawn then: ${await undo.count()}`)
        expect(before, 'the focus while the server has not filed his press').toBe('own label')
        await expect(undo, 'its Undo once the server filed it').toBeVisible({ timeout: 10_000 })
        expect(await settledFocus(page, PRESSED), 'the focus once it filed it').toBe('own label')
        await expect(undo, 'on to its Undo').toBeFocused()
      } finally { served.answerPress() }
    })
  }

  // The focus rule of the old cards (ack-stay-focus.ts oldCardsOnward `seen`): on only to a card head in his view, else the
  // card's own label. The popped cards draw no head (PoppedThreadCard), so the card below the one he presses is an approval
  // thread of the lead's own, drawn by ThreadItem with its head; the list is scrolled so that head is just below his view.
  // A rule that took any next head would put the focus out of his sight (proved red with `seen` off: left-ov6.md, ov6g).
  const BELOW = 'th-0c0000000a4'
  if (widths.includes(800)) test('on, 800 px: after his choice the focus is on the card\'s own label, never the head of the card below out of his view', async ({ page }) => {
    // The popped cards of another task below, so the approval names only BELOW (as serve's `approval` kind has it).
    const other = { owner: { task_id: 'mx9other-0001', title: 'mx9other-0001' } }
    // Both wait on him, the pressed one changed later: the section draws it first (request-view-old-model.ts oldCardThreads).
    let pressed: Record<string, unknown> = { ...popped(PRESSED, 'Basil seedlings', 'needs', 2), ...other }
    const list = () => [pressed, waitsOnApproval(BELOW, 'Chilli seedlings', 6)]
    await page.route('**/api/v1/approvals**', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: { approvals: [approval()], askMe: true } }) : route.continue()))
    await page.route(`**/api/v1/tasks/${ids.lead}/threads**`, async (route: Route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname.endsWith('/threads')) {
        const res = await fetchWholeThreads(route)
        const body = await res.json() as { threads?: unknown[] }
        return route.fulfill({ response: res, json: { ...body, threads: [...(body.threads ?? []), ...list()] } })
      }
      const data = req.postDataJSON() as Record<string, unknown> | null
      // His choice on PRESSED, filed as serve files it.
      if (req.method() === 'POST' && url.pathname.endsWith('/threads') && data?.thread === PRESSED) {
        const message = { id: 'tm-0c0his02', at: new Date().toISOString(), text: String(data.text), via: 'chat' }
        pressed = { ...filedOf(pressed, 'words'), messages: [...(pressed.messages as unknown[]), message] }
        return route.fulfill({ json: { thread: pressed, message } })
      }
      return route.continue()
    })
    const view = await openLeadThreads(page, 800)
    const card = oldCard(view, PRESSED)
    const below = oldCard(view, BELOW)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(below.getByTestId('thread-approval'), 'the card below holds its approval').toBeVisible({ timeout: 30_000 })
    await expect(below.getByTestId('org-thread-head'), 'the card below is drawn with a head (ThreadItem)').toHaveCount(1)
    expect(await card.evaluate((el, id) => !!(el.compareDocumentPosition(document.querySelector(`[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${id}"]`)!) & Node.DOCUMENT_POSITION_FOLLOWING), BELOW), 'the card below comes after the pressed one').toBe(true)
    // His card's foot at the bottom of the box that really scrolls: its choice in his view, the head below just out of it.
    await card.evaluate((el) => {
      let box: HTMLElement = el.parentElement!
      while (box !== document.body && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
      box.scrollTop += el.getBoundingClientRect().bottom - (box.getBoundingClientRect().top + box.clientHeight) + 2
    })
    await framesDrawn(page, 2)
    const option = card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' })
    await expect(option).toBeInViewport({ ratio: 1 })
    const head = await below.getByTestId('org-thread-head').evaluate((el) => {
      let box: HTMLElement = el.parentElement!
      while (box !== document.body && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
      return { top: el.getBoundingClientRect().top, bottom: box.getBoundingClientRect().top + box.clientHeight }
    })
    expect(head.top, 'the head of the card below is out of his view').toBeGreaterThanOrEqual(head.bottom)
    await option.click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    // Read once it settled: a frame of the focus nowhere while the label is drawn is not its place.
    await expect(card.getByTestId('thread-ack-stay-label')).toBeVisible()
    const at = await settledFocus(page, PRESSED)
    console.log(`FOCUS-PROOF 800 option, an approval card below: ${at}`)
    expect(['own label', 'a head in view'], `the focus after his choice: ${at}`).toContain(at)
  })

  // The guard's own check (the owner, 2026-12-14): the kept room of the keys a label drawn at his press stands over counts
  // as drawn, and nothing else does. A still page of invented cards, on a page of its own (the case's page stays clean).
  if (widths.includes(390)) test('the stay look guard: hidden keys under a label drawn at his press are drawn; a card without it, or with room below, is a gap; a box with a hidden row under its label is a gap; a label with no root slot is a fault', async ({ browser }) => {
    const still = await browser.newPage()
    try {
      const card = (id: string, o: { label: 'at-press' | 'none' | 'rootless'; height?: number }) => `<li class="org-thread" data-testid="org-thread" data-thread-id="${id}" data-ack-stay=""
        style="position:relative;display:block;padding:8px;width:420px;box-sizing:border-box;${o.height ? `height:${o.height}px;` : ''}">
        <p style="margin:0">Water the tomatoes</p>
        <div style="visibility:hidden"><button type="button" style="height:60px">Acknowledge</button></div>
        ${o.label === 'at-press' ? '<span class="thread-ack-stay-label" data-at-press="" style="position:absolute;top:8px;right:8px">Acknowledged</span>' : ''}
        ${o.label === 'rootless' ? '<span class="thread-ack-stay-label" data-stay-rootless="" role="status">Chose Clay pots</span>' : ''}
      </li>`
      // A box shaped as an approval's (QA 1215e item 4): its label over its hidden key row, and under it a second row
      // ("Approve, and stop asking me") hidden or in sight; greyed alone in its card, or held in a card greyed whole
      // whose label is drawn at his press over the box.
      const row2 = (shown: boolean) => `<div style="margin-top:8px;height:18px;${shown ? '' : 'visibility:hidden'}">Approve, and stop asking me</div>`
      const keys = '<div style="position:relative;margin-top:8px"><button type="button" style="visibility:hidden;height:28px">Approve</button>'
      const box = (id: string, o: { row2: boolean; whole?: boolean }) => o.whole
        ? `<li class="org-thread" data-testid="org-thread" data-thread-id="${id}" data-ack-stay="" style="position:relative;display:block;padding:8px;width:420px;box-sizing:border-box">
            <div data-approval-held="ap-${id}" style="padding:10px;border:1px solid">Send the seed order${keys}</div>${row2(o.row2)}</div>
            <span class="thread-ack-stay-label" data-at-press="" style="position:absolute;top:44px;left:20px;height:28px">Approved</span>
          </li>`
        : `<li class="org-thread" data-testid="org-thread" data-thread-id="${id}" style="display:block;padding:8px;width:420px;box-sizing:border-box">
            <div data-ack-stay-box="" data-testid="thread-approval" style="padding:10px;border:1px solid">Send the seed order${keys}<span class="thread-ack-stay-label" style="position:absolute;top:0;right:0;height:28px">Approved</span></div>${row2(o.row2)}</div>
          </li>`
      await still.setContent(`<ul style="list-style:none;margin:0;padding:0">${card('th-guard-at', { label: 'at-press' })}${card('th-guard-left', { label: 'none' })}${card('th-guard-room', { label: 'at-press', height: 300 })}${card('th-guard-noroot', { label: 'rootless' })}${box('th-guard-box-hid', { row2: false })}${box('th-guard-box-off', { row2: true })}${box('th-guard-whole-hid', { row2: false, whole: true })}${box('th-guard-whole-off', { row2: true, whole: true })}</ul>`)
      await armStayLookGuardNow(still)
      await expect.poll(async () => (await stayLookFaults(still)).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(5)
      const faults = await stayLookFaults(still)
      const boxGap = (id: string) => faults.some((f) => new RegExp(`^empty gap of \\d+ px under the last thing drawn in a greyed box \\(.*\\) of card ${id}$`).test(f))
      expect(boxGap('th-guard-box-hid'), `a box greyed alone, a hidden row under its label: a gap (${faults.join('; ')})`).toBe(true)
      expect(boxGap('th-guard-whole-hid'), `a box under a label drawn at his press, a hidden row under it: a gap (${faults.join('; ')})`).toBe(true)
      expect(boxGap('th-guard-box-off'), 'the row in sight under the label: no gap').toBe(false)
      expect(boxGap('th-guard-whole-off'), 'the row in sight under the label drawn at his press: no gap').toBe(false)
      expect(faults.filter((f) => f.includes('th-guard-at')), 'the label at his press over its hidden keys: no gap').toEqual([])
      expect(faults.some((f) => /^empty gap of \d+ px in greyed card th-guard-left$/.test(f)), `the copy that lost its label: a gap (${faults.join('; ')})`).toBe(true)
      expect(faults.some((f) => /^empty gap of \d+ px in greyed card th-guard-room$/.test(f)), `room below the last thing drawn: a gap (${faults.join('; ')})`).toBe(true)
      // A label with no root slot around it (review ov6 r2 m4: the decision box drew none).
      expect(faults, 'a label with no root slot is a fault').toContain('a stay label with no root slot in card th-guard-noroot')
    } finally { await still.close() }
  })
}
