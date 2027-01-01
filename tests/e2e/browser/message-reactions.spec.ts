/**
 * An emoji on his message in place of words that only say it was received (src/core/org/message-reactions.ts). He says something
 * that asks for nothing; the agent puts one emoji on it. In the chat it stands on his bubble's lower left corner, live and loaded again, with no
 * bubble and no card of its own; in a Request on the Threads page nothing is left for him: no Acknowledge, no
 * empty box, and his message stored with the emoji. A question the agent only took in so far still waits for its answer.
 * Real server and real clicks at both widths; the CLI is the mock. Invented garden data.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { TIME_SERVER_ON } from './thread-time-helpers'
import { mainComposer } from './threads-helpers'
import { shot } from './thread-look-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card']
const SERVER_ON = { ...TIME_SERVER_ON, ...Object.fromEntries(['threads_request_response', 'threads_reply_is_card', 'threads_reply_tag', 'threads_box_input', 'threads_answer_before_ask', 'threads_choice_reads_box'].map((k) => [k, true])) }
const SIZES = [{ w: 1568, h: 995 }, { w: 390, h: 844 }] as const
type Size = (typeof SIZES)[number]
const UP = '\u{1F44D}'
const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString()
const threadOf = (s: Size) => `th-00000e${s.w === 390 ? 2 : 1}00000`
/** `read`: he is through with it, so its head says Done. */
const seeds = (s: Size, read = false) => ({
  id: threadOf(s), title: `Seed order ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(40), latest: 'Two packets are chosen',
  messages: [{ id: `tm-00000e${s.w}1`, at: at(63), text: 'which seeds do we need', asks: 'Which seeds do we need?', via: 'chat', req: 1, round: 'A', readsNothing: true, answer: { text: 'Beans and peas, one packet each.', at: at(60) }, replies: [{ name: 'A1', id: `rp-00000e${s.w}10`, at: at(60), filedAt: at(60), from: 'answer', placed: true, kind: 'answer', text: 'Beans and peas, one packet each.', ...(read ? { acted: { how: 'ack', at: at(50) } } : {}) }] }],
})

const leads = new Map<string, { task: string; sid: string }>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const s of SIZES) for (const where of ['page', 'light', 'chat', 'foot']) {
    const project = `Seeds ${where} ${s.w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Order ${where}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    leads.set(`${where}${s.w}`, { task, sid: await startNode(request, task) })
    if (where !== 'chat') {
      writeLeadThreads(walnutHome, task, [seeds(s, where === 'foot')])
      await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
    }
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function openPanel(page: Page, s: Size, sid: string, light = false): Promise<Locator> {
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, light ? [...PAGE_ON, 'threads_light_card'] : PAGE_ON, light ? [] : ['threads_light_card'])
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 60_000 })
  return panel
}

