/**
 * Every finished thread card in the chat has a Reply key (experiment threads_chat_cards;
 * web/src/components/sessions/chat-card-reply.tsx, chat-card-reply-model.ts). A key first: its press
 * opens the Threads list's own box field under the card's foot, focused; Enter files his words as a
 * Follow up on that thread through the box field's own send, reading nothing; then his words in the
 * list's bubble, with no word on whether they are answered, read from the
 * stored thread (so after a reload too). Escape or Cancel closes the field with its draft kept and the
 * focus back on the key; a greyed card stays greyed; a send the server does not take keeps the field
 * open with the typed words and its "Not sent" line. At a 420 px column the key and the field stay whole
 * inside the card. A Reply on a card acknowledged long before (its thread closed) opens that same
 * card again, the reply's words under it.
 * A Reply greys the card in place once the server took it (chat-thread-card-grey.ts): the
 * list's word, its Acknowledge gone, its top where it was, a second Reply from the greyed card sent as
 * the first; the answer is a new card at full strength and the old one stays greyed above it with its words
 * and the reply's (chat-card-fold.ts foldsUnder: only a duplicate folds); a refused send
 * greys nothing. Stills at 1280 px: before the Reply, greyed after it, after the answer, the refused send.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read; the lead's own session runs on the stand-in CLI
 * (tests/providers/mock-claude.mjs), so the Reply is filed by the server and answered by that session.
 */
import fs from 'node:fs'
import { heightBesideHis, LIGHT_RUN, throughSaid, wholeAgain } from './card-look-run'
import { beforeAnySend, sentRowTime, sentRowTimeFrom } from './sent-row-time'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, setMockRpc, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { markTopAtPress, movedSincePress, pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { gateFiles } from './gate-files'
import { goesOn, wordsBy } from './goes-on-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { sayDirective } from './card-stream-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { THREAD_BOX_CAP } from '../../../src/core/org/box-ref'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card reply ${STAMP}`
const SHOTS = process.env.CHAT_CARD_REPLY_SHOTS ?? 'playwright-report/chat-card-reply-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { drip: 'th-00000000ce01', seed: 'th-00000000ce02', fern: 'th-00000000ce03', tall: 'th-00000000ce04' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']
const START = 'snapshot-clean-turn:Started.'

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = `CR_ASK how are the beds? ${STAMP}`
const DRIP = 'CR_DRIP Watering moved to 6 am, and mulch goes on the two south beds this week.'
const SEED = 'CR_SEED The seed tray sprouted: twelve of sixteen cells show leaves.'
const FERN = 'CR_FERN The fern bed is weeded and edged with the old bricks.'
// A reply far taller than the chat box, in a turn of its own: its card's top is above the view when its Reply key is in it.
const TALL_ASK = `CR_TALLASK and the tray by the window? ${STAMP}`
const TALL = `CR_TALL The tray by the window is fine.${' It sits by the south window and is turned each morning.'.repeat(110)}`
const TALL_AT = at(19.2)
const TALL_WRITTEN = (open: string, end: string) => [open, TALL, end].join('\n')
const END = (id: string) => `<walnut-card thread="${id}" state="answered" latest="Garden news"/>`
const PARTS: Array<[string, string]> = [[T.drip, DRIP], [T.seed, SEED], [T.fern, FERN]]
const WRITTEN = PARTS.map(([id, words]) => [cardOpenLine(id), words, END(id)].join('\n')).join('\n\n')
const ROWS = [
  { role: 'user', text: ASK, timestamp: beforeAnySend(at(21)), msgId: 'cr-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${END(id)}`).join('\n'), timestamp: REPLY_AT, msgId: 'cr-1', wrote: PARTS.map(([id]) => ({ id, turnAt: FILED_AT })) },
]
// The stand-in CLI answers his Reply as a card of the thread it was filed under ({thread}), and holds
// the answer's end at [[gate]] until the spec opens the gate, so the wait is seen for as long as needed.
const GATES = gateFiles(STAMP, 'card-reply')
/** The drip Reply's gate: opened by the last test, once every other walk has run. */
const held = { gate: '', seed: '', second: '' }
/** Longer than all the walks between a Reply and the last test take on a busy host (a minute on a quick one): a gate that let go before it had the
 *  session answer in the middle of the later sends, and the second Reply got no answer of its own. */
const HOLD_S = 240
const ANSWER_LINES = ['<walnut-card open="{thread}"/>', 'CR_ANSWER The drip line can wait [[gate]] until Saturday.', '<walnut-card thread="{thread}" state="answered" latest="Drip line"/>']

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  // threads_box_input: the server keeps the box a Reply names (ThreadMessage.re), which the card reads back.
  // The reply-is-card switches: the server reads the session's card lines, so its answer is filed under his Reply.
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true, threads_box_input: true, threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true })
  const old = (id: string) => [{ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }]
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  const threads = [
    { ...base(T.drip, 'Drip line'), messages: old('tm-00000000ce11'), reply: DRIP, replyAt: FILED_AT },
    // He watches it, so it stays open though he has read it all: Walnut closes such a card at the turn's end (thread-settle.ts).
    { ...base(T.seed, 'Seed tray'), watched: { at: at(50), by: 'human' }, messages: [{ id: 'tm-00000000ce21', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: REPLY_AT, text: SEED, part: true, sid: MOCK_SESSION_ID } }] },
    // He acknowledged this one a quarter of an hour ago, which closed it: past the minutes in which a Follow up opens a thread again.
    { ...base(T.tall, 'Window tray'), messages: [{ id: 'tm-00000000ce41', at: at(19.5), text: TALL_ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: TALL_AT, text: TALL, part: true, sid: MOCK_SESSION_ID } }] },
    { ...base(T.fern, 'Fern bed'), updatedAt: at(15), by: 'human', closed: { how: 'acked', at: at(15), by: 'human' },
      messages: [{ id: 'tm-00000000ce31', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: REPLY_AT, text: FERN, part: true, sid: MOCK_SESSION_ID } }] },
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

