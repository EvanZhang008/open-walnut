/**
 * What he did on a card can be changed (experiment threads_request_response), on a node's Threads-only view at 1568 and
 * 390 px. Real server, his real clicks, invented greenhouse threads:
 *
 *  1. A message he acknowledged days ago is unread again from its menu, where it stands: nothing on the page moves, its
 *     Acknowledge is back, the card's head says Needs you, and the server's own status says so. After a reload it is in no
 *     folded line, and "Acknowledge all" counts it. One he acknowledged a moment ago has the menu too once another press
 *     has the Undo.
 *  2. A decision he picked on while the agent has written nothing since: another option is his pick at his press, in
 *     the visit he picked in and after a reload, nothing moves, and his changed pick is said once. Once the agent wrote,
 *     none takes a press, and the decision is in its Request's line; opened, the new answer is the one marked.
 *
 *  3. Two quick changes, the second before the server answered the first: his last press is marked at once and is what stands.
 *  4. A Mark unread the server refuses says so in its own words.
 *
 * Stills: ACK_BACK_STILLS, else test-results/ack-back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, sessionOf, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.ACK_BACK_STILLS ?? 'test-results/ack-back'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_request_response: true }
const WIDTHS = [1568, 390] as const
type Width = (typeof WIDTHS)[number]
const TAG: Record<Width, string> = { 1568: 'a', 390: 'b' }
const DAY = 24 * 60
/** Tall enough that a whole card stands in one still. */
const TALL = 1500

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const threadId = (w: Width, n: number) => `th-0000000d${TAG[w]}0${n}0`
const msg = (w: Width, card: number, n: number) => `tm-0000000d${TAG[w]}${card}0${n}`
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

