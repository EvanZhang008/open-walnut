/**
 * Seven presses on the lighter thread card (threads_light_card), at desk width and at phone width, on made-up threads with the
 * real server:
 *  1. A press on his own words opens them whole, a second one shuts them, and neither goes to the chat; a selection is no press.
 *  2. An answer he put aside says until when, and it alone goes grey.
 *  3. One answer can be put aside for longer than 10 minutes, with the whole thread's list.
 *  4. By conversation, "Description and tasks" in the menu shows them in place.
 *  5. A card that is all handled keeps its close key, and its head says no status.
 *  6. A handled Request opens whole from the line at the card's top, with nothing of its own to fold. A card he folded has its name first, what it asks at the end.
 *  7. In the chat, "Replied: ..." goes to what he wrote; after a pick the row he marked says which.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { chatsOf, keepsHisLines } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, key, moved } from './thread-light-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light gaps ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_chat_cards: true, threads_light_card: true }
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const N = { words: 1, aside: 2, longer: 3, done: 4, past: 5, fold: 6, reply: 7, pick: 8 } as const
type Name = keyof typeof N
const id = (kind: string, w: Width, n: number) => `${kind}-0f6c${w === 390 ? 2 : 1}${String(n).padStart(7, '0')}`
const LONG = 'Example of a long message. Bed 1 holds peas, bed 2 holds beans, bed 3 holds leeks, bed 4 holds carrots, bed 5 holds beets, bed 6 holds onions, bed 7 holds kale and bed 8 holds chard. List every bed with its crop, its rows and its water day. Bed 9 and bed 10 hold seed trays, in two rows by the glass house. End of the example.'
const WAITS = 'And oil the lock too', QUESTION = 'A new wheel or the old one?', OPTIONS = ['A new wheel', 'Mend the old one'] as const, ABOUT = 'The wind gets in through the gap at the post.'
const TITLES: Record<Name, string> = { words: 'The garden gate', aside: 'The old oven', longer: 'The hen house', done: 'The front steps', past: 'The shed roof', fold: 'The pear tree', reply: 'The rain barrel', pick: 'Which wheel' }

/** One Request: his words at `min`, and what he was answered, each `[words, read]`. */
const request = (w: Width, n: number, req: number, min: number, text: string, asks: string, answers: ReadonlyArray<readonly [string, boolean]>, ask?: string) => ({
  id: id('tm', w, n * 10 + req), at: at(min), text, via: 'chat', readsNothing: true, req, round: String.fromCharCode(64 + req), asks, sid: MOCK_SESSION_ID,
  replies: answers.map(([said, read], i) => ({ id: id('rp', w, n * 100 + req * 10 + i), name: `A${req * 10 + i}`, from: ask ? 'ask' : 'answer', kind: ask ? 'ask' : 'answer', placed: true, text: said, at: at(min - 1 - i), filedAt: at(min - 1 - i),
    ...(read ? { acted: { at: at(min - 5), how: 'ack' } } : {}), ...(ask ? { ask, askId: id('ak', w, n), options: OPTIONS } : {}) })),
})
const card = (w: Width, name: Name, messages: unknown[], more: object = {}) => ({ id: id('th', w, N[name]), title: `${TITLES[name]} ${w}`, titled: true, by: 'agent', createdAt: at(1600), updatedAt: at(20), latest: 'It is on its way', description: ABOUT, state: 'answered', messages, ...more })
const BARREL = 'The barrel holds the rain again.'
const threads = (w: Width) => [
  card(w, 'words', [request(w, 1, 1, 300, LONG, 'Find where it sticks', [['The hinges are worn.', false]]), request(w, 1, 2, 200, WAITS, 'Oil the lock', [])]),
  card(w, 'aside', [request(w, 2, 1, 290, 'look at the oven', 'Mend the oven', [['The oven door closes again.', false], ['The fan is quiet now.', false]])]),
  card(w, 'longer', [request(w, 3, 1, 280, 'paint the door', 'Paint the door', [['The door is green.', false], ['The hatch is green too.', false]])]),
  card(w, 'done', [request(w, 4, 1, 270, 'sweep the steps', 'Sweep the steps', [['They are swept.', false]])]),
  card(w, 'past', [request(w, 5, 1, 260, 'mend the roof', 'Mend the roof', [['The roof is dry.', false]]), request(w, 5, 2, 250, 'fix the gutter', 'Fix the gutter', [['The gutter holds.', true]])]),
  card(w, 'fold', [request(w, 6, 1, 240, 'cut the pear', 'Cut the pear', [['It waits for frost.', false]])]),
  card(w, 'reply', [request(w, 7, 1, 30, 'look at the barrel', 'Mend the barrel', [[BARREL, false]])]),
  card(w, 'pick', [request(w, 8, 1, 25, 'mend the wheel', 'Mend the wheel', [['The old one is bent.', false]], QUESTION)], { state: 'needs', ask: QUESTION, askId: id('ak', w, 8), needsAt: at(24), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })) }),
]

