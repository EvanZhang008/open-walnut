/**
 * The card the one row above a chat floats (cards mode, top-thread-row.spec.ts) shows what he decides
 * first (2026-12-23, his own data at 1440 x 900: it opened on his old messages, the question and its
 * choices past its end). A decision over four long unread answers: opened, paged to and at a phone's
 * width, its question and first choice are in sight; the old talk is a scroll up, and stays where he
 * scrolled. Show all opens the same card in the Threads view: it starts at the question there too, its name
 * pinned over it (2026-12-23), and stays where he scrolls. Invented harbour data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { afterRest } from './thread-close-motion-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { answerTaskList } from './task-list-stub'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Top float ${STAMP}`
const SHOTS = process.env.TOP_FLOAT_SHOTS
const made: string[] = []
const lead = { task: '' }
const FLAGS = ['top_thread', 'threads_ref_cards', 'threads_chat_cards', 'threads_one_card', 'threads_modes', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'chat_glass_edges']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const LETTER = 'th-00000000fc01'
const PLAIN = 'th-00000000fc02'
const ASK = 'TF2_ASK May I send this letter to all 38 guests of the north pier today?'
const ASK2 = 'TF2_ASK2 What do we call the new pier?'
const WHY = 'The power is off on Thursday from nine to noon, so the shore supply stops and the guests with fridges need to know a day ahead. '
const ROWS: Array<Record<string, unknown>> = Array.from({ length: 12 }, (_v, n) => ({
  role: n % 2 === 0 ? 'user' : 'assistant', msgId: `tq-${n}`, timestamp: at(90 - n),
  text: n % 2 === 0 ? `TF2_ROW ${n}: how does the pier stand?` : `The tide is out at ${n}; the boats lie still. TF2_LAST`,
}))
const CARD_WORDS = 'TF2_CARD The pier has no name on the map yet.'
const CARD_END = `<walnut-card thread="${PLAIN}" state="needs" ask="${ASK2}" latest="No name yet"/>`
// The last reply is the second thread's card, so the chat holds an asking card with an answer field of its own.
ROWS.push({
  role: 'assistant', msgId: 'tq-card', timestamp: at(6), text: CARD_WORDS,
  hidden: `${cardOpenLine(PLAIN)}\n${CARD_END}`, wrote: [{ id: PLAIN, title: 'A name' }],
})

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Harbour ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const old = (id: string, k: number) => ({ id: `tm-${id.slice(3, -2)}${k}a`, at: at(200 - k), text: `Older question ${k} about the pier?`, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(150), answer: { text: `Older answer ${k}. ${WHY}`, at: at(199 - k), sid: MOCK_SESSION_ID } })
  const threads = [
    {
      id: LETTER, title: `Letter to the north pier ${STAMP}`, titled: true, state: 'needs', ask: ASK, askId: 'ak-00000000fc01', latest: 'The letter is ready; 38 guests', reply: WHY.repeat(9), replyAt: at(4),
      createdAt: at(210), updatedAt: at(4), needsAt: at(4),
      options: ['Send it to all 38 now', 'Only the 12 with a boat that day', 'Change a sentence first', 'Tomorrow at nine', 'Do not send it'].map((label, k) => ({ id: `o-${k}`, label, detail: `Option ${k + 1} of five`, ...(k === 0 ? { recommended: true } : {}) })),
      messages: [1, 2, 3, 4].map((k) => { const { readAt: _read, ...unread } = old(LETTER, k); return { ...unread, answer: { ...unread.answer, text: `Older answer ${k}. ${WHY.repeat(4)}` } } }),
    },
    {
      id: PLAIN, title: `A name ${STAMP}`, titled: true, state: 'needs', ask: ASK2, askId: 'ak-00000000fc02', reply: WHY.repeat(3), replyAt: at(6), createdAt: at(210), updatedAt: at(6), needsAt: at(6),
      messages: [old(PLAIN, 5)],
    },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
})

test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id) })

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

for (const [width, height] of [[1440, 900], [1280, 700], [390, 844]] as const) {
  test(`${width} x ${height}: the floating card opens at its question and choices, also when he pages to it`, async ({ page, request }) => {
    await pinPageFlags(page, dailyPageFlags(FLAGS))
    await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
      const messages = ROWS.map((r) => (r.msgId === 'tq-card' ? { ...r, rawText: [cardOpenLine(PLAIN), CARD_WORDS, CARD_END].join('\n') } : r))
      await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
    })
    // The lead's task holds the mocked session, so the card in the chat has a field to answer in.
    const tasks = ((await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }).tasks
    await answerTaskList(page, () => tasks.map((t) => (t.id === lead.task ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('TF2_LAST', { timeout: 60_000 })
    const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
    await pickCards(page, panel)
    // A card in the chat that asks has an answer field too, drawn before the composer: it is not where the float ends.
    await expect(hist.locator('.chat-input-row')).not.toHaveCount(0)
    await page.setViewportSize({ width, height })
    const top = panel.getByTestId('top-thread')
    await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
    if ((await top.getAttribute('data-thread-id')) !== LETTER) await top.getByTestId('top-thread-prev').click()
    await top.getByTestId('top-thread-row-title').click()
    const float = page.locator('.top-row-float')
    const question = float.getByTestId('org-thread-decision-question'), choice = float.getByTestId('org-answer-option').first()
    // What he sees there is the thing itself, not the card's pinned head or its last rows over it.
    const onTop = (l: Locator) => expect.poll(() => l.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [r.top + 3, r.top + r.height / 2, r.bottom - 3].map((y) => el.contains(document.elementFromPoint(r.left + 12, y)))
    })).toEqual([true, true, true])
    const asked = async (words: string) => {
      await expect(question).toContainText(words)
      await expect(question).toBeInViewport({ ratio: 1 })
      const [q, f] = [(await question.boundingBox())!, (await float.boundingBox())!]
      expect(q.y).toBeGreaterThanOrEqual(f.y - 1)
      expect(q.y + q.height).toBeLessThanOrEqual(f.y + f.height + 1)
      await onTop(question)
    }
    await asked(ASK)
    await shot(page, `${width}-open`)
    // The card says its title, so the row over it does not; it takes at most half of what he sees of the chat (actions/top-half.ts).
    await expect(top.locator('.top-row-title-words')).toBeHidden()
    await expect(top.getByTestId('top-thread-row-title')).toHaveAttribute('aria-label', /Letter to the north pier/)
    const end = await float.evaluate((el) => el.getBoundingClientRect().bottom)
    const composer = (await panel.locator('.session-panel-input').boundingBox())!, from = await panel.evaluate((el) => Math.max(el.querySelector('[data-testid="session-top"]')!.parentElement!.getBoundingClientRect().top, el.querySelector(':scope > .session-panel-header')?.getBoundingClientRect().bottom ?? 0))
    expect((await float.boundingBox())!.height).toBeLessThanOrEqual((composer.y - from) / 2 + 1)
    // His own answer, the last of the choices, is in sight without a scroll, under none of the card's last row.
    await onTop(float.locator('textarea').last())
    // There is old talk over it: without the landing this says nothing.
    expect(await float.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
    await onTop(choice)
    // Its choices scroll by themselves under its words, down to the last one, and his field stands still.
    const options = float.locator('.org-answer-options').first(), fieldAt = (await float.locator('textarea').last().boundingBox())!.y
    await options.hover()
    await page.mouse.wheel(0, await options.evaluate((el) => el.scrollHeight - el.clientHeight))
    await onTop(float.getByTestId('org-answer-option').last())
    expect((await float.locator('textarea').last().boundingBox())!.y).toBe(fieldAt)
    // It starts right under the card's name: no cut end of the message before it.
    const startsAtHead = () => expect.poll(() => float.evaluate((el) => {
      const head = el.querySelector('.org-thread-head')!.getBoundingClientRect(), decision = el.querySelector('.org-thread-box[data-kind="decision"]:not(.is-request)')!, box = decision.getBoundingClientRect()
      // Its own Request, a box around it, is no message before it.
      const over = [...el.querySelectorAll('.org-thread-box:not([data-kind="decision"])')].filter((b) => !b.contains(decision)).map((b) => b.getBoundingClientRect()).filter((b) => b.bottom > head.bottom + 1 && b.top < box.top)
      return { cut: over.length, gap: box.top - head.bottom < 16 }
    })).toEqual({ cut: 0, gap: true })
    await startsAtHead()
    // The keys start at what he decides: the first Tabs move nothing (2026-12-30: the second took the card to its top).
    const stood = await float.evaluate((el) => el.scrollTop)
    for (const press of ['Tab', 'Tab', 'Shift+Tab']) {
      await page.keyboard.press(press)
      await expect(float.locator('.org-thread-box[data-kind="decision"] :focus'), press).toHaveCount(1)
      expect(Math.abs(await float.evaluate((el) => el.scrollTop) - stood), press).toBeLessThanOrEqual(1)
    }
    // The chat's composer says whose it is while the card's own field is there, and steps back.
    if (width > 390) {
      await expect(panel.locator('.session-panel-input textarea').first()).toHaveAttribute('placeholder', 'Message the chat')
      // What is in it is faded, its ground is solid: no words of the chat show through (2026-12-23).
      const ground = await panel.locator('.session-panel-input').evaluate((el) => ({ own: getComputedStyle(el).opacity, inside: Number(getComputedStyle(el.querySelector('.chat-input-container')!).opacity), color: getComputedStyle(el).backgroundColor }))
      expect(ground.inside).toBeLessThan(0.7)
      expect(ground.own).toBe('1')
      expect(ground.color, 'no see-through colour').toMatch(/^rgb\(/)
    }
    await top.getByTestId('top-thread-next').click()
    await asked(ASK2)
    // A short card is as tall as its place too, its keys at the bottom: the chat never shows cut under it.
    await expect.poll(() => float.evaluate((el) => el.getBoundingClientRect().bottom)).toBeCloseTo(end, 0)
    // Whole in its place or not, his field is in sight, and what stands over the decision is whole or gone: the old question he has read is
    // one line, so the card may fit and start at its own top (2026-12-30), and no message ends cut under its name.
    await onTop(float.locator('textarea').last())
    await expect.poll(() => float.evaluate((el) => {
      const name = el.querySelector('.org-thread-head')!.getBoundingClientRect().bottom
      return [...el.querySelectorAll('.org-thread-box, .org-thread-folded')].filter((b) => !b.querySelector('.org-thread-box')).map((b) => b.getBoundingClientRect()).filter((b) => b.height > 0 && b.top < name - 1 && b.bottom > name + 1).length
    })).toBe(0)
    expect(await float.evaluate((el) => el.getBoundingClientRect().bottom - el.querySelector('.org-thread')!.getBoundingClientRect().bottom)).toBeLessThan(12)
    await shot(page, `${width}-short`)
    await top.getByTestId('top-thread-prev').click()
    await asked(ASK)
    // He scrolls to the old talk: it stays there.
    await float.hover()
    await page.mouse.wheel(0, -5_000)
    await expect.poll(() => float.evaluate((el) => el.scrollTop)).toBe(0)
    await page.setViewportSize({ width, height: height - 20 })
    await expect.poll(() => float.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(1)
    await page.setViewportSize({ width, height })
    const column = (await panel.boundingBox())!
    await top.getByTestId('top-thread-whole').click()
    const card = page.locator(`[data-testid="org-thread"][data-thread-id="${LETTER}"]:not([data-copy])`).locator('visible=true')
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    const q = card.getByTestId('org-thread-decision-question')
    await expect(q).toBeInViewport({ ratio: 1, timeout: 15_000 })
    await onTop(q)
    if (width > 390) await onTop(card.getByTestId('org-answer-option').first())
    await onTop(card.getByTestId('org-thread-title').first())
    await afterRest(page, 60)
    await onTop(q)
    await shot(page, `${width}-show-all`)
    // He scrolls to the old talk: it stays there.
    const y = async () => (await q.boundingBox())!.y, landed = await y()
    await q.hover()
    await page.mouse.wheel(0, -300)
    await expect.poll(y).toBeGreaterThan(landed + 200)
    const his = await y()
    await afterRest(page, 60)
    expect(Math.abs(await y() - his)).toBeLessThanOrEqual(1)
    // Show all, then Close: his column again, as it was.
    if (width === 390) return
    const pane = panel.getByTestId('session-threads-pane')
    await expect(pane).toBeVisible()
    await pane.getByRole('button', { name: /^Close/ }).first().click()
    await expect(pane).toHaveCount(0)
    await expect.poll(async () => { const b = (await panel.boundingBox())!; return [b.x, b.width].map(Math.round) }).toEqual([column.x, column.width].map(Math.round))
  })
}
