/**
 * A boxed card's ONE reply field, the card's own at its end (2026-12-20, the task owner after review r1:
 * the field never moves into a box; experiment threads_box_input; web/src/components/org/thread-card-field.tsx),
 * filing his words under the open decision, else the newest box that takes words, read at his send. Through
 * the built page on a node's Threads-only view, on invented bakery content:
 *
 *  1. a two-box card draws one field, the card's, after its boxes, and none in a box; it files under the
 *     newest box; his words typed there and sent: that box greys in place with "Replied"
 *     (threads_ack_stays), the first keeps its Acknowledge, his words stand in the line under the field, no box
 *     comes for them, the same field keeps the focus, and nothing moved (0 px); the server filed the
 *     message with that box (`re`) and read that box alone;
 *  2. words typed in it wait under the card's one key over a reload; words an earlier version left under a
 *     box's own key show in it;
 *  3. a send that fails keeps its words in the field, with its "Not sent" line; a server that does not say
 *     it takes a box (/api/config sendCapabilities) gets nothing, and the line says why ("Not sent: Walnut
 *     is updating. Try again in a minute."). After the send the focus stays in the field, never on a
 *     button: Enter once more acknowledges nothing. The card keeps its one field while a box is greyed,
 *     and he can still type in it (2026-12-18: after his Acknowledge he can still reply); so does a card
 *     greyed whole by the Acknowledge of its last box;
 *  4. switch off: the card's own field as today, in its actions row, and no field in a box;
 *  5. at 800 and in the dark a box's time and its Acknowledge never overlap, and the field sits under the
 *     last box, inside the card;
 *  6. a card waiting on his decision drawn with threads_one_card off: one field, the card's, none in a box;
 *  7. his words from a card's LAST unread box (2026-12-07, found by the phone port): that box greys
 *     "Replied", the card is never greyed whole nor says "Acknowledged", his question stands under the field
 *     within a second, the focus still in it, the card's top and group do not change; at the one
 *     timer's end it goes to the group its state puts it in (the node's turn: Working), his question a box of its own there.
 * Stills of each state into BOXINPUT_STILLS. Condition waits only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { anchorSend, boundsFrom, endWithoutConclusion, installEventStart, judgeUnder, type EventStartFrom, type EventStartPage } from './event-start'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { contrastOf, fieldBoxOnGround, removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bakery boxes ${STAMP}`
const STILLS = process.env.BOXINPUT_STILLS ?? 'test-results/boxinput-stills'
const BASE_ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'threads_ack_stays']
const ON = [...BASE_ON, 'threads_box_input']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true }
const T = { a: 'th-00000000b101', b: 'th-00000000b102', c: 'th-00000000b103', d: 'th-00000000b104', e: 'th-00000000b105', f: 'th-00000000b106' }
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

const PROVE = 'Twelve hours in the fridge, then an hour on the counter before it goes in.'
const OVEN = 'Two hundred and fifty degrees, with the lid on for the first twenty minutes.'
const START = 'snapshot-clean-turn:Started.'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A task with open work makes the project's lead the one to reach.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Oven check ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer: string, answerAgo: number) => ({ id, at: at(minAgo), text, via: 'chat', readsNothing: true, answer: { text: answer, at: at(answerAgo), part: true } })
  const base = (id: string, title: string, minAgo: number) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo) })
  // Each card: two questions of his, each answered, both unread: two boxes, each with its own Acknowledge.
  const two = (id: string, title: string, n: number, minAgo: number, q1: string, q2: string) => ({ ...base(id, title, minAgo), messages: [
    m(`tm-00000000b${n}a1`, minAgo + 20, q1, PROVE, minAgo + 10),
    m(`tm-00000000b${n}a2`, minAgo + 19, q2, OVEN, minAgo + 5),
  ] })
  const threads = [
    two(T.a, 'Sourdough loaf', 11, 1, 'How long should the dough prove?', 'And how hot should the oven be?'),
    two(T.b, 'Rye bread', 12, 2, 'How long does rye prove?', 'And at what heat does it bake?'),
    two(T.c, 'Focaccia', 13, 3, 'How long does focaccia prove?', 'And how hot for focaccia?'),
    two(T.d, 'Brioche', 14, 4, 'How long does brioche prove?', 'And how hot for brioche?'),
    // A decision waiting on him, under two answered questions.
    { ...two(T.e, 'Which flour', 15, 5, 'Is the rye flour in?', 'And the spelt?'), state: 'needs', reply: 'Which flour do we order for the week?', replyAt: at(5), options: [{ id: 'o-rye', label: 'Rye', recommended: true }, { id: 'o-spelt', label: 'Spelt' }] },
    // Its first answer read already: one unread box left, the last one.
    (() => { const t = two(T.f, 'Baguette', 16, 6, 'How long does a baguette prove?', 'And how hot for a baguette?'); t.messages[0] = { ...t.messages[0]!, readAt: at(7) } as typeof t.messages[0]; return t })(),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
/** The card's one reply field at its end (thread-card-field.tsx), its textarea, and where a send from it files now. */
const fieldBoxOf = (card: Locator) => card.locator('.org-thread-follow.is-card-field')
const fieldOf = (card: Locator) => fieldBoxOf(card).getByTestId('org-thread-follow-input')
const filesUnder = (card: Locator) => fieldBoxOf(card).getAttribute('data-files-under')
/** What he sent from it, in the line under it while the card holds its place (thread-sending.tsx). */
const sentLineOf = (card: Locator) => fieldBoxOf(card).getByTestId('org-thread-sending')
/** Fields inside a box: none (the one field is the card's). */
const boxFields = (card: Locator) => card.locator('[data-testid="org-thread-entry"] textarea')

