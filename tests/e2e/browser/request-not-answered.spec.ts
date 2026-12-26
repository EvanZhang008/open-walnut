/**
 * What he asked and nobody answered says so until it is answered (2026-12-26, the user: he must never miss a sentence of his
 * that nobody answered, and an answer stands at the Request it answers). He asks one thing in each of two Requests; the
 * agent says words that name neither, answers one by its number, says that it is still at work, then asks him to decide.
 * After each step, and after the page is loaded again: the sentence nobody answered says "No reply yet" beside its own time, once, and its Request never "Acknowledged";
 * the answered one shows its answer with a key of its own; the one whose decision waits says "Needs you".
 * A sentence the agent passed over and a new one in the same Request are two that wait: words that name none answer neither.
 * And in Time: a line of his in no box, then his Reply in an older Request, answered: the line waits on.
 * Real server and real clicks; the CLI is the mock. Invented garden threads.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { TIME_SERVER_ON } from './thread-time-helpers'
import { shot } from './thread-look-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card']
const SERVER_ON = { ...TIME_SERVER_ON, ...Object.fromEntries(['threads_request_response', 'threads_reply_is_card', 'threads_reply_tag', 'threads_box_input', 'threads_answer_before_ask', 'threads_choice_reads_box'].map((k) => [k, true])) }
const SIZES = [{ w: 1568, h: 995 }, { w: 390, h: 844 }] as const
type Size = (typeof SIZES)[number]
const WALKS = ['ask', 'line', 'reply', 'passed'] as const
type Walk = (typeof WALKS)[number]

const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString()
const keyOf = (s: Size, walk: Walk) => `00000a${s.w === 390 ? 2 : 1}${WALKS.indexOf(walk) + 1}000`
const threadOf = (s: Size, walk: Walk) => `th-${keyOf(s, walk)}0`
const asked = (key: string, k: number, m: number, asks: string, text: string, more: readonly string[] = []) => ({ id: `tm-${key}${k}`, at: at(m + 3), text: asks.toLowerCase(), asks, via: 'chat', req: k, round: 'A', readsNothing: true, answer: { text, at: at(m) }, replies: [{ name: 'A1', id: `rp-${key}${k}0`, at: at(m), filedAt: at(m), from: 'answer', placed: true, kind: 'answer', text }, ...more.map((said, i) => ({ name: `A${i + 2}`, id: `rp-${key}${k}${i + 1}`, at: at(m - i - 1), filedAt: at(m - i - 1), from: 'answer', placed: true, kind: 'answer', text: said }))] })
const beds = (s: Size, walk: Walk) => ({
  id: threadOf(s, walk), title: `Two beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(40), latest: 'Both beds are dug',
  messages: [asked(keyOf(s, walk), 1, 60, 'Does the far bed get sun?', 'The far bed gets sun until three.', walk === 'reply' ? ['The far end is in shade by noon.', 'The gate is oiled.'] : []), ...(walk === 'ask' || walk === 'passed' ? [asked(keyOf(s, walk), 2, 40, 'Does the near bed drain?', 'The near bed drains well.')] : [])],
})

type Lead = { task: string; sid: string }
const leads = new Map<string, Lead>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const s of SIZES) for (const walk of WALKS) {
    const project = `Beds ${walk} ${s.w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig ${walk}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    leads.set(`${walk}${s.w}`, { task, sid: await startNode(request, task) })
    writeLeadThreads(walnutHome, task, [beds(s, walk)])
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function openPane(page: Page, s: Size, { sid }: Lead): Promise<Locator> {
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  // A card the agent is at work on is behind the line of its group as the page is loaded.
  const cards = pane.locator('[data-testid="org-thread"]'), group = pane.getByRole('button', { name: /^WIP/ }).first()
  await expect(cards.or(group).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })
  if (!(await cards.first().isVisible())) await group.click()
  // Its row there opens to the card whole.
  const show = pane.getByText('Show', { exact: true }).filter({ visible: true }).first(), whole = pane.locator('[data-request]').filter({ visible: true }).first()
  await expect(show.or(whole).first()).toBeVisible()
  if (!(await whole.isVisible())) await show.click()
  await expect(whole).toBeVisible()
  return pane
}
interface Stored { status5: { unanswered?: string[] }; messages: Array<{ id: string; text: string; req?: number }> }
const stored = async (request: APIRequestContext, task: string, id: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads/${id}`)).json()) as { thread: Stored }).thread
/** Each of `words`, sentences of his that wait, says so beside its own time, and nothing else in its Request does; folded to its line, the line says it once. */
async function beside(box: Locator, words: readonly string[], when: string): Promise<void> {
  const whole = (await box.getAttribute('data-folded')) === null
  await expect(box.getByText('No reply yet'), when).toHaveCount(whole ? words.length : 1)
  if (whole) for (const w of words) await expect(box.locator('.org-request-said').filter({ hasText: w }).locator('.org-request-when'), `${when}: ${w}`).toContainText('No reply yet')
}
/** What he typed last stands on the thread; its number there. */
async function numberOf(request: APIRequestContext, task: string, id: string, words: string): Promise<number> {
  let no: number | undefined
  await expect.poll(async () => (no = (await stored(request, task, id)).messages.find((m) => m.text === words)?.req), { timeout: 30_000, message: `"${words}" is filed` }).toBeGreaterThan(0)
  return no!
}
/** A card line of the agent, at the end of a turn that answers no message of his: words another task sent it. */
const agentLine = (request: APIRequestContext, sid: string, text: string) =>
  request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `stream-partial-say:${Buffer.from(text).toString('base64url')}` }, headers: { 'x-walnut-caller-sid': sid } }).then(async (r) => expect(r.ok(), await r.text()).toBe(true))

