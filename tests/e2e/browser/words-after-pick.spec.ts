/**
 * Two questions wait on one card. The user picks an option of one and writes a sentence from the Reply under it, at once or a
 * moment later, on a fast line and on a slow one. The Reply of the question he picked on names it, and the other waits on. The
 * Reply at the foot of a Request is of the whole Request: it ends what waits there, and the page draws those words as the answer of
 * neither question ("No longer asked"). A question of another Request waits on. In the List, by thread, by conversation and in the
 * Card view, with today's cards and the lighter ones; and on a card in a chat and the one that floats over it, by what they
 * send. A real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { beforeAnySend } from './sent-row-time'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { answerTaskList } from './task-list-stub'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.LOOK_SHOTS ?? ''
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** The older question, which the card keeps open, and the newer one, the card's own. */
const SHELF = { n: 1, ask: 'The top shelf or the low one?', options: ['Top', 'Low'], pick: 'Top' }, POTS = { n: 2, ask: 'May I throw away the cracked pots?', options: ['Yes', 'No'], pick: 'Yes' }
type Q = typeof SHELF
const WORDS = 'but only the red one'
const made: string[] = []
let release: RestoreServerFlags | undefined, home = '', n = 0

/** A card with both questions: under one message of his, or each under its own. */
function threadOf(id: string, one: boolean) {
  const k = id.slice(3), open = { undecided: true, keptOpen: at(18) }
  const asked = (q: Q, over = {}) => ({ name: one ? `A${q.n}` : 'A1', id: `rp-${k}${q.n}`, at: at(20 - q.n), filedAt: at(20 - q.n), placed: true, kind: 'ask', from: 'ask', text: `About it: ${q.ask}`, ask: q.ask, options: q.options, askId: `ask-${k}${q.n}`, ...over })
  const mine = (i: number, text: string, replies: object[]) => ({ id: `tm-${k}${i}`, at: at(30 - i), text, via: 'chat', req: i, round: String.fromCharCode(64 + i), readsNothing: true, replies })
  return { id, title: `Pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(40), updatedAt: at(8), latest: 'The pots', state: 'needs', ask: POTS.ask, askId: `ask-${k}2`, needsAt: at(18), reply: `About it: ${POTS.ask}`, replyAt: at(18), options: POTS.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay',
    messages: one ? [mine(1, 'what about the pots', [asked(SHELF, open), asked(POTS)])] : [mine(1, 'which shelf is for the blue ones', [asked(SHELF, open)]), mine(2, 'and the cracked ones', [asked(POTS)])] }
}
async function leadWith(request: APIRequestContext, ids: readonly string[], one: boolean) {
  const project = `Pots ${++n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(home, lead, ids.map((id) => threadOf(id, one)))
  return { lead, project }
}
type Sent = { message: string; threadId?: string; threadAsk?: string; threadRe?: string; threadReply?: string; threadReplies?: string; threadDrewTo?: string }
/** What the page sends, in order. */
function sends(page: Page): Sent[] {
  const all: Sent[] = []
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { const x = JSON.parse(String(f.payload)); if (x.method === 'session:send') all.push(x.payload as Sent) } catch { /* not a request */ } }))
  return all
}
type Reply = { id: string; kind: string; ask?: string; acted?: { how: string; pick?: { label: string } } }
type Row = { id: string; state: string; messages: Array<{ id: string; text: string; replies?: Reply[] }> }

test.describe.configure({ timeout: 300_000 })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  home = walnutHome
  release = await holdServerFlags(request, walnutHome, LIVE_THREADS_FLAGS)
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const option = (card: Locator, q: Q) => card.getByTestId('org-answer-option').filter({ hasText: q.pick, visible: true }).first()
/** The first Reply under the options of `q`, as he comes to it from his pick. */
async function replyUnder(card: Locator, q: Q, key = 'org-thread-box-reply'): Promise<Locator> {
  const y = (await option(card, q).boundingBox())!.y, keys = card.getByTestId(key).filter({ visible: true })
  const tops = await keys.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().top)), i = tops.findIndex((top) => top > y)
  expect(i, 'a Reply under the question').toBeGreaterThanOrEqual(0)
  return keys.nth(i)
}