/** The Threads-only page at `width`, the flags pinned (`off`: pinned off); `before`: runs on the page before its first load. */
async function openThreadsOnly(page: Page, request: Parameters<typeof send>[0], width: number, flags = ON, off: string[] = [], before?: () => Promise<void>): Promise<Locator> {
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags, off)
  await seedColumns(page, [lead.sid])
  await before?.()
  await loadHome(page)
  const view = panelOf(page).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  // T.c: a card no test takes away (T.a leaves once its boxes are all read).
  await expect(cardIn(view, T.c)).toBeVisible({ timeout: 30_000 })
  return view
}

async function still(card: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await card.scrollIntoViewIfNeeded()
  await card.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
}

/** The thread as the server holds it now. */
async function stored(request: Parameters<typeof send>[0], id: string): Promise<{ state: string; messages: Array<{ id: string; text: string; re?: string; readAt?: string }> }> {
  const list = (await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Array<{ id: string; state: string; messages: Array<{ id: string; text: string; re?: string; readAt?: string }> }> }
  return list.threads.find((t) => t.id === id)!
}

/** The top of every element that stays in view above where the new box comes (px from the window's top). */
async function topsAbove(view: Locator, card: Locator): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const own = (await card.getByTestId('org-thread-head').boundingBox())!.y
  for (const [i, c] of (await view.locator('[data-testid="org-thread"]:not([data-copy])').all()).entries()) {
    const head = await c.getByTestId('org-thread-head').boundingBox()
    // Cards below this one move down as it grows by a box: only what is above counts.
    if (head && head.y <= own) out[`card ${i} head`] = Math.round(head.y * 10) / 10
  }
  for (const [i, b] of (await boxesOf(card).all()).entries()) out[`box ${i}`] = Math.round((await b.boundingBox())!.y * 10) / 10
  return out
}

