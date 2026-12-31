/**
 * The user acknowledges a decision that waits on him: the question closes with nothing chosen, in place, with an Undo while it
 * has not gone yet; what else the card holds, another decision or an update he has not read, waits on. His press is never shown
 * as words of his, and after a reload the card no longer asks it. Wide and on a phone's width. Real server, invented garden words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card']
const SIZES = [[1568, 995, ''], [390, 844, ''], [1568, 995, 'light'], [390, 844, 'light']] as const
const WAYS = ['alone', 'two'] as const
const CARDS = [...WAYS, 'reworded'] as const
type Way = (typeof CARDS)[number]
const now = Date.now(), at = (min: number) => new Date(now - min * 60_000).toISOString()
const idOf = (s: number, way: Way) => `th-0000d8${s}${CARDS.indexOf(way)}00`
const rp = (s: number, way: Way, n: number) => `rp-${idOf(s, way).slice(3)}${n}`
const UPDATE = 'Nine poles stand and the string is on.'
const OLDER = ['Reed', 'Willow'], NEWER = ['The tin one', 'The long one']
/** Words of the press, which no card shows. */
const PRESS = 'closed it without choosing'

const cardOf = (s: number, way: Way) => {
  const id = idOf(s, way), q = (what: string) => `${what}, bed ${s}${CARDS.indexOf(way)}?`
  const said = (n: number, min: number, over: object) => ({ id: rp(s, way, n), name: `A${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', ...over })
  const asks = (n: number, min: number, ask: string, options: string[], over: object = {}) => said(n, min, { kind: 'ask', from: 'ask', text: `About it: ${ask}`, ask, askId: `ak-${id.slice(3)}${n}`, options, ...over })
  return {
    id, title: `Bean poles ${way} ${s} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(20), latest: 'The poles', ask: q('Which can waters it'), askId: `ak-${id.slice(3)}3`, needsAt: at(20), reply: `About it: ${q('Which can waters it')}`, replyAt: at(20),
    options: NEWER.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there',
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(60), text: 'how are the bean poles doing', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [
      ...(way === 'two' ? [said(1, 40, { text: UPDATE }), asks(2, 30, q('Reed or willow for the last one'), OLDER, { undecided: true, keptOpen: at(20) })] : []),
      asks(3, 20, q('Which can waters it'), NEWER),
    ] }],
  }
}
/** Undo stands where the key was and ignores the first half second, the second press of a double one: one that came too soon is pressed again. */
const takeBack = (of: Locator) => expect(async () => {
  const undo = of.getByRole('button', { name: 'Undo' }).first()
  if (await undo.count()) await undo.click({ timeout: 1000 })
  await expect(undo).toHaveCount(0, { timeout: 1000 })
}).toPass({ timeout: 8000 })

/** After an Undo the key is back where it stood, and ignores the first half second there too: pressed again until it takes the press. */
const pressAgain = (key: Locator, takes: Locator) => expect(async () => {
  if (await key.count()) await key.click({ timeout: 1000 })
  await expect(takes).toBeVisible({ timeout: 1000 })
}).toPass({ timeout: 8000 })

const leads = new Map<number, { task: string; sid: string }>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) {
    const project = `Poles ${s} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Set the poles', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, CARDS.map((way) => cardOf(s, way)))
    leads.set(s, { task, sid: await startNode(request, task) })
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/ack-${name}.png` }) }

