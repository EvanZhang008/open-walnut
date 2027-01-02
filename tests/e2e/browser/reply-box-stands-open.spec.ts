/**
 * The reply field stands open in the row of the keys, in a Request of a thread and in a thread's card in the chat
 * (web/src/components/org/open-reply.tsx), at 1568, 730 and 390 px. Real server, real keys, invented garden threads.
 *
 *  1. No row is taller with the box than with the Reply key in its place, and nothing in it is cut or runs out of its card.
 *     Its microphone is there before he opens it, right where the opened one has it: a press on it opens the field and records at once.
 *  2. A click on it puts the caret in it and moves nothing: what he reads stands where it stood, to the pixel.
 *  3. Left empty it is the plain box again; words not sent stand in it, after a reload too.
 *  4. Sent, his words stand in the Request or the chat, the box is empty and still under his hand.
 *  5. One box at the end of a card: the card's own field is not drawn under the last Request's.
 *  6. Each field is seen as one: its fill stands off what is under it and its edge shows, in both themes.
 *  7. Under a decision that waits, which has its own field and its Acknowledge: a quiet Reply key, whose field takes the key's row.
 *  8. A Request with two decisions in it, one not the card's current one: each keeps its own field, and the Request has its own box in its
 *     last row. What he sends there is his message in that Request, after a reload too. On the lighter card the field of a decision is its
 *     last option and the Request has none beside them; what he sends from it answers that decision alone.
 *  9. Left empty at the end of a list, each field gives way and the list stays where it is, in both looks; a press of a person's length on
 *     another Request's key, which takes the focus from it as it goes down, lands on that key. The engine decides it: run it in WebKit too.
 *
 * Stills: REPLY_BOX_STILLS, else test-results/reply-box/<what>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, waitForWs } from './mock-session-harness'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { useSyntheticMic } from './fake-mic'
import { FULL, stubEngine } from './send-waits-helpers'
import { fieldBoxOnGround, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { beforeAnySend } from './sent-row-time'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Reply box ${STAMP}`
const STILLS = process.env.REPLY_BOX_STILLS ?? 'test-results/reply-box'
const LIST_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const CHAT_ON = [...LIST_ON, 'threads_chat_cards', 'reply_thread_line']
const SERVER_ON = { threads_layers: true, threads_ack_stays: true, threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_request_response: true }
const SIZES = [{ w: 1568, h: 980, tag: '1' }, { w: 730, h: 900, tag: '2' }, { w: 390, h: 844, tag: '3' }] as const
type Size = (typeof SIZES)[number]
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
/** The cards with two decisions sit with a lead of their own, so they move no other case's card down the page. */
const poles = { task: '', sid: '' }, POLES_PROJECT = `${PROJECT} poles`
let releaseServer: RestoreServerFlags | undefined

