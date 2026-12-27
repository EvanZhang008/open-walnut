/**
 * From a thread card to the chat and back where only one of the two shows (thread-chat-beside.ts).
 *
 * On a wide window the Threads stand beside the chat: a press on his words in a card, or its menu's Show in
 * chat, brings the chat to that message, and a card's title in the chat opens that card. On a phone, in a
 * narrow window and in Threads only, one lies over the other, and the presses did nothing or were not there.
 *
 * At 390 and 700 wide, in Threads beside the chat ("On, as cards") and in Threads only:
 *  1. his words in a card: the chat shows, that message in view and marked as the wide window marks it;
 *  2. back, by the key the page has there and by the phone's Back: the list where he left it, the card where
 *     it stood, nothing on it folded, no reload;
 *  3. the menu's Show in chat does the same;
 *  4. the title of that card in the chat: the Threads show, that card in view;
 *  5. a selection in his words, and a press on a link in them, go nowhere.
 * And on a phone in Threads only, with a card above the chat (top_thread): one way back, the top bar's, and
 * nothing lies over what he can press there (2026-12-27: a second key lay over that card's arrows).
 *
 * In a long chat still loading (2026-12-27: the first press left the chat some 20,900 px from the message it had
 * marked), at 1568 and 390 wide, on a page just loaded whose history read is held back: the first press shows the
 * message, the read that lands after it moves nothing, and a scroll of his own while the chat is on its way is the
 * last word. And with the Threads list and the chat side by side, a card's title in the chat shows that card once:
 * in the list, marked, and nothing opens above the chat.
 *
 * A jump has one owner from the press to the landing (jump-landing.ts, 2026-12-27): a press before the chat has any row
 * goes there once they land; a key while the chat is on its way stops it there; a pin whose message is still to load
 * takes him nowhere once he scrolled or pressed another; and a jump to a passage cut short on its way is finished.
 * His message is not said to be missing while older rows are not loaded: they are, for this press; only when they cannot
 * be is he told so. A key made while the page is busy with his press ends the jump too. Back is what he was reading, where
 * it stood on the screen; and the find bar, waiting for an old turn, gives way to a pin he presses.
 * And a page busy as one just loaded, which draws what a press asked for many frames later, still goes there: his words,
 * a row of "my messages", a pin, Back (2026-12-27: looked for two frames after the press, and 2 first presses of 20 left the
 * chat at its end with nothing said). A pin whose message is gone says so.
 *
 * The chat's rows are mocked (mock-session-harness.ts), long enough that his message is far from the chat's end;
 * the threads are the server's, invented. JUMP_SHOTS=<dir>: pictures.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { TIME_FLAGS } from './thread-time-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { atRest, drawsLate, expectMarked, fromEnd, marks, readingAt, topOf, watchMarks } from './chat-jump-helpers'
import { openOutline } from './outline-helpers'
import { findChord } from './find-chord'
import { wheelLanded } from './wheel-seen'
import { taskRowFromSearch } from './home-search-open'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Jump garden ${STAMP}`
const SHOTS = process.env.JUMP_SHOTS
const FLAGS = [...TIME_FLAGS, 'threads_chat_cards', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const made: string[] = []
let task = ''

const at = (minAgo: number) => new Date(START - minAgo * 60_000).toISOString()
const START = Date.now()
const SUBJECTS = ['Tomato bed', 'Compost heap', 'Water butt', 'Apple ladder', 'Seed trays', 'Garden gate', 'Berry net', 'Tool shed']
const PLAN = 'https://example.com/garden-plan'
const idOf = (n: number) => `th-00000000da0${n}`
/** The card he presses in: neither the first of the list nor the last of the chat. */
const MINE = 3
const askOf = (n: number) => `What is next for the ${SUBJECTS[n]!.toLowerCase()} this week?${n === MINE ? ` The plan is ${PLAN} as before.` : ''}`
const answerOf = (n: number) => `The ${SUBJECTS[n]!.toLowerCase()} gets an hour on Friday. ${'It needs a dry day and two pairs of hands, and the tools are in the shed. '.repeat(4)}`
/** A turn every ten minutes, the oldest first. */
const agoOf = (n: number) => 100 - n * 10
const TURNS = SUBJECTS.map((_, n) => ({ n, asked: at(agoOf(n)), answered: at(agoOf(n) - 1), filed: new Date(Date.parse(at(agoOf(n) - 1)) + 1_300).toISOString() }))
const endLine = (n: number) => `<walnut-card thread="${idOf(n)}" state="answered" latest="Friday"/>`
const ROWS = TURNS.flatMap(({ n, asked, answered, filed }) => [
  { role: 'user', msgId: `jg-u${n}`, timestamp: asked, text: askOf(n) },
  { role: 'assistant', msgId: `jg-a${n}`, timestamp: answered, text: answerOf(n), hidden: `${cardOpenLine(idOf(n))}\n${endLine(n)}`, wrote: [{ id: idOf(n), title: SUBJECTS[n], turnAt: filed }] },
])
const RAW = Object.fromEntries(TURNS.map(({ n }) => [`jg-a${n}`, [cardOpenLine(idOf(n)), answerOf(n), endLine(n)].join('\n')]))