test('a two-box card: one field, the card\'s after its boxes, none in a box; a send from it greys the newest box "Replied", the first keeps its Acknowledge, his words stand in the line under the field, the same field keeps the focus, nothing above moved', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const a = cardIn(view, T.a)
  await a.scrollIntoViewIfNeeded()
  await expect(boxesOf(a)).toHaveCount(2)
  // Exactly one usable reply place per card (2026-12-19): the card's one field at its end; none in a box.
  await expect(a.getByTestId('org-thread-follow')).toHaveCount(1)
  await expect(fieldBoxOf(a)).toHaveCount(1)
  await expect(boxFields(a)).toHaveCount(0)
  const [first, second] = [boxesOf(a).nth(0), boxesOf(a).nth(1)]
  // After the last box, and it files under the newest box.
  const lastBottom = await second.evaluate((el) => el.getBoundingClientRect().bottom)
  expect((await fieldBoxOf(a).boundingBox())!.y, 'under the last box').toBeGreaterThanOrEqual(lastBottom - 0.5)
  expect(await filesUnder(a)).toBe('tm-00000000b11a2')
  // At rest the one field look of every card, one line with its send key shown.
  await expect(fieldOf(a)).toHaveAttribute('placeholder', 'Follow up on this request')
  await expect(fieldBoxOf(a).locator('.chat-input-controls')).toBeVisible()
  expect((await fieldBoxOf(a).locator('.chat-input-box').boundingBox())!.height).toBeLessThanOrEqual(36)
  await still(a, '1-two-boxes-1440-light')
  // Tab goes the field (its own keys with it), then on to the card's foot, never back into a box.
  await fieldOf(a).focus()
  const out = async (): Promise<string> => {
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      const where = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        return el?.closest('.org-thread-follow.is-card-field') ? '' : `${el?.closest('[data-testid="org-thread-entry"]') ? 'in a box' : 'after'} ${el?.dataset.testid ?? el?.className ?? ''}`
      })
      if (where) return where
    }
    return 'still in the field'
  }
  expect(await out()).toMatch(/^after /)
  await fieldOf(a).click()
  await page.keyboard.type('Can it prove in a basket?')
  await still(a, '2-typing-1440-light')
  const field = await fieldOf(a).elementHandle()
  const before = await topsAbove(view, a)
  await page.keyboard.press('Enter')
  // The box it filed under greys in place, "Replied" where its Acknowledge was; the first keeps its Acknowledge.
  await expect(second).toHaveAttribute('data-ack-stay-box', '')
  await expect(second.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
  await expect(first).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(first.getByTestId('org-thread-entry-ack')).toBeVisible()
  // His words stand in the line under the field, once, and no box comes for them while the greyed one stands (351bc05e0c:
  // drawn at once as a new box, they took every card below 117 px down): the field goes on filing under the newest box drawn.
  await expect(sentLineOf(a)).toContainText('Can it prove in a basket?')
  await expect(boxesOf(a)).toHaveCount(2)
  await expect(a.getByText('Can it prove in a basket?')).toHaveCount(1)
  expect(await filesUnder(a)).toBe('tm-00000000b11a2')
  await expect(fieldOf(a)).toHaveValue('')
  const now = await topsAbove(view, a)
  for (const [k, y] of Object.entries(before)) expect(now[k], `${k} stays where it was`).toBe(y)
  // Still one field, the same element, never drawn anew; he can type in it (the task owner, 2026-12-18: after he acknowledges he can still reply).
  await expect(a.getByTestId('org-thread-follow')).toHaveCount(1)
  await expect(boxFields(a)).toHaveCount(0)
  expect(await fieldOf(a).evaluate((el, was) => el === was, field), 'the same field').toBe(true)
  await expect(second.getByTestId('org-thread-bubble')).toHaveText('And how hot should the oven be?')
  await expect(fieldBoxOf(a)).not.toHaveAttribute('inert', '')
  await expect(fieldBoxOf(a)).not.toHaveAttribute('aria-hidden', 'true')
  await expect(fieldOf(a)).toBeEditable()
  expect(await fieldOf(a).evaluate((el) => getComputedStyle(el).pointerEvents)).not.toBe('none')
  // The focus stays in the text field, never on a button a second Enter would press.
  await expect(fieldOf(a)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(first).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(first.getByTestId('org-thread-entry-ack')).toBeVisible()
  await still(a, '3-followed-up-1440-light')
  // The server filed it with the box it follows and read that box alone.
  await expect.poll(async () => (await stored(request, T.a)).messages.find((x) => x.text === 'Can it prove in a basket?')?.re, { timeout: 30_000 }).toBe('tm-00000000b11a2')
  const t = await stored(request, T.a)
  expect(t.messages.find((x) => x.id === 'tm-00000000b11a2')!.readAt).toBeTruthy()
  expect(t.messages.find((x) => x.id === 'tm-00000000b11a1')!.readAt).toBeUndefined()
  // The last unread box acknowledged: the card greys whole, its one field drawn where it was and usable, nothing moved.
  const cardHeight = (await a.boundingBox())!.height
  await first.getByTestId('org-thread-entry-ack').click()
  await expect(a).toHaveAttribute('data-ack-stay', '')
  await expect(a.getByTestId('org-thread-follow')).toHaveCount(1)
  await expect(fieldOf(a)).toBeVisible()
  await expect(fieldBoxOf(a)).not.toHaveAttribute('inert', '')
  await expect(fieldOf(a)).toBeEditable()
  expect((await a.boundingBox())!.height).toBe(cardHeight)
  // He types in the greyed card's field: his words go in, and nothing moves, above them or below. The room under the field has one
  // line: what he sent stays in it as he types on, till the thread itself shows it (dac6a4d99f, 2026-12-25), and what is said of
  // these new words waits for that line to go.
  const aboveField = await topsAbove(view, a)
  const fieldTop = (await fieldOf(a).boundingBox())!.y
  const line = sentLineOf(a), target = a.locator('[data-testid="org-thread-field-target"]:not([aria-hidden])')
  await expect(line).toHaveCount(1)
  await expect(target).toHaveCount(0)
  await fieldOf(a).click()
  await page.keyboard.type('And the crust?')
  await expect(fieldOf(a)).toHaveValue('And the crust?')
  await expect(line).toContainText('Can it prove in a basket?')
  await expect(line).toBeVisible()
  await expect(target).toHaveCount(0)
  expect(await topsAbove(view, a), 'nothing above his words moved').toEqual(aboveField)
  expect((await fieldOf(a).boundingBox())!.y, 'the field where it was').toBe(fieldTop)
  const [said, under] = [(await line.boundingBox())!, (await fieldBoxOf(a).locator('.chat-input-box').boundingBox())!]
  expect(said.y, 'its line stands under the field').toBeGreaterThanOrEqual(under.y + under.height)
  expect((await a.boundingBox())!.height, 'not grown by its line').toBe(cardHeight)
  await still(a, '3b-acknowledged-whole-1440-light')
})