/** One message of his and what was said to it, each acknowledged a while after it was said. */
const asked = (id: string, req: number, minAgo: number, text: string, asks: string, answers: ReadonlyArray<readonly [number, string]>) => ({
  id, at: at(minAgo), text, via: 'chat', req, round: String.fromCharCode(64 + req), readsNothing: true, asks,
  ...(answers.length ? { readAt: at(answers.at(-1)![0] - 5), answer: { at: at(answers.at(-1)![0]), text: answers.at(-1)![1], part: true } } : {}),
  replies: answers.map(([ago, words], i) => ({ name: `${String.fromCharCode(64 + req)}${i + 1}`, id: `${id.replace('tm-', 'rp-')}${i}`, at: at(ago), filedAt: at(ago), kind: i === answers.length - 1 ? 'answer' : 'update', from: i === answers.length - 1 ? 'answer' : 'summary', text: words, placed: true, acted: { how: 'ack', by: 'human', at: at(ago - 5) } })),
})
const OLD = 1, ROOF = 2, VENT = 3, HOSE = 4, PATH = 5, BED = 6, FAILS_LINE = 7, FAILS_BOX = 8
/** Read days ago: one question with one answer, and one with two messages. */
const old = (w: Width) => ({
  id: threadId(w, OLD), title: `Moving the seedlings ${STAMP}`, titled: true, state: 'answered', createdAt: at(6 * DAY), updatedAt: at(4 * DAY), by: 'human', latest: 'They go out on Saturday',
  closed: { how: 'acked', at: at(4 * DAY), by: 'human' },
  messages: [
    asked(msg(w, OLD, 1), 1, 6 * DAY, 'when do the seedlings go out', 'When do the seedlings go out?', [[6 * DAY - 10, 'On Saturday morning, after the last cold night.']]),
    asked(msg(w, OLD, 2), 2, 5 * DAY, 'and the peppers, are they ready too', 'Are the peppers ready too?', [[5 * DAY - 10, 'I moved them to the bright bench to see how they do.'], [4 * DAY + 30, 'Not yet. They want warmer soil, so they go out one week later.']]),
  ],
})
/** A decision of its own at each width (one question on two cards is one decision: his choice on either ends both, 2026-12-27), waiting on him (`picked` null) or made that many minutes ago; `after`: what the agent wrote since. */
function decision(w: Width, n: number, title: string, text: string, question: string, words: string, labels: readonly string[], picked: number | null, after?: string) {
  const ask = `${w === 390 ? 'Small' : 'Long'} garden: ${question}`
  const q = asked(msg(w, n, 1), 1, 90, text, ask, []), askId = `ask-${n}-${w}`
  const reply = { name: 'A1', id: `rp-0000000d${TAG[w]}${n}aa`, at: at(60), filedAt: at(60), kind: 'ask', from: 'ask', text: words, ask, options: labels, askId, placed: true, ...(picked === null ? {} : { acted: { how: 'choice', at: at(picked), pick: { label: labels[0] } } }) }
  const waits = { state: 'needs', ask, askId, needsAt: at(60), reply: words, replyAt: at(60), replyIs: 'reply', by: 'agent', updatedAt: at(60), options: labels.map((label, i) => ({ id: `o${i + 1}`, label })) }
  return {
    id: threadId(w, n), title: `${title} ${STAMP}`, titled: true, createdAt: at(90), latest: words, ...(picked === null ? waits : { state: 'working', by: 'human', updatedAt: at(picked) }),
    messages: [
      { ...q, replies: [reply, ...(after ? [{ name: 'A2', id: `rp-0000000d${TAG[w]}${n}ab`, at: at(5), filedAt: at(5), kind: 'answer', from: 'summary', text: after, placed: true }] : [])] },
      ...(picked === null ? [] : [{ id: msg(w, n, 2), at: at(picked), text: labels[0], via: 'follow-up', readsNothing: true, answers: { ask_id: askId }, reactsTo: { req: 1 } }]),
    ],
  }
}
const roof = (w: Width) => decision(w, ROOF, 'The shed roof', 'the shed roof leaks again', 'Patch the roof or replace the sheet?', 'A patch lasts one winter and costs 40 euros. A new sheet lasts ten years and costs 300.', ['Replace the sheet', 'Patch it'], 30)
const vent = (w: Width) => decision(w, VENT, 'The roof vent', 'the roof needs a vent that opens by itself', 'Order the vent now, or on Monday?', 'The shop has one today for 90 euros, or a better one on Monday.', ['Order it now', 'Wait until Monday'], null)
const hose = (w: Width) => decision(w, HOSE, 'The garden hose', 'the hose is too short', 'A longer hose, or a second tap?', 'A longer hose is 30 euros. A second tap takes a day of work.', ['A longer hose', 'A second tap'], 30, 'The longer hose is ordered.')
/** At 390 px it fills its row: no room beside it for "Your pick". */
const GRAVEL = 'Lay gravel, the grey one from the yard we saw'
const COVERS = ['Lay gravel', 'Lay bark', 'Lay slate'] as const
const path = (w: Width) => decision(w, PATH, 'The garden path', 'the path is mud again', 'What goes on the path?', 'Gravel drains, bark is soft, slate lasts.', COVERS, 30)
const bed = (w: Width) => decision(w, BED, 'The long bed', 'weeds in the long bed', 'What covers the long bed?', 'Gravel drains, bark is soft, slate lasts.', [GRAVEL, ...COVERS.slice(1)], null)
/** The same two, whose change does not go. */
const failsLine = (w: Width) => decision(w, FAILS_LINE, 'The side path', 'the side path floods', 'What goes on the side path?', 'Gravel drains, bark is soft, slate lasts.', COVERS, 30)
const failsBox = (w: Width) => decision(w, FAILS_BOX, 'The round bed', 'weeds in the round bed', 'What covers the round bed?', 'Gravel drains, bark is soft, slate lasts.', [GRAVEL, ...COVERS.slice(1)], null)

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
test.use({ actionTimeout: 15_000 })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const project = `Greenhouse changes ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Greenhouse ${STAMP}`, project, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, WIDTHS.flatMap((w) => [old(w), roof(w), vent(w), hose(w), path(w), bed(w), failsLine(w), failsBox(w)]))
  // The agent is at work all the while, so it writes nothing on its own after his presses.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'slow:900000 Counting the pots.', taskId: lead.task })
  lead.sid = await sessionOf(request, lead.task, 90_000)
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, width: Width, n: number, whole = true): Promise<Locator> {
  await page.setViewportSize({ width, height: TALL })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread-group-head"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(width, n)}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    await card.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  const all = card.getByTestId('org-request-all')
  if (whole && await all.count() && (await all.textContent()) === 'Expand all') await all.click()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
/** The card in the page's own pixels, with whatever stands over it (its menu). */
async function still(page: Page, card: Locator, name: string, width: Width): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const b = (await card.boundingBox())!, x = Math.max(0, b.x - 8), y = Math.max(0, b.y - 8)
  await page.screenshot({ path: `${STILLS}/${name}-${width}.png`, clip: { x, y, width: Math.min(1280, width - x, b.width + 16), height: Math.max(1, Math.min(TALL - y, b.height + 16)) } })
}
interface Row { id: string; status5?: { thread: string; messages: Record<string, string> }; messages: Array<{ text: string; repick?: { was: string }; replies?: Array<{ id: string; acted?: unknown }> }> }
const rowOf = async (request: APIRequestContext, id: string): Promise<Row> => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!