test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden week ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  writeLeadThreads(walnutHome, task, TURNS.map(({ n, asked, filed }) => ({
    id: idOf(n), title: SUBJECTS[n], titled: true, state: 'answered', createdAt: asked, updatedAt: filed,
    messages: [{ id: `tm-00000000da0${n}`, at: asked, text: askOf(n), via: 'chat', sid: MOCK_SESSION_ID, answer: { at: filed, text: answerOf(n), part: true, sid: MOCK_SESSION_ID } }],
    turnWrites: [{ sid: MOCK_SESSION_ID, at: filed, row: `jg-a${n}` }],
  })))
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

type Mode = 'beside' | 'only'
/** Each mode's list, and his way back to it from the chat that took its place: the page's own key there, and the phone's Back. */
const VIEW = {
  beside: { list: '[data-testid="session-threads-pane"]', back: (panel: Locator) => panel.getByRole('button', { name: 'Hide chat' }) },
  // The top bar's own Back, and no second key over the chat.
  only: { list: '[data-testid="threads-only-view"]', back: (panel: Locator) => phoneBack(panel.page()) },
} as const
const phoneBack = (page: Page) => page.locator('.phone-topbar-back')

async function openThreads(page: Page, request: APIRequestContext, mode: Mode, width: number, topCard = false) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: false })
  await pinPageFlags(page, topCard ? [...FLAGS, 'top_thread'] : FLAGS, topCard ? ['threads_close_motion'] : ['top_thread', 'threads_close_motion'])
  await mockSession(page, ROWS, 'idle', undefined, { taskId: task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: ROWS.map((r) => ({ ...r, ...(RAW[r.msgId] ? { rawText: RAW[r.msgId] } : {}) })), cursor: ROWS.length, delta: false } })
  })
  const chat = await open(page)
  await waitForWs(page)
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(panel).toBeVisible({ timeout: 60_000 })
  // The chat draws his threads as cards, the task's own choice in either mode.
  await expect(chat).toContainText(askOf(7), { timeout: 60_000 })
  await pickCards(page, panel)
  if (mode === 'only') await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  await page.setViewportSize({ width, height: 844 })
  if (mode === 'beside') {
    // The page's own way to a card from its chat, which is what is asked of the title below too.
    await chat.locator(`[data-testid="chat-thread-card"][data-thread-id="${idOf(7)}"]`).getByTestId('chat-thread-card-title').click()
  }
  const list = panel.locator(VIEW[mode].list)
  const card = list.locator(`[data-testid="org-thread"][data-thread-id="${idOf(MINE)}"]:not([data-copy])`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 60)
  await watchMarks(chat)
  return { panel, chat, list, card, errors, bubble: card.getByTestId('org-thread-bubble').first() }
}

/** The message he asked for is what the chat shows, marked, and the list is out of the way or beside it. */
async function expectLanded(page: Page, chat: Locator): Promise<void> {
  await expectMarked(page, `jg-u${MINE}`)
  const mine = chat.locator(`[data-message-id="jg-u${MINE}"]`).first()
  await expect(mine, 'and in view').toBeInViewport({ ratio: 0.9 })
  await expect(chat.locator('.user-messages-highlight'), 'the mark goes after a moment').toHaveCount(0, { timeout: 5_000 })
  await atRest(chat)
  await expect(mine, 'and it stays in view').toBeInViewport({ ratio: 0.9 })
}

const placeOf = (card: Locator) => card.evaluate((el) => ({ top: Math.round(el.getBoundingClientRect().top), height: Math.round(el.getBoundingClientRect().height) }))

