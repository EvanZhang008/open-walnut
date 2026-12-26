/**
 * QA round 2 of 2026-12-20 on the boxed thread card (his rules: an action greys the card in place and
 * never moves it; after Send he sees his reply), through the built page on a node's Threads-only view,
 * on invented garden cards, the page's switches pinned as production has them:
 *
 *  3. A card taller than its list: "Acknowledge n replies" has its own row at the card's end and never
 *     lies over the card's words: scrolled so the last line of the card's last box sits just above the
 *     card's one field (which stays at the list's bottom edge while the card's body is in view: QA round 3,
 *     thread-card-qa3.spec.ts Q1), the point on that line is that box's words (elementFromPoint).
 *  4. His press on a box's own Acknowledge: the box he pressed stays in the list's view (the list does
 *     not scroll it away) and the focus stays in the card, on its next control, never the page's body;
 *     for the first box of two and then for the last one.
 *  5. (unit: tests/web/thread-card-face-round2.test.ts)
 *  6. Send on an old answered card (every answer read), at 390 and 800 px: his reply is on the card at
 *     once, marked as sending, in the field's note slot (the line that said where his words go), while
 *     the send is held; "Sent" once it is taken; then the stored message, and the line is gone. Every
 *     frame from his Send to the stored message, the card's bottom and the next card's top stay where
 *     they were (review r1 of round 2, finding 1). A send that fails says so in the same slot, his words
 *     back in the field, and nothing moves either.
 * Condition waits only; never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden round two ${STAMP}`
const STILLS = process.env.ROUND2_STILLS ?? 'test-results/round2-stills'
/** The page's switches as production has them (every experiment, the threads ones named). */
const ON = [...PROD, 'threads_conversation_status', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true }
const T = { tall: 'th-00000000c201', ack: 'th-00000000c202', old: 'th-00000000c203', fail: 'th-00000000c204', f1: 'th-00000000c205', f2: 'th-00000000c206', old800: 'th-00000000c207', fail800: 'th-00000000c208' }
/** Test 6's two cards per width: the old answered one he replies on, and the one whose send is refused. */
const SIX = { 390: { old: T.old, fail: T.fail }, 800: { old: T.old800, fail: T.fail800 } } as const
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined
const START = 'snapshot-clean-turn:Started.'

/** A long answer: many lines of words, so three of them make a card taller than the list. */
const LONG = Array.from({ length: 9 }, (_, i) => `Step ${i + 1}: lay the mulch a hand deep around the roses, keep it clear of the stems, and water it in.`).join('\n\n')