test('words typed in the card\'s field wait under its one key over a reload; words an earlier version left under a box\'s key show in it', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440, ON, [], async () => {
    // Words he typed in a box's own field of an earlier version (its own key per box).
    await page.addInitScript((id) => { if (!sessionStorage.getItem('seeded-box-draft')) { sessionStorage.setItem('seeded-box-draft', '1'); localStorage.setItem(`draft:thread-follow:${id}:box:tm-00000000b14a2`, 'Brioche with more butter?') } }, T.d)
  })
  const b = cardIn(view, T.b)
  await b.scrollIntoViewIfNeeded()
  await fieldOf(b).click()
  await page.keyboard.type('Can I use dark rye?')
  const d = cardIn(view, T.d)
  await d.scrollIntoViewIfNeeded()
  await expect(fieldOf(d)).toHaveValue('Brioche with more butter?')
  await expect(boxFields(d)).toHaveCount(0)
  await still(d, '4-carried-draft-1440-light')
  // The field keeps its words under the card's one key once he pauses (ChatInput's save after typing).
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `draft:thread-follow:${T.b}`), { timeout: 10_000 }).toContain('Can I use dark rye?')
  await page.reload()
  const again = panelOf(page).getByTestId('threads-only-view')
  await expect(cardIn(again, T.b)).toBeVisible({ timeout: 30_000 })
  await expect(fieldOf(cardIn(again, T.b))).toHaveValue('Can I use dark rye?', { timeout: 10_000 })
  await expect(boxFields(cardIn(again, T.b))).toHaveCount(0)
  await expect(fieldOf(cardIn(again, T.d))).toHaveValue('Brioche with more butter?')
  await still(cardIn(again, T.b), '5-draft-after-reload-1440-light')
})