const pond = (s: Size) => `th-0000002e${s.tag}010`, drip = (s: Size) => `th-0000002e${s.tag}020`, seed = (s: Size) => `th-0000002e${s.tag}030`
function asked(s: Size, n: number, req: number, minAgo: number, text: string, asks: string, replies: ReadonlyArray<readonly [number, string, boolean]>) {
  return {
    id: `tm-0000002e${s.tag}0${n}`, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, asks,
    replies: replies.map(([m, words, read], k) => ({ name: `A${k + 1}`, id: `rp-0000002e${s.tag}${n}${k}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text: words, ...(read ? { acted: { how: 'ack', at: at(m - 1) } } : {}) })),
  }
}
const pondThread = (s: Size) => ({
  id: pond(s), title: `The pond pump ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The new belt is on',
  messages: [
    asked(s, 1, 1, 190, 'why does the pump stop at night', 'Why does the pump stop at night?', [[185, 'The heater and the pump start together and the switch cuts out.', false]]),
    asked(s, 2, 2, 120, 'did the fish mind', 'Did the fish mind?', [[115, 'No. All nine are fine.', false], [100, 'One had a torn fin; it heals.', false]]),
    asked(s, 3, 3, 60, 'what does a new belt cost', 'What does a new belt cost?', [[55, 'Eleven euros.', false]]),
  ],
})
/** One that waits on his choice: the decision has its own field and the Acknowledge that closes it, and the Request a quiet Reply key under them. */
const askThread = (s: Size) => {
  const id = `th-0000002e${s.tag}040`, ask = `Which can waters the beans at ${s.w}?`, askId = `ak-0000002e${s.tag}04`
  return {
    id, title: `The bean poles ${s.w} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(20), latest: 'The poles', ask, askId, needsAt: at(20), reply: 'Both cans are in the shed.', replyAt: at(20), user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there',
    options: ['The tin one', 'The long one'].map((label, i) => ({ id: `o${i + 1}`, label })),
    messages: [{ id: `tm-0000002e${s.tag}041`, at: at(60), text: 'how are the bean poles doing', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ id: `rp-0000002e${s.tag}041`, name: 'A1', at: at(20), filedAt: at(20), placed: true, kind: 'ask', from: 'ask', text: 'Both cans are in the shed.', ask, askId, options: ['The tin one', 'The long one'] }] }],
  }
}
/** Two decisions in one Request, the older kept open while the card asks the newer one, and an update he has not read. */
/** The one whose older decision has his words in its own field, not sent. */
const HELD = 7
const polesThread = (s: Size, light = false, k = light ? 6 : 5) => {
  // One per look: his sentence in one ends the decisions of that thread.
  const id = `th-0000002e${s.tag}0${k}0`, rp = (n: number) => `rp-0000002e${s.tag}0${k}${n}`, ak = (n: number) => `ak-0000002e${s.tag}0${k}${n}`
  const ask = `Which can waters the poles at ${s.w}?`, older = `Reed or willow for the last pole at ${s.w}?`
  const said = (n: number, min: number, over: object) => ({ id: rp(n), name: `A${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', ...over })
  const asks = (n: number, min: number, q: string, options: string[], over: object = {}) => said(n, min, { kind: 'ask', from: 'ask', text: `About it: ${q}`, ask: q, askId: ak(n), options, ...over })
  return {
    id, title: `Poles and plums ${s.w}${light ? ' light' : ''}${k === HELD ? ' held' : ''} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(20), latest: 'The poles', ask, askId: ak(3), needsAt: at(20), reply: `About it: ${ask}`, replyAt: at(20),
    options: ['The tin one', 'The long one'].map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there',
    messages: [{ id: `tm-0000002e${s.tag}0${k}1`, at: at(60), text: 'how are the bean poles doing', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [
      said(1, 40, { text: 'Nine poles stand and the string is on.' }),
      asks(2, 30, older, ['Reed', 'Willow'], { undecided: true, keptOpen: at(20) }),
      asks(3, 20, ask, ['The tin one', 'The long one']),
    ] }],
  }
}
const DRIP = 'RB_DRIP Watering moved to 6 am, and mulch goes on the two south beds this week.'
const SEED = 'RB_SEED The seed tray sprouted: twelve of sixteen cells show leaves.'
const REPLY_AT = at(20), FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const ASK = 'RB_ASK how are the beds?'
const END = (id: string) => `<walnut-card thread="${id}" state="answered" latest="Garden news"/>`
/** A part he has not read, with its Acknowledge, and one he read, with a quiet line of words before its keys. */
const chatThreads = (s: Size) => [
  { id: drip(s), title: `Drip line ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent', messages: [{ id: `tm-0000002e${s.tag}21`, at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, answer: { at: REPLY_AT, text: DRIP, part: true, sid: MOCK_SESSION_ID } }] },
  { id: seed(s), title: `Seed tray ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent', watched: { at: at(50), by: 'human' }, messages: [{ id: `tm-0000002e${s.tag}31`, at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: REPLY_AT, text: SEED, part: true, sid: MOCK_SESSION_ID } }] },
]

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Poles ${STAMP}`, project: POLES_PROJECT, source: 'local' })).task.id)
  poles.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: POLES_PROJECT })).task.id
  made.push(poles.task)
  writeLeadThreads(walnutHome, lead.task, SIZES.flatMap((s) => [pondThread(s), askThread(s), ...chatThreads(s)]))
  writeLeadThreads(walnutHome, poles.task, SIZES.flatMap((s) => [polesThread(s), polesThread(s, true), polesThread(s, false, HELD)]))
  for (const l of [lead, poles]) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: l.task })
    await expect.poll(async () => (l.sid = (await (await request.get(`/api/tasks/${l.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, s: Size, id = pond(s), light = false, of = lead): Promise<Locator> {
  await send(page.request, 'patch', `/api/tasks/${of.task}`, { threads_only: true })
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, light ? [...LIST_ON, 'threads_light_card'] : LIST_ON, light ? [] : ['threads_light_card'])
  await seedColumns(page, [of.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${of.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
async function openChat(page: Page, s: Size, again = false): Promise<Locator> {
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`), hist = panel.locator('.session-history')
  // Off the page before its size changes: a load asked for right after a resize was aborted now and then.
  if (again) await page.goto('about:blank')
  await page.setViewportSize({ width: 1280, height: 900 })
  if (again) await page.goto(`/sessions?id=${MOCK_SESSION_ID}`)
  else {
    const parts: Array<[string, string]> = [[drip(s), DRIP], [seed(s), SEED]]
    const rows = [
      { role: 'user', text: ASK, timestamp: beforeAnySend(at(21)), msgId: 'rb-u1' },
      { role: 'assistant', text: parts.map(([, w]) => w).join('\n\n'), hidden: parts.map(([id]) => `${cardOpenLine(id)}\n${END(id)}`).join('\n'), timestamp: REPLY_AT, msgId: 'rb-1' },
    ]
    const rawText = parts.map(([id, words]) => [cardOpenLine(id), words, END(id)].join('\n')).join('\n\n')
    await pinPageFlags(page, CHAT_ON, ['top_thread', 'threads_light_card'])
    await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
      await route.fulfill({ json: { messages: rows.map((r) => (r.msgId === 'rb-1' ? { ...r, rawText } : r)), cursor: rows.length, delta: false } })
    })
    await page.goto(`/sessions?id=${MOCK_SESSION_ID}`)
  }
  await waitForWs(page)
  await expect(hist).toContainText('RB_ASK', { timeout: 60_000 })
  if (!again) await pickCards(page, panel)
  await page.setViewportSize({ width: s.w, height: s.h })
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(2, { timeout: 20_000 })
  return hist
}
/** Each message box keeps its words 300 ms after the last key (ChatInput.tsx): what he left is stored before the page goes. */
const stored = (page: Page, words: string) => expect.poll(() => page.evaluate((w) => Object.values({ ...localStorage }).includes(w), words)).toBe(true)
const cardN = (card: Locator, n: number) => card.locator(`[data-request][data-n="${n}"]`)
const top = (el: Locator) => el.evaluate((x) => x.getBoundingClientRect().top)
async function still(what: Locator, name: string, s: Size): Promise<void> {
  // What of it is on the screen: a picture of the whole of it scrolls the list.
  const b = (await what.boundingBox())!, y = Math.max(0, b.y), x = Math.max(0, b.x)
  fs.mkdirSync(STILLS, { recursive: true })
  const clip = { x, y, width: Math.min(s.w, b.x + b.width) - x, height: Math.min(s.h, b.y + b.height) - y }
  await what.page().screenshot({ path: `${STILLS}/${name}-${s.w}.png`, animations: 'disabled', clip })
  if (!name.endsWith('-in')) return
  const was = await what.page().evaluate(() => { const r = document.documentElement, had = r.getAttribute('data-theme'); r.setAttribute('data-theme', 'dark'); return had })
  await what.page().screenshot({ path: `${STILLS}/${name}-dark-${s.w}.png`, animations: 'disabled', clip })
  await what.page().evaluate((had) => { if (had) document.documentElement.setAttribute('data-theme', had); else document.documentElement.removeAttribute('data-theme') }, was)
}

/** The microphone of the open, empty field in `box` is drawn whole and takes a press: 44 px each way on a phone. */
async function micTakesPress(box: Locator, s: Size): Promise<void> {
  const mic = box.locator('.reply-open .mic-btn')
  await expect(mic).toBeVisible()
  const b = (await mic.boundingBox())!
  if (s.w <= 768) expect([b.width, b.height].map(Math.round), 'a finger\'s width and height').toEqual([44, 44])
  expect(await mic.evaluate((el) => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
    return [[x, y], [r.left + 2, y], [r.right - 2, y], [x, r.top + 2], [x, r.bottom - 2]].map(([a, c]) => document.elementFromPoint(a!, c!))
      .flatMap((at, i) => (at && (el === at || el.contains(at)) ? [] : [['middle', 'left', 'right', 'top', 'bottom'][i]]))
  }), 'where a press on it misses it').toEqual([])
}