test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rose bed ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer: string, read = false) => ({ id, at: at(minAgo), text, via: 'chat', readsNothing: true, answer: { text: answer, at: at(minAgo - 3), part: true }, ...(read ? { readAt: at(minAgo - 4) } : {}) })
  // An old answered card that is still open: its task runs, so Walnut does not close it at the turn's end (thread-settle.ts `running`).
  const open = { tasks: [made[0]!] }
  const base = (id: string, title: string, minAgo: number) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 60), updatedAt: at(minAgo) })
  const threads = [
    { ...base(T.tall, 'Mulch the roses', 1), messages: [m('tm-00000000c2a1', 40, 'How deep?', LONG), m('tm-00000000c2a2', 30, 'And the hedge?', LONG), m('tm-00000000c2a3', 20, 'And the beds?', LONG)] },
    { ...base(T.ack, 'Prune the apple', 2), messages: [m('tm-00000000c2b1', 40, 'When do I prune?', 'In late winter, before the buds swell.'), m('tm-00000000c2b2', 30, 'How much?', 'A third at most, the crossing branches first.')] },
    { ...base(T.old, 'Compost heap', 3), ...open, messages: [m('tm-00000000c2c1', 90, 'Is the heap warm?', 'Warm in the middle.', true), m('tm-00000000c2c2', 80, 'Turn it this week?', 'Turn it on Saturday.', true)] },
    { ...base(T.fail, 'Seed order', 4), ...open, messages: [m('tm-00000000c2d1', 90, 'Which beans?', 'The runner beans, two packets.', true)] },
    { ...base(T.old800, 'Leaf mould', 3.5), ...open, messages: [m('tm-00000000c2g1', 90, 'Is the leaf mould ready?', 'Ready at the bottom of the bin.', true), m('tm-00000000c2g2', 80, 'Sieve it first?', 'Sieve it for the seed trays only.', true)] },
    { ...base(T.fail800, 'Bulb order', 4.5), ...open, messages: [m('tm-00000000c2h1', 90, 'Which tulips?', 'The late red ones, fifty bulbs.', true)] },
    { ...base(T.f1, 'Water butt', 5), messages: [m('tm-00000000c2e1', 90, 'Is it full?', 'Full after the rain.')] },
    { ...base(T.f2, 'Shed roof', 6), messages: [m('tm-00000000c2f1', 90, 'Does it leak?', 'Only at the back corner.')] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, storedThreads({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
const fieldBoxOf = (card: Locator) => card.locator('.org-thread-follow.is-card-field')
const fieldOf = (card: Locator) => fieldBoxOf(card).getByTestId('org-thread-follow-input')

/** The card of `id` drawn open: its group opened if folded, its row opened if folded to its line. */
async function reach(view: Locator, id: string): Promise<Locator> {
  const card = cardIn(view, id)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await card.scrollIntoViewIfNeeded()
  return card
}

/** The Threads-only page, the flags pinned; `route`: set on the page before its first load. */
async function openThreadsOnly(page: Page, request: Parameters<typeof send>[0], route?: () => Promise<void>): Promise<Locator> {
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await seedColumns(page, [lead.sid])
  await route?.()
  await loadHome(page)
  const view = panelOf(page).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  return view
}

async function still(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  const b = await target.boundingBox()
  if (!b) return
  const vp = page.viewportSize()!
  const y = Math.max(0, b.y)
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: Math.max(0, b.x), y, width: Math.min(1280, b.width), height: Math.max(1, Math.min(b.y + b.height, vp.height) - y) }, animations: 'disabled' })
}

/** The element that scrolls `el`'s list, and its rect on screen. */
function scrollerRect(el: Locator) {
  return el.evaluate((node) => {
    let s: HTMLElement | null = node.parentElement
    while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
    const r = (s ?? document.documentElement).getBoundingClientRect()
    return { top: Math.max(0, r.top), bottom: Math.min(window.innerHeight, r.bottom) }
  })
}

test('3. a card taller than its list: the last line of its last box is never under "Acknowledge n replies"', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request)
  const card = await reach(view, T.tall)
  await expect(boxesOf(card)).toHaveCount(3)
  await expect(card.getByTestId('org-thread-ack-all')).toBeVisible()
  const last = boxesOf(card).nth(2).getByTestId('org-thread-reply')
  // Scroll the list so the last line of the last box sits just above the list's bottom edge.
  const hit = await last.evaluate((words) => {
    let s: HTMLElement | null = words.parentElement
    while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
    const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT)
    let node: Node | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').trim()) node = n
    const range = document.createRange()
    range.selectNodeContents(node!)
    const line = () => { const rs = Array.from(range.getClientRects()); return rs[rs.length - 1]! }
    const listBottom = Math.min(window.innerHeight, s!.getBoundingClientRect().bottom)
    // The card's one field sticks at the list's bottom edge (QA round 3, Q1): the line just above it.
    const field = words.closest('[data-testid="org-thread"]')!.querySelector('.org-thread-follow.is-card-field')
    const above = (top: number) => Math.min(listBottom, top)
    s!.scrollTop += line().bottom - (listBottom - 6)
    if (field) s!.scrollTop += line().bottom - (above(field.getBoundingClientRect().top) - 6)
    const r = line()
    const x = r.left + Math.min(20, r.width / 2)
    const y = r.top + r.height / 2
    const at = document.elementFromPoint(x, y)
    return { y: Math.round(y), listBottom: Math.round(listBottom), words: !!at && words.contains(at), at: at ? `${at.tagName.toLowerCase()}.${(at as HTMLElement).className}` : 'nothing' }
  })
  await still(page, view, '3-last-line-at-list-bottom')
  expect(hit.words, `the point at the last line (y ${hit.y}, list bottom ${hit.listBottom}) is ${hit.at}`).toBe(true)
  // The key has its own row at the card's end: under the last box, never over it.
  const keyTop = await card.getByTestId('org-thread-ack-all').evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
  const lastBottom = await boxesOf(card).nth(2).evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY)
  expect(keyTop).toBeGreaterThanOrEqual(lastBottom - 0.5)
})

