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
  return { panel, chat, list, card, errors, bubble: card.getByTestId('org-thread-bubble').first() }
}

/** The message he asked for is what the chat shows, marked, and the list is out of the way or beside it. */
async function expectLanded(page: Page, chat: Locator): Promise<void> {
  const lit = chat.locator('.user-messages-highlight')
  await expect(lit, 'his message is marked in the chat').toHaveCount(1)
  await expect(lit).toContainText(askOf(MINE).slice(0, 30))
  await expect(lit, 'and in view').toBeInViewport({ ratio: 0.9 })
  await expect(lit, 'the mark goes after a moment').toHaveCount(0, { timeout: 5_000 })
  await framesDrawn(page, 30)
  await expect(chat.locator(`[data-message-id="jg-u${MINE}"]`).first(), 'and it stays in view').toBeInViewport({ ratio: 0.9 })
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
      await expect(chat.locator('.user-messages-highlight')).toHaveCount(0)

      // 1. His words, and back by the page's own key.
      await expect(bubble, 'his words are a key').toHaveAttribute('role', 'button')
      await bubble.click({ position: { x: 14, y: 14 } })
      await framesDrawn(page, 30)
      await shot(page, `${name}-2-after-press`)
      await expectLanded(page, chat)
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