/** `rows`: the chat's rows (a spec may push more later: the history read serves them). `shows`: words of the chat's first screen. */
async function openChat(page: Page, rows: Array<Record<string, unknown>> = ROWS, shows = 'CR_ASK', written: Record<string, string> = {}) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = rows.map((r) => ({ ...r, ...(r.msgId === 'cr-1' ? { rawText: WRITTEN } : r.msgId === 'cr-2' ? { rawText: TALL_WRITTEN(cardOpenLine(T.tall), END(T.tall)) } : typeof r.msgId === 'string' && written[r.msgId] ? { rawText: written[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText(shows, { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  const first = cardOf(hist, T.drip).first()
  if (await first.count()) await wholeAgain(first)
  // Opening the rows of the lighter look took the chat off its end: back to it by his wheel.
  if (LIGHT_RUN) { await hist.hover(); await page.mouse.wheel(0, 1_000_000); await page.mouse.move(1, 1) }
  return { hist, errors, panel }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
/**
 * His words stand on the card he sent them from, once: other cards stand under it, or the chat has no row of them (his Reply goes
 * to the task's live session and this chat shows another). The chat's own row far below, where it has one, is one too. The newest
 * card with that row right under it, which says them once between the two: chat-card-acts-stay.spec.ts, chat-thread-card-turns.spec.ts.
 */
async function saidOnCard(hist: Locator, card: Locator, words: string, timeout = 20_000): Promise<void> {
  const rows = hist.locator('.session-msg-user:not(.org-thread-bubble)').filter({ hasText: words })
  const onCard = card.getByTestId('org-thread-bubble').filter({ hasText: words })
  await expect.poll(async () => ({ onCard: await onCard.count(), again: Math.max(0, (await rows.count()) - 1) }), { timeout }).toEqual({ onCard: 1, again: 0 })
}
const fieldOf = (card: Locator) => card.getByTestId('org-thread-box-follow-input')

type Stored = { id: string; follows?: string; messages: Array<{ id: string; text: string; re?: string; readsNothing?: boolean; answer?: { text: string } }>; entriesRead?: Record<string, unknown>; closed?: unknown }
async function storedAll(request: APIRequestContext): Promise<Stored[]> {
  return ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Stored[] }).threads ?? []
}
async function stored(request: APIRequestContext, id: string): Promise<Stored | undefined> {
  return (await storedAll(request)).find((x) => x.id === id)
}

const seedAnswered = async (request: APIRequestContext) => !!(await stored(request, T.seed))?.messages.find((m) => m.text.includes('CR_SEEDREPLY'))?.answer
const dripAnswered = async (request: APIRequestContext) => !!(await stored(request, T.drip))?.messages.find((m) => m.text.includes('CR_REPLY'))?.answer

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const box = await target.boundingBox()
  const view = page.viewportSize()
  if (!box || !view) return
  // A tall card (an opened fold) can run past the window: the still keeps the part in view.
  const x = Math.max(0, box.x - 8), y = Math.max(0, box.y - 8)
  const width = Math.min(1280, box.x + box.width + 8, view.width) - x, height = Math.min(box.y + box.height + 8, view.height) - y
  if (width > 0 && height > 0) await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x, y, width, height } })
}

/** How far the chat is from its live end (0: at it). */
const toLiveEnd = (hist: Locator) => hist.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)

/**
 * The most the card's top moved from where his press landed (markTopAtPress), sampled at every frame
 * for `ms` from now in the page: the chat's follow of its end acts about 0.7 s after a growth, so a
 * read at the click alone never sees it (2026-12-13: the card moved 52 px a moment after the row opened).
 */
async function mostMovedFor(card: Locator, ms: number): Promise<number> {
  return card.evaluate((el, span) => new Promise<number>((done) => {
    const from = Number((el as HTMLElement).dataset.topAtPress ?? Number.NaN)
    const end = performance.now() + span
    let most = 0
    const step = () => {
      most = Math.max(most, Math.abs(el.getBoundingClientRect().top - from))
      if (performance.now() < end) requestAnimationFrame(step)
      else done(most)
    }
    step()
  }), ms)
}

/**
 * The card's foot keys, its reply row and his words lie inside the card, and no two keys overlap. Not measured: what stands at no
 * opacity.
 */
async function replyFits(card: Locator): Promise<string[]> {
  return card.evaluate((el) => {
    const c = el.getBoundingClientRect()
    const out: string[] = []
    const parts = Array.from(el.querySelectorAll('.chat-thread-card-foot button, .chat-thread-card-reply-row, .chat-thread-card-reply-row button, .chat-thread-card-reply-row textarea, .org-thread-bubble'))
      .filter((x) => x.checkVisibility({ opacityProperty: true }))
      .map((x) => ({ x, r: x.getBoundingClientRect() })).filter(({ r }) => r.width > 0 && r.height > 0)
    for (const { x, r } of parts) if (r.left < c.left - 0.5 || r.top < c.top - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5) out.push(`${x.className}: outside its card`)
    // What he sees in the foot and the row: each key, and the greyed card's label (it stands over the hidden Acknowledge alone).
    const seen = (x: Element) => el.ownerDocument.defaultView!.getComputedStyle(x).visibility === 'visible'
    const labels = Array.from(el.querySelectorAll('.chat-thread-card-foot [role="status"]')).filter(seen).map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    const keys = [...parts.filter(({ x }) => x.tagName === 'BUTTON' && seen(x) && !x.closest('[role="status"]')).map(({ r }) => r), ...labels]
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i]!, b = keys[j]!
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) out.push('keys overlap')
    }
    return out
  })
}

