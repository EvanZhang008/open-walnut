/**
 * What he asked and nobody answered says so until it is answered. He asks one thing in each of two Requests; the
 * agent says words that name neither, answers one by its number, says that it is still at work, then asks him to decide.
 * After each step, and after the page is loaded again: the Request of the sentence nobody answered says WIP, or that it needs him, and never "Acknowledged"; no sentence has a word on it;
 * the answered one shows its answer with a key of its own; the one whose decision waits says "Needs you".
 * A sentence the agent passed over and a new one in the same Request are two that wait: words that name none answer neither.
 * A question typed at the card's foot, under words that name none, and one typed with Reply in the first box are two that wait, each in
 * the box where he put it: words that name none answer neither and move neither, live and loaded again.
 * One sentence sent in a Request with an answer to read and a decision that waits ends both: it stands there once, at his press, filed and loaded again.
 * And in Time: a line of his with no title, then his Reply in the Request it stands in, answered: the line waits on.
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
import { noLongerWaits, shot, stillWaits } from './thread-look-helpers'
import { LIGHT_RUN, bringNew, timeBy } from './card-look-run'

/** The agent says it, and on the lighter card, where what comes while he looks waits for it, he goes to it by the bar's "New". */
async function agentSays(page: Page, ...said: Parameters<typeof nodeSays>): Promise<void> {
  await nodeSays(...said)
  await bringNew(page)
}

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card']
const SERVER_ON = { ...TIME_SERVER_ON, ...Object.fromEntries(['threads_request_response', 'threads_reply_is_card', 'threads_reply_tag', 'threads_box_input', 'threads_answer_before_ask', 'threads_choice_reads_box'].map((k) => [k, true])) }
const SIZES = [{ w: 1568, h: 995 }, { w: 390, h: 844 }] as const
type Size = (typeof SIZES)[number]
const WALKS = ['ask', 'line', 'reply', 'passed', 'none', 'decides'] as const
type Walk = (typeof WALKS)[number]

