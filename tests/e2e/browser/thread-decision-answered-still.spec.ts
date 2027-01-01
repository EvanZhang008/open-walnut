/**
 * What he answered stays where he answered it (threads_keys_below; 2026-12-24): an answer only greys what is
 * already drawn. A card that asks him to decide is answered by a press on a choice, by words sent from the
 * card's field, and by both, on a card of the task he looks at and on one of a task below it, at 1440 and 390 px.
 * Every painted frame is read from his press, through the session's turn, to its answer and after: the card, its
 * title, each message on it, the question, every choice and every part of the decision's last row stand where they
 * stood, to the pixel. What the session says comes in under the decision and moves nothing over it.
 * And his words from the field of a card that asks nothing move neither the card nor the message he reads.
 * A decision he had put aside with its Snooze, a card whose other answers he has read, and one that has some he has not, stand the same; his typed words are on the
 * card once in every frame, his pick with them or not; and in the By conversation view, where a thread is many items, only
 * the decision's own item changes.
 * A decision's own Reply opens under it with the card's field still at its end: the field and the next card go down
 * by the opened Reply's own height and nothing else, and come back when he closes it.
 * And a press on one part of a card greys that part alone: his Reply on another message leaves an open decision his, and
 * a line in the field of a card of a task below reads one box, before he answers its decision and after.
 * Fake data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type WebSocketRoute } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { afterRest, framesDrawn } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { decisionRow, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { readsPaint, type PaintReader } from './painted-frames'
import { PROD } from './thread-leave-stay-helpers'
import { fetchWholeThreads } from './threads-whole-answer'
import { stillWaits } from './thread-look-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden still ${STAMP}`
const STILLS = 'test-results/decision-answered-still'
const PAGE_ON = [...PROD, 'threads_keys_below', 'threads_ack_clear', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = { ...Object.fromEntries(PROD.map((f) => [f, true])), threads_keys_below: true, threads_ack_clear: true, threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_pop_up: true, threads_ack_stays: true }
const WIDTHS = [1440, 390] as const
const CARDS = ['own', 'below'] as const
const ACTS = ['choice', 'words', 'both', 'streamed'] as const
type CardOf = (typeof CARDS)[number] | 'plain'
/** The cards of one walk each: a choice on a card with every other answer read, one on a decision he had put aside, one in the By conversation view and one he clears there, a decision whose Reply only is opened and closed, one he answered as the session's notice comes and goes. */
const MORE = { own: ['read', 'snoozed', 'timed', 'reply', 'notice', 'cleared', 'asks'], below: ['snoozed', 'reply', 'lines', 'after'], plain: [] } as const
const EVERY = [...ACTS, 'read', 'snoozed', 'timed', 'reply', 'notice', 'cleared', 'asks', 'lines', 'after'] as const
type Act = (typeof ACTS)[number] | (typeof MORE)[CardOf][number]
const DAYS = ['Saturday morning', 'Sunday morning', 'After the rain']
const ANSWER = 'Sunday it is. The bulbs are laid out along the bed.'

const idOf = (w: number, k: CardOf, a: Act) => `th-0000000d${w === 390 ? 'b' : 'a'}${[...CARDS, 'plain'].indexOf(k)}${EVERY.indexOf(a).toString(16)}00`
const now = Date.now(), ago = (m: number) => new Date(now - m * 60_000).toISOString()
const made: string[] = []
const task = { lead: '', below: '', leadSid: '', belowSid: '' }
let release: RestoreServerFlags | undefined
let root = ''

