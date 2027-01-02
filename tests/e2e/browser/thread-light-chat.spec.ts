/**
 * The lighter thread card in the chat (threads_light_card), on a desk and on a phone.
 *
 *  1. Its Request's name in bold and its thread in grey, which opens it; the answer whole with a dot while it is his to read, and no
 *     word for that; one row with when, the menu and Acknowledge; his field under it. A decision's own field is the card's, with
 *     no second one. What he wrote right over the card in the chat is not said on it again.
 *  2. Drawn before its thread is read, the card is as tall as after, and nothing in it moves as the thread comes.
 *  3. Acknowledge greys the card in its place and nothing moves on any frame; after a reload the answer and the words it answers
 *     are one row, which a press opens.
 *  4. What he writes in the field is a bubble on the card, and no row of the chat beside it.
 *  5. With a question that waits at its end, each older card of the thread still says the words it answers, never those of the question.
 *
 * The chat's rows are mocked over a real lead task; its threads and what is done to them are the real server's. Made-up only.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { card, his, leadWith, openChat, type Lead } from './light-chat-page'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { framesDrawn } from './thread-close-motion-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light chat card ${STAMP}`
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const GATE = 'Garden gate', LINE = 'New hinges are on', TULIPS = 'Tulip bed', ASK = 'The sunny bed or the shady one?'
const SAID = ['The hinges are worn, so new ones come on Friday.', 'New hinges are on and the gate closes.'] as const
const BEDS = 'The sunny bed is free now; the shady one still has moss on it.', OPTIONS = ['The sunny bed', 'The shady bed'] as const
const PEARS = ['Are the pears ripe?', 'Who picks them?'] as const, PICKED = ['The early ones are ripe.', 'The late ones need two more weeks.', 'The ladder is long enough for one of us.'] as const, WHO = 'You or the neighbour?'
const id = (kind: string, w: Width, n: number) => `${kind}-0f4c${w === 390 ? 2 : 1}000000${n}`
let lead: Lead | undefined

const threadsOf = (w: Width) => {
  const said = (n: number, min: number, text: string, asks: string, replies: unknown[]) => ({ id: id('tm', w, n), at: at(min), text, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: n, round: 'A', asks, asksAbout: 'Made up.', replies })
  const base = { titled: true, by: 'agent', createdAt: at(60) }
  return [
    { ...base, id: id('th', w, 1), title: `${GATE} ${w}`, latest: LINE, description: 'The latch is loose.', state: 'answered', updatedAt: at(20), messages: [said(1, 40, 'Look at the gate', 'Find why it sticks', SAID.map((text, i) => ({ id: id('rp', w, i), name: `A${i + 1}`, kind: 'answer', from: 'answer', placed: true, text, at: at(30 - i * 10), filedAt: at(30 - i * 10) })))] },
    { ...base, id: id('th', w, 2), title: `${TULIPS} ${w}`, latest: 'Both beds are open', state: 'needs', updatedAt: at(5), ask: ASK, askId: id('ak', w, 1), needsAt: at(5), options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label, ...(i ? {} : { recommended: true }) })),
      messages: [said(2, 8, 'Which bed for the tulips?', 'Room for forty bulbs', [{ id: id('rp', w, 5), name: 'A1', kind: 'ask', from: 'ask', placed: true, text: BEDS, ask: ASK, askId: id('ak', w, 1), options: OPTIONS, at: at(5), filedAt: at(5) }])] },
    { ...base, id: id('th', w, 3), title: `Pear tree ${w}`, latest: 'Ready to pick', state: 'needs', updatedAt: at(6), ask: WHO, askId: id('ak', w, 2), needsAt: at(6), options: ['You', 'The neighbour'].map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [said(3, 40, PEARS[0], 'See what is ripe', [0, 1].map((i) => ({ id: id('rp', w, 6 + i), name: `A${i + 1}`, kind: 'answer', from: 'answer', placed: true, text: PICKED[i], at: at(30 - i * 10), filedAt: at(30 - i * 10) }))),
        said(4, 8, PEARS[1], 'Who climbs', [{ id: id('rp', w, 8), name: 'A1', kind: 'ask', from: 'ask', placed: true, text: PICKED[2], ask: WHO, askId: id('ak', w, 2), options: ['You', 'The neighbour'], at: at(6), filedAt: at(6) }])] },
  ]
}
const partsOf = (w: Width) => [[1, 30, SAID[0], ''], [1, 20, SAID[1], ''], [2, 5, BEDS, ` ask="${ASK}" options="${OPTIONS.join('; ')}" kind="user_own" why="only he knows"`]] as const

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  lead = await leadWith(request, PROJECT, WIDTHS.flatMap(threadsOf))
})
test.afterAll(async ({ request }) => { await lead?.stop(request) })

async function chat(page: Page, w: Width): Promise<{ cards: Locator; pane: Locator }> {
  const rows = partsOf(w).flatMap(([n, min, text, asks], i) => {
    const thread = id('th', w, n)
    return [his(`lc${w}-u${i}`, at(i === 0 ? 40 : i === 2 ? 8 : min + 2), i === 0 ? 'Look at the gate' : i === 2 ? 'Which bed for the tulips?' : `And now ${i + 1}?`, thread), card(`lc${w}-a${i}`, at(min), thread, text, `state="${asks ? 'needs' : 'answered'}"${asks} latest="${LINE}"`)]
  })
  return openChat(page, lead!, rows, { width: w, height: w === 390 ? 844 : 1000 }, 3)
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
const first = (page: Page) => page.locator('.session-history').getByText('Look at the gate', { exact: true }).first()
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
    await expect(old.getByTestId('chat-thread-card-head')).toHaveText(new RegExp(`^Find why it sticks\\s*${GATE} ${w}$`))
    await expect(asks.getByTestId('chat-thread-card-head')).toHaveText(new RegExp(`^Room for forty bulbs\\s*${TULIPS} ${w}$`))
    for (const card of [old, now, asks]) {
      const name = await box(card.getByTestId('chat-thread-card-request')), title = await box(card.getByTestId('chat-thread-card-title'))
      if (w === 390) expect(title.y - name.y, 'its thread under it').toBeGreaterThan(18)
      else expect(title.x, 'its thread beside it').toBeGreaterThan(name.x + name.width)
      await expect(card.getByText(/Request \d|Newer reply|Description|^Task$|Made up|The latch is loose/).filter({ visible: true })).toHaveCount(0)
      expect(await card.getByText('Needs you', { exact: true }).evaluateAll((all) => all.filter((e) => e.closest('.org-conversation-status')?.clientWidth !== 1).length), 'the dot says it').toBe(0)
      await expect(card.getByTestId('chat-thread-card-dot')).toHaveCount(1)
      expect(await card.locator('[data-needs-him]').evaluateAll((all) => all.filter((e) => !['none', 'normal'].includes(getComputedStyle(e, '::before').content)).length), 'and no second one on its decision').toBe(0)
      await expect(key(card, 'Acknowledge')).toHaveCount(1)
    }
    // His question is right over the first and the third; the second answers the first one's, which another card has come after.
    await expect(now.getByTestId('chat-thread-card-asked')).toContainText('Look at the gate')
    // The row, and the field under it as wide as the words.
    const row = await box(now.getByTestId('chat-thread-card-foot')), words = await box(now.getByTestId('chat-thread-card-words')), field = await box(openField(now)), ack = await box(key(now, 'Acknowledge'))
    expect(row.y).toBeGreaterThanOrEqual(words.y + words.height)
    expect(field.y).toBeGreaterThanOrEqual(row.y + row.height)
    expect([field.x, field.width].map(Math.round)).toEqual([words.x, words.width].map(Math.round))
    expect(Math.round(ack.x + ack.width - words.x - words.width)).toBe(0)
    await expect(asks.locator('.light-option')).toHaveCount(2)
    await expect(openField(asks), 'its own answer is the field').toHaveCount(0)
    await expect(asks.locator('[data-decision-box]')).toHaveCSS('border-top-width', '0px')
    await now.hover()
    await now.getByTestId('org-thread-box-more').click()
    await expect(page.getByTestId('org-thread-box-menu').getByRole('menuitem')).toHaveText(['Snooze 10 min', 'Snooze longer\u2026', 'Copy', 'Rename thread'])
    await page.getByRole('menuitem', { name: 'Rename thread' }).click()
    const name = now.getByRole('textbox', { name: 'Thread title' })
    await expect(name).toBeFocused()
    await name.fill(`${GATE} ${w} again`)
    await name.press('Enter')
    await expect(old.getByTestId('chat-thread-card-title')).toHaveText(`${GATE} ${w} again`)
  })

  test(`${w}: with a question that waits under them, the older cards of the thread say the words they answer`, async ({ page }) => {
    const pears = id('th', w, 3), ends = `latest="Ready to pick"`
    const { cards } = await openChat(page, lead!, [
      his(`lp${w}-u0`, at(40), PEARS[0], pears), card(`lp${w}-a0`, at(30), pears, PICKED[0], `state="answered" ${ends}`), card(`lp${w}-a1`, at(20), pears, PICKED[1], `state="answered" ${ends}`),
      his(`lp${w}-u1`, at(8), PEARS[1], pears), card(`lp${w}-a2`, at(6), pears, PICKED[2], `state="needs" ask="${WHO}" options="You; The neighbour" kind="user_own" why="only he knows" ${ends}`),
    ], { width: w, height: w === 390 ? 844 : 1000 }, 3)
    const over = (n: number) => cards.nth(n).getByTestId('chat-thread-card-asked')
    await expect(cards.nth(2).locator('.light-option')).toHaveCount(2)
    await framesDrawn(page, 20)
    await expect(over(1), 'another card stands between it and his words').toContainText(PEARS[0])
    await expect(over(0), 'his words stand right over it').toHaveCount(0)
    await expect(over(2), 'his words stand right over it').toHaveCount(0)
  })

  test(`${w}: nothing moves as its thread comes`, async ({ page }) => {
    const { cards } = await chat(page, w)
    let come: () => void = () => {}
    const held = new Promise<void>((done) => { come = done })
    await page.route(`**/api/v1/tasks/${lead!.id}/threads**`, async (route) => { await held; await route.continue().catch(() => {}) })
    await page.reload()
    await expect(cards).toHaveCount(3, { timeout: 60_000 })
    const old = cards.nth(0)
    await old.scrollIntoViewIfNeeded()
    await framesDrawn(page, 30)
    await expect(old.getByTestId('chat-thread-card-request')).toHaveCount(0)
    await shot(old, `${w}-unread`)
    const heights = () => box(old).then((b) => b.height)
    const before = await heights(), moved = await watch(page, [old, old.getByTestId('chat-thread-card-head'), old.getByTestId('chat-thread-card-words'), old.getByTestId('chat-thread-card-foot')])
    come()
    await expect(old.getByTestId('chat-thread-card-request')).toBeVisible({ timeout: 60_000 })
    await expect(key(old, 'Acknowledge')).toBeVisible()
    expect(await heights()).toEqual(before)
    expect(await moved()).toEqual([0, 0, 0, 0])
  })

  test(`${w}: Acknowledge greys it where it stands, and after a reload it is one row`, async ({ page }) => {
    // The ring is drawn with motion only (utils/motion.ts).
    await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
    const { cards } = await chat(page, w), [old, now] = [cards.nth(0), cards.nth(1)]
    await old.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    const moved = await watch(page, [old, now, old.getByTestId('chat-thread-card-words'), openField(old), key(now, 'Acknowledge')])
    await key(old, 'Acknowledge').click()
    await expect(key(old, 'Undo')).toBeFocused()
    await expect(old.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    await expect(old.getByTestId('chat-thread-card-dot')).toHaveCount(0)
    const ring = old.getByTestId('chat-thread-card-says').getByTestId('thread-ack-stay-ring')
    await expect(ring, 'the ring of its minute, as in the list').toBeVisible()
    expect([(await box(ring)).width, (await box(ring)).height].map(Math.round)).toEqual([14, 14])
    await shot(old, `${w}-read`)
    await expect(key(now, 'Acknowledge'), 'its own answer alone').toBeVisible()
    await key(old, 'Undo').click()
    await expect(key(old, 'Acknowledge')).toBeVisible()
    await expect(old.getByTestId('chat-thread-card-dot')).toHaveCount(1)
    await key(old, 'Acknowledge').click()
    await expect(key(old, 'Undo')).toBeVisible()
    expect(await moved()).toEqual([0, 0, 0, 0, 0])
    await page.waitForLoadState('networkidle').catch(() => {})
    await page.reload()
    await expect(cards).toHaveCount(3, { timeout: 60_000 })
    const row = old.getByTestId('chat-thread-card-fold-key')
    await expect(row).toHaveText('Acknowledged')
    await expect(old).toHaveText('Acknowledged')
    await expect(first(page), 'the words it answers fold with it').toBeHidden()
    await row.click()
    await expect(old.getByTestId('chat-thread-card-words')).toHaveText(SAID[0])
    await expect(first(page)).toBeVisible()
    await row.click()
    await expect(first(page)).toBeHidden()
  })

  test(`${w}: what he writes in its field is a bubble on the card`, async ({ page }) => {
    const { cards } = await chat(page, w), now = cards.nth(1), words = `And oil it ${w}`
    await openField(now).click()
    await now.getByRole('textbox').last().fill(words)
    await now.getByRole('textbox').last().press('Enter')
    await expect(now.getByTestId('chat-thread-card-sent')).toContainText(words)
    await expect(now.getByTestId('chat-thread-card-says')).toHaveText('Acknowledged')
    await expect(page.locator('.session-history .session-msg-user').getByText(words, { exact: true }).filter({ visible: true }), 'said once').toHaveCount(1)
    const [sent, field] = [await box(now.getByTestId('chat-thread-card-sent')), await box(openField(now))]
    expect(field.y).toBeGreaterThanOrEqual(sent.y + sent.height)
  })
}