const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString()
const keyOf = (s: Size, walk: Walk) => `00000a${s.w === 390 ? 2 : 1}${WALKS.indexOf(walk) + 1}000`
const threadOf = (s: Size, walk: Walk) => `th-${keyOf(s, walk)}0`
const asked = (key: string, k: number, m: number, asks: string, text: string, more: readonly string[] = []) => ({ id: `tm-${key}${k}`, at: at(m + 3), text: asks.toLowerCase(), asks, via: 'chat', req: k, round: 'A', readsNothing: true, answer: { text, at: at(m) }, replies: [{ name: 'A1', id: `rp-${key}${k}0`, at: at(m), filedAt: at(m), from: 'answer', placed: true, kind: 'answer', text }, ...more.map((said, i) => ({ name: `A${i + 2}`, id: `rp-${key}${k}${i + 1}`, at: at(m - i - 1), filedAt: at(m - i - 1), from: 'answer', placed: true, kind: 'answer', text: said }))] })
const beds = (s: Size, walk: Walk) => (walk === 'none' ? wetBed(s) : {
  id: threadOf(s, walk), title: `Two beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(40), latest: 'Both beds are dug',
  messages: [asked(keyOf(s, walk), 1, 60, 'Does the far bed get sun?', 'The far bed gets sun until three.', walk === 'reply' ? ['The far end is in shade by noon.', 'The gate is oiled.'] : []), ...(walk === 'ask' || walk === 'passed' ? [asked(keyOf(s, walk), 2, 40, 'Does the near bed drain?', 'The near bed drains well.')] : [])],
})
/** His messages here have no title, so no box has a number. */
const wetBed = (s: Size) => {
  const his = (k: number, m: number, text: string, said: Array<[string, number, string]>) => ({ id: `tm-${keyOf(s, 'none')}${k}`, at: at(m), text, via: 'follow-up', req: 39 + k, round: 'AB'[k - 1], readsNothing: true, inBox: true, ...(said.length ? { answer: { text: said.at(-1)![2], at: at(said.at(-1)![1]) } } : {}), replies: said.map(([kind, min, words], i) => ({ name: `${'AB'[k - 1]}${i + 1}`, id: `rp-${keyOf(s, 'none')}${k}${i}`, at: at(min), filedAt: at(min), from: 'answer', placed: true, kind, text: words })) })
  return { id: threadOf(s, 'none'), title: `One wet bed ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(20), latest: 'The valve is fine', messages: [his(1, 80, 'how did the water get in', [['answer', 70, 'By the wet marks: only the lower shelf was wet.'], ['update', 20, 'Watching it through the night.']]), his(2, 15, 'please change the timer and tell me', [])] }
}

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
interface Stored { status5: { unanswered?: string[] }; messages: Array<{ id: string; text: string; req?: number; re?: string }> }
const stored = async (request: APIRequestContext, task: string, id: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads/${id}`)).json()) as { thread: Stored }).thread
/** Each of `words`, sentences of his that wait, stands in its Request while that is whole; the Request says once that its result is to come. */
async function beside(box: Locator, words: readonly string[], when: string): Promise<void> {
  const whole = (await box.getAttribute('data-folded')) === null
  await stillWaits(box, when)
  if (whole) for (const w of words) await expect(box.locator('.org-request-said').filter({ hasText: w }), `${when}: ${w}`).toHaveCount(1)
}
/** Neither the Request nor a sentence of his in it says Acknowledged; the line that holds what he did read there may. */
const saysNotRead = (box: Locator, when: string) => expect(box.locator('.org-request-title, .org-request-said').filter({ hasText: 'Acknowledged' }), when).toHaveCount(0)
/** What he typed last stands on the thread; its number there. */
async function numberOf(request: APIRequestContext, task: string, id: string, words: string): Promise<number> {
  let no: number | undefined
  await expect.poll(async () => (no = (await stored(request, task, id)).messages.find((m) => m.text === words)?.req), { timeout: 30_000, message: `"${words}" is filed` }).toBeGreaterThan(0)
  return no!
}
/** A card line of the agent, at the end of a turn that answers no message of his: words another task sent it. */
async function agentLine(page: Page, request: APIRequestContext, sid: string, text: string): Promise<void> {
  const r = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `stream-partial-say:${Buffer.from(text).toString('base64url')}` }, headers: { 'x-walnut-caller-sid': sid } })
  expect(r.ok(), await r.text()).toBe(true)
  await bringNew(page)
}

for (const s of SIZES) test(`two Requests, one answered by its number: the other says WIP till it has its own, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`ask${s.w}`)!, id = threadOf(s, 'ask')
  let pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  const box = (n: number) => card().locator(`[data-request][data-n="${n}"]`)
  const FAR = 'and how wide is it', NEAR = 'and how deep is it'
  for (const [n, words] of [[1, FAR], [2, NEAR]] as const) {
    await box(n).getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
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
    await saysNotRead(box(n), `Request ${n}`)
  }
  await look('1-asked', async () => { await waits(1, FAR); await waits(2, NEAR) })

  const BOTH = 'Both beds were measured this morning, with the long tape.'
  await agentSays(page, request, lead.task, id, { reply: BOTH, state: 'answered' })
  await expect(card()).toContainText(BOTH)
  await look('2-words-that-name-none', async () => { await expect(card()).toContainText(BOTH); await waits(1, FAR); await waits(2, NEAR) })

  const WIDE = 'The far bed is four feet wide, path to path.', far = await numberOf(request, lead.task, id, FAR)
  await agentLine(page, request, lead.sid, `${WIDE}\n\n<walnut-card thread="${id}" state="answered" continues="#${far}"/>`)
  await expect(box(1)).toContainText(WIDE, { timeout: 60_000 })
  const answered = async () => {
    await noLongerWaits(box(1))
    const its = box(1).locator('[data-testid="org-request-response"]').filter({ hasText: WIDE })
    await expect(its.getByRole('button', { name: 'Acknowledge', exact: true }), 'its own key').toBeVisible()
    await waits(2, NEAR)
  }
  await look('3-one-answered', answered)

  await agentSays(page, request, lead.task, id, { reply: 'Still at it: the tape is out again.', state: 'working' })
  await look('4-still-at-work', answered)

  // One waits: what the agent asks him now is the reply to it, and it waits for him.
  await agentSays(page, request, lead.task, id, { state: 'needs', user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes', reply: 'The near bed can go one foot down or two.', ask: 'One foot or two?', options: [{ id: 'a', label: 'One foot' }, { id: 'b', label: 'Two feet' }] })
  await expect(card().getByTestId('org-answer-option').first()).toBeVisible()
  await look('5-a-decision-is-its-reply', async () => {
    await expect(card().getByTestId('org-answer-option').first()).toBeVisible()
    await noLongerWaits(card())
    // The lighter card says what it needs in the question's own row, never beside its name.
    if (!LIGHT_RUN) await expect(box(2).locator('.org-request-title')).toContainText('Needs you')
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
    await box(n).getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
    await expect(page.locator('textarea:focus')).toBeVisible()
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    await expect(box(n), 'at once').toContainText(words)
    return numberOf(request, lead.task, id, words)
  }
  const waiting = async () => { const t = await stored(request, lead.task, id); return (t.status5.unanswered ?? []).map((x) => t.messages.find((m) => m.id === x)?.text) }
  const far = await reply(1, FAR), near = await reply(2, NEAR), DEEP = 'The near bed is a foot deep at the wall.'
  await agentLine(page, request, lead.sid, `${DEEP}\n\n<walnut-card thread="${id}" state="answered" continues="#${near}"/>`)
  await expect(box(2)).toContainText(DEEP, { timeout: 60_000 })
  await noLongerWaits(box(2))
  const again = await reply(1, AGAIN)

  /** What the Request says, line by line, as he reads it. */
  const both = async (when: string) => {
    for (const words of [FAR, AGAIN]) await expect(box(1), when).toContainText(words)
    await beside(box(1), [FAR, AGAIN], when)
    await saysNotRead(box(1), when)
    expect(await waiting(), when).toEqual([FAR, AGAIN])
  }
  await both('asked')
  await shot(page, card(), `7-asked-again-${s.w}`)
  const NONE = 'Both beds were measured this morning, with the long tape.'
  await agentSays(page, request, lead.task, id, { reply: NONE, state: 'answered' })
  await expect(card()).toContainText(NONE)
  for (const when of ['7-words-that-name-none', '7-words-that-name-none-loaded']) {
    // Loaded anew both questions stand in the open with no press: nobody answered either. What is handled is in its one line, and its name says that a result is still to come.
    if (when.endsWith('loaded')) {
      await expect(box(1), when).not.toHaveAttribute('data-folded')
      await stillWaits(box(1), when)
      for (const words of [FAR, AGAIN]) await expect(box(1), `${when}, before any press`).toContainText(words)
      const line = box(1).locator('[data-testid="org-request-read"][aria-expanded="false"]')
      if (await line.count()) await line.click()
    }
    await both(when)
    // Once, in the Request that was going on as they came; the questions wait all the same.
    await expect(card().getByText(NONE).filter({ visible: true }), when).toHaveCount(1)
    await expect(card().locator('[data-request]').filter({ hasText: NONE }), when).toHaveCount(1)
    expect(await box(1).evaluate((el, all) => all.map((x) => (el.textContent ?? '').indexOf(x)), [FAR, AGAIN, NONE]).then((at) => at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]!))), `${when}: each by its time`).toBe(true)
    await shot(page, card(), `${when}-${s.w}`)
    if (!when.endsWith('loaded')) pane = await openPane(page, s, lead)
  }
  await box(1).scrollIntoViewIfNeeded()
  await shot(page, card(), `7-loaded-whole-${s.w}`)
  const SIZE = 'The far bed is four feet wide and nine long.'
  await agentLine(page, request, lead.sid, `${SIZE}\n\n<walnut-card thread="${id}" state="answered" continues="#${far} #${again}"/>`)
  await expect(box(1)).toContainText(SIZE, { timeout: 60_000 })
  await noLongerWaits(box(1))
  await shot(page, card(), `7-both-named-${s.w}`)
})