test('a send the server does not take keeps the field open with his words and says why', async ({ page }) => {
  // The server as one that takes no box yet: its send check reads no box capability. This route
  // answers the page's config reads before the pinned one (the last registered runs first), so it pins
  // the same flags itself.
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const json = await res.json() as { sendCapabilities?: string[]; config?: { experimental?: Record<string, boolean> } }
    const experimental = { ...json.config?.experimental, ...Object.fromEntries(FLAGS.map((f) => [f, true])), top_thread: false }
    await route.fulfill({ response: res, json: { ...json, config: { ...json.config, experimental }, sendCapabilities: (json.sendCapabilities ?? []).filter((c) => c !== THREAD_BOX_CAP) } })
  })
  const { hist, errors } = await openChat(page)
  const drip = cardOf(hist, T.drip)
  await expect(drip).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  await drip.getByTestId('chat-thread-card-reply').click()
  await expect(fieldOf(drip)).toHaveAttribute('placeholder', REPLY_WORDS)
  await fieldOf(drip).fill('CR_FAIL is the hose long enough?')
  await fieldOf(drip).press('Enter')
  await expect(drip.getByTestId('org-thread-follow-failed')).toBeVisible({ timeout: 15_000 })
  await expect(fieldOf(drip)).toHaveValue('CR_FAIL is the hose long enough?')
  await expect(drip.getByTestId('chat-thread-card-sent')).toHaveCount(0)
  // A send that did not go greys nothing: the card is live, its Acknowledge his to press.
  await expect(drip).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(drip.getByTestId('chat-thread-card-ack')).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  await shot(page, drip, 'replied-refused-1280')
  expect(errors).toEqual([])
})

test('Reply: a key first; Enter files his words on the thread and reads the answer they are on; the card greys in place; the wait shows, after a reload too; a second Reply goes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const { hist, errors } = await openChat(page)
  const drip = cardOf(hist, T.drip)
  await expect(drip).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  const key = drip.getByTestId('chat-thread-card-reply')
  await expect(key).toHaveText(REPLY_WORDS)
  // Nothing else until he presses it.
  await expect(drip.getByTestId('chat-thread-card-reply-row')).toHaveCount(0)
  await shot(page, drip, 'reply-key-ack')
  await shot(page, drip, 'replied-before-1280')
  // The card's height before his Reply, its row closed: after it, it grows by his words alone.
  const heightBefore = await heightBesideHis(drip)
  // Opening the row never moves the card's top (read as his press lands), the chat at its live end,
  // through the 1.5 s after the click in which the chat's follow of its end would act.
  await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
  await markTopAtPress(drip)
  await key.click()
  await expect(fieldOf(drip)).toBeFocused()
  expect(await mostMovedFor(drip, 1_500)).toBeLessThanOrEqual(1)
  await shot(page, drip, 'reply-open')
  // Empty, Escape brings the plain box back with the focus on it; a letter opens it again. Words not sent stay in sight.
  await fieldOf(drip).press('Escape')
  await expect(drip.getByTestId('chat-thread-card-reply-row')).toHaveCount(0)
  await expect(key.getByRole('textbox')).toBeFocused()
  await key.click()
  await fieldOf(drip).fill('CR_DRAFT the beans')
  await fieldOf(drip).press('Escape')
  await expect(fieldOf(drip)).toHaveValue('CR_DRAFT the beans')
  // Shift+Enter is a new line; Enter sends.
  await fieldOf(drip).fill('')
  await fieldOf(drip).pressSequentially('CR_LINE')
  await fieldOf(drip).press('Shift+Enter')
  await expect(fieldOf(drip)).toHaveValue('CR_LINE\n')
  const gate = held.gate = await GATES.make('drip')
  await fieldOf(drip).fill(`${sayDirective(ANSWER_LINES, gate, HOLD_S)} CR_REPLY`)
  await expect(drip).not.toHaveAttribute('data-ack-stay-box', '')
  const topBefore = await settledTop(drip)
  await fieldOf(drip).press('Enter')
  // The server took it (its mark, drawn only then): within a second the whole card is greyed in
  // place with the list's word, its Acknowledge gone, its top where it was.
  await expect(drip.getByTestId('chat-thread-card-waits')).toHaveCount(1, { timeout: 20_000 })
  await expect(drip).toHaveAttribute('data-ack-stay-box', '', { timeout: 1_000 })
  await throughSaid(drip, REPLIED_WORD)
  await expect(drip.getByTestId('chat-thread-card-ack')).toBeHidden()
  expect(Math.abs((await settledTop(drip)) - topBefore)).toBeLessThanOrEqual(1)
  await expect(drip.getByTestId('chat-thread-card-reply-row')).toHaveAttribute('data-ready', '', { timeout: 20_000 })
  // Empty, the field he sent from keeps the focus: he may type on (composer-caret-keep.ts).
  await expect(fieldOf(drip)).toBeFocused()
  // Filed on the thread, naming the card's box, which his words read.
  await expect.poll(async () => (await stored(request, T.drip))?.messages.find((m) => m.text.includes('CR_REPLY'))?.re ?? '', { timeout: 20_000 }).toBe('description')
  const sent = drip.getByTestId('chat-thread-card-sent')
  await saidOnCard(hist, drip, 'CR_REPLY')
  await expect(drip.getByTestId('chat-thread-card-waits')).toHaveCount(1)
  // Nothing is said of whether they are answered: the card grew by nothing but what its Reply
  // takes from the chat (his own words, when this chat has no row of them).
  if (!LIGHT_RUN) await expect(drip.locator('.chat-thread-card-foot').getByTestId('chat-thread-card-waits')).toHaveCount(1)
  await expect.poll(async () => Math.abs(await heightBesideHis(drip) - heightBefore), { timeout: 5_000 }).toBeLessThanOrEqual(1)
  await expect(drip).toHaveAttribute('data-foot', 'read')
  expect((await stored(request, T.drip))?.entriesRead?.description).toBeTruthy()
  await shot(page, drip, 'reply-sent')
  await shot(page, drip, 'replied-greyed-1280')
  // After a reload: the same, read from the stored thread.
  await page.reload()
  await wholeAgain(drip)
  await expect(hist).toContainText('CR_DRIP', { timeout: 60_000 })
  await expect(sent.getByTestId('org-thread-bubble')).toContainText('CR_REPLY', { timeout: 30_000 })
  // Still waiting while the session holds its answer (its gate holds HOLD_S at most).
  if (!(await dripAnswered(request))) await expect(drip.getByTestId('chat-thread-card-waits')).toHaveCount(1)
  // Greyed after the reload too, from the stored thread alone.
  await expect(drip).toHaveAttribute('data-ack-stay-box', '')
  await throughSaid(drip, REPLIED_WORD)
  // A second Reply from the greyed card: its key is live and the words go as the first did.
  await key.click()
  await expect(fieldOf(drip)).toBeFocused()
  // Its answer held at a gate of its own too, opened by the last walk with the first one's.
  held.second = await GATES.make('second')
  await fieldOf(drip).fill(`${sayDirective(ANSWER_LINES, held.second, HOLD_S)} CR_SECOND and the hose?`)
  await fieldOf(drip).press('Enter')
  await saidOnCard(hist, drip, 'CR_SECOND')
  await expect.poll(async () => (await stored(request, T.drip))?.messages.some((m) => m.text.includes('CR_SECOND')) ?? false, { timeout: 20_000 }).toBe(true)
  await expect(drip).toHaveAttribute('data-ack-stay-box', '')
  expect(errors).toEqual([])
})

