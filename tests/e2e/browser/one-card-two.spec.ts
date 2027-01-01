/**
 * Two questions of one thread on a card (web/src/components/org/OneCardView.tsx), and a long thread of several Requests. Real server,
 * real keys, invented garden threads.
 *
 *  1. Back on the first of two: its pick takes another number while the other question waits, and the other keeps its numbers.
 *  2. The newer answered, then the older, and the older taken back: it asks him again on this card at once.
 *  3. Once what he chose has folded to a line, Back shows it.
 *  4. 0 and V belong to the Request he reads, also where its field is not in sight yet.
 *  5. A pick under a long answer whose beginning was never on his screen leaves that answer unread, in both ways.
 *  6. A pick the server refused says why in the foot and on its card.
 *  7. Another pick on the first of two questions takes one line in the foot, with its Undo, and Z is that Undo.
 *  8. Room made on a card for the field he writes in goes with that card.
 *  9. Back on one of two: 0 is no field of the other question, and his words leave that one open.
 * 10. Stepped off the card and back, Back shows what he chose, with its numbers.
 * 11. An answer over a question he answers stays over it.
 *
 * Stills: LOOK_SHOTS (thread-look-helpers.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { armHold, holdSends } from './chat-card-send-hold'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { shot } from './thread-look-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
const WIDTHS = [1440, 390] as const
type Width = (typeof WIDTHS)[number]
const leads = new Map<Width, { project: string; id: string; made: string[] }>()
const idOf = (w: Width, n: number) => `th-0f${w === 390 ? 'b' : 'a'}${n}00000000`
const LINES = Array.from({ length: 9 }, (_, n) => `Row ${n + 1} was walked from the wall to the lane, and each tree on it was looked at twice.`).join('\n\n')
/** An answer that goes out to people: it waits before it goes, with an Undo. */
const OUT = { userKind: 'outward', userKindWhy: 'The test plays an answer that goes out' }
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  for (const w of WIDTHS) {
    const project = `One card two ${w} ${STAMP}`, made: string[] = [], k = w === 390 ? 'b' : 'a'
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    leads.set(w, { project, id: lead, made })
    const reply = (t: number, n: number, min: number, o: object) => ({ id: `rp-0f00000${k}${t}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, ...o })
    const asks = (t: number, n: number, min: number, q: string, options: string[], o: object = {}) => reply(t, n, min, { kind: 'ask', from: 'ask', text: `About it: ${q}`, ask: q, askId: `ak-0f00000${k}${t}${n}`, options, ...o })
    const req = (t: number, n: number, min: number, words: string, replies: object[]) => ({ id: `tm-0f00000${k}${t}${n}`, at: ago(min), text: words.toLowerCase(), via: 'chat', readsNothing: true, req: n, round: 'A', asks: words, replies })
    /** The older question stands beside the thread's own. */
    const two = (t: number, title: string, kind: { userKind: string; userKindWhy: string } | object = {}) => ({ id: idOf(w, t), title, titled: true, state: 'needs', createdAt: ago(600), updatedAt: ago(20), ask: 'Which pail?', askId: `ak-0f00000${k}${t}3`, needsAt: ago(20), reply: 'About it: Which pail?', replyAt: ago(20), options: ['The small one', 'The deep one'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes',
      messages: [req(t, 1, 60, 'How are the pails?', [reply(t, 1, 40, { text: 'Nine are whole.' }), asks(t, 2, 30, 'Zinc or wood?', ['Zinc', 'Wood'], { undecided: true, keptOpen: ago(20), ...kind }), asks(t, 3, 20, 'Which pail?', ['The small one', 'The deep one'], kind)])], ...kind })
    /** And another Request of it with an answer he has not read, which keeps the card. */
    const withOther = (n: number, x: Pick<ReturnType<typeof two>, 'title' | 'messages'>) => ({ ...x, messages: [...x.messages, req(n, 2, 15, 'How is the roof?', [reply(n, 4, 12, { text: `The roof holds.\n\n${[LINES, LINES, LINES].join('\n\n')}` })])] })
    /** One question, with an answer over it and one he asked about before. */
    const one = (t: number, title: string) => { const x = two(t, title), m = x.messages[0]!; return { ...x, messages: [{ ...m, replies: m.replies.filter((_, n) => n !== 1) }] } }
    /** Two answers over a question whose answer goes out: the second is far down. */
    const twice = (t: number, title: string) => { const x = two(t, title, OUT), m = x.messages[0]!, [a, , q] = m.replies; return { ...x, messages: [{ ...m, replies: [{ ...a, text: `Nine are whole.\n\n${LINES}` }, reply(t, 4, 30, { text: 'The tenth leaks at the rim.' }), q] }] } }
    /** Two long answers over a question, each kept as its own part of one message: what he has not had on his screen stays unread as he answers, and keeps the card. */
    const over = (t: number, title: string) => { const x = twice(t, title), m = x.messages[0]!, [a, b, q] = m.replies; return { ...x, messages: [{ ...m, via: 'follow-up', inBox: true, answer: { text: 'About it: Which pail?', at: q!.at }, replies: [{ ...a, kind: 'update', text: `Nine are whole.\n\n${LINES}\n\n${LINES}` }, { ...b, kind: 'update', from: 'summary' }, { ...q, from: 'summary', text: `About it: Which pail?\n\n${LINES}\n\n${LINES}` }] }] } }
    /** The question of a Request whose answer is longer than any card. */
    const long = (t: number, title: string) => { const x = one(t, title), m = x.messages[0]!; return { ...x, messages: [{ ...m, replies: m.replies.map((r, n) => (n ? r : { ...r, text: `Nine are whole.\n\n${[LINES, LINES, LINES].join('\n\n')}` })) }] } }
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      two(1, 'The yard'), two(17, 'The quay'), two(18, 'The weir'), two(2, 'The cellar'), two(3, 'The barn'), two(4, 'The attic'), withOther(5, two(5, 'The stable')), withOther(6, two(6, 'The garage')), two(9, 'The porch', OUT), two(10, 'The pier', OUT), two(21, 'The sluice', OUT), two(22, 'The wharf', OUT), one(11, 'The fence'), one(12, 'The ditch'), withOther(13, one(13, 'The stile')),
      long(14, 'The ford'), long(15, 'The mill'), one(16, 'The moat'), long(19, 'The dyke'), long(20, 'The lock'), twice(23, 'The gully'), twice(24, 'The gate'), one(25, 'The pump'), one(26, 'The tap'), one(27, 'The hose'), two(28, 'The cove'), two(29, 'The shoal'), two(30, 'The reef'), two(31, 'The brook'), over(32, 'The dam'), over(33, 'The dune'),
      { id: idOf(w, 7), title: 'The long row', titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: Array.from({ length: 5 }, (_, n) => req(7, n + 1, 90 - n * 5, `How is part ${n + 1}?`, [reply(7, n + 1, 60 - n * 5, { text: `Part ${n + 1} is dug.\n\n${LINES}\n\n${LINES}` })])) },
      { id: idOf(w, 8), title: 'The lawn', titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: [req(8, 1, 90, 'How is the lawn?', [reply(8, 1, 60, { text: 'It was cut.' })])] },
    ] }))
    await startNode(request, lead)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(request, id) })

const thing = (page: Page) => at(page, 'one-card-list')
const still = (page: Page, name: string, w: Width) => shot(page, at(page, 'org-threads').first(), `${w}-${name}`)
async function open(page: Page, w: Width, way: 'thread' | 'request'): Promise<void> {
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, leads.get(w)!.project, idOf(w, 8))
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  await at(page, `org-threads-card-${way}`).click()
  await framesDrawn(page, 40)
}
const option = (page: Page, label: string) => thing(page).locator('.org-answer-options button').filter({ hasText: label }).last()
const go = (page: Page, title: string, has: string) => expect(async () => { const on = await thing(page).innerText(); if (!on.includes(title) || !(await option(page, has).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30) } expect(await thing(page).innerText()).toContain(title); expect(await option(page, has).count()).toBe(1) }).toPass({ timeout: 60_000 })
const numbersOf = (page: Page, label: string) => option(page, label).evaluate((b) => b.closest('.org-answer-options')!.hasAttribute('data-picks'))
const said = async (request: APIRequestContext, w: Width, n: number) => ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === idOf(w, n))!.messages.map((m) => m.text)

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  for (const [n, title, way] of [[1, 'The yard', 'thread'], [2, 'The cellar', 'request']] as const) test(`back on the first of two questions: another number changes it, and the other keeps its own (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await expect.poll(() => numbersOf(page, 'The small one'), { message: 'the other waits: the numbers are its' }).toBe(true)
    await expect(at(page, 'one-card-back').last()).toHaveText('Back')
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'Wood'), { message: 'he came back to change it' }).toBe(true)
    await still(page, `t-back-${way}`, w)
    await page.keyboard.press('2')
    await expect(option(page, 'Wood')).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Wood')
    await expect.poll(() => numbersOf(page, 'The small one'), { message: 'and the other has its numbers again' }).toBe(true)
    // The keys of what his press brought do nothing for a moment: a second quick press was made for the one before.
    await framesDrawn(page, 40)
    // A number picks only what is in his sight, and first brings the rest there.
    await option(page, 'The deep one').scrollIntoViewIfNeeded()
    await page.keyboard.press('1')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
  })

  for (const [n, title, way] of [[17, 'The quay', 'thread'], [18, 'The weir', 'request']] as const) test(`back before the page has read his pick: the numbers are never the other question's (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    // Each read of the threads comes late, so his pick is taken long before the page knows it stands.
    await page.route(/\/api\/v1\/tasks\/[^/]+\/threads/, async (r) => { if (r.request().method() === 'GET') await new Promise((go) => setTimeout(go, 3_000)); await r.fallback() })
    await option(page, 'Zinc').click()
    await expect(at(page, 'one-card-back').last()).toHaveText('Back')
    await page.keyboard.press('z')
    await framesDrawn(page, 2)
    const wrong = await thing(page).evaluate(async (el) => {
      const has = (label: string) => [...el.querySelectorAll('.org-answer-options')].some((x) => x.hasAttribute('data-picks') && x.textContent!.includes(label))
      let other = 0
      for (let n = 0; n < 900 && !has('Wood'); n++) { if (has('The small one')) other++; await new Promise((go) => requestAnimationFrame(go)) }
      return { other, his: has('Wood') }
    })
    expect(wrong).toEqual({ other: 0, his: true })
    await page.keyboard.press('2')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Wood')
  })

  for (const [title, way] of [['The barn', 'thread'], ['The attic', 'request']] as const) test(`the older of two questions taken back asks him again on this card (${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await framesDrawn(page, 60)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await framesDrawn(page, 60)
    await page.keyboard.press('z')
    await framesDrawn(page, 60)
    await still(page, `t-older-${way}`, w)
    await expect(thing(page)).toContainText(title)
    await expect(option(page, 'Zinc'), 'the question is on its card').toBeVisible()
    await expect.poll(() => numbersOf(page, 'Zinc')).toBe(true)
    await page.keyboard.press('2')
    await expect(at(page, 'one-card-did')).toContainText('Chose Wood')
  })

  for (const [title, way] of [['The porch', 'thread'], ['The pier', 'request']] as const) test(`the older taken back while both wait to go: it asks him again on this card at once (${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await expect(at(page, 'one-card-goes').first()).toBeVisible()
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await framesDrawn(page, 30)
    await still(page, `t-both-wait-${way}`, w)
    await page.keyboard.press('z')
    await framesDrawn(page, 60)
    await still(page, `t-both-back-${way}`, w)
    await expect(option(page, 'Zinc'), 'the question is on its card').toBeVisible()
    await expect.poll(() => numbersOf(page, 'Zinc')).toBe(true)
  })

  for (const [n, title, way] of [[21, 'The sluice', 'thread'], [22, 'The wharf', 'request']] as const) test(`another pick on the first of two takes one line, and Z takes it back (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 40_000 }).toContain('Zinc')
    await expect(at(page, 'one-card-back').last()).toHaveText('Back')
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
    await page.keyboard.press('2')
    const did = at(page, 'one-card-did')
    await expect(did).toContainText('Chose Wood')
    await framesDrawn(page, 60)
    await still(page, `t-changed-${way}`, w)
    await expect(did.getByText('Chose Wood')).toHaveCount(1)
    await page.keyboard.press('z')
    await framesDrawn(page, 60)
    await expect(did, 'nothing says what he took back').not.toContainText('Chose Wood')
    await expect(option(page, 'Zinc')).toHaveAttribute('data-chosen', 'true')
    await expect(did, 'the pick before is the last he did again').toContainText('Chose Zinc')
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'Wood'), { message: 'and Back leads to it' }).toBe(true)
    // Longer than it would have waited.
    await page.waitForFunction((since) => performance.now() - since > 12_000, await page.evaluate(() => performance.now()))
    expect(await said(request, w, n)).not.toContain('Wood')
  })

  for (const [n, title, way] of [[11, 'The fence', 'thread'], [12, 'The ditch', 'request']] as const) test(`back on what he chose: the answer he had read over it stays read (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    await framesDrawn(page, 60)
    await page.keyboard.press('z')
    await framesDrawn(page, 60)
    await expect(thing(page)).toContainText(title)
    await expect(option(page, 'The small one')).toHaveAttribute('data-chosen', 'true')
    await still(page, `t-read-${way}`, w)
    await expect(thing(page).getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(0)
  })

  for (const [n, title, way] of [[28, 'The cove', 'thread'], [29, 'The shoal', 'request']] as const) test(`back on one of two questions: 0 writes to neither but its Request (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await framesDrawn(page, 60)
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
    await page.keyboard.press('0')
    await framesDrawn(page, 30)
    await page.keyboard.type('ask the smith first', { delay: 15 })
    await still(page, `t-words-${way}`, w)
    await page.keyboard.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('ask the smith first')
    await framesDrawn(page, 90)
    await still(page, `t-words-sent-${way}`, w)
    const row = ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; ask?: string }> }).threads.find((t) => t.id === idOf(w, n))!
    await expect(at(page, 'one-card-over'), 'his own words are no one else\'s').toHaveCount(0)
    await expect(at(page, 'one-card-did').locator('.one-card-did-one')).toContainText('Sent')
    expect(row.ask, 'the other question is his to answer still').toBe('Which pail?')
  })

  for (const [n, title, way] of [[30, 'The reef', 'thread'], [31, 'The brook', 'request']] as const) test(`stepped off the card and back, Back shows his pick with its numbers (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowRight')
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowLeft')
    await framesDrawn(page, 60)
    await still(page, `t-off-${way}`, w)
    await page.keyboard.press('z')
    await expect(option(page, 'Zinc')).toHaveAttribute('data-chosen', 'true')
    await expect(option(page, 'Zinc')).toBeInViewport()
    await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
    await still(page, `t-off-back-${way}`, w)
  })

  for (const [title, way] of [['The dam', 'thread'], ['The dune', 'request']] as const) test(`what was said before a question stays over it once he answered (${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    const order = async () => { const on = await thing(page).innerText(); return ['Nine are whole.', 'The tenth leaks at the rim.', 'The deep one'].map((x) => on.indexOf(x)) }
    const inOrder = async () => { const at = await order(); expect(at).toEqual([...at].sort((a, b) => a - b)); expect(at[0]).toBeGreaterThan(-1) }
    await inOrder()
    await page.keyboard.press('0')
    await page.keyboard.type('half a sentence', { delay: 15 })
    await page.keyboard.press('Enter')
    await expect(thing(page).getByText('half a sentence').first()).toBeVisible()
    await framesDrawn(page, 90)
    await still(page, `t-over-${way}`, w)
    await inOrder()
  })

  test('0 and V are the field of the Request he reads', async ({ page }) => {
    await open(page, w, 'thread')
    await expect(async () => { if (!(await thing(page).innerText()).includes('Part 1 is dug.')) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30) } expect(await thing(page).innerText()).toContain('Part 1 is dug.') }).toPass({ timeout: 60_000 })
    for (const n of [3, 4]) {
      await thing(page).getByText(`Part ${n} is dug.`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await framesDrawn(page, 40)
      const of = (cap: string) => thing(page).locator(`[data-cap="${cap}"]`).evaluate((el) => el.closest('.org-thread-box.is-request')?.textContent?.match(/Part (\d) is dug/)?.[1] ?? '?')
      await expect.poll(() => of('0')).toBe(`${n}`)
      await expect.poll(() => of('v')).toBe(`${n}`)
    }
  })

  test('the newer answered and the rest read: Enter is the Acknowledge of the one that waits', async ({ page }) => {
    await open(page, w, 'thread')
    await go(page, 'The garage', 'Zinc')
    await option(page, 'The small one').click()
    await framesDrawn(page, 60)
    await go(page, 'The garage', 'Zinc')
    const roof = thing(page).locator('.org-thread-box.is-request').filter({ hasText: 'The roof holds.' }).getByRole('button', { name: 'Acknowledge', exact: true }).first()
    await roof.scrollIntoViewIfNeeded()
    await roof.click()
    await framesDrawn(page, 60)
    await still(page, 't-last-waits', w)
    await expect(option(page, 'Zinc')).toBeVisible()
    await expect.poll(() => numbersOf(page, 'Zinc')).toBe(true)
    await expect(thing(page).locator('[data-testid="org-thread-decision-ack"][data-cap="enter"]')).toHaveCount(1)
  })

  for (const [n, title, way] of [[14, 'The ford', 'thread'], [15, 'The mill', 'request']] as const) test(`a pick under an answer whose beginning he has not had leaves it unread (${way})`, async ({ page, request }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await framesDrawn(page, 60)
    await still(page, `t-long-${way}`, w)
    const begun = await thing(page).getByText('Nine are whole.').evaluateAll((all) => all.some((el) => el.getBoundingClientRect().top >= el.closest('[data-testid="one-card-body"]')!.getBoundingClientRect().top))
    await option(page, 'The small one').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    const row = ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ name: string; acted?: unknown }> }> }> }).threads.find((t) => t.id === idOf(w, n))!
    expect(!!row.messages.flatMap((m) => m.replies ?? []).find((r) => r.name === 'A1')!.acted).toBe(begun)
  })

  test('a pick the server refused says why', async ({ page }) => {
    await holdSends(page)
    await open(page, w, 'thread')
    await go(page, 'The moat', 'The small one')
    await armHold(page, 0, 'Not sent: this asks you something else now.')
    await option(page, 'The small one').click()
    await expect(at(page, 'one-card-did')).toContainText('The moat')
    await expect(at(page, 'one-card-did')).toContainText('Not sent: this asks you something else now.')
    await framesDrawn(page, 30)
    await still(page, 't-refused', w)
    const words = at(page, 'one-card-did').locator('.one-card-did-words').last()
    expect(await words.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'whole').toBe(true)
    await page.keyboard.press('z')
    await framesDrawn(page, 30)
    await expect(thing(page), 'and so does its card').toContainText('Not sent: this asks you something else now.')
    await expect(thing(page)).not.toContainText('Not sent. Try again.')
  })

  for (const way of ['thread', 'request'] as const) test(`his typed answer that waits to go takes one line, and Z takes it back (${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, way === 'thread' ? 'The gully' : 'The gate', 'The small one')
    const field = thing(page).locator('.org-thread-box-choices textarea, .org-thread-box-field textarea').last()
    await option(page, 'The deep one').scrollIntoViewIfNeeded()
    await field.fill('neither, they both leak')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowRight')
    await framesDrawn(page, 40)
    await page.keyboard.press('ArrowLeft')
    await framesDrawn(page, 40)
    await field.click()
    await field.press('Enter')
    await framesDrawn(page, 90)
    await still(page, `t-held-${way}`, w)
    const did = at(page, 'one-card-did').locator('.one-card-did-one')
    await expect(did, 'one press, one line').toHaveCount(1)
    await expect(did).toContainText(/Replied.*sends in \d+ s.*Undo/)
    await page.keyboard.press('Escape')
    await page.keyboard.press('z')
    await framesDrawn(page, 60)
    await expect(at(page, 'one-card-goes')).toHaveCount(0)
    await expect(field, 'his words are in their field again').toHaveValue('neither, they both leak')
  })

  for (const [title, way] of [['The pump', 'thread'], ['The tap', 'request'], ['The hose', 'thread']] as const) test(`words sent from the field of a short card: each next card begins at the top (${title}, ${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    const body = at(page, 'one-card-body'), pad = () => body.evaluate((el) => getComputedStyle(el).paddingTop), was = await pad()
    await page.keyboard.press('0')
    await page.keyboard.type('neither, they both leak', { delay: 20 })
    // Less over his field, as an answer there folds: a short card keeps the field in its place by room at the top.
    await thing(page).getByText('Nine are whole.').last().evaluate((el) => { el.closest<HTMLElement>('[data-testid="org-request-response"]')!.style.display = 'none' })
    await expect.poll(pad, { message: 'room for the field he is in' }).not.toBe(was)
    await page.keyboard.press('Enter')
    for (let n = 0; n < 3; n++) {
      await framesDrawn(page, 60)
      await expect.poll(pad, { message: `card ${n} after it` }).toBe(was)
      if (!n) await still(page, `t-top-${title.slice(4)}`, w)
      await page.keyboard.press('ArrowRight')
    }
  })

  for (const way of ['thread', 'request'] as const) test(`his typed answer stands under an older one he has not read, as it was said (${way})`, async ({ page }) => {
    await open(page, w, way)
    await go(page, way === 'thread' ? 'The dyke' : 'The lock', 'The small one')
    await option(page, 'The small one').scrollIntoViewIfNeeded()
    await thing(page).locator('textarea').first().fill('neither, they both leak')
    await thing(page).locator('textarea').first().press('Enter')
    await framesDrawn(page, 60)
    if (!(await thing(page).getByText('neither, they both leak').count())) { await page.keyboard.press('z'); await framesDrawn(page, 60) }
    await still(page, `t-typed-${way}`, w)
    const tops = await thing(page).evaluate((el) => ['Row 9 was walked', 'neither, they both leak'].map((words) => { const all = [...el.querySelectorAll('p, .org-request-words, .org-thread-compact-words, span')].filter((x) => x.textContent!.includes(words) && x.getBoundingClientRect().height > 0); return all.length ? Math.round(all.at(-1)!.getBoundingClientRect().top) : null }))
    expect(tops.every((y) => y !== null)).toBe(true)
    expect(tops[0]).toBeLessThan(tops[1]!)
  })

  for (const [title, how] of [['The stable', 'in a Request that stands'], ['The stile', 'with its whole Request']] as const) test(`what he chose has folded ${how}: Back opens that line and no other`, async ({ page }) => {
    await open(page, w, 'thread')
    if (title === 'The stable') {
      await go(page, title, 'Zinc')
      await option(page, 'Zinc').click()
      await framesDrawn(page, 60)
    }
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await framesDrawn(page, 60)
    await expect(thing(page), 'the long answer he has not read keeps it').toContainText(title)
    await expect(option(page, 'The small one'), 'handled: a line after its minute').toHaveCount(0, { timeout: 100_000 })
    await expect(at(page, 'one-card-back').last()).toHaveText('Back')
    const shut = thing(page).locator('.light-opening-key[aria-expanded="false"]'), had = await shut.count()
    await page.keyboard.press('z')
    await expect(option(page, 'The small one')).toBeVisible()
    await expect(option(page, 'The small one')).toHaveAttribute('data-chosen', 'true')
    await expect(option(page, 'The small one'), 'where he looks').toBeInViewport()
    await expect.poll(() => numbersOf(page, 'The small one')).toBe(true)
    await still(page, `t-unfolds-${title.slice(4)}`, w)
    expect(await shut.count(), 'no long answer is opened by it').toBe(had)
  })
})
