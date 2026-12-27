/**
 * Ways a card was kept that left it saying less than it shows (counted 2026-12-27; the shapes here are made up), in the List, by
 * conversation and in time order, wide and at a phone's width:
 *
 *  1. A question kept with a letter, with no choices of its own: "Needs you", and a field his words are sent from.
 *  2. A first post and an answer kept as their text alone: each says whether he read it, with an Acknowledge of its own.
 *  3. A first post beside a question kept open: it says its own reading, and "Needs you" stands on the question.
 *  4. A reply written again after the first post was copied from it: one text, the newest.
 *  5. A card whose line is its question: the question alone says it.
 *
 * Made-up threads only. Stills: LOOK_SHOTS.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'letters_as_threads']
const LETTER = 'th-0f8000000001', ALONE = 'th-0f8000000002', BESIDE = 'th-0f8000000003', TWICE = 'th-0f8000000004', LINE = 'th-0f8000000005'
const Q1 = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper, and oak lasts longer.'
const POST = 'The beds are dug and the soil is in.', OLD = 'The boards come on Monday.', NEW = 'The boards came, and the bed stands.'
const FIRST = 'The hedge is cut on the north side, and the rest waits for a dry day.', NEWEST = 'The hedge is cut on both sides, and the clippings are on the heap.'
const Q3 = 'Pine bark or straw for the paths?', DUG = 'Both paths are dug.', Q5 = 'Shall I order the netting this week?'
let look: Look | undefined, release: RestoreServerFlags | undefined

function threads(now: number): object[] {
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const reply = (id: string, name: string, min: number, text: string, more: object = {}) => ({ id: `rp-0f80000000${id}`, name, kind: 'answer', from: 'answer', text, at: ago(min), filedAt: ago(min), ...more })
  const thread = (id: string, title: string, min: number, more: object) => ({ id, title, titled: true, state: 'answered', createdAt: ago(300), updatedAt: ago(min), messages: [], watched: { by: 'human', at: ago(250) }, ...more })
  const ask = (id: string, min: number, text: string, words: string, more: object = {}) => reply(id, 'A2', min, text, { kind: 'ask', from: 'ask', ask: words, askId: `ask-${id}`, ...more })
  // What he asked before, and has read: a card with numbers of its own is written as it stands (numbered-threads.ts storedThreads).
  const before = (n: number, req: number) => [{ id: `tm-0f80000001${String(n).padStart(2, '0')}`, at: ago(280), text: 'Is the spade back?', via: 'chat', readsNothing: true, req, round: 'A', readAt: ago(270), replies: [reply(`6${n}`, 'A1', 275, 'It is in the shed.', { acted: { how: 'ack', at: ago(270) } })] }]
  const left = { undecided: true, keptOpen: ago(30) }
  const letter = 'lt-0f800000-0000-4000-8000-000000000001'
  return [
    thread(LETTER, 'The raised bed', 9, { messages: before(1, 11), ask: Q1, reply: WHY, replyAt: ago(60), letter: { id: letter, task: 'gone', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] },
      opener: { from: 'letter', ref: letter, text: WHY, at: ago(60), req: 1, round: 'A', id: 'rp-0f8000000010', replies: [reply('11', 'A1', 60, WHY, { kind: 'ask', ask: Q1, ...left })] } }),
    thread(ALONE, 'The new boards', 8, { opener: { from: 'node', text: POST, at: ago(200), req: 2, round: 'A', replies: [] },
      messages: [{ id: 'tm-0f8000000001', at: ago(150), text: 'Which day do the boards come?', via: 'chat', readsNothing: true, req: 3, round: 'A', answer: { text: OLD, at: ago(140) }, replies: [reply('21', 'A1', 40, NEW)] }] }),
    thread(BESIDE, 'The two paths', 7, { messages: before(2, 12), opener: { from: 'node', text: DUG, at: ago(120), req: 4, round: 'A', id: 'rp-0f8000000030', replies: [reply('30', 'A1', 120, DUG, { kind: 'update', from: 'opener' }), ask('31', 120, 'Straw is softer to walk on.', Q3, { options: ['Pine bark', 'Straw'], ...left })] } }),
    thread(TWICE, 'The long hedge', 6, { messages: before(3, 13), reply: NEWEST, replyAt: ago(20), opener: { from: 'node', text: FIRST, at: ago(90), req: 5, round: 'A', id: 'rp-0f8000000040', replies: [reply('40', 'A1', 20, NEWEST, { kind: 'update', from: 'opener' })] } }),
    thread(LINE, 'The pea netting', 5, { messages: before(4, 14), state: 'needs', latest: Q5, latest_at: ago(5), ask: Q5, askId: 'ask-51', needsAt: ago(25), options: [{ id: 'o1', label: 'This week' }, { id: 'o2', label: 'In spring' }], reply: 'The shop has the wide one again.', replyAt: ago(25),
      opener: { from: 'node', text: 'The shop has the wide one again.', at: ago(25), req: 6, round: 'A', id: 'rp-0f8000000050', replies: [reply('51', 'A1', 25, 'The shop has the wide one again.', { kind: 'ask', from: 'ask', ask: Q5, askId: 'ask-51', options: ['This week', 'In spring'] })] } }),
  ]
}

interface Kept { id: string; status5?: { thread: string }; messages: Array<{ text: string }> }
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=200`)).json()) as { threads: Kept[] }).threads.find((t) => t.id === id)!
const ofThread = (page: Page, id: string, view: string) => (view === 'conversation' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${id}"]`))
const message = (el: Locator, words: string) => el.getByTestId('org-request-response').filter({ hasText: words })
const ackOf = (el: Locator) => el.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true })
const field = (el: Locator) => el.locator('textarea, [contenteditable="true"]').filter({ visible: true })

test.afterEach(async ({ request }) => { await release?.(request); release = undefined; await cleanLook(request, look); look = undefined })

for (const width of [1568, 390] as const) for (const view of ['list', 'conversation', 'time'] as const) test(`${width}, ${view}: each card says what is his to do, once, and has the key for it`, async ({ page, request }) => {
  test.setTimeout(180_000)
  look = await seedLook(request, 'What it asks', `${STAMP}${width}${view}`, (() => threads(Date.now())) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, ...LIVE_THREADS_FLAGS, threads_ack_clear: true, threads_reply_is_card: true, letters_as_threads: true })
  await preparePage(page, { width: 1568, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, look.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (view !== 'list') await at(page, 'org-threads-view-time').click()
  if (view === 'conversation') await at(page, 'org-threads-time-conversation').click()
  await framesDrawn(page, 8)
  const show = async (id: string, name: string) => { const c = ofThread(page, id, view); await c.first().scrollIntoViewIfNeeded(); await framesDrawn(page, 4); await shot(page, c.first(), `${view}-${width}-${name}`); return c }

  // By conversation each message stands at its own time, and the older ones are drawn as the end of the list comes near.
  const reach = async (el: Locator) => {
    const end = at(page, 'thread-time-end')
    if (view === 'conversation') await expect.poll(async () => { if (!(await el.count()) && await end.isVisible()) await end.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined); return el.count() }, { timeout: 30_000 }).toBeGreaterThan(0)
    return el
  }

  const letter = await show(LETTER, '1-letter')
  await expect(letter.filter({ hasText: Q1 }).first()).toContainText('Needs you')
  await expect(field(letter).first()).toBeVisible()

  const alone = await show(ALONE, '2-text-alone')
  for (const words of [POST, OLD, NEW]) {
    await expect((await reach(message(alone, words))).first()).toContainText('Needs you')
    await expect(ackOf(message(alone, words)).first()).toBeVisible()
  }
  await ackOf(message(alone, OLD)).first().click()
  await expect(message(alone, OLD).first()).not.toContainText('Needs you')
  for (const words of [POST, NEW]) await expect(message(alone, words).first()).toContainText('Needs you')
  await show(ALONE, '2-one-read')

  const beside = await show(BESIDE, '3-beside-a-question')
  await expect(ackOf(await reach(message(beside, DUG))).first()).toBeVisible()
  await expect(beside.getByRole('button', { name: /^Straw/ }).filter({ visible: true }).or(beside.locator('label').filter({ hasText: /^Straw$/ })).first()).toBeVisible()
  await ackOf(message(beside, DUG)).first().click()
  await expect(message(beside, DUG).first()).not.toContainText('Needs you')
  await expect(beside.filter({ hasText: Q3 }).first()).toContainText('Needs you')
  await expect(field(beside).first(), 'the question is still his to answer').toBeVisible()
  await expect.poll(async () => (await stored(request, BESIDE)).status5?.thread).toBe('decide')
  await show(BESIDE, '3-post-read')

  const twice = await show(TWICE, '4-one-reply')
  await expect(twice.getByText(NEWEST)).toHaveCount(1)
  // What only the older copy says stands once too, under the newest words as the card's earlier note, in that one message.
  await expect(twice.getByText(FIRST)).toHaveCount(1)
  await expect(twice.locator('[data-testid="org-request-response"]').filter({ hasText: NEWEST }).filter({ hasText: 'Earlier on this card' }).filter({ hasText: FIRST })).toHaveCount(1)

  const line = await show(LINE, '5-question-once')
  await expect(line.getByText(Q5)).toHaveCount(1)

  // His own words end the letter's question, and reach its task.
  await field(letter).first().click()
  await page.keyboard.type('Larch, with oak at the corners')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await stored(request, LETTER)).messages.map((m) => m.text), { timeout: 30_000 }).toContain('Larch, with oak at the corners')
  await expect.poll(async () => (await stored(request, LETTER)).status5?.thread, { timeout: 30_000 }).not.toBe('decide')
  await show(LETTER, '1-answered')
})