test('a greyed card keeps its grey through a Reply; at a 420 px column the key and the field stay whole in the card; a reload before the answer keeps his words', async ({ page, request }) => {
  const { hist, panel, errors } = await openChat(page)
  const seed = cardOf(hist, T.seed)
  await expect(seed).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  await panel.evaluate((el) => { const s = (el as HTMLElement).style; s.width = '420px'; s.minWidth = '420px'; s.maxWidth = '420px' })
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(420)
  expect(await replyFits(seed)).toEqual([])
  await shot(page, seed, 'reply-key-read-420')
  // The narrow column makes the chat taller than its box: at its live end, opening the row grows the
  // chat under a reader following its end, and the card must stay where he pressed it all the same.
  expect(await hist.evaluate((el) => el.scrollHeight > el.clientHeight + 50)).toBe(true)
  await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
  await markTopAtPress(seed)
  await seed.getByTestId('chat-thread-card-reply').click()
  await expect(fieldOf(seed)).toBeFocused()
  expect(await mostMovedFor(seed, 1_500)).toBeLessThanOrEqual(1)
  expect(await replyFits(seed)).toEqual([])
  // Still greyed with the row open.
  await expect(seed).toHaveAttribute('data-ack-stay-box', '')
  await shot(page, seed, 'reply-open-420')
  // The session holds its answer at a gate, so the reload below comes before any answer is stored.
  const gate = held.seed = await GATES.make('seed')
  await fieldOf(seed).fill(`${sayDirective(ANSWER_LINES, gate, HOLD_S)} CR_SEEDREPLY should the tray go outside?`)
  await fieldOf(seed).press('Enter')
  const sent = seed.getByTestId('chat-thread-card-sent')
  await saidOnCard(hist, seed, 'CR_SEEDREPLY')
  // Replying never acknowledges, and never takes the grey off.
  await expect(seed).toHaveAttribute('data-ack-stay-box', '')
  await expect(seed).toHaveAttribute('data-foot', 'read')
  expect(await replyFits(seed)).toEqual([])
  await shot(page, seed, 'reply-sent-420')
  // Filed naming the card's box, his message there: after a reload BEFORE any answer is stored, his
  // words and the wait are read from the stored thread alone, under this card only.
  await expect.poll(async () => (await stored(request, T.seed))?.messages.find((m) => m.text.includes('CR_SEEDREPLY'))?.re ?? '', { timeout: 20_000 }).toBe('tm-00000000ce21')
  await page.reload()
  await wholeAgain(seed)
  await expect(hist).toContainText('CR_SEED', { timeout: 60_000 })
  expect(await seedAnswered(request)).toBe(false)
  await expect(sent.getByTestId('org-thread-bubble')).toContainText('CR_SEEDREPLY', { timeout: 30_000 })
  await expect(seed.getByTestId('chat-thread-card-waits')).toHaveCount(1)
  await expect(hist.getByTestId('chat-thread-card-sent').filter({ hasText: 'CR_SEEDREPLY' })).toHaveCount(1)
  expect(errors).toEqual([])
})

test('words he dictates into a Reply never bring the chat back to it once he scrolled away to read; with the field in sight it stays whole in sight', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const above = Array.from({ length: 60 }, (_, i) => `CR_ABOVE row ${i + 1}: carrots, peas and beans in the community garden.`).join('\n\n')
  const { hist, errors } = await openChat(page, [{ role: 'assistant', text: above, timestamp: beforeAnySend(at(30)), msgId: 'cr-0' }, ...ROWS])
  const drip = cardOf(hist, T.drip), field = fieldOf(drip), row = drip.getByTestId('chat-thread-card-reply-row')
  await drip.getByTestId('chat-thread-card-reply').click()
  await expect(field).toBeFocused()
  // Dictated words come with no key: the box's text is written and its owner told (useBoxDictation.ts).
  const heard = (n: number) => field.evaluate(async (el, count) => {
    const was = el.clientHeight, set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!, box = el as HTMLTextAreaElement
    for (let line = 0, high = was; line < count; line++, high = box.clientHeight) {
      for (let word = 0; word < 60 && box.clientHeight === high; word++) { set.call(box, `${box.value}tray `); box.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))) }
    }
    return box.clientHeight - was
  }, n)
  const under = () => row.evaluate((el) => { const box = el.closest('.session-history')!, r = box.getBoundingClientRect(); return Math.round(el.getBoundingClientRect().bottom - (r.top + box.clientHeight - (parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0))) })
  // Its foot at the end of what shows, by his own wheel: a new line goes up into sight.
  await hist.hover()
  await expect.poll(async () => { const by = await under(); if (Math.abs(by) > 1) await page.mouse.wheel(0, by); return Math.abs(by) }, { timeout: 20_000 }).toBeLessThanOrEqual(1)
  expect(await heard(1), 'a new line of the field').toBeGreaterThan(0)
  await expect.poll(under).toBeLessThanOrEqual(1)
  // He scrolls up to read; each new line he says leaves what he reads where it is.
  await page.mouse.wheel(0, -200)
  await expect.poll(under, 'the field is out of sight').toBeGreaterThan(100)
  const top = () => hist.evaluate((el) => Math.round(el.scrollTop))
  const reads = await top()
  expect(await heard(2), 'two more lines of the field').toBeGreaterThan(20)
  await framesDrawn(page, 20)
  expect(await top(), 'the chat stays at what he reads').toBe(reads)
  await field.fill('')
  await field.press('Escape')
  expect(errors).toEqual([])
})

