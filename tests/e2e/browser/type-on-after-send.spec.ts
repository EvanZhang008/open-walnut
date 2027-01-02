/**
 * After a send from a box, typing goes on without a click: every letter of the second sentence is in a visible box.
 * If a sent reply greys its card and the focus moves to the card's label, the next sentence is lost and its spaces
 * scroll the list away. Covers each writable box on a thread, at once and after a pause longer than
 * the send takes, by each way words come (WAYS): keys, an input method that composes its first letter, and words put
 * into the focused box with no key at all (goes-on-helpers.ts). So the focus itself stays in the box, also between
 * the send and the next word. A new kind of box joins BOXES. Then the card in a chat and the one that floats over it
 * (their chat's rows are mocked over real threads), and the same outside a card: the chat's own box, a
 * letter's, and words the app's own microphone wrote. Real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { LIGHT_RUN, timeBy } from './card-look-run'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { answerTaskList } from './task-list-stub'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { openEndField } from './thread-end-field'
import { covered, goesOn, moved, readsPlaces, WAYS, wordsBy, type Way } from './goes-on-helpers'
import { waitForSessionLink } from './home-search-open'
import { stubEngine } from './send-waits-helpers'
import { beforeAnySend } from './sent-row-time'
import { useSyntheticMic } from './stt-failure-helpers'
import { composerMic } from './voice-selection-helpers'
import { PROD } from './thread-leave-stay-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** The floating card longer than its window: its last row is pinned over what is under the decision, where his field comes. */
const LONG = Array.from({ length: 14 }, (_, i) => `\n\nPot ${i + 1} stands on shelf ${i + 1}.`).join('')
const FIRST = 'Keep the two blue ones', NEXT = 'and the red one too, it is still whole'
const SIZES = [[1568, 995], [390, 844]] as const, PAUSES = [0, 3500] as const
type View = 'list' | 'time' | 'conversation'
/** What a card holds: a question that waits, an answer he has read, or two questions it keeps open while its agent is at work. */
type Kind = 'ask' | 'read' | 'two'
/** Each box he can write in on a thread, by the card it is on and how he comes to it. */
const BOXES: Array<{ name: string; card: Kind; view: View; open: (it: Locator) => Promise<Locator>; /** What may move from his Enter to his next word, by its words. A sentence from a Request's Reply comes in over the field, as in a chat: the field stays and what is over it goes up, all by one step (`rises`; what is pinned at the top, by less). One from a card's end does so too, and an unread answer stays in sight (request-reply-in-place.spec.ts measures that one). */ moves?: RegExp; rises?: true }> = [
  ...(['list', 'time', 'conversation'] as const).flatMap((view) => [
    { name: `a decision's own answer, ${view}`, card: 'ask' as const, view, open: endOf },
    { name: `a Request's Reply, ${view}`, card: 'read' as const, view, open: replyIn, moves: /: -\d/, rises: true },
  ]),
  ...(['list', 'time'] as const).flatMap((view) => [
    { name: `the end of a card, ${view}`, card: 'read' as const, view, open: openEndField, moves: /./ },
    { name: `his answer to the older of two open questions, ${view}`, card: 'two' as const, view, open: olderIn },
  ]),
]
async function replyIn(it: Locator, key = it.getByTestId('org-thread-box-reply').first()): Promise<Locator> { await key.click(); const f = it.getByTestId('org-thread-box-reply-field').locator('textarea').first(); await expect(f).toBeFocused(); return f }
/** A question's own answer, under its options. */
async function endOf(it: Locator): Promise<Locator> { const f = it.locator('textarea').last(); await f.click(); return f }
async function olderIn(it: Locator): Promise<Locator> { const f = it.getByTestId('org-thread-kept-answer').locator('textarea'); await f.click(); return f }
const idOf = (box: number, size: number, pause: number, way: Way) => `th-0000a1${size}${pause ? 1 : 0}${box.toString(16).padStart(2, '0')}${WAYS.indexOf(way)}`
/** The id of the answer of thread `id`: a card in a chat finds it by that. */
const replyOf = (id: string) => `rp-${id.slice(3)}1`
const threadOf = (id: string, card: Kind, more = '') => {
  if (card === 'two') return twoOf(id)
  const words = card === 'ask' ? `Five are cracked, two are blue and whole.${more}` : 'The old pots are in the shed.', ask = 'May I throw away the old pots?'
  const r = { name: 'A1', id: replyOf(id), at: at(10), filedAt: at(10), placed: true, text: words, ...(card === 'ask' ? { kind: 'ask', from: 'ask', ask, options: ['Yes', 'No'], askId: `ask-${id}` } : { kind: 'answer', from: 'answer' }) }
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The old pots', state: card === 'ask' ? 'needs' : 'answered',
    ...(card === 'ask' ? { ask, askId: `ask-${id}`, needsAt: at(10), reply: words, replyAt: at(10), options: ['Yes', 'No'].map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay' } : {}),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(20), text: 'what about the old pots', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [r] }] }
}
/** Two questions of his, each met by one of the agent's, both open still; the older has its choices and its field in its Request. */
const twoOf = (id: string) => {
  const asked = (n: number, text: string, ask: string, options: string[]) => ({ id: `tm-${id.slice(3)}${n}`, at: at(30 - n), text, via: 'chat', req: n, round: 'A', readsNothing: true,
    replies: [{ name: `A${n}`, id: `rp-${id.slice(3)}${n}`, at: at(20 - n), filedAt: at(20 - n), placed: true, kind: 'ask', from: 'ask', text: `About it: ${ask}`, ask, options, askId: `ask-${id}${n}`, keptOpen: at(8) }] })
  return { id, title: `Old pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(40), updatedAt: at(8), latest: 'The old pots', state: 'working', messages: [asked(1, 'which shelf is for the blue ones', 'The top shelf or the low one?', ['Top', 'Low']), asked(2, 'and the cracked ones', 'May I throw away the cracked ones?', ['Yes', 'No'])] }
}
/** Each walk has a list of its own: a long one draws its first items only. */
const leads = new Map<string, string>()
const made: string[] = []
let release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  test.setTimeout(600_000)
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) for (const pause of PAUSES) for (const way of WAYS) {
    const project = `Pots ${s}${pause} ${way} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, BOXES.map((b, i) => threadOf(idOf(i, s, pause, way), b.card)))
    leads.set(`${s} ${pause} ${way}`, await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/**
 * The second sentence, typed with no click: all of it is in one box, on the screen, and the page did not scroll away.
 * `right`: what that box stands in or is. Any box will not do: a second sentence that lands whole in the chat box under
 * the list goes to another conversation, so the box itself is checked too.
 */
async function typesOn(page: Page, pause: number, name: string, way: Way, right: string, before?: () => Promise<void>) {
  // A second Enter with nothing written sends nothing and leaves the focus where it is.
  if (way === 'put in') await page.keyboard.press('Enter')
  if (pause) await page.waitForTimeout(pause) // eslint-disable-line playwright/no-wait-for-timeout -- the pause is the case
  const at = await page.evaluate((q) => [document.activeElement?.tagName, (document.activeElement as HTMLTextAreaElement | null)?.value, !!document.activeElement?.closest(q)], right)
  expect(at, `${name}: the focus before the next word, in ${right}`).toEqual(['TEXTAREA', '', true])
  // On the lighter card he sees where to write on before he does: a field with room for words, whole on the screen.
  if (LIGHT_RUN && !right.startsWith('.')) expect.soft(await page.evaluate(() => { const f = document.activeElement?.closest('.wn-input') ?? document.activeElement!, r = f.getBoundingClientRect(); return { wide: r.width >= 96, tall: r.height >= 28, clear: [0.25, 0.75].every((x) => { const at = document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2); return !!at && (f.contains(at) || at.contains(f)) }) } }), `${name}: the field he goes on in, in sight`).toEqual({ wide: true, tall: true, clear: true })
  await before?.()
  const top = () => page.evaluate(() => document.activeElement!.getBoundingClientRect().top), stood = await top()
  await goesOn(page, way, NEXT)
  // Its own row comes in for what he types: the field he looks at stays, the list goes up by that row (foot-sent.ts fieldStays).
  if (LIGHT_RUN && /own answer/.test(name)) expect.soft(Math.abs(await top() - stood), `${name}: the field stays where he began`).toBeLessThanOrEqual(1)
  const boxes = () => page.evaluate(([next, q]) => [...document.querySelectorAll('textarea')].filter((b) => b.value.includes(next!)).map((b) => { const r = b.getBoundingClientRect(); return { focused: b === document.activeElement, seen: r.height > 0 && r.bottom > 0 && r.top < innerHeight, right: !!b.closest(q!), words: b.value } }), [NEXT, right])
  await expect.poll(boxes, { message: name }).toEqual([{ focused: true, seen: true, right: true, words: wordsBy(way, NEXT) }])
}

for (const [s, [w, h]] of SIZES.entries()) for (const pause of PAUSES) for (const way of WAYS) test(`goes on ${pause ? 'after a pause' : 'at once'}, ${way}, ${w}`, async ({ page }) => {
  test.setTimeout(400_000)
  const sid = leads.get(`${s} ${pause} ${way}`)!
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  for (const [i, box] of BOXES.entries()) await test.step(box.name, async () => {
    const id = idOf(i, s, pause, way)
    await pane.getByTestId(box.view === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (box.view !== 'list') await timeBy(pane, box.view === 'time' ? 'thread' : 'conversation')
    const it = box.view === 'conversation' ? pane.locator('[data-testid="thread-time-item"]').filter({ has: page.locator(`[data-thread-id="${id}"]`) }).or(pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`)).first() : pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
    await it.scrollIntoViewIfNeeded()
    const field = await box.open(it)
    await field.pressSequentially(FIRST)
    await readsPlaces(page, `.main-page-session-column [data-thread-id="${id}"]`)
    await page.keyboard.press('Enter')
    const stands = async () => {
      const went = await moved(page)
      expect.soft(went.filter((m) => !box.moves?.test(m)), `${box.name}: moved before his next word`).toEqual([])
      // A field with room under it stays with nothing over it moved.
      if (!box.rises || !went.length) return
      const by = went.map((m) => Number(m.split(': ').pop())), most = Math.min(...by)
      expect.soft(by.filter((n) => Math.abs(n - most) <= 1).length, `${box.name}: what went up, by one step: ${went.join(', ')}`).toBeGreaterThan(by.length / 2)
    }
    try { await typesOn(page, pause, box.name, way, `[data-thread-id="${id}"]`, stands) } catch (e) { expect.soft(String((e as Error).message).slice(0, 500), box.name).toBe('') }
    if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${pause}-${way.replace(' ', '-')}-${i}.png` })
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
  })
})

for (const [s, [width, height]] of SIZES.entries()) test(`goes on from his answer on a card in a chat, and on the one floating over it, ${width}`, async ({ page, request }) => {
  test.setTimeout(400_000)
  const { walnutHome } = await discoverBrowserFixture(PORT), project = `Pots cards ${s} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const ways = PAUSES.flatMap((pause) => WAYS.map((way) => ({ pause, way })))
  const ids = (['chat', 'float'] as const).map((_, i) => [...ways, null].map((_w, k) => `th-0000a2${s}${i}000${k}`)), threads = ids.flat().map((id) => threadOf(id, 'ask', ids[1]!.includes(id) ? LONG : ''))
  writeLeadThreads(walnutHome, lead, threads)
  const said = (id: string) => `Pots of ${id.slice(-5)} stand in the shed.`, end = (id: string) => `<walnut-card thread="${id}" state="needs" ask="May I throw away the old pots?" options="Yes; No" latest="The old pots"/>`
  const rows = [{ role: 'user', msgId: 'tp-1', timestamp: beforeAnySend(at(12)), text: 'what about the old pots' },
    { role: 'assistant', msgId: 'tp-2', timestamp: at(10), text: ids[0]!.map(said).join('\n\n'), hidden: ids[0]!.map((id) => `${cardOpenLine(id)}\n${end(id)}`).join('\n'), wrote: ids[0]!.map((id) => ({ id, title: threads.find((t) => t.id === id)!.title, replies: [replyOf(id)] })) }]
  const raw = ids[0]!.map((id) => [cardOpenLine(id), said(id), end(id)].join('\n')).join('\n\n')
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, 'top_thread', 'threads_ref_cards', 'threads_chat_cards', 'reply_thread_line'], [])
  // Its sends are taken: a refused one draws a banner over the chat and "Not delivered" over the card, which move all under them.
  await mockSession(page, rows, 'idle', undefined, { taskId: lead, project }, { 'session:send': {} })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, (route) => (new URL(route.request().url()).searchParams.get('raw') !== '1' ? route.fallback() : route.fulfill({ json: { messages: rows.map((r) => (r.msgId === 'tp-2' ? { ...r, rawText: raw } : r)), cursor: rows.length, delta: false } })))
  const { tasks } = (await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }
  await answerTaskList(page, () => tasks.map((t) => (t.id === lead ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
  const hist = await open(page), panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await waitForWs(page)
  await pickCards(page, panel)
  await page.setViewportSize({ width, height })
  const top = panel.getByTestId('top-thread'), float = page.locator('.top-row-float')
  const answers = async (card: Locator, right: string, name: string, { pause, way }: (typeof ways)[number]) => test.step(name, async () => {
    const field = card.locator('[data-decision-box] textarea')
    await field.click()
    await field.pressSequentially(FIRST)
    const shot = (when: string) => (process.env.MY_OUT ? page.screenshot({ path: `${process.env.MY_OUT}/${width}-${name.replace(/\W+/g, '-')}-${when}.png` }) : undefined)
    // Every frame from his Enter to his next word: nothing in the card moves, nor what stands under it.
    await readsPlaces(page, right.startsWith('.') ? right : '[data-testid="chat-thread-card"]')
    await page.keyboard.press('Enter')
    try { await typesOn(page, pause, name, way, right, async () => { await shot('sent'); expect.soft(await moved(page), `${name}: moved before his next word`).toEqual([]); await readsPlaces(page, `${right} [data-decision-box]`) }) } catch (e) { expect.soft(String((e as Error).message).slice(0, 500), name).toBe('') }
    await shot('goes-on')
    if (right === '.top-row-float') expect.soft(await float.evaluate((el) => [el, ...el.querySelectorAll('*')].some((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))), `${name}: the card is longer than its window`).toBe(true)
    // The field comes in under what he answered: that stands, or all of it scrolls alike to bring the field in sight.
    const by = await moved(page, true), far = by.map((m) => Number(m.split(': ').pop()))
    expect.soft(Math.max(...far) - Math.min(...far) <= 1 ? [] : by, `${name}: each part moved alike as he types on`).toEqual([])
    expect.soft(await covered(page), `${name}: what lies over the field he types in`).toEqual([])
    expect.soft(await card.locator('[data-testid="org-thread-box-reply-field"], [data-testid="chat-thread-card-reply-row"]').and(page.locator(':visible')).count(), `${name}: one field`).toBe(1)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
  })
  for (const [k, w] of ways.entries()) {
    const right = `[data-testid="chat-thread-card"][data-thread-id="${ids[0]![k]}"]`, card = hist.locator(right)
    await expect(card.getByTestId('org-thread-decision-question')).toBeVisible({ timeout: 60_000 })
    await answers(card, right, `in a chat, ${w.pause}, ${w.way}`, w)
  }
  await test.step('in a chat, its Reply key pressed while the field stands ready: that one field', async () => {
    const card = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${ids[0]![ways.length]}"]`), rows = card.getByTestId('chat-thread-card-reply-row')
    await card.locator('[data-decision-box] textarea').fill(FIRST)
    await page.keyboard.press('Enter')
    await expect(rows.locator('textarea')).toBeFocused()
    await card.getByTestId('chat-thread-card-reply').click()
    await expect(rows.locator('textarea')).toBeFocused()
    await expect(card.locator('[data-testid="org-thread-box-reply-field"], [data-testid="chat-thread-card-reply-row"]')).toHaveCount(1)
  })
  for (const [k, w] of ways.entries()) {
    // The row opens on any of them: back to the first, then on to this one.
    for (const step of ['top-thread-prev', 'top-thread-next']) while ((await top.getAttribute('data-thread-id')) !== ids[1]![k] && await top.getByTestId(step).isEnabled()) await top.getByTestId(step).click()
    await expect(top).toHaveAttribute('data-thread-id', ids[1]![k]!)
    if (!(await float.isVisible())) await top.getByTestId('top-thread-row-title').click()
    await answers(float, '.top-row-float', `floating, ${w.pause}, ${w.way}`, w)
  }
})