for (const [s, [w, h, look]] of SIZES.entries()) for (const way of WAYS) test(`a decision he acknowledges closes with nothing chosen, ${way}, ${w}${look && ' on the lighter card'}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const { task, sid } = leads.get(s)!, id = idOf(s, way)
  const open = async (page: Page) => {
    await page.setViewportSize({ width: w, height: h })
    await isolateUiPrefs(page)
    await pinPageFlags(page, look ? [...PAGE_ON, 'threads_light_card'] : PAGE_ON, look ? [] : ['threads_light_card'])
    await seedColumns(page, [sid])
    await loadHome(page)
    const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
    const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    await expect(card).toBeVisible({ timeout: 60_000 })
    return { pane, card }
  }
  const { pane, card } = await open(page)
  await pane.getByTestId('org-threads-view-list').click()
  const box = card.locator('[data-decision-box]'), key = box.getByTestId('org-thread-decision-ack')
  // The word for a press that chose nothing, in the decision's last row; the one for an answer ("Replied") is never there.
  const says = box.getByText('Acknowledged', { exact: true }).filter({ visible: true }).first()
  const option = (label: string) => card.getByTestId('org-answer-option').filter({ hasText: label })
  const served = async () => {
    const { threads } = await (await request.get(`/api/v1/tasks/${task}/threads`)).json() as { threads: Array<{ id: string; state: string; messages: Array<{ replies?: Array<{ id: string; acted?: { how: string; ended?: boolean; pick?: unknown } }> }> }> }
    const t = threads.find((x) => x.id === id)!
    return { state: t.state, acts: Object.fromEntries(t.messages.flatMap((m) => m.replies ?? []).map((r) => [r.id.slice(-1), r.acted ? `${r.acted.how}${r.acted.ended ? ' ended' : ''}${r.acted.pick ? ' picked' : ''}` : ''])) }
  }
  const before = await served()
  await expect(key).toBeVisible()
  await key.scrollIntoViewIfNeeded()
  const top = () => option(NEWER[0]!).evaluate((el) => el.getBoundingClientRect().top)
  // At the end of the decision's last row, under its field, a menu at most after it.
  const seat = await key.evaluate((el) => { const row = el.closest('.org-thread-entry-meta')!.getBoundingClientRect(), k = el.getBoundingClientRect(), field = el.closest('[data-decision-box]')!.querySelector('textarea')!.getBoundingClientRect(); return { right: row.right - k.right, under: k.top - field.bottom } })
  expect(seat.right, 'at the end of its row').toBeLessThan(60)
  expect(seat.under, 'under the field').toBeGreaterThanOrEqual(0)
  await shot(page, `${w}${look}-${way}-0`)
  const inCard = async () => (await top()) - (await card.evaluate((el) => el.getBoundingClientRect().top))
  const was = await top(), wasIn = await inCard()

  await key.click()
  await expect(says).toBeVisible()
  await expect(key).toHaveCount(0)
  await expect(card, 'nothing is being worked on for it').not.toContainText('WIP')
  await expect(box).not.toContainText(/Chose|Replied/)
  await shot(page, `${w}${look}-${way}-1-pressed`)
  expect(Math.abs((await top()) - was), 'nothing moved').toBeLessThanOrEqual(1)
  expect(await served(), 'it has not gone yet').toEqual(before)
  await takeBack(box)
  await expect(key).toBeVisible()
  for (const label of NEWER) await expect(option(label), 'the question waits again').toBeEnabled()
  await expect(card.getByTestId('org-thread-ask-failed')).toHaveCount(0)
  await shot(page, `${w}${look}-${way}-2-undone`)

  if (way === 'alone') {
    // Card after card: a press on the next one leaves this one its Undo till it goes.
    const other = pane.locator(`[data-testid="org-thread"][data-thread-id="${idOf(s, 'two')}"]:not([data-copy])`).locator('[data-decision-box]'), its = other.getByTestId('org-thread-decision-ack')
    await pressAgain(key, says)
    // Scrolled there at once its key can come to stand where the first one was: such a press within half a second is the second of a double one.
    await expect(async () => { if (await its.count()) await its.click({ timeout: 1000 }); await expect(other.getByText('Acknowledged', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 1000 }) }).toPass({ timeout: 6000 })
    await expect(box.getByRole('button', { name: 'Undo' }).first(), 'the first one can still be taken back').toBeVisible()
    await shot(page, `${w}${look}-${way}-2-next-pressed`)
    await takeBack(box)
    await expect(key).toBeVisible()
    await takeBack(other)
    await expect(its).toBeVisible()
    expect(await served()).toEqual(before)
  }

  await key.click()
  await expect.poll(served, { timeout: 40_000 }).toEqual({ state: way === 'two' ? 'needs' : 'answered', acts: { ...before.acts, 3: 'close ended' } })
  await expect(card).not.toContainText(PRESS)
  await expect(says).toBeVisible()
  await expect(box).not.toContainText(/Chose|Replied/)
  // Against its card: this server's session ends after the send, and the line that says so moves the whole pane.
  expect(Math.abs((await inCard()) - wasIn), 'nor once it went').toBeLessThanOrEqual(1)
  await shot(page, `${w}${look}-${way}-3-gone`)
  if (way === 'two') {
    // Drawn anew while the older one still waits: the fixed words of the press are no message of his, in any view.
    const anew = await page.context().newPage(), its = await open(anew)
    await expect(its.card.getByTestId('org-answer-option').filter({ hasText: OLDER[0]! })).toBeEnabled()
    await expect(its.card).not.toContainText(PRESS)
    await expect(its.card).not.toContainText(/Chose|Replied/)
    await shot(anew, `${w}${look}-${way}-3-anew`)
    for (const view of ['tree', 'time']) { await its.pane.getByTestId(`org-threads-view-${view}`).click(); await expect(its.pane.getByTestId(`org-threads-view-${view}`)).toHaveAttribute('aria-checked', 'true'); await expect(its.pane).not.toContainText(PRESS); await shot(anew, `${w}${look}-${way}-3-${view}`) }
    await its.pane.getByTestId('org-threads-view-list').click()
    await anew.close()
    // The older one keeps its own, and closes alone.
    const older = card.getByTestId('org-request-response').filter({ has: page.getByTestId('org-thread-kept-answer') }), own = older.getByTestId('org-thread-decision-ack')
    for (const label of OLDER) await expect(option(label)).toBeEnabled()
    const line = await older.evaluate((el) => { const k = el.querySelector('[data-testid="org-thread-decision-ack"]')!.getBoundingClientRect(), t = el.querySelector('.org-request-when')!.getBoundingClientRect(); return Math.abs((k.top + k.bottom) / 2 - (t.top + t.bottom) / 2) })
    expect(line, 'in one row with the time it was asked').toBeLessThanOrEqual(4)
    await own.scrollIntoViewIfNeeded()
    const olderTop = () => option(OLDER[0]!).evaluate((el) => el.getBoundingClientRect().top)
    await own.click()
    await expect(older.getByText('Acknowledged', { exact: true })).toBeVisible()
    await shot(page, `${w}${look}-${way}-4-older-pressed`)
    await takeBack(older)
    for (const label of OLDER) await expect(option(label)).toBeEnabled()
    // Measured once the key is in sight: the click itself scrolls to one that is not.
    const stood = await olderTop()
    await pressAgain(own, older.getByText('Acknowledged', { exact: true }))
    expect(Math.abs((await olderTop()) - stood), 'nothing moved').toBeLessThanOrEqual(1)
    await expect.poll(served, { timeout: 40_000 }).toEqual({ state: 'answered', acts: { 1: '', 2: 'close ended', 3: 'close ended' } })
    await expect(own).toHaveCount(0)
    await expect(card).not.toContainText(/Chose|Replied/)
    await shot(page, `${w}${look}-${way}-4-older`)
  }
  await page.reload()
  // Over: the list holds it with what is done, folded away, and asks him nothing.
  await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
  await expect(pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"] [data-testid="org-answer-option"]:enabled`)).toHaveCount(0)
  await expect(pane).not.toContainText(PRESS)
  await shot(page, `${w}${look}-${way}-5-reloaded`)
})