/** What his press greyed is held till his own Clear all (threads_ack_clear): no clock lets it go. */
const clearGreyed = (card: Locator) => card.getByTestId('thread-ack-stay-clear').first().click()

test('4. his press on a box\'s Acknowledge keeps that box in the list\'s view and the focus in the card', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request)
  const card = await reach(view, T.ack)
  await expect(boxesOf(card)).toHaveCount(2)
  for (const which of ['first', 'last'] as const) {
    // The first box he has not pressed yet: of two, then the one left.
    const box = boxesOf(card).and(card.locator(':not([data-ack-stay-box])')).first()
    await box.scrollIntoViewIfNeeded()
    const id = await box.getAttribute('data-ack-id')
    const entry = await box.getAttribute('data-entry')
    const pressed = card.locator(`[data-testid="org-thread-entry"][data-ack-id="${id}"]`)
    await box.getByTestId('org-thread-entry-ack').click()
    await expect(pressed).toHaveAttribute('data-ack-stay-box', '')
    // Settled: two frames with nothing moving.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300)))))
    const list = await scrollerRect(card)
    const r = (await pressed.boundingBox())!
    await still(page, view, `4-after-${which}-press`)
    expect(r.y + r.height, `${which}: the pressed box's bottom is below the list's top`).toBeGreaterThan(list.top + 8)
    expect(r.y, `${which}: the pressed box's top is above the list's bottom`).toBeLessThan(list.bottom - 8)
    const focus = await page.evaluate((thread) => {
      const el = document.activeElement as HTMLElement | null
      return { body: !el || el === document.body, inCard: !!el?.closest(`[data-testid="org-thread"][data-thread-id="${thread}"]`), what: el ? `${el.tagName.toLowerCase()} ${el.dataset.testid ?? ''}` : 'none' }
    }, T.ack)
    expect(focus.body, `${which}: focus on the page: ${focus.what}`).toBe(false)
    expect(focus.inCard, `${which}: focus in the card: ${focus.what}`).toBe(true)
    // His Clear all ends the stay: the box he read takes its read place; the card and the focus stay where he is.
    await clearGreyed(card)
    await expect(card.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 10_000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300)))))
    await still(page, view, `4-after-${which}-stay`)
    const after = await page.evaluate((thread) => {
      const el = document.activeElement as HTMLElement | null
      const c = document.querySelector(`[data-testid="org-thread"][data-thread-id="${thread}"]:not([data-copy])`)
      return { body: !el || el === document.body, inCard: !!c && !!el && c.contains(el), what: el ? `${el.tagName.toLowerCase()} ${el.dataset.testid ?? ''}` : 'none' }
    }, T.ack)
    expect(after.body, `${which}, after the stay: focus on the page: ${after.what}`).toBe(false)
    // The card read whole goes where its state puts it once its stay ends (the stay's own rule): the focus goes on, never to the page.
    if (which === 'last') continue
    expect(after.inCard, `${which}, after the stay: focus in the card: ${after.what}`).toBe(true)
    const was = card.locator(`[data-entry="${entry}"]`)
    const list2 = await scrollerRect(card)
    const r2 = (await (await was.count() ? was : card).first().boundingBox())!
    expect(r2.y + r2.height, `${which}, after the stay: the box he read is below the list's top`).toBeGreaterThan(list2.top + 8)
    expect(r2.y, `${which}, after the stay: and above the list's bottom`).toBeLessThan(list2.bottom - 8)
  }
})

