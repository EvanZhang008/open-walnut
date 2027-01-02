/**
 * Two questions wait on one card. The user picks an option of one and writes a sentence from the Reply under it, at once or a
 * moment later, on a fast line and on a slow one. The Reply of the question he picked on names it, and the other waits on. The
 * Reply at the foot of a Request is of the whole Request: it ends what waits there, and the page draws those words as the answer of
 * neither question ("No longer asked"). A question of another Request waits on. In the List, by thread, by conversation and in the
 * Card view, with today's cards and the lighter ones; and on a card in a chat and the one that floats over it, by what they
 * send. On the lighter card the field that stands at a question he answered, by a pick or in his own words, is that question's, for
 * the sentence after it too: each other question waits on, in the store and on a card drawn anew. A real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { STILL_FRAMES } from './scroll-settled'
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
/** A third one, between the two. */
const SEEDS = { n: 3, ask: 'Shall I sow the peas now?', options: ['Now', 'Later'], pick: 'Now' }
type Q = typeof SHELF & { text?: string }
const WORDS = 'but only the red one'
const made: string[] = []
let release: RestoreServerFlags | undefined, home = '', n = 0

/** A card with both questions: under one message of his, or each under its own. */
function threadOf(id: string, one: boolean, qs: readonly Q[] = [SHELF, POTS]) {
  const k = id.slice(3), open = { undecided: true, keptOpen: at(18) }
  const asked = (q: Q, over = {}) => ({ name: one ? `A${q.n}` : 'A1', id: `rp-${k}${q.n}`, at: at(q === SEEDS ? 18.5 : 20 - q.n), filedAt: at(q === SEEDS ? 18.5 : 20 - q.n), placed: true, kind: 'ask', from: 'ask', text: `About it: ${q.ask}${q.text ? `\n\n${q.text}` : ''}`, ask: q.ask, options: q.options, askId: `ask-${k}${q.n}`, ...over })
  const mine = (i: number, text: string, replies: object[]) => ({ id: `tm-${k}${i}`, at: at(30 - i), text, via: 'chat', req: i, round: String.fromCharCode(64 + i), readsNothing: true, replies })
  return { id, title: `Pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(40), updatedAt: at(8), latest: 'The pots', state: 'needs', ask: POTS.ask, askId: `ask-${k}2`, needsAt: at(18), reply: `About it: ${POTS.ask}`, replyAt: at(18), options: POTS.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay',
    messages: one ? [mine(1, 'what about the pots', qs.map((q) => asked(q, q.n === POTS.n ? {} : open)))] : [mine(1, 'which shelf is for the blue ones', [asked(SHELF, open)]), mine(2, 'and the cracked ones', [asked(POTS)])] }
}
async function leadWith(request: APIRequestContext, ids: readonly string[], one: boolean, qs?: readonly Q[]) {
  const project = `Pots ${++n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(home, lead, ids.map((id) => threadOf(id, one, qs)))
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

/** The fields in sight that stand under the options of `q` and over the next question's, as he looks for a place to write on that one. */
async function fieldsAt(card: Locator, q: Q, qs: readonly Q[]): Promise<Locator[]> {
  const y = (await option(card, q).boundingBox())!.y, rest = await Promise.all(qs.filter((x) => x !== q).map(async (x) => (await option(card, x).boundingBox())?.y ?? 0))
  const end = Math.min(...rest.filter((v) => v > y), Infinity), all = card.locator('textarea, .reply-open-plain').filter({ visible: true }), found: Locator[] = []
  for (let i = 0; i < await all.count(); i++) { const box = await all.nth(i).boundingBox(); if (box && box.height > 4 && box.y > y && box.y < end && !(await all.nth(i).evaluate((e) => !!e.closest('[inert]') || (e as HTMLTextAreaElement).disabled))) found.push(all.nth(i)) }
  return found
}
const NEXT = 'and wash it first', OWN = 'the green one', HALF = 'then put', REST = ' it back'
const ON: Array<{ width: number; q: Q; how: 'pick' | 'words'; three?: true; view?: 'conversation' }> = [
  ...[1568, 390].flatMap((width) => [SHELF, POTS].flatMap((q) => (['pick', 'words'] as const).map((how) => ({ width, q, how })))),
  ...(['pick', 'words'] as const).map((how) => ({ width: 1568, q: SEEDS, how, three: true as const })),
  ...[SHELF, POTS].map((q) => ({ width: 1568, q, how: 'pick' as const, view: 'conversation' as const })),
]
for (const { width, q, how, three, view } of ON) test(`the field at a question he answered is that question's: ${view ?? 'list'}, ${width}, the ${q === SHELF ? 'older' : q === SEEDS ? 'middle' : 'newer'} one by ${how === 'pick' ? 'a pick' : 'words'}`, async ({ page, request }) => {
  const id = `th-00000e${(n + 1).toString(16).padStart(2, '0')}0000`, qs = three ? [SHELF, SEEDS, POTS] : [SHELF, POTS], { lead } = await leadWith(request, [id], true, qs), others = qs.filter((x) => x !== q)
  const sid = await startNode(request, lead), shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/at-${view ?? 'list'}-${width}-${q.n}-${how}-${name}.png` }) }
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  const sent = sends(page)
  await page.setViewportSize({ width: 1568, height: 1400 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: true }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await pane.getByTestId(view ? 'org-threads-view-time' : 'org-threads-view-list').click()
  if (view) await pane.getByTestId(`org-threads-time-${view}`).click()
  const card = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).filter({ has: page.getByTestId('org-answer-option').filter({ hasText: q.pick }) }).first()
  await expect(option(card, q)).toBeVisible({ timeout: 60_000 })
  await page.setViewportSize({ width, height: 1400 })
  await expect(option(card, q)).toBeVisible()
  await option(card, q).scrollIntoViewIfNeeded()
  const now = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!
  const wait = async () => Object.fromEntries((await now()).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask' && others.some((x) => x.ask === r.ask)).map((r) => [r.ask, r.acted ? 'ended' : 'waits']))
  const says = async (typed: string, words = typed) => {
    await expect(page.locator('textarea:focus'), 'he writes in a field').toHaveCount(1)
    await page.keyboard.type(typed)
    await shot(`typed-${words.split(' ')[0]}`)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await now()).messages.some((m) => m.text === words), { timeout: 30_000, message: 'his words are stored' }).toBe(true)
    await shot(`sent-${words.split(' ')[0]}`)
    const went = sent.find((x) => x.threadId === id && x.message === words)!
    expect.soft(await wait(), `${words}: ${JSON.stringify(went)}`).toEqual(Object.fromEntries(others.map((x) => [x.ask, 'waits'])))
    return went
  }
  if (how === 'pick') await option(card, q).click()
  else {
    await (await fieldsAt(card, q, qs))[0]!.click()
    await says(OWN)
  }
  await shot('answered')
  // The one place to write at that question; he goes to it, or is in it already after words of his.
  let at: Locator[] = []
  await expect.poll(async () => { at = await fieldsAt(card, q, qs); return at.length }, { message: 'a field at the question he answered' }).toBe(1)
  if (how === 'pick') await at[0]!.click()
  expect.soft((await says(WORDS)).threadReply, 'named by the question').toBe(`rp-${id.slice(3)}${q.n}`)
  // He goes on in the same field.
  expect.soft((await says(NEXT)).threadReply, 'named by the question, the next one too').toBe(`rp-${id.slice(3)}${q.n}`)
  // Half a sentence there is at that question after a reload too.
  await page.keyboard.type(HALF)
  await page.waitForTimeout(1500) // eslint-disable-line playwright/no-wait-for-timeout -- the draft is put down a moment after his last letter
  await page.reload()
  const box = pane.locator('textarea')
  await expect.poll(async () => { for (const f of await box.all()) if ((await f.inputValue().catch(() => '')) === HALF) return true; return false }, { timeout: 60_000, message: 'his half sentence' }).toBe(true)
  await shot('half')
  const holding = (await Promise.all((await box.all()).map(async (f) => ((await f.inputValue().catch(() => '')) === HALF ? f : null)))).find((f) => !!f)!
  // A question in the card's own box folds to a line as the page is loaded: his half sentence stands at the card's end then.
  const shown = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).filter({ has: page.getByTestId('org-answer-option').filter({ hasText: q.pick }) }).first()
  if (await shown.count()) expect(await Promise.all((await fieldsAt(shown, q, qs)).map((f) => f.inputValue().catch(() => ''))), 'in the field at its question').toContain(HALF)
  else expect([q, how]).toEqual([POTS, 'words'])
  await holding.click()
  await page.keyboard.press('End')
  expect.soft((await says(REST, HALF + REST)).threadReply, 'named by the question after a reload').toBe(`rp-${id.slice(3)}${q.n}`)
  await page.reload()
  for (const x of others) await expect(option(pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).filter({ has: page.getByTestId('org-answer-option').filter({ hasText: x.pick }) }).first(), x)).toBeEnabled({ timeout: 60_000 })
  await expect(pane.getByText('No longer asked')).toHaveCount(0)
  await shot('anew')
})

const NEWS = 'Where do the new bulbs go?', START = 'but only ', WHOLE_WORDS = `${START}the red one`
/** The agent asks another question on the card `id`: written on it at once (`card`), or with the words of its turn (`reply`). */
async function asksMore(request: APIRequestContext, at: { lead: string; sid: string; id: string }, how: 'card' | 'reply') {
  const caller = { 'x-walnut-caller-sid': at.sid }
  if (how === 'card') { const r = await request.patch(`/api/v1/tasks/${at.lead}/threads/${at.id}`, { data: { state: 'needs', ask: NEWS, reply: `The bulbs came. ${NEWS}`, options: [{ label: 'By the gate' }, { label: 'By the wall' }], user_kind: 'user_own', user_kind_why: 'Only the user knows the garden' }, headers: caller }); expect(r.ok(), await r.text()).toBe(true) }
  else { const r = await request.post(`/api/v1/sessions/${at.sid}/messages`, { data: { text: `stream-partial-say:${Buffer.from([`<walnut-card open="${at.id}"/>`, `The bulbs came. ${NEWS}`, `<walnut-card thread="${at.id}" state="needs" ask="${NEWS}" options="By the gate; By the wall" kind="user_own" why="Only the user knows the garden" latest="The bulbs"/>`].join('\n')).toString('base64url')}` }, headers: caller }); expect(r.ok(), await r.text()).toBe(true) }
}
/** The page's own read of the threads that first holds `words`: asked for before the step that brings them. */
const readOf = (page: Page, words: string) => page.waitForResponse(async (r) => r.request().method() === 'GET' && /\/threads(\?|$)/.test(r.url()) && (await r.text().catch(() => '')).includes(words), { timeout: 60_000 })
/** What the page drew of it is over: `at` has stood in one place for so many frames in a row. */
const atRest = (at: Locator) => at.evaluate((el, frames) => new Promise<void>((done) => { let last = NaN, same = 0; const look = () => { const y = el.getBoundingClientRect().top; same = y === last ? same + 1 : 0; last = y; if (same >= frames) done(); else requestAnimationFrame(look) }; look() }), STILL_FRAMES)
const HALVES: Array<{ width: number; how: 'card' | 'reply'; view: 'list' | 'thread' | 'conversation' | 'top' }> = [1568, 390].flatMap((width) => (['card', 'reply'] as const).flatMap((how) => (['list', 'thread', 'conversation', 'top'] as const).map((view) => ({ width, how, view }))))
for (const { width, how, view } of HALVES) test(`half a sentence after a pick stays as a question comes ${how === 'card' ? 'on the card' : 'with a reply'}: ${view}, ${width}`, async ({ page, request }) => {
  const id = `th-00001${(n + 1).toString(16).padStart(3, '0')}0000`, { lead } = await leadWith(request, [id], true, [POTS]), sid = await startNode(request, lead), top = view === 'top'
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/half-${view}-${width}-${how}-${name}.png` }) }
  await send(request, 'patch', `/api/tasks/${lead}`, top ? { threads_on: true } : { threads_only: true })
  const sent = sends(page)
  await page.setViewportSize({ width: 1568, height: 995 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: true, top_thread: true }); await seedColumns(page, [sid]); await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('threads-only-view')
  if (!top) await pane.getByTestId(view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
  if (view === 'thread' || view === 'conversation') await pane.getByTestId(`org-threads-time-${view}`).click()
  await page.setViewportSize({ width, height: 995 })
  const root = top ? page.locator('.top-row-float').or(panel.getByTestId('session-top')) : pane
  if (top && !(await option(root.first(), POTS).isVisible())) await panel.getByTestId('top-thread-row-title').click({ timeout: 60_000 })
  const pick = root.getByTestId('org-answer-option').filter({ hasText: POTS.pick, visible: true }).first()
  await pick.click({ timeout: 60_000 })
  const fields = root.locator('textarea').filter({ visible: true }), open = root.locator('[data-testid="org-thread-box-reply"], [data-testid="chat-thread-card-reply"]').filter({ visible: true }).first()
  await open.click()
  await page.keyboard.type(START, { delay: 30 })
  const his = () => fields.evaluateAll((all, words) => all.filter((f) => (f as HTMLTextAreaElement).value.includes(words)).map((f) => ({ value: (f as HTMLTextAreaElement).value, focused: f === document.activeElement, caret: (f as HTMLTextAreaElement).selectionStart, top: Math.round(f.getBoundingClientRect().top) })), START.trim())
  await expect.poll(his).toHaveLength(1)
  // The mark the row's width is read from: with his words, and without them.
  const marked = root.locator('[data-next-words]')
  if (top) { await expect(marked).toHaveCount(1); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace'); await expect(marked).toHaveCount(0); await page.keyboard.type(START[0]!); await expect(marked).toHaveCount(1); await page.keyboard.type(START.slice(1), { delay: 30 }) }
  // Folded and shown again, the field is a new one with the words he kept: marked as it is drawn.
  if (top && how === 'card') {
    await expect.poll(() => page.evaluate((w) => Object.values(localStorage).some((v) => v.includes(w)), START.trim())).toBe(true)
    await panel.getByTestId('top-thread-hide').click(); await expect(marked).toHaveCount(0)
    await panel.getByTestId('top-thread-show').click(); await shot('shown'); await expect.poll(async () => (await his()).length).toBe(1)
    await expect(marked).toHaveCount(1)
    await fields.filter({ visible: true }).and(root.locator('.light-own-reply textarea')).first().click(); await page.keyboard.press('End')
  }
  const before = (await his())[0]!, rowHeight = () => page.locator('.wn-input:has(textarea:focus)').first().evaluate((f) => f.getBoundingClientRect().height)
  if (top && width === 390) expect.soft(await page.locator('.light-own-reply:has(textarea:focus)').evaluate((r) => r.parentElement!.getBoundingClientRect().right - r.querySelector('.wn-input')!.getBoundingClientRect().right), 'no room is kept beside his words').toBeLessThanOrEqual(8)
  await shot('before')
  expect.soft(await rowHeight(), 'and so have its first words').toBeLessThanOrEqual(50)
  const read = readOf(page, NEWS)
  await asksMore(request, { lead, sid, id }, how)
  const now = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!, asks = async () => (await now()).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask')
  await expect.poll(async () => (await asks()).some((r) => r.ask === NEWS), { timeout: 60_000, message: 'the new question is stored' }).toBe(true)
  await read
  await atRest(page.locator('body, textarea:focus').last())
  await shot('came')
  expect.soft(await his(), 'one field, with his words and his caret, where it was').toEqual([{ ...before, top: expect.any(Number) }])
  expect.soft(Math.abs(((await his())[0]?.top ?? 0) - before.top), 'the field has not moved').toBeLessThanOrEqual(1)
  await page.keyboard.type(WHOLE_WORDS.slice(START.length), { delay: 30 })
  expect.soft((await his()).map((x) => x.value)).toEqual([WHOLE_WORDS])
  // One line, its keys beside it: next to Undo and "Acknowledged" a phone's row had width for one word to a line.
  expect.soft(await rowHeight(), 'his sentence has the width of its row').toBeLessThanOrEqual(50)
  await shot('whole')
  await page.keyboard.press('Enter')
  await expect.poll(() => sent.filter((x) => x.threadId === id && x.message !== POTS.pick).map((x) => x.message), { timeout: 30_000 }).toEqual([WHOLE_WORDS])
  expect.soft(sent.find((x) => x.message === WHOLE_WORDS)?.threadReply, 'the question he wrote it for').toBe(`rp-${id.slice(3)}${POTS.n}`)
  await expect.poll(async () => (await now()).messages.some((m) => m.text === WHOLE_WORDS), { timeout: 30_000 }).toBe(true)
  expect((await asks()).find((r) => r.ask === NEWS)?.acted, 'the new question waits').toBeUndefined()
  await shot('sent')
})

/** The same with the question coming once his sentence is sent, his caret in the empty field. */
for (const width of [1568, 390]) for (const view of ['list', 'top'] as const) test(`a second sentence is no answer to a question that came after the first: ${view}, ${width}`, async ({ page, request }) => {
  const id = `th-00003${(n + 1).toString(16).padStart(3, '0')}0000`, { lead } = await leadWith(request, [id], true, [POTS]), sid = await startNode(request, lead), top = view === 'top'
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/second-${view}-${width}-${name}.png` }) }
  await send(request, 'patch', `/api/tasks/${lead}`, top ? { threads_on: true } : { threads_only: true })
  const sent = sends(page)
  await page.setViewportSize({ width: 1568, height: 995 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: true, top_thread: true }); await seedColumns(page, [sid]); await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('threads-only-view')
  if (!top) await pane.getByTestId('org-threads-view-list').click()
  await page.setViewportSize({ width, height: 995 })
  const root = top ? page.locator('.top-row-float').or(panel.getByTestId('session-top')) : pane
  if (top && !(await option(root.first(), POTS).isVisible())) await panel.getByTestId('top-thread-row-title').click({ timeout: 60_000 })
  await root.getByTestId('org-answer-option').filter({ hasText: POTS.pick, visible: true }).first().click({ timeout: 60_000 })
  await root.locator('[data-testid="org-thread-box-reply"], [data-testid="chat-thread-card-reply"]').filter({ visible: true }).first().click()
  const now = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!, news = async () => (await now()).messages.flatMap((m) => m.replies ?? []).find((r) => r.kind === 'ask' && r.ask === NEWS)
  const says = async (words: string) => { await page.keyboard.type(words, { delay: 30 }); await shot(`typed-${words === WORDS ? 1 : 2}`); await page.keyboard.press('Enter'); await expect.poll(async () => (await now()).messages.some((m) => m.text === words), { timeout: 30_000 }).toBe(true) }
  await says(WORDS)
  const caret = page.locator('textarea:focus'), came = page.getByText(top ? /1 more waits on you/ : /^(1 )?new$/i).filter({ visible: true }).first()
  await expect(caret, 'his caret is in the empty field').toHaveValue('')
  const read = readOf(page, NEWS), stood = (await caret.boundingBox())!
  await asksMore(request, { lead, sid, id }, 'reply')
  await read
  await atRest(page.locator('body, textarea:focus').last())
  await shot('came')
  await expect(caret, 'and is there as the question comes').toHaveValue('')
  expect.soft(Math.abs((await caret.boundingBox())!.y - stood.y), 'in the same place').toBeLessThanOrEqual(1)
  await says(NEXT)
  await shot('went')
  expect(await news(), JSON.stringify(sent.find((x) => x.message === NEXT))).toBeTruthy()
  expect((await news())!.acted, `the new question waits: ${JSON.stringify(sent.find((x) => x.message === NEXT))}`).toBeUndefined()
  // He goes on to it, and then to its field: that one answers it.
  await came.click()
  await atRest(page.locator('body'))
  await shot('on-to-it')
  const own = page.getByRole('textbox', { name: /answer/i }).or(page.locator('textarea[placeholder*="my own answer"]')).filter({ visible: true }).last()
  await own.click({ timeout: 20_000 }); await page.keyboard.type(FRESH); await page.keyboard.press('Enter')
  await expect.poll(async () => !!(await news())?.acted, { timeout: 30_000, message: 'answered in its own field' }).toBe(true)
})

for (const width of [1568, 390]) for (const view of ['list', 'conversation'] as const) for (const how of ['pick', 'words'] as const) test(`a sentence from the first question's field stands at that question and moves nothing: ${view}, ${width}, after ${how === 'pick' ? 'a pick' : 'words'}`, async ({ page, request }) => {
  const id = `th-00002${(n + 1).toString(16).padStart(3, '0')}0000`, LONG = { ...POTS, text: Array.from({ length: 24 }, (_, i) => `Pot ${i + 1} stands by the shed and is cracked from the rim down to its foot.`).join('\n\n') }
  const { lead } = await leadWith(request, [id], true, [SHELF, LONG]), sid = await startNode(request, lead)
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  await page.setViewportSize({ width: 1568, height: 995 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: true }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view'), card = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).first()
  await pane.getByTestId(view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
  if (view === 'conversation') await pane.getByTestId('org-threads-time-conversation').click()
  await page.setViewportSize({ width, height: 995 })
  await option(card, SHELF).scrollIntoViewIfNeeded()
  const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/place-${view}-${width}-${how}-${name}.png` }) }
  const next = card.getByText('Pot 1 stands by the shed').first(), tops = async () => ({ first: Math.round((await option(card, SHELF).boundingBox())!.y), next: Math.round((await next.boundingBox())!.y) })
  if (how === 'pick') { await option(card, SHELF).click(); await (await fieldsAt(card, SHELF, [SHELF, POTS]))[0]!.click() }
  else { await (await fieldsAt(card, SHELF, [SHELF, POTS]))[0]!.click(); await page.keyboard.type(OWN); await page.keyboard.press('Enter'); await expect(card.getByTestId('org-request-own-row')).toHaveCount(1) }
  await page.keyboard.type(WORDS)
  const field = page.locator('textarea:focus'), before = { ...(await tops()), field: Math.round((await field.boundingBox())!.y) }
  await shot('typed')
  const read = readOf(page, WORDS)
  await page.keyboard.press('Enter')
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!.messages.some((m) => m.text === WORDS), { timeout: 30_000 }).toBe(true)
  await read
  await atRest(field)
  await shot('sent')
  const after = { ...(await tops()), field: Math.round((await field.boundingBox())!.y) }, bubble = (await card.getByText(WORDS, { exact: true }).filter({ visible: true }).last().boundingBox())!
  expect.soft(Math.abs(after.field - before.field), `the field stays: ${JSON.stringify({ before, after, bubble })}`).toBeLessThanOrEqual(1)
  // Only what his own words take: the bubble's height and the space round it.
  expect.soft(Math.abs(after.next - before.next), 'the next question is not taken out of his sight').toBeLessThanOrEqual(bubble.height + 80)
  expect.soft([bubble.y > after.first, bubble.y < after.next], 'his words, between the two questions').toEqual([true, true])
  await page.reload()
  await expect(card.getByText(WORDS, { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  await shot('anew')
})

const WHOLE = 'tm-000000000000', FRESH = 'when do the bulbs go in'
for (const light of [true, false]) for (const width of [1568, 390]) for (const one of light ? [false, true] : [false]) test(`${light ? 'lighter cards' : 'cards of today'}, ${width}: words in "New request" ${one ? 'from the menu' : 'at the foot'} open a new Request and end no question`, async ({ page, request }) => {
  const id = `th-00000f${(n + 1).toString(16).padStart(2, '0')}0000`, { lead } = await leadWith(request, [id], one), sid = await startNode(request, lead)
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  const sent = sends(page)
  await page.setViewportSize({ width: 1568, height: 1400 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: light }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view'), card = pane.locator(`[data-thread-id="${id}"]:not([data-copy])`).first()
  await pane.getByTestId('org-threads-view-list').click()
  await expect(option(card, SHELF)).toBeVisible({ timeout: 60_000 })
  await page.setViewportSize({ width, height: 1400 })
  await option(card, SHELF).click()
  await expect(card.locator('[data-testid="org-answer-option"][data-chosen="true"]')).toHaveCount(1)
  const foot = card.getByTestId('org-thread-reply-key')
  // Today's card has no field for the thread while it asks him something.
  if (!light) { await expect(foot).toHaveCount(0); await expect(card.getByText('New request')).toHaveCount(0); return }
  if (one) { await card.getByRole('button', { name: /^More/ }).first().click(); await page.getByRole('menuitem', { name: /New request/ }).click() } else await foot.click()
  await expect(page.locator('textarea:focus')).toHaveCount(1)
  await page.keyboard.type(FRESH)
  await page.keyboard.press('Enter')
  const now = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!
  await expect.poll(async () => (await now()).messages.some((m) => m.text === FRESH), { timeout: 30_000 }).toBe(true)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-request-${width}-${one ? 'menu' : 'foot'}.png` })
  const went = sent.find((x) => x.threadId === id && x.message === FRESH)!, t = await now(), asks = t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask')
  expect.soft(asks.find((r) => r.ask === POTS.ask)?.acted, JSON.stringify(went)).toBeUndefined()
  expect.soft([went.threadRe, went.threadReply, went.threadAsk], 'the thread as a whole').toEqual([WHOLE, undefined, undefined])
  const reqs = t.messages.map((m) => [m.text, (m as { req?: number }).req])
  expect(reqs.at(-1), `a Request of its own: ${JSON.stringify(reqs)}`).toEqual([FRESH, one ? 2 : 3])
  await page.reload()
  await expect(option(card, POTS)).toBeEnabled({ timeout: 60_000 })
  await expect(pane.getByText('No longer asked')).toHaveCount(0)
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