/** A session of its own, its first turn over. */
async function chatOf(request: APIRequestContext, title: string): Promise<string> {
  const { fixtureRoot } = await discoverBrowserFixture(PORT)
  const { task } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, project: `Pots chat ${STAMP}`, source: 'local' })
  made.push(task.id)
  const { sessionId } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await waitForSessionLink(request, task.id, sessionId, { readyMs: 120_000 })
  return sessionId
}
/** He sends from `field` and goes on, by each way, at once and after a pause. */
async function goesOnFrom(page: Page, field: Locator, name: string, right: string, words = FIRST) {
  for (const pause of PAUSES) for (const way of WAYS) await test.step(`${name}, ${pause}, ${way}`, async () => {
    await field.click()
    await field.fill(words)
    await page.keyboard.press('Enter')
    await expect(field).toHaveValue('')
    await typesOn(page, pause, `${name}, ${pause}, ${way}`, way, right)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
  })
}
async function openOn(page: Page, sid: string, [width, height]: readonly [number, number]): Promise<Locator> {
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel.locator('textarea.chat-input-textarea')).toBeVisible({ timeout: 60_000 })
  return panel
}

for (const size of SIZES) test(`goes on in the chat's own box, ${size[0]}`, async ({ page, request }) => {
  test.setTimeout(400_000)
  const panel = await openOn(page, await chatOf(request, `Chat ${size[0]}`), size)
  await goesOnFrom(page, panel.locator('textarea.chat-input-textarea'), 'the chat', '.session-panel textarea.chat-input-textarea', 'snapshot-clean-turn:Kept.')
})

