/**
 * The lighter thread card in the chat (threads_light_card), on a desk and on a phone.
 *
 *  1. One head line: the thread's name, its Request, and on an older card the way to the newer one; its words; one row with
 *     when, Needs you and the menu at the left, then the reply field, which stands open, and Acknowledge at the right. A decision's options stand straight in the
 *     card. What left the card is in no part of it; Rename is in the menu.
 *  2. Drawn before its thread is read, the card is as tall as after, and nothing in it moves as the thread comes.
 *  3. Acknowledge turns to Undo in its own seat, nothing moves on any frame, and a reload keeps what he did.
 *
 * The chat's rows are mocked over a real lead task; its threads and what is done to them are the real server's. Made-up only.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { MOCK_SESSION_ID, mockSession, open } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light chat card ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_chat_cards: true, threads_light_card: true }
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const GATE = 'Garden gate', LINE = 'New hinges are on', FILM = 'Film on Saturday', ASK = 'The two o\'clock or the seven o\'clock?'
const SAID = ['The hinges are worn, so new ones come on Friday.', 'New hinges are on and the gate closes.'] as const
const SEATS = 'Four seats together at two; at seven only the front row is left.', OPTIONS = ['Two o\'clock', 'Seven o\'clock'] as const
const id = (kind: string, w: Width, n: number) => `${kind}-0f4c${w === 390 ? 2 : 1}000000${n}`
const made: string[] = []
let lead = '', release: RestoreServerFlags | undefined

const threadsOf = (w: Width) => {
  const his = (n: number, min: number, text: string, asks: string, replies: unknown[]) => ({ id: id('tm', w, n), at: at(min), text, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: n, round: 'A', asks, asksAbout: 'Made up.', replies })
  const base = { titled: true, by: 'agent', createdAt: at(60) }
  return [
    { ...base, id: id('th', w, 1), title: `${GATE} ${w}`, latest: LINE, description: 'The cat gets out.', state: 'answered', updatedAt: at(20), messages: [his(1, 40, 'Look at the gate', 'Find why it sticks', SAID.map((text, i) => ({ id: id('rp', w, i), name: `A${i + 1}`, kind: 'answer', from: 'answer', placed: true, text, at: at(30 - i * 10), filedAt: at(30 - i * 10) })))] },
    { ...base, id: id('th', w, 2), title: `${FILM} ${w}`, latest: 'Seats at both', state: 'needs', updatedAt: at(5), ask: ASK, askId: id('ak', w, 1), needsAt: at(5), options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label, ...(i ? {} : { recommended: true }) })),
      messages: [his(2, 8, 'Which film time?', 'Four seats side by side', [{ id: id('rp', w, 5), name: 'A1', kind: 'ask', from: 'ask', placed: true, text: SEATS, ask: ASK, askId: id('ak', w, 1), options: OPTIONS, at: at(5), filedAt: at(5) }])] },
  ]
}
const partsOf = (w: Width) => [[1, 30, SAID[0], ''], [1, 20, SAID[1], ''], [2, 5, SEATS, ` ask="${ASK}" options="${OPTIONS.join('; ')}" kind="user_own" why="only he knows"`]] as const

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Home ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  await firstTurnOver(request, walnutHome, lead)
  writeLeadThreads(walnutHome, lead, WIDTHS.flatMap(threadsOf))
})
test.afterAll(async ({ request }) => { for (const x of [...made].reverse()) await removeTask(request, x).catch(() => {}); await release?.(request) })

async function chat(page: Page, w: Width): Promise<{ cards: Locator; pane: Locator }> {
  const written: Record<string, string> = {}
  const rows = partsOf(w).flatMap(([n, min, text, asks], i) => {
    const thread = id('th', w, n), first = cardOpenLine(thread), end = `<walnut-card thread="${thread}" state="${asks ? 'needs' : 'answered'}"${asks} latest="${LINE}"/>`
    written[`lc${w}-a${i}`] = `${first}\n${text}\n${end}`
    return [{ role: 'user', text: `And now ${i + 1}?`, timestamp: at(min + 2), msgId: `lc${w}-u${i}` }, { role: 'assistant', text, hidden: `${first}\n${end}`, timestamp: at(min), msgId: `lc${w}-a${i}` }]
  })
  await pinPageFlags(page, FLAGS)
  await mockSession(page, rows, 'idle', undefined, { taskId: lead, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(written[r.msgId] ? { rawText: written[r.msgId] } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await open(page), pane = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, pane)
  await page.setViewportSize({ width: w, height: w === 390 ? 844 : 1000 })
  const cards = hist.getByTestId('chat-thread-card')
  await expect(cards).toHaveCount(3, { timeout: 60_000 })
  return { cards, pane }
}
const box = async (l: Locator) => (await l.boundingBox())!
const key = (l: Locator, name: string) => l.getByRole('button', { name, exact: true }).filter({ visible: true })
/** The reply field in the card's last row: a plain box till he uses it. */
const openField = (l: Locator) => l.getByTestId('chat-thread-card-reply')
const shot = async (l: Locator, name: string) => {
  if (!process.env.LOOK_SHOTS) return
  const theme = (to: string | null) => l.page().evaluate((x) => { const root = document.documentElement, was = root.dataset.theme ?? ''; if (x) root.dataset.theme = x; else delete root.dataset.theme; return was }, to)
  await l.screenshot({ path: `${process.env.LOOK_SHOTS}/light-chat-${name}.png`, animations: 'disabled' })
  const was = await theme('dark')
  await l.screenshot({ path: `${process.env.LOOK_SHOTS}/light-chat-${name}-dark.png`, animations: 'disabled' })
  await theme(was || null)
}

