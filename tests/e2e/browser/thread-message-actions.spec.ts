/**
 * His Snooze of ONE message of a thread card, from its own "..." (stage 3 of his thread design, with
 * threads_keys_below; web/src/components/org/conversation-status.ts boxSnoozeOf, thread-card-box-menu.tsx), on a
 * node's Threads-only view at 1280 and 390 px, the switches as production has them. Real server, his real clicks,
 * invented garden threads, each message stored with its id as the store writes it.
 *
 *  1. Snooze 10 min: that message alone says Wait and until when, greyed where it stands; no other message, no
 *     card and no line moves or changes, and the head goes on asking for the rest. End snooze gives it back. A
 *     message he acknowledged has no such row.
 *  2. The same on a card another press of his holds greyed: said at once, and "Acknowledge n replies" leaves it out.
 *  3. The same on a card of a task below, and on a Request (threads_request_response).
 *     On a card of two messages, at 1440 and 390 px: the card's own "Acknowledge n replies" keeps its room. Two quick
 *     presses, the first not answered yet: both stay put aside. A decision: greyed with its choices, which still work.
 *  4. Ten minutes on the page's clock later it asks to be read again, with no reload (the server's own clock has
 *     not moved, so this is also a server a little behind the page).
 *  5. threads_keys_below off: no such row, as before.
 *
 * Stills of each step: test-results/message-snooze/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { holdsStill } from './holds-still-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden snoozes ${STAMP}`
const STILLS = process.env.MESSAGE_SNOOZE_STILLS ?? 'test-results/message-snooze'
const SWITCH = 'threads_keys_below', REQUESTS = 'threads_request_response'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up', 'threads_ack_stays', 'threads_holding_ack'].map((f) => [f, true]))
const WIDTHS = [1280, 390] as const
type Width = (typeof WIDTHS)[number]

/** Each width has threads of its own: a walk changes what it reads. Hex only, as the store makes ids. */
const TAG: Record<Width, string> = { 1280: 'a', 390: 'b' }
const WALK = 1, HELD = 2, BELOW = 3, ASKED = 4, BACK = 5, OFF = 6, TWO = 7, QUICK = 8, DECIDE = 9
const threadId = (w: Width, card: number) => `th-0000000c${TAG[w]}0${card}0`
const msg = (w: Width, card: number, n: number) => `tm-0000000c${TAG[w]}${card}0${n}`
const rp = (m: string) => m.replace('tm-', 'rp-')