test('a Reply row opened and closed at the live end gives following back: the next reply is followed to the end', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const rows: Array<Record<string, unknown>> = [...ROWS]
  const { hist, errors } = await openChat(page, rows)
  const drip = cardOf(hist, T.drip)
  // Its foot is not read: the drip Reply of the walk before may have its holding words filed by now, which changes it.
  await expect(drip.getByTestId('chat-thread-card-reply')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
  // The row opens on a card that is not the last thing in the chat (the seed and fern cards are below it), and closes unsent.
  await markTopAtPress(drip)
  await drip.getByTestId('chat-thread-card-reply').click()
  await expect(fieldOf(drip)).toBeFocused()
  expect(await mostMovedFor(drip, 1_500)).toBeLessThanOrEqual(1)
  await fieldOf(drip).press('Escape')
  await expect(drip.getByTestId('chat-thread-card-reply-row')).toHaveCount(0)
  // A new reply arrives, tall enough that an unfollowed chat would be far from its end.
  rows.push({ role: 'user', text: 'CR_NEXT how is the compost?', timestamp: new Date().toISOString(), msgId: 'cr-next-u' })
  rows.push({ role: 'assistant', text: `CR_NEXTANSWER the compost is warm.\n\n${'The pile was turned and watered again. '.repeat(40)}`, timestamp: new Date().toISOString(), msgId: 'cr-next-a' })
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: ['qm-cr-next'] })
  await expect(hist).toContainText('CR_NEXTANSWER', { timeout: 20_000 })
  await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
  expect(errors).toEqual([])
})

test('a Reply on a card of an earlier page: the chat stays where he reads, that page and the card in place, through the queue read and the delivered message', async ({ page, request }) => {
  // A chat long enough to page: the cards' row, then 24 more turns.
  const rows: Array<Record<string, unknown>> = [...ROWS]
  for (let i = 0; i < 24; i++) {
    rows.push({ role: 'user', text: `CR_LATE ask ${i}: how is the compost?`, timestamp: beforeAnySend(at(19 - i * 0.5)), msgId: `cr-late-u${i}` })
    rows.push({ role: 'assistant', text: `CR_LATE answer ${i}: the compost is warm.\n\n${'The pile was turned and watered again. '.repeat(8)}`, timestamp: at(19 - i * 0.5 - 0.2), msgId: `cr-late-a${i}` })
  }
  const { hist, errors } = await openChat(page, rows, 'CR_LATE answer 23')
  // The seed card: the drip card's Reply waits for the last walk's answer, so his words here go under another card.
  const card = cardOf(hist, T.seed)
  await expect(card).toHaveCount(0)
  // Up to the top, "Load earlier turns" until the cards' row is drawn.
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    await hist.hover()
    await page.mouse.wheel(0, -1_000_000)
    const more = hist.locator('.session-show-earlier-btn')
    if (await more.isVisible().catch(() => false)) await more.click()
    await page.waitForTimeout(400)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  await expect(card).toHaveAttribute('data-foot', 'read', { timeout: 30_000 })
  await wholeAgain(card)
  await card.getByTestId('chat-thread-card-reply').scrollIntoViewIfNeeded()
  const words = 'CR_EARLY can the tray wait a week?'
  await markTopAtPress(card)
  // The chat's own place, read off the first card of the row (nothing of the row lies above it): the
  // drip card above this one loses its wait line when the session files the holding words of the drip
  // Reply's answer, mid-walk and at no fixed time, which moves this card inside its row while the chat
  // holds still. The row's first card moves only when the chat does.
  const first = cardOf(hist, T.drip)
  await card.evaluate((el, id) => {
    el.addEventListener('pointerdown', () => {
      const f = el.ownerDocument.querySelector<HTMLElement>(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
      if (f) f.dataset.topAtPress = String(f.getBoundingClientRect().top)
    }, { capture: true, once: true })
  }, T.drip)
  await card.getByTestId('chat-thread-card-reply').click()
  await fieldOf(card).fill(words)
  await fieldOf(card).press('Enter')
  await saidOnCard(hist, card, 'CR_EARLY')
  const toBottom = () => hist.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  expect(await toBottom()).toBeGreaterThan(2_000)
  // The server queues it under its own id; the chat's queue read finds the row, and it is the one the chat shows already.
  const queued = async () => (await stored(request, T.seed))?.messages.find((m) => m.text.includes('CR_EARLY')) as { key?: string } | undefined
  await expect.poll(async () => (await queued())?.key ?? '', { timeout: 20_000 }).not.toBe('')
  const rowId = (await queued())!.key!
  await setMockRpc(page, 'session:get-queue', { messages: [{ id: rowId, message: words, status: 'pending', stage: 'written', enqueuedAt: new Date().toISOString(), sentBy: 'person' }] })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  // The queue read's row of the timeline (outside the card) is the moment that threw the chat before.
  await expect(hist.locator('.session-msg-received, .session-msg-delivered, .session-msg-queued').filter({ hasText: 'CR_EARLY' })).toHaveCount(1, { timeout: 15_000 })
  expect(await movedSincePress(first)).toBeLessThanOrEqual(1)
  // Then delivered: the row is in the history, the node's answer under it, and the queue is empty.
  rows.push({ role: 'user', text: words, timestamp: sentRowTime(), msgId: 'cr-early-u', thread: { id: T.seed } })
  rows.push({ role: 'assistant', text: 'CR_EARLYANSWER The tray can wait a week.', timestamp: new Date().toISOString(), msgId: 'cr-early-a' })
  await setMockRpc(page, 'session:get-queue', { messages: [] })
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: [rowId] })
  await expect(hist).toContainText('CR_EARLYANSWER', { timeout: 20_000 })
  // For 6 s after: the card stays, its top where his press landed, his words in the chat once, the earlier page kept.
  for (let i = 0; i < 12; i++) {
    await expect(card).toHaveCount(1)
    expect(await movedSincePress(first), `the chat moved ${i * 0.5} s after the delivered row`).toBeLessThanOrEqual(1)
    await page.waitForTimeout(500)
  }
  await saidOnCard(hist, card, 'CR_EARLY')
  await expect(hist).toContainText('CR_ASK')
  expect(await toBottom()).toBeGreaterThan(2_000)
  expect(errors).toEqual([])
})

