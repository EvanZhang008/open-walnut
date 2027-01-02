/**
 * When his Reply from a chat thread card settles (the server's accept, a refusal, the answer
 * arriving), the page leaves him where he moved on meanwhile (experiment threads_chat_cards;
 * 2026-12-15 review of the grey at Enter: the accept put the focus back on the first card's Reply
 * key, so the keys he was typing in another card's field went nowhere, and it closed a row he had
 * opened again on the same card while he typed in it).
 *
 * For each settle, a walk where he has moved on: into another card's field, into the chat's
 * composer, and into a row he opened again on the same card. His focus stays where he put it and
 * the words he typed stay in their field; the next keys he types land there too. After his Enter
 * the card's Reply key reads closed, and one press of it opens a row.
 *
 * The page holds his send back on its way to the server (chat-card-send-hold.ts, a test hook on the
 * page's socket). The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose
 * threads file is written before its first read; the lead's own session runs on the stand-in CLI
 * (tests/providers/mock-claude.mjs), so his Reply is filed by the server and answered by that session.
 */
import fs from 'node:fs'
import { wholeAgain } from './card-look-run'
import { beforeAnySend } from './sent-row-time'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { gateFiles } from './gate-files'
import { sayDirective } from './card-stream-helpers'
import { armHold, holdSends } from './chat-card-send-hold'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card moved on ${STAMP}`
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { drip: 'th-00000000cf41', bean: 'th-00000000cf42', fern: 'th-00000000cf43', moss: 'th-00000000cf44' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']
const START = 'snapshot-clean-turn:Started.'
/** How long the page holds his send back: time to move on and type before it settles. */
const HOLD_MS = 5_000
const REFUSED = 'Not sent: the shed is locked.'

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(40)
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const END = (id: string) => `<walnut-card thread="${id}" state="answered" latest="Garden news"/>`
const PARTS: Array<[string, string]> = [
  [T.drip, 'MO_DRIP The drip line runs at 6 am now.'],
  [T.bean, 'MO_BEAN The bean row is staked.'],
  [T.fern, 'MO_FERN The fern bed is weeded.'],
  [T.moss, 'MO_MOSS The moss on the path is scraped off.'],
]
const WRITTEN = PARTS.map(([id, words]) => [cardOpenLine(id), words, END(id)].join('\n')).join('\n\n')
function turns(tag: string, n: number, from: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_x, i) => [
    { role: 'user', text: `${tag} ask ${i}: how are the roses?`, timestamp: beforeAnySend(at(from - i)), msgId: `${tag}-u${i}` },
    { role: 'assistant', text: `${tag} answer ${i}: the roses are fine.\n\n${'The bed was weeded and watered again. '.repeat(10)}`, timestamp: at(from - i - 0.2), msgId: `${tag}-a${i}` },
  ]).flat()
}
const ROWS = [
  ...turns('MO_BEFORE', 3, 60),
  { role: 'user', text: `MO_ASK how are the beds? ${STAMP}`, timestamp: beforeAnySend(at(41)), msgId: 'mo-u1' },
  { role: 'assistant', text: PARTS.map(([, w]) => w).join('\n\n'), hidden: PARTS.map(([id]) => `${cardOpenLine(id)}\n${END(id)}`).join('\n'), timestamp: REPLY_AT, msgId: 'mo-1', wrote: PARTS.map(([id]) => ({ id, turnAt: FILED_AT })) },
  ...turns('MO_AFTER', 3, 30),
]
const GATES = gateFiles(STAMP, 'moved-on')
const ANSWER_LINES = ['<walnut-card open="{thread}"/>', 'MO_ANSWER The trellis goes up [[gate]] on Sunday.', '<walnut-card thread="{thread}" state="answered" latest="Bean row"/>']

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
  const threads = PARTS.map(([id, words], i) => ({
    id, title: `${['Drip line', 'Bean row', 'Fern bed', 'Moss path'][i]} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent',
    messages: old(`tm-00000000cf${5 + i}1`), reply: words, replyAt: FILED_AT,
  }))
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, lead.task, threads)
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