const message = (id: string, req: number, min: number, text: string, answer: string, more = {}, reply = {}, beside: object[] = []) => ({
  id, at: ago(min), text, via: 'chat', req, round: 'A', readsNothing: true, answer: { text: answer, at: ago(min - 1), part: true },
  replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', text: answer, from: 'answer', ...reply }, ...beside], ...more,
})
const card = (w: number, k: CardOf, a: Act) => {
  const id = idOf(w, k, a), m = id.replace('th-', 'tm-').slice(0, -1)
  // The By conversation view draws its newest first: this one's are among them, its decision after its messages. A line of
  // his after an answer reads that answer where no decision stands: both are asked before either is answered.
  const [south, north, asked] = a === 'asks' ? [3, 50, 5] as const : a === 'lines' ? [50.5, 50, 5] as const : a === 'timed' || a === 'cleared' ? [1.2, 1.1, 1.5] as const : [60, 50, 5] as const
  const asks = k !== 'plain' && a !== 'lines', ask = 'Which day do we plant the tulips?', ground = 'The ground is dug and the bulbs are in the shed.', askId = id.replace('th-', 'ask-')
  // The decision is a message of the first Request, as every question is filed: his pick reads what stood beside it there, and the answers of the other Requests stay his to read.
  const question = { name: 'A2', id: `${m.replace('tm-', 'rp-')}9`, at: ago(asked), filedAt: ago(asked), kind: 'ask', text: ground, from: 'ask', ask, askId, options: DAYS }
  const seen = a === 'read' ? [{ readAt: ago(40) }, { acted: { how: 'ack', at: ago(40) } }] as const : []
  return {
    id, title: `Which day for the tulips, ${k} ${a} ${STAMP}`, titled: true, latest: 'The bulbs are in the shed, one day to pick', createdAt: ago(90), updatedAt: ago(asked),
    ...(k === 'below' ? { by: `task:${task.below}` } : {}),
    ...(!asks ? { state: 'answered' } : {
      state: 'needs', needsAt: ago(asked), askId, ask, reply: ground, replyIs: 'reply', replyAt: ago(asked),
      options: DAYS.map((label, i) => ({ id: `day-${i + 1}`, label, ...(i ? {} : { recommended: true }) })),
    }),
    messages: [
      message(`${m}1`, 1, 80, 'How deep do the bulbs go?', 'Three times their own height.', { readAt: ago(70) }, { acted: { how: 'ack', at: ago(70) } }, asks ? [question] : []),
      // One he asked after the decision and waits on: a box of its own, nothing in it to read.
      a === 'asks' ? { id: `${m}2`, at: ago(south), text: 'Which bed gets the red ones?', via: 'chat', req: 2, round: 'A', readsNothing: true } : message(`${m}2`, 2, south, 'Which bed gets the red ones?', 'The south bed, along the path.', ...seen),
      ...(a === 'lines' ? [message(`${m}4`, 4, 50.2, 'And the white ones?', 'Under the apple tree, in two rings.')] : []),
      ...(a === 'asks' ? [] : [message(`${m}3`, 3, north, 'And the yellow ones?', 'The north bed, by the wall.', ...seen)]),
      // Typed on the lead's own card: what lists an answered thread of a task below there while its answers are unread.
    ].map((x) => (a === 'lines' ? { ...x, via: 'follow-up', delivery: { state: 'delivered', at: ago(45), via: task.lead } } : x)),
  }
}

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
const sessionOf = async (request: APIRequestContext, id: string) => {
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${root}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  root = fixtureRoot
  fs.mkdirSync(STILLS, { recursive: true })
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Tulip beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  task.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  task.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the pears ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: task.lead })).task.id
  made.push(task.lead, task.below)
  const cards = (k: CardOf) => WIDTHS.flatMap((w) => [...ACTS, ...MORE[k]].map((a) => card(w, k, a)))
  writeLeadThreads(walnutHome, task.lead, [...cards('own'), ...cards('plain')])
  writeLeadThreads(walnutHome, task.below, cards('below'))
  await send(request, 'patch', `/api/tasks/${task.below}`, { threads_on: true })
  task.leadSid = await sessionOf(request, task.lead)
  task.belowSid = await sessionOf(request, task.below)
  await send(request, 'patch', `/api/tasks/${task.lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function openCard(page: Page, width: number, id: string, more: string[] = []): Promise<Locator> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, ...more], [])
  await seedColumns(page, [task.leadSid])
  await loadHome(page)
  const c = page.locator(`.main-page-session-column .session-panel[data-session-id="${task.leadSid}"]`).getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(c).toHaveCount(1, { timeout: 30_000 })
  const show = c.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(c.locator('.org-thread-box').first()).toBeVisible()
  return c
}
const stored = async (request: APIRequestContext, node: string, id: string) =>
  (((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []).find((t) => t.id === id)
/** Where he writes on a card: his own answer to the decision it asks, else the card's field at its end (a card drawn by its Requests: the last one's, lastReply). */
const fieldOf = (c: Locator) => c.locator('[data-decision-box] [data-testid="org-thread-decision-answer"] textarea, .org-thread-follow.is-card-field textarea, .ask-card > .ask-card-answer textarea')
const lastReply = (c: Locator) => c.getByTestId('org-thread-box-reply').last()
const inMiddle = async (page: Page, el: Locator) => { await el.evaluate((x) => x.scrollIntoView({ block: 'center' })); await afterRest(page) }

/**
 * From now on, after each frame is painted: how far each named part of the card is from where it stood, the worst of
 * it kept with its time. A part is found anew each time, so one drawn anew in its place is no move, and one that is
 * gone is told.
 */
async function watchCard(page: Page, id: string, words = ''): Promise<() => Promise<string[]>> {
  await readsPaint(page)
  await page.evaluate(({ id, words }) => {
    const EDGE = "the list's edge", root = () => document.querySelector(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    const parts = (): Map<string, Element> => {
      const at = new Map<string, Element>(), c = root()
      const put = (name: string, el: Element | null | undefined) => { if (el) at.set(name, el) }
      if (!c) return at
      put('card', c)
      put('title', c.querySelector('.org-thread-title, .ask-card-title'))
      let list = c.parentElement
      while (list && !(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement
      put(EDGE, list)
      for (const el of c.querySelectorAll('[data-testid="org-thread-entry"]')) {
        const box = el.getAttribute('data-decision-box') !== null ? 'decision' : `message ${el.querySelector('p')?.textContent ?? ''}`
        if (box !== 'decision' && !/bed,/.test(box)) continue
        put(box, el)
        put(`${box}, its time`, el.querySelector('.org-thread-entry-by'))
        put(`${box}, its Reply`, el.querySelector('[data-testid="org-thread-box-reply"]'))
        put(`${box}, its menu`, el.querySelector('[data-testid="org-thread-box-more"]'))
        if (box !== 'decision') continue
        put('question', el.querySelector('[data-testid="org-thread-decision-question"]'))
        for (const o of el.querySelectorAll('[data-testid="org-answer-option"]')) put(`choice ${o.textContent}`, o)
      }
      return at
    }
    // Where the card says his words: in his field, or as sent.
    const said = (): string[] => {
      const c = root(), shows = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible' && !el.closest('[inert]')
      const named = (el: Element) => el.closest('[data-testid]')?.getAttribute('data-testid') ?? el.className
      if (!c || !words) return ['']
      const at = [...c.querySelectorAll('textarea')].filter((x) => x.value.includes(words) && shows(x)).map(named)
      for (const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); w.nextNode();) if (w.currentNode.textContent!.includes(words) && shows(w.currentNode.parentElement!)) at.push(named(w.currentNode.parentElement!))
      return at
    }
    const drawn = (r: DOMRectReadOnly | null | undefined) => (r?.width && r.height ? r : undefined)
    const was = new Map([...parts()].flatMap(([name, el]) => { const r = drawn(el.getBoundingClientRect()); return r ? [[name, r] as const] : [] })), worst = new Map<string, { by: number; say: string }>(), t0 = performance.now()
    let named: string[] = []
    const read = (rects: ReadonlyArray<DOMRectReadOnly | null>): void | false => {
      const is = new Map(named.map((name, i) => [name, drawn(rects[i])]))
      const edge = (is.get(EDGE)?.top ?? 0) - (was.get(EDGE)?.top ?? 0)
      for (const [name, a] of was) {
        if (name === EDGE) continue
        // The title of a card cut by the list's top edge is pinned under it, so a notice over the list takes it down with that edge.
        const b = is.get(name), down = b ? Math.min(Math.abs(b.top - a.top), name === 'title' ? Math.abs(b.top - a.top - edge) : Infinity) : 0, by = b ? Math.max(down, Math.abs(b.left - a.left)) : 9999
        if (by > 0.5 && by > (worst.get(name)?.by ?? 0)) worst.set(name, { by, say: `${name}: ${b ? `down ${(b.top - a.top).toFixed(1)}, right ${(b.left - a.left).toFixed(1)}` : 'gone'} at ${Math.round(performance.now() - t0)} ms` })
      }
      const at = said().join(' and ')
      if (at.includes(' and ') || (words && !at)) { const now = Math.round(performance.now() - t0), from = worst.get(`his words ${at}`)?.by ?? now; worst.set(`his words ${at}`, { by: from, say: `his words: said ${at ? `twice, ${at}` : 'nowhere'}, ${from} to ${now} ms` }) }
      if (w.still.over) return false
    }
    const w = window as never as PaintReader & { still: { over: boolean; names: string[]; worst: typeof worst } }
    w.still = { over: false, names: [...was.keys()], worst }
    // Each part where the frame is painted with it (painted-frames.ts).
    w.onPaint(() => { const at = parts(); named = [...at.keys()]; return [...at.values()] }, read)
  }, { id, words })
  const names = await page.evaluate(() => (window as never as { still: { names: string[] } }).still.names)
  expect(names, 'the walk reads what he sees').toEqual(expect.arrayContaining(['card', 'title']))
  return () => page.evaluate(() => { const { still } = window as never as { still: { worst: Map<string, { say: string }> } }; return [...still.worst.values()].map((x) => x.say) })
}

// First: that view draws its newest first, and every other walk here makes newer ones.
for (const width of WIDTHS) {
  test(`${width}: a decision answered in the By conversation view stands in its own item, and no other item of its thread draws it or moves`, async ({ page, request }) => {
    const id = idOf(width, 'own', 'timed')
    await openCard(page, width, id, ['threads_time_view'])
    const pane = page.locator('.main-page-session-column'), items = pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`)
    await pane.getByTestId('org-threads-view-time').click()
    await pane.getByTestId('org-threads-time-conversation').click()
    const item = items.filter({ has: page.locator('[data-decision-box]') }), pick = item.getByTestId('org-answer-option').nth(1)
    await inMiddle(page, pick)
    const tops = () => items.evaluateAll((all) => Object.fromEntries(all.map((el) => [(el as HTMLElement).dataset.group!, el.getBoundingClientRect().top])))
    await page.screenshot({ path: `${STILLS}/${width}-timed-0-asked.png` })
    const was = await tops(), group = await item.getAttribute('data-group')
    expect(Object.keys(was).length, 'the thread is more than one item').toBeGreaterThanOrEqual(2)
    const stands = async (when: string) => {
      const is = await tops()
      expect.soft(Object.keys(was).filter((g) => !(Math.abs((is[g] ?? Infinity) - was[g]!) <= 1)).map((g) => `${g}: ${was[g]} to ${is[g] ?? 'gone'}`), `every item stands ${when}`).toEqual([])
      expect.soft(await items.locator('[data-decision-box], .org-thread-box[data-kind="decided"]').evaluateAll((all) => all.map((el) => el.closest<HTMLElement>('[data-group]')!.dataset.group)), `the decision is in its own item alone ${when}`).toEqual([group])
      await expect.soft(item.getByTestId('org-answer-option').and(page.locator(':visible')), `its choices stay in sight ${when}`).toHaveCount(DAYS.length)
      await expect.soft(item.locator('[data-chosen]'), `the one he picked is marked ${when}`).toHaveText(DAYS[1]!)
    }
    await pick.click()
    await expect(items.locator('.thread-ack-stay-label:visible').first()).toBeVisible()
    await afterRest(page)
    await stands('once he answered')
    await expect.soft(item.getByTestId('thread-time-unread'), 'the decision he answered is not marked unread').toHaveCount(0)
    await expect.soft(items.getByTestId('org-thread-entry-ack').and(page.locator(':visible')), 'the two answers he has not read keep their Acknowledge').toHaveCount(2)
    const res = await request.patch(`/api/v1/tasks/${task.lead}/threads/${id}`, { data: { reply: ANSWER, state: 'answered', latest: 'Sunday, all set' }, headers: { 'x-walnut-caller-sid': task.leadSid } })
    expect(res.status()).toBe(200)
    await expect.poll(async () => JSON.stringify(await stored(request, task.lead, id)).includes(ANSWER), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(3000)
    await page.screenshot({ path: `${STILLS}/${width}-timed-2-answered.png` })
    await stands('once the session answered')
  })
}