test('a Reply on a card he acknowledged long before opens that same card again, his words under it', async ({ page, request }) => {
  const { hist, errors } = await openChat(page)
  const fern = cardOf(hist, T.fern)
  // Closed by his Acknowledge: greyed, and it still takes a Reply.
  await expect(fern).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
  await expect(fern).toHaveAttribute('data-foot', 'read')
  expect(await replyFits(fern)).toEqual([])
  await fern.getByTestId('chat-thread-card-reply').click()
  await fieldOf(fern).fill('CR_FERNREPLY do the ferns need shade?')
  const sent = fern.getByTestId('chat-thread-card-sent')
  const notSent = fern.getByTestId('org-thread-follow-failed')
  // The field empties at his Enter and his words show in the chat at once, the card says they are on their way ("Sending").
  // The walk waits for the state that means the server took the send (the card's mark, drawn only
  // then) or for "Not sent" (his words back in the field), and sends again only on "Not sent", a moment
  // later, as a person would. The refusal seen in pre-land runs (2026-12-13) never reached the server
  // (no session:send in its log): refused in the page, by the row finding no session for the node's
  // task (chat-card-reply-row.tsx `!sessionId`) or by an RPC on a socket not open, and four sends at once
  // all met it. Its words are kept on the test as an annotation. A bubble drawn at Enter is never read as taken.
  const waits = fern.getByTestId('chat-thread-card-waits')
  for (let i = 0; i < 6; i++) {
    await fieldOf(fern).press('Enter')
    await expect.poll(async () => (await waits.count()) + (await notSent.count()), { timeout: 60_000 }).toBeGreaterThan(0)
    if (await waits.count()) break
    test.info().annotations.push({ type: 'not sent', description: (await notSent.textContent({ timeout: 1_000 }).catch(() => null)) ?? '' })
    await expect(fieldOf(fern)).toHaveValue('CR_FERNREPLY do the ferns need shade?')
    await page.waitForTimeout(2_000)
  }
  await expect(waits).toHaveCount(1, { timeout: 1_000 })
  await saidOnCard(hist, fern, 'CR_FERNREPLY', 5_000)
  // However long ago it closed, his words open that card again (since 2026-12-19, threads-model.ts fileMessage): no thread follows it.
  await expect.poll(async () => (await stored(request, T.fern))?.messages.at(-1)?.text ?? '', { timeout: 20_000 }).toContain('CR_FERNREPLY')
  expect((await stored(request, T.fern))?.closed).toBeFalsy()
  expect((await storedAll(request)).filter((x) => x.follows === T.fern)).toEqual([])
  await shot(page, fern, 'reply-sent-closed')
  // After a reload the page holds no send of its own: his words are read from the card's thread.
  await page.reload()
  await wholeAgain(fern)
  await expect(hist).toContainText('CR_FERN', { timeout: 60_000 })
  await expect(sent.getByTestId('org-thread-bubble')).toContainText('CR_FERNREPLY', { timeout: 30_000 })
  expect(errors).toEqual([])
})

/** Turns on, for this page only, the chat's hold on the line read (chat_reader_anchor), as Every experiment does: the hold a send from a card met. The last route registered answers first, so it pins the file's flags too. */
async function readerAnchorOn(page: Page) {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const json = await res.json() as { config?: { experimental?: Record<string, boolean> } }
    const experimental = { ...json.config?.experimental, ...Object.fromEntries(FLAGS.map((f) => [f, true])), top_thread: false, chat_reader_anchor: true }
    await route.fulfill({ response: res, json: { ...json, config: { ...json.config, experimental } } })
  })
}

/** Turns of the chat above and below the cards' row, each taller than a line, so the chat scrolls. */
function turns(tag: string, n: number, from: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_x, i) => [
    { role: 'user', text: `${tag} ask ${i}: how are the roses?`, timestamp: beforeAnySend(at(from - i)), msgId: `${tag}-u${i}` },
    { role: 'assistant', text: `${tag} answer ${i}: the roses are fine.\n\n${'The bed was weeded and watered again. '.repeat(14)}`, timestamp: at(from - i - 0.2), msgId: `${tag}-a${i}` },
  ]).flat()
}

/** The card's top, still (no scroll for a few frames), under the chat's own top. */
async function settledTop(card: Locator): Promise<number> {
  let last = Number.NaN
  await expect.poll(async () => {
    const now = await card.evaluate((el) => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(el.getBoundingClientRect().top)))))
    const same = Math.abs(now - last) < 0.5
    last = now
    return same
  }, { timeout: 10_000, intervals: [150] }).toBe(true)
  return last
}

/**
 * The most the card's top moved from where it stood before his Enter, sampled at every frame from
 * the Enter until its Reply row closed and 1.5 s more (the hold that moved it acted at the Enter,
 * and the chat's follow of its end acts about 0.7 s after a growth). Awaited before the Enter: it
 * answers once sampling runs, with the sampling's own result to await after it (`moved`).
 */
