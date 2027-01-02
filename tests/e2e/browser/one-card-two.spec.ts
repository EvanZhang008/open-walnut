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
 *  9. Back on one of two, or of three: 0 is no field of another question, and his words leave those open, whenever he began them.
 * 10. Stepped off the card and back, Back shows what he chose, with its numbers.
 * 11. An answer over a question he answers stays over it.
 * 12. Two questions an agent asked itself, one after the other: Back leads to the first. Where his pick cannot be found, no number answers the other.
 * 13. One closed and the other answered within its moment: the card goes by that press, not by itself later.
 * 14. Back from the List he is on the card he chose on. An option typed whole is one line at the foot.
 * 15. Enter reads the answer he sees, not the one before it that ends under the names pinned over it.
 * 16. The number of a question over him brings it in sight, whatever is pinned there, and the next press picks it.
 * 17. A choice that takes no other one, since more was said after it: after Z no number answers the other question, and the card says what to do.
 * 18. What he typed to the first of two questions an agent asked itself stands once on the card.
 * 19. Two quick presses of a number answer one question. The question of an answer he took back has the numbers.
 * 20. He reads on in a long answer as his pick goes out: nothing moves.
 * 21. Words written while a pick waits to go: the older question keeps its card. Any other Reply of a Request ends what he had before him, as in the List.
 * 22. Another pick on the later of two: the foot says that one, not what he did on the card before.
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
const leads = new Map<Width, { project: string; id: string; made: string[]; headers?: Record<string, string>; opened?: Map<string, string> }>()
const idOf = (w: Width, n: number) => `th-0f${w === 390 ? 'b' : 'a'}${n}00000000`
const LINES = Array.from({ length: 9 }, (_, n) => `Row ${n + 1} was walked from the wall to the lane, and each tree on it was looked at twice.`).join('\n\n')
/** An answer that goes out to people: it waits before it goes, with an Undo. */
/** An answer that stays on this machine goes at once; one that goes out, or of no known kind, waits ten seconds first. */
const HERE = { userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' }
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
    const two = (t: number, title: string, kind: object = HERE) => ({ id: idOf(w, t), title, titled: true, state: 'needs', createdAt: ago(600), updatedAt: ago(20), ask: 'Which pail?', askId: `ak-0f00000${k}${t}3`, needsAt: ago(20), reply: 'About it: Which pail?', replyAt: ago(20), options: ['The small one', 'The deep one'].map((label, n) => ({ id: `o${n + 1}`, label })),
      messages: [req(t, 1, 60, 'How are the pails?', [reply(t, 1, 40, { text: 'Nine are whole.' }), asks(t, 2, 30, 'Zinc or wood?', ['Zinc', 'Wood'], { undecided: true, keptOpen: ago(20), ...kind }), asks(t, 3, 20, 'Which pail?', ['The small one', 'The deep one'], kind)])], ...kind })
    /** And another Request of it with an answer he has not read, which keeps the card. */
    const withOther = (n: number, x: Pick<ReturnType<typeof two>, 'title' | 'messages'>) => ({ ...x, messages: [...x.messages, req(n, 2, 15, 'How is the roof?', [reply(n, 4, 12, { text: `The roof holds.\n\n${[LINES, LINES, LINES].join('\n\n')}` })])] })
    /** And a third that waits, over both. */
    const three = (t: number, title: string) => { const x = two(t, title), m = x.messages[0]!, [a, ...more] = m.replies; return { ...x, messages: [{ ...m, replies: [a, asks(t, 4, 35, 'Rope or chain?', ['Rope', 'Chain'], { undecided: true, keptOpen: ago(20), ...HERE }), ...more] }] } }
    /** And a screen or two of words between the two questions. */
    const farUp = (t: number, title: string, kind: object = HERE) => { const x = two(t, title, kind), m = x.messages[0]!, [a, b, q] = m.replies; return { ...x, messages: [{ ...m, replies: [a, b, { ...q, text: `About it: Which pail?\n\n${LINES}\n\n${LINES}` }] }] } }
    /** One question, with an answer over it and one he asked about before. */
    const one = (t: number, title: string) => { const x = two(t, title), m = x.messages[0]!; return { ...x, messages: [{ ...m, replies: m.replies.filter((_, n) => n !== 1) }] } }
    /** Two answers over a question whose answer goes out: the second is far down. */
    const twice = (t: number, title: string) => { const x = two(t, title, OUT), m = x.messages[0]!, [a, , q] = m.replies; return { ...x, messages: [{ ...m, replies: [{ ...a, text: `Nine are whole.\n\n${LINES}` }, reply(t, 4, 30, { text: 'The tenth leaks at the rim.' }), q] }] } }
    /** Two answers over a question, each longer than the card: neither is read by what he picks. */
    // And both questions offer the same words.
    const same = (t: number, title: string) => { const x = farUp(t, title, OUT), m = x.messages[0]!, [a, b, q] = m.replies; return { ...x, messages: [{ ...m, replies: [a, { ...b, options: q!.options }, q] }] } }
    const longs = (t: number, title: string) => { const x = twice(t, title), m = x.messages[0]!; return { ...x, messages: [{ ...m, replies: m.replies.map((r, n) => (n < 2 ? { ...r, text: `${n ? 'The tenth leaks' : 'Nine are whole'}.\n\n${[LINES, LINES, LINES].join('\n\n')}` } : r)) }] } }
    /** Two long answers over a question, each kept as its own part of one message: what he has not had on his screen stays unread as he answers, and keeps the card. */
    const over = (t: number, title: string) => { const x = twice(t, title), m = x.messages[0]!, [a, b, q] = m.replies; return { ...x, messages: [{ ...m, via: 'follow-up', inBox: true, answer: { text: 'About it: Which pail?', at: q!.at }, replies: [{ ...a, kind: 'update', text: `Nine are whole.\n\n${LINES}\n\n${LINES}` }, { ...b, kind: 'update', from: 'summary' }, { ...q, from: 'summary', text: `About it: Which pail?\n\n${LINES}\n\n${LINES}` }] }] } }
    /** The question of a Request whose answer is longer than any card. */
    const long = (t: number, title: string) => { const x = one(t, title), m = x.messages[0]!; return { ...x, messages: [{ ...m, replies: m.replies.map((r, n) => (n ? r : { ...r, text: `Nine are whole.\n\n${[LINES, LINES, LINES].join('\n\n')}` })) }] } }
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      two(1, 'The yard'), two(17, 'The quay'), two(18, 'The weir'), two(2, 'The cellar'), two(3, 'The barn'), two(4, 'The attic'), withOther(5, two(5, 'The stable')), withOther(6, two(6, 'The garage')), two(9, 'The porch', OUT), two(10, 'The pier', OUT), two(21, 'The sluice', OUT), two(22, 'The wharf', OUT), one(11, 'The fence'), one(12, 'The ditch'), withOther(13, one(13, 'The stile')),
      long(14, 'The ford'), long(15, 'The mill'), one(16, 'The moat'), long(19, 'The dyke'), long(20, 'The lock'), twice(23, 'The gully'), twice(24, 'The gate'), one(25, 'The pump'), one(26, 'The tap'), one(27, 'The hose'), two(28, 'The cove'), two(29, 'The shoal'), two(30, 'The reef'), two(31, 'The brook'), over(32, 'The dam'), over(33, 'The dune'), two(34, 'The ridge'), two(35, 'The heath'), two(36, 'The glade'), two(37, 'The knoll'), two(38, 'The marl'), two(39, 'The fen'), two(40, 'The holt'), two(41, 'The croft'), two(42, 'The dell'), two(43, 'The glen'), two(44, 'The rill'), two(45, 'The spinney'), twice(46, 'The weald'), twice(47, 'The copse'), two(48, 'The alder'), two(49, 'The linden'), two(50, 'The rowan'), two(51, 'The hazel'), two(52, 'The elder'), two(53, 'The aspen'), three(54, 'The cedar'), three(55, 'The larch'), farUp(56, 'The birch'), farUp(57, 'The maple'), same(58, 'The linnet'), same(59, 'The wren'), longs(60, 'The finch'), longs(61, 'The robin'), two(62, 'The heron'), two(63, 'The stork'), two(64, 'The otter', OUT), two(65, 'The badger', OUT), two(66, 'The plover'), two(67, 'The curlew'),
      { id: idOf(w, 7), title: 'The long row', titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: Array.from({ length: 5 }, (_, n) => req(7, n + 1, 90 - n * 5, `How is part ${n + 1}?`, [reply(7, n + 1, 60 - n * 5, { text: `Part ${n + 1} is dug.\n\n${LINES}\n\n${LINES}` })])) },
      { id: idOf(w, 8), title: 'The lawn', titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: [req(8, 1, 90, 'How is the lawn?', [reply(8, 1, 60, { text: 'It was cut.' })])] },
    ] }))
    const headers = { 'x-walnut-caller-sid': await startNode(request, lead) }
    // And as an agent asks them itself, on threads it opened: two questions one after the other, both waiting.
    Object.assign(leads.get(w)!, { headers, opened: new Map<string, string>() })
    for (const title of ['The creek', 'The marsh', 'The strand', 'The shingle', 'The bank', 'The moor', 'The quarry', 'The gravel']) {
      const opened = await request.post(`/api/v1/tasks/${lead}/threads/open`, { headers, data: { title, text: `${title} came up.`, reply: `${title} came up.`, from: 'task', state: 'answered' } })
      expect(opened.status(), await opened.text()).toBe(201)
      const id = ((await opened.json()) as { thread: { id: string } }).thread.id
      leads.get(w)!.opened!.set(title, id)
      for (const [ask, ...options] of [[`Which plank crosses ${title.toLowerCase()}?`, 'Pine plank', 'Ash plank'], [`Who cuts the reeds of ${title.toLowerCase()}?`, 'Ina cuts', 'Ole cuts']]) {
        const put = await request.patch(`/api/v1/tasks/${lead}/threads/${id}`, { headers, data: { state: 'needs', ask, reply: `About ${title.toLowerCase()}: each would do there.`, options: options.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' } })
        expect(put.ok(), await put.text()).toBe(true)
      }
    }
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(request, id) })

const thing = (page: Page) => at(page, 'one-card-list')
const still = (page: Page, name: string, w: Width) => shot(page, at(page, 'org-threads').first(), `${w}-${name}`)
/** One page for each width, read once: a page of its own took each test 15 of its 23 s (2027-01-01's count). The next test goes on where he is, as he does; `anew`: for one that changes the page before it is read. */
async function open(page: Page, w: Width, way: 'thread' | 'request', anew = false): Promise<void> {
  const wide = { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900 }, his = w === 390 ? { width: w, height: 844 } : wide
  const read = page.url() === 'about:blank' || anew
  if (read) {
    // What the page kept of the card, the view and its size goes before it reads any of it.
    if (page.url() === 'about:blank') await page.addInitScript(() => { if (window.name !== 'anew') return; window.name = ''; localStorage.clear(); sessionStorage.clear() })
    else await page.evaluate(() => { window.name = 'anew' })
    await preparePage(page, { ...wide, theme: 'light' }, FLAGS)
    await openLead(page, leads.get(w)!.project, idOf(w, 8))
  } else {
    // Out of a field he wrote in. Escape with no field would end the full screen of the narrow one.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  }
  const now = page.viewportSize()!, full = page.getByTestId('org-rail-fullscreen').first()
  if (now.width !== his.width || now.height !== his.height) await page.setViewportSize(his)
  // An Escape of the test before may have ended it.
  if (w === 390 && (await full.getAttribute('aria-pressed')) !== 'true') await full.click()
  if (!(await thing(page).isVisible())) await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  // The way is beside the number, where a key to what is unread over him stands while there is some.
  const ways = at(page, `org-threads-card-${way}`)
  await expect(async () => { if (!(await ways.isVisible())) { await at(page, 'one-card-next').click(); await framesDrawn(page, 10) } await ways.click({ timeout: 2_000 }) }).toPass({ timeout: 60_000 })
  await framesDrawn(page, 40)
}
const option = (page: Page, label: string) => thing(page).locator('.org-answer-options button').filter({ hasText: label }).last()
/** Steps to the card of `title` by the view's own key, as fast as it draws them: by the keyboard from here the way was most of each test's time. */
const go = async (page: Page, title: string, has?: string) => {
  await expect.poll(() => page.evaluate(async ([title, has]) => {
    const q = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].find((x) => x.getClientRects().length > 0)
    const there = () => { const on = q('one-card-list'); return !!on && on.innerText.includes(title) && (!has || [...on.querySelectorAll('.org-answer-options button')].some((b) => b.textContent!.includes(has))) }
    for (let n = 0; n < 200 && !there(); n++) { q('one-card-next')?.click(); await new Promise(requestAnimationFrame) }
    return there()
  }, [title, has] as const), { timeout: 60_000 }).toBe(true)
  await at(page, 'one-card-body').focus()
  await framesDrawn(page, 20)
}
const numbersOf = (page: Page, label: string) => option(page, label).evaluate((b) => b.closest('.org-answer-options')!.hasAttribute('data-picks'))
/** The questions of thread `n` nothing of his has answered, as the server keeps them. */
const openOn = async (request: APIRequestContext, w: Width, n: number) => ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ kind: string; ask?: string; acted?: unknown }> }> }> }).threads.find((t) => t.id === idOf(w, n))!.messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.ask)
const said = async (request: APIRequestContext, w: Width, n: number) => ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === idOf(w, n))!.messages.map((m) => m.text)

