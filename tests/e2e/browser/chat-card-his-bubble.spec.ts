/**
 * What he said, on a card in the chat: in his bubble with its time under his words, and the emoji the agent put on it on the bubble's
 * lower left corner, as in the Threads list. An emoji that comes later moves nothing. So it is on the card that reads like a chat
 * (threads_light_card), which says the words it answers too; on today's card his words stand in the bubble alone. Made-up only.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { card, his, leadWith, LIGHT_CHAT_FLAGS, openChat, plain, type ChatRow, type Lead } from './light-chat-page'
import { injectEvent, MOCK_SESSION_ID, takeLine } from './mock-session-harness'
import { framesDrawn } from './thread-close-motion-helpers'
import { numberThreads } from './thread-reply-card-helpers'
import { fetchWholeThreads } from './threads-whole-answer'

const CASES = [1568, 390].flatMap((w) => (['today', 'lighter'] as const).map((look) => ({ w, look }))), UP = '\u{1F44D}'
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ASKED = 'Where does the gate stick?', SAID = ['It sticks at the lower hinge.', 'The new hinge is on.'] as const
const th = (n: number) => `th-0f7c0000000${n}`
let lead: Lead | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  lead = await leadWith(request, `His bubble ${NOW.toString(36)}${process.pid.toString(36)}`, CASES.map((_, n) => ({
    id: th(n), title: `Garden gate ${n}`, titled: true, by: 'agent', latest: 'The new hinge is on', state: 'answered', createdAt: at(60), updatedAt: at(20),
    messages: [{ id: `tm-0f7c0000000${n}`, at: at(40), text: ASKED, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: 1, round: 'A', asks: 'Find where it sticks', asksAbout: 'Made up.', replies: SAID.map((text, i) => ({ id: `rp-0f7c00000${n}0${i}`, name: `A${i + 1}`, kind: 'answer', from: 'answer', placed: true, text, at: at(30 - i * 10), filedAt: at(30 - i * 10) })) }],
  })))
})
test.afterAll(async ({ request }) => { await lead?.stop(request) })

/** From `on` true the agent's emoji is on every message of his in thread `id`, in each read of the page's threads; the store never has it. */
async function reactsWhen(page: Page, id: string, r: { on: boolean }): Promise<void> {
  const cameAt = new Date().toISOString()
  await page.route(`**/api/v1/tasks/${lead!.id}/threads?**`, async (route) => {
    if (!r.on || route.request().method() !== 'GET') return route.fallback()
    const res = await fetchWholeThreads(route), { digest: _digest, ...body } = await res.json() as { digest?: string; threads: Array<{ id: string; messages: Array<{ reactions?: unknown }> }> }
    for (const m of body.threads.find((t) => t.id === id)?.messages ?? []) m.reactions = [{ emoji: UP, at: cameAt }]
    await route.fulfill({ response: res, json: body })
  })
}
/** The emoji lies over the bubble's lower left corner. */
async function onCorner(bubble: Locator): Promise<void> {
  const mark = bubble.locator('.message-reaction')
  await expect(mark).toHaveText(UP)
  const [b, e] = [(await bubble.boundingBox())!, (await mark.boundingBox())!]
  expect([e.x < b.x, e.x + e.width > b.x, e.y < b.y + b.height, e.y + e.height > b.y + b.height], 'over both edges').toEqual([true, true, true, true])
}

for (const [n, { w, look }] of CASES.entries()) test(`${w}, ${look}: his words are in their bubble, with their time and an emoji that comes later where the card reads like a chat, and nothing moves`, async ({ page, request }) => {
  const rows = [his(`hb${n}-u`, at(40), ASKED, th(n)), ...SAID.map((text, i) => card(`hb${n}-a${i}`, at(30 - i * 10), th(n), text, 'state="answered" latest="The new hinge is on"'))]
  const reacts = { on: false }
  const { cards } = await openChat(page, lead!, rows, { width: w, height: w === 390 ? 844 : 1000 }, 2, { ...LIGHT_CHAT_FLAGS, threads_light_card: look === 'lighter' })
  await reactsWhen(page, th(n), reacts)
  const old = cards.nth(0), words = `Oil it too ${n}`
  await old.getByTestId('chat-thread-card-reply').click()
  await old.getByRole('textbox').last().fill(words)
  await old.getByRole('textbox').last().press('Enter')
  const sent = old.getByTestId('chat-thread-card-sent').getByTestId('org-thread-bubble')
  await expect(sent).toContainText(words)
  if (look === 'lighter') await expect(sent.locator('.org-request-when')).toHaveText(/\d{1,2}:\d{2} [AP]M/)
  else await expect(sent.locator('.org-request-when'), 'as it was before the other look came').toHaveCount(0)
  await expect.poll(async () => (await request.get(`/api/v1/tasks/${lead!.id}/threads`)).text(), { message: 'kept by the server' }).toContain(words)
  await expect(sent).not.toHaveAttribute('data-message-id', 'going')
  const bubbles = look === 'lighter' ? [sent, cards.nth(1).getByTestId('chat-thread-card-asked').getByTestId('org-thread-bubble')] : []
  await expect(cards.locator('.message-reactions')).toHaveCount(0)
  const places = () => page.locator('.session-history').evaluate((el) => [...el.querySelectorAll('[data-testid="chat-thread-card"], [data-testid="org-thread-bubble"], [data-testid="chat-thread-card-words"], [data-testid="chat-thread-card-reply"]')].map((x) => { const r = x.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10) }))
  await framesDrawn(page, 30)
  const was = await places()
  reacts.on = true
  await numberThreads(request, lead!.id, th(n))
  for (const b of bubbles) await onCorner(b)
  await framesDrawn(page, 30)
  expect(await places()).toEqual(was)
  if (process.env.LOOK_SHOTS) await page.locator('.session-history').screenshot({ path: `${process.env.LOOK_SHOTS}/his-bubble-${w}-${look}.png`, animations: 'disabled' })
  await page.reload()
  await expect(cards).toHaveCount(2, { timeout: 60_000 })
  for (const b of bubbles) await onCorner(b)
  if (look === 'today') { await expect(sent).toContainText(words); await expect(cards.locator('.message-reactions, .org-request-when')).toHaveCount(0) }
})