// 2026-12-27: the line at the foot moved into the first box after a reload, and one reply that named none ended both.
for (const s of SIZES) test(`a line in no Request and a Reply in the first box: words that name none answer neither and move neither, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`none${s.w}`)!, id = threadOf(s, 'none'), FIRST = 'Which shelf was wet?', TAP = 'Is the tap by the wall shut?', LONG = 'How long did the shelf stay wet?'
  let pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  // Whole, or folded to its line once the page is loaded anew.
  const box = (words: string) => card().locator('[data-request]').filter({ hasText: words })
  const sends = async (words: string) => { await expect(page.locator('textarea:focus')).toBeVisible(); await page.keyboard.type(words); await page.keyboard.press('Enter'); return numberOf(request, lead.task, id, words) }
  const reply = async (words: string) => { await card().getByTestId('org-thread-box-reply').filter({ visible: true }).first().click(); return sends(words) }
  // A line that names no Request: each Request has its own field on the card, and the card none beside the last one's, so it comes from another page.
  const line = async (words: string) => { await send(request, 'post', `/api/v1/tasks/${lead.task}/threads`, { thread: id, text: words }); const no = await numberOf(request, lead.task, id, words); await expect(box(words)).toHaveCount(1); return no }
  const waiting = async () => { const t = await stored(request, lead.task, id); return (t.status5.unanswered ?? []).map((x) => t.messages.find((m) => m.id === x)?.text) }

  await line('Is the shut valve warm?')
  await reply(FIRST)
  // Named by nothing while several wait, these words stand in the Request that was going on as they came.
  await agentSays(page, request, lead.task, id, { reply: '**The lower shelf was wet.** The upper one stayed dry.', state: 'answered' })
  await expect(card()).toContainText('The upper one stayed dry.')
  const nos = (await stored(request, lead.task, id)).messages.slice(1).map((m) => `#${m.req}`), DONE = 'The timer is changed and the valve is cold.'
  await agentLine(page, request, lead.sid, `${DONE}\n\n<walnut-card thread="${id}" state="answered" continues="${[...new Set(nos)].join(' ')}"/>`)
  await expect(card()).toContainText(DONE, { timeout: 60_000 })
  await expect.poll(waiting).toEqual([])

  await line(TAP)
  const long = await reply(LONG)
  const NONE = 'Two hours. Then all was dry.'
  /** Both wait, each in its own box; `none`: the words that name none stand on the card once, in one Request. */
  const both = async (when: string, none: boolean) => {
    for (const words of [TAP, LONG]) {
      await expect(box(words), `${when}: ${words}`).toHaveCount(1)
      await beside(box(words), [words], when)
    }
    await expect(box(LONG), `${when}: in the first box`).toContainText(FIRST)
    await expect(box(TAP), `${when}: in a box of its own`).not.toContainText(FIRST)
    if (none) await expect(card().getByText(NONE).filter({ visible: true }), when).toHaveCount(1)
    if (none) await expect(card().locator('[data-request]').filter({ hasText: NONE }), when).toHaveCount(1)
    // By its time: under what he asked before it, the page never drawn anew.
    if (none) expect(await box(NONE).evaluate((el, [his, news]) => { const text = el.textContent ?? ''; return text.indexOf(his!) >= 0 && text.indexOf(news!) > text.indexOf(his!) }, [LONG, NONE]), `${when}: said after his question`).toBe(true)
    expect(await waiting(), when).toEqual([TAP, LONG])
  }
  await both('asked', false)
  await shot(page, card(), `8-both-asked-${s.w}`)
  await agentSays(page, request, lead.task, id, { reply: NONE, state: 'answered' })
  await expect(card()).toContainText(NONE)
  await both('named none', true)
  await shot(page, card(), `8-named-none-${s.w}`)
  pane = await openPane(page, s, lead)
  // Loaded anew both stand, and each says that its result is still to come; what was said before LONG is in the one line over it.
  for (const words of [LONG, TAP]) { await expect(box(words)).not.toHaveAttribute('data-folded'); await expect(box(words).getByTestId('org-request-wip')).toHaveText('WIP') }
  await box(LONG).locator('[data-testid="org-request-read"][aria-expanded="false"]').click()
  await both('loaded again', true)
  await shot(page, card(), `8-named-none-loaded-${s.w}`)

  // One is named; the other waits alone, so the next words that name none are its answer.
  await agentLine(page, request, lead.sid, `It was wet for two hours in all.\n\n<walnut-card thread="${id}" state="answered" continues="#${long}"/>`)
  await expect(box(LONG)).toContainText('It was wet for two hours in all.', { timeout: 60_000 })
  await noLongerWaits(box(LONG))
  expect(await waiting(), 'one named').toEqual([TAP])
  await agentSays(page, request, lead.task, id, { reply: 'The tap is shut and dry.', state: 'answered' })
  await expect(box(TAP)).toContainText('The tap is shut and dry.')
  await noLongerWaits(card())
  expect(await waiting(), 'one waited').toEqual([])
  await shot(page, card(), `8-both-answered-${s.w}`)
})