type View = 'list' | 'thread' | 'conversation' | 'card'
const RUNS: Array<{ light: boolean; one: boolean; q: Q; view: View; waits: readonly number[]; slow?: true }> = ([true, false] as const).flatMap((light) => [
  ...[true, false].flatMap((one) => [SHELF, POTS].map((q) => ({ light, one, q, view: 'list' as const, waits: [0, 200, 500, 2000] }))),
  { light, one: true, q: SHELF, view: 'list' as const, waits: [0, 500], slow: true as const },
  ...(['thread', 'conversation', 'card'] as const).flatMap((view) => [SHELF, POTS].map((q) => ({ light, one: true, q, view, waits: [200] }))),
])
for (const { light, one, q, view, waits, slow } of RUNS) test(`${light ? 'lighter cards' : 'cards of today'}, ${view}, ${one ? 'one Request' : 'two Requests'}, the ${q === SHELF ? 'older' : 'newer'} picked${slow ? ', a slow line' : ''}`, async ({ page, request }) => {
  const ids = waits.map((_, i) => `th-00000c${(n + 1).toString(16).padStart(2, '0')}000${i}`), { lead } = await leadWith(request, ids, one), other = q === SHELF ? POTS : SHELF
  const sid = await startNode(request, lead)
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  const sent = sends(page)
  // Every send of his reaches the server 3 s late, so his words go while the pick is still on its way.
  if (slow) await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => { const server = ws.connectToServer(); ws.onMessage((m) => { if (String(m).includes('"session:send"')) setTimeout(() => server.send(m), 3000); else server.send(m) }) })
  await page.setViewportSize({ width: 1568, height: 1400 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: light }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await pane.getByTestId(view === 'thread' || view === 'conversation' ? 'org-threads-view-time' : `org-threads-view-${view}`).click()
  if (view === 'thread' || view === 'conversation') await pane.getByTestId(`org-threads-time-${view}`).click()
  for (const [i, id] of ids.entries()) await test.step(`after ${waits[i]} ms`, async () => {
    const card = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).filter({ has: page.getByTestId('org-answer-option').filter({ hasText: q.pick }) }).first()
    await expect(option(card, q)).toBeVisible({ timeout: 60_000 })
    await option(card, q).scrollIntoViewIfNeeded()
    await option(card, q).click()
    if (waits[i]) await page.waitForTimeout(waits[i]!) // eslint-disable-line playwright/no-wait-for-timeout -- the pause is the case
    await (await replyUnder(card, q)).click()
    await page.keyboard.type(WORDS)
    await page.keyboard.press('Enter')
    const now = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!
    await expect.poll(async () => (await now()).messages.some((m) => m.text === WORDS), { timeout: 30_000, message: 'his words are stored' }).toBe(true)
    const words = sent.find((x) => x.threadId === id && x.message === WORDS)!, picked = `rp-${id.slice(3)}${q.n}`, t = await now()
    const held = Object.fromEntries(t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.ask, r.acted ? r.acted.pick?.label ?? 'his words' : 'waits']))
    // The question his card did not show him yet (the Card view draws one at a time) is not ended by them: the send says so by its name.
    const named = words.threadReply === picked, unseen = !!words.threadDrewTo?.includes(`-rp-${id.slice(3)}${other.n}`)
    expect(held, JSON.stringify(words)).toEqual({ [q.ask]: q.pick, [other.ask]: !one || named || unseen ? 'waits' : 'his words' })
    // A lighter card has a Reply of the question's own right under it.
    if (light) expect(named, 'its own Reply names it').toBe(true)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${light ? 'light' : 'today'}-${view}-${one ? 'one' : 'two'}-${q === SHELF ? 'older' : 'newer'}${slow ? '-slow' : ''}-${waits[i]}.png` })
    // Drawn anew, a question those words ended says nobody answered it, and its options are no choice of his. The Card view draws one card at a time.
    if (one && !named && !unseen && view !== 'card' && i === ids.length - 1) {
      await page.reload()
      const again = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).first(), fold = pane.getByRole('button', { name: /WIP/, expanded: false })
      await expect(again.or(fold.first()).first()).toBeVisible({ timeout: 60_000 })
      if (!(await again.isVisible())) await fold.first().click()
      // A card at rest is one line in its group: opened, it draws its Request.
      await expect(again).toBeVisible()
      const show = again.getByTestId('org-thread-show')
      if (await show.isVisible()) await show.click()
      const line = again.locator('button[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-request-read"] button[aria-expanded="false"]')
      while (await line.count()) await line.first().click()
      await expect(again.getByText('No longer asked').first()).toBeVisible({ timeout: 30_000 })
      await expect(again.locator('[data-testid="org-answer-option"][data-chosen="true"]').filter({ hasText: other.pick })).toHaveCount(0)
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${light ? 'light' : 'today'}-${view}-${q === SHELF ? 'older' : 'newer'}-anew.png` })
    }
  })
})

