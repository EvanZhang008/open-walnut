/**
 * His Reply, or his press on an option, reads what he had before him on the card and nothing that came after it: an
 * update that comes between the drawing and his press stays unread, and so does one he put aside until later. Three
 * messages stand in his Request: one he has read nothing of, one put aside, and the question. One more comes after the card was
 * drawn: as he types, behind the card's "1 new" as he presses, and before his page was told of it as he presses. The first folds to Acknowledged, the late one says
 * Needs you with its key, the one put aside stays so, and the same after a reload. The lighter card, made-up garden words.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { firstTurnOver, nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Drawn ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_conversation_status: true, threads_time_view: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const SEEN = 'The walls stand and the door is hung.', ASIDE = 'The window glass comes on Monday.', LATE = 'The roof frame is up since noon.', WORDS = 'Take the lighter one', OTHER = 'Who paints the fence?', OPTIONS = ['Slate', 'Cedar']
const idOf = (k: number) => `th-0f5dacc0000${k}`, askOf = (k: number) => `Slate or cedar for the ${['', 'shed', 'porch', 'barn', 'hut', 'pond', 'well'][k]}?`
const threadOf = (k: number) => {
  const rp = (n: number, name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0f5dacc000${k}${n}`, name, from: 'answer', kind: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
  const ask = askOf(k), askId = `ask-drawn0${k}`, other = { ask: OTHER, askId: `ask-other0${k}`, options: ['Ada', 'Ben'] }, says = 'Slate lasts longer, cedar is lighter.'
  return {
    id: idOf(k), title: `The garden ${['', 'shed', 'porch', 'barn', 'hut', 'pond', 'well'][k]}`, titled: true, by: 'agent', createdAt: at(300), updatedAt: at(100), latest: 'It needs its roof', state: 'needs', ask, askId, needsAt: at(100), user_kind: 'user_own', user_kind_why: 'only he knows',
    options: OPTIONS.map((label, i) => ({ id: `o${i}`, label })), reply: says, replyIs: 'reply', replyAt: at(100),
    messages: [{ id: `tm-0f5dacc000${k}1`, at: at(200), text: 'how far is it', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Build it',
      replies: [rp(1, 'A1', 190, SEEN), rp(2, 'A2', 150, ASIDE, { kind: 'update', from: 'summary', snoozed: { until: at(-600), at: at(120), by: 'human' } }), ...(k > 3 ? [rp(4, 'A0', 180, 'Both have time.', { from: 'ask', kind: 'ask', ...other, undecided: true, keptOpen: at(100) })] : []), rp(3, 'A3', 100, says, { from: 'ask', kind: 'ask', ask, askId, options: OPTIONS })] },],
  }
}
type Stored = { messages: Array<{ replies?: Array<{ text: string; kind: string; acted?: { how: string }; snoozed?: { until: string } }> }> }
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
  await expect.poll(async () => { if ((await threadsOf(api, lead)).some((t) => t.id === idOf(1))) return true; writeLeadThreads(walnutHome, lead, [threadOf(1), threadOf(2), threadOf(3), threadOf(4), threadOf(5), threadOf(6)] as never); return false }, { timeout: 60_000, intervals: [500] }).toBe(true)
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

for (const [k, act] of [[1, 'reply'], [2, 'press'], [3, 'press-untold'], [4, 'words'], [5, 'words-untold'], [6, 'foot']] as const) test(`${act}: what his card had drawn is read, the late one asks him, the one put aside stays aside`, async ({ page }) => {
  const card = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).locator(`[data-testid="org-thread"][data-thread-id="${idOf(k)}"]:not([data-copy])`).first()
  const says = (words: string) => card.getByTestId('org-request-response').filter({ hasText: words })
  const keyOf = (words: string) => says(words).getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true })
  const news = card.getByTestId('thread-light-news'), fields = card.locator('textarea').filter({ visible: true })
  const shot = async (p: Page, name: string) => { if (process.env.MY_OUT) { await p.mouse.move(2, 2); await card.screenshot({ path: `${process.env.MY_OUT}/${act}-${name}.png` }) } }
  const stored = async () => Object.fromEntries((await threadsOf(page.request, lead)).filter((t) => t.id === idOf(k)).flatMap((t) => (t as unknown as Stored).messages.flatMap((m) => (m.replies ?? []).map((r) => [r.text, r.acted?.how ?? (r.snoozed ? 'aside' : 'unread')]))))
  /** He writes once the field has the keys: a letter typed before is lost. */
  const write = async () => {
    const field = card.locator('textarea:focus')
    await expect(field, 'the field has the keys').toHaveCount(1, { timeout: 30_000 })
    await page.keyboard.type(WORDS)
    await expect(field).toHaveValue(WORDS, { timeout: 30_000 })
  }
  /** The late one comes: stored first, then his page is told. */
  const lateComes = async (when: string) => {
    await nodeSays(page.request, lead, idOf(k), { reply: LATE })
    await expect.poll(async () => (await stored())[LATE], { timeout: 60_000 }).toBe('unread')
    await expect(news, when).toHaveText('1 new', { timeout: 60_000 })
  }
  // While `held`, his page is told nothing new: each read of the threads waits.
  let held = false, tell = () => {}
  const told = new Promise<void>((go) => { tell = go })
  await page.route(/\/api\/v1\/tasks\/[^/]+\/threads(\?.*)?$/, async (route) => { if (held && route.request().method() === 'GET') await told; await route.continue() })
  await page.setViewportSize({ width: 1510, height: 1200 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(card).toBeVisible({ timeout: 60_000 })
  const show = card.getByTestId('org-thread-show')
  // Which side is at fault is said by the step that fails: the store, a card drawn folded, or its drawing.
  await expect.poll(async () => (await stored())[SEEN], { message: 'the store has it unread', timeout: 30_000 }).toBe('unread')
  await expect(show.or(keyOf(SEEN)).first(), 'the card is drawn, open or as one line').toBeVisible({ timeout: 30_000 })
  if (await show.count()) await show.first().click()
  await expect(keyOf(SEEN), 'not read').toHaveCount(1, { timeout: 30_000 })
  // He has it before him: what never came on his screen is read by no reply and no press (web/src/components/org/had-on-screen.ts).
  await says(SEEN).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(says(SEEN).locator('xpath=ancestor-or-self::*[@data-not-on-screen]'), 'it was on his screen').toHaveCount(0)
  await shot(page, '0-drawn')
  if (act === 'reply') {
    await card.getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).first().click()
    // sweep-keys: words in a field, and its Enter.
    await write()
    await lateComes('it came as he typed')
    await shot(page, '1-late-came')
    await page.keyboard.press('Enter')
  } else if (act === 'words') {
    await fields.last().click()
    await write()
    await lateComes('it came as he typed')
    await page.keyboard.press('Enter')
  } else if (act === 'foot') {
    await card.getByTestId('org-thread-reply-key').click()
    await write()
    await lateComes('it came as he typed')
    await page.keyboard.press('Enter')
    await shot(page, '1-sent')
  } else if (act === 'words-untold') {
    held = true
    await fields.first().click()
    await write()
    await nodeSays(page.request, lead, idOf(k), { reply: LATE })
    await expect.poll(async () => (await stored())[LATE], { timeout: 60_000 }).toBe('unread')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await threadsOf(page.request, lead)).find((t) => t.id === idOf(k))!.messages.length, { timeout: 60_000 }).toBe(2)
    held = false
    tell()
  } else if (act === 'press-untold') {
    held = true
    await nodeSays(page.request, lead, idOf(k), { reply: LATE })
    await expect.poll(async () => (await stored())[LATE], { timeout: 60_000 }).toBe('unread')
    await expect(news, 'his page is not told yet').toHaveCount(0)
    await card.getByRole('button', { name: 'Cedar', exact: true }).first().click()
    await expect.poll(async () => (await stored())[SEEN], { timeout: 60_000 }).toBe('reply')
    await shot(page, '1-pressed')
    held = false
    tell()
  } else {
    await lateComes('it waits behind its key')
    await expect(says(LATE), 'so he has not seen it').toHaveCount(0)
    await card.getByRole('button', { name: 'Cedar', exact: true }).first().click()
    await expect(keyOf(SEEN), 'read at his press').toHaveCount(0)
    await shot(page, '1-pressed')
    await expect(says(SEEN)).toContainText('Acknowledged')
    await expect(says(ASIDE), 'the one put aside, on the greyed card').toContainText('Snoozed until')
    await expect.poll(async () => (await stored())[SEEN], { timeout: 60_000 }).toBe('reply')
  }
  // His answer in one decision's own field answers that one alone: the other of the Request keeps its options, at once and stored.
  const waits = act === 'words' ? 'Ada' : 'Cedar'
  // Words at the foot of the card name no decision: they answer both, and stand once, as his own message.
  const noneWaits = async (step: string) => {
    await expect(card.getByRole('button', { name: /^(Ada|Cedar)$/ }).filter({ visible: true }).and(page.locator(':enabled')), `${step}: neither question waits`).toHaveCount(0, { timeout: 30_000 })
    await expect(card.getByText(WORDS, { exact: true }).filter({ visible: true }), `${step}: his words, once`).toHaveCount(1)
  }
  const otherWaits = async (step: string) => { if (act === 'foot') await noneWaits(step); else if (k > 3) await expect(card.getByRole('button', { name: waits, exact: true }).filter({ visible: true }), `${step}: the other question waits`).toHaveCount(1, { timeout: 30_000 }) }
  await otherWaits('sent')
  const settled = async (step: string) => {
    await otherWaits(step)
    await expect(says(LATE), `${step}: the late one`).toHaveCount(1, { timeout: 30_000 })
    await expect(keyOf(LATE), `${step}: with its key`).toHaveCount(1)
    await expect(says(LATE), step).toContainText('Needs you')
    await expect(keyOf(SEEN), `${step}: the one he had before him`).toHaveCount(0)
    await expect(says(ASIDE), `${step}: the one put aside`).toContainText('Snoozed until')
  }
  await expect.poll(stored, { timeout: 60_000 }).toMatchObject({ [SEEN]: 'reply', [ASIDE]: 'aside', [LATE]: 'unread' })
  await expect(news.or(says(LATE)).first(), 'the late one is told').toBeVisible({ timeout: 30_000 })
  if (await news.count()) await news.click()
  await settled('filed')
  await shot(page, '2-filed')
  await page.reload()
  await expect(card).toBeVisible({ timeout: 60_000 })
  await settled('drawn anew')
  await shot(page, '3-reloaded')
})