const made: string[] = []
const chatOf = chatsOf(STAMP, made)
let lead = '', sid = '', release: RestoreServerFlags | undefined
test.setTimeout(180_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(api, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Home ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  sid = await firstTurnOver(api, walnutHome, lead)
  writeLeadThreads(walnutHome, lead, WIDTHS.flatMap(threads))
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

const pane = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
async function start(page: Page, w: Width): Promise<(name: Name) => Locator> {
  await page.setViewportSize({ width: w, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  const of = (name: Name) => pane(page).locator(`[data-testid="org-thread"][data-thread-id="${id('th', w, N[name])}"]:not([data-copy])`).first()
  await expect(of('words')).toBeVisible({ timeout: 60_000 })
  return of
}
const stored = async (page: Page, w: Width, name: Name) => (await threadsOf(page.request, lead)).find((t) => t.id === id('th', w, N[name])) as unknown as { messages: Array<{ text: string; replies?: Array<{ snoozed?: { until: string } }> }> }
const box = async (l: Locator) => (await l.boundingBox())!
const ink = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color)
const shot = async (l: Locator, name: string) => { if (process.env.LOOK_SHOTS) await l.screenshot({ path: `${process.env.LOOK_SHOTS}/${name}.png`, animations: 'disabled' }) }
/** A finger has 44 px of it: from its middle, 21 up and 21 down is still it. */
const tall = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(), hit = (dy: number) => e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy)); return hit(-21) && hit(21) })
/** The card to its one line, by its menu. */
const foldCard = async (page: Page, card: Locator) => { await card.getByTestId('org-thread-menu-btn').first().click(); await page.getByRole('menuitem', { name: 'Fold to one line' }).click() }
/** Its row is one row: no key of it under another. */
const oneRow = async (row: Locator) => expect((await box(row)).height).toBeLessThan(50)