// his sentence stood in the room his field had, beside his words, and pressed them to a grey line till he loaded the page again.
for (const s of SIZES) test(`what he sends with Reply beside messages still to read is read whole, at once, filed and loaded again, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`reply${s.w}`)!, id = threadOf(s, 'reply'), HIS = 'and how wide is it at the gate'
  let pane = await openPane(page, s, lead)
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), box = () => card().locator('[data-request][data-n="1"]')
  await box().getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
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

// his sentence stood twice in the Request till he loaded the page again.
for (const s of SIZES) test(`one sentence that replies to a Request and ends its decision stands once, at once, filed and loaded again, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`decides${s.w}`)!, id = threadOf(s, 'decides'), HIS = 'neither, make it as deep as the near one', ASK = 'One foot or two?'
  await nodeSays(request, lead.task, id, { state: 'needs', user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes', reply: 'The far bed can go one foot down or two.', ask: ASK, options: [{ id: 'a', label: 'One foot' }, { id: 'b', label: 'Two feet' }] })
  let pane = await openPane(page, s, lead)
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), box = () => card().locator('[data-request][data-n="1"]')
  await expect(box().getByTestId('org-answer-option'), 'the decision stands in its Request').toHaveCount(2)
  await expect(box()).toContainText('The far bed gets sun until three.')
  // The lighter card has one field for both while its decision waits: the last of the options.
  await (LIGHT_RUN ? box().locator('.light-choices textarea') : box().getByTestId('org-thread-box-reply')).filter({ visible: true }).last().click()
  await expect(page.locator('textarea:focus')).toBeVisible()
  await page.keyboard.type(HIS)
  await page.keyboard.press('Enter')
  const once = async (when: string) => {
    // As the answer to the decision it is in the card's own line of where it stands too, after what he did.
    await expect(card().getByText(HIS, { exact: LIGHT_RUN }).filter({ visible: true }), when).toHaveCount(1)
    await expect(box().getByText(HIS).filter({ visible: true }), `${when}: in its Request`).toHaveCount(1)
    // Typed in the decision's own field it is the answer the agent asked for, and nothing of his waits.
    if (!LIGHT_RUN) await beside(box(), [HIS], when)
  }
  await once('at his press')
  await shot(page, card(), `9-one-sentence-${s.w}`)
  await expect.poll(async () => (await stored(request, lead.task, id)).messages.some((m) => m.text === HIS), { timeout: 30_000 }).toBe(true)
  await expect(card().locator('[data-testid="org-answer-option"]:not([disabled])'), 'the decision is over').toHaveCount(0)
  await once('filed')
  await shot(page, card(), `9-one-sentence-filed-${s.w}`)
  pane = await openPane(page, s, lead)
  await once('loaded again')
  await expect(card().getByTestId('org-thread-decided-options'), 'the decision is in the line of what he is through with').toHaveCount(0)
  await shot(page, card(), `9-one-sentence-loaded-${s.w}`)
  await box().locator('[data-testid="org-request-read"][aria-expanded="false"]').click()
  await expect(card().getByTestId('org-thread-decided-options'), 'whole in the line, opened').toHaveCount(1)
  await once('opened')
  await shot(page, card(), `9-one-sentence-opened-${s.w}`)
})