for (const light of [true, false]) test(`${light ? 'lighter cards' : 'cards of today'}: on a card in a chat and on the one over it, his words name the question he picked on`, async ({ page, request }) => {
  const IN_CHAT = `th-00000d${light ? 1 : 2}00001`, OVER = `th-00000d${light ? 1 : 2}00002`, { lead, project } = await leadWith(request, [IN_CHAT, OVER], true)
  const said = 'About it: the pots.', end = `<walnut-card thread="${IN_CHAT}" state="needs" ask="${POTS.ask}" options="Yes; No" latest="The pots"/>`
  const rows = [{ role: 'user', msgId: 'wp-1', timestamp: beforeAnySend(at(29)), text: 'what about the pots' },
    { role: 'assistant', msgId: 'wp-2', timestamp: at(17), text: said, hidden: `${cardOpenLine(IN_CHAT)}\n${end}`, wrote: [{ id: IN_CHAT, title: 'Pots', replies: [`rp-${IN_CHAT.slice(3)}2`] }] }]
  const sentTo = async (id: string) => (await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)).map((d) => { try { return JSON.parse(d) as { method?: string; payload: Sent } } catch { return undefined } }).flatMap((f) => (f?.method === 'session:send' && f.payload.threadId === id && f.payload.message === WORDS ? [f.payload] : []))
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...dailyPageFlags(), top_thread: true, threads_ref_cards: true, threads_chat_cards: true, reply_thread_line: true, threads_light_card: light })
  await mockSession(page, rows, 'idle', undefined, { taskId: lead, project }, { 'session:send': {} })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, (route) => (new URL(route.request().url()).searchParams.get('raw') !== '1' ? route.fallback() : route.fulfill({ json: { messages: rows.map((r) => (r.msgId === 'wp-2' ? { ...r, rawText: [cardOpenLine(IN_CHAT), said, end].join('\n') } : r)), cursor: rows.length, delta: false } })))
  const { tasks } = (await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }
  await answerTaskList(page, () => tasks.map((t) => (t.id === lead ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
  const hist = await open(page), panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await waitForWs(page)
  await pickCards(page, panel)
  // The mocked socket keeps what the page sends.
  await page.evaluate(() => { const w = window as unknown as { __capturedWs: WebSocket; __sent: string[] }, real = w.__capturedWs.send.bind(w.__capturedWs); w.__sent = []; w.__capturedWs.send = (d) => { w.__sent.push(String(d)); real(d) } })
  const top = panel.getByTestId('top-thread'), float = page.locator('.top-row-float')
  const answers = async (card: Locator, id: string, where: string) => test.step(where, async () => {
    const field = card.locator('[data-decision-box] textarea').first()
    await expect(field).toBeVisible({ timeout: 60_000 })
    await option(card, POTS).click()
    // Once he picked, the field under the question stands ready for his next words, or its Reply opens one.
    await card.locator('[data-testid="chat-thread-card-reply"], [data-testid="org-thread-box-reply"]').filter({ visible: true }).first().click()
    await page.keyboard.type(WORDS)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${light ? 'light' : 'today'}-${where.replace(/ /g, '-')}-typed.png` })
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await sentTo(id)).length, { timeout: 30_000 }).toBe(1)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${light ? 'light' : 'today'}-${where.replace(/ /g, '-')}.png` })
    const words = (await sentTo(id))[0]!
    expect(words.threadReply, JSON.stringify(words)).toBe(`rp-${id.slice(3)}2`)
  })
  await answers(hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${IN_CHAT}"]`), IN_CHAT, 'in a chat')
  for (const step of ['top-thread-prev', 'top-thread-next']) while ((await top.getAttribute('data-thread-id')) !== OVER && await top.getByTestId(step).isEnabled()) await top.getByTestId(step).click()
  await expect(top).toHaveAttribute('data-thread-id', OVER)
  if (!(await float.isVisible())) await top.getByTestId('top-thread-row-title').click()
  await answers(float, OVER, 'over the chat')
})