const made: string[] = []
const lead = { task: '', below: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const QA = [
  ['How deep do the bulbs go?', 'Three times their own height, pointed end up.'],
  ['Which bed gets the red ones?', 'The south bed, along the path.'],
  ['Who brings the watering can?', 'The neighbour, on Saturday morning.'],
] as const
/** Message `n` of his with the node's answer, stored as the store writes it. */
function message(w: Width, card: number, n: number, read = false) {
  const id = msg(w, card, n), [text, answer] = QA[n - 1]!, when = at(59 - n * 10)
  const acted = read ? { acted: { how: 'ack', at: at(25) } } : {}
  return {
    id, at: at(60 - n * 10), text, via: 'chat', req: n, round: 'A', readsNothing: true, asks: `Bed ${n}`, ...(read ? { readAt: at(25) } : {}),
    answer: { text: answer, at: when, part: true }, replies: [{ name: 'A1', id: rp(id), at: when, filedAt: when, kind: 'answer', text: answer, from: 'answer', ...acted }],
  }
}
const card = (w: Width, n: number, title: string, messages: unknown[], more: Record<string, unknown> = {}) => ({
  id: threadId(w, n), title: `${title} ${w} ${STAMP}`, titled: true, latest: 'The bulbs are in the shed', state: 'answered', createdAt: at(90), updatedAt: at(5), messages, ...more,
})
const choices = (w: Width, n: number, ask: string, reply: string) => ({
  state: 'needs', needsAt: at(5), askId: `ask-0000000c${TAG[w]}${n}`, ask, reply, replyIs: 'reply', replyAt: at(5),
  options: ['Saturday morning', 'Sunday morning'].map((label, i) => ({ id: `day-${i + 1}`, label })),
})
/** Message 1 with the node's question filed under it as a reply of its own, as the store files a decision. */
const asking = (w: Width, n: number) => {
  const m = message(w, n, 1)
  const ask = 'Which day do we plant?'
  return { ...m, replies: [...m.replies, { name: 'A2', id: rp(msg(w, n, 9)), at: at(5), filedAt: at(5), kind: 'ask', from: 'ask', text: ask, ask, askId: `ask-0000000c${TAG[w]}${n}`, options: ['Saturday morning', 'Sunday morning'] }] }
}
const three = (w: Width, n: number) => [message(w, n, 1), message(w, n, 2), message(w, n, 3)]

// In order, in one worker; one that fails leaves the others to run.
test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Tulip beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  lead.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the pears ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(lead.below)
  writeLeadThreads(walnutHome, lead.task, WIDTHS.flatMap((w) => [
    card(w, WALK, 'Tulip bed', three(w, WALK)), card(w, HELD, 'Red bed', three(w, HELD)), card(w, ASKED, 'Watering', three(w, ASKED)),
    card(w, BACK, 'Apple tree', [message(w, BACK, 1), message(w, BACK, 2)]), card(w, OFF, 'Bean poles', [message(w, OFF, 1), message(w, OFF, 2)]),
    card(w, TWO, 'Rose bed', [message(w, TWO, 1), message(w, TWO, 2)]), card(w, QUICK, 'Herb bed', three(w, QUICK)),
    card(w, DECIDE, 'Planting day', [asking(w, DECIDE)], choices(w, DECIDE, 'Which day do we plant?', 'The ground is dug and the bulbs are in the shed.')),
  ]))
  writeLeadThreads(walnutHome, lead.below, WIDTHS.map((w) => card(w, BELOW, 'Pear trees', three(w, BELOW), {
    ...choices(w, BELOW, 'Which day do we prune the pears?', 'The shears are sharp and the ladder is up.'), by: `task:${lead.below}`,
  })))
  await send(request, 'patch', `/api/tasks/${lead.below}`, { threads_on: true })
  // The lead's own session, on the stand-in CLI: its panel is where he opens Threads only.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** The Threads-only page at `width`, and card `id` drawn open on it, its top at the list's. */
async function openCard(page: Page, width: Width, id: string, { on = [SWITCH], off = [REQUESTS], view: px = width }: { on?: string[]; off?: string[]; view?: number } = {}): Promise<Locator> {
  await page.setViewportSize({ width: px, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, ...on], off)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const it = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await it.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    await it.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(it).toHaveCount(1, { timeout: 15_000 })
  const show = it.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(it.getByTestId('org-thread-boxes')).toBeVisible()
  await it.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return it
}
const boxOf = (it: Locator, entry: string) => it.locator(`[data-testid="org-thread-entry"][data-entry="${entry}"]`)
const word = (box: Locator) => box.getByTestId('org-conversation-status')
const headWord = (it: Locator) => it.getByTestId('org-thread-state').first()
const READ = 'Needs you', AWAY = /^Snoozed until \S/

async function openMenu(page: Page, box: Locator): Promise<Locator> {
  await box.getByTestId('org-thread-box-more').click()
  const menu = page.getByTestId('org-thread-box-menu')
  await expect(menu).toBeVisible()
  return menu
}
/** His press on `label` in the box's menu, and the ids it names. */
async function press(page: Page, box: Locator, label: 'Snooze 10 min' | 'End snooze'): Promise<Array<{ id: string; for: string | null }>> {
  const menu = await openMenu(page, box)
  const wrote = page.waitForResponse((r) => r.request().method() === 'PATCH' && !!(r.request().postDataJSON() as { snooze_replies?: unknown } | null)?.snooze_replies)
  await menu.getByText(label, { exact: true }).click()
  const r = await wrote
  expect(r.ok(), await r.text()).toBe(true)
  return (r.request().postDataJSON() as { snooze_replies: Array<{ id: string; for: string | null }> }).snooze_replies
}
/** Where every card, message and card's end of the list stands, by what it is. */
const places = (it: Locator) => it.evaluate((el) => Object.fromEntries(Array.from(el.closest('.org-thread-list, .org-threads, [data-testid="threads-only-view"]')!.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy]), [data-testid="org-thread-entry"], [data-testid="org-thread-group-head"], .is-card-field, .is-card-field textarea, .ask-card-answer, .ask-card-tools, .org-thread-ack-all, .org-thread-ack-all-room'))
  .map((x, i) => { const r = x.getBoundingClientRect(); return [`${i} ${x.dataset.threadId ?? x.dataset.entry ?? (/ack-all/.test(x.className) ? 'the card\'s key' : x.dataset.testid ?? 'field')}`, [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' ')] })))
