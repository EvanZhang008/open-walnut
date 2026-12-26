/**
 * Words stored as a reply stand where that reply is stored, once (web/src/components/org/request-stored-words.ts), on cards kept
 * from when an answer also had a place on his message, in the List and by conversation:
 *
 *  1. An answer stays under its own question; a later one whose old place holds the same words says "No reply yet".
 *  2. Stored as a reply of two questions, it stands under the newest, and the other keeps its "On it." and says "Answered with Request 2".
 *  3. One more paragraph than the decision has, in the old place, is said once, with the decision.
 *  4. The first post of a thread and the question it came with are one box.
 *  5. An answer no reply holds yet is drawn, beside the older one that is a reply.
 *  6. As 2, of two messages with no title, so no number: the other names his own message that has the answer, never "Acknowledged" over nothing.
 *  7. A reply he has not read stands under its own message with its key, though the first post said the very same words long before.
 *
 * Made-up threads only. Stills: LOOK_SHOTS.
 */
import { expect, test, type Page } from '@playwright/test'
import { answerMark } from '../../../src/core/org/answer-mark'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const MOVED = 'th-0f8000000001', BOTH = 'th-0f8000000002', ASKED = 'th-0f8000000003', OPENED = 'th-0f8000000004', NEWER = 'th-0f8000000005', NAMELESS = 'th-0f8000000006', AGAIN = 'th-0f8000000007'
const TRAYS = 'Six trays fit on the south shelf, and the north shelf takes four more.', HOSE = 'The hose by the shed has a new washer, and both taps are dry.'
const NEWS = 'I measured both shelves this morning, and the south one is a hand wider than we thought.', WHY = 'The south shelf warms first. The north one stays cool until June.'
const SEEDS = 'The seeds came on Monday, and all of them are dry.', LATER = 'Two of the packets were wet after all, so I ordered them again.'
const DRY_WORDS = 'The path is dry again, and the gate shuts.', ROOF = 'The roof holds, no water came in.'
const POST = 'The shelves are up, and the first trays can go in this week.'
let look: Look | undefined, release: RestoreServerFlags | undefined

function threads(now: number): object[] {
  const ago = (min: number, s = 0) => new Date(now - min * 60_000 + s * 1000).toISOString()
  let n = 0
  const id = (p: string) => `${p}-0f80000001${String(++n).padStart(2, '0')}`
  const said = (name: string, when: string, text: string, more: object = {}) => ({ name, id: id('rp'), at: when, filedAt: when, kind: 'answer', text, from: 'answer', placed: true, ...more })
  const told = (name: string, when: string) => said(name, when, 'On it.', { kind: 'update', told: true, acted: { how: 'told', at: when } })
  // What the old place holds is filed already: the store never files it again.
  const his = (req: number, min: number, text: string, more: { answer: { at: string; text: string; interim?: true; part?: true }; replies?: object[] }) => ({ id: id('tm'), at: ago(min), text, via: 'chat', readsNothing: true, req, round: 'A', asks: text, answerFiled: answerMark(more.answer), ...more })
  const thread = (tid: string, title: string, min: number, more: object) => ({ id: tid, title, titled: true, state: 'answered', createdAt: ago(200), updatedAt: ago(min), messages: [], ...more })
  const ask = (when: string, askId: string) => said('A9', when, WHY, { kind: 'ask', from: 'ask', ask: 'Which shelf first?', askId, options: ['South', 'North'] })
  const needs = (when: string, askId: string) => ({ state: 'needs', ask: 'Which shelf first?', askId, needsAt: when, options: [{ id: 'o1', label: 'South' }, { id: 'o2', label: 'North' }], reply: WHY, replyAt: when })
  return [
    thread(MOVED, 'Trays and water', 20, { messages: [
      his(1, 90, 'How many trays fit?', { answer: { text: 'On it.', at: ago(80), interim: true }, replies: [told('A1', ago(80)), said('A2', ago(20), TRAYS)] }),
      his(2, 60, 'Who waters on Friday?', { answer: { text: TRAYS, at: ago(20, 1), part: true } }),
    ] }),
    thread(BOTH, 'The hose', 18, { messages: [
      his(3, 90, 'Is the hose mended?', { answer: { text: HOSE, at: ago(18), part: true }, replies: [told('A1', ago(80)), said('A2', ago(18), HOSE)] }),
      his(4, 60, 'Do the taps still drip?', { answer: { text: HOSE, at: ago(18, 1), part: true }, replies: [said('A1', ago(18, 1), HOSE)] }),
    ] }),
    thread(ASKED, 'Which shelf', 10, { ...needs(ago(10), 'ask-shelf-one'), messages: [
      his(5, 90, 'Can the trays go in?', { answer: { text: `${WHY}\n\nI would start with the south one.`, at: ago(10), part: true }, replies: [told('A1', ago(80)), said('A2', ago(30), NEWS, { kind: 'update', from: 'summary' }), ask(ago(10), 'ask-shelf-one')] }),
    ] }),
    thread(OPENED, 'The new shelves', 8, { ...needs(ago(8), 'ask-shelf-two'), opener: { id: id('rp'), from: 'node', text: POST, at: ago(8), req: 6, round: 'A', replies: [said('A1', ago(8), POST, { kind: 'update', from: 'opener' }), ask(ago(8), 'ask-shelf-two')] } }),
    thread(NEWER, 'The seeds', 15, { messages: [
      his(7, 90, 'Did the seeds come?', { answer: { text: LATER, at: ago(15), part: true }, replies: [said('A1', ago(70), SEEDS)] }),
    ] }),
    thread(NAMELESS, 'The path', 14, { messages: [
      { ...his(8, 90, 'is the path dry', { answer: { text: DRY_WORDS, at: ago(14), part: true }, replies: [said('A1', ago(14), DRY_WORDS)] }), asks: undefined },
      { ...his(9, 60, 'and the gate', { answer: { text: DRY_WORDS, at: ago(14, 1), part: true }, replies: [said('A1', ago(14, 1), DRY_WORDS)] }), asks: undefined },
    ] }),
    thread(AGAIN, 'The shed roof', 12, { opener: { id: id('rp'), from: 'node', text: ROOF, at: ago(190), req: 10, round: 'A', replies: [said('A1', ago(190), ROOF, { kind: 'update', from: 'opener', acted: { how: 'ack', at: ago(180) } })] }, messages: [
      his(11, 90, 'Does the roof hold?', { answer: { text: 'I look after the rain.', at: ago(80), part: true }, replies: [said('A1', ago(80), 'I look after the rain.', { acted: { how: 'ack', at: ago(70) } }), said('A2', ago(12), ROOF)] }),
    ] }),
  ]
}