for (const width of [390, 700]) {
  for (const mode of ['beside', 'only'] as const) {
    // At 700 Threads only lays the chat beside the list; everywhere else here one covers the other.
    const covers = width < 560 || mode === 'beside'
    test(`${width} wide, ${mode === 'only' ? 'Threads only' : 'Threads of a chat'}: his words, Show in chat and a title in the chat each go there, and back is where he was`, async ({ page, request }) => {
      const { panel, chat, list, card, bubble, errors } = await openThreads(page, request, mode, width)
      const name = `${width}-${mode}`
      await bubble.scrollIntoViewIfNeeded()
      await framesDrawn(page, 30)
      await page.evaluate(() => { (window as unknown as { __here?: boolean }).__here = true })
      const where = page.url()
      const was = await placeOf(card)
      await shot(page, `${name}-1-card`)

      /** Back by `key`: the list as he left it, the card where it stood. */
      const goBack = async (key: Locator, by: string) => {
        await expect(card, 'the chat has the page').toBeHidden()
        await key.click()
        await expect(card).toBeVisible()
        await framesDrawn(page, 40)
        const now = await placeOf(card)
        expect(Math.abs(now.top - was.top), `back by ${by}, the card stands where he left it (${was.top}, now ${now.top})`).toBeLessThanOrEqual(2)
        expect(now.height, `back by ${by}, nothing on it folded`).toBe(was.height)
      }

      // A selection in his words is his, not a press; neither is a press on a link in them.
      await bubble.evaluate((el) => { getSelection()!.selectAllChildren(el) })
      await bubble.dispatchEvent('click')
      await page.evaluate(() => getSelection()!.removeAllRanges())
      const popup = page.waitForEvent('popup', { timeout: 5_000 }).catch(() => null)
      await bubble.locator(`a[href^="${PLAN}"]`).first().click()
      await (await popup)?.close()
      await framesDrawn(page, 20)
      await expect(card, 'he is still on the card').toBeVisible()
      expect(await marks(page)).toEqual([])

      // 1. His words, and back by the page's own key.
      await expect(bubble, 'his words are a key').toHaveAttribute('role', 'button')
      await bubble.click({ position: { x: 14, y: 14 } })
      await expectLanded(page, chat)
      await shot(page, `${name}-2-after-press`)
      if (covers) await goBack(VIEW[mode].back(panel), 'the page\'s own key')
      else await expect(bubble, 'beside the chat now, the card he pressed is still in his view').toBeInViewport()
      await shot(page, `${name}-3-back`)

      // 2. The menu, and back by the phone's Back.
      await card.getByTestId('org-thread-box-more').first().click()
      await page.getByTestId('org-thread-box-menu').getByRole('menuitem', { name: 'Show in chat' }).click()
      await expectLanded(page, chat)
      if (covers) {
        await goBack(phoneBack(page), 'Back')
        // To the chat once more, for the title there.
        await bubble.click({ position: { x: 14, y: 14 } })
        await expectLanded(page, chat)
      }

      // 3. The title of that card in the chat.
      const title = chat.locator(`[data-testid="chat-thread-card"][data-thread-id="${idOf(MINE)}"]`).getByTestId('chat-thread-card-title')
      await expect(title).toBeVisible()
      await title.click()
      await expect(card).toBeInViewport()
      await framesDrawn(page, 90)
      await shot(page, `${name}-4-title`)
      await expect(card, 'and it stays in view').toBeInViewport()
      if (covers) await expect(chat, 'the Threads have the page').toBeHidden()

      expect(await page.evaluate(() => (window as unknown as { __here?: boolean }).__here), 'no reload').toBe(true)
      expect(page.url()).toBe(where)
      expect(errors).toEqual([])
    })
  }
}

/**
 * Of the keys he sees in `places`, those something else lies over: a press in the middle of one would not reach it
 * (`covered`), or another key of the page is drawn over it (`over`: on a phone each key takes a press 44 px tall, above its
 * neighbours, so the arrows still took one under the key that hid them).
 */
const coveredKeys = (page: Page, places: string) => page.evaluate((sel) => {
  const keys = [...document.querySelectorAll<HTMLElement>(sel)].flatMap((place) => [...place.querySelectorAll<HTMLElement>('button, a[href], [role="button"]')])
    .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 0)
  const nameOf = (el: Element | null) => el && (el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 40) || el.className.toString())
  // Of this session's page: Home lies whole under it. The chat's own keys scroll by under the bars, cut at their edge.
  const drawn = [...document.querySelectorAll<HTMLElement>('.phone-topbar button, .session-panel button')].filter((el) => !el.closest('.session-history') && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
  const meet = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
  return {
    seen: keys.map(nameOf),
    over: keys.flatMap((el) => drawn.filter((x) => !el.contains(x) && !x.contains(el) && meet(el.getBoundingClientRect(), x.getBoundingClientRect())).map((x) => `${nameOf(x)} is drawn over ${nameOf(el)}`)),
    covered: keys.flatMap((el) => {
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return top && el.contains(top) ? [] : [`${nameOf(el)} is under ${nameOf(top)}`]
    }),
  }
}, places)

test('390 wide, Threads only, a card above the chat: the top bar\'s Back is the one way back, and nothing lies over a key', async ({ page, request }) => {
  const { panel, chat, card, bubble, errors } = await openThreads(page, request, 'only', 390, true)
  await bubble.scrollIntoViewIfNeeded()
  await framesDrawn(page, 30)
  const was = await placeOf(card)
  await shot(page, '390-top-1-card')
  await bubble.click({ position: { x: 14, y: 14 } })
  await expectLanded(page, chat)
  const top = panel.getByTestId('session-top')
  await expect(top, 'a card stands above the chat').toBeVisible()
  await framesDrawn(page, 30)
  await shot(page, '390-top-2-chat')

  const keys = await coveredKeys(page, '.phone-topbar, [data-testid="session-top"]')
  expect(keys.seen, 'the arrows to the card before and after are among them').toEqual(expect.arrayContaining(['Back', expect.stringMatching(/^Previous thread/), expect.stringMatching(/^Next thread/)]))
  expect(keys.covered).toEqual([])
  expect(keys.over).toEqual([])
  await expect(page.getByRole('button', { name: /^(Back|Threads)$/ }), 'one way back').toHaveCount(1)

  // The arrow takes his press, and Back is the card where it stood, to the pixel.
  const place = await top.innerText()
  await top.getByTestId('top-thread-next').click()
  await expect.poll(() => top.innerText(), 'the next card shows').not.toBe(place)
  await phoneBack(page).click()
  await expect(card).toBeVisible()
  await expect(chat, 'the Threads have the page').toBeHidden()
  await framesDrawn(page, 40)
  expect(await placeOf(card), 'the card stands where he left it').toEqual(was)
  await shot(page, '390-top-3-back')
  expect(errors).toEqual([])
})