/** What every message of the card but `but` says, with its keys. */
const others = (it: Locator, but: string) => it.locator(`[data-testid="org-thread-entry"]:not([data-entry="${but}"])`).evaluateAll((els) => els.map((el) => `${(el as HTMLElement).dataset.entry} ${el.hasAttribute('data-grey')} ${el.textContent}`))
/** Those places once they stood the same through 20 painted frames. */
async function placesAtRest(page: Page, it: Locator): Promise<Awaited<ReturnType<typeof places>>> {
  let was = await places(it)
  for (let same = 0; same < 10;) {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const now = await places(it)
    same = JSON.stringify(now) === JSON.stringify(was) ? same + 1 : 0
    was = now
  }
  return was
}

async function still(page: Page, it: Locator, name: string, width: Width): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  const b = (await it.boundingBox())!, view = page.viewportSize()!
  const x = Math.max(0, b.x - 8), y = Math.max(0, b.y - 8)
  await page.screenshot({ path: `${STILLS}/${name}-${width}.png`, clip: { x, y, width: Math.min(1280, view.width - x, b.width + 16), height: Math.max(1, Math.min(view.height, b.y + b.height + 8) - y) }, animations: 'disabled' })
}
const storedStatus = async (request: APIRequestContext, task: string, id: string) => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; status5: { messages: Record<string, string> } }> }).threads.find((t) => t.id === id)!.status5.messages