/** Where the microphone `mic` is drawn in `box`: the middle of its glyph. */
const micAt = (box: Locator, mic: string) => box.locator(`.reply-open ${mic} svg`).evaluate((x) => { const r = x.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width } })
/** One press on the microphone of a field nobody opened: it records, and the same place ends it with the words in the field. */
async function speaksAtOnePress(page: Page, box: Locator): Promise<void> {
  const field = box.locator('.reply-open textarea'), at = await micAt(box, '.reply-open-mic')
  await expect(field).toHaveCount(0)
  await page.mouse.click(at.x, at.y)
  await expect(box.locator('.reply-open .mic-recording')).toBeVisible()
  await expect(field).not.toHaveValue('', { timeout: 30_000 })
  await page.mouse.click(at.x, at.y)
  await expect(field).toHaveValue(FULL, { timeout: 30_000 })
}

/** What is wrong with each open box of `root`: its card taller than with a Reply key in its place, or a part of its row cut, wrapped or outside the card. */
const wrongBoxes = (root: Locator, cards: string): Promise<string[]> => root.evaluate((el, q) => {
  const out: string[] = []
  const all = [...(el.matches(q) ? [el] : []), ...el.querySelectorAll(q)].filter((x) => x.querySelector('.reply-open'))
  if (!all.length) out.push('no open box')
  for (const card of all as HTMLElement[]) {
    const box = card.querySelector<HTMLElement>('.reply-open')!, name = (card.dataset.n ?? card.dataset.threadId)!
    const withBox = card.getBoundingClientRect().height, b = box.getBoundingClientRect(), c = card.getBoundingClientRect()
    if (b.left < c.left || b.right > c.right || b.bottom > c.bottom) out.push(`${name}: outside its card`)
    for (const key of box.parentElement!.querySelectorAll<HTMLElement>('button')) {
      const k = key.getBoundingClientRect()
      if (k.width && !box.contains(key) && getComputedStyle(key).visibility === 'visible' && (Math.abs(k.top + k.height / 2 - b.top - b.height / 2) > 1.5 || k.left < b.right - 0.5)) out.push(`${name}: "${key.textContent}" is not right of the box in its row`)
    }
    const key = document.createElement('button')
    key.className = 'btn btn-sm btn-ghost'
    key.textContent = 'Reply'
    box.style.display = 'none'
    box.before(key)
    const withKey = card.getBoundingClientRect().height
    key.remove()
    box.style.display = ''
    if (Math.abs(withBox - withKey) > 0.1) out.push(`${name}: ${withBox} px with the box, ${withKey} with the key`)
  }
  return out
}, cards)