async function mostMovedThroughSend(card: Locator): Promise<{ moved: Promise<{ most: number; closed: boolean }> }> {
  const moved = card.evaluate((el) => new Promise<{ most: number; closed: boolean }>((done) => {
    const from = el.getBoundingClientRect().top
    ;(el as HTMLElement).dataset.sampling = 'on'
    const give = performance.now() + 20_000
    let most = 0
    let closedAt = Number.NaN
    const step = () => {
      most = Math.max(most, Math.abs(el.getBoundingClientRect().top - from))
      const t = performance.now()
      if (Number.isNaN(closedAt) && !el.querySelector('[data-testid="chat-thread-card-reply-row"]:not([data-ready])')) closedAt = t
      // The row is out of sight at his Enter, the focus still in it: 4 s more take in the server's accept and what comes after it.
      if (t >= give || t >= closedAt + 4_000) done({ most, closed: !Number.isNaN(closedAt) })
      else requestAnimationFrame(step)
    }
    step()
  }))
  // Sampling from before the Enter: an evaluate still on its way when the key lands would read its first top after the move.
  await expect(card).toHaveAttribute('data-sampling', 'on')
  return { moved }
}

/** Wheels the chat until the card's top (or its bottom, `edge`) stands near `y` on screen. */
async function wheelCardTo(page: Page, hist: Locator, card: Locator, y: number, edge: 'top' | 'bottom') {
  await hist.hover()
  for (let i = 0; i < 6; i++) {
    const r = await card.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
    const off = (edge === 'top' ? r.top : r.bottom) - y
    if (Math.abs(off) < 20) break
    await page.mouse.wheel(0, off)
    await settledTop(card)
  }
}

/** A turn after the cards' row whose reply is one card far taller than the chat box. */
const TALL_ROWS: Array<Record<string, unknown>> = [
  { role: 'user', text: TALL_ASK, timestamp: beforeAnySend(at(19.5)), msgId: 'cr-u2' },
  { role: 'assistant', text: TALL, hidden: `${cardOpenLine(T.tall)}\n${END(T.tall)}`, timestamp: TALL_AT, msgId: 'cr-2' },
]

// Enter in a card's Reply row must not make the field the chat's held place (reader-anchor.ts, the
// press of Enter): the sent words are drawn above the field and would move the whole card up by their height.
// 'tall card': a card taller than the chat box, its top above the view, must stay in place too. If a card
// is held by its top only while that top is in view, the chat holds its middle line instead, which
// stands under the field, and the card moves up by the height of the sent words.
for (const where of ['mid-history', 'live end', 'bottom edge', 'tall card'] as const) {
  test(`a Reply sent from a card: from Enter until the row closed and after, the card's top does not move (${where})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await readerAnchorOn(page)
    const rows: Array<Record<string, unknown>> = [...turns(`CR_BEFORE_${where.replace(' ', '_')}`, 6, 45), ...ROWS, ...(where === 'tall card' ? TALL_ROWS : []), ...(where === 'live end' ? [] : turns(`CR_AFTER_${where.replace(' ', '_')}`, 6, 15))]
    const { hist, errors } = await openChat(page, rows, where === 'live end' ? 'CR_FERN' : 'CR_AFTER')
    const card = cardOf(hist, where === 'tall card' ? T.tall : T.seed)
    await expect(card.getByTestId('chat-thread-card-reply')).toBeVisible({ timeout: 30_000 })
    if (where === 'live end') await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
    else {
      const box = (await hist.boundingBox())!
      if (where === 'mid-history') await wheelCardTo(page, hist, card, box.y + box.height * 0.35, 'top')
      else if (where === 'tall card') {
        // Its foot above the middle of the box, so the middle line stands under the field.
        await wheelCardTo(page, hist, card, box.y + box.height * 0.45, 'bottom')
        expect((await card.boundingBox())!.y, 'the card starts above the view').toBeLessThan(box.y - 100)
      } else await wheelCardTo(page, hist, card, box.y + box.height - 8, 'bottom')
      expect(await toLiveEnd(hist)).toBeGreaterThan(500)
    }
    await card.getByTestId('chat-thread-card-reply').click()
    await expect(fieldOf(card)).toBeFocused()
    // At the live end his words are several lines tall: taller than the row they replace by more than the end band.
    await fieldOf(card).fill(`CR_HOLD ${where}: should the seed tray go out to the cold frame this week, or wait for the frost to pass?${where === 'live end' ? ' And the beans, the peas and the squash: do they go out with it, or one tray a day?'.repeat(8) : ''}`)
    await settledTop(card)
    const { moved } = await mostMovedThroughSend(card)
    await fieldOf(card).press('Enter')
    const { most, closed } = await moved
    expect(closed, 'the row closed once the send went').toBe(true)
    await saidOnCard(hist, card, `CR_HOLD ${where}`)
    expect(most, `the card moved ${Math.round(most)} px through the send`).toBeLessThanOrEqual(1)
    if (where === 'live end') {
      // He followed the live end when he opened the row: his own words, however tall, are not him leaving it.
      rows.push({ role: 'user', text: 'CR_HOLDNEXT how is the compost?', timestamp: new Date().toISOString(), msgId: 'cr-holdnext-u' })
      rows.push({ role: 'assistant', text: `CR_HOLDNEXTANSWER the compost is warm.\n\n${'The pile was turned and watered again. '.repeat(40)}`, timestamp: new Date().toISOString(), msgId: 'cr-holdnext-a' })
      await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: ['qm-cr-holdnext'] })
      await expect(hist).toContainText('CR_HOLDNEXTANSWER', { timeout: 20_000 })
      await expect.poll(() => toLiveEnd(hist), { timeout: 10_000 }).toBeLessThanOrEqual(2)
    }
    expect(errors).toEqual([])
  })
}

// Last, so a session that never answers costs no other walk its verdict (serial mode skips what follows a failure).
test('the answer to his Reply arrives: the wait line goes, his words stay, the card he replied on stays greyed above the answer with its words; the answer is a new card at full strength', async ({ page, request }) => {
  expect(held.gate, 'the 1280 walk sent the drip Reply').not.toBe('')
  GATES.open(held.gate)
  if (held.seed) GATES.open(held.seed)
  if (held.second) GATES.open(held.second)
  await expect.poll(() => dripAnswered(request), { timeout: 180_000, intervals: [500, 1000, 2000] }).toBe(true)
  // The second Reply from the greyed card is answered too: then nothing under the card waits.
  if (held.second) await expect.poll(async () => !!(await stored(request, T.drip))?.messages.find((m) => m.text.includes('CR_SECOND'))?.answer, { timeout: 180_000, intervals: [500, 1000, 2000] }).toBe(true)
  await page.setViewportSize({ width: 1280, height: 900 })
  // The session's answer as the chat holds it: a reply row of the drip thread at the answer's time.
  const reply = (await stored(request, T.drip))!.messages.find((m) => m.text.includes('CR_REPLY'))!
  const answer = reply.answer as { text: string; at?: string }
  const answerAt = answer.at ?? new Date().toISOString()
  const rows: Array<Record<string, unknown>> = [...ROWS,
    { role: 'user', text: reply.text, timestamp: sentRowTimeFrom(new Date(Date.parse(answerAt) - 2_000).toISOString()), msgId: 'cr-ans-u', thread: { id: T.drip } },
    { role: 'assistant', text: answer.text, hidden: `${cardOpenLine(T.drip)}\n${END(T.drip)}`, timestamp: answerAt, msgId: 'cr-ans' }]
  const { hist, errors } = await openChat(page, rows, 'CR_ASK', { 'cr-ans': [cardOpenLine(T.drip), answer.text, END(T.drip)].join('\n') })
  const cards = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.drip}"]`)
  const first = cards.first()
  const sent = first.getByTestId('chat-thread-card-sent')
  // The card he replied on holds nothing open for him now, and the answer's card of the thread is drawn
  // below with other words: it keeps its own, and his words sent from it (chat-card-fold.ts foldsUnder).
  await expect(cards).toHaveCount(2, { timeout: 30_000 })
  await expect(first).not.toHaveAttribute('data-folded', /.+/)
  await saidOnCard(hist, first, 'CR_REPLY', 30_000)
  await expect(first.getByTestId('chat-thread-card-waits')).toHaveCount(0, { timeout: 30_000 })
  // The card he replied on stays greyed; the answer is the thread's new card, at full strength.
  await expect(first).toHaveAttribute('data-ack-stay-box', '')
  const last = cards.last()
  await expect(last).toHaveAttribute('data-foot', /.+/, { timeout: 30_000 })
  await expect(last).not.toHaveAttribute('data-ack-stay-box', '')
  // The answer is news: its Acknowledge is his to press.
  await expect(last.getByTestId('chat-thread-card-ack')).toBeVisible()
  await shot(page, last, 'replied-after-answer-new-1280')
  // The old card above the view at the live end: wheeled to the chat's top (his own scroll) for its still.
  await wheelCardTo(page, hist, first, (await hist.boundingBox())!.y + 16, 'top')
  await shot(page, first, 'replied-after-answer-old-1280')
  expect(errors).toEqual([])
})