for (const width of WIDTHS) {
  test(`${width}: Snooze 10 min puts one message aside where it stands, and End snooze brings it back`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const it = await openCard(page, width, threadId(width, WALK))
    const id = msg(width, WALK, 2), box = boxOf(it, id)
    await expect(headWord(it)).toHaveText(READ)
    const was = await places(it), rest = await others(it, id), said = await box.innerText()
    await openMenu(page, box)
    await still(page, it, 'menu', width)
    await page.keyboard.press('Escape')
    expect(await press(page, box, 'Snooze 10 min')).toEqual([{ id: rp(id), for: '10m', words: QA[1][1] }])
    await expect(word(box)).toHaveText(AWAY)
    await expect(box).toHaveAttribute('data-grey', '')
    await still(page, it, 'snoozed', width)
    await holdsStill(page, async () => { expect(await places(it), 'nothing moved').toEqual(was) }, 1_500)
    expect(await others(it, id), 'no other message changed').toEqual(rest)
    await expect(headWord(it), 'two more ask him').toHaveText(READ)
    expect(await storedStatus(request, lead.task, threadId(width, WALK))).toMatchObject({ [rp(msg(width, WALK, 1))]: 'read', [rp(id)]: 'wait', [rp(msg(width, WALK, 3))]: 'read' })

    expect(await press(page, box, 'End snooze')).toEqual([{ id: rp(id), for: null }])
    await expect(box).not.toHaveAttribute('data-grey', '')
    await expect.poll(() => box.innerText(), 'it says what it said').toBe(said)
    await still(page, it, 'undone', width)
    expect(await places(it), 'back as it was').toEqual(was)
    expect(await others(it, id)).toEqual(rest)
    expect((await storedStatus(request, lead.task, threadId(width, WALK)))[rp(id)]).toBe('read')
    expect(errors).toEqual([])
  })

  test(`${width}: on a card another press of his holds greyed, it is said at once`, async ({ page, request }) => {
    const it = await openCard(page, width, threadId(width, HELD))
    const first = boxOf(it, msg(width, HELD, 1)), id = msg(width, HELD, 2), box = boxOf(it, id)
    await first.getByTestId('org-thread-entry-ack').click()
    await expect(first).toHaveAttribute('data-ack-stay-box', /.*/)
    await expect.poll(async () => (await storedStatus(request, lead.task, threadId(width, HELD)))[rp(msg(width, HELD, 1))]).toBe('acknowledged')
    const was = await places(it)
    await press(page, box, 'Snooze 10 min')
    await expect(word(box)).toHaveText(AWAY)
    await still(page, it, 'held', width)
    await holdsStill(page, async () => { expect(await places(it), 'nothing moved').toEqual(was) }, 1_000)
    await expect(headWord(it), 'the third one asks him').toHaveText(READ)
    const batch = it.getByTestId('org-thread-ack-all')
    if (await batch.count()) await expect(batch, 'it does not read the one put aside').toHaveAttribute('data-n', '1')
    await press(page, box, 'End snooze')
    await expect(box).not.toHaveAttribute('data-grey', '')
    expect(await places(it)).toEqual(was)
    // The one he acknowledged has no such row, once its grey is over (a page drawn anew).
    const anew = await openCard(page, width, threadId(width, HELD))
    await anew.getByTestId('org-thread-history').click()
    const line = anew.getByTestId('org-thread-box-line')
    if (await line.count()) await line.first().click()
    const more = boxOf(anew, msg(width, HELD, 1)).getByTestId('org-thread-box-more')
    if (await more.count()) { await more.click(); await expect(page.getByTestId('org-thread-box-menu')).toBeVisible(); await expect(page.getByTestId('org-thread-box-menu').getByText(/snooze/i)).toHaveCount(0) }
  })

  test(`${width}: a card of a task below`, async ({ page, request }) => {
    const it = await openCard(page, width, threadId(width, BELOW))
    await expect(it).toHaveClass(/is-popped/)
    const id = msg(width, BELOW, 2), box = boxOf(it, id)
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const was = await places(it), rest = await others(it, id), head = await headWord(it).textContent()
    expect(await press(page, box, 'Snooze 10 min')).toEqual([{ id: rp(id), for: '10m', words: QA[1][1] }])
    await expect(word(box)).toHaveText(AWAY)
    await still(page, it, 'below-snoozed', width)
    await holdsStill(page, async () => { expect(await places(it), 'nothing moved').toEqual(was) }, 1_000)
    expect(await others(it, id)).toEqual(rest)
    await expect(headWord(it), 'the decision is still his').toHaveText(head!)
    expect((await storedStatus(request, lead.below, threadId(width, BELOW)))[rp(id)], 'stored where the thread lives').toBe('wait')
    await press(page, box, 'End snooze')
    await expect(box).not.toHaveAttribute('data-grey', '')
    expect(await places(it)).toEqual(was)
    expect((await storedStatus(request, lead.below, threadId(width, BELOW)))[rp(id)]).toBe('read')
  })

  test(`${width}: a Request of the card`, async ({ page }) => {
    const it = await openCard(page, width, threadId(width, ASKED), { on: [SWITCH, REQUESTS], off: [] })
    const box = it.locator('[data-request][data-n="2"]'), id = msg(width, ASKED, 2)
    const was = await places(it)
    expect(await press(page, box, 'Snooze 10 min')).toEqual([{ id: rp(id), for: '10m', words: QA[1][1] }])
    await expect(word(box)).toHaveText(AWAY)
    await expect(box).toHaveAttribute('data-grey', '')
    await still(page, it, 'request-snoozed', width)
    await holdsStill(page, async () => { expect(await places(it), 'nothing moved').toEqual(was) }, 1_000)
    await press(page, box, 'End snooze')
    await expect(box).not.toHaveAttribute('data-grey', '')
    expect(await places(it)).toEqual(was)
  })
}