test('a send that fails keeps its words in the card\'s field, with "Not sent"', async ({ page, request }) => {
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      let frame: { type?: string; method?: string; id?: string; payload?: Record<string, unknown> } = {}
      try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
      if (frame.type === 'req' && frame.method === 'session:send' && frame.payload?.threadRe) {
        socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Connection refused.' }))
        return
      }
      server.send(message)
    })
    server.onMessage((message) => socket.send(message))
  })
  const view = await openThreadsOnly(page, request, 1440)
  const c = cardIn(view, T.c)
  await c.scrollIntoViewIfNeeded()
  // The card's one field at its end files under its newest box (2026-12-20).
  const newest = boxesOf(c).nth(1)
  expect(await filesUnder(c)).toBe(await newest.getAttribute('data-entry'))
  await fieldOf(c).click()
  await page.keyboard.type('Rosemary or olives on top?')
  await page.keyboard.press('Enter')
  await expect(fieldBoxOf(c).getByTestId('org-thread-follow-failed')).toHaveText('Not sent. Your words and pictures are still here.')
  // Small red words read 4.5:1 or more on the card (the error red was 3.55:1 on white).
  expect(await contrastOf(fieldBoxOf(c).getByTestId('org-thread-follow-failed'))).toBeGreaterThanOrEqual(4.5)
  await expect(fieldOf(c)).toHaveValue('Rosemary or olives on top?')
  await expect(newest).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(newest.getByTestId('org-thread-entry-ack')).toBeVisible()
  await expect(boxesOf(c)).toHaveCount(2)
  await still(c, '6-send-failed-1440-light')
})

test('a server that does not say it takes a box: "Not sent" says why, his words stay, nothing is filed', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  // The page asks /api/config once, at its newest box send (web/src/utils/server-sends.ts): an older server says no sendCapabilities.
  await page.route('**/api/config', async (route) => {
    const res = await route.fetch().catch(() => null)
    if (!res) return route.continue().catch(() => {})
    const body = await res.json().catch(() => ({})) as Record<string, unknown>
    delete body.sendCapabilities
    await route.fulfill({ response: res, json: body }).catch(() => {})
  })
  const c = cardIn(view, T.c)
  await c.scrollIntoViewIfNeeded()
  // The card's one field at its end files under its newest box (2026-12-20).
  const newest = boxesOf(c).nth(1)
  await fieldOf(c).click()
  await page.keyboard.type('Sea salt or rock salt?')
  await page.keyboard.press('Enter')
  await expect(fieldBoxOf(c).getByTestId('org-thread-follow-failed')).toHaveText('Not sent: Walnut is updating. Try again in a minute.')
  await expect(fieldOf(c)).toHaveValue('Sea salt or rock salt?')
  await expect(newest).not.toHaveAttribute('data-ack-stay-box', '')
  await page.waitForTimeout(1_000)
  expect((await stored(request, T.c)).messages.some((x) => x.text === 'Sea salt or rock salt?')).toBe(false)
  await page.unroute('**/api/config')
  await still(c, '6b-not-sent-why-1440-light')
})