/** A long chat: LONG turns of nine rows each, an older one of them asked for. Its read of the whole history is held back. */
const LONG = 60
const OLDER = 32
/** A chat left alone never draws this one: only a press for it does. */
const OLDEST = 2
const longId = (n: number) => `th-0000000db${String(n).padStart(3, '0')}`
const longAsk = (n: number) => `What is next for garden bed ${n} this week?`
const longAgo = (n: number) => 3_000 - n * 40
const longAnswer = (n: number) => `Bed ${n} gets an hour on Friday. ${'It needs a dry day and two pairs of hands. '.repeat(30)}`
const longFiled = (n: number) => new Date(Date.parse(at(longAgo(n) - 30)) + 1_300).toISOString()
const longEnd = (n: number) => `<walnut-card thread="${longId(n)}" state="answered" latest="Friday"/>`
const LONG_TURNS = Array.from({ length: LONG }, (_, n) => n)
const LONG_ROWS = LONG_TURNS.flatMap((n) => [
  { role: 'user', msgId: `lg-u${n}`, timestamp: at(longAgo(n)), text: longAsk(n) },
  ...Array.from({ length: 8 }, (_, k) => ({ role: 'assistant', msgId: `lg-f${n}-${k}`, timestamp: at(longAgo(n) - 1 - k), text: `Step ${k} for bed ${n}. ${'The soil was turned and watered. '.repeat(8)}` })),
  { role: 'assistant', msgId: `lg-a${n}`, timestamp: at(longAgo(n) - 30), text: longAnswer(n), hidden: `${cardOpenLine(longId(n))}\n${longEnd(n)}`, wrote: [{ id: longId(n), title: `Bed ${n}`, turnAt: longFiled(n) }] },
])
const LONG_RAW = LONG_ROWS.map((r) => ('hidden' in r ? { ...r, rawText: [cardOpenLine(r.wrote![0]!.id), r.text, r.hidden!.split('\n')[1]].join('\n') } : r))
let longTask = ''

test.beforeAll(async ({ request }) => {
  longTask = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden year ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(longTask)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  writeLeadThreads(walnutHome, longTask, LONG_TURNS.map((n) => ({
    id: longId(n), title: `Bed ${n}`, titled: true, state: 'answered', createdAt: at(longAgo(n)), updatedAt: longFiled(n),
    messages: [{ id: `tm-0000000db${String(n).padStart(3, '0')}`, at: at(longAgo(n)), text: longAsk(n), via: 'chat', sid: MOCK_SESSION_ID, answer: { at: longFiled(n), text: longAnswer(n), part: true, sid: MOCK_SESSION_ID } }],
    turnWrites: [{ sid: MOCK_SESSION_ID, at: longFiled(n), row: `lg-a${n}` }],
  })))
})

/**
 * What the server gives of the long chat once the page is loaded anew. `tail`: only its last rows to a read that asks for a
 * tail, as it does of a chat this long, so "Load earlier turns" stands above; `older`: what a read of the whole answers then;
 * `without`: a row it holds nowhere.
 */
interface Served { tail?: number; older?: 'fails'; without?: string; /** The host is away: what is served is the last copy read. */ stale?: true; /** Every row read anew, under an id of its own. */ anew?: true }
/** The page loaded anew on the long chat, drawn from what it kept (`cold`: it kept nothing), its read of the history held until `land`. */
async function openLong(page: Page, request: APIRequestContext, mode: Mode, width: number, cold = false, served: Served = {}, n = OLDER) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await send(request, 'patch', `/api/tasks/${longTask}`, { threads_on: true, threads_only: false })
  await pinPageFlags(page, [...FLAGS, 'chat_render_window_bound', 'chat_reader_anchor'], ['top_thread', 'threads_close_motion'])
  await mockSession(page, LONG_ROWS, 'idle', undefined, { taskId: longTask, project: PROJECT })
  let held: Promise<void> | null = null
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const q = new URL(route.request().url()).searchParams
    if (held && (cold || q.get('source') !== 'streams')) await held
    const since = q.get('since')
    if (held && served.anew) {
      const all = (q.get('raw') === '1' ? LONG_RAW : LONG_ROWS).map((row) => ({ ...row, msgId: `${row.msgId}-anew` }))
      await route.fulfill({ json: { messages: all, cursor: all.length, total: all.length, delta: false } }).catch(() => {})
      return
    }
    if (held && since === null && (served.tail || served.without)) {
      const tail = served.tail && (q.has('tail') || q.get('source') === 'streams') ? served.tail : 0
      if (served.tail && !tail && served.older === 'fails') { await route.fulfill({ status: 500, json: { error: 'the garden shed is shut' } }).catch(() => {}); return }
      const all = (q.get('raw') === '1' ? LONG_RAW : LONG_ROWS).filter((row) => row.msgId !== served.without)
      await route.fulfill({ json: { messages: tail ? all.slice(-tail) : all, cursor: all.length, total: all.length, delta: false, ...(served.stale ? { stale: true, staleReason: 'host away' } : {}) } }).catch(() => {})
      return
    }
    const messages = since !== null ? LONG_ROWS.slice(Number(since)) : q.get('raw') === '1' ? LONG_RAW : q.get('source') === 'streams' ? LONG_ROWS.slice(-400) : LONG_ROWS
    // The page may be gone by the time a held read is let go.
    await route.fulfill({ json: { messages, cursor: LONG_ROWS.length, total: LONG_ROWS.length, delta: since !== null } }).catch(() => {})
  })
  const chat = await open(page)
  await waitForWs(page)
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(chat).toContainText(longAsk(LONG - 1), { timeout: 60_000 })
  await pickCards(page, panel)
  if (mode === 'only') await send(request, 'patch', `/api/tasks/${longTask}`, { threads_only: true })
  await page.setViewportSize({ width, height: 900 })
  // Told to the title, not aimed at: the card is taller than a phone, and the chat follows its end, so it takes back the
  // scroll Playwright makes to reach a title above the view.
  if (mode === 'beside') await chat.locator(`[data-testid="chat-thread-card"][data-thread-id="${longId(LONG - 1)}"]`).getByTestId('chat-thread-card-title').dispatchEvent('click')
  const list = panel.locator(VIEW[mode].list)
  await expect(list).toBeVisible()
  let land = () => {}
  held = new Promise<void>((done) => { land = done })
  if (cold) await page.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('no storage', 'UnknownError') } })
  await page.reload()
  const card = list.locator(`[data-testid="org-thread"][data-thread-id="${longId(n)}"]:not([data-copy])`)
  const bubble = card.getByTestId('org-thread-bubble').first()
  await expect(bubble).toBeVisible({ timeout: 60_000 })
  if (!cold) await expect(chat.locator('[data-message-id]').first(), 'the rows it kept').toBeAttached({ timeout: 60_000 })
  await watchMarks(chat)
  await bubble.scrollIntoViewIfNeeded()
  return { panel, chat, list, card, bubble, errors, land: () => land() }
}