/** Where `l` stands under his first message: what comes over the chat (a banner), or a scroll of it, is no move of a card. */
const under = async (page: Page, l: Locator) => { const [b, top] = await Promise.all([box(l), box(first(page))]); return { ...b, y: Math.round((b.y - top.y) * 10) / 10 } }
const first = (page: Page) => page.locator('.session-history').getByText('And now 1?').first()
/** Watches where each of `els` stands so on every frame, from here on; its end: the most any edge was off. */
async function watch(page: Page, els: Locator[]): Promise<() => Promise<number[]>> {
  const hs = await Promise.all([first(page), ...els].map((x) => x.elementHandle()))
  await page.evaluate(([top, ...list]) => {
    const w = window as Window & { offs?: number[] | null }, edges = (x: Element) => { const r = x.getBoundingClientRect(); return [r.top - top!.getBoundingClientRect().top, r.left, r.width, r.height] }
    const was = list.map((x) => edges(x!))
    w.offs = list.map(() => 0)
    const read = () => { if (!w.offs) return; list.forEach((x, i) => { w.offs![i] = Math.max(w.offs![i]!, x!.isConnected ? Math.max(...edges(x!).map((v, j) => Math.abs(v - was[i]![j]!))) : 1e4) }); requestAnimationFrame(read) }
    read()
  }, hs)
  return async () => { await framesDrawn(page, 20); return page.evaluate(() => { const w = window as Window & { offs?: number[] | null }, o = w.offs!; w.offs = null; return o.map((x) => Math.round(x * 10) / 10) }) }
}