test('switch off: the card\'s own field as today, in its actions row, no field in a box', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440, BASE_ON, ['threads_box_input'])
  const c = cardIn(view, T.c)
  await c.scrollIntoViewIfNeeded()
  await expect(boxesOf(c)).toHaveCount(2)
  await expect(boxFields(c)).toHaveCount(0)
  await expect(fieldBoxOf(c)).toHaveCount(0)
  await expect(c.getByTestId('org-thread-follow')).toHaveCount(1)
  await expect(c.locator('.org-thread-actions [data-testid="org-thread-follow"]')).toHaveCount(1)
  await expect(c.getByTestId('org-thread-follow-input')).toHaveAttribute('placeholder', 'Follow up on this request')
  // On a white card too, the empty field reads as a box: its fill steps off the white and its edge shows (2026-12-21).
  const g = await fieldBoxOnGround(c.getByTestId('org-thread-follow-input'))
  expect(g.step, 'the field\'s fill stands off the card').toBeGreaterThanOrEqual(8)
  expect(g.edgeWidth > 0 && g.edgeAlpha > 0.05, 'the field\'s edge shows').toBe(true)
  await still(c, '7-switch-off-1440-light')
})

for (const [width, theme] of [[800, 'light'], [800, 'dark'], [1440, 'dark']] as const) {
  test(`at ${width}, ${theme}: a box's time and its Acknowledge never overlap; the card's field sits under its last box, inside the card`, async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: theme })
    const view = await openThreadsOnly(page, request, width)
    const c = cardIn(view, T.c)
    await c.scrollIntoViewIfNeeded()
    // One field per card, the card's (2026-12-20); every box has its time and its Acknowledge.
    await expect(fieldBoxOf(c)).toHaveCount(1)
    await expect(boxFields(c)).toHaveCount(0)
    const all = await boxesOf(c).all()
    for (const b of all) {
      const parts = [
        ['time', await b.locator('.org-thread-entry-by').boundingBox()],
        ['acknowledge', await b.getByTestId('org-thread-entry-ack').boundingBox()],
      ] as const
      for (const [name, r] of parts) expect(r, `${name} is drawn`).toBeTruthy()
      const p = parts[0][1]!, q = parts[1][1]!
      const apart = p.x + p.width <= q.x + 0.5 || q.x + q.width <= p.x + 0.5 || p.y + p.height <= q.y + 0.5 || q.y + q.height <= p.y + 0.5
      expect(apart, 'its time and its Acknowledge do not overlap').toBe(true)
    }
    // The field: under the last box, inside the card; its placeholder reads 4.5:1 or more, in both themes.
    const f = (await fieldBoxOf(c).boundingBox())!
    const last = (await all[all.length - 1]!.boundingBox())!
    const card = (await c.boundingBox())!
    expect(f.y, 'under the last box').toBeGreaterThanOrEqual(last.y + last.height - 0.5)
    expect(f.x).toBeGreaterThanOrEqual(card.x)
    expect(f.x + f.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
    expect(await contrastOf(fieldOf(c), { placeholder: true }), 'the placeholder\'s contrast').toBeGreaterThanOrEqual(4.5)
    // It reads as a box at a glance: its fill steps off the card's grey ground and its edge shows (2026-12-21).
    const g = await fieldBoxOnGround(fieldOf(c))
    expect(g.step, 'the field\'s fill stands off the ground').toBeGreaterThanOrEqual(8)
    expect(g.edgeWidth > 0 && g.edgeAlpha > 0.05, 'the field\'s edge shows').toBe(true)
    await still(c, `8-foot-${width}-${theme}`)
  })
}