async function openChat(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1280, height: 1000 })
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await holdSends(page)
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: ROWS.map((r) => (r.msgId === 'mo-1' ? { ...r, rawText: WRITTEN } : r)), cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('MO_AFTER', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, panel)
  const card = (id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`).first()
  await expect(card(T.moss)).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  // What a test before acknowledged or replied on is one row in the lighter look.
  await wholeAgain(card(T.moss))
  // Mid-history, every card in sight: the chat does not follow its end.
  await hist.hover()
  for (let i = 0; i < 6; i++) {
    const off = (await card(T.drip).boundingBox())!.y - ((await hist.boundingBox())!.y + 40)
    if (Math.abs(off) < 20) break
    await page.mouse.wheel(0, off)
    await page.waitForTimeout(300)
  }
  return { hist, errors, card, composer: panel.locator('.session-panel-input .chat-input-textarea') }
}

const fieldOf = (card: Locator) => card.getByTestId('org-thread-box-follow-input')
const keyOf = (card: Locator) => card.getByTestId('chat-thread-card-reply')
const rowOf = (card: Locator) => card.getByTestId('chat-thread-card-reply-row')

/** His Reply from `card`: the row opened, `words` typed, Enter; the card greys at once. */
async function replyFrom(page: Page, card: Locator, words: string, hold: { ms: number; refuse?: string }) {
  // Its row opened by the key, or (still open after a refusal) its field clicked into.
  if (await rowOf(card).isVisible()) await fieldOf(card).click()
  else await keyOf(card).click()
  await expect(fieldOf(card)).toBeFocused()
  await fieldOf(card).fill(words)
  await armHold(page, hold.ms, hold.refuse ?? '')
  await fieldOf(card).press('Enter')
  await expect(card).toHaveAttribute('data-ack-stay-box', '', { timeout: 1_000 })
  // At once after his Enter, long before the send settles: the row is out of sight. It keeps his caret, so he may type on, and the key
  // says so till he leaves it (9372b1b712).
  await expect(rowOf(card), 'empty, ready for what he types on with').toHaveAttribute('data-ready', '', { timeout: 500 })
  await expect(fieldOf(card)).toBeFocused()
  await expect(card.getByTestId('chat-thread-card-sending')).toBeVisible({ timeout: 500 })
}

/** His Reply from `card` is still on its way (he moved on before it settled). */
async function stillOnItsWay(card: Locator) {
  await expect(card.getByTestId('chat-thread-card-sending')).toBeVisible({ timeout: 500 })
}

/** He is still in `field` with `typed` in it, and the next keys he types land there. */
async function stillThere(page: Page, field: Locator, typed: string, more: string): Promise<string> {
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(typed)
  await page.keyboard.type(more)
  await expect(field).toHaveValue(typed + more)
  return typed + more
}

test('the accept and the answer leave his focus and his words in the field he moved on to', async ({ page }) => {
  const { errors, card, composer } = await openChat(page)
  const bean = card(T.bean)
  const drip = card(T.drip)
  const fern = card(T.fern)
  // Into another card's field while his Reply is held.
  const gate = await GATES.make('bean')
  await replyFrom(page, bean, `${sayDirective(ANSWER_LINES, gate)} MO_REPLY is the trellis up?`, { ms: HOLD_MS })
  await keyOf(drip).click()
  await expect(fieldOf(drip)).toBeFocused()
  await page.keyboard.type('MO_TYPED one')
  await stillOnItsWay(bean)
  await expect(fieldOf(bean), 'he left its field').not.toBeFocused()
  // The accept.
  await expect(bean.getByTestId('chat-thread-card-waits')).toHaveCount(1, { timeout: 30_000 })
  await page.waitForTimeout(500)
  let typed = await stillThere(page, fieldOf(drip), 'MO_TYPED one', ' two')
  await expect(rowOf(drip)).toBeVisible()
  await expect(rowOf(bean)).toHaveCount(0)
  // The answer.
  GATES.open(gate)
  await expect(bean.getByTestId('chat-thread-card-answered')).toHaveCount(1, { timeout: 120_000 })
  await page.waitForTimeout(500)
  typed = await stillThere(page, fieldOf(drip), typed, ' three')
  // Into the chat's composer while his Reply from a third card is held.
  await replyFrom(page, fern, 'MO_REPLY is the fern bed edged?', { ms: HOLD_MS })
  await composer.click()
  await composer.fill('')
  await page.keyboard.type('MO_COMPOSER one')
  await stillOnItsWay(fern)
  await expect(fieldOf(fern), 'he left its field').not.toBeFocused()
  await expect(fern.getByTestId('chat-thread-card-waits')).toHaveCount(1, { timeout: 30_000 })
  await page.waitForTimeout(500)
  await stillThere(page, composer, 'MO_COMPOSER one', ' two')
  await expect(fieldOf(drip)).toHaveValue(typed)
  await composer.fill('')
  expect(errors).toEqual([])
})

test('after his Enter one press of the Reply key opens a row, and the accept leaves that row open with his new words', async ({ page }) => {
  const { errors, card } = await openChat(page)
  const drip = card(T.drip)
  await replyFrom(page, drip, 'MO_REPLY when does the drip line run?', { ms: HOLD_MS })
  // The focus is in the row still, out of sight; one press of the key opens it, empty, focused.
  await expect(rowOf(drip)).toHaveAttribute('data-ready', '')
  await keyOf(drip).click()
  await expect(rowOf(drip)).toBeVisible()
  await expect(fieldOf(drip)).toHaveValue('')
  await expect(fieldOf(drip)).toBeFocused()
  await page.keyboard.type('MO_AGAIN one')
  await stillOnItsWay(drip)
  await expect(drip.getByTestId('chat-thread-card-waits')).toHaveCount(1, { timeout: 30_000 })
  await page.waitForTimeout(500)
  await expect(rowOf(drip)).toBeVisible()
  await stillThere(page, fieldOf(drip), 'MO_AGAIN one', ' two')
  // Escape leaves words not sent where they are; an empty field gives its place back to the plain box.
  await page.keyboard.press('Escape')
  await expect(fieldOf(drip)).toHaveValue('MO_AGAIN one two')
  await fieldOf(drip).fill('')
  await page.keyboard.press('Escape')
  await expect(rowOf(drip)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a refusal brings his words back on a white card and leaves his focus and his words where he moved on', async ({ page }) => {
  const { errors, card, composer } = await openChat(page)
  const moss = card(T.moss)
  const bean = card(T.bean)
  const notSent = moss.getByTestId('org-thread-follow-failed')
  const white = async (words: RegExp | string) => {
    await expect(notSent).toHaveText(REFUSED, { timeout: 10_000 })
    await expect(moss).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(moss.getByTestId('chat-thread-card-ack')).toBeVisible()
    await expect(rowOf(moss)).toBeVisible()
    await expect(fieldOf(moss)).toHaveValue(words)
    await page.waitForTimeout(500)
  }
  // Into another card's field.
  await replyFrom(page, moss, 'MO_FIRST is the shed open?', { ms: 4_000, refuse: REFUSED })
  await keyOf(bean).click()
  await expect(fieldOf(bean)).toBeFocused()
  await fieldOf(bean).fill('')
  await page.keyboard.type('MO_OTHER one')
  await stillOnItsWay(moss)
  await white('MO_FIRST is the shed open?')
  await stillThere(page, fieldOf(bean), 'MO_OTHER one', ' two')
  await fieldOf(bean).fill('')
  await page.keyboard.press('Escape')
  // Into the chat's composer.
  await replyFrom(page, moss, 'MO_SECOND is the shed open now?', { ms: 4_000, refuse: REFUSED })
  await composer.click()
  await composer.fill('')
  await page.keyboard.type('MO_COMPOSER one')
  await stillOnItsWay(moss)
  await white('MO_SECOND is the shed open now?')
  await stillThere(page, composer, 'MO_COMPOSER one', ' two')
  await composer.fill('')
  // Into the same card's field, which stands there empty after the send: both his texts stay, the refused words first.
  await replyFrom(page, moss, 'MO_THIRD where is the shed key?', { ms: 4_000, refuse: REFUSED })
  await expect(fieldOf(moss)).toHaveValue('')
  await fieldOf(moss).click()
  await expect(fieldOf(moss)).toBeFocused()
  await page.keyboard.type('MO_NEW under the pot')
  await stillOnItsWay(moss)
  await white(/^MO_THIRD where is the shed key\?\s+MO_NEW under the pot$/)
  await expect(fieldOf(moss)).toBeFocused()
  test.info().annotations.push({ type: 'refused-reopened', description: JSON.stringify(await fieldOf(moss).inputValue()) })
  await fieldOf(moss).fill('')
  expect(errors).toEqual([])
})
