/**
 * A chat thread card greys the moment he sends his Reply from it, not when the server takes it
 * (experiment threads_chat_cards; 2026-12-14: on a busy machine the card stayed white with its
 * Acknowledge for up to 4.8 s after his Enter; web/src/components/sessions/chat-thread-card-grey.ts
 * repliedOn). The page holds his send back by 3 s on its way to the server (a test hook on the page's
 * socket, never a pause in product code), and the walk reads every frame:
 *
 *  - within 300 ms of Enter the card is grey with the list's word ("Replied") and no Acknowledge in sight;
 *  - the card, its foot and the card under it take their final place at his Enter and keep it through
 *    the server's accept (the Reply row leaves at the Enter, its words drawn under the card once);
 *  - when the answer arrives (a new card of the thread under the chat's later turns), the old card and
 *    the card under it do not move (within 2 px);
 *  - his next press outside the old card moves nothing either: the answer says something else, so the old
 *    card keeps its words (chat-card-fold.ts, 2026-12-23);
 *  - a send the page refuses turns the card white again with its Acknowledge, his words back in the field.
 *
 * Stills (at most 1280 px wide) go to GREY_NOW_SHOTS (default test-results/chat-card-grey-now-shots/).
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read; the lead's own session runs on the stand-in CLI
 * (tests/providers/mock-claude.mjs), so his Reply is filed by the server and answered by that session.
 */
import fs from 'node:fs'
import { anchorSend, boundsFrom, endWithoutConclusion, installEventStart, judgeUnder, type EventStartFrom, type EventStartPage } from './event-start'
import { beforeAnySend, sentRowTimeFrom } from './sent-row-time'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { gateFiles } from './gate-files'
import { sayDirective } from './card-stream-helpers'
import { holdSends } from './chat-card-send-hold'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { WAITING_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'
import { holdsStill } from './holds-still-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card grey now ${STAMP}`
const SHOTS = process.env.GREY_NOW_SHOTS ?? 'test-results/chat-card-grey-now-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { drip: 'th-00000000cf01', bean: 'th-00000000cf02', fern: 'th-00000000cf03' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']
const START = 'snapshot-clean-turn:Started.'
/** How long the page holds his send back on its way to the server. */
const HOLD_MS = 3_000

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(40)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `GN_ASK how are the beds? ${STAMP}`
const DRIP = 'GN_DRIP Watering moved to 6 am, and mulch goes on the two south beds this week.'
const BEAN = 'GN_BEAN The bean row is staked; the canes lean a little to the east.'
const FERN = 'GN_FERN The fern bed is weeded and edged with the old bricks.'
const END = (id: string) => `<walnut-card thread="${id}" state="answered" latest="Garden news"/>`
const PARTS: Array<[string, string]> = [[T.drip, DRIP], [T.bean, BEAN], [T.fern, FERN]]
const WRITTEN = PARTS.map(([id, words]) => [cardOpenLine(id), words, END(id)].join('\n')).join('\n\n')
/** Turns of the chat around the cards' row, each taller than a line, so the chat scrolls and the cards sit mid-history. */
function turns(tag: string, n: number, from: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_x, i) => [
    { role: 'user', text: `${tag} ask ${i}: how are the roses?`, timestamp: beforeAnySend(at(from - i)), msgId: `${tag}-u${i}` },
    { role: 'assistant', text: `${tag} answer ${i}: the roses are fine.\n\n${'The bed was weeded and watered again. '.repeat(14)}`, timestamp: at(from - i - 0.2), msgId: `${tag}-a${i}` },
  ]).flat()
}
const ROWS = [
  ...turns('GN_BEFORE', 4, 60),
  { role: 'user', text: ASK, timestamp: beforeAnySend(at(41)), msgId: 'gn-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${END(id)}`).join('\n'), timestamp: REPLY_AT, msgId: 'gn-1', wrote: PARTS.map(([id]) => ({ id, turnAt: FILED_AT })) },
  ...turns('GN_AFTER', 6, 30),
]
const GATES = gateFiles(STAMP, 'grey-now')
const ANSWER_LINES = ['<walnut-card open="{thread}"/>', 'GN_ANSWER The drip line can wait [[gate]] until Saturday.', '<walnut-card thread="{thread}" state="answered" latest="Drip line"/>']

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true, threads_box_input: true, threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true })
  const old = (id: string) => [{ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }]
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  const threads = [
    { ...base(T.drip, 'Drip line'), messages: old('tm-00000000cf11'), reply: DRIP, replyAt: FILED_AT },
    { ...base(T.bean, 'Bean row'), messages: old('tm-00000000cf21'), reply: BEAN, replyAt: FILED_AT },
    { ...base(T.fern, 'Fern bed'), messages: old('tm-00000000cf31'), reply: FERN, replyAt: FILED_AT },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, threads)
  // The lead's own session, on the stand-in CLI: where his Reply goes, and what answers it.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()) as { session?: { turnEnds?: { last?: string } } }).session?.turnEnds?.last ?? '', { timeout: 60_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  GATES.clear()
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