test('a card waiting on his decision, drawn with threads_one_card off: one field, the card\'s, none in a box, as on every open card', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440, ON.filter((f) => f !== 'threads_one_card'), ['threads_one_card'])
  const e = cardIn(view, T.e)
  await e.scrollIntoViewIfNeeded()
  await expect(e).toBeVisible()
  // 2026-12-07: no place to reply on a card in needs was a defect (thread-decision-body-guard.test.ts); since
  // 2026-12-20 a card has one field, the card's at its end, and no box draws one.
  await expect(e.getByTestId('org-thread-follow')).toHaveCount(1)
  await expect(fieldBoxOf(e)).toHaveCount(1)
  await expect(boxFields(e)).toHaveCount(0)
  await expect(e.locator('textarea')).toHaveCount(1)
  await still(e, '9-needs-one-card-off-1440-light')
})

/** The ends on the page: each greyed card's and box's own, each head's last of its group (data-ack-until). */
async function untils(page: Page): Promise<number[]> {
  return page.evaluate(() => [...new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-testid="threads-only-view"] [data-ack-until]')).map((e) => Number(e.dataset.ackUntil)))])
}
/** Every greyed card's minute is over now: the page's clock moves more than 10 s past the last end and the page hears visibilitychange, as after a sleep (thread-ack-stays.spec.ts endTimer). */
async function endTimer(page: Page): Promise<void> {
  await page.evaluate((ends) => {
    const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
    if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
    w.__ackShift! += Math.max(0, Math.max(...ends) + 11_000 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
  }, await untils(page))
}

test('his words filed under the card\'s last unread box: that box "Replied", never the card greyed whole; his question under the field at once, the focus still in it; the card keeps its place, then goes where its state puts it', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const f = cardIn(view, T.f)
  await f.scrollIntoViewIfNeeded()
  await expect(boxesOf(f)).toHaveCount(1)
  const last = boxesOf(f).nth(0)
  await expect(last.getByTestId('org-thread-entry-ack')).toBeVisible()
  const group = await f.getAttribute('data-group')
  expect(group, 'his to read').toBe('read')
  const head = async () => Math.round((await f.getByTestId('org-thread-head').boundingBox())!.y * 10) / 10
  expect(await filesUnder(f)).toBe(await last.getAttribute('data-entry'))
  await fieldOf(f).click()
  await page.keyboard.type('Can it bake on a stone?')
  const before = await topsAbove(view, f)
  const top = await head()
  // Page side, every frame from his Enter: when his question is drawn and when the card's field has the focus.
  await installEventStart(page)
  await page.evaluate((id) => {
    const w = window as unknown as EventStartPage & { __r5?: { sent?: number; from?: EventStartFrom; box?: number; focus?: number } }
    const r: { sent?: number; from?: EventStartFrom; box?: number; focus?: number } = (w.__r5 = {})
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || r.sent !== undefined) return
      const s = w.__walnutEventStart(e)
      r.sent = s.t0
      r.from = s.from
    }, { capture: true, once: true })
    const tick = () => {
      const card = document.querySelector(`[data-testid="threads-only-view"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      const a = document.activeElement
      if (r.sent !== undefined && r.box === undefined && card?.querySelector('[data-testid="org-thread-sending"]')?.textContent?.includes('Can it bake on a stone?')) r.box = performance.now()
      if (r.sent !== undefined && r.focus === undefined && !!a && !!card?.contains(a) && a.matches('.org-thread-follow.is-card-field [data-testid="org-thread-follow-input"]')) r.focus = performance.now()
      if (r.box === undefined || r.focus === undefined) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, T.f)
  const sentAt = await anchorSend(page)
  await page.keyboard.press('Enter')
  // The box he typed in greys with "Replied"; the card is not greyed whole and says no "Acknowledged".
  await expect(last).toHaveAttribute('data-ack-stay-box', '')
  await expect(last.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
  await expect(f).not.toHaveAttribute('data-ack-stay', '')
  await expect(f.getByTestId('thread-ack-stay-label')).toHaveCount(1)
  // His question: in the line under the field within a second, no box of its own while the greyed one stands (351bc05e0c), the focus still in the field.
  await expect(sentLineOf(f)).toContainText('Can it bake on a stone?', { timeout: 1_000 })
  await expect(boxesOf(f)).toHaveCount(1)
  await expect(fieldOf(f)).toBeFocused({ timeout: 1_000 })
  const r5 = await page.evaluate(() => (window as unknown as { __r5: { sent: number; from: EventStartFrom; box: number; focus: number } }).__r5)
  // In whole ms at both ends (event-start.ts).
  const from = (at: number) => { const b = boundsFrom({ t0: r5.sent, from: r5.from }, at, sentAt); return { lower: Math.round(b.lower), upper: Math.round(b.upper) } }
  const took = { box: from(r5.box), focus: from(r5.focus) }
  console.log('boxlast from his Enter (ms)', JSON.stringify(took))
  const reasons: string[] = []
  judgeUnder(reasons, 'his question drawn within a second', took.box, 1_000)
  judgeUnder(reasons, 'the focus in the field within a second', took.focus, 1_000)
  // Nothing above it moved, nor its own top; it stays in its group.
  expect(await head(), 'the card\'s top').toBe(top)
  const now = await topsAbove(view, f)
  for (const [k, y] of Object.entries(before)) expect(now[k], `${k} stays where it was`).toBe(y)
  await expect(f).toHaveAttribute('data-group', group!)
  await still(f, 'r5-last-followed-1440-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await still(f, 'r5-last-followed-1440-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // The server filed it with that box and made it the node's turn.
  await expect.poll(async () => (await stored(request, T.f)).messages.find((x) => x.text === 'Can it bake on a stone?')?.re, { timeout: 30_000 }).toBe('tm-00000000b16a2')
  expect((await stored(request, T.f)).state).toBe('working')
  await expect(f).toHaveAttribute('data-group', group!)
  // Its minute is over while he is in its field: it stays. Once he leaves the field it goes to the group its state puts it in.
  expect(await untils(page), 'an end on the page').not.toHaveLength(0)
  await endTimer(page)
  await framesDrawn(page, 30)
  await expect(f, 'he is in its field').toHaveAttribute('data-group', group!)
  await expect(fieldOf(f)).toBeFocused()
  // After a send the focus stays in the field till he presses somewhere (web/src/utils/composer-caret-keep.ts), and the card stands on the list's middle line: he scrolls on, till it is out of view.
  const stood = await f.evaluate((el) => { let b: Element | null = el; while (b && !/auto|scroll/.test(getComputedStyle(b).overflowY)) b = b.parentElement; const r = b!.getBoundingClientRect(); return { top: b!.scrollTop, toEdge: r.bottom - el.getBoundingClientRect().top, x: r.left + r.width / 2, y: r.top + 60 } })
  await page.mouse.move(stood.x, stood.y)
  expect(stood.top, 'the list has room to scroll the card, its last, out below').toBeGreaterThan(stood.toEdge)
  await page.mouse.wheel(0, -stood.top)
  await expect(view.locator(`[data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"][data-thread-id="${T.f}"]:not([data-copy])`)).toHaveCount(0, { timeout: 10_000 })
  const working = view.locator('[data-testid="org-thread-group"][data-group="working"]')
  await expect(working).toHaveCount(1)
  if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
  const moved = working.locator(`[data-testid="org-thread"][data-thread-id="${T.f}"]:not([data-copy])`)
  await expect(moved).toBeVisible({ timeout: 10_000 })
  await expect(moved).not.toHaveAttribute('data-ack-stay', '')
  await expect(moved.getByTestId('thread-ack-stay-label')).toHaveCount(0)
  // Nothing holds the card now: his question is a box of its own, once.
  await expect(boxesOf(moved).last().getByTestId('org-thread-bubble').last()).toHaveText('Can it bake on a stone?')
  await expect(moved.getByText('Can it bake on a stone?')).toHaveCount(1)
  await still(moved, 'r5-last-released-1440-light')
  endWithoutConclusion(test, reasons)
})