for (const width of [1568, 390]) {
  for (const mode of ['beside', 'only'] as const) {
    const name = `${width}-long-${mode}`
    test(`${width} wide, ${mode === 'only' ? 'Threads only' : 'Threads of a chat'}, a long chat still loading: the first press shows the older message, and the history landing after it moves nothing`, async ({ page, request }) => {
      const { chat, bubble, land, errors } = await openLong(page, request, mode, width)
      await bubble.click({ position: { x: 14, y: 14 } })
      const mine = chat.locator(`[data-message-id="lg-u${OLDER}"]`).first()
      await expectMarked(page, `lg-u${OLDER}`)
      await expect(mine, 'and the chat goes there').toBeInViewport({ ratio: 0.9 })
      await atRest(chat)
      await expect(mine, 'and stays there while the chat still loads').toBeInViewport({ ratio: 0.9 })
      if (width === 1568) await expect(bubble, 'beside it, the card he pressed is still in his view').toBeInViewport()
      await shot(page, `${name}-1-landed`)
      const was = await topOf(chat, `lg-u${OLDER}`)
      land()
      await atRest(chat)
      expect(Math.abs((await topOf(chat, `lg-u${OLDER}`)) - was), 'the history that lands moves nothing').toBeLessThanOrEqual(2)
      await shot(page, `${name}-2-loaded`)
      expect(errors).toEqual([])
    })
  }
}

for (const width of [1568, 390]) {
  for (const mode of ['beside', 'only'] as const) {
    test(`${width} wide, ${mode === 'only' ? 'Threads only' : 'Threads of a chat'}, a page that draws late: the first press shows the older message`, async ({ page, request }) => {
      const late = await drawsLate(page)
      const { chat, bubble, land, errors } = await openLong(page, request, mode, width, false, {}, OLDEST)
      await expect(chat.locator(`[data-message-id="lg-u${OLDEST}"]`), 'not drawn').toHaveCount(0)
      await late.press()
      await bubble.click({ position: { x: 14, y: 14 } })
      land()
      await expectMarked(page, `lg-u${OLDEST}`)
      await atRest(chat)
      await expect(chat.locator(`[data-message-id="lg-u${OLDEST}"]`).first(), 'and the chat stands there').toBeInViewport({ ratio: 0.9 })
      await expect(page.locator('.thread-toast')).toHaveCount(0)
      expect(errors).toEqual([])
    })
  }
}

test('a page that draws late, and the rows are read anew under other ids meanwhile: the press goes to his message all the same', async ({ page, request }) => {
  const late = await drawsLate(page)
  const { chat, bubble, land, errors } = await openLong(page, request, 'only', 1568, false, { anew: true }, OLDEST)
  await late.press()
  await bubble.click({ position: { x: 14, y: 14 } })
  land()
  const mine = chat.locator(`[data-message-id="lg-u${OLDEST}-anew"]`).first()
  await expect.poll(async () => (await marks(page)).at(-1), { timeout: 15_000 }).toMatch(new RegExp(`^lg-u${OLDEST}(-anew)?$`))
  await atRest(chat)
  await expect(mine).toBeInViewport({ ratio: 0.9 })
  expect(errors).toEqual([])
})

test('a page that draws late: a row of "my messages" is gone to', async ({ page, request }) => {
  const late = await drawsLate(page)
  const { chat, land } = await openLong(page, request, 'beside', 1568, false, {}, OLDEST)
  land()
  await atRest(chat)
  await late.press()
  // What a press in that list asks of the chat (utils/chat-row-jump.ts showChatRow).
  await chat.evaluate((el, messageIndex) => el.dispatchEvent(new CustomEvent('expand-to-message', { detail: { messageIndex } })), LONG_ROWS.findIndex((r) => r.msgId === `lg-u${OLDEST}`))
  await expectMarked(page, `lg-u${OLDEST}`)
  await atRest(chat)
  await expect(chat.locator(`[data-message-id="lg-u${OLDEST}"]`).first()).toBeInViewport({ ratio: 0.9 })
})