for (const size of SIZES) test(`goes on in a letter's box, ${size[0]}`, async ({ page, request }) => {
  test.setTimeout(400_000)
  const subject = `Pots letter ${size[0]} ${STAMP}`
  const actions = [{ id: 'keep', label: 'Keep' }, { id: 'sell', label: 'Sell' }]
  const res = await request.post('/api/v1/human-inbox', { data: { subject, markdown: 'The pots are washed. Which way?', type: 'action_required', user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay', actions } })
  expect(res.status(), await res.text()).toBe(201)
  await page.setViewportSize({ width: size[0], height: size[1] })
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByRole('button', { name: /^Notifications/ }).first().click()
  const center = page.locator('.notification-panel')
  await center.locator('.nfc-rail-btn', { hasText: 'Inbox' }).click()
  await center.locator('.hib-row').filter({ hasText: subject }).locator('.hib-subject').click({ timeout: 30_000 })
  await goesOnFrom(page, page.getByTestId('letter-reply-input'), 'a letter', '[data-testid="letter-reply-input"]')
})

test('goes on after words the app\'s own microphone wrote, sent by a press on Send', async ({ page, request }) => {
  test.setTimeout(240_000)
  await useSyntheticMic(page)
  const lane = await stubEngine(page)
  const panel = await openOn(page, await chatOf(request, 'Spoken'), SIZES[0])
  const { mic, textarea, send: sendKey } = await composerMic(panel)
  for (const way of WAYS) await test.step(way, async () => {
    // He writes nothing himself: his press on the microphone, then on Send.
    lane.final = false
    await mic.click()
    await expect(textarea).toHaveValue(/deploy/, { timeout: 20_000 })
    lane.final = true
    await sendKey.click()
    await expect(textarea).toHaveValue('', { timeout: 20_000 })
    await typesOn(page, 1500, `spoken, ${way}`, way, '.session-panel textarea.chat-input-textarea')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
  })
})