// Last: it sends on the fern card, which the walks above read as it was.
test('he sends a Reply and types on at once: every letter is in that card\'s Reply again', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const { hist, errors } = await openChat(page)
  const fern = cardOf(hist, T.fern), next = 'CR_ON2-and the ferns, do they get mulch?'
  await fern.getByTestId('chat-thread-card-reply').click()
  await expect(fieldOf(fern)).toBeFocused()
  await fieldOf(fern).pressSequentially('CR_ON1 are the bricks level?')
  await page.keyboard.press('Enter')
  await page.keyboard.type(next, { delay: 0 })
  await expect(fieldOf(fern)).toHaveValue(next)
  await expect(fieldOf(fern)).toBeFocused()
  await expect.poll(async () => (await storedAll(request)).some((x) => x.messages.some((m) => m.text.includes('CR_ON1'))), { timeout: 20_000 }).toBe(true)
  await expect(fern.getByTestId('chat-thread-card-waits')).toHaveCount(1, { timeout: 20_000 })
  await expect(fieldOf(fern), 'the send taken: his next words stay').toHaveValue(next)
  await expect(fieldOf(fern)).toBeFocused()
  await shot(page, fern, 'reply-typed-on')
  // 2026-12-25: an input method's first letter, and words a voice tool puts in, are in the same field too, also once the send is taken.
  const row = fern.getByTestId('chat-thread-card-reply-row')
  for (const [n, [way, taken]] of ([['composed', false], ['put in', false], ['composed', true], ['put in', true]] as const).entries()) {
    const said = `CR_ON_${n} and the pots?`, on = `CR_NEXT_${n} by the wall`
    await fieldOf(fern).fill(said)
    const cardTop = await settledTop(fern)
    await page.keyboard.press('Enter')
    await expect(row).toHaveAttribute('data-ready', '')
    if (taken) await expect.poll(async () => (await storedAll(request)).some((x) => x.messages.some((m) => m.text.includes(said))), { timeout: 20_000 }).toBe(true)
    if (taken) expect(Math.abs((await settledTop(fern)) - cardTop), 'the card stands where it stood').toBeLessThanOrEqual(1)
    await expect(fieldOf(fern)).toBeFocused()
    await goesOn(page, way, on)
    await expect(fieldOf(fern), `${way}, ${taken ? 'taken' : 'at once'}`).toHaveValue(wordsBy(way, on))
    await expect(fieldOf(fern)).toBeInViewport()
    // One Reply on its way at a time: the next waits for this one.
    await expect.poll(async () => (await storedAll(request)).some((x) => x.messages.some((m) => m.text.includes(said))), { timeout: 20_000 }).toBe(true)
  }
  const lost = await page.evaluate(() => (window as unknown as { __walnutTypingIntegrity: () => { offBox: number; dropped: number } }).__walnutTypingIntegrity())
  expect({ offBox: lost.offBox, dropped: lost.dropped }).toEqual({ offBox: 0, dropped: 0 })
  expect(errors).toEqual([])
})