test.beforeEach(async ({ page }) => {
  await pinPageFlags(page, FLAGS, ['top_thread'])
})

async function openChat(page: Page, rows: Array<Record<string, unknown>>, written: Record<string, string> = {}) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await holdSends(page)
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = rows.map((r) => ({ ...r, ...(r.msgId === 'gn-1' ? { rawText: WRITTEN } : typeof r.msgId === 'string' && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('GN_AFTER', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  return { hist, errors, panel }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`).first()
const fieldOf = (card: Locator) => card.getByTestId('org-thread-box-follow-input')

type Stored = { id: string; messages: Array<{ id: string; text: string; answer?: { text: string; at?: string } }> }
async function stored(request: APIRequestContext, id: string): Promise<Stored | undefined> {
  return (((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Stored[] }).threads ?? []).find((x) => x.id === id)
}

/** A still of the card, cut to the chat's box and at most 1280 px wide. */
async function shot(page: Page, hist: Locator, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = (await target.boundingBox())!
  const view = (await hist.boundingBox())!
  const top = Math.max(box.y - 8, view.y)
  const bottom = Math.min(box.y + box.height + 8, view.y + view.height)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: Math.max(0, box.x - 8), y: top, width: Math.min(1280, box.width + 16), height: Math.max(1, bottom - top) } })
}

/** Wheels the chat until the card's top stands near `y` on screen. */
async function wheelCardTo(page: Page, hist: Locator, card: Locator, y: number) {
  await hist.hover()
  for (let i = 0; i < 6; i++) {
    const off = (await card.boundingBox())!.y - y
    if (Math.abs(off) < 20) break
    await page.mouse.wheel(0, off)
    await page.waitForTimeout(300)
  }
}

/** One frame as the sampler reads it: the card's box, its foot, its Reply row, his words under it, the card under it. */
interface Frame { t: number; top: number; height: number; foot: number | null; row: number | null; sent: number | null; next: number; greyed: boolean; label: string | null; ackSeen: boolean; waits: boolean; sending: boolean }

/**
 * Reads every frame of `card` (and the card `next` under it) from now until `stop()` in the page.
 * `enter`: the time of his Enter in its field, on the page's clock, and `from`, where it was read
 * (event-start.ts: from the listener, what is measured from it is a lower bound).
 */
async function sampleFrames(card: Locator, nextId: string): Promise<{ stop: () => Promise<{ frames: Frame[]; enter: number; from: EventStartFrom }> }> {
  await installEventStart(card.page())
  await card.evaluate((el, id) => {
    const w = window as unknown as EventStartPage & { __gnFrames: Frame[]; __gnStop: boolean; __gnEnter: number; __gnFrom: EventStartFrom }
    w.__gnFrames = []
    w.__gnStop = false
    w.__gnEnter = Number.NaN
    w.__gnFrom = 'event'
    el.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Enter' || !Number.isNaN(w.__gnEnter)) return
      const s = w.__walnutEventStart(e)
      w.__gnEnter = s.t0
      w.__gnFrom = s.from
    }, { capture: true })
    const h = (x: Element | null) => (x ? x.getBoundingClientRect().height : null)
    const step = () => {
      const r = el.getBoundingClientRect()
      const next = el.ownerDocument.querySelector(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
      const ack = el.querySelector<HTMLElement>('[data-testid="chat-thread-card-ack"]')
      const row = el.querySelector<HTMLElement>('[data-testid="chat-thread-card-reply-row"]')
      w.__gnFrames.push({
        t: performance.now(), top: r.top, height: r.height,
        foot: h(el.querySelector('.chat-thread-card-foot')),
        row: row && row.offsetParent ? row.getBoundingClientRect().height : null,
        sent: h(el.querySelector('[data-testid="chat-thread-card-sent"]')),
        next: next ? next.getBoundingClientRect().top : Number.NaN,
        greyed: el.hasAttribute('data-ack-stay-box'),
        label: el.querySelector('[data-testid="thread-ack-stay-label"]')?.textContent ?? null,
        ackSeen: !!ack && ack.offsetParent !== null && getComputedStyle(ack).visibility === 'visible' && Number(getComputedStyle(ack).opacity) > 0.05,
        waits: !!el.querySelector('[data-testid="chat-thread-card-waits"]'),
        sending: !!el.querySelector('[data-testid="chat-thread-card-sending"]'),
      })
      if (!w.__gnStop) requestAnimationFrame(step)
    }
    step()
  }, nextId)
  return {
    stop: () => card.evaluate(() => {
      const w = window as unknown as { __gnFrames: Frame[]; __gnStop: boolean; __gnEnter: number; __gnFrom: EventStartFrom }
      w.__gnStop = true
      return { frames: w.__gnFrames, enter: w.__gnEnter, from: w.__gnFrom }
    }),
  }
}

/** The most a field of the frames moves across them. */
const spread = (frames: readonly Frame[], f: (x: Frame) => number | null) => {
  const xs = frames.map(f).filter((x): x is number => x !== null && Number.isFinite(x))
  return xs.length ? Math.max(...xs) - Math.min(...xs) : 0
}
const round = (x: number) => Math.round(x * 10) / 10

test('a send the page refuses: grey at his Enter, then white again with its Acknowledge and his words back in the field', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const { hist, errors } = await openChat(page, ROWS)
  const bean = cardOf(hist, T.bean)
  await expect(bean).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  await wheelCardTo(page, hist, bean, (await hist.boundingBox())!.y + 120)
  await bean.getByTestId('chat-thread-card-reply').click()
  await fieldOf(bean).fill('GN_FAIL is the hose long enough?')
  await page.evaluate((ms) => { (window as unknown as { __gnHold: { ms: number; refuse: string } }).__gnHold = { ms, refuse: 'Not sent: the garden gate is shut.', left: Number.NaN } as never }, 1_500)
  const s = await sampleFrames(bean, T.fern)
  const sentAt = await anchorSend(page)
  await fieldOf(bean).press('Enter')
  // Grey at once, while the send is on its way.
  await expect(bean).toHaveAttribute('data-ack-stay-box', '', { timeout: 300 })
  await expect(bean.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
  // Refused: white again, its Acknowledge his to press, his words back in the field with the reason.
  await expect(bean.getByTestId('org-thread-follow-failed')).toHaveText('Not sent: the garden gate is shut.', { timeout: 10_000 })
  await expect(fieldOf(bean)).toHaveValue('GN_FAIL is the hose long enough?')
  await expect(bean).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(bean.getByTestId('chat-thread-card-ack')).toBeVisible()
  await expect(bean.getByTestId('chat-thread-card-sent')).toHaveCount(0)
  await expect(hist.locator('.session-msg-user').filter({ hasText: 'GN_FAIL' })).toHaveCount(0)
  const { frames, enter, from } = await s.stop()
  const greyAt = frames.find((f) => f.t >= enter && f.greyed)?.t ?? Number.NaN
  test.info().annotations.push({ type: 'refused', description: `grey ${round(greyAt - enter)} ms after Enter` })
  const reasons: string[] = []
  judgeUnder(reasons, 'greyed within 300 ms of Enter', boundsFrom({ t0: enter, from }, greyAt, sentAt), 300)
  await shot(page, hist, bean, 'refused-1280')
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

test('his Reply greys the card at his Enter; nothing moves at the server\'s accept; the old card stays put when the answer arrives', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const rows: Array<Record<string, unknown>> = [...ROWS]
  const written: Record<string, string> = {}
  const { hist, errors } = await openChat(page, rows, written)
  const drip = cardOf(hist, T.drip)
  await expect(drip).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  await expect(drip.getByTestId('chat-thread-card-ack')).toBeVisible()
  // Mid-history: the chat does not follow its end, so any move of the card is the card's own.
  await wheelCardTo(page, hist, drip, (await hist.boundingBox())!.y + 120)
  await drip.getByTestId('chat-thread-card-reply').click()
  await expect(fieldOf(drip)).toBeFocused()
  const gate = await GATES.make('drip')
  await fieldOf(drip).fill(`${sayDirective(ANSWER_LINES, gate)} GN_REPLY is the hose long enough?`)
  await page.evaluate((ms) => { (window as unknown as { __gnHold: { ms: number } }).__gnHold.ms = ms }, HOLD_MS)
  await page.waitForTimeout(300)
  const s = await sampleFrames(drip, T.bean)
  const sentAt = await anchorSend(page)
  await fieldOf(drip).press('Enter')
  // Grey with the list's word and no Acknowledge, while the send is still held in the page.
  await expect(drip).toHaveAttribute('data-ack-stay-box', '', { timeout: 300 })
  await expect(drip.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
  await expect(drip.getByTestId('chat-thread-card-ack')).toBeHidden()
  await expect(drip.getByTestId('chat-thread-card-sending')).toBeVisible()
  // His words stand once from his Enter: on the card, as this chat shows another session than the one they go to.
  const saidOnce = async () => {
    await expect(hist.locator('.session-msg-user:not(.org-thread-bubble)').filter({ hasText: 'GN_REPLY' })).toHaveCount(0)
    await expect(drip.getByTestId('org-thread-bubble')).toHaveCount(1)
  }
  await saidOnce()
  await page.waitForTimeout(400)
  await shot(page, hist, drip, 'pending-1280')
  // The server's accept: the wait line, drawn only once it took the send.
  await expect(drip.getByTestId('chat-thread-card-waits')).toHaveText(WAITING_WORDS, { timeout: 30_000 })
  await expect(drip.getByTestId('chat-thread-card-reply-row')).toHaveAttribute('data-ready', '', { timeout: 10_000 })
  await page.waitForTimeout(1_500)
  await saidOnce()
  const { frames, enter, from } = await s.stop()
  await shot(page, hist, drip, 'accepted-1280')
  const left = await page.evaluate(() => (window as unknown as { __gnHold: { left: number } }).__gnHold.left)
  const after = frames.filter((f) => f.t >= enter)
  const greyAt = after.find((f) => f.greyed && f.label === REPLIED_WORD && !f.ackSeen)?.t ?? Number.NaN
  const acceptAt = after.find((f) => f.waits)?.t ?? Number.NaN
  // The card's place once his Enter has drawn (the first frame his words show): kept from then to the end.
  const settled = after.filter((f) => f.t >= enter + 300)
  const before = frames.filter((f) => f.t < enter).pop()!
  const atEnter = after.find((f) => f.sent !== null)!
  const report = {
    greyMs: round(greyAt - enter), heldMs: round(left - enter), acceptMs: round(acceptAt - enter),
    beforeHeight: round(before.height), enterHeight: round(atEnter.height), finalHeight: round(after[after.length - 1]!.height),
    heightSpread: round(spread(settled, (f) => f.height)), topSpread: round(spread(after, (f) => f.top)), nextSpread: round(spread(settled, (f) => f.next)),
    footSpread: round(spread(settled, (f) => f.foot)), sentSpread: round(spread(settled, (f) => f.sent)),
  }
  test.info().annotations.push({ type: 'send', description: JSON.stringify(report) })
  console.log(`[grey-now] send ${JSON.stringify(report)}`)
  const reasons: string[] = []
  judgeUnder(reasons, 'greyed within 300 ms of Enter', boundsFrom({ t0: enter, from }, greyAt, sentAt), 300)
  expect(acceptAt - enter, 'the accept came after the hold').toBeGreaterThan(HOLD_MS - 200)
  // Until the accept, never white again.
  expect(after.filter((f) => f.t >= greyAt && f.t <= acceptAt + 1_000).every((f) => f.greyed)).toBe(true)
  expect(report.heightSpread, 'the card keeps the height it took at his Enter').toBeLessThanOrEqual(1)
  expect(report.nextSpread, 'the card under it does not move after his Enter').toBeLessThanOrEqual(1)
  expect(report.topSpread, 'the card\'s top does not move').toBeLessThanOrEqual(1)

  // The answer: the session's answer filed under his Reply, then the chat's new row with the thread's new card.
  const s2 = await sampleFrames(drip, T.bean)
  GATES.open(gate)
  await expect.poll(async () => !!(await stored(request, T.drip))?.messages.find((m) => m.text.includes('GN_REPLY'))?.answer, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe(true)
  await expect(drip.getByTestId('chat-thread-card-waits')).toHaveCount(0, { timeout: 30_000 })
  const reply = (await stored(request, T.drip))!.messages.find((m) => m.text.includes('GN_REPLY'))!
  const answerAt = reply.answer?.at ?? new Date().toISOString()
  rows.push({ role: 'user', text: reply.text, timestamp: sentRowTimeFrom(new Date(Date.parse(answerAt) - 2_000).toISOString()), msgId: 'gn-ans-u' })
  rows.push({ role: 'assistant', text: reply.answer!.text, hidden: `${cardOpenLine(T.drip)}\n${END(T.drip)}`, timestamp: answerAt, msgId: 'gn-ans' })
  written['gn-ans'] = [cardOpenLine(T.drip), reply.answer!.text, END(T.drip)].join('\n')
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: ['qm-gn-ans'] })
  await expect(hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.drip}"]`)).toHaveCount(2, { timeout: 30_000 })
  await page.waitForTimeout(1_500)
  const answered = await s2.stop()
  const foot = await drip.evaluate((el) => ({
    foot: el.getAttribute('data-foot'),
    lines: Array.from(el.querySelectorAll('[data-testid="chat-thread-card-foot-line"], .chat-thread-card-foot')).map((x) => ({ cls: x.className, h: Math.round(x.getBoundingClientRect().height), text: (x as HTMLElement).innerText.trim() })),
  }))
  const moved = { topSpread: round(spread(answered.frames, (f) => f.top)), heightSpread: round(spread(answered.frames, (f) => f.height)), nextSpread: round(spread(answered.frames, (f) => f.next)), foot }
  test.info().annotations.push({ type: 'answer', description: JSON.stringify(moved) })
  console.log(`[grey-now] answer ${JSON.stringify(moved)}`)
  await shot(page, hist, drip, 'answered-1280')
  // The old card he replied on stays greyed, in place.
  await expect(drip).toHaveAttribute('data-ack-stay-box', '')
  await expect(drip.getByTestId('thread-ack-stay-label')).toHaveText(REPLIED_WORD)
  expect(moved.topSpread, 'the old card does not move when the answer arrives').toBeLessThanOrEqual(2)
  expect(moved.nextSpread, 'nor the card under it').toBeLessThanOrEqual(2)
  // No foot line that takes room and says nothing.
  for (const l of foot.lines) expect(l.h === 0 || l.text.length > 0, `${l.cls}: an empty foot line`).toBe(true)
  // His next press outside the card: the answer's card says something else, so the old one keeps its
  // words, greyed (2026-12-23; only a duplicate folds: chat-card-fold.ts foldsUnder).
  await hist.getByText('GN_AFTER answer 0', { exact: false }).first().click()
  await holdsStill(page, async () => { expect(await drip.getAttribute('data-folded')).toBeFalsy() })
  await expect(drip).toHaveAttribute('data-ack-stay-box', '')
  await expect(hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.drip}"]`).last()).not.toHaveAttribute('data-folded', /.+/)
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})