/**
 * The rows of the chat that are what he wrote on a card: one is left to the card only where an id both keep says it is that very send.
 * His words on a card, sent to another session, may stand in any longer sentence of his.
 */
test.describe('his rows beside a card', () => {
  const OK = 'ok', LATER = 'Look at the back gate, is it okay to paint it?', OWN = 'Oil the latch tonight', BARE = 'Bring the long ladder', TWO = 'Count the nails'
  const uuid = (n: number) => `0f7c0000-0000-4000-8000-00000000000${n}`, T = 'th-0f7d00000001', T2 = 'th-0f7d00000002', ROSES = 'How are the roses?', WATER = 'Water them tonight', R = (n: number) => `rp-0f7d0000000${n}`
  let own: Lead | undefined
  const msg = (n: number, min: number, text: string, more: object = {}) => ({ id: `tm-0f7d0000000${n}`, at: at(min), text, via: 'chat', by: 'human', sid: MOCK_SESSION_ID, readsNothing: true, req: 1, round: 'A', ...more })
  const rep = (n: number, min: number, text: string) => ({ id: R(n), name: `A${n}`, kind: 'answer', from: 'answer', placed: true, text, at: at(min), filedAt: at(min) })
  const onCard = { via: 'follow-up', fromCard: at(30) }
  test.beforeAll(async ({ request }) => {
    test.setTimeout(300_000)
    own = await leadWith(request, `His rows ${NOW.toString(36)}${process.pid.toString(36)}`, [{
      id: T, title: 'Back gate', titled: true, by: 'agent', latest: 'The hinge is oiled', state: 'answered', createdAt: at(60), updatedAt: at(10),
      messages: [
        msg(1, 36, 'Is the hinge oiled?', { asks: 'Find if it is oiled', replies: [rep(1, 30, 'The hinge is oiled now.')] }),
        { ...msg(2, 20, OK, { ...onCard, sid: 'another-session', key: `qm-u-${uuid(2)}` }), replies: [rep(2, 19, 'Good.')] },
        msg(3, 18, OWN, { ...onCard, key: `qm-u-${uuid(3)}` }), msg(4, 17, BARE, onCard), msg(5, 16, TWO, { ...onCard, key: `qm-u-${uuid(5)}` }),
        msg(6, 10, LATER),
      ],
    }, {
      id: T2, title: 'Roses', titled: true, by: 'agent', latest: 'They are in bud', state: 'answered', createdAt: at(60), updatedAt: at(40),
      messages: [
        msg(7, 50, ROSES, { asks: 'Find how they are', replies: [rep(7, 46, 'They are in bud.')] }),
        { ...msg(8, 44, WATER, { via: 'follow-up', fromCard: at(46), key: `qm-u-${uuid(8)}` }), replies: [rep(8, 43, 'I water them at six.')] },
      ],
    }])
  })
  test.afterAll(async ({ request }) => { await own?.stop(request) })
  const rows = (): ChatRow[] => {
    const joined = his(uuid(6), at(16), `${TWO}\nAnd sweep the path`, T)
    return [his('hr-u1', at(36), 'Is the hinge oiled?', T), card('hr-a1', at(30), T, 'The hinge is oiled now.', 'state="answered" latest="The hinge is oiled"'),
      his(uuid(3), at(18), OWN, T), his('hr-u4', at(17), BARE, T), { row: { ...joined.row, mergedUuids: [uuid(5)] } }, his('hr-u6', at(10), LATER, T), plain('hr-p', at(8), 'I look at it now.')]
  }
  /** A card he is through with, his reply on it answered: one row as the page first draws it. */
  const through = (): ChatRow[] => [his('hr-u7', at(50), ROSES, T2), card('hr-a7', at(46), T2, 'They are in bud.', 'state="answered" latest="They are in bud"'),
    his(uuid(8), at(44), WATER, T2), plain('hr-p8', at(43), 'I water them at six.'), his('hr-u9', at(41), 'And the lawn?'), plain('hr-p9', at(40), `It is short.${'\n\nThe soil in the next row is a little drier, and the mulch there is thin.'.repeat(16)}`)]
  const row = (page: Page, id: string) => page.locator(`.session-history [data-msg-role="user"][data-message-id="${id}"]`)

  for (const w of [1568, 390]) test(`${w}: only the very send the card says leaves the chat; a longer sentence with its letters, one with no id and one joined with another stay`, async ({ page }) => {
    const { cards } = await openChat(page, own!, rows(), { width: w, height: w === 390 ? 844 : 1000 }, 1), c = cards.first()
    if (await c.getAttribute('data-handled') === 'shut') await c.getByTestId('chat-thread-card-fold-key').click()
    await expect(c.getByTestId('chat-thread-card-sent')).toContainText(OWN)
    await expect(row(page, uuid(3)), 'the card says it').toBeHidden()
    for (const id of ['hr-u6', 'hr-u4', uuid(6)]) await expect(row(page, id), id).toBeVisible()
  })

  const folded = (c: Locator) => expect(c).toHaveAttribute('data-handled', 'shut')
  /** One row from the start, or by his press where its threads came late (chat-card-handled.tsx LATE_MS). */
  const fold = async (c: Locator) => { await expect(c.getByText('Acknowledged', { exact: true })).toBeVisible({ timeout: 60_000 }); if (await c.getAttribute('data-handled') !== 'shut') await c.getByTestId('chat-thread-card-says').click(); await folded(c) }
  test('the card folded, no row of his it said comes into the chat, and a jump to one goes to his words on the card, opened and marked', async ({ page }) => {
    const all = through(), { cards, hist } = await openChat(page, own!, all, { width: 1568, height: 1000 }, 1), c = cards.first()
    await fold(c)
    await expect(row(page, uuid(8)), 'on the folded card').toBeHidden()
    await expect(row(page, 'hr-u7'), 'the words it answers').toBeHidden()
    const jump = (id: string) => hist.evaluate((el, messageIndex) => el.dispatchEvent(new CustomEvent('expand-to-message', { detail: { messageIndex } })), all.findIndex((r) => r.row.msgId === id))
    await jump(uuid(8))
    const mine = c.getByTestId('chat-thread-card-sent').locator('[data-message-id="tm-0f7d00000008"]')
    await expect(mine).toHaveClass(/user-messages-highlight/)
    await expect(mine).toBeInViewport({ ratio: 1 })
    await c.getByTestId('chat-thread-card-fold-key').click()
    await folded(c)
    await expect(row(page, uuid(8))).toBeHidden()
    await jump('hr-u7')
    await expect(row(page, 'hr-u7')).toBeInViewport({ ratio: 0.9 })
    await expect(row(page, 'hr-u9'), 'one the chat draws, as ever').toBeVisible()
    await jump('hr-u9')
    await expect(row(page, 'hr-u9')).toBeInViewport({ ratio: 0.9 })
  })

  test('words sent from the card have their row in the chat while they wait in the queue, with its keys, and none once they arrived', async ({ page }) => {
    const { cards } = await openChat(page, own!, through().filter((r) => r.row.msgId !== uuid(8)), { width: 1568, height: 1000 }, 1), c = cards.first(), id = `qm-u-${uuid(8)}`
    await fold(c)
    await c.getByTestId('chat-thread-card-fold-key').click()
    await expect(c.getByTestId('chat-thread-card-sent')).toContainText(WATER)
    await injectEvent(page, 'session:message-queued', { sessionId: MOCK_SESSION_ID, messageId: id, message: WATER, threadId: T2, enqueuedAt: new Date().toISOString() })
    const queued = page.locator(`.session-history [data-queue-id="${id}"]`)
    await expect(queued).toBeAttached()
    await expect(queued.getByRole('button', { name: 'Delete' })).toBeVisible()
    await expect(queued.getByRole('button', { name: 'Edit' })).toBeVisible()
    await takeLine(page, id)
    await injectEvent(page, 'session:messages-delivered', { sessionId: MOCK_SESSION_ID, count: 1, messageIds: [id], turnGen: 1 })
    await expect(queued).toBeHidden()
    await expect(c.getByTestId('chat-thread-card-sent')).toContainText(WATER)
  })

  test('half-written words hold the card open: no press on "Acknowledged" folds it over them', async ({ page }) => {
    const { cards } = await openChat(page, own!, through(), { width: 1568, height: 1000 }, 1), c = cards.first()
    await fold(c)
    await c.getByTestId('chat-thread-card-fold-key').click()
    await c.getByTestId('chat-thread-card-reply').click()
    const field = c.getByRole('textbox').last()
    await field.fill('And the other')
    await c.getByTestId('chat-thread-card-fold-key').click()
    await framesDrawn(page, 10)
    await expect(field).toBeVisible()
    await expect(field).toHaveValue('And the other')
    await field.fill('')
    await c.getByTestId('chat-thread-card-fold-key').click()
    await folded(c)
  })
})