/** The fields drawn in `root` a reader cannot tell from their ground, in both themes: too near it in colour, or with no edge. */
async function unseenFields(root: Locator): Promise<string[]> {
  const page = root.page(), out: string[] = [], fields = root.locator('.wn-input').filter({ visible: true })
  const was = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  const wear = (t: string | null) => page.evaluate((v) => { if (v) document.documentElement.setAttribute('data-theme', v); else document.documentElement.removeAttribute('data-theme') }, t)
  if (!(await fields.count())) out.push('no field')
  for (const theme of ['light', 'dark']) {
    await wear(theme)
    for (const f of await fields.all()) {
      const g = await fieldBoxOnGround(f)
      if (g.step < 8 || !(g.edgeWidth > 0 && g.edgeAlpha > 0.05)) out.push(`${theme}: ${await f.getAttribute('class')} ${JSON.stringify(g)}`)
    }
  }
  await wear(was)
  return out
}

for (const s of SIZES) {
  test(`each field is seen as a field on its ground, in a thread, under a decision and in the chat (${s.w})`, async ({ page }) => {
    const card = await openCard(page, s)
    await expect(card.locator('[data-request] .reply-open')).toHaveCount(3)
    expect(await unseenFields(card), 'a thread').toEqual([])
    await cardN(card, 2).getByTestId('org-thread-box-reply').click()
    await expect(cardN(card, 2).locator('textarea')).toBeFocused()
    await page.keyboard.type('and the small one?')
    expect(await unseenFields(cardN(card, 2)), 'the field he types in').toEqual([])
    expect(await unseenFields(await openCard(page, s, `th-0000002e${s.tag}040`)), 'a decision').toEqual([])
    const chat = await openChat(page, s)
    // The card he has not read. One he is done with is grey, and its plain box still has the grey's own colour.
    expect(await unseenFields(chat.getByTestId('chat-thread-card').filter({ hasText: 'RB_DRIP' })), 'a card in the chat').toEqual([])
  })

  test(`the microphone of a field nobody opened records at one press, on a card of the list and of the chat (${s.w})`, async ({ page }) => {
    await useSyntheticMic(page)
    await stubEngine(page)
    const box = cardN(await openCard(page, s), 2)
    await box.getByTestId('org-thread-box-reply').evaluate((x) => x.scrollIntoView({ block: 'center' }))
    await expect(box.getByText('Acknowledge all 2')).toBeVisible()
    await still(box, 'mic', s)
    await speaksAtOnePress(page, box)
    await still(box, 'mic-said', s)
    const card = (await openChat(page, s)).getByTestId('chat-thread-card').filter({ hasText: 'RB_DRIP' })
    await card.locator('.reply-open').last().evaluate((x) => x.scrollIntoView({ block: 'center' }))
    await still(card, 'mic-chat', s)
    await speaksAtOnePress(page, card)
  })

  test(`every Request of a thread has its field open, and nothing moves as he goes into it (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s)
    await expect(card.locator('[data-request]')).toHaveCount(3)
    await expect(card.locator('[data-request] .reply-open')).toHaveCount(3)
    await expect(card.locator('[data-request] textarea'), 'no composer before he uses one').toHaveCount(0)
    await expect(card.getByTestId('org-thread-follow-input'), 'the card has one field at its end').toHaveCount(0)
    expect(await wrongBoxes(card, '[data-request]')).toEqual([])
    await still(card, 'thread', s)

    const box = cardN(card, 2), reply = box.getByTestId('org-thread-box-reply'), field = box.locator('textarea')
    // To the middle: a field that is just whole at the list's end counts as in view, and its microphone's press area runs under that end.
    await reply.evaluate((x) => x.scrollIntoView({ block: 'center' }))
    const reads = card.getByText('One had a torn fin'), high = await box.evaluate((x) => x.getBoundingClientRect().height)
    const before = { reads: await top(reads), next: await top(cardN(card, 3)) }
    const moved = async () => [(await top(reads)) - before.reads, (await top(cardN(card, 3))) - before.next, (await box.evaluate((x) => x.getBoundingClientRect().height)) - high]
    // By the mouse where the field stands: a click of the test's own tool may scroll the list first, to its end, and that was read as a move of the page.
    const goIn = async () => { const r = (await reply.boundingBox())!; await page.mouse.click(r.x + r.width / 3, r.y + r.height / 2) }
    // Once he has had both answers before him, the key that reads both stands in the row too.
    await expect(box.getByText('Acknowledge all 2')).toBeVisible()
    const plainMic = await micAt(box, '.reply-open-mic')
    await goIn()
    await expect(field).toBeFocused()
    const mic = await micAt(box, '.mic-btn')
    expect([mic.x - plainMic.x, mic.y - plainMic.y, mic.w - plainMic.w].map(Math.round), 'the microphone stands where it stood').toEqual([0, 0, 0])
    expect(await moved(), 'the line he reads, the Request under it, its height').toEqual([0, 0, 0])
    await micTakesPress(box, s)
    await still(card, 'thread-in', s)
    // Left empty: as before.
    await field.evaluate((x: HTMLElement) => x.blur())
    await expect(field).toHaveCount(0)
    expect(await moved()).toEqual([0, 0, 0])

    const words = `Which bed ${s.w}`
    await goIn()
    await expect(field).toBeFocused()
    await page.keyboard.type(words)
    await expect(field).toHaveValue(words)
    expect(await moved()).toEqual([0, 0, 0])
    // More of them wrap: the field grows, whole in sight, its row's room still under it.
    await page.keyboard.type(' and does it want mulch in a dry week'.repeat(5))
    await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(40)
    await expect.poll(() => field.evaluate((x) => {
      const r = x.closest('.reply-open')!.getBoundingClientRect(), at = [r.top + 6, r.bottom - 4, r.bottom + 3].map((y) => document.elementFromPoint(r.left + 40, y))
      return [!!at[0]?.closest('.reply-open'), !!at[1]?.closest('.reply-open'), !!at[2]?.closest('.org-thread-entry-meta')]
    }), { message: 'its first line, its last, the room under it' }).toEqual([true, true, true])
    await still(card, 'thread-lines', s)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type(words)
    await expect(field).toHaveValue(words)
    await field.evaluate((x: HTMLElement) => x.blur())
    await stored(page, words)
    card = await openCard(page, s)
    await expect(field, 'not sent, after a reload').toHaveValue(words)
    await still(card, 'thread-words', s)

    await field.click()
    const under = await top(field)
    await page.keyboard.press('Enter')
    const mine = box.locator('.org-request-said').filter({ hasText: words })
    await expect(mine).toHaveCount(1)
    await expect(field).toHaveValue('')
    await expect(field, 'the caret stays in it').toBeFocused()
    expect(Math.abs((await top(field)) - under), 'the field he writes in').toBeLessThan(2)
    await still(card, 'thread-sent', s)
    // Nine lines grew the field: his words come in over it as it goes back to one line, and all under them stands still.
    const lines = Array.from({ length: 9 }, (_, i) => `row ${i + 1} of the beds wants mulch`)
    await page.keyboard.insertText(lines.join('\n'))
    await expect(field).toHaveValue(lines.join('\n'))
    await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(60)
    const ends = () => box.evaluate((x) => [x.getBoundingClientRect().bottom, x.closest('[data-testid="org-thread"]')!.getBoundingClientRect().bottom]), stood = await ends()
    await page.keyboard.press('Enter')
    await expect(box.locator('.org-request-said').filter({ hasText: lines[8]! })).toHaveCount(1)
    await expect(field).toHaveValue('')
    await expect.poll(async () => (await field.boundingBox())!.height).toBeLessThan(45)
    for (const [i, y] of (await ends()).entries()) expect(Math.abs(y - stood[i]!), ['the end of the Request', 'the end of the card'][i]).toBeLessThanOrEqual(1)
    await still(card, 'thread-nine', s)
    card = await openCard(page, s)
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    await expect(card.getByText(words)).toHaveCount(1)

    // Acknowledged: the box stays, the Undo beside it, over nothing.
    await cardN(card, 1).locator('button.org-thread-entry-ack').first().click()
    const undo = cardN(card, 1).getByRole('button', { name: 'Undo' }), kept = cardN(card, 1).getByTestId('org-thread-box-reply')
    await expect(undo).toBeVisible()
    await expect(kept).toBeVisible()
    const u = (await undo.boundingBox())!, k = (await kept.boundingBox())!
    expect(u.x >= k.x + k.width || u.y >= k.y + k.height || u.y + u.height <= k.y, 'the Undo is not over the box').toBe(true)
    // On the grey it still reads as a field one can write in, at rest and open: its fill steps off the ground under it.
    expect((await fieldBoxOnGround(kept.locator('.reply-open-plain.wn-input'))).step, 'at rest, the field stands off the grey').toBeGreaterThanOrEqual(8)
    await still(card, 'thread-greyed-in', s)
    await kept.click()
    const greyField = kept.locator('textarea')
    await expect(greyField).toBeFocused()
    expect((await fieldBoxOnGround(greyField)).step, 'open, the field stands off the grey').toBeGreaterThanOrEqual(8)
    await still(card, 'thread-greyed-open-in', s)
    await greyField.evaluate((x: HTMLElement) => x.blur())
  })

  test(`a thread's card in the chat has its field open, and nothing moves as he goes into it (${s.w})`, async ({ page }) => {
    let hist = await openChat(page, s)
    const cardOf = (id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
    let card = cardOf(drip(s))
    await expect(card.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 20_000 })
    await expect(cardOf(seed(s)).getByTestId('chat-thread-card-reply')).toBeVisible()
    expect(await wrongBoxes(hist, '[data-testid="chat-thread-card"]')).toEqual([])
    await expect(hist.locator('textarea')).toHaveCount(0)
    await still(card, 'chat', s)
    await still(cardOf(seed(s)), 'chat-read', s)

    const reply = card.getByTestId('chat-thread-card-reply'), field = card.locator('textarea')
    await reply.scrollIntoViewIfNeeded()
    const reads = card.getByTestId('chat-thread-card-words'), high = await card.evaluate((x) => x.getBoundingClientRect().height), was = await top(reads)
    const moved = async () => [(await top(reads)) - was, (await card.evaluate((x) => x.getBoundingClientRect().height)) - high]
    await reply.click()
    await expect(field).toBeFocused()
    expect(await moved(), 'the words he reads, the height of the card').toEqual([0, 0])
    await micTakesPress(card, s)
    await still(card, 'chat-in', s)
    const words = `RB_REPLY Mulch the north bed too ${s.w}`
    await page.keyboard.type(words)
    await expect(field).toHaveValue(words)
    await field.evaluate((x: HTMLElement) => x.blur())
    await still(card, 'chat-words', s)

    await stored(page, words)
    hist = await openChat(page, s, true)
    card = cardOf(drip(s))
    await expect(card.locator('textarea'), 'not sent, after a reload').toHaveValue(words)
    await card.locator('textarea').click()
    await page.keyboard.press('Enter')
    await expect(page.getByText(words).first()).toBeVisible()
    await expect(card.locator('textarea')).toHaveValue('')
    await still(card, 'chat-sent', s)
    const filed = async () => (((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === drip(s))?.messages.some((m) => m.text.includes(words)))
    await expect.poll(filed, { timeout: 30_000 }).toBe(true)
  })
}