// Not at the list's next change: a grey line, or a name over nothing, stayed up to a minute (2026-12-24).
test('1440: his Hide all takes a decision he answered out of the By conversation view at once', async ({ page }) => {
  const id = idOf(1440, 'own', 'cleared')
  await openCard(page, 1440, id, ['threads_time_view'])
  const pane = page.locator('.main-page-session-column'), items = pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`)
  await pane.getByTestId('org-threads-view-time').click()
  await pane.getByTestId('org-threads-time-conversation').click()
  const item = items.filter({ has: page.locator('[data-decision-box]') }), pick = item.getByTestId('org-answer-option').nth(1)
  await inMiddle(page, pick)
  const group = await item.getAttribute('data-group')
  // The page's own read of the thread with his answer filed.
  const filed = page.waitForResponse(async (r) => r.request().method() === 'GET' && /\/threads(\?|$)/.test(r.url()) && r.ok()
    && ((await r.json()) as { threads?: Array<{ id: string; state: string }> }).threads?.some((t) => t.id === id && t.state !== 'needs') === true, { timeout: 30_000 })
  await pick.click()
  const clear = items.locator('[data-testid="thread-ack-stay-clear"]:visible').first()
  await expect(clear).toBeVisible()
  // What the server filed is drawn: from here on nothing but his key changes the list.
  await filed
  await afterRest(page)
  await clear.click()
  await expect(items.and(page.locator(`[data-group="${group}"]`)), 'the answered decision is no item any more').toHaveCount(0, { timeout: 3_000 })
})

for (const width of WIDTHS) for (const k of CARDS) for (const act of k === 'own' ? [...ACTS, 'read', 'snoozed'] as const : [...ACTS, 'snoozed'] as const) {
  test(`${width}: a decision on ${k === 'own' ? 'a card of its own' : 'a card of a task below'} answered by ${act === 'read' ? 'choice, every other answer read,' : act === 'snoozed' ? 'choice, put aside before,' : act} stands still, and the answer comes in under it`, async ({ page, request }) => {
    // The ring of its minute is drawn with motion alone.
    if (act === 'words') await page.addInitScript(() => localStorage.setItem('walnut.motion', 'full'))
    const id = idOf(width, k, act), c = await openCard(page, width, id)
    const decision = c.locator('[data-decision-box]'), pick = decision.getByTestId('org-answer-option').nth(1), field = fieldOf(c)
    const said = `${root}/still-${width}-${k}.txt`
    fs.writeFileSync(said, [`<walnut-card open="${id}"/>`, ...Array.from({ length: 6 }, (_, i) => `Note ${i + 1}: the bulbs go in one row along the bed.`), ANSWER, `<walnut-card thread="${id}" state="answered" latest="Sunday, all set"/>`].join('\n\n'))
    const words = act === 'streamed' ? `chunk-delay:40 stream-partial-sayfile:${said}` : 'slow:1500 Sunday, once the ground is dry.'
    const picks = act === 'choice' || act === 'both' || act === 'read' || act === 'snoozed', types = act === 'words' || act === 'both' || act === 'streamed'
    if (types) { await inMiddle(page, field); await field.click(); await field.fill(words) }
    if (act === 'snoozed') {
      await inMiddle(page, decision.getByTestId('org-thread-box-more'))
      await decision.getByTestId('org-thread-box-more').click()
      await page.getByTestId('org-thread-box-menu').getByText('Snooze 10 min').click()
      await expect(decision.getByTestId('org-conversation-status')).toHaveText(/^Snoozed until/)
      await expect(page.getByTestId('org-thread-box-menu')).toHaveCount(0)
    }
    await inMiddle(page, picks ? pick : field)
    if (picks) await pick.hover()
    await afterRest(page)
    const shot = (n: string) => page.screenshot({ path: `${STILLS}/${width}-${k}-${act}-${n}.png` })
    await shot('0-asked')
    const moved = await watchCard(page, id, types ? words.split(' ')[0] : '')
    if (picks) await pick.click(); else await page.keyboard.press('Enter')
    await expect(decision.locator('.thread-ack-stay-label').first(), 'what he did is said on the decision').toBeVisible()
    await shot('1-pressed')
    if (act === 'words' && k === 'own') expect.soft(await decisionRow(decision), 'the row says what he did, when it was asked, and how long it stands').toEqual({ says: 'Replied', time: true, ring: true, wrong: [] })
    // What he sent went, and the session's turn is over.
    await page.waitForTimeout(act === 'streamed' ? 1000 : 3500)
    expect.soft(await moved(), 'from his press through the turn').toEqual([])
    if (act !== 'streamed') {
      const sid = k === 'own' ? task.leadSid : task.belowSid
      const res = await request.patch(`/api/v1/tasks/${k === 'own' ? task.lead : task.below}/threads/${id}`, { data: { reply: ANSWER, state: 'answered', latest: 'Sunday, all set' }, headers: { 'x-walnut-caller-sid': sid } })
      expect(res.status(), 'the session answers').toBe(200)
    }
    // Under the decision on a card of its own; a task below keeps its answered thread itself, and its card here stays as he left it.
    const answer = c.getByText(ANSWER).first()
    if (k === 'own') await expect(answer).toBeVisible({ timeout: 30_000 }); else await expect.poll(async () => JSON.stringify(await stored(request, task.below, id)).includes(ANSWER), { timeout: 30_000 }).toBe(true)
    await framesDrawn(page, 150)
    await shot('2-answered')
    expect(await moved(), 'from his press to its answer and after').toEqual([])
    if (k === 'own') expect(await answer.evaluate((el) => el.getBoundingClientRect().top), 'the answer is under the decision').toBeGreaterThan(await decision.evaluate((el) => el.getBoundingClientRect().bottom))
    await expect(decision.getByTestId('org-answer-option')).toHaveCount(DAYS.length)
    await expect(decision.locator('[data-chosen]'), 'the one he picked keeps its mark, his own words mark none').toHaveText(picks ? [DAYS[1]!] : [])
    // On a card whose answer is its own task's, the field stands there still: with the words he sent from it while the whole card is greyed, else free for his next ones.
    if (k === 'below') await expect(c.locator('[data-testid="thread-stay-said-words"], [data-decision-box] [data-testid="org-thread-decision-answer"] textarea').and(page.locator(':visible')).first(), 'his field keeps its place in sight').toBeVisible()
    await expect(c.locator('[data-testid="thread-ack-stay-label"]:visible'), 'said once').toHaveCount(1)
  })
}

// The session's process ends as his answer's turn does: its notice comes over the list, says something shorter, and goes.
for (const width of WIDTHS) {
  test(`${width}: the notice of a session that ended comes and goes over the list, and the card he answered moves in no painted frame`, async ({ page, request }) => {
    const id = idOf(width, 'own', 'notice')
    let socket: WebSocketRoute | undefined
    await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => { socket = route; route.connectToServer() })
    await page.route((u) => u.pathname === `/api/sessions/${task.leadSid}/recheck`, (route) => route.fulfill({ json: { checked: true, reachable: true, infraClaim: true, processStatus: 'error' } }))
    const c = await openCard(page, width, id), pick = c.locator('[data-decision-box]').getByTestId('org-answer-option').nth(1)
    await inMiddle(page, pick)
    await pick.click()
    await expect(c.locator('.thread-ack-stay-label:visible').first()).toBeVisible()
    await afterRest(page)
    const read = (await (await request.get(`/api/sessions/${task.leadSid}`)).json()) as { session?: Record<string, unknown> }
    const record = read.session ?? read as Record<string, unknown>
    // Past every status the server sends meanwhile.
    let statusRevision = Number(record.statusRevision ?? 0) + 1000
    const says = (process_status: 'error' | 'stopped', errorMessage: string | null) => socket!.send(JSON.stringify({ type: 'event', name: 'session:status-changed', seq: -1, data: { sessionId: task.leadSid, status: {
      sessionId: task.leadSid, taskId: task.lead, process_status, errorMessage, activity: null, mode: 'default', planCompleted: false, archived: false, provider: 'cli', engine: 'claude', pendingPermissionTool: null,
      statusRevision: ++statusRevision, statusUpdatedAt: new Date().toISOString() } } }))
    const notice = page.locator('.main-page-session-column .session-error-banner'), box = c.locator('[data-decision-box]')
    const moved = await watchCard(page, id)
    for (let i = 0; i < 12; i++) {
      // The thread changes with the notice, now and then in one commit: each has its own hold, and only one makes up for the notice.
      const change = request.patch(`/api/v1/tasks/${task.lead}/threads/${id}`, { data: { latest: `Sunday, look ${i + 1}` }, headers: { 'x-walnut-caller-sid': task.leadSid } })
      says('error', i % 2 ? 'It ended.' : 'Its process ended before the turn finished, and nothing it wrote after that has come back yet. '.repeat(3))
      await expect(notice).toBeVisible()
      await box.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      says('stopped', null)
      await expect(notice).toHaveCount(0)
      expect((await change).status()).toBe(200)
    }
    await afterRest(page)
    expect(await moved()).toEqual([])
  })
}

for (const width of WIDTHS) for (const k of CARDS) {
  test(`${width}: the Reply of a decision on ${k === 'own' ? 'a card of its own' : 'a card of a task below'} comes in once he answered it, and opens under it`, async ({ page }) => {
    const id = idOf(width, k, 'reply'), c = await openCard(page, width, id)
    const decision = c.locator('[data-decision-box]'), key = decision.getByTestId('org-thread-box-reply'), pick = decision.getByTestId('org-answer-option').nth(1)
    await expect(fieldOf(c), 'his own answer is the last of the options').toHaveCount(1)
    await expect(key, 'and no second way to answer').toHaveCount(0)
    await inMiddle(page, pick)
    await pick.hover()
    await afterRest(page)
    // The first card under this one, as far down as it stands.
    const next = () => c.evaluate((card) => {
      const all = [...document.querySelectorAll('.main-page-session-column [data-testid="org-thread"]:not([data-copy])')].filter((x) => !card.contains(x) && !x.contains(card))
      return all.find((x) => card.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING && x.getBoundingClientRect().height > 0)?.getBoundingClientRect().top ?? NaN
    })
    let was = await next()
    const opened = decision.locator('.org-thread-box-reply')
    await page.screenshot({ path: `${STILLS}/${width}-${k}-reply-0-closed.png` })
    await pick.click()
    await expect(decision.locator('[data-chosen]')).toHaveText(DAYS[1]!)
    await expect(key).toBeVisible()
    expect.soft(Math.abs(await next() - was), 'his pick moves no card').toBeLessThanOrEqual(0.5)
    await inMiddle(page, key)
    was = await next()
    const moved = await watchCard(page, id)
    await key.click()
    await expect(opened.locator('textarea')).toBeFocused()
    await afterRest(page)
    await page.screenshot({ path: `${STILLS}/${width}-${k}-reply-1-open.png` })
    const is = await next(), tall = await opened.evaluate((el) => el.getBoundingClientRect().height + parseFloat(getComputedStyle(el).marginBottom))
    expect.soft(await moved(), 'nothing over the opened Reply moves').toEqual([])
    expect.soft(Math.abs(is - was - tall), 'the next card goes down by the opened Reply and the gap under it alone').toBeLessThanOrEqual(1)
    await page.keyboard.press('Escape')
    await expect(opened).toHaveCount(0)
    await afterRest(page)
    expect.soft(await moved(), 'nor does closing it').toEqual([])
    expect(Math.abs(await next() - was), 'the next card is back in its place').toBeLessThanOrEqual(0.5)
  })
}

/** The switches of his page the walks above leave out. */
const HIS = ['threads_request_response', 'threads_ack_every_card', 'threads_fold_by_state', 'threads_time_view']
type Filed = { state?: string; messages: Array<{ id: string; text: string; readAt?: string; answer?: { readAt?: string }; replies?: Array<{ kind?: string; acted?: unknown }> }> }
const filed = async (request: APIRequestContext, node: string, id: string) => (await stored(request, node, id)) as unknown as Filed
/** His pick on a question filed under a message reads that question, never the answer beside it. */
const isRead = (t: Filed, id: string) => { const m = t.messages.find((x) => x.id === id)!; return !!m.readAt || !!m.answer?.readAt || !!m.replies?.some((r) => r.acted && r.kind !== 'ask') }
const boxAck = (c: Locator, id: string) => c.locator(`[data-testid="org-thread-entry"][data-ack-id="${id}"]`).getByTestId('org-thread-entry-ack')
const head = (c: Locator) => c.locator('[data-testid="org-thread-state"]').first()

/** From now on, after each frame is painted: how high the card is and where its field stands, each time either is more than a pixel off. */
/** `at`: the part of the card whose Reply he writes in (none: the last one of the card); its field keeps its end on the screen, a field of more lines gets shorter from above. `grows`: his line comes in as a message of the card, so the card may get taller; its field stands all the same. */
async function watchFoot(page: Page, id: string, at: string, grows = false): Promise<() => Promise<string[]>> {
  await readsPaint(page)
  await page.evaluate(({ id, at, grows }) => {
    const card = () => document.querySelector(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    const w = window as never as PaintReader & { foot: string[] }, t0 = performance.now()
    let was: { high: number; field: number } | null = null
    w.foot = []
    const row = () => Array.from(card()?.querySelectorAll(`${at} [data-testid="org-thread-box-reply"]`) ?? []).at(-1)
    w.onPaint(() => [card(), row()], ([c, f]) => {
      const is = { high: c?.height ?? 0, field: f?.bottom ?? 0 }
      was ??= is
      if (!is.field && !w.foot.length) w.foot.push('no field on the card')
      if (((!grows && Math.abs(is.high - was.high) > 1) || Math.abs(is.field - was.field) > 1) && w.foot.length < 20) w.foot.push(`${Math.round(performance.now() - t0)} ms: card ${was.high.toFixed(1)} to ${is.high.toFixed(1)} high, field at ${was.field.toFixed(1)} to ${is.field.toFixed(1)}`)
    })
  }, { id, at, grows })
  return () => page.evaluate(() => (window as never as { foot: string[] }).foot)
}

for (const width of WIDTHS) {
  test(`${width}: his Reply on a question that waits leaves the card's open decision his`, async ({ page, request }) => {
    const id = idOf(width, 'own', 'asks'), waits = `${id.replace('th-', 'tm-').slice(0, -1)}2`, c = await openCard(page, width, id, HIS)
    const box = c.locator(`[data-testid="org-thread-entry"][data-entry="${waits}"]`), decision = c.locator('[data-decision-box]'), words = 'slow:1500 The path side first'
    // A question nobody answered stands whole as the card is drawn (RequestCard.tsx useReadAsDrawn), its Reply there with no press first.
    await stillWaits(box)
    await expect(box.getByTestId('org-thread-box-line'), 'never folded to a line').toHaveCount(0)
    await inMiddle(page, box.getByTestId('org-thread-box-reply'))
    await box.getByTestId('org-thread-box-reply').click()
    await box.getByTestId('org-thread-box-reply-field').locator('textarea').fill(words)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await filed(request, task.lead, id)).messages.some((m) => m.text.includes('The path side first')), { timeout: 30_000 }).toBe(true)
    await afterRest(page)
    await page.screenshot({ path: `${STILLS}/${width}-asks-1-replied.png` })
    expect((await filed(request, task.lead, id)).state, 'the server has the decision open').toBe('needs')
    await expect(c, 'the card is not greyed whole').not.toHaveAttribute('data-ack-stay')
    await expect(head(c)).toHaveText(/Needs you/)
    await expect(decision.locator('.thread-ack-stay-label:visible'), 'nothing says the decision is done').toHaveCount(0)
    await inMiddle(page, decision.getByTestId('org-answer-option').nth(1))
    await decision.getByTestId('org-answer-option').nth(1).click()
    await expect(decision.locator('[data-chosen]'), 'and he can answer it').toHaveText(DAYS[1]!)
    await expect(head(c)).not.toHaveText(/Needs you/)
  })

  for (const act of ['lines', 'after'] as const) test(`${width}: a line ${act === 'after' ? 'in the Reply of the decision he answered,' : 'in the field at its end,'} on a card of a task below reads the newest answer alone`, async ({ page, request }) => {
    const id = idOf(width, 'below', act), m = id.replace('th-', 'tm-').slice(0, -1), older = `${m}2`, newer = `${m}3`
    const c = await openCard(page, width, id, HIS), decision = c.locator('[data-decision-box]'), field = act === 'after' ? decision.getByTestId('org-thread-box-reply-field').locator('textarea') : lastReply(c).locator('textarea'), said = 'Mind the frost on Friday'
    await expect(boxAck(c, older), 'two answers he has not read').toBeVisible()
    await expect(boxAck(c, newer)).toBeVisible()
    if (act === 'after') {
      await inMiddle(page, decision.getByTestId('org-answer-option').nth(1))
      await decision.getByTestId('org-answer-option').nth(1).click()
      await expect(decision.locator('[data-chosen]')).toHaveText(DAYS[1]!)
      await expect.poll(async () => (await filed(request, task.below, id)).state, { timeout: 30_000 }).toBe('working')
      await decision.getByTestId('org-thread-box-reply').click()
    } else {
      await inMiddle(page, lastReply(c))
      await lastReply(c).click()
    }
    await inMiddle(page, field)
    await field.click()
    await field.fill(`slow:1500 ${said}`)
    const end = () => field.evaluate((el) => el.getBoundingClientRect().bottom), stood = await end()
    // The server has filed his line and its list says so, and the answer to his send is still on its way: the card stands all that while.
    let letGo: () => void = () => {}
    const looked = new Promise<void>((done) => { letGo = done })
    await page.route((u) => /\/api\/v1\/tasks\/[^/]+\/threads$/.test(u.pathname), async (route) => {
      if (route.request().method() !== 'POST') { await route.continue(); return }
      const response = await fetchWholeThreads(route)
      await looked
      await route.fulfill({ response })
    })
    await afterRest(page)
    const moved = await watchFoot(page, id, act === 'after' ? '[data-decision-box]' : '', true)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await filed(request, task.below, id)).messages.some((x) => x.text.includes(said)), { timeout: 30_000 }).toBe(true)
    await framesDrawn(page, 90)
    await page.screenshot({ path: `${STILLS}/${width}-${act}-0-on-its-way.png` })
    expect.soft(await moved(), 'its field stands while his line is on its way').toEqual([])
    letGo()
    // A line from the card's end reads the newest one; a line in the Reply of the decision is about that decision and reads neither.
    const reads = act === 'lines'
    await (reads ? expect(boxAck(c, newer), 'the answer his line names is greyed').toBeHidden() : expect(boxAck(c, newer), 'an answer he said nothing of is his to read').toBeVisible())
    await afterRest(page)
    await page.screenshot({ path: `${STILLS}/${width}-${act}-1-sent.png` })
    const server = await filed(request, task.below, id)
    expect(isRead(server, newer), 'the server read the newest').toBe(reads)
    expect(isRead(server, older), 'and not the older one').toBe(false)
    await expect(c, 'the card is not greyed whole').not.toHaveAttribute('data-ack-stay')
    await expect(boxAck(c, older), 'the older one keeps its Acknowledge').toBeVisible()
    await expect(head(c)).toHaveText(/Needs you/)
    // From the card's end a message of the card at once, in the Request the server files it in (foot-sent.ts); from a decision's Reply in its field's place (thread-box-reply.tsx).
    await expect(act === 'after' ? decision.getByTestId('org-thread-box-reply-sent').filter({ hasText: said }) : c.locator('.org-request-said').filter({ hasText: said }), 'his line is on the card').toHaveCount(1)
    if (act === 'after') { await expect(c.getByText(said).filter({ visible: true }), 'once').toHaveCount(1); await expect(decision.locator('[data-chosen]'), 'and so is the option he picked').toHaveText(DAYS[1]!); return }
    expect(Math.abs((await end()) - stood), 'the field\'s end stands where it stood, his line over it').toBeLessThanOrEqual(1)
    await framesDrawn(page, 120)
    expect(await moved(), 'nor did its field move in any frame till his line was filed').toEqual([])
  })
}