/** Holds every session:send of the page until `release`, or answers it refused when `fail` is set. */
async function holdSends(page: Page) {
  const held: Array<() => void> = []
  const s = { fail: false, count: 0, release: () => { for (const r of held.splice(0)) r() } }
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      let frame: { type?: string; method?: string; id?: string } = {}
      try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
      // The page's own question after a refusal, whether the words answered a letter (session-send.ts), is no send: the server answers it.
      if (frame.type === 'req' && frame.method === 'session:send' && !String(message).includes('"confirmLetterAnswer":true')) {
        s.count++
        held.push(() => {
          if (s.fail) socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Connection refused.' }))
          else server.send(message)
        })
        return
      }
      server.send(message)
    })
    server.onMessage((message) => socket.send(message))
  })
  return s
}

/**
 * Every frame until `done` says so (or `ms` pass): the card's bottom and the next card's top in the list,
 * and what the card's field slot shows. Read in the page, one sample per animation frame.
 */
async function sampleFrames(page: Page, id: string, untilStored: string | null, ms: number) {
  return page.evaluate(async ({ id, untilStored, ms }) => {
    const out: Array<{ bottom: number; next: number | null; slot: string }> = []
    const end = performance.now() + ms
    const sel = `[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
    for (;;) {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      const card = document.querySelector(sel)
      if (!card) { out.push({ bottom: NaN, next: null, slot: 'no card' }); break }
      const cards = Array.from(card.closest('[data-testid="threads-only-view"]')?.querySelectorAll('[data-testid="org-thread"]:not([data-copy])') ?? [])
      const next = cards[cards.indexOf(card) + 1] ?? null
      const field = card.querySelector('.org-thread-follow.is-card-field')
      const slot = field?.querySelector('[data-testid="org-thread-sending"]') ? `sending ${field.querySelector('[data-testid="org-thread-sending-mark"]')?.textContent}`
        : field?.querySelector('[data-testid="org-thread-follow-failed"]') ? 'failed'
        : field?.querySelector('[data-testid="org-thread-field-target"][aria-hidden]') ? 'room'
        : field?.querySelector('[data-testid="org-thread-field-target"]') ? 'line' : 'none'
      out.push({ bottom: card.getBoundingClientRect().bottom, next: next ? next.getBoundingClientRect().top : null, slot })
      const stored = untilStored !== null && Array.from(card.querySelectorAll('[data-testid="org-thread-bubble"]')).some((b) => (b.textContent ?? '').includes(untilStored))
      if (stored || performance.now() > end) break
    }
    return out
  }, { id, untilStored, ms })
}

/** The samples' spread: how far the card's bottom and the next card's top moved across them, in px. */
function spread(samples: Array<{ bottom: number; next: number | null }>) {
  const b = samples.map((x) => x.bottom).filter((x) => Number.isFinite(x))
  const n = samples.map((x) => x.next).filter((x): x is number => x !== null)
  return { bottom: Math.max(...b) - Math.min(...b), next: n.length ? Math.max(...n) - Math.min(...n) : 0 }
}

for (const width of [390, 800] as const) {
  test(`6. at ${width} px, Send on an old answered card: his reply shows at once in the field's note slot marked sending, then stored; nothing moves; a failed send says so in that slot and keeps his words`, async ({ page, request }) => {
    const ids = SIX[width]
    await page.setViewportSize({ width, height: 900 })
    let sends: Awaited<ReturnType<typeof holdSends>> | undefined
    const view = await openThreadsOnly(page, request, async () => { sends = await holdSends(page) })
    const words = `Shall I add a barrow of leaves too, at ${width}?`
    const card = await reach(view, ids.old)
    await fieldOf(card).click()
    await page.keyboard.type(words)
    // The note slot says where his words go: the line his reply takes the place of.
    await expect(fieldBoxOf(card).getByTestId('org-thread-field-target')).toBeVisible()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
    const before = await sampleFrames(page, ids.old, null, 0)
    // From his Send on, every frame, while the send is held.
    const held = sampleFrames(page, ids.old, null, 1_500)
    await page.keyboard.press('Enter')
    await expect.poll(() => sends!.count).toBe(1)
    const sending = card.getByTestId('org-thread-sending')
    await expect(sending).toBeVisible({ timeout: 2_000 })
    await expect(sending).toContainText(words)
    await expect(sending.getByTestId('org-thread-sending-mark')).toHaveText('Sending')
    // One slot: the line saying where his words go is not drawn beside it, no row of its own above the field.
    await expect(fieldBoxOf(card).locator('[data-testid="org-thread-field-target"]:not([aria-hidden])')).toHaveCount(0)
    const atSend = [...before, ...(await held)]
    await still(page, card, `6-${width}-sending`)
    // Taken, then the stored message: every frame on to it.
    // Taken: "Sent", and a while on, every frame, while the card holds its place.
    const after = sampleFrames(page, ids.old, words, 4_000)
    sends!.release()
    await expect(sending.getByTestId('org-thread-sending-mark')).toHaveText('Sent', { timeout: 15_000 })
    const rest = await after
    const all = [...atSend, ...rest]
    const slots = [...new Set(all.map((x) => x.slot))]
    const moved = spread(all.filter((x) => x.slot !== 'no card'))
    expect(slots, 'the slot went line, sending, sent, then the stored message').toEqual(expect.arrayContaining(['line', 'sending Sending']))
    expect(moved.bottom, `the card's bottom moved ${moved.bottom} px across ${all.length} frames (${slots.join(' > ')})`).toBeLessThanOrEqual(1)
    expect(moved.next, `the next card's top moved ${moved.next} px across ${all.length} frames`).toBeLessThanOrEqual(1)
    // His Clear all ends the card's stay (it holds its place after news till then): the stored message is drawn, the line gone.
    await clearGreyed(card)
    // Where the card is once it may move (its send makes it work: another state group). A card that moved while he
    // reads waits behind the list's new-cards dot (nothing moves under his eyes): he presses it, so the walk does.
    // If it is still gone, what the list holds.
    const where = async () => {
      const dot = page.locator(`[data-testid="thread-feed-dot"][data-ids*="${ids.old}"]`).first()
      if (await dot.count()) await dot.click()
      return where0()
    }
    const where0 = async () => (await reach(view, ids.old).then(() => 'reached', async () => `not in the list: ${JSON.stringify(await view.evaluate((v) => ({
      cards: Array.from(v.querySelectorAll('[data-testid="org-thread"]')).map((c) => `${c.getAttribute('data-thread-id')}:${c.getAttribute('data-group') ?? ''}`),
      groups: Array.from(v.querySelectorAll('[data-testid="org-thread-group-head"]')).map((g) => `${(g.textContent ?? '').trim().slice(0, 40)}:${g.getAttribute('aria-expanded')}`),
    })))}`))
    await expect.poll(where, { timeout: 30_000 }).toBe('reached')
    const stored = card.locator('[data-testid="org-thread-bubble"]', { hasText: words })
    await expect.poll(async () => ((await stored.count()) ? 'drawn' : `not drawn: ${slots.join(' > ')}; ${(await card.count()) ? (await card.innerText()).replace(/\s+/g, ' ').slice(0, 300) : 'no card'}`), { timeout: 30_000 }).toBe('drawn')
    await expect(card.getByTestId('org-thread-sending')).toHaveCount(0)
    await still(page, card, `6-${width}-stored`)
    // Refused: the error in the same slot, his words back in the field, no sending line left, nothing moved.
    sends!.fail = true
    const failWords = `Or the broad beans instead, at ${width}?`
    const other = await reach(view, ids.fail)
    await fieldOf(other).click()
    await page.keyboard.type(failWords)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
    const failFrames = sampleFrames(page, ids.fail, null, 4_000)
    await page.keyboard.press('Enter')
    await expect.poll(() => sends!.count).toBe(2)
    await expect(other.getByTestId('org-thread-sending')).toContainText(failWords)
    sends!.release()
    await expect(fieldBoxOf(other).getByTestId('org-thread-follow-failed')).toBeVisible()
    await expect(fieldOf(other)).toHaveValue(failWords)
    await expect(other.getByTestId('org-thread-sending')).toHaveCount(0)
    const failMoved = spread(await failFrames)
    expect(failMoved.bottom, `at the failure the card's bottom moved ${failMoved.bottom} px`).toBeLessThanOrEqual(1)
    expect(failMoved.next, `at the failure the next card's top moved ${failMoved.next} px`).toBeLessThanOrEqual(1)
    await still(page, other, `6-${width}-failed`)
  })
}