test('1568 wide, Threads only, a long chat still loading: his own scroll on the way to the message is the last word', async ({ page, request }) => {
  const { chat, bubble, land, errors } = await openLong(page, request, 'only', 1568)
  await bubble.click({ position: { x: 14, y: 14 } })
  // The mark comes as the chat starts on its way.
  await expectMarked(page, `lg-u${OLDER}`)
  await chat.hover()
  // Back down: the message is above, near the first row this chat holds. Asked of the message, not of how far the box went: the
  // chat goes up for thousands of px between a read of its place and the wheel (3 of 6 runs said the wheel moved nothing).
  await wheelLanded(page, chat, 900, { step: 900, timeoutMs: 2_000 })
  await atRest(chat)
  await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`).first(), 'his wheel took him past it').not.toBeInViewport()
  const reads = await readingAt(chat)
  expect(reads).not.toBeNull()
  land()
  await atRest(chat)
  expect(await readingAt(chat), 'the chat stays where he took it').toBe(reads)
  await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`).first(), 'and is not brought to the message after all').not.toBeInViewport()
  expect(errors).toEqual([])
})

for (const width of [1568, 390]) {
  // Beside the chat the list shows the card; on a phone the chat covers the list, and the card above it is the one he sees.
  const beside = width === 1568
  test(`${width} wide, Threads only, a card stands above a chat alone: a card's title in the chat shows that card once`, async ({ page, request }) => {
    const { panel, chat, list, card, bubble, errors } = await openThreads(page, request, 'only', width, true)
    await bubble.scrollIntoViewIfNeeded()
    await bubble.click({ position: { x: 14, y: 14 } })
    await expectLanded(page, chat)
    const other = TURNS.length - 1
    const wanted = list.locator(`[data-testid="org-thread"][data-thread-id="${idOf(beside ? other : MINE)}"]:not([data-copy])`)
    const title = chat.locator(`[data-testid="chat-thread-card"][data-thread-id="${idOf(beside ? other : MINE)}"]`).getByTestId('chat-thread-card-title')
    await title.click()
    await framesDrawn(page, 30)
    await shot(page, `${width}-title-once`)
    // Of the whole page: the card over the chat is drawn in a layer of its own.
    const drawn = page.locator(`[data-testid="org-thread"][data-thread-id="${idOf(beside ? other : MINE)}"]:not([data-copy]):visible`)
    await expect(drawn, 'one card of it on the screen').toHaveCount(1)
    if (beside) {
      await expect(wanted, 'the one in the list').toBeInViewport()
      await expect(list.locator('.is-focused'), 'marked').toHaveCount(1)
      await expect(panel.getByTestId('session-top'), 'nothing stands above the chat').toHaveCount(0)
      await expect(chat, 'the chat is still there').toBeVisible()
    } else {
      await expect(card, 'the list is behind the chat').toBeHidden()
      await expect(panel.getByTestId('session-top'), 'as before: it opens above the chat').toBeVisible()
    }
    expect(errors).toEqual([])
  })
}