const PLACES = ['top', 'middle', 'bottom'] as const
/** The cards he wrote on already: each walk takes one with nothing of an earlier walk still on its way. */
const wrote: string[] = []
for (const width of WIDTHS) for (const [n, place] of PLACES.entries()) {
  test(`${width}: his words from a card's own field, the list at its ${place}, move neither the card nor what he reads on it`, async ({ page }) => {
    await openCard(page, width, idOf(width, 'plain', ACTS[n]!))
    // Once a card he has not written on is drawn with its field: the page may still be drawing them.
    const free = page.locator(`.main-page-session-column [data-testid="org-thread"]:not([data-ack-stay], [data-copy])${wrote.map((x) => `:not([data-thread-id="${x}"])`).join('')}`).filter({ has: page.locator('.is-card-field'), hasText: /plain/ })
    await expect(free.first()).toBeAttached({ timeout: 30_000 })
    const id = await page.evaluate(({ place, wrote }) => {
      const cards = [...document.querySelectorAll<HTMLElement>('.main-page-session-column [data-testid="org-thread"]:not([data-ack-stay], [data-copy])')].filter((c) => c.querySelector('.is-card-field') && /plain/.test(c.textContent!) && !wrote.includes(c.dataset.threadId!))
      let list = cards[0]!.parentElement!
      while (!(/(auto|scroll)/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement!
      const c = cards[place === 'top' ? 0 : place === 'bottom' ? cards.length - 1 : Math.floor(cards.length / 2)]!
      c.querySelector('.is-card-field')!.scrollIntoView({ block: place === 'middle' ? 'center' : 'end' })
      if (place === 'bottom') list.scrollTop = list.scrollHeight
      return c.dataset.threadId!
    }, { place, wrote })
    wrote.push(id)
    const c = page.locator(`.main-page-session-column [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`), field = fieldOf(c)
    await afterRest(page)
    await field.click()
    await page.keyboard.type('slow:1500 And the lamp by the gate?')
    await afterRest(page)
    const moved = await watchCard(page, id), top = () => field.evaluate((el) => el.getBoundingClientRect().top), was = await top()
    await page.keyboard.press('Enter')
    await expect(c.getByText('And the lamp by the gate?').first()).toBeVisible()
    await framesDrawn(page, 240)
    await page.screenshot({ path: `${STILLS}/${width}-field-${place}.png` })
    expect(await moved()).toEqual([])
    // His message comes in between what he reads and the field, so the field gives it room: down, never up, and in sight where it is kept there.
    const by = (await top()) - was
    console.log(`=== field ${width} ${place}: down ${by.toFixed(1)}`)
    expect(by).toBeGreaterThan(-0.5)
    if (width === 1440) await expect(field).toBeInViewport({ ratio: 1 })
  })
}
