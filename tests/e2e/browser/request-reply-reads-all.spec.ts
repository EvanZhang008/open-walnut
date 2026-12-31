/**
 * His reply in a Request, from its Reply, a quiet key while a question with a field of its own waits in it (2026-12-28): from his press on, before the server answers, every message of
 * that Request reads "Replied" and his words stand there once; once filed they end the question it asks too, still once
 * (they stood twice, under the question and in the Reply's place, till a reload); another Request keeps its "Needs you".
 * A press on an option of the question reads the Request the same way (2026-12-29: the update over it still asked him to read it).
 * The look with the lighter card off. Real server, real keys, invented garden words.
 */
import { expect, test } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { holdsStill } from './holds-still-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Garden ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: false }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const TH = 'th-0f5cacc00001', ASK = 'Slate or cedar for the roof?', AID = 'ask-roof01', OPTIONS = ['Slate', 'Cedar']
const base = (n: number, name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0f5cacc0000${n}`, name, from: 'answer', kind: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
const A = 'The walls stand and the door is hung.', U = 'The window glass came this morning.', O = 'The path is swept and salted.'
const thread = {
  id: TH, title: 'The garden shed', titled: true, by: 'agent', createdAt: at(300), updatedAt: at(100), latest: 'The shed needs its roof', state: 'needs', ask: ASK, askId: AID, needsAt: at(100), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })),
  messages: [
    { id: 'tm-0f5cacc00001', at: at(200), text: 'how far is the shed', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Build the shed',
      replies: [base(1, 'A1', 190, A), base(2, 'A2', 150, U, { from: 'summary', kind: 'update' }), base(3, 'A3', 100, 'Slate lasts longer, cedar is lighter.', { from: 'ask', kind: 'ask', ask: ASK, askId: AID, options: OPTIONS })] },
    { id: 'tm-0f5cacc00002', at: at(140), text: 'is the path clear', via: 'chat', readsNothing: true, req: 2, round: 'B', asks: 'Clear the path', replies: [base(4, 'B1', 130, O)] },
  ],
}
/** The same card once more, for his press. */
const TH2 = 'th-0f5cacc00002', pressed = JSON.parse(JSON.stringify({ ...thread, id: TH2, title: 'The garden wall' }).replaceAll('0f5cacc0000', '0f5cacc0001').replaceAll(AID, 'ask-roof02')) as typeof thread
pressed.id = TH2
const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(api, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Home ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  sid = await firstTurnOver(api, walnutHome, lead)
  // The lead's own first turn may still be writing its list: the card is there once the server says so.
  await expect.poll(async () => { if ((await threadsOf(api, lead)).some((t) => t.id === TH)) return true; writeLeadThreads(walnutHome, lead, [thread, pressed]); return false }, { timeout: 60_000, intervals: [500] }).toBe(true)
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

const WORDS = 'Then fix the garden gate next'

test('his reply in a Request reads all of it at once, and stands there once', async ({ page }) => {
  const card = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).locator(`[data-testid="org-thread"][data-thread-id="${TH}"]:not([data-copy])`).first()
  const one = card.locator('[data-request][data-n="1"]'), two = card.locator('[data-request][data-n="2"]')
  const shot = async (name: string) => { if (process.env.MY_OUT) await card.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }
  await page.setViewportSize({ width: 1510, height: 1200 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  // His send waits here, so what the page draws by itself is seen before the server's answer.
  let release = () => {}
  const gone = new Promise<void>((ok) => { release = ok })
  await page.routeWebSocket(/.*/, (ws) => { const server = ws.connectToServer(); ws.onMessage((m) => { if (String(m).includes(WORDS)) void gone.then(() => server.send(m)); else server.send(m) }) })
  await loadHome(page)
  await expect(card).toBeVisible({ timeout: 60_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(one.getByText('Needs you').filter({ visible: true })).not.toHaveCount(0)
  await shot('0')

  const reply = one.getByTestId('org-thread-box-reply')
  await expect(reply, 'beside the question it is a key, no second field').toHaveClass(/\bis-key\b/)
  await reply.click()
  await expect(reply.locator('textarea'), 'the field takes its place').toBeFocused()
  // sweep-keys: words in a field, and its Enter.
  await page.keyboard.type(WORDS)
  await page.keyboard.press('Enter')
  const settled = async (step: string, asks = 0) => {
    await expect(one.getByText(WORDS, { exact: true }).filter({ visible: true }), `${step}: his words once`).toHaveCount(1)
    // The question there is the server's to end, so till it answers the question and the Request's name still say it.
    await expect(one.getByText('Needs you').filter({ visible: true }), `${step}: all of it read`).toHaveCount(asks)
    // So does its own Acknowledge, which closes it without choosing; no message he has read keeps one.
    await expect(one.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }), `${step}: no key of a message left`).toHaveCount(asks ? 1 : 0)
    await expect(one.getByTestId('org-thread-decision-ack').filter({ visible: true }), `${step}: the question's own key`).toHaveCount(asks ? 1 : 0)
    await expect(two.getByText('Needs you').filter({ visible: true }), `${step}: the other Request`).not.toHaveCount(0)
    await expect(two.getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()
  }
  const stored = async () => (await threadsOf(page.request, lead)).find((x) => x.id === TH) as unknown as { messages: Array<{ text: string; replies?: Array<{ acted?: { how: string } }> }> }
  await settled('before the server answers', 2)
  expect((await stored()).messages).toHaveLength(2)
  await shot('1')

  release()
  await expect.poll(async () => (await stored()).messages.length, { timeout: 60_000 }).toBe(3)
  // The question he answered is part of the Request now, greyed.
  await expect(one.getByText(ASK, { exact: true })).toBeVisible()
  await settled('filed')
  await shot('2')
  expect((await stored()).messages.map((m) => (m.replies ?? []).map((r) => r.acted?.how))).toEqual([['reply', 'reply', 'reply'], [undefined], []])

  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await settled('drawn anew')
  await shot('3')
})