for (const s of [SIZES[0], SIZES[2]]) test(`under a decision that waits the field opens in the row of its key, and nothing moves (${s.w})`, async ({ page }) => {
  const card = await openCard(page, s, askThread(s).id), box = card.locator('[data-decision-box]'), own = box.locator('textarea')
  const ack = card.getByTestId('org-thread-decision-ack'), reply = card.getByTestId('org-thread-box-reply'), field = reply.locator('textarea')
  await expect(ack).toBeVisible()
  await expect(reply).toHaveCount(1)
  await reply.scrollIntoViewIfNeeded()
  const stands = async () => [await top(own), await top(ack), (await ack.boundingBox())!.x, (await card.boundingBox())!.height]
  const before = await stands()
  await still(card, 'decision', s)
  await reply.click()
  await expect(field).toBeFocused()
  expect(await stands(), 'his own answer, the Acknowledge, the height of the card').toEqual(before)
  const [f, a] = await Promise.all([reply.boundingBox(), ack.boundingBox()])
  expect(f!.y, 'under the row of the Acknowledge').toBeGreaterThanOrEqual(a!.y + a!.height)
  expect(f!.width, 'room for a few words').toBeGreaterThan(120)
  await micTakesPress(reply.locator('xpath=..'), s)
  await still(card, 'decision-in', s)
})