for (const [width, view] of [[1280, 1440], [390, 390]] as const) {
  test(`${view}: on a card of two messages his Snooze and its end move nothing`, async ({ page }) => {
    const it = await openCard(page, width, threadId(width, TWO), { view })
    const [a, b] = [1, 2].map((n) => boxOf(it, msg(width, TWO, n))) as [Locator, Locator]
    await expect(it.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2 replies')
    // The card's last row takes its size a frame after the draw (keys-below.ts measures it).
    const was = await placesAtRest(page, it)
    await press(page, a, 'Snooze 10 min')
    await expect(word(a)).toHaveText(AWAY)
    await expect(it.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 1 reply')
    await still(page, it, 'two-snoozed', width)
    await holdsStill(page, async () => { expect(await places(it), 'one put aside').toEqual(was) }, 1_000)
    await press(page, b, 'Snooze 10 min')
    await expect(word(b)).toHaveText(AWAY)
    await expect(it.getByTestId('org-thread-ack-all'), 'nothing left to read').toHaveCount(0)
    await holdsStill(page, async () => { expect(await places(it), 'both put aside').toEqual(was) }, 1_000)
    await press(page, b, 'End snooze')
    await press(page, a, 'End snooze')
    await expect(it.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2 replies')
    await holdsStill(page, async () => { expect(await places(it), 'both back').toEqual(was) }, 1_000)
  })

  test(`${width}: a decision waits with its choices, and one of them still answers it`, async ({ page, request }) => {
    const it = await openCard(page, width, threadId(width, DECIDE))
    const box = it.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
    const stored = async () => Object.values(await storedStatus(request, lead.task, threadId(width, DECIDE)))
    await expect(headWord(it)).toHaveText('Needs you')
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const was = await placesAtRest(page, it)
    const named = await press(page, box, 'Snooze 10 min')
    // Named by the words stored on it, which the server holds the press to: what the agent said above its question.
    expect(named).toEqual([{ id: rp(msg(width, DECIDE, 9)), for: '10m', words: 'The ground is dug and the bulbs are in the shed.' }])
    await expect(word(box)).toHaveText(AWAY)
    await expect(box).toHaveAttribute('data-grey', '')
    await still(page, it, 'decision-snoozed', width)
    await holdsStill(page, async () => { expect(await places(it), 'nothing moved').toEqual(was) }, 1_000)
    await expect(headWord(it), 'the other message asks him').toHaveText(READ)
    expect(await stored()).toContain('wait')
    await press(page, box, 'End snooze')
    await expect(headWord(it)).toHaveText('Needs you')
    expect(await places(it)).toEqual(was)
    await press(page, box, 'Snooze 10 min')
    await expect(word(box)).toHaveText(AWAY)
    const choice = box.getByTestId('org-answer-option').first()
    await expect(choice).toBeEnabled()
    await choice.click()
    await expect.poll(stored, { message: 'his answer ends the snooze', timeout: 20_000 }).not.toContain('wait')
    expect(await stored()).not.toContain('decide')
  })
}

test('two quick presses, the first not answered yet: both messages stay put aside', async ({ page }) => {
  const it = await openCard(page, 1280, threadId(1280, QUICK))
  const [a, b] = [1, 2].map((n) => boxOf(it, msg(1280, QUICK, n))) as [Locator, Locator]
  // The first write reaches the server late; the list is read again only once both were answered.
  let held = true
  const free: Array<() => void> = []
  await page.route((u) => /\/threads(\/|\?|$)/.test(u.pathname + u.search), async (route) => {
    if (held && route.request().method() !== 'POST') await new Promise<void>((go) => free.push(go))
    await route.continue()
  })
  for (const box of [a, b]) await (await openMenu(page, box)).getByText('Snooze 10 min', { exact: true }).click()
  await expect(word(b)).toHaveText(AWAY)
  await holdsStill(page, async () => { expect(await a.getAttribute('data-grey'), 'the first one too').toBe('') }, 800)
  held = false
  for (const go of free) go()
  await expect(word(a)).toHaveText(AWAY)
  await holdsStill(page, async () => { expect([await a.getAttribute('data-grey'), await b.getAttribute('data-grey')]).toEqual(['', '']) }, 1_500)
})

test('ten minutes later the message asks to be read again, with no reload', async ({ page }) => {
  await page.clock.install()
  const it = await openCard(page, 1280, threadId(1280, BACK))
  const box = boxOf(it, msg(1280, BACK, 1))
  await page.evaluate(() => { (window as unknown as { samePage?: true }).samePage = true })
  await press(page, box, 'Snooze 10 min')
  await expect(word(box)).toHaveText(AWAY)
  await page.clock.fastForward('09:00')
  await expect(word(box), 'a minute early it still waits').toHaveText(AWAY)
  await page.clock.fastForward('01:30')
  await expect(box).not.toHaveAttribute('data-grey', '')
  await expect((await openMenu(page, box)).getByText('Snooze 10 min')).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { samePage?: true }).samePage)).toBe(true)
})

test('threads_keys_below off: a box\'s menu has no Snooze, only the way to its message in the chat', async ({ page }) => {
  const it = await openCard(page, 1280, threadId(1280, OFF), { on: [], off: [SWITCH, REQUESTS] })
  await expect(boxOf(it, msg(1280, OFF, 1))).toBeVisible()
  await boxOf(it, msg(1280, OFF, 1)).getByTestId('org-thread-box-more').click()
  await expect(page.getByTestId('org-thread-box-menu').getByRole('menuitem')).toHaveText(['Show in chat'])
})