test('his press on an option reads the rest of its Request at once, and another Request stays', async ({ page }) => {
  const card = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).locator(`[data-testid="org-thread"][data-thread-id="${TH2}"]:not([data-copy])`).first()
  const one = card.locator('[data-request][data-n="1"]'), two = card.locator('[data-request][data-n="2"]')
  const shot = async (name: string) => { if (process.env.MY_OUT) await card.screenshot({ path: `${process.env.MY_OUT}/press-${name}.png` }) }
  await page.setViewportSize({ width: 1510, height: 1200 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(card).toBeVisible({ timeout: 60_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(one.getByText(U, { exact: true })).toBeVisible()
  await shot('0')
  await card.getByRole('button', { name: 'Slate', exact: true }).first().click()
  const settled = async (step: string) => {
    await expect(one.getByText('Needs you').filter({ visible: true }), `${step}: all of it read`).toHaveCount(0)
    await expect(one.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }), `${step}: no key left`).toHaveCount(0)
    await expect(two.getByRole('button', { name: 'Acknowledge', exact: true }), `${step}: the other Request`).toBeVisible()
  }
  await settled('pressed')
  const acts = async () => (((await threadsOf(page.request, lead)).find((x) => x.id === TH2) as unknown as { messages: Array<{ replies?: Array<{ acted?: { how: string } }> }> }).messages).map((m) => (m.replies ?? []).map((r) => r.acted?.how))
  await expect.poll(acts, { timeout: 60_000 }).toEqual([['reply', 'reply', 'choice'], [undefined], []])
  // The word beside the Request's name is held a moment as he presses, so it is read once the list has settled.
  await holdsStill(page, () => settled('filed'), 1_500)
  await shot('1')
  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await settled('drawn anew')
  await shot('2')
})