for (const w of WIDTHS) {
  test(`${w}: what stands where`, async ({ page }) => {
    const { cards } = await chat(page, w), [old, now, asks] = [cards.nth(0), cards.nth(1), cards.nth(2)]
    await expect(old.getByTestId('chat-thread-card-head')).toHaveText(new RegExp(`^${GATE} ${w}\\s*Request 1 Find why it sticks\\s*Newer reply`))
    await expect(asks.getByTestId('chat-thread-card-head')).toHaveText(new RegExp(`^${FILM} ${w}\\s*Request 1 Four seats side by side$`))
    for (const card of [old, now, asks]) {
      const name = await box(card.getByTestId('chat-thread-card-title')), request = await box(card.getByTestId('chat-thread-card-request'))
      expect(Math.round(request.y - name.y), 'beside the name; under it on a phone').toBe(w === 390 ? 20 : 0)
      expect((await box(card.getByTestId('chat-thread-card-head'))).height).toBe(w === 390 ? 40 : 20)
      await expect(card.getByText(/Description|^Task$|Made up|The cat gets out/)).toHaveCount(0)
      await expect(card.getByText(LINE, { exact: true })).toHaveCount(0)
      await expect(card.getByText('Needs you', { exact: true }).filter({ visible: true }), 'said once').toHaveCount(1)
    }
    // When, what it says, the menu at the left; the reply field, which stands open, then Acknowledge at the right. One line; on a
    // phone two, the field and its key in the second, as wide as the row, so there is room to write.
    const row = now.getByTestId('chat-thread-card-foot'), r = await box(row)
    const parts = await Promise.all([row.getByTestId('chat-thread-card-says'), row.getByTestId('org-thread-box-more'), openField(row), key(row, 'Acknowledge')].map(box))
    const lines = w === 390 ? [parts.slice(0, 2), parts.slice(2)] : [parts], mid = (p: { y: number; height: number }) => p.y + p.height / 2
    for (const line of lines) for (const [i, p] of line.entries()) { expect(Math.abs(mid(p) - mid(line[0]!)), 'on its line').toBeLessThan(2); if (i) expect(p.x, `part ${i} after the one before it`).toBeGreaterThanOrEqual(line[i - 1]!.x + line[i - 1]!.width - 1) }
    if (w === 390) { expect(mid(parts[2]!) - mid(parts[0]!), 'under the first').toBeGreaterThan(18); expect(Math.round(parts[2]!.x - r.x), 'from where the words begin').toBe(0) }
    else expect(Math.abs(mid(parts[0]!) - mid(r))).toBeLessThan(2)
    expect(parts[2]!.width, 'room to write').toBeGreaterThan(180)
    expect(Math.round(parts[3]!.x + parts[3]!.width - r.x - r.width)).toBe(0)
    await expect(openField(row).getByRole('textbox', { name: /^Reply to / }), 'seen without a press').toHaveText('Reply')
    expect(parts[2]!.height, 'as tall as the key beside it').toBe(parts[3]!.height)
    await expect(key(row, 'Reply'), 'no key of its own').toHaveCount(0)
    expect(await row.getByTestId('chat-thread-card-says').evaluate((e) => e.scrollWidth - e.clientWidth), 'whole').toBeLessThanOrEqual(0)
    // The question and its options straight in the card: as wide as its words, and no edge around them.
    const [words, group] = await Promise.all([box(asks.getByTestId('chat-thread-card-words')), box(asks.locator('.light-choices'))])
    expect([group.x, group.width].map(Math.round)).toEqual([words.x, words.width].map(Math.round))
    await expect(asks.locator('.light-option')).toHaveCount(2)
    const question = await box(asks.getByTestId('org-thread-decision-question'))
    expect([question.y - words.y - words.height, group.y - question.y - question.height].map(Math.round), 'the question under the words, right over its options').toEqual([10, 6])
    await expect(asks.locator('[data-decision-box]')).toHaveCSS('border-top-width', '0px')
    await expect(key(asks, 'Acknowledge'), 'it can be closed without choosing').toHaveCount(1)
    await expect(key(asks, 'Reply')).toHaveCount(0)
    await expect(openField(asks), 'its own answer stands under the options').toHaveCount(0)
    for (const [card, rows] of [[now, ['Snooze 10 min', 'Snooze longer…', 'Copy', 'Rename']], [asks, ['Snooze 10 min', 'Snooze longer…', 'Copy', 'Rename']]] as const) {
      await card.getByTestId('org-thread-box-more').click()
      await expect(page.getByTestId('org-thread-box-menu').getByRole('menuitem')).toHaveText([...rows])
      await page.keyboard.press('Escape')
    }
    await shot(old, `${w}-answer`)
    await shot(asks, `${w}-decision`)
    // Renamed in the head, from the menu.
    await now.getByTestId('org-thread-box-more').click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const field = now.getByRole('textbox', { name: 'Thread title' })
    await expect(field).toBeFocused()
    await field.fill(`${GATE} ${w} again`)
    await field.press('Enter')
    await expect(old.getByTestId('chat-thread-card-title')).toHaveText(`${GATE} ${w} again`)
    // The older card's way on.
    await old.getByTestId('chat-thread-card-line-link').click()
    await expect(now.getByTestId('chat-thread-card-title')).toBeFocused()
    await expect(now.getByTestId('chat-thread-card-line-link')).toHaveCount(0)
  })

  test(`${w}: nothing moves as its thread comes`, async ({ page }) => {
    const { cards } = await chat(page, w)
    let come: () => void = () => {}
    const held = new Promise<void>((done) => { come = done })
    await page.route(`**/api/v1/tasks/${lead}/threads**`, async (route) => { await held; await route.continue().catch(() => {}) })
    await page.reload()
    await expect(cards).toHaveCount(3, { timeout: 60_000 })
    const [old, now] = [cards.nth(0), cards.nth(1)]
    await old.scrollIntoViewIfNeeded()
    await framesDrawn(page, 30)
    await expect(old.getByTestId('chat-thread-card-request')).toHaveCount(0)
    await shot(old, `${w}-unread`)
    const heights = () => Promise.all([old, now].map(async (c) => (await box(c)).height))
    const before = await heights(), moved = await watch(page, [old, old.getByTestId('chat-thread-card-head'), old.getByTestId('chat-thread-card-words'), old.getByTestId('chat-thread-card-foot')])
    come()
    await expect(old.getByTestId('chat-thread-card-request')).toBeVisible({ timeout: 60_000 })
    await expect(key(old, 'Acknowledge')).toBeVisible()
    expect(await heights()).toEqual(before)
    expect(await moved()).toEqual([0, 0, 0, 0])
  })

  test(`${w}: Acknowledge and Undo in one seat, kept after a reload`, async ({ page }) => {
    const { cards } = await chat(page, w), [old, now] = [cards.nth(0), cards.nth(1)]
    await old.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    const seat = await under(page, key(old, 'Acknowledge'))
    const moved = await watch(page, [old, now, old.getByTestId('chat-thread-card-words'), old.getByTestId('org-thread-box-more'), openField(old), key(now, 'Acknowledge')])
    await key(old, 'Acknowledge').click()
    await expect(old.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    await expect(key(old, 'Undo')).toBeFocused()
    expect(await under(page, key(old, 'Undo'))).toEqual(seat)
    await expect(key(now, 'Acknowledge'), 'its own answer alone').toBeVisible()
    await shot(old, `${w}-acknowledged`)
    await key(old, 'Undo').click()
    await expect(key(old, 'Acknowledge')).toBeVisible()
    await expect(old.getByTestId('chat-thread-card-says')).toHaveText('Needs you')
    await key(old, 'Acknowledge').click()
    await expect(key(old, 'Undo')).toBeVisible()
    expect(await moved()).toEqual([0, 0, 0, 0, 0, 0])
    await page.waitForLoadState('networkidle').catch(() => {})
    await page.reload()
    await expect(cards).toHaveCount(3, { timeout: 60_000 })
    await expect(old.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    await expect(old).toHaveAttribute('data-ack-stay-box', /.*/)
    await expect(now.getByTestId('chat-thread-card-says')).toHaveText('Needs you')
    await openField(old).click()
    await expect(old.getByRole('textbox')).toBeFocused()
    await shot(old, `${w}-reply`)
  })
}