/** Where each of `parts` stands on the screen. */
const tops = (parts: Locator[]): Promise<number[]> => Promise.all(parts.map(async (x) => Math.round((await x.boundingBox())!.y)))

for (const w of WIDTHS) {
  test(`a message he acknowledged is unread again from its menu, where it stands (${w})`, async ({ page }) => {
    let card = await openCard(page, w, OLD)
    const id = threadId(w, OLD), part = (text: string) => card.locator('[data-each]').filter({ hasText: text })
    const late = () => part('They want warmer soil'), bench = () => part('I moved them to the bright bench'), early = () => part('On Saturday morning')
    const unread = async (x: Locator) => { await x.getByRole('button', { name: 'More for this message' }).click(); await page.getByRole('menuitem', { name: 'Mark unread' }).click(); await expect(x).toHaveAttribute('data-each', 'read') }
    await expect(card.locator('[data-needs-him]')).toHaveCount(0)
    await expect(late()).toHaveAttribute('data-each', 'acknowledged')
    const stand = [card, early(), bench(), late()], before = await tops(stand)
    await late().getByRole('button', { name: 'More for this message' }).click()
    await still(page, card, 'a-menu', w)
    await page.getByRole('menuitem', { name: 'Mark unread' }).click()
    await expect(late()).toHaveAttribute('data-each', 'read')
    await expect(late().getByRole('button', { name: 'Acknowledge' })).toBeVisible()
    await expect(card.locator('[data-needs-him]')).toHaveCount(1)
    await expect(card.getByTestId('org-thread-state').first()).toHaveText('Needs you')
    const dot = () => card.getByTestId('org-thread-state').first().locator('i').evaluate((x) => getComputedStyle(x).backgroundColor)
    const red = await dot()
    expect(await tops(stand), 'nothing on the card moved').toEqual(before)
    await still(page, card, 'b-unread', w)
    const row = await rowOf(page.request, id), reply = row.messages[1]!.replies![1]!
    expect(row.status5?.messages[reply.id]).toBe('read')
    expect(row.status5?.thread).toBe('read')
    expect(reply.acted).toBeUndefined()

    // Drawn anew: unread, and in no folded line.
    card = await openCard(page, w, OLD, false)
    await expect(late()).toBeVisible()
    await expect(late()).toHaveAttribute('data-each', 'read')
    expect(await dot(), 'the dot had the red of Needs you from his press on').toBe(red)
    await still(page, card, 'c-reloaded', w)
    // The one beside it from inside the line he opened: it stays there, and both are counted.
    const line = card.getByTestId('org-request-read').first()
    await line.click()
    const inLine = [line, bench(), late()], at = await tops(inLine)
    await unread(bench())
    expect(await tops(inLine), 'the line he opened stands').toEqual(at)
    await expect(card.getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge all 2')
    await still(page, card, 'd-in-a-line', w)
    await line.click()
    await expect(bench(), 'never in a folded line').toBeVisible()

    // Read again by its own key, then the other: the first is brought back from its menu, and the other keeps its Undo.
    await bench().getByRole('button', { name: 'Acknowledge' }).click()
    await expect(bench()).toHaveAttribute('data-each', 'acknowledged')
    await late().getByRole('button', { name: 'Acknowledge' }).click()
    // The last one of the thread: its Undo is at the card's foot.
    await expect(card.getByRole('button', { name: 'Undo' })).toHaveCount(1)
    await still(page, card, 'e-both-read', w)
    const both = [card, bench(), late()], was = await tops(both)
    await unread(bench())
    expect(await tops(both)).toEqual(was)
    await expect(late()).toHaveAttribute('data-each', 'acknowledged')
    await still(page, card, 'f-one-back', w)

    // A Request of one message has the same in its own menu; and read again, it is read.
    const first = (await openCard(page, w, OLD)).locator('[data-request][data-n="1"]')
    await first.getByRole('button', { name: 'More for this request' }).click()
    await page.getByRole('menuitem', { name: 'Mark unread' }).click()
    await expect(first.locator('[data-needs-him]')).toHaveCount(1)
    await first.getByRole('button', { name: 'Acknowledge' }).click()
    await expect(first.locator('[data-needs-him]')).toHaveCount(0)
  })

  test(`another option is his pick until the agent writes (${w})`, async ({ page }) => {
    let card = await openCard(page, w, ROOF)
    const options = () => card.getByTestId('org-thread-decided-options')
    await expect(options().locator('[data-chosen="true"]')).toHaveText('Replace the sheet')
    const patch = () => options().getByRole('button', { name: 'Patch it' })
    await expect(patch()).toBeEnabled()
    await patch().hover()
    await still(page, card, 'g-pick', w)
    // The options he pressed: the head over them says the new answer, one line longer or shorter at 390 px.
    const stand = [options()], before = await tops(stand)
    await patch().click()
    await expect(options().locator('[data-chosen="true"]')).toHaveText('Patch it')
    await expect.poll(async () => (await rowOf(page.request, threadId(w, ROOF))).messages.at(-1)?.repick?.was).toBe('Replace the sheet')
    await page.mouse.move(0, 0)
    expect(await tops(stand), 'nothing moved').toEqual(before)
    // Its new pick is marked on the options, and neither has a line of its own.
    await expect(card.locator('[data-message]').filter({ hasText: /^(Replace the sheet|Patch it)/ })).toHaveCount(0)
    await still(page, card, 'h-changed', w)
    card = await openCard(page, w, ROOF)
    await expect(options().locator('[data-chosen="true"]')).toHaveText('Patch it')
    // The agent wrote: his pick stands, and no option takes a press.
    await nodeSays(page.request, lead.task, threadId(w, ROOF), { state: 'working', reply: 'The patch goes on this afternoon.' })
    await expect(patch()).toBeDisabled()
    // Drawn anew, the Request asks him nothing and the agent is at work on it: one line that says WIP and no choice. Opened, it
    // says his changed pick once, on the option he took, and the one he had before nowhere.
    card = await openCard(page, w, ROOF, false)
    const line = card.getByTestId('org-thread-box-line')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('WIP')
    await expect(line).not.toContainText('Chose')
    await expect(options(), 'the options are in the line').toHaveCount(0)
    await still(page, card, 'i-line', w)
    await line.click()
    await expect(options().locator('[data-chosen="true"]')).toHaveText('Patch it')
    await expect(card.getByText('Replied (Chose Patch it)').filter({ visible: true })).toHaveCount(1)
    await expect(card.getByText('Chose Replace the sheet')).toHaveCount(0)
    await expect(options().locator('button:not([disabled])')).toHaveCount(0)
    await still(page, card, 'i-line-open', w)
    card = await openCard(page, w, HOSE)
    await expect(options().locator('[data-chosen="true"]')).toHaveText('A longer hose')
    await expect(options().locator('button:not([disabled])')).toHaveCount(0)
  })

  test(`a slip on a decision is changed on the card he pressed it on (${w})`, async ({ page }) => {
    const card = await openCard(page, w, VENT), options = card.getByTestId('org-thread-options')
    await options.getByRole('button', { name: 'Order it now' }).click()
    await expect(options.locator('[data-chosen="true"]')).toHaveText('Order it now')
    const monday = options.getByRole('button', { name: 'Wait until Monday' })
    await expect(monday).toBeEnabled()
    await still(page, card, 'j-slip', w)
    const stand = [card, monday], before = await tops(stand)
    await monday.click()
    await expect(options.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Chose Wait until Monday')
    await expect.poll(async () => (await rowOf(page.request, threadId(w, VENT))).messages.at(-1)?.repick?.was).toBe('Order it now')
    expect(await tops(stand), 'nothing moved').toEqual(before)
    await still(page, card, 'k-slip-changed', w)
    // The way back is the option he had.
    await options.getByRole('button', { name: 'Order it now' }).click()
    await expect(options.locator('[data-chosen="true"]')).toHaveText('Order it now')
    await expect.poll(async () => (await rowOf(page.request, threadId(w, VENT))).messages.at(-1)?.repick?.was).toBe('Wait until Monday')
  })

  test(`two quick changes of a pick: the last press counts (${w})`, async ({ page }) => {
    // His words go on the page's socket.
    const sent: string[] = []
    let wait = Promise.resolve(), answer = () => {}
    await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage(async (frame) => {
        const text = /"(Lay (?:bark|slate))"/.exec(String(frame))?.[1]
        if (text) sent.push(text)
        if (text === 'Lay bark') await wait
        server.send(frame)
      })
    })
    const said = async (n: number) => (await rowOf(page.request, threadId(w, n))).messages.slice(1).map((m) => m.text)
    for (const [n, at] of [[PATH, 'org-thread-decided-options'], [BED, 'org-thread-options']] as const) {
      const card = await openCard(page, w, n), options = card.getByTestId(at), option = (name: string) => options.getByRole('button', { name })
      const chosen = options.locator('[data-chosen="true"]')
      if (n === BED) {
        await option('Lay slate').scrollIntoViewIfNeeded()
        const before = await tops([option('Lay gravel'), option('Lay bark'), option('Lay slate')])
        await option('Lay gravel').click()
        await expect(option('Lay bark')).toBeEnabled()
        expect(await tops([option('Lay gravel'), option('Lay bark'), option('Lay slate')]), 'his mark moves nothing').toEqual(before)
        // Where it has no room in the row it stands on the row's outline.
        await expect(option('Lay gravel')).toHaveAttribute('data-chosen', 'true')
        expect(await option('Lay gravel').evaluate((x) => 'markOver' in (x as HTMLElement).dataset)).toBe(w === 390)
        await still(page, card, 'l-picked', w)
      }
      // "bark" reaches the server, and is answered, only after he pressed "slate".
      sent.length = 0
      wait = new Promise<void>((done) => { answer = done })
      await option('Lay bark').click()
      await expect(chosen).toHaveText('Lay bark')
      await option('Lay slate').click()
      await expect(chosen).toHaveText('Lay slate')
      await expect.poll(() => sent).toEqual(['Lay bark'])
      answer()
      await expect.poll(() => said(n)).toEqual([n === BED ? GRAVEL : 'Lay gravel', 'Lay bark', 'Lay slate'])
      await expect(chosen).toHaveText('Lay slate')
      expect(sent, 'each told once').toEqual(['Lay bark', 'Lay slate'])
      await expect(card.getByTestId('org-thread-ask-failed')).toHaveCount(0)
      await still(page, card, n === PATH ? 'm-quick-line' : 'n-quick-box', w)
    }
  })

  test(`a changed pick that did not go says so on its row, and no row moves (${w})`, async ({ page }) => {
    await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((frame) => {
        const text = String(frame), id = /"Lay (?:bark|slate)"/.test(text) ? (JSON.parse(text) as { id: string }).id : ''
        if (id) ws.send(JSON.stringify({ type: 'res', id, ok: false, error: 'offline' })); else server.send(frame)
      })
    })
    for (const [n, at] of [[FAILS_LINE, 'org-thread-decided-options'], [FAILS_BOX, 'org-thread-options']] as const) {
      const card = await openCard(page, w, n), options = card.getByTestId(at), option = (name: string) => options.getByRole('button', { name })
      if (n === FAILS_BOX) await option('Lay gravel').click()
      await expect(option('Lay bark')).toBeEnabled()
      await option('Lay slate').scrollIntoViewIfNeeded()
      // In the card: a click here may scroll the list first, as his own would not.
      const rows = [option('Lay gravel'), option('Lay bark'), option('Lay slate')]
      const inCard = () => Promise.all(rows.map((x) => x.evaluate((e) => Math.round(e.getBoundingClientRect().top - e.closest('[data-testid="org-thread"]')!.getBoundingClientRect().top))))
      const before = await inCard()
      await option('Lay bark').click()
      await option('Lay slate').click()
      const says = option('Lay slate').getByTestId('org-thread-ask-failed')
      await expect(says).toBeVisible()
      await expect(options.locator('[data-chosen="true"]')).toContainText('Lay gravel')
      expect(await inCard()).toEqual(before)
      expect(await says.evaluate((x) => getComputedStyle(x).color), 'as an error, over the grey too').toBe(await says.evaluate((x) => { const i = document.createElement('i'); i.style.color = 'var(--error)'; x.closest('main, body')!.append(i); const c = getComputedStyle(i).color; i.remove(); return c }))
      const [a, b] = [await says.boundingBox(), await option('Lay slate').boundingBox()]
      expect(a!.x >= b!.x && a!.x + a!.width <= b!.x + b!.width, 'inside its row').toBe(true)
      await still(page, card, n === FAILS_LINE ? 'p-failed-line' : 'q-failed-box', w)
    }
  })

  test(`a Mark unread that is refused says so (${w})`, async ({ page }) => {
    const card = await openCard(page, w, OLD), part = card.locator('[data-each="acknowledged"]').first()
    await page.route(/\/threads\/th-/, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 409, json: { error: 'gone', code: 'undo_gone' } }) : route.continue()))
    await part.getByRole('button', { name: /^More for this/ }).or(card.locator('[data-request]').first().getByRole('button', { name: /^More for this/ })).last().click()
    await page.getByRole('menuitem', { name: 'Mark unread' }).click()
    await expect(card.getByTestId('org-thread-write-failed')).toHaveText('Not marked unread. Try again.')
    await still(page, card, 'o-refused', w)
    await page.unrouteAll({ behavior: 'wait' })
    await isolateUiPrefs(page)
  })
}