/** What the card's height has no part in is walked once in each way: One thread at the wide, One request at the narrow (one-card-one-question.spec.ts walks each way at each width). The rest is walked in both ways at both. */
const oneWay = <T extends string | readonly unknown[]>(w: Width, rows: readonly T[]): T[] => rows.filter((r) => r.includes((w === 390 ? 'request' : 'thread') as never))

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  let page: Page
  test.beforeAll(async ({ browser }) => { page = await (await browser.newContext()).newPage() })
  /** What a test puts in the way of the page's own requests goes with it: the rest (its flags) stays for the next one. */
  const routes: Array<() => Promise<void>> = [], inTheWay: Page['route'] = async (url, f) => { routes.push(() => page.unroute(url, f)); return page.route(url, f) }
  test.afterEach(async () => { for (const off of routes.splice(0)) await off() })
  test.afterAll(async () => { await page.context().close() })
  for (const [n, title, way] of oneWay(w, [[1, 'The yard', 'thread'], [2, 'The cellar', 'request']] as const)) test(`back on the first of two questions: another number changes it, and the other keeps its own (${way})`, async ({ request }) => {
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
    await framesDrawn(page, 70)
    // A number picks only what is in his sight, and first brings the rest there.
    await option(page, 'The deep one').scrollIntoViewIfNeeded()
    await page.keyboard.press('1')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
  })

  for (const [n, title, way] of oneWay(w, [[17, 'The quay', 'thread'], [18, 'The weir', 'request']] as const)) test(`back before the page has read his pick: the numbers are never the other question's (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    // Each read of the threads comes late, so his pick is taken long before the page knows it stands.
    await inTheWay(/\/api\/v1\/tasks\/[^/]+\/threads/, async (r) => { if (r.request().method() === 'GET') await new Promise((go) => setTimeout(go, 3_000)); await r.fallback() })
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

  for (const [title, way] of oneWay(w, [['The barn', 'thread'], ['The attic', 'request']] as const)) test(`the older of two questions taken back asks him again on this card (${way})`, async () => {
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

  for (const [title, way] of oneWay(w, [['The porch', 'thread'], ['The pier', 'request']] as const)) test(`the older taken back while both wait to go: it asks him again on this card at once (${way})`, async () => {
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

  for (const [n, title, way] of oneWay(w, [[21, 'The sluice', 'thread'], [22, 'The wharf', 'request']] as const)) test(`another pick on the first of two takes one line, and Z takes it back (${way})`, async ({ request }) => {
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

  for (const [n, title, way] of oneWay(w, [[11, 'The fence', 'thread'], [12, 'The ditch', 'request']] as const)) test(`back on what he chose: the answer he had read over it stays read (${way})`, async ({ request }) => {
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

  for (const [n, title, way, first, other] of oneWay(w, [[28, 'The cove', 'thread', 'Zinc', 'The small one'], [29, 'The shoal', 'request', 'Zinc', 'The small one'], [36, 'The glade', 'thread', 'The small one', 'Zinc'], [37, 'The knoll', 'request', 'The small one', 'Zinc']] as const)) test(`back on one of two questions: words of his leave the other open and his (${way}, ${first} first)`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, first).scrollIntoViewIfNeeded()
    await option(page, first).click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain(first)
    await framesDrawn(page, 60)
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, first)).toBe(true)
    await page.keyboard.press('0')
    await framesDrawn(page, 30)
    await page.keyboard.type('ask the smith first', { delay: 15 })
    await still(page, `t-words-${way}-${first[0]}`, w)
    await page.keyboard.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('ask the smith first')
    await framesDrawn(page, 90)
    await still(page, `t-words-sent-${way}-${first[0]}`, w)
    await expect(at(page, 'one-card-over'), 'his own words are no one else\'s').toHaveCount(0)
    await expect(at(page, 'one-card-did').locator('.one-card-did-one')).toContainText(/Sent|Replied/)
    expect(await openOn(request, w, n), 'the other question is his to answer still').toEqual([other === 'Zinc' ? 'Zinc or wood?' : 'Which pail?'])
    await expect(option(page, other)).toBeEnabled()
    await expect.poll(() => numbersOf(page, other)).toBe(true)
  })

  for (const [n, title, way, first, beside] of oneWay(w, [[30, 'The reef', 'thread', 'Zinc', 'Wood'], [31, 'The brook', 'request', 'Zinc', 'Wood'], [38, 'The marl', 'thread', 'The small one', 'The deep one'], [39, 'The fen', 'request', 'The small one', 'The deep one']] as const)) test(`stepped off the card and back, Back shows his pick with its numbers (${way}, ${first} first)`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, first).scrollIntoViewIfNeeded()
    await option(page, first).click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain(first)
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowRight')
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowLeft')
    await framesDrawn(page, 60)
    await still(page, `t-off-${way}-${first[0]}`, w)
    await page.keyboard.press('z')
    await expect(option(page, first)).toHaveAttribute('data-chosen', 'true')
    await expect(option(page, first)).toBeInViewport()
    await expect.poll(() => numbersOf(page, beside)).toBe(true)
    await still(page, `t-off-back-${way}-${first[0]}`, w)
  })

  for (const [title, way] of oneWay(w, [['The creek', 'thread'], ['The marsh', 'request']] as const)) test(`on a thread the agent opened, Back leads to the first of two questions, and no number answers the other (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'Pine plank')
    await still(page, `t-own-before-${way}`, w)
    await option(page, 'Pine plank').click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Pine plank')
    await framesDrawn(page, 120)
    await still(page, `t-own-${way}`, w)
    await page.keyboard.press('z')
    await framesDrawn(page, 120)
    await still(page, `t-own-back-${way}`, w)
    await expect(option(page, 'Pine plank')).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => numbersOf(page, 'Ash plank')).toBe(true)
  })

  for (const [n, title, way] of oneWay(w, [[34, 'The ridge', 'thread'], [35, 'The heath', 'request']] as const)) test(`where Back cannot find his pick, no number answers the other question (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await page.keyboard.press('ArrowRight')
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowLeft')
    await framesDrawn(page, 60)
    await option(page, 'The deep one').scrollIntoViewIfNeeded()
    await expect.poll(() => numbersOf(page, 'The deep one')).toBe(true)
    // No line on the card says what it holds.
    await thing(page).evaluate((el) => { for (const x of el.querySelectorAll('[data-within]')) x.removeAttribute('data-within') })
    await page.keyboard.press('z')
    await framesDrawn(page, 90)
    await expect(option(page, 'Zinc')).toHaveCount(0)
    expect(await numbersOf(page, 'The deep one')).toBe(false)
    await page.keyboard.press('2')
    await framesDrawn(page, 90)
    expect(await said(request, w, n)).not.toContain('The deep one')
    await expect(option(page, 'The deep one')).not.toHaveAttribute('data-chosen', 'true')
    await page.keyboard.press('0')
    await framesDrawn(page, 30)
    await page.keyboard.type('ask the smith first', { delay: 15 })
    await page.keyboard.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('ask the smith first')
    expect(await openOn(request, w, n), 'nor do his words').toEqual(['Which pail?'])
    await expect(thing(page)).toContainText(title)
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowRight')
    await framesDrawn(page, 60)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => numbersOf(page, 'The deep one'), { message: 'they are its again once he stepped' }).toBe(true)
  })

  const reply = (page: Page) => thing(page).locator('[data-testid="org-thread-box-reply-field"] textarea').last()
  for (const [n, title, way, when] of oneWay(w, [[48, 'The alder', 'thread', 'left on the card for another one'], [49, 'The linden', 'request', 'left on the card for another one'], [50, 'The rowan', 'thread', 'begun before he went back'], [51, 'The hazel', 'request', 'begun before he went back']] as const)) test(`words sent after Back leave the other question open, ${when} (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await framesDrawn(page, 60)
    if (when.startsWith('begun')) {
      await thing(page).locator('[data-testid="org-thread-box-reply"], .reply-open-plain').last().click()
      await expect(reply(page)).toBeFocused()
      await page.keyboard.type('ask the ', { delay: 15 })
      await page.keyboard.press('Escape')
      await page.keyboard.press('z')
      await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
      await reply(page).click()
      await page.keyboard.press('End')
      await page.keyboard.type('smith first', { delay: 15 })
    } else {
      await page.keyboard.press('z')
      await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
      await page.keyboard.press('0')
      await framesDrawn(page, 30)
      await page.keyboard.type('ask the smith first', { delay: 15 })
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowRight')
      await framesDrawn(page, 60)
      await page.keyboard.press('ArrowLeft')
      await framesDrawn(page, 60)
      await expect(reply(page)).toHaveValue('ask the smith first')
      await reply(page).click()
    }
    await page.keyboard.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('ask the smith first')
    await framesDrawn(page, 120)
    await still(page, `t-words-${when.slice(0, 5)}-${way}`, w)
    expect(await openOn(request, w, n)).toEqual(['Which pail?'])
    await expect(thing(page), 'the card stays for it').toContainText(title)
    await expect(option(page, 'The small one')).toBeEnabled()
    await thing(page).locator('[data-testid="org-thread-box-reply"], .reply-open-plain').last().click()
    await expect(reply(page)).toBeFocused()
    await page.keyboard.type('and the cooper after', { delay: 15 })
    await page.keyboard.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('and the cooper after')
    // That Reply is the whole Request's, and names no question: it ends the one he had before him, here as in the List.
    await expect.poll(() => openOn(request, w, n), { timeout: 30_000 }).toEqual([])
  })

  for (const [n, title, way] of [[64, 'The otter', 'thread'], [65, 'The badger', 'request']] as const) test(`words written while his pick waits to go leave the older question on its card (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'The small one').scrollIntoViewIfNeeded()
    await option(page, 'The small one').click()
    await expect(at(page, 'one-card-goes').first()).toBeVisible()
    await framesDrawn(page, 40)
    await thing(page).locator('button[data-testid$="-reply"]').first().click()
    await framesDrawn(page, 20)
    await page.keyboard.type('the rim leaks as well', { delay: 15 })
    await page.keyboard.press('Enter')
    await framesDrawn(page, 120)
    await still(page, `t-wrote-held-${way}`, w)
    await expect(thing(page), 'the older question waits: he stays').toContainText(title)
    await expect(option(page, 'Zinc')).toBeEnabled()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('the rim leaks as well')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    expect(await openOn(request, w, n)).toEqual(['Zinc or wood?'])
    await go(page, title, 'Zinc')
    await expect.poll(() => numbersOf(page, 'Zinc')).toBe(true)
  })

  for (const [title, way, pick, change] of oneWay(w, [['The plover', 'thread', 'The small one', 'The deep one'], ['The curlew', 'request', 'The small one', 'The deep one'], ['The quarry', 'thread', 'Ina cuts', 'Ole cuts'], ['The gravel', 'request', 'Ina cuts', 'Ole cuts']] as const)) test(`another pick on the later of two questions is what the foot says he did (${title}, ${way})`, async () => {
    await open(page, w, way)
    await go(page, title, pick)
    await option(page, pick).scrollIntoViewIfNeeded()
    await option(page, pick).click()
    const did = at(page, 'one-card-did')
    await expect(did.last()).toContainText(`Chose ${pick}`)
    await expect(at(page, 'one-card-back').last()).toHaveText('Back')
    await framesDrawn(page, 70)
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, change)).toBe(true)
    await framesDrawn(page, 60)
    await page.keyboard.press('2')
    await expect(option(page, change)).toHaveAttribute('data-chosen', 'true')
    // And goes on saying so once the thread holds it.
    await framesDrawn(page, 200)
    await still(page, `t-later-changed-${title.slice(4)}`, w)
    await expect(did.last()).toContainText(title)
    await expect(did.last()).toContainText(`Chose ${change}`)
  })

  for (const [n, title, way] of oneWay(w, [[62, 'The heron', 'thread'], [63, 'The stork', 'request']] as const)) test(`two quick presses of a number answer one question, a later one the next (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await at(page, 'one-card-body').focus()
    await expect.poll(() => numbersOf(page, 'Zinc')).toBe(true)
    if (await option(page, 'Zinc').evaluate((b) => b.getBoundingClientRect().bottom > innerHeight)) { await page.keyboard.press('1'); await framesDrawn(page, 60) }
    await page.keyboard.press('1')
    // As soon as the numbers are the other question's, which is when a second press could answer it.
    await page.evaluate(() => new Promise<void>((go) => { const end = performance.now() + 250, on = () => (performance.now() > end || [...document.querySelectorAll('.org-answer-options[data-picks]')].some((x) => x.textContent!.includes('The small one')) ? go() : void requestAnimationFrame(on)); on() }))
    await page.keyboard.press('1')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    await framesDrawn(page, 60)
    expect(await said(request, w, n)).not.toContain('The small one')
    await expect(option(page, 'The small one')).toBeEnabled()
    // The first may only bring it in sight; the last answer of the card takes the card.
    for (let i = 0; i < 2 && (await thing(page).innerText()).includes(title) && (await option(page, 'The small one').count()) && !(await option(page, 'The small one').getAttribute('data-chosen')); i++) { await page.keyboard.press('1'); await framesDrawn(page, 60) }
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
  })

  for (const [title, way] of oneWay(w, [['The linnet', 'thread'], ['The wren', 'request']] as const)) test(`the lower of two with the same options answered and taken back: the numbers are its (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await framesDrawn(page, 60)
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'The small one')).toBe(true)
    await framesDrawn(page, 60)
    expect(await thing(page).locator('.org-answer-options[data-picks]').count()).toBe(1)
    await still(page, `t-lower-undone-${way}`, w)
    await page.keyboard.press('2')
    await expect(at(page, 'one-card-did')).toContainText('Chose The deep one')
    expect(await option(page, 'The deep one').getAttribute('data-chosen')).toBe('true')
  })

  for (const [n, title, way] of [[60, 'The finch', 'thread'], [61, 'The robin', 'request']] as const) test(`he reads on in a long answer as his pick goes out: the card stays where he reads (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await expect(at(page, 'one-card-did')).toContainText('Chose The small one')
    const body = at(page, 'one-card-body'), top = () => body.evaluate((b) => Math.round(b.scrollTop))
    await body.focus()
    await framesDrawn(page, 60)
    if (way === 'thread') await page.keyboard.press('Enter')
    else { await body.hover(); await page.mouse.wheel(0, 700) }
    await framesDrawn(page, 60)
    const was = await top()
    await still(page, `t-reads-on-${way}`, w)
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    for (let i = 0; i < 6; i++) { await framesDrawn(page, 60); expect(Math.abs((await top()) - was)).toBeLessThan(24) }
    await expect(thing(page)).toContainText(title)
  })

  for (const [n, title, way] of [[56, 'The birch', 'thread'], [57, 'The maple', 'request']] as const) test(`the number of a question over him brings it in sight, and the next press picks it (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await option(page, 'The small one').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    const body = at(page, 'one-card-body')
    await body.focus()
    await body.evaluate((b) => b.scrollTo({ top: b.scrollHeight }))
    await framesDrawn(page, 60)
    await page.keyboard.press('1')
    await framesDrawn(page, 60)
    await still(page, `t-over-him-${way}`, w)
    await page.keyboard.press('1')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
  })

  for (const [title, way] of oneWay(w, [['The strand', 'thread'], ['The shingle', 'request']] as const)) test(`more was said since he chose: after Z no number answers the other question, and the card says how to change it (${way})`, async ({ request }) => {
    const l = leads.get(w)!
    await open(page, w, way)
    await go(page, title, 'Pine plank')
    await option(page, 'Pine plank').click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Pine plank')
    await framesDrawn(page, 120)
    expect((await request.patch(`/api/v1/tasks/${l.id}/threads/${l.opened!.get(title)}`, { headers: l.headers!, data: { reply: 'The planks came.' } })).ok()).toBe(true)
    await expect(at(page, 'one-card-fresh')).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('z')
    await expect(at(page, 'one-card-note')).toBeVisible()
    await still(page, `t-more-since-${way}`, w)
    expect(await numbersOf(page, 'Ina cuts')).toBe(false)
    for (let i = 0; i < 3; i++) { await page.keyboard.press('1'); await framesDrawn(page, 60) }
    await expect(option(page, 'Ina cuts')).not.toHaveAttribute('data-chosen', 'true')
    await page.keyboard.press('0')
    await framesDrawn(page, 30)
    await page.keyboard.type('take the ash one after all', { delay: 15 })
    await page.keyboard.press('Enter')
    await framesDrawn(page, 180)
    await expect(option(page, 'Ina cuts'), 'nor do his words').toBeEnabled()
    await expect(thing(page)).toContainText(title)
  })

  for (const [title, way] of oneWay(w, [['The bank', 'thread'], ['The moor', 'request']] as const)) test(`his typed answer to the first of two questions stands on the card once, and the other asks on (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'Pine plank')
    await thing(page).locator('.ask-card-answer', { has: page.locator('button', { hasText: 'Pine plank' }) }).locator('textarea').last().click()
    await page.keyboard.type('the oak from the barn', { delay: 15 })
    await page.keyboard.press('Enter')
    await expect(thing(page)).toContainText('the oak from the barn')
    for (let i = 0; i < 8; i++) { await framesDrawn(page, 60); expect((await thing(page).innerText()).split('the oak from the barn').length - 1).toBe(1) }
    await still(page, `t-typed-once-${way}`, w)
    await expect(option(page, 'Ina cuts')).toBeEnabled()
  })

  for (const [n, title, way] of oneWay(w, [[54, 'The cedar', 'thread'], [55, 'The larch', 'request']] as const)) test(`three questions, the upper answered after the one under it: Back is on the upper one's numbers (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    for (const pick of ['Zinc', 'Rope']) {
      await option(page, pick).scrollIntoViewIfNeeded()
      await option(page, pick).click()
      await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain(pick)
      await framesDrawn(page, 60)
    }
    await page.keyboard.press('z')
    await expect.poll(() => numbersOf(page, 'Chain')).toBe(true)
    await still(page, `t-three-${way}`, w)
    await page.keyboard.press('2')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Chain')
    expect(await openOn(request, w, n)).toEqual(['Which pail?'])
  })

  for (const [n, title, way] of oneWay(w, [[52, 'The elder', 'thread'], [53, 'The aspen', 'request']] as const)) test(`back from another card to a pick that folded: no number answers the other question, and it opens (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Zinc')
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowRight']) { await page.keyboard.press(key); await framesDrawn(page, 60) }
    await expect(thing(page)).not.toContainText(title)
    await page.keyboard.press('z')
    await expect(option(page, 'Zinc')).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => numbersOf(page, 'Wood')).toBe(true)
    expect(await numbersOf(page, 'The deep one')).toBe(false)
    await still(page, `t-from-other-${way}`, w)
    await page.keyboard.press('2')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('Wood')
    expect(await openOn(request, w, n)).toEqual(['Which pail?'])
  })

  for (const [title, way] of oneWay(w, [['The holt', 'thread'], ['The croft', 'request']] as const)) test(`the first closed and the last answered at once: the card goes by that press (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    const ack = thing(page).locator('[data-testid="org-thread-kept-answer"]').locator('xpath=ancestor::*[contains(@class,"org-request-response")][1]').getByRole('button', { name: 'Acknowledge', exact: true })
    await ack.click()
    await expect(at(page, 'one-card-did')).toContainText('Acknowledged')
    await framesDrawn(page, 60)
    await option(page, 'The small one').scrollIntoViewIfNeeded()
    await option(page, 'The small one').click()
    await expect(thing(page), 'long before the first has gone').not.toContainText(title, { timeout: 4_000 })
  })

  for (const [title, way] of oneWay(w, [['The dell', 'thread'], ['The glen', 'request']] as const)) test(`from the List he comes back to the card he chose on (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'Zinc').click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Zinc')
    await at(page, 'org-threads-view-list').click()
    await framesDrawn(page, 40)
    await at(page, 'org-threads-view-card').click()
    await framesDrawn(page, 60)
    await still(page, `t-list-${way}`, w)
    await expect(thing(page)).toContainText(title)
  })

  for (const [n, title, way] of oneWay(w, [[44, 'The rill', 'thread'], [45, 'The spinney', 'request']] as const)) test(`an option he typed whole is his choice, in one line (${way})`, async ({ request }) => {
    await open(page, w, way)
    await go(page, title, 'Zinc')
    await option(page, 'The deep one').scrollIntoViewIfNeeded()
    const field = thing(page).locator('.org-answer-options').last().locator('xpath=ancestor::*[.//textarea][1]//textarea')
    await field.fill('The deep one')
    await field.press('Enter')
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The deep one')
    await framesDrawn(page, 90)
    await still(page, `t-typed-option-${way}`, w)
    const did = at(page, 'one-card-did').locator('.one-card-did-one')
    await expect(did).toHaveCount(1)
    await expect(did).toContainText(/Chose The deep one.*Back/)
  })

  for (const [title, way] of [['The dam', 'thread'], ['The dune', 'request']] as const) test(`what was said before a question stays over it once he answered (${way})`, async () => {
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

  test('0 and V are the field of the Request he reads', async () => {
    await open(page, w, 'thread')
    await go(page, 'Part 1 is dug.')
    for (const n of [3, 4]) {
      await thing(page).getByText(`Part ${n} is dug.`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await framesDrawn(page, 40)
      const of = (cap: string) => thing(page).locator(`[data-cap="${cap}"]`).evaluate((el) => el.closest('.org-thread-box.is-request')?.textContent?.match(/Part (\d) is dug/)?.[1] ?? '?')
      await expect.poll(() => of('0')).toBe(`${n}`)
      await expect.poll(() => of('v')).toBe(`${n}`)
    }
  })

  test('the newer answered and the rest read: Enter is the Acknowledge of the one that waits', async () => {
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

  for (const [n, title, way] of [[14, 'The ford', 'thread'], [15, 'The mill', 'request']] as const) test(`a pick under an answer whose beginning he has not had leaves it unread (${way})`, async ({ request }) => {
    // Anew: the steps of the tests before it have had this card on the screen, which reads its beginning.
    await open(page, w, way, true)
    await go(page, title, 'The small one')
    await framesDrawn(page, 60)
    await still(page, `t-long-${way}`, w)
    const begun = await thing(page).getByText('Nine are whole.').evaluateAll((all) => all.some((el) => el.getBoundingClientRect().top >= el.closest('[data-testid="one-card-body"]')!.getBoundingClientRect().top))
    await option(page, 'The small one').click()
    await expect.poll(() => said(request, w, n), { timeout: 30_000 }).toContain('The small one')
    const row = ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ name: string; acted?: unknown }> }> }> }).threads.find((t) => t.id === idOf(w, n))!
    expect(!!row.messages.flatMap((m) => m.replies ?? []).find((r) => r.name === 'A1')!.acted).toBe(begun)
  })

  test('a pick the server refused says why', async ({ browser }) => {
    // A page of its own: what refuses here would refuse the sends of every test after it.
    const page = await (await browser.newContext()).newPage()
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
    await page.context().close()
  })

  for (const way of oneWay(w, ['thread', 'request'] as const)) test(`his typed answer that waits to go takes one line, and Z takes it back (${way})`, async () => {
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

  for (const [title, way] of [['The weald', 'thread'], ['The copse', 'request']] as const) test(`Enter reads the answer he sees, not one that ends under the pinned names (${way})`, async () => {
    await open(page, w, way)
    await go(page, title, 'The small one')
    await page.setViewportSize({ width: w, height: 620 })
    const body = at(page, 'one-card-body'), left = (text: string) => thing(page).locator('[data-needs-him]').filter({ hasText: text })
    // A line of it has been before him, and no more.
    await left('Nine are whole.').last().evaluate((el) => { el.closest('[data-testid="one-card-body"]')!.scrollTop = 0 })
    await framesDrawn(page, 40)
    await left('Nine are whole.').last().evaluate((el) => {
      const view = el.closest('[data-testid="one-card-body"]')!, pinned = [...view.querySelectorAll('.org-thread-head, .org-request-title')].reduce((h, x) => h + x.getBoundingClientRect().height, 0)
      view.scrollTop += el.getBoundingClientRect().bottom - (view.getBoundingClientRect().top + pinned - 6)
    })
    await framesDrawn(page, 40)
    await still(page, `t-under-${way}`, w)
    const was = await body.evaluate((el) => el.scrollTop)
    await expect(left('The tenth leaks').last().locator('[data-cap="enter"]')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(left('The tenth leaks')).toHaveCount(0)
    await expect(left('Nine are whole.'), 'the one he has not finished is his still').not.toHaveCount(0)
    expect(was, 'it began further down').toBeGreaterThan(100)
  })

  for (const [title, way] of [['The pump', 'thread'], ['The tap', 'request'], ['The hose', 'thread']] as const) test(`words sent from the field of a short card: each next card begins at the top (${title}, ${way})`, async () => {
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

  for (const way of ['thread', 'request'] as const) test(`his typed answer stands under an older one he has not read, as it was said (${way})`, async () => {
    await open(page, w, way)
    await go(page, way === 'thread' ? 'The dyke' : 'The lock', 'The small one')
    await option(page, 'The small one').scrollIntoViewIfNeeded()
    await thing(page).locator('textarea').first().fill('the handles are loose')
    await thing(page).locator('textarea').first().press('Enter')
    await framesDrawn(page, 60)
    if (!(await thing(page).getByText('the handles are loose').count())) { await page.keyboard.press('z'); await framesDrawn(page, 60) }
    await still(page, `t-typed-${way}`, w)
    const tops = await thing(page).evaluate((el) => ['Row 9 was walked', 'the handles are loose'].map((words) => { const all = [...el.querySelectorAll('p, .org-request-words, .org-thread-compact-words, span')].filter((x) => x.textContent!.includes(words) && x.getBoundingClientRect().height > 0); return all.length ? Math.round(all.at(-1)!.getBoundingClientRect().top) : null }))
    expect(tops.every((y) => y !== null)).toBe(true)
    expect(tops[0]).toBeLessThan(tops[1]!)
  })

  // A line folds after its minute: one at each width.
  for (const [title, how] of [w === 390 ? ['The stile', 'with its whole Request'] : ['The stable', 'in a Request that stands']] as const) test(`what he chose has folded ${how}: Back opens that line and no other`, async () => {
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