for (const [s, [w, h, look]] of SIZES.entries()) test(`a decision its node asks in other words while his Acknowledge waits is left with him, ${w}${look && ' on the lighter card'}`, async ({ page, request }) => {
  test.setTimeout(120_000)
  const { task, sid } = leads.get(s)!, id = idOf(s, 'reworded')
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, look ? [...PAGE_ON, 'threads_light_card'] : PAGE_ON, look ? [] : ['threads_light_card'])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`), key = card.getByTestId('org-thread-decision-ack')
  await pane.getByTestId('org-threads-view-list').click()
  const read = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; state: string; ask?: string; askId?: string }> }).threads.find((t) => t.id === id)!
  const before = await read(), ask = 'Which can waters it, now that the tin one leaks?'
  await key.click()
  await expect(card.getByText('Acknowledged', { exact: true }).filter({ visible: true }).first()).toBeVisible()
  await nodeSays(request, task, id, { state: 'needs', decision: 'same', ask, reply: 'The tin one leaks since the frost.', options: [{ label: 'The long one' }, { label: 'A new one' }], user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there' })
  expect(await read(), 'the same question by its id').toMatchObject({ state: 'needs', ask, askId: before.askId })
  // Its ten seconds over, nothing of it is closed, and the card says why.
  await expect(card.getByTestId('org-thread-ask-failed')).toHaveText('Not sent: this asks you something else now.', { timeout: 30_000 })
  // The lighter card moves nothing under his eyes: what came is behind its own line, which says there is one to decide.
  if (look) await card.getByRole('button', { name: '1 new, to decide' }).click()
  await expect(card.getByTestId('org-answer-option').filter({ hasText: 'A new one' })).toBeEnabled()
  expect(await read()).toMatchObject({ state: 'needs', ask })
  await shot(page, `${w}${look}-reworded-1-asks`)
  // Read now, it closes as any other.
  await key.last().click()
  await expect.poll(async () => (await read()).state, { timeout: 40_000 }).toBe('answered')
})