for (const s of SIZES) test(`Time by thread: a line of his with no title waits on while his Reply before it is answered, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`line${s.w}`)!, id = threadOf(s, 'line'), LINE = 'where do the bulbs go this year', MORE = 'and does it get wind'
  await send(request, 'post', `/api/v1/tasks/${lead.task}/threads`, { thread: id, text: LINE })
  const no = await numberOf(request, lead.task, id, LINE)
  let pane = await openPane(page, s, lead)
  const toTime = async () => {
    await pane.getByTestId('org-threads-view-time').first().click()
    await timeBy(pane, 'thread')
  }
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).filter({ visible: true }).first()
  await toTime()
  const first = card().locator('[data-request][data-n="1"]')
  await first.getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
  await page.keyboard.type(MORE)
  await page.keyboard.press('Enter')
  const more = await numberOf(request, lead.task, id, MORE)
  const WIND = 'The hedge keeps the wind off the far bed.'
  await agentLine(page, request, lead.sid, `${WIND}\n\n<walnut-card thread="${id}" state="answered" continues="#${more}"/>`)
  await expect(first).toContainText(WIND, { timeout: 60_000 })
  expect((await stored(request, lead.task, id)).status5.unanswered?.length, `#${no} waits`).toBe(1)
  // Sent from the Request's own Reply, his words reply to the Request, never to the line that only stands in it.
  const all = (await stored(request, lead.task, id)).messages, line = all.find((m) => m.text === LINE)!
  expect(all.find((m) => m.text === MORE)!.re, 'the message his Reply is stored on').toBe(all[0]!.id)
  expect(all[0]!.id, 'not the line').not.toBe(line.id)
  for (const step of ['6-line-waits', '6-line-waits-loaded']) {
    // No agent has titled it, so it stands in the Request that was going on as he wrote it. Loaded anew it stands there in the open with no press, over the later one that is answered, and the Request says that a result is still to come.
    const its = first.locator('.org-request-said').filter({ hasText: LINE })
    await expect(its).toHaveCount(1)
    await expect(its).toBeVisible()
    await expect(card().getByText(LINE).filter({ visible: true }), 'once on the card').toHaveCount(1)
    await stillWaits(first)
    await expect(first).not.toHaveAttribute('data-grey')
    await saysNotRead(first, step)
    await shot(page, card(), `${step}-${s.w}`)
    if (step === '6-line-waits') { pane = await openPane(page, s, lead); await toTime() }
  }
})