for (const s of [SIZES[0], SIZES[2]]) test(`a Request with two decisions has its own box in its last row, and his words go to it (${s.w})`, async ({ page }) => {
  const id = polesThread(s).id, card = await openCard(page, s, id, false, poles)
  // The Request with both decisions: one of no title has no number.
  const req = () => card.locator('[data-request]').filter({ has: page.getByTestId('org-thread-kept-answer') }), own = () => req().locator('.org-thread-entry-meta .reply-open-plain[role="textbox"]')
  await expect(req().getByTestId('org-thread-kept-answer'), 'the older decision keeps its own field').toHaveCount(1)
  await expect(req().locator('[data-decision-box]'), 'the newer one too').toHaveCount(1)
  await expect(own(), 'one box of the Request, in its last row').toHaveCount(1)
  // Never two boxes on top of each other: under the box nothing but its own row's keys, over it no decision's field right above.
  const gap = await own().evaluate((box) => {
    const fields = [...box.closest('[data-request]')!.querySelectorAll('[data-decision-box] textarea, [data-testid="org-thread-kept-answer"] textarea')].map((f) => f.getBoundingClientRect())
    const b = box.getBoundingClientRect()
    return Math.min(...fields.map((f) => b.top - f.bottom))
  })
  expect(gap, 'room between the newest decision\'s field and the Request\'s box').toBeGreaterThan(24)
  // Both decisions in sight first: what was never on his screen stays his (had-on-screen.ts), and this case is of the Request's box.
  // Each part has to stand in sight a moment (had-on-screen.ts SIGHT): the first not had yet is brought in, then looked at again.
  const notHad = req().locator('[data-not-on-screen]')
  await expect.poll(async () => { if (await notHad.count()) await notHad.first().scrollIntoViewIfNeeded(); return notHad.count() }, { timeout: 20_000, intervals: [400], message: 'all of it was on his screen' }).toBe(0)
  await still(req(), 'poles-today', s)
  await own().evaluate((x) => x.scrollIntoView({ block: 'center' }))
  const reads = req().getByText('Nine poles stand'), was = await top(reads), r = (await own().boundingBox())!
  // By the mouse where the field stands, as above: a click of the test's own tool scrolls the list first.
  await page.mouse.click(r.x + r.width / 3, r.y + r.height / 2)
  const field = req().locator('.org-thread-entry-meta textarea')
  await expect(field).toBeFocused()
  expect((await top(reads)) - was, 'what he reads stands still').toBe(0)
  const words = `RB_POLES Willow, and the long can ${s.w}`
  await page.keyboard.type(words)
  await still(req(), 'poles-today-in', s)
  await page.keyboard.press('Enter')
  await expect(req().locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
  await expect(field).toHaveValue('')
  type Row = { id: string; state?: string; messages: Array<{ text: string; re?: string; replies?: Array<{ kind: string; acted?: unknown }> }> }
  const row = async () => ((await (await page.request.get(`/api/v1/tasks/${poles.task}/threads?rows=whole&limit=100`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)
  await expect.poll(async () => (await row())?.messages.find((m) => m.text.includes(words))?.re, { timeout: 30_000, message: 'filed in that Request, by its message' }).toBe(`tm-0000002e${s.tag}051`)
  // The server's rule (request-replied.ts handledBy): a sentence in the Request answers each decision of it he had before him.
  await expect.poll(async () => (await row())?.messages[0]?.replies?.filter((r) => r.kind === 'ask' && !r.acted).map((r) => (r as { id?: string }).id), { timeout: 30_000, message: 'no decision of it waits' }).toEqual([])
  await loadHome(page)
  const after = await row()
  expect(after?.messages.filter((m) => m.text.includes(words)).length, 'his words, once, after a reload').toBe(1)
  // Back with the agent now, the card leaves a list of what needs him; where it is drawn, his words stand once, in that Request.
  const drawn = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  if (await drawn.count()) await expect(drawn.locator('[data-request]').first().getByText(words)).toHaveCount(1)
})

// On the lighter card the field of a decision that waits is its last option, and no second field stands under it: what he writes there is of that question alone.
for (const s of [SIZES[0], SIZES[2]]) test(`on the lighter card each of two decisions has its field as its last option, the Request none beside them, and his words answer that one alone (${s.w})`, async ({ page }) => {
  const id = polesThread(s, true).id, card = await openCard(page, s, id, true, poles)
  const req = card.locator('[data-request]').filter({ has: page.getByTestId('org-thread-kept-answer') }), older = req.getByTestId('org-thread-kept-answer'), newer = req.locator('[data-decision-box]')
  const fields = req.locator('textarea').filter({ visible: true }), field = newer.locator('textarea')
  await expect(older.locator('textarea'), 'the older decision has its own field').toHaveCount(1)
  await expect(field, 'the newer one too').toHaveCount(1)
  await expect(fields, 'and there is no other').toHaveCount(2)
  await expect(req.getByTestId('org-request-own-row')).toHaveCount(0)
  for (const d of [older, newer]) expect(await d.evaluate((x) => x.querySelector('textarea')!.getBoundingClientRect().top - Math.max(...[...x.querySelectorAll('[data-testid="org-answer-option"]')].map((o) => o.getBoundingClientRect().bottom))), 'under its options').toBeGreaterThanOrEqual(0)
  await field.evaluate((x) => x.scrollIntoView({ block: 'center' }))
  const reads = req.getByText('Nine poles stand'), was = await top(reads), r = (await field.boundingBox())!
  await page.mouse.click(r.x + r.width / 3, r.y + r.height / 2)
  await expect(field).toBeFocused()
  expect((await top(reads)) - was, 'what he reads stands still').toBe(0)
  const words = `RB_POLES The long can, at noon ${s.w}`
  await page.keyboard.type(words)
  await still(req, 'poles-light-in', s)
  await page.keyboard.press('Enter')
  type Row = { id: string; messages: Array<{ text: string; replies?: Array<{ id: string; kind: string; acted?: unknown }> }> }
  const row = async () => ((await (await page.request.get(`/api/v1/tasks/${poles.task}/threads?rows=whole&limit=100`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)
  const waits = async () => (await row())?.messages[0]?.replies?.filter((x) => x.kind === 'ask' && !x.acted).map((x) => x.id)
  await expect.poll(waits, { timeout: 30_000, message: 'the older one waits on' }).toEqual([`rp-0000002e${s.tag}062`])
  await expect(card.getByText(words)).toHaveCount(1)
  await loadHome(page)
  await expect(card.getByTestId('org-answer-option').filter({ hasText: 'Willow' }), 'his to answer, after a reload too').toBeEnabled()
  expect((await row())?.messages.filter((m) => m.text.includes(words)).length, 'his words, once').toBe(1)
  expect(await waits()).toEqual([`rp-0000002e${s.tag}062`])
})

for (const s of [SIZES[0], SIZES[2]]) test(`a decision whose own field holds his words stays open when he sends a sentence beside it (${s.w})`, async ({ page }) => {
  const id = polesThread(s, false, HELD).id, rp = (n: number) => `rp-0000002e${s.tag}0${HELD}${n}`
  const card = await openCard(page, s, id, false, poles)
  const req = () => card.locator('[data-request]').filter({ has: page.getByTestId('org-thread-kept-answer') })
  const kept = () => req().getByTestId('org-thread-kept-answer')
  const resting = kept().locator('.reply-open-plain[role="textbox"]')
  if (await resting.count()) await resting.click()
  await kept().locator('textarea').click()
  const held = `RB_HELD willow poles, row ${s.w}`
  await page.keyboard.type(held)
  await expect.poll(() => page.evaluate((w) => Object.values(localStorage).some((v) => v.includes(w)), held), { message: 'his words for it are kept' }).toBe(true)
  const own = req().locator(':is(.org-thread-entry-meta, [data-testid="org-request-own-row"]) .reply-open-plain[role="textbox"]')
  await own.scrollIntoViewIfNeeded()
  await own.click()
  const words = `RB_BESIDE long can, row ${s.w}`
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  await expect(req().locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
  type Row = { id: string; messages: Array<{ text: string; replies?: Array<{ id?: string; kind: string; acted?: unknown }> }> }
  const replies = async () => ((await (await page.request.get(`/api/v1/tasks/${poles.task}/threads?rows=whole&limit=100`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)?.messages[0]?.replies ?? []
  const open = async () => (await replies()).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.id)
  // The server's rule (request-replied.ts hadBefore): what his page names as not had stays his; the one asked now he had, and it is answered.
  await expect.poll(open, { timeout: 30_000, message: 'the decision he is writing for waits on' }).toEqual([rp(2)])
  const card2 = await openCard(page, s, id, false, poles)
  // Asked now, it is the card's decision; its field has the words under the same key.
  await expect.poll(() => card2.evaluate((c, w) => [...c.querySelectorAll('textarea')].some((x) => x.value === w) || (c.textContent ?? '').includes(w), held), { message: 'his words for it, after a reload' }).toBe(true)
  expect(await open(), 'and it still waits').toEqual([rp(2)])
})

// 2027-01-01: in WebKit the list went up by the field's height as the focus left it, and the Acknowledge he held down went from under his pointer: his press did nothing.
// The last of the file: each of these reads one answer.
for (const s of SIZES) for (const light of [false, true]) test(`left empty at the end of the list a field moves nothing, and his press on another key lands (${s.w}${light ? ', lighter card' : ''})`, async ({ page }) => {
  const list = (await openCard(page, s, pond(s), light)).locator('xpath=ancestor::*[@data-testid="threads-only-view"]')
  // Each in turn is the last thing of the list, which is at its end: there a row that is gone for a moment takes the list up.
  const moves = await list.evaluate(async (box) => {
    const frames = (n: number) => new Promise<void>((done) => { const next = () => (n-- ? requestAnimationFrame(next) : done()); next() })
    const out = { fields: 0, wrong: [] as string[] }, css = document.head.appendChild(document.createElement('style'))
    for (const row of [...box.querySelectorAll<HTMLElement>('.reply-open:not(.light-foot-reply)')].filter((x) => x.getBoundingClientRect().height > 0)) {
      const id = row.closest('[data-thread-id]')!.getAttribute('data-thread-id')
      css.textContent = `[data-thread-id="${id}"] ~ *, .org-thread-group:has([data-thread-id="${id}"]) ~ * { display: none !important; }`
      const high = row.offsetHeight
      row.querySelector<HTMLElement>('.reply-open-plain')!.click()
      await frames(6)
      box.scrollTop = 1e6
      await frames(6)
      const was = box.scrollTop, end = box.scrollHeight, field = document.activeElement as HTMLElement
      if (!row.contains(field)) { out.wrong.push(`${id}: not opened`); continue }
      field.blur()
      await new Promise((done) => setTimeout(done, 30))
      await frames(6)
      out.fields++
      if (!row.querySelector('.reply-open-plain') || box.scrollTop !== was || box.scrollHeight !== end || row.offsetHeight !== high) out.wrong.push(`${id} ${row.className}: list ${was} to ${box.scrollTop}, its height ${end} to ${box.scrollHeight}, the row ${high} to ${row.offsetHeight}`)
    }
    css.remove()
    return out
  })
  expect(moves.wrong).toEqual([])
  expect(moves.fields).toBeGreaterThan(3)

  // The list's end again, his caret in the last Request's field, and a press on the key of the one over it.
  const card = list.locator(`[data-testid="org-thread"][data-thread-id="${pond(s)}"]:not([data-copy])`), acks = card.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true })
  await page.addStyleTag({ content: `[data-thread-id="${pond(s)}"] ~ *, .org-thread-group:has([data-thread-id="${pond(s)}"]) ~ * { display: none !important; }` })
  await card.locator('.reply-open:not(.light-foot-reply) > .reply-open-plain').filter({ visible: true }).last().click()
  await expect(card.locator('.reply-open textarea')).toBeFocused()
  await list.evaluate((box) => { box.scrollTop = 1e6 })
  const left = await acks.count(), key = acks.nth(Math.max(0, left - 2)), at = (await key.boundingBox())!, x = at.x + at.width / 2, y = at.y + at.height / 2
  expect(left, 'answers to read').toBeGreaterThan(0)
  expect(await key.evaluate((el, [a, b]) => el.contains(document.elementFromPoint(a!, b!)), [x, y]), 'the key is in sight').toBe(true)
  // Held down as long as a person does.
  await page.mouse.click(x, y, { delay: 120 })
  await expect(acks, 'his press is taken').toHaveCount(left - 1)
})