for (const s of SIZES) test(`two Requests, one answered by its number: the other says No reply yet till it has its own, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`ask${s.w}`)!, id = threadOf(s, 'ask')
  let pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  const box = (n: number) => card().locator(`[data-request][data-n="${n}"]`)
  const FAR = 'and how wide is it', NEAR = 'and how deep is it'
  for (const [n, words] of [[1, FAR], [2, NEAR]] as const) {
    await box(n).getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).last().click()
    await expect(page.locator('textarea:focus')).toBeVisible()
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    await beside(box(n), [words], 'at once')
    await numberOf(request, lead.task, id, words)
  }
  /** The page as it stands, and again once loaded anew. */
  const look = async (step: string, says: () => Promise<void>) => {
    await says()
    await shot(page, card(), `${step}-${s.w}`)
    pane = await openPane(page, s, lead)
    await says()
    await shot(page, card(), `${step}-loaded-${s.w}`)
  }
  const waits = async (n: number, words: string) => {
    await expect(box(n)).toBeVisible()
    // Loaded anew, one with nothing to read in it is a line that says it still waits; whole, his words stand in it.
    if ((await box(n).getAttribute('data-folded')) === null) await expect(box(n)).toContainText(words)
    await beside(box(n), [words], `Request ${n} waits`)
    await expect(box(n), `Request ${n}`).not.toContainText('Acknowledged')
  }
  await look('1-asked', async () => { await waits(1, FAR); await waits(2, NEAR) })

  const BOTH = 'Both beds were measured this morning, with the long tape.'
  await nodeSays(request, lead.task, id, { reply: BOTH, state: 'answered' })
  await expect(card()).toContainText(BOTH)
  await look('2-words-that-name-none', async () => { await expect(card()).toContainText(BOTH); await waits(1, FAR); await waits(2, NEAR) })

  const WIDE = 'The far bed is four feet wide, path to path.', far = await numberOf(request, lead.task, id, FAR)
  await agentLine(request, lead.sid, `${WIDE}\n\n<walnut-card thread="${id}" state="answered" continues="#${far}"/>`)
  await expect(box(1)).toContainText(WIDE, { timeout: 60_000 })
  const answered = async () => {
    await expect(box(1).getByText('No reply yet')).toHaveCount(0)
    const its = box(1).locator('[data-testid="org-request-response"]').filter({ hasText: WIDE })
    await expect(its.getByRole('button', { name: 'Acknowledge', exact: true }), 'its own key').toBeVisible()
    await waits(2, NEAR)
  }
  await look('3-one-answered', answered)

  await nodeSays(request, lead.task, id, { reply: 'Still at it: the tape is out again.', state: 'working' })
  await look('4-still-at-work', answered)

  // One waits: what the agent asks him now is the reply to it, and it waits for him.
  await nodeSays(request, lead.task, id, { state: 'needs', user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes', reply: 'The near bed can go one foot down or two.', ask: 'One foot or two?', options: [{ id: 'a', label: 'One foot' }, { id: 'b', label: 'Two feet' }] })
  await expect(card().getByTestId('org-answer-option').first()).toBeVisible()
  await look('5-a-decision-is-its-reply', async () => {
    await expect(card().getByTestId('org-answer-option').first()).toBeVisible()
    await expect(card()).not.toContainText('No reply yet')
    await expect(box(2).locator('.org-request-title')).toContainText('Needs you')
    await expect(box(2)).not.toHaveAttribute('data-folded')
    await expect(box(2).locator('.org-request-title')).not.toContainText('Acknowledged')
  })
})

for (const s of SIZES) test(`one passed over and a new one in its Request: words that name none answer neither, live and loaded again, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`passed${s.w}`)!, id = threadOf(s, 'passed')
  let pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  const box = (n: number) => card().locator(`[data-request][data-n="${n}"]`)
  const FAR = 'and how wide is it', NEAR = 'and how deep is it', AGAIN = 'and how long is it'
  const reply = async (n: number, words: string): Promise<number> => {
    await box(n).getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).last().click()
    await expect(page.locator('textarea:focus')).toBeVisible()
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    await expect(box(n), 'at once').toContainText(words)
    return numberOf(request, lead.task, id, words)
  }
  const waiting = async () => { const t = await stored(request, lead.task, id); return (t.status5.unanswered ?? []).map((x) => t.messages.find((m) => m.id === x)?.text) }
  const far = await reply(1, FAR), near = await reply(2, NEAR), DEEP = 'The near bed is a foot deep at the wall.'
  await agentLine(request, lead.sid, `${DEEP}\n\n<walnut-card thread="${id}" state="answered" continues="#${near}"/>`)
  await expect(box(2)).toContainText(DEEP, { timeout: 60_000 })
  await expect(box(2).getByText('No reply yet')).toHaveCount(0)
  const again = await reply(1, AGAIN)

  /** What the Request says, line by line, as he reads it. */
  const both = async (when: string) => {
    if ((await box(1).getAttribute('data-folded')) === null) for (const words of [FAR, AGAIN]) await expect(box(1), when).toContainText(words)
    await beside(box(1), [FAR, AGAIN], when)
    await expect(box(1), when).not.toContainText('Acknowledged')
    expect(await waiting(), when).toEqual([FAR, AGAIN])
  }
  await both('asked')
  await shot(page, card(), `7-asked-again-${s.w}`)
  const NONE = 'Both beds were measured this morning, with the long tape.'
  await nodeSays(request, lead.task, id, { reply: NONE, state: 'answered' })
  await expect(card()).toContainText(NONE)
  for (const when of ['7-words-that-name-none', '7-words-that-name-none-loaded']) {
    await both(when)
    // An item of its own, once, in neither of his Requests.
    await expect(card().getByText(NONE).filter({ visible: true }), when).toHaveCount(1)
    await expect(box(1), when).not.toContainText(NONE)
    await expect(box(2), when).not.toContainText(NONE)
    await shot(page, card(), `${when}-${s.w}`)
    if (!when.endsWith('loaded')) pane = await openPane(page, s, lead)
  }
  // Loaded anew it is a line that says it waits; opened, both his sentences stand in it.
  await expect(box(1)).toHaveAttribute('data-folded')
  await box(1).scrollIntoViewIfNeeded()
  await shot(page, card(), `7-loaded-line-${s.w}`)
  await box(1).locator('.org-request-title').click()
  await expect(box(1)).not.toHaveAttribute('data-folded')
  await both('opened')
  await box(1).scrollIntoViewIfNeeded()
  await shot(page, card(), `7-loaded-opened-${s.w}`)
  const SIZE = 'The far bed is four feet wide and nine long.'
  await agentLine(request, lead.sid, `${SIZE}\n\n<walnut-card thread="${id}" state="answered" continues="#${far} #${again}"/>`)
  await expect(box(1)).toContainText(SIZE, { timeout: 60_000 })
  await expect(box(1).getByText('No reply yet')).toHaveCount(0)
  await shot(page, card(), `7-both-named-${s.w}`)
})