interface Stored { status5: { unanswered?: string[] }; messages: Array<{ id: string; text: string; req?: number; reactions?: Array<{ emoji: string }>; replies?: unknown[] }> }
const stored = async (request: APIRequestContext, task: string, id: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads/${id}`)).json()) as { thread: Stored }).thread
/** The agent's words at the end of a turn no message of his started. */
const agentSays = (request: APIRequestContext, sid: string, text: string) =>
  request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `stream-partial-say:${Buffer.from(text).toString('base64url')}` }, headers: { 'x-walnut-caller-sid': sid } }).then(async (r) => expect(r.ok(), await r.text()).toBe(true))

/** Where the emoji of `in_` stands: on the lower left corner of the last bubble that matches, over its edge, or how far from it. */
const corner = (in_: Locator, bubble: string) => in_.evaluate((el, sel) => {
  const its = el.querySelector('[data-testid="message-reactions"]')?.getBoundingClientRect(), his = [...el.querySelectorAll(sel)].filter((x) => x.getBoundingClientRect().height > 0).at(-1)?.getBoundingClientRect()
  if (!its || !his) return 'not drawn'
  return Math.abs(his.left - its.left - 12) < 3 && its.top < his.bottom && its.bottom > his.bottom && its.bottom < his.bottom + 14 ? 'on its lower left corner' : `left ${its.left - his.left}, top ${its.top - his.bottom}, bottom ${its.bottom - his.bottom}`
}, bubble)

for (const s of SIZES) for (const light of [false, true]) test(`Threads page: an emoji on what he said leaves nothing to answer or press, a question still waits, ${s.w}${light ? ', lighter card' : ''}`, async ({ page, request }) => {
  const lead = leads.get(`${light ? 'light' : 'page'}${s.w}`)!, id = threadOf(s), when = light ? '.org-request-lead' : '.org-request-when'
  const card = (p: Locator) => p.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  const box = (p: Locator) => card(p).locator('[data-request][data-n="1"]')
  const open = async () => {
    const p = (await openPanel(page, s, lead.sid, light)).getByTestId('threads-only-view')
    // A card with nothing for him is behind the line of its group as the page is loaded: at work, or done once an emoji was the whole answer.
    const group = p.getByRole('button', { name: /^(WIP|Done)\b/ }).first()
    await expect(card(p).or(group).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })
    if (!(await card(p).isVisible())) await group.click()
    await expect(card(p)).toBeVisible()
    return p
  }
  let pane = await open()
  const replyKey = () => (light ? box(pane).getByRole('button', { name: 'Reply', exact: true }) : box(pane).locator('.reply-open-plain')).filter({ visible: true }).last()
  const reply = async (words: string): Promise<number> => {
    await replyKey().click()
    await expect(page.locator('textarea:focus')).toBeVisible()
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    let no: number | undefined
    await expect.poll(async () => (no = (await stored(request, lead.task, id)).messages.find((m) => m.text === words)?.req), { timeout: 30_000 }).toBeGreaterThan(0)
    return no!
  }
  const mine = async (words: string) => (await stored(request, lead.task, id)).messages.find((m) => m.text === words)!
  const said = (words: string) => card(pane).locator('.org-request-said, .org-thread-box-sent').filter({ hasText: words })
  const TOLD = 'the beans are ordered already', ASKED = 'and how many peas'

  const told = await reply(TOLD)
  const acks = await card(pane).getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).count()
  // He may be looking at it as the emoji comes: his words and the line under them keep their height, so nothing below moves.
  const tall = async () => ({
    words: (await said(TOLD).boundingBox())?.height, line: (await said(TOLD).locator(when).boundingBox())?.height,
    request: (await box(pane).boundingBox())?.height,
  })
  // Measured once it is drawn: the card draws his words anew as they are filed.
  await expect.poll(async () => Object.values(await tall()).every((x) => x !== undefined)).toBe(true)
  const before = await tall()
  await agentSays(request, lead.sid, `<walnut-card thread="${id}" react="${UP}" continues="#${told}"/>`)
  await expect.poll(async () => (await mine(TOLD)).reactions?.[0]?.emoji, { timeout: 60_000 }).toBe(UP)
  const settled = async (at: string) => {
    // The emoji stands on his own words, and on none of the others.
    await expect(said(TOLD).getByTestId('message-reactions'), at).toHaveText(UP, { timeout: 30_000 })
    await expect(card(pane).getByTestId('message-reactions'), at).toHaveCount(1)
    if (!light) expect(await corner(said(TOLD), '.org-thread-bubble'), at).toBe('on its lower left corner')
    await expect(card(pane).getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }), `${at}: nothing new to press`).toHaveCount(acks)
    // Nothing is drawn for a reply that says nothing.
    for (const r of await card(pane).locator('[data-testid="org-request-response"]').filter({ visible: true }).all()) expect((await r.innerText()).trim(), at).not.toBe('')
    expect((await stored(request, lead.task, id)).status5.unanswered ?? [], at).toEqual([])
  }
  await settled('live')
  await expect.poll(tall, 'the emoji moves nothing').toEqual(before)
  await shot(page, card(pane), `reaction-${light ? 'light' : 'page'}-${s.w}`)
  pane = await open()
  // Nothing in it waits for him: the card and its Request are one line each, and each opens again by its own key.
  await expect(async () => {
    for (const word of ['Show', 'Expand all']) {
      const key = card(pane).getByText(word, { exact: true }).filter({ visible: true }).first()
      if (await key.isVisible()) await key.click({ timeout: 2_000 })
    }
    // On the lighter card a Request that is done with is a line that opens by a press on it.
    if (light && !(await replyKey().isVisible())) await card(pane).getByText('Which seeds do we need?').filter({ visible: true }).last().click({ timeout: 2_000 })
    await expect(replyKey()).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  await settled('loaded again')
  await shot(page, card(pane), `reaction-${light ? 'light' : 'page'}-loaded-${s.w}`)

  const asked = await reply(ASKED)
  await agentSays(request, lead.sid, `<walnut-card thread="${id}" state="wip" react="${UP}" owed="yes" continues="#${asked}" latest="Counting the rows"/>`)
  await expect.poll(async () => (await mine(ASKED)).reactions?.[0]?.emoji, { timeout: 60_000 }).toBe(UP)
  expect((await stored(request, lead.task, id)).status5.unanswered).toEqual([(await mine(ASKED)).id])
})

// 2027-01-01: the agent's emoji is its whole answer and leaves nothing to read, so the card stood in the List as it was at his send for as long as he stayed: "Replied", WIP at its
// head, and no emoji on his words, which the chat beside it showed.
for (const s of SIZES) test(`Threads page kept open: an emoji on what he typed in the card's own field stands on it as it comes, and the head says what it said before, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`foot${s.w}`)!, id = threadOf(s), words = 'the beans are ordered already'
  let pane!: Locator
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), key = () => card().getByText('Reply to thread\u2026', { exact: true }).or(card().getByPlaceholder('Reply to thread')).filter({ visible: true }).first()
  /** A card he is through with is behind the line of its group, and a line itself. */
  const open = async () => {
    pane = (await openPanel(page, s, lead.sid, true)).getByTestId('threads-only-view')
    await expect(async () => {
      if (!(await card().isVisible())) await pane.getByRole('button', { name: /\bDone\b/ }).filter({ visible: true }).first().click({ timeout: 2_000 })
      const show = card().getByTestId('org-thread-show').filter({ visible: true })
      if (await show.count()) await show.click({ timeout: 2_000 })
      await expect(key()).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 60_000 })
  }
  const says = async () => {
    const said = card().locator('.org-request-said, .org-thread-box-sent').filter({ hasText: words, visible: true })
    return {
      head: (await card().getByText(/^(Done|WIP|Needs you|Read)$/).filter({ visible: true }).allInnerTexts())[0], replied: await card().getByText('Replied').filter({ visible: true }).count(),
      keys: await card().getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).count(), greyed: await card().getAttribute('data-ack-stay') !== null,
      said: await said.count(), on: await said.getByTestId('message-reactions').filter({ visible: true }).allInnerTexts(),
    }
  }
  await open()
  expect(await says(), 'before').toEqual({ head: 'Done', replied: 0, keys: 0, greyed: false, said: 0, on: [] })
  await key().click()
  await expect(page.locator('textarea:focus')).toBeVisible()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
  const his = async () => (await stored(request, lead.task, id)).messages.find((m) => m.text === words)
  await expect.poll(async () => (await his())?.req ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
  await shot(page, card(), `reaction-foot-sent-${s.w}`)
  await agentSays(request, lead.sid, `<walnut-card thread="${id}" react="${UP}" continues="#${(await his())!.req}"/>`)
  await expect.poll(async () => (await his())?.reactions?.[0]?.emoji, { timeout: 60_000 }).toBe(UP)
  const right = { head: 'Done', replied: 0, keys: 0, greyed: false, said: 1, on: [UP] }
  await expect.poll(says, { timeout: 15_000, message: 'as the emoji comes' }).toEqual(right)
  await shot(page, card(), `reaction-foot-${s.w}`)
  await open()
  expect(await says(), 'loaded again').toMatchObject({ head: 'Done', replied: 0, keys: 0, greyed: false })
})