test('a chat with none of its rows yet: the first press waits for them and goes to the message', async ({ page, request }) => {
  const { chat, bubble, land, errors } = await openLong(page, request, 'beside', 1568, true)
  await expect(chat.locator('[data-message-id]')).toHaveCount(0)
  await bubble.click({ position: { x: 14, y: 14 } })
  await expect(page.getByText("Couldn't find this message in the chat.")).toHaveCount(0)
  land()
  await expectMarked(page, `lg-u${OLDER}`)
  await atRest(chat)
  await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`).first()).toBeInViewport({ ratio: 0.9 })
  expect(errors).toEqual([])
})

const NOT_FOUND = "Couldn't find this message in the chat."
const NOT_LOADED = "Couldn't load the earlier part of the chat to find this message."
/** Older than the rows the first read brings: his message is not among them. */
const TAIL = 200

for (const loaded of [false, true]) {
  test(`his message is older than the rows the chat holds, pressed ${loaded ? 'with "Load earlier turns" above them' : 'before it has any'}: they are loaded, and the chat goes to it`, async ({ page, request }) => {
    const { chat, bubble, land, errors } = await openLong(page, request, 'beside', 1568, true, { tail: TAIL })
    if (loaded) {
      land()
      await expect(chat.getByRole('button', { name: 'Load earlier turns' })).toBeAttached({ timeout: 30_000 })
      await atRest(chat)
      await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`)).toHaveCount(0)
    }
    await bubble.click({ position: { x: 14, y: 14 } })
    if (!loaded) land()
    await expectMarked(page, `lg-u${OLDER}`)
    await atRest(chat)
    await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`).first()).toBeInViewport({ ratio: 0.9 })
    await expect(page.getByText(NOT_FOUND)).toHaveCount(0)
    await shot(page, `older-${loaded ? 'loaded' : 'cold'}`)
    expect(errors).toEqual([])
  })
}

for (const [name, served, words] of [
  ['the older rows cannot be loaded', { tail: TAIL, older: 'fails' }, NOT_LOADED],
  ['the host is away, and the copy shown lacks his message', { without: `lg-u${OLDER}`, stale: true }, NOT_LOADED],
  ['no row of the whole history is his message', { without: `lg-u${OLDER}` }, NOT_FOUND],
] as const) {
  test(`${name}: he is told that, and the chat stays at its end`, async ({ page, request }) => {
    const { chat, bubble, land } = await openLong(page, request, 'beside', 1568, true, served)
    await bubble.click({ position: { x: 14, y: 14 } })
    land()
    await expect(page.getByText(words)).toBeVisible({ timeout: 15_000 })
    await atRest(chat)
    expect(await marks(page)).toEqual([])
    expect(await fromEnd(chat)).toBeLessThanOrEqual(4)
  })
}

for (const [mode, width] of [['beside', 1568], ['only', 390]] as const) {
  test(`${width} wide: a key he makes while the page is still busy with his press ends the jump`, async ({ page, request }) => {
    const { chat, bubble, land } = await openLong(page, request, mode, width)
    land()
    if (mode === 'beside') await atRest(chat)
    const from = await chat.evaluate((el) => el.scrollTop)
    await page.evaluate(() => window.addEventListener('click', () => {
      console.log('[pw] busy with the press')
      const since = performance.now()
      while (performance.now() - since < 1_200);
    }, { capture: true, once: true }))
    const busy = page.waitForEvent('console', { predicate: (m) => m.text() === '[pw] busy with the press' })
    const pressed = bubble.click({ position: { x: 14, y: 14 }, noWaitAfter: true })
    await busy
    await page.keyboard.press('x')
    await pressed
    await expect(chat).toBeVisible()
    await atRest(chat)
    expect(await marks(page), 'it went to no message').toEqual([])
    if (mode === 'beside') expect(Math.abs((await chat.evaluate((el) => el.scrollTop)) - from), 'the chat moved after his key').toBeLessThanOrEqual(2)
    else await expect(chat.locator(`[data-message-id="lg-u${OLDER}"]`).first()).not.toBeInViewport()
  })
}

test('a key he types while the chat is on its way to a message stops it there', async ({ page, request, browserName }) => {
  const { panel, chat, bubble, land } = await openLong(page, request, 'beside', 1568)
  land()
  await atRest(chat)
  const composer = panel.locator('.session-panel-input').locator('textarea, [contenteditable="true"]').first()
  await composer.evaluate((el, id) => {
    const box = el.closest('.session-panel')!.querySelector('.session-history')!
    const w = window as unknown as { __key: { top: number; left: number } | null }
    w.__key = null
    // Typing, no key that scrolls: his box has the focus once the chat is on its way.
    box.addEventListener('scroll', () => (el as HTMLElement).focus({ preventScroll: true }), { once: true })
    document.addEventListener('keydown', () => { w.__key ??= { top: box.scrollTop, left: Math.abs(box.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect().top) } }, true)
  }, `lg-u${OLDER}`)
  await bubble.click({ position: { x: 14, y: 14 } })
  await expect(composer).toBeFocused()
  await page.keyboard.press('a')
  await atRest(chat)
  const key = (await page.evaluate(() => (window as unknown as { __key: { top: number; left: number } | null }).__key))!
  // An engine that draws a frame in half a second may be there before the key.
  if (browserName === 'chromium') expect(key.left, 'the message was still far').toBeGreaterThan(1_000)
  expect(Math.abs((await chat.evaluate((el) => el.scrollTop)) - key.top), 'the chat moved after his key').toBeLessThanOrEqual(2)
})

/** A chat of 460 rows whose first ones are not loaded (session-outline-window.spec.ts), two of its replies pinned: one of those, and a passage of a loaded one. */
const PINNED = 'pw-outline-window-session'
const replyId = (n: number) => `0199bd03-0000-4aaa-8bbb-${String(n - 1).padStart(12, '0')}`
async function openPinned(page: Page, request: APIRequestContext, first = 3) {
  const pin = (n: number, ago: number, quote?: string) => ({ msgId: replyId(n), role: 'assistant', label: `outline filler reply ${n}`, timestamp: new Date(START - ago).toISOString(), pinnedAt: new Date(START - 5_000).toISOString(), ...(quote ? { quote: { exact: quote } } : {}) })
  expect((await request.patch(`/api/sessions/${PINNED}`, { data: { pinned_messages: [pin(first, 2 * 86_400_000), pin(150, 20_000, 'reply 150')] } })).ok()).toBe(true)
  let held: Promise<void> | null = null, asked = 0, answered = 0
  let open = () => {}
  await page.route(`**/api/sessions/${PINNED}/history**`, async (route) => {
    if (!held) return route.fallback()
    asked++
    await held
    await route.fulfill({ response: await route.fetch() }).catch(() => {})
    answered++
  })
  await page.goto('/')
  const panel = page.locator(`.session-panel[data-session-id="${PINNED}"]`)
  await (await taskRowFromSearch(page, PINNED, 'pw-task-outline-window')).locator('.todo-item-title').click()
  const chat = panel.locator('.session-history')
  await expect(chat).toContainText('outline filler reply 230', { timeout: 30_000 })
  await atRest(chat)
  const toc = panel.locator('.session-toc')
  const press = async (n: number) => { await openOutline(toc); await toc.locator('.session-toc-row').nth(n).click() }
  return {
    chat, first: () => press(0), passage: panel.locator(`[data-message-id="${replyId(150)}"]`), loaded: () => press(1),
    back: async () => { await openOutline(toc); await page.getByText('Back to where I was').first().click(); await atRest(chat) },
    /** From now on its history is held back until `land`; `waits`: one read of it was asked for. */
    hold: () => { held = new Promise<void>((done) => { open = done }) },
    waits: () => expect.poll(() => asked).toBeGreaterThan(0),
    /** The pin whose message is not loaded: `land` lets its history in. */
    unloaded: async () => {
      held = new Promise<void>((done) => { open = done })
      await press(0)
      await expect.poll(() => asked).toBeGreaterThan(0)
      await expect(panel.locator(`[data-message-id="${replyId(3)}"]`)).toHaveCount(0)
    },
    land: async () => { open(); await expect.poll(() => answered).toBeGreaterThan(0); await atRest(chat) },
  }
}

test('a pin still to load: he scrolls meanwhile, and its history takes him nowhere', async ({ page, request }) => {
  const { chat, unloaded, land } = await openPinned(page, request)
  await unloaded()
  const box = (await chat.boundingBox())!
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
  expect(await wheelLanded(page, chat, -700, { step: 900 })).toBe('moved')
  await atRest(chat)
  const reads = await readingAt(chat)
  await land()
  expect(await readingAt(chat), 'the chat stays where he took it').toBe(reads)
})

test('a pin still to load: he presses another meanwhile, which is the last word', async ({ page, request }) => {
  const { passage, chat, unloaded, loaded, land } = await openPinned(page, request)
  await unloaded()
  await loaded()
  await expect(passage).toBeInViewport({ timeout: 15_000 })
  await atRest(chat)
  await land()
  await expect(passage).toBeInViewport()
})

for (const end of [true, false]) {
  test(`Back from a jump: ${end ? 'the end of the chat, which he was at' : 'the line he was reading, where it stood'}`, async ({ page, request }) => {
    const { passage, chat, loaded, back } = await openPinned(page, request)
    if (!end) {
      const box = (await chat.boundingBox())!
      await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
      expect(await wheelLanded(page, chat, -900, { step: 900 })).toBe('moved')
      await atRest(chat)
    }
    const reads = (await readingAt(chat))!
    const stood = await topOf(chat, reads)
    await loaded()
    await expect(passage).toBeInViewport({ timeout: 15_000 })
    await atRest(chat)
    await back()
    expect(await readingAt(chat)).toBe(reads)
    expect(Math.abs((await topOf(chat, reads)) - stood), 'where it stood on the screen').toBeLessThanOrEqual(2)
    if (end) expect(await fromEnd(chat)).toBeLessThanOrEqual(4)
  })
}

test('the find bar waits for an old turn to load, and he presses a pin: the pin is the last word, and the bar waits no more', async ({ page, request }) => {
  const { passage, chat, hold, waits, loaded, land } = await openPinned(page, request)
  hold()
  await chat.click({ position: { x: 5, y: 200 } })
  await findChord(page)
  await page.locator('.page-find input').fill('outline filler reply 3')
  const note = page.locator('.page-find .page-find-note')
  await expect(page.locator('.page-find .fv-search-count')).toHaveText(/\d+ (of|\/) ?\d+|\d+/, { timeout: 15_000 })
  await page.keyboard.press('Enter')
  await waits()
  await expect(note).toContainText('Showing that turn')
  await loaded()
  await expect(passage).toBeInViewport({ timeout: 15_000 })
  await expect(page.getByText('Showing that turn')).toHaveCount(0)
  await atRest(chat)
  await land()
  await expect(passage).toBeInViewport()
  await expect(page.getByText('no longer in the transcript')).toHaveCount(0)
})

test('a jump to a passage cut short on its way is finished', async ({ page, request }) => {
  const { passage, chat, loaded } = await openPinned(page, request)
  // A pass that holds his place writes the box's offset, which stops a smooth scroll.
  await chat.evaluate((el) => {
    let n = 0
    const cut = () => { if (++n < 2) return; el.removeEventListener('scroll', cut); el.scrollTop += 1 }
    el.addEventListener('scroll', cut)
  })
  await loaded()
  await atRest(chat)
  await expect(passage).toBeInViewport({ ratio: 0.9 })
})

test('a page that draws late: a pin is gone to, and Back is where he was', async ({ page, request }) => {
  const late = await drawsLate(page)
  const { passage, chat, loaded, back } = await openPinned(page, request)
  const reads = (await readingAt(chat))!
  await late.press()
  await loaded()
  await expect(passage).toBeInViewport({ timeout: 15_000 })
  await atRest(chat)
  await back()
  await expect.poll(() => readingAt(chat), { timeout: 15_000 }).toBe(reads)
  await expect(page.locator('.thread-toast')).toHaveCount(0)
})

test('a pin whose message the chat holds no more: he is told that, and the chat stays where it is', async ({ page, request }) => {
  const { chat, first } = await openPinned(page, request, 999_999)
  const reads = await readingAt(chat)
  await first()
  await expect(page.getByText(NOT_FOUND)).toBeVisible({ timeout: 15_000 })
  await atRest(chat)
  expect(await readingAt(chat)).toBe(reads)
})