const drawn = (page: Page, id: string, view: string) => (view === 'time' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${id}"]`))

test.afterEach(async ({ request }) => { await release?.(request); release = undefined; await cleanLook(request, look); look = undefined })

for (const width of [1568, 390]) for (const view of ['list', 'time']) test(`${width}, ${view}: a stored answer stands under its own question, once`, async ({ page, request }) => {
  test.setTimeout(180_000)
  look = await seedLook(request, 'Stored words', `${STAMP}${width}${view}`, (() => threads(Date.now())) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_ack_clear: true })
  await preparePage(page, { width: 1568, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, look.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (view === 'time') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-conversation').click() }
  await framesDrawn(page, 8)
  const show = async (id: string, name: string) => { const c = drawn(page, id, view); await c.first().scrollIntoViewIfNeeded(); await framesDrawn(page, 2); await shot(page, at(page, 'org-threads').first(), `${view}-${width}-${name}`); return c }
  const saysOnce = async (id: string, words: string) => expect.poll(async () => (await drawn(page, id, view).allInnerTexts()).join('\n').split(words).length - 1, words).toBe(1)

  await show(ASKED, '3-decision')
  await saysOnce(ASKED, 'The south shelf warms first.')
  await saysOnce(ASKED, NEWS)
  await saysOnce(ASKED, 'I would start with the south one.')
  await expect(drawn(page, ASKED, view).filter({ has: page.locator('.is-decision') }).first()).toContainText('I would start with the south one.')

  await show(NEWER, '5-newer')
  await saysOnce(NEWER, SEEDS)
  await saysOnce(NEWER, LATER)

  await show(AGAIN, '7-same-words')
  const roof = drawn(page, AGAIN, view).locator('[data-request]').filter({ hasText: 'Does the roof hold?' })
  await expect(roof.getByTestId('org-request-response').filter({ hasText: ROOF }).getByRole('button', { name: 'Acknowledge', exact: true })).toBeVisible()

  const opened = await show(OPENED, '4-first-post')
  await saysOnce(OPENED, POST)
  await expect(opened.locator('.is-decision')).toContainText(POST)
  await expect(opened.locator('.is-decision')).toContainText('The south shelf warms first.')

  // What waits for no act of his is under the line of the rest, by conversation.
  const rest = at(page, 'thread-time-rest'), end = at(page, 'thread-time-end')
  if (view === 'time') {
    await expect.poll(async () => { if (await end.isVisible()) await end.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined); return rest.isVisible() }, { timeout: 30_000 }).toBe(true)
    await rest.click()
  }
  const under = (id: string, asked: string) => drawn(page, id, view).locator('[data-request]').filter({ hasText: asked })
  await show(MOVED, '1-own-question')
  await expect(under(MOVED, 'How many trays fit?')).toContainText(TRAYS)
  await expect(under(MOVED, 'How many trays fit?')).toContainText('Needs you')
  await expect(under(MOVED, 'Who waters on Friday?')).toContainText('No reply yet')
  await saysOnce(MOVED, TRAYS)

  await show(BOTH, '2-two-questions')
  await expect(under(BOTH, 'Do the taps still drip?')).toContainText(HOSE)
  await saysOnce(BOTH, HOSE)
  // Through with it: one line, till he opens it.
  const other = view === 'time' ? drawn(page, BOTH, view).filter({ hasText: 'Is the hose mended?' }) : under(BOTH, 'Is the hose mended?')
  await other.getByRole('button', { name: /Is the hose mended\?/ }).first().click()
  await expect(other).toContainText('Answered with Request 2')
  await expect(other).toContainText('On it.')
  await show(BOTH, '2-two-questions-open')
  // With no title on either, the one without the answer says which message of his has it.
  await show(NAMELESS, '6-no-number')
  await saysOnce(NAMELESS, DRY_WORDS)
  const first = view === 'time' ? drawn(page, NAMELESS, view).filter({ hasText: 'is the path dry' }) : under(NAMELESS, 'is the path dry')
  await first.getByRole('button', { name: /is the path dry/ }).first().click()
  await expect(first).toContainText('Answered with your message \u201cand the gate\u201d')
  await show(NAMELESS, '6-no-number-open')
  // One press reads both of the stored replies.
  await under(BOTH, 'Do the taps still drip?').getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).first().click()
  await expect.poll(async () => {
    const kept = ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=200`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ acted?: unknown }> }> }> }).threads
    return kept.find((t) => t.id === BOTH)!.messages.flatMap((m) => (m.replies ?? []).map((r) => !!r.acted))
  }).not.toContain(false)
})
