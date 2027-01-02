/**
 * Undo of a picked option on the lighter card (threads_light_card; web/src/components/org/pick-undo.tsx), on made-up threads, real
 * server, real keys, at 1568 and 390, in the List, By conversation, the Card view, on a chat's card and on the card above a chat:
 *  1. He picks an option and Undo stands in the row of the question. Pressed, nothing moves and the question waits on him again, with
 *     every option to press; the server has the pick as taken back.
 *  2. He picks another one. After a reload that one is his pick, and it can be taken back while the agent has written nothing.
 *  3. The agent wrote: there is no Undo, and his pick stands.
 *  4. Words he wrote with the pick are in the question's own field again.
 */
import fs from 'node:fs'
import WebSocket from 'ws'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, presetPanelMode, seedColumns } from './draft-helpers'
import { card as chatCard, his } from './light-chat-page'
import { pickCards } from './chat-cards-mode-helpers'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { holdPanelCountLock } from './panel-count-lock'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

holdPanelCountLock('test')

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LOOK_SHOTS || 'test-results/thread-light-pick-undo'
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view', 'threads_pop_up', 'threads_light_card'])]
const PLACES = ['List', 'By conversation', 'Card', 'chat', 'above the chat'] as const
type Place = (typeof PLACES)[number]
const CASES = PLACES.flatMap((place) => ([1568, 390] as const).map((w) => ({ place, w })))
const ASK = 'Which gate do we take?', SAYS = 'Both fit the posts. The oak one lasts longer.', HIS = 'The old gate is rotten, what now?', WORDS = 'With the old hinges, please.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const idOf = (k: number) => `th-0eb${k.toString(16)}10000000`, askOf = (k: number) => `ask-0eb${k.toString(16)}1`, SAID_AT = ago(60)
const threadOf = (k: number) => ({
  id: idOf(k), title: 'A garden gate', titled: true, state: 'needs', createdAt: ago(900), updatedAt: SAID_AT, ask: ASK, askId: askOf(k), needsAt: SAID_AT, reply: SAYS, replyAt: SAID_AT, latest: 'Two gates fit the posts',
  options: [{ id: 'o1', label: 'Oak', recommended: true }, { id: 'o2', label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'Only the user knows which gate he likes',
  messages: [{ id: `tm-0eb${k.toString(16)}100001`, at: ago(80), text: HIS, via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Pick a new gate', replies: [
    { id: `rp-0eb${k.toString(16)}100002`, name: 'A1', at: SAID_AT, filedAt: SAID_AT, kind: 'ask', from: 'ask', placed: true, text: SAYS, ask: ASK, askId: askOf(k), options: ['Oak', 'Larch'], write: 'pu-2' }] }],
})

/** One more, for words sent with a pick. */
const WITH_WORDS = CASES.length
const hoseId = (k: number) => `th-0eb${k.toString(16)}20000000`
const hoseOf = (k: number) => ({ id: hoseId(k), title: 'The hose', titled: true, state: 'answered', createdAt: ago(900), updatedAt: ago(90), messages: [{ id: `tm-0eb${k.toString(16)}200001`, at: ago(95), text: 'Is the hose mended?', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Mend the hose', replies: [{ id: `rp-0eb${k.toString(16)}200001`, name: 'A1', at: ago(90), filedAt: ago(90), kind: 'answer', from: 'answer', placed: true, text: 'The hose is mended and back on its hook.' }] }] })
const leads: Array<{ project: string; lead: string; sid: string }> = [], made: string[] = []
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  fs.mkdirSync(OUT, { recursive: true })
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_pop_up: true, threads_light_card: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  for (const k of [...CASES.keys(), WITH_WORDS]) {
    const project = `Light pick ${STAMP} ${k}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${k}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: [threadOf(k), hoseOf(k)] }))
    leads.push({ project, lead, sid: await startNode(request, lead) })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/** Where a page drawn from the start still has the card he answered, with its options to change. */
const DRAWS_IT_AGAIN: ReadonlySet<Place> = new Set(['List', 'By conversation'])

/** The card of the thread `k` at `place`, drawn from the start: a reload opens it so again. */
async function open(page: Page, k: number, place: Place, w: number): Promise<Locator> {
  const { project, lead, sid } = leads[k]!, phone = w < 500
  if (place === 'chat') {
    const row = chatCard('pu-2', SAID_AT, idOf(k), SAYS, `state="needs" ask="${ASK}" options="Oak; Larch" latest="Two gates fit the posts"`), rows = [his('pu-1', ago(80), HIS).row, row.row]
    await page.setViewportSize({ width: 1568, height: 995 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, dailyPageFlags(['threads_chat_cards', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_layers', 'brief_off', 'threads_card_boxes', 'threads_ack_stays', 'threads_request_response', 'threads_light_card']))
    // The lead's own session, so his pick goes where it does in use; only the rows of its chat are made up.
    await page.route(`**/sessions/${sid}/history**`, (route) => { const raw = new URL(route.request().url()).searchParams.get('raw') === '1'; return route.fulfill({ json: { messages: rows.map((r) => (raw && r.msgId === 'pu-2' ? { ...r, rawText: row.written } : r)), cursor: rows.length, delta: false } }) })
    await presetPanelMode(page, '1')
    await seedColumns(page, [sid])
    await loadHome(page)
    const panel = page.locator(`.session-panel[data-session-id="${sid}"]`).filter({ visible: true }).first()
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await pickCards(page, panel)
    if (phone) await page.setViewportSize({ width: w, height: 844 })
    return panel.locator(`[data-testid="chat-thread-card"][data-thread-id="${idOf(k)}"]`).first()
  }
  if (place === 'above the chat') {
    await page.setViewportSize({ width: 1568, height: 995 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, dailyPageFlags(['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_layers', 'brief_off', 'threads_card_boxes', 'top_thread', 'threads_ack_stays', 'threads_request_response', 'threads_light_card']))
    await presetPanelMode(page, '1')
    await seedColumns(page, [sid])
    await loadHome(page)
    const top = page.locator(`.session-panel[data-session-id="${sid}"]`).filter({ visible: true }).first().getByTestId('session-top').getByTestId('org-thread').first()
    await expect(top).toBeVisible({ timeout: 60_000 })
    if (phone) await page.setViewportSize({ width: w, height: 844 })
    return top
  }
  await preparePage(page, phone ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, project, hoseId(k))
  if (phone) await page.setViewportSize({ width: w, height: 900 }); else await page.getByTestId('org-rail-fullscreen').click()
  if (place === 'By conversation') {
    await at(page, 'org-threads-view-time').click()
    if (phone) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
  }
  if (place === 'Card') { await at(page, 'org-threads-view-card').click(); const one = at(page, 'one-card-list').locator('.thread-light'); for (let i = 0; i < 4 && !(await one.getByText('Pick a new gate').count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) } return one }
  return at(page, place === 'By conversation' ? 'thread-time-item' : 'org-thread').and(page.locator(`[data-thread-id="${idOf(k)}"]`)).first()
}

interface Stored { state: string; messages: Array<{ text: string; delivery?: { withdrawn?: boolean } }> }
const stored = async (request: APIRequestContext, k: number): Promise<Stored> => ((await (await request.get(`/api/v1/tasks/${leads[k]!.lead}/threads?rows=whole&limit=20`)).json()) as { threads: Array<Stored & { id: string }> }).threads.find((t) => t.id === idOf(k))!
const options = (card: Locator) => card.locator('[data-testid="org-answer-option"]').filter({ visible: true })
const option = (card: Locator, name: string) => options(card).filter({ hasText: name })
const undo = (card: Locator) => card.getByRole('button', { name: 'Undo', exact: true }).filter({ visible: true })
/** In the Card view his press goes on to the next card, and the foot's Back is the way to what he chose. */
const backTo = async (page: Page, place: Place): Promise<void> => { if (place === 'Card') await page.getByTestId('one-card-back').filter({ hasText: 'Back' }).click({ timeout: 30_000 }) }
/** How far what `sel` finds in the card went from where it stood while `during` runs, over every frame: the one there now, for a card may draw its question anew. */
async function movedBy(card: Locator, sel: string, during: () => Promise<void>): Promise<number> {
  await card.evaluate((root, q) => {
    const w = window as Window & { far?: number | null }, at = () => root.querySelector(q)?.getBoundingClientRect(), was = at()!
    w.far = 0
    const read = () => { if (w.far == null) return; const r = at(); w.far = Math.max(w.far, r ? Math.abs(r.top - was.top) : 1e4, r ? Math.abs(r.left - was.left) : 0, r ? Math.abs(r.height - was.height) : 0); requestAnimationFrame(read) }
    read()
  }, sel)
  await during()
  await framesDrawn(card.page(), 20)
  return card.evaluate(() => { const w = window as Window & { far?: number | null }, far = w.far!; w.far = null; return Math.round(far * 10) / 10 })
}
/** A card he is through with, open again: its group, its one line, the line its Request is behind. */
async function unfold(page: Page, card: Locator): Promise<void> {
  await expect(async () => {
    if (await options(card).count() === 2) return
    for (const line of [page.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]'), page.locator('[data-testid^="thread-time-rest"][aria-expanded="false"]'), page.locator('[data-testid="thread-time-handled-key"][aria-expanded="false"]'), card.locator('[data-testid="thread-time-line"][aria-expanded="false"]'), card.getByTestId('org-thread-show'), card.locator('[data-testid="org-thread-handled"][aria-expanded="false"]'), card.locator('[data-testid="org-request-read"][aria-expanded="false"]'), card.locator('[data-testid="org-thread-box-line"][aria-expanded="false"]'), card.getByTestId('chat-thread-card-row')]) if (await line.filter({ visible: true }).count()) await line.filter({ visible: true }).first().click()
    await framesDrawn(page, 10)
    expect(await options(card).count()).toBe(2)
  }).toPass({ timeout: 40_000 })
}
const waitsOnHim = async (card: Locator): Promise<void> => {
  await expect(undo(card)).toHaveCount(0)
  await expect(options(card)).toHaveCount(2)
  await expect(card.locator('.light-option-tick')).toHaveCount(0)
  await expect(card.locator('textarea').filter({ visible: true }).first()).toBeEnabled()
}

for (const [k, { place, w }] of CASES.entries()) test(`${place}, ${w}: a pick is taken back, another one stands, and the agent's words end it`, async ({ page, request }) => {
  const card = await open(page, k, place, w)
  const still = (name: string) => card.screenshot({ path: `${OUT}/${place.replaceAll(' ', '-')}-${w}-${name}.png` }), name = place === 'above the chat' ? '.org-thread-title' : '.light-choices'
  await expect(options(card)).toHaveCount(2, { timeout: 60_000 })
  await card.scrollIntoViewIfNeeded()
  await framesDrawn(page, 20)

  await test.step('he picks, and takes it back: nothing moves', async () => {
    await still('1-asks')
    await option(card, 'Oak').click()
    await backTo(page, place)
    await expect(undo(card)).toHaveCount(1, { timeout: 20_000 })
    await framesDrawn(page, 20)
    await still('2-picked')
    // In sight before it is pressed, as it is for him: the press itself scrolls nothing then.
    await undo(card).scrollIntoViewIfNeeded()
    await framesDrawn(page, 6)
    const to = await undo(card).boundingBox()
    expect(await movedBy(card, name, async () => { await page.mouse.click(to!.x + to!.width / 2, to!.y + to!.height / 2); await waitsOnHim(card) }), 'the question stands where it stood').toBe(0)
    await still('3-undone')
    await expect.poll(async () => { const t = await stored(request, k); return [t.state, t.messages.filter((m) => m.delivery?.withdrawn).map((m) => m.text)] }).toEqual(['needs', ['Oak']])
  })

  await test.step('another one, after a reload: it stands, and can be taken back', async () => {
    await option(card, 'Larch').click()
    await backTo(page, place)
    await expect(undo(card)).toHaveCount(1, { timeout: 20_000 })
    await expect.poll(async () => (await stored(request, k)).messages.filter((m) => !m.delivery?.withdrawn).map((m) => m.text)).toEqual([HIS, 'Larch'])
    await expect(card.getByText('Taken back'), 'the one he took back comes in nowhere while he looks').toHaveCount(0)
    await still('4-another')
    // A page drawn from the start: the options are the decided ones, his pick marked. Above the chat and in the Card view nothing waits there any more.
    if (!DRAWS_IT_AGAIN.has(place)) return
    await page.reload()
    await unfold(page, card)
    await expect(undo(card), 'nothing was written since').toHaveCount(1, { timeout: 20_000 })
    await framesDrawn(page, 20)
    await expect(card.locator('.org-request-mine').filter({ hasText: 'Oak' }), 'the one he took back says so').toContainText('Taken back')
    await still('5-reload')
  })

  await test.step('the agent wrote: no Undo, and his pick stands', async () => {
    const wrote = await request.patch(`/api/v1/tasks/${leads[k]!.lead}/threads/${idOf(k)}`, { data: { state: 'working', reply: 'The larch gate is ordered.' }, headers: { 'x-walnut-caller-sid': leads[k]!.sid } })
    expect(wrote.ok(), await wrote.text()).toBe(true)
    await expect(undo(card)).toHaveCount(0, { timeout: 20_000 })
    expect((await stored(request, k)).messages.filter((m) => !m.delivery?.withdrawn).map((m) => m.text)).toEqual([HIS, 'Larch'])
    await still('6-agent-wrote')
  })
})

// The lighter card sends the option alone; another page of his, or his phone, sends his words with it.
test('words he sent with the pick are in the question\'s own field again', async ({ page }) => {
  const k = WITH_WORDS, ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { 'user-agent': await page.evaluate(() => navigator.userAgent) } })
  await new Promise<void>((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: leads[k]!.sid, message: `Oak\n\n${WORDS}`, threadId: idOf(k), threadAsk: askOf(k), threadPick: 'Oak' } })))
    ws.on('message', (raw) => { const f = JSON.parse(String(raw)) as { type: string; id?: string; ok?: boolean; error?: string }; if (f.type === 'res' && f.id === 'r-1') { if (f.ok) resolve(); else reject(new Error(f.error)) } })
  })
  ws.close()
  const card = await open(page, k, 'List', 1568)
  await unfold(page, card)
  await expect(undo(card)).toHaveCount(1, { timeout: 60_000 })
  await undo(card).click()
  await waitsOnHim(card)
  await expect(card.locator('.light-choices textarea').filter({ visible: true })).toHaveValue(WORDS)
  await card.screenshot({ path: `${OUT}/words-back.png` })
})