for (const w of WIDTHS) {
  test(`${w}: over an answer he has not read his words are one line, and a press shows them all where they are`, async ({ page }) => {
    const of = await start(page, w), it = of('words'), mine = it.locator('.org-request-mine').filter({ hasText: 'Example of a long message' }), bubble = mine.getByTestId('org-thread-bubble')
    await it.scrollIntoViewIfNeeded()
    // In the middle first: a press scrolls to what it cannot reach, and that is the test's own scroll.
    await bubble.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 20)
    const shut = await box(bubble), top = await box(it.getByTestId('org-thread-head'))
    // What he selects in them is no press. His selection would begin with a press into the words: no field has the caret then.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await bubble.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e.querySelector('p')!); getSelection()!.removeAllRanges(); getSelection()!.addRange(r) })
    await bubble.dispatchEvent('click')
    await framesDrawn(page, 4)
    expect(await box(bubble), 'selected, still one line').toEqual(shut)
    await page.evaluate(() => getSelection()!.removeAllRanges())
    await bubble.click({ position: { x: 30, y: 14 } })
    await expect(mine).not.toHaveClass(/is-short/)
    await framesDrawn(page, 4)
    const wide = await box(bubble)
    expect(wide.height).toBeGreaterThan(shut.height + 15)
    expect([wide.x + wide.width, wide.y, (await box(it.getByTestId('org-thread-head'))).y], 'open where they stood').toEqual([shut.x + shut.width, shut.y, top.y])
    await expect(page.locator('.user-messages-highlight'), 'and no way to the chat').toHaveCount(0)
    await shot(it, `1-words-${w}`)
    // The way to the chat: the menu of the answer under them.
    await answer(it, 'The hinges are worn.').getByTestId('org-thread-box-more').click()
    await expect(page.getByRole('menuitem', { name: 'Show in chat' })).toBeVisible()
    await page.keyboard.press('Escape')
    // A question nobody answered stands whole as the card is drawn, never as a line, and is itself the way to the chat.
    const later = it.locator('.org-request-mine').filter({ hasText: WAITS })
    await expect(later).toBeVisible()
    await expect(later).not.toHaveClass(/is-short/)
    await expect(later.getByTestId('org-thread-bubble')).toHaveAttribute('role', 'button')
  })

  test(`${w}: the keyboard opens his words as a press does`, async ({ page }) => {
    const of = await start(page, w), mine = of('words').locator('.org-request-mine').filter({ hasText: 'Example of a long message' })
    await mine.scrollIntoViewIfNeeded()
    await mine.focus()
    const shut = await box(mine)
    // sweep-keys: the focused words' own Enter, no swept card takes it.
    await page.keyboard.press('Enter')
    await expect(mine).not.toHaveClass(/is-short/)
    expect((await box(mine)).height).toBeGreaterThan(shut.height + 15)
  })

  test(`${w}: put aside, an answer says until when and is the one thing that is grey`, async ({ page }) => {
    const of = await start(page, w), it = of('aside'), one = answer(it, 'The oven door closes again.'), two = answer(it, 'The fan is quiet now.')
    await it.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    const title = it.locator('.org-request-head').first(), said = it.getByTestId('org-thread-bubble').first(), was = [await ink(title), await ink(said), await ink(two.locator('.org-request-words'))]
    await one.getByTestId('org-thread-box-more').click()
    await page.getByRole('menuitem', { name: 'Snooze 10 min' }).click()
    await expect(one.locator('.org-request-says')).toHaveText(/^Snoozed until (?:tomorrow )?\d{1,2}:\d{2}\s[AP]M$/)
    await expect(one).toHaveAttribute('data-read', '')
    await framesDrawn(page, 30)
    expect([await ink(title), await ink(said), await ink(two.locator('.org-request-words'))]).toEqual(was)
    expect(await ink(one.locator('.org-request-words'))).not.toBe(was[2])
    await oneRow(one.locator('.org-request-foot'))
    await expect(key(two, 'Acknowledge')).toBeVisible()
    await shot(it, `2-aside-${w}`)
    // The other one too: nothing in the Request asks him any more, and its name and his words are as they were.
    await two.getByTestId('org-thread-box-more').click()
    await page.getByRole('menuitem', { name: 'Snooze 10 min' }).click()
    await expect(two.locator('.org-request-says')).toHaveText(/^Snoozed until/)
    await framesDrawn(page, 30)
    expect([await ink(title), await ink(said)]).toEqual(was.slice(0, 2))
  })

  test(`${w}: one answer put aside for longer`, async ({ page }) => {
    const of = await start(page, w), it = of('longer'), one = answer(it, 'The door is green.'), other = answer(it, 'The hatch is green too.')
    await it.scrollIntoViewIfNeeded()
    await one.getByTestId('org-thread-box-more').click()
    await expect(page.getByTestId('org-thread-box-menu').getByRole('menuitem')).toContainText(['Show in chat', 'Snooze 10 min', 'Snooze longer', 'Copy'])
    await page.getByRole('menuitem', { name: 'Snooze longer' }).click()
    const picker = page.getByTestId('org-thread-snooze-menu')
    await expect(picker).toBeVisible()
    await framesDrawn(page, 10)
    const r = await box(picker)
    expect([r.x >= 0, r.y >= 0, r.x + r.width <= w, r.y + r.height <= 900]).toEqual([true, true, true, true])
    if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/3-longer-${w}.png` })
    await picker.locator('[data-tomorrow]').first().click()
    await expect(picker).toHaveCount(0)
    await expect(one.locator('.org-request-says')).toHaveText(/^Snoozed until tomorrow \d{1,2}:\d{2}\s[AP]M$/)
    await expect.poll(async () => Date.parse((await stored(page, w, 'longer')).messages[0]!.replies![0]!.snoozed?.until ?? '') - Date.now(), 'the server keeps the time he picked').toBeGreaterThan(20 * 60_000)
    await expect(one.locator('.org-request-says'), 'and says the same').toHaveText(/^Snoozed until tomorrow/)
    await oneRow(one.locator('.org-request-foot'))
    await expect(key(other, 'Acknowledge')).toBeVisible()
    await shot(it, `3-longer-said-${w}`)
    await one.getByTestId('org-thread-box-more').click()
    await page.getByRole('menuitem', { name: 'End snooze' }).click()
    await expect(one).toHaveAttribute('data-needs-him', '')
    await expect(one.locator('.org-request-says')).toHaveCount(0)
  })

  test(`${w}: by conversation, Description and tasks in place`, async ({ page }) => {
    await start(page, w)
    await pane(page).getByTestId('org-threads-view-time').first().click()
    const by = pane(page).getByTestId('org-threads-time-conversation').first()
    if (await by.isVisible()) await by.click()
    else { await pane(page).getByTestId('thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
    const item = pane(page).locator(`[data-testid="thread-time-item"][data-thread-id="${id('th', w, N.past)}"]`).filter({ hasText: 'The roof is dry.' })
    await item.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    const head = item.getByTestId('thread-light-from'), top = (await box(head)).y
    await head.getByTestId('org-thread-menu-btn').click()
    await page.getByRole('menuitem', { name: 'Description and tasks' }).click()
    const details = item.getByTestId('org-thread-details')
    await expect(details).toContainText(ABOUT)
    await expect(details.getByTestId('org-thread-attach')).toBeVisible()
    await framesDrawn(page, 10)
    expect((await box(head)).y, 'its first line stays').toBe(top)
    await shot(item, `4-details-${w}`)
    await head.getByTestId('org-thread-menu-btn').click()
    await page.getByRole('menuitem', { name: 'Hide description and tasks' }).click()
    await expect(details).toHaveCount(0)
  })

  test(`${w}: all handled, a card still folds from its menu`, async ({ page }) => {
    const of = await start(page, w), it = of('done'), menu = it.getByTestId('org-thread-menu-btn')
    await it.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    expect(await moved(page, [it, it.getByTestId('org-thread-title'), menu, it.getByTestId('org-thread-bubble').first()], async () => {
      await key(it, 'Acknowledge').first().click()
      await expect(key(it, 'Undo').first()).toBeVisible()
    }), 'his press moves nothing').toEqual([0, 0, 0, 0])
    await expect(it.getByTestId('org-thread-head')).not.toContainText(/Done|WIP|Needs you/)
    await shot(it, `5-handled-${w}`)
    await foldCard(page, it)
    await expect(it.getByTestId('org-request-response')).toHaveCount(0)
  })

  test(`${w}: a handled Request opens whole, and a folded card has its name first`, async ({ page }) => {
    const of = await start(page, w), it = of('past')
    await it.scrollIntoViewIfNeeded()
    await it.getByTestId('org-thread-handled').click()
    const list = it.getByTestId('org-thread-handled-list')
    await expect(list.getByTestId('org-request-response').first()).toBeVisible()
    await expect(list.locator('li.is-line'), 'none as a line').toHaveCount(0)
    await expect(list.getByTestId('org-thread-box-less')).toHaveCount(0)
    await framesDrawn(page, 20)
    await shot(it, `6-handled-${w}`)

    const fold = of('fold')
    await fold.scrollIntoViewIfNeeded()
    await foldCard(page, fold)
    const row = fold.getByTestId('org-thread-folded')
    await expect(row).toBeVisible()
    await framesDrawn(page, 20)
    const [title, state, ago, all] = await Promise.all([box(row.getByTestId('org-thread-title')), box(row.locator('.org-thread-state')), box(row.getByTestId('org-thread-folded-time')), box(row)])
    await expect(row.locator('.org-thread-state')).toHaveText('Needs you')
    await expect(row.getByTestId('org-thread-folded-time')).toHaveText(/\d+ ?h.* ago$/)
    expect([title.x < state.x, state.x + state.width <= ago.x + 1, all.x + all.width - ago.x - ago.width < 24]).toEqual([true, true, true])
    expect(all.height).toBeGreaterThanOrEqual(w === 390 ? 44 : 28)
    await shot(row, `7-folded-${w}`)
    await row.click({ position: { x: 30, y: 12 } })
    await expect(answer(fold, 'It waits for frost.')).toBeVisible()
  })

  test(`${w}: in the chat, what he wrote stands under the answer, and a pick says which`, async ({ page }) => {
    const written: Record<string, string> = {}
    const rows = ([['reply', 28, BARREL, ''], ['pick', 24, 'The old one is bent.', ` ask="${QUESTION}" options="${OPTIONS.join('; ')}" kind="user_own" why="only he knows"`]] as const).flatMap(([name, min, text, asks], i) => {
      const thread = id('th', w, N[name]), first = cardOpenLine(thread), end = `<walnut-card thread="${thread}" state="${asks ? 'needs' : 'answered'}"${asks} latest="It is on its way"/>`
      written[`lg${w}-a${i}`] = `${first}\n${text}\n${end}`
      return [{ role: 'user', text: `And now ${i + 1}?`, timestamp: at(min + 2), msgId: `lg${w}-u${i}` }, { role: 'assistant', text, hidden: `${first}\n${end}`, timestamp: at(min), msgId: `lg${w}-a${i}` }]
    })
    await page.setViewportSize({ width: 1510, height: 900 })
    await pinPageFlags(page, FLAGS)
    await mockSession(page, rows, 'idle', undefined, { taskId: lead, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
      await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(written[r.msgId] ? { rawText: written[r.msgId] } : {}) })), cursor: rows.length, delta: false } })
    })
    const hist = await open(page)
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
    await page.setViewportSize({ width: w, height: 844 })
    const cards = hist.getByTestId('chat-thread-card')
    await expect(cards).toHaveCount(2, { timeout: 60_000 })
    const [told, asks] = [cards.nth(0), cards.nth(1)]
    // Its field stands open as a plain box till he presses it.
    await told.getByTestId('chat-thread-card-reply').click()
    const field = told.getByRole('textbox')
    await expect(field).toBeFocused()
    await field.fill('Thank you for the barrel, put a lid on it')
    await field.press('Enter')
    // These went to the lead's own session, so this chat has no row of them: the card draws them itself.
    const said = told.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')
    await expect(said).toHaveCount(1)
    await expect(said).toContainText('Thank you for the barrel, put a lid on it')
    await framesDrawn(page, 40)
    await shot(told, `8-replied-${w}`)
    const answer = await box(told.getByTestId('chat-thread-card-foot')), his = await box(said), under = await box(told.getByTestId('chat-thread-card-reply'))
    expect([his.y >= answer.y + answer.height - 1, under.y >= his.y + his.height - 1], 'the answer, his words, his field').toEqual([true, true])
    await oneRow(told.getByTestId('chat-thread-card-foot'))

    await asks.scrollIntoViewIfNeeded()
    const height = async () => Math.round((await box(asks)).height), was = await height()
    await asks.getByTestId('org-answer-option').nth(1).click()
    await expect(asks.getByTestId('org-answer-option').nth(1), 'the row he marked says which').toHaveAttribute('data-chosen', 'true')
    await expect(asks.locator('.org-thread-entry-meta').last()).toContainText('Acknowledged')
    await framesDrawn(page, 40)
    expect(await asks.locator('.org-thread-entry-meta').last().evaluate((e) => e.scrollWidth - e.clientWidth), 'inside its row').toBeLessThanOrEqual(1)
    expect(await height(), 'as tall as before his pick').toBe(was)
    await shot(asks, `9-chose-${w}`)
  })

  test(`${w}: in the chat, what he wrote on a card stands there alone`, async ({ page }) => {
    await pinPageFlags(page, FLAGS)
    const c = await chatOf(page, `Way ${w}`, ['The parts came this morning.', 'Two of them are the wrong size.'])
    await page.setViewportSize({ width: w, height: 844 })
    const row = (words: string) => c.panel.locator('.session-history .session-msg-user:not(.org-thread-bubble)').filter({ hasText: words })
    const said = [['Two of them are the wrong size.', 'Send the wrong ones back please'], ['The parts came this morning.', 'Which crate are they in today']] as const
    const his = (answered: string) => c.card(answered).getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')
    for (const [answered, words] of said) {
      const it = c.card(answered)
      // sweep-keys: his field's own Enter, in the chat
      await it.getByTestId('chat-thread-card-reply').click()
      await it.locator('textarea:visible').first().fill(words)
      await page.keyboard.press('Enter')
      await expect(his(answered)).toContainText(words)
      await expect(c.panel.locator('.session-history .session-msg-assistant').filter({ hasText: `processed your message: ${words}` }).first()).toBeAttached({ timeout: 60_000 })
      await expect(row(words).filter({ visible: true }), 'said once').toHaveCount(0)
    }
    // With his lines in the chat's own record, as the real engine keeps them: still on the card alone.
    await keepsHisLines(page, (await c.thread()).id, said.map(([, words]) => words))
    await page.reload()
    for (const [answered, words] of said) {
      // Folded as handled after a reload, its one row opens it.
      const fold = c.card(answered).getByTestId('chat-thread-card-fold-key')
      await expect(his(answered).or(fold).first()).toBeVisible({ timeout: 60_000 })
      if (!(await his(answered).count())) await fold.click()
      await expect(his(answered)).toContainText(words)
      await framesDrawn(page, 60)
      await expect(row(words).filter({ visible: true }), 'said once').toHaveCount(0)
      if (w === 1510) await shot(c.card(answered), `8-row-${words.split(' ')[0]!.toLowerCase()}`)
    }
  })
}