for (const s of SIZES) test(`chat: the emoji stands on his bubble with no answer of its own, live and loaded again, ${s.w}`, async ({ page }) => {
  const lead = leads.get(`chat${s.w}`)!
  let panel = await openPanel(page, s, lead.sid)
  const line = `stream-partial-say:${Buffer.from(`<walnut-card react="${UP}"/>`).toString('base64url')} stored`
  const composer = mainComposer(panel)
  await composer.click()
  await page.keyboard.type(line)
  const rows = () => panel.locator('.session-msg').filter({ visible: true })
  // Every frame from the first with the emoji on: it never goes as his bubble becomes a stored row.
  await panel.evaluate((el) => {
    const w = window as unknown as { emojiFrames: { with: number; without: number } }
    w.emojiFrames = { with: 0, without: 0 }
    const look = () => { if (el.querySelector('[data-testid="message-reactions"]')) w.emojiFrames.with++; else if (w.emojiFrames.with) w.emojiFrames.without++; requestAnimationFrame(look) }
    look()
  })
  await page.keyboard.press('Enter')
  const mark = () => panel.getByTestId('message-reactions')
  const shows = async (when: string) => {
    await expect(mark(), when).toHaveText(UP, { timeout: 60_000 })
    await expect(mark(), when).toBeVisible()
    // His message is the last one in the chat: the turn that only took it in drew nothing under it. The emoji is on it.
    await expect(rows().last(), when).toContainText(line)
    // Both read at one moment: his bubble becomes a stored row as the turn ends.
    await expect.poll(() => corner(panel, '.session-msg'), when).toBe('on its lower left corner')
    // Nothing new for him: the box says no "not read yet".
    await expect(mainComposer(panel), when).not.toHaveAttribute('placeholder', /not read yet/)
    // An emoji is an answer: no notice that the session said nothing.
    await expect(panel.getByText(/Session returned empty/), when).toHaveCount(0)
  }
  await shows('live')
  // Long enough for the turn to end and its rows to be read.
  const frames = () => page.evaluate(() => (window as unknown as { emojiFrames: { with: number; without: number } }).emojiFrames)
  await expect.poll(async () => { const f = await frames(); return f.with + f.without }, { timeout: 60_000 }).toBeGreaterThan(400)
  expect((await frames()).without, 'frames without the emoji once it came').toBe(0)
  await shot(page, panel, `reaction-chat-${s.w}`)
  panel = await openPanel(page, s, lead.sid)
  await shows('loaded again')
  await shot(page, panel, `reaction-chat-loaded-${s.w}`)
})