// 2026-12-26: "No reply yet" stood in the room his field had, beside his words, and pressed them to a grey line till he loaded the page again.
for (const s of SIZES) test(`what he sends with Reply beside messages still to read is read whole, at once, filed and loaded again, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`reply${s.w}`)!, id = threadOf(s, 'reply'), HIS = 'and how wide is it at the gate'
  let pane = await openPane(page, s, lead)
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), box = () => card().locator('[data-request][data-n="1"]')
  await box().getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).last().click()
  await expect(page.locator('textarea:focus')).toBeVisible()
  await page.keyboard.type(HIS)
  await page.keyboard.press('Enter')
  const whole = async (when: string) => {
    const his = box().locator('.org-thread-q').filter({ hasText: HIS })
    await expect(his, when).toBeVisible()
    await beside(box(), [HIS], when)
    expect(await his.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return el.getBoundingClientRect().height >= r.getBoundingClientRect().height && el.scrollHeight <= el.clientHeight }), `${when}: his words whole`).toBe(true)
  }
  await whole('at his press')
  const tall = (await box().boundingBox())!.height
  await shot(page, card(), `0-sent-${s.w}`)
  await numberOf(request, lead.task, id, HIS)
  await whole('filed')
  expect(Math.abs((await box().boundingBox())!.height - tall), 'as tall as at his press').toBeLessThan(1)
  await shot(page, card(), `0-sent-filed-${s.w}`)
  pane = await openPane(page, s, lead)
  await whole('loaded again')
  await shot(page, card(), `0-sent-loaded-${s.w}`)
})

for (const s of SIZES) test(`Time by thread: a line of his in no box waits on while his Reply before it is answered, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`line${s.w}`)!, id = threadOf(s, 'line'), LINE = 'where do the bulbs go this year', MORE = 'and does it get wind'
  await send(request, 'post', `/api/v1/tasks/${lead.task}/threads`, { thread: id, text: LINE })
  const no = await numberOf(request, lead.task, id, LINE)
  let pane = await openPane(page, s, lead)
  const toTime = async () => { await pane.getByTestId('org-threads-view-time').first().click(); await pane.getByTestId('org-threads-time-thread').first().click() }
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).filter({ visible: true }).first()
  await toTime()
  const first = card().locator('[data-request][data-n="1"]')
  await first.getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).last().click()
  await page.keyboard.type(MORE)
  await page.keyboard.press('Enter')
  const more = await numberOf(request, lead.task, id, MORE)
  const WIND = 'The hedge keeps the wind off the far bed.'
  await agentLine(request, lead.sid, `${WIND}\n\n<walnut-card thread="${id}" state="answered" continues="#${more}"/>`)
  await expect(first).toContainText(WIND, { timeout: 60_000 })
  expect((await stored(request, lead.task, id)).status5.unanswered?.length, `#${no} waits`).toBe(1)
  for (const step of ['6-line-waits', '6-line-waits-loaded']) {
    const line = card().locator('[data-request]').filter({ hasText: LINE })
    await expect(line).toHaveCount(1)
    await expect(line).toBeVisible()
    await expect(line).toContainText('No reply yet')
    await expect(line).not.toHaveAttribute('data-grey')
    await expect(line).not.toContainText('Acknowledged')
    await expect(first).not.toContainText(LINE)
    await shot(page, card(), `${step}-${s.w}`)
    if (step === '6-line-waits') { pane = await openPane(page, s, lead); await toTime() }
  }
})
