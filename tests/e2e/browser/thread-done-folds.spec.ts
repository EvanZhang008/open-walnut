/**
 * What he is done with does not stay open (web/src/components/org/drawn-open.ts). Grey Requests must not stand
 * open after Clear all. A finished Request folds without a further press, even one opened by hand, and has a button that folds it.
 * Both looks of the card, at 1568 and 390 px, made-up garden threads:
 *  1. Clear all folds every one: opened by hand, by Expand all, handled just now.
 *  2. Handled in front of him, one only greys; once its card is out of his sight it is a line, and what he reads then stands still.
 *  3. Words he did not send keep the box they are in open with the answer they are on, and that alone, through all of these.
 *     What was in the line as he began them stays in it, and what stood over their field stands again, in another view and back and after a reload.
 *  4. Another view of the list and back, and a reload, draw none open.
 *  6. A decision that waits is a message of its Request, with his choices in it: a Request that says "Needs you" holds what it needs.
 *  5. What he handled side by side in one Request is one line, his own words among it, and what he has not read stands with the words it answers.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { moved } from './thread-light-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { setScroll, shot } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { ago, cardBase, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_organize', 'threads_request_response', 'threads_conversation_status', 'threads_ack_stays', 'threads_ack_clear', 'threads_fold_by_state', 'threads_box_input', 'threads_time_view'])].filter((x) => x !== 'threads_light_card')
const RUNS = [[1568, false], [390, false], [1568, true], [390, true]] as const
const ID = (run: number, card: number) => `th-0fb${run}${card}0000000`
const project = (run: number) => `Done plan ${run} ${STAMP}`, lead: string[] = []
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

/** Request `n` of card `card`: his message with one answer, handled or not. */
const asked = (run: number, card: number, n: number, min: number, done: boolean) => {
  const code = `${run}${card}`, text = `Job ${n} is done. ${'The tools are back in the shed, and the path is swept. '.repeat(6)}`
  return { id: `tm-0fb${code}00000${n.toString(16)}0`, at: ago(min), text: `Please do job ${n}.`, asks: `Job ${n} of card ${card}`, via: 'chat', readsNothing: true, req: n, round: 'A', ...(done ? { readAt: ago(min - 2) } : {}),
    replies: [{ id: `rp-0fb${code}00000${n.toString(16)}`, name: 'A1', at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', from: 'answer', placed: true, text, ...(done ? { acted: { how: 'ack', at: ago(min - 2) } } : {}) }], answer: { text, at: ago(min - 1) } }
}
/** One Request he wrote in six times: what he handled over the last answer came in three boxes. */
const side = (run: number) => ({ ...cardBase(STAMP, ID(run, 6), 'Side by side', 'answered', 90), messages: Array.from({ length: 6 }, (_, i) => {
  const min = 80 - i * 10, done = i < 5, id = (n: number) => `tm-0fb${run}600000${n}0`
  const said = (k: number) => ({ id: `rp-0fb${run}60000${i}${k}`, name: `A${i + 1}${k || ''}`, at: ago(min - 2 - k), filedAt: ago(min - 2 - k), kind: 'answer', from: 'answer', placed: true, text: `Reply ${i + 1}${k ? ` part ${k}` : ''}: ${'the tools are back in the shed. '.repeat(3)}`, ...(done ? { acted: { how: 'ack', at: ago(min - 6) } } : {}) })
  return { id: id(i + 1), at: ago(min), text: `Follow-up ${i + 1}: please look at the shed again.`, via: 'chat', by: 'human', ownAnswer: true, req: i + 1, round: 'A', ...(i ? { sameAs: id(1) } : { asks: 'The shed' }), replies: i < 2 ? [] : i === 3 ? [said(0), said(1), said(2)] : [said(0)] }
}) })
const ASK = 'Which day do we empty the barrel?', CHOICES = [{ id: 'o1', label: 'Saturday', detail: 'It is dry then.', recommended: true }, { id: 'o2', label: 'Sunday', detail: 'It may rain.' }]
/** One Request, all of it handled, and then a decision asked in it. */
const waits = (run: number) => {
  const id = `tm-0fb${run}70000010`, said = (k: number, min: number, more: object) => ({ id: `rp-0fb${run}700000${k}`, name: `A${k}`, at: ago(min), filedAt: ago(min), placed: true, ...more })
  return { ...cardBase(STAMP, ID(run, 7), 'The barrel', 'needs', 5), ask: ASK, askId: `ask-0fb${run}`, needsAt: ago(6), reply: 'The barrel is full.', replyAt: ago(6), options: CHOICES, user_kind: 'user_own', user_kind_why: 'Only you can pick the day for the barrel', messages: [
    { id, at: ago(50), text: 'Please look at the barrel.', asks: 'The barrel', via: 'chat', by: 'human', ownAnswer: true, req: 1, round: 'A', readAt: ago(20), replies: [
      ...[1, 2, 3].map((k) => said(k, 48 - k, { kind: 'answer', from: 'answer', text: `Look ${k}: the barrel stands on its bricks.`, acted: { how: 'ack', at: ago(30) } })),
      said(4, 6, { kind: 'ask', from: 'ask', text: 'The barrel is full.', ask: ASK, askId: `ask-0fb${run}`, options: CHOICES.map((o) => o.label) })] }] }
}
/** One Request: an answer he has not read, and under it, newer, one he acknowledged long ago. */
const between = (run: number) => ({ ...cardBase(STAMP, ID(run, 8), 'The trellis', 'answered', 140), messages: [1, 2].map((n) => {
  const min = 180 - n * 20, id = (k: number) => `tm-0fb${run}800000${k}0`, text = `${n === 1 ? 'The posts' : 'The wires'} are up. ${'Each one is tied twice and stands straight in the wind. '.repeat(6)}`
  return { id: id(n), at: ago(min), text: n === 1 ? 'Please put up the posts.' : 'And the wires, please.', via: 'chat', by: 'human', ownAnswer: true, req: n, round: 'A', ...(n > 1 ? { sameAs: id(1) } : { asks: 'The trellis' }),
    replies: [{ id: `rp-0fb${run}800000${n}`, name: `A${n}`, at: ago(min - 2), filedAt: ago(min - 2), kind: 'answer', from: 'answer', placed: true, text, ...(n > 1 ? { acted: { how: 'ack', at: ago(min - 4) } } : {}) }] }
}) })
/** Card 0: three handled Requests, two to read. The rest are what he scrolls to. */
const cards = (run: number) => [waits(run), side(run), ...garden(run), between(run)]
const garden = (run: number) => Array.from({ length: 6 }, (_, c) => ({ ...cardBase(STAMP, ID(run, c), c ? `Path ${c}` : 'Garden jobs', 'answered', 20 + c * 10), messages: Array.from({ length: c ? 3 : 5 }, (_x, i) => asked(run, c, i + 1, 60 + c * 10 - i * 3, !c && i < 3)) }))

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true }), await holdSweepMoment(request, home))
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  for (const run of RUNS.keys()) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Done ${run} ${STAMP}`, project: project(run), source: 'local' })).task.id)
    lead[run] = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(run) })).task.id
    made.push(lead[run]!)
    fs.writeFileSync(`${home}/org/threads/${lead[run]}.json`, JSON.stringify({ version: 1, taskId: lead[run], threads: cards(run) }))
    await expect.poll(async () => (await threadsOf(request, lead[run]!)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(6)
  }
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const card = (page: Page, run: number, c = 0) => page.locator(cardSel(ID(run, c)))
/** The words of a handled job of the first card that stand on the page. */
const jobs = (page: Page, run: number) => card(page, run).locator('[data-testid="org-thread-entry"]').evaluateAll((all) => all.flatMap((x) => /Job (\d) is done/.exec(x.textContent ?? '')?.[1] ?? []))
/** The one key of what is handled: the line of the card, or the lighter card's foot. */
const line = (page: Page, run: number, light: boolean) => card(page, run).getByTestId(light ? 'org-thread-handled' : 'org-request-read').first()
/** What his field for job 2 stands in: that answer, on the lighter card its Request. */
const written = (page: Page, run: number, light: boolean) =>
  (light ? card(page, run).locator('li.is-request') : card(page, run).getByTestId('org-thread-entry')).filter({ hasText: 'Job 2 is done' })
/** Puts him in that field: the lighter card's stands there (plain till he is in it), today's comes by its Reply. */
const writeOn = (second: Locator, light: boolean) => (light ? second.getByRole('textbox').last() : second.getByTestId('org-thread-box-reply').or(second.getByRole('button', { name: /^Reply/ })).first()).click()
const expandAll = async (page: Page, run: number, light: boolean) => {
  // The lighter card's one line opens to a line for each Request, and has this key then.
  if (light && await line(page, run, light).getAttribute('aria-expanded') !== 'true') await line(page, run, light).click()
  const all = card(page, run).getByTestId('org-request-all')
  // What he opened stays open until he folds it: with all of it open already, the key would fold it.
  if (await all.isVisible() && (await all.innerText()).trim() === 'Collapse all') return
  await all.click()
}
async function clearAll(page: Page, light: boolean, narrow: boolean): Promise<void> {
  if (light && !narrow) { await at(page, 'thread-light-clear').click(); return }
  const inBar = at(page, 'thread-light-clear')
  if (light && await inBar.isVisible()) { await inBar.click(); return }
  await at(page, 'thread-organize-key').click()
  await page.getByTestId('thread-organize-clear-all').click()
  await page.keyboard.press('Escape')
}

for (const [run, [w, light]] of RUNS.entries()) {
  const narrow = w < 500, look = `${w}${light ? ' lighter' : ''}`
  test(`${look}: what he is done with folds at Hide all and after a reload, never by itself while he reads, and closes by a key that says so`, async ({ page }) => {
    const flags = [...FLAGS, ...(light ? ['threads_light_card'] : [])]
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, flags)
    await openLead(page, project(run), ID(run, 0))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    await framesDrawn(page, 10)
    const UNREAD = ['4', '5']
    expect(await jobs(page, run), 'as it is opened').toEqual(UNREAD)

    // 1. Opened by hand it says how it closes, and closes.
    await line(page, run, light).click()
    await expect(line(page, run, light)).toHaveAttribute('aria-expanded', 'true')
    if (!light) await expect(line(page, run, light)).toContainText('Collapse')
    await shot(page, card(page, run), `done-folds-${look.replace(' ', '-')}-open`)
    await line(page, run, light).click()
    expect(await jobs(page, run)).toEqual(UNREAD)

    // Expand all, then Clear all.
    await expandAll(page, run, light)
    expect((await jobs(page, run)).sort()).toEqual(['1', '2', '3', '4', '5'])
    await clearAll(page, light, narrow)
    await expect.poll(() => jobs(page, run), { message: 'Hide all folds every one he is done with' }).toEqual(UNREAD)
    await expect(card(page, run).locator('[data-done-open]')).toHaveCount(0)

    // 2. Handled in front of him it greys where it stands.
    const fourth = card(page, run).getByTestId('org-thread-entry').filter({ hasText: 'Job 4 is done' }), ack = fourth.getByRole('button', { name: 'Acknowledge', exact: true })
    await ack.scrollIntoViewIfNeeded()
    expect(await moved(page, [fourth], async () => { await ack.click(); await expect(fourth).toContainText('Acknowledged') }), 'his press moves nothing').toEqual([0])
    expect(await jobs(page, run)).toEqual(UNREAD)
    await expandAll(page, run, light)
    // Out of his sight: open as he left it, and the card he reads by then stands still (folding and opening again would move the page under him).
    const open = (await jobs(page, run)).sort()
    const next = card(page, run, 2)
    await next.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const top = () => next.evaluate((el) => el.getBoundingClientRect().top), stood = await top()
    await framesDrawn(page, 40)
    expect((await jobs(page, run)).sort(), 'out of his sight').toEqual(open)
    expect(Math.abs(await top() - stood), 'what he reads').toBeLessThanOrEqual(1)

    // 3. Words he did not send: that box alone.
    await setScroll(page, 0)
    await framesDrawn(page, 10)
    await expandAll(page, run, light)
    const second = written(page, run, light)
    await writeOn(second, light)
    await page.keyboard.type('And the gate?')
    await expect(second.locator('textarea'), 'his words, in the field he pressed').toHaveValue('And the gate?')
    await clearAll(page, light, narrow)
    await expect.poll(async () => (await jobs(page, run)).sort(), { message: 'the box his words are in' }).toEqual(['2', '5'])
    await expect(second.locator('textarea')).toHaveValue('And the gate?')
    await shot(page, card(page, run), `done-folds-${look.replace(' ', '-')}-words`)
    await second.locator('textarea').fill('')

    // To Time and back to the List.
    await expandAll(page, run, light)
    expect((await jobs(page, run)).length).toBeGreaterThan(2)
    await at(page, 'org-threads-view-time').click()
    await framesDrawn(page, 20)
    await at(page, 'org-threads-view-list').click()
    // Drawn anew, not under his eyes: request-folds.tsx FOLDS_BY_ITSELF holds off only what folds on the page he has open.
    await expect.poll(() => jobs(page, run), { message: 'he left the view and came back' }).toEqual(['5'])

    // 4. A reload.
    await expandAll(page, run, light)
    await page.reload()
    await expect(card(page, run)).toBeVisible({ timeout: 60_000 })
    await framesDrawn(page, 10)
    expect(await jobs(page, run), 'after a reload').toEqual(['5'])
  })
}

for (const [run, [w, light]] of RUNS.entries()) {
  const narrow = w < 500, look = `${w}${light ? ' lighter' : ''}`
  test(`${look}: what he handled side by side in one Request is one line, his own words among it`, async ({ page }) => {
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, [...FLAGS, ...(light ? ['threads_light_card'] : [])])
    await openLead(page, project(run), ID(run, 6))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const one = card(page, run, 6), key = one.getByTestId('org-request-read')
    await one.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    const stands = () => one.locator('[data-message], [data-testid="org-request-response"]').evaluateAll((all) => all.flatMap((x) => /Follow-up \d|Reply \d(?: part \d)?/.exec(x.textContent ?? '')?.[0] ?? []))
    await shot(page, one, `done-side-${look.replace(' ', '-')}`)
    await expect(key).toHaveCount(1)
    // A folded row is one line at every width, whatever is in it (several replies must not stand whole at its end).
    if (!light) expect(await page.locator('[data-testid="org-request-read"][aria-expanded="false"]').evaluateAll((all) => all.filter((x) => x.getBoundingClientRect().height > 46 || [...x.children].some((c) => c.getBoundingClientRect().height > 26)).map((x) => x.textContent))).toEqual([])
    if (!light) expect(await key.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-testid="org-thread-entry"]')!.querySelector('.org-request-title')!.getBoundingClientRect().bottom), 'the line stands right under the name').toBeLessThanOrEqual(8)
    expect(await stands()).toEqual(['Follow-up 6', 'Reply 6'])
    await key.click()
    await framesDrawn(page, 10)
    await shot(page, one, `done-side-${look.replace(' ', '-')}-open`)
    expect(await stands()).toEqual(['Follow-up 1', 'Follow-up 2', 'Follow-up 3', 'Reply 3', 'Follow-up 4', 'Reply 4', 'Reply 4 part 1', 'Reply 4 part 2', 'Follow-up 5', 'Reply 5', 'Follow-up 6', 'Reply 6'])
    await key.click()
    expect(await stands()).toEqual(['Follow-up 6', 'Reply 6'])
  })
}

for (const [run, [w, light]] of RUNS.entries()) {
  const narrow = w < 500, look = `${w}${light ? ' lighter' : ''}`
  test(`${look}: words he has not sent keep their field and what they are on, at Hide all, in another view and back, away and back, and after a reload`, async ({ page }) => {
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, [...FLAGS, ...(light ? ['threads_light_card'] : [])])
    await openLead(page, project(run), ID(run, 0))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    await framesDrawn(page, 10)
    await expandAll(page, run, light)
    const second = written(page, run, light), pick = card(page, run, 7).locator('[data-decision-box] textarea').first()
    await writeOn(second, light)
    await page.keyboard.type('And the gate?')
    await expect(second.locator('textarea'), 'his words, in the field he pressed').toHaveValue('And the gate?')
    await pick.fill('On Monday?')
    const kept = async (when: string) => {
      await framesDrawn(page, 20)
      await expect(second, `${when}: what he was writing on`).toHaveCount(1)
      await expect(second.locator('textarea'), when).toHaveValue('And the gate?')
      await expect(pick, `${when}: the decision's own field`).toHaveValue('On Monday?')
      await expect(card(page, run, 7).getByTestId('org-answer-option').filter({ visible: true }), when).toHaveCount(2)
    }
    await clearAll(page, light, narrow)
    await kept('Hide all')
    await at(page, 'org-threads-view-time').click()
    await framesDrawn(page, 20)
    await at(page, 'org-threads-view-list').click()
    await kept('another view and back')
    for (const to of ['hidden', 'visible']) { await page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, to); await framesDrawn(page, 30) }
    await kept('away and back')
    await page.reload()
    await expect(card(page, run)).toBeVisible({ timeout: 60_000 })
    await kept('after a reload')
    await second.scrollIntoViewIfNeeded()
    await shot(page, card(page, run), `done-folds-${look.replace(' ', '-')}-words-reload`)
    await second.locator('textarea').fill('')
    await pick.fill('')
  })
}

// The field of a Request itself: on the lighter card each answer has its own.
for (const [run, [w, light]] of RUNS.entries()) {
  if (light) continue
  const narrow = w < 500
  test(`${w}: half a sentence in a Request's own field opens nothing that was in its line, and keeps what stood over it, in the List and back and after a reload`, async ({ page }) => {
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, FLAGS)
    await openLead(page, project(run), ID(run, 0))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const one = card(page, run, 8), posts = one.getByText('The posts are up.').filter({ visible: true }), wires = one.getByText('The wires are up.').filter({ visible: true }), line = one.getByTestId('org-request-read'), field = one.locator('[data-testid="org-thread-box-reply-field"] textarea')
    const toTime = async () => { await at(page, 'org-threads-view-time').click(); await expect(at(page, 'org-threads-time-thread'), 'Time is by thread').toHaveAttribute('aria-checked', 'true'); await one.scrollIntoViewIfNeeded(); await framesDrawn(page, 20) }
    const tall = () => one.evaluate((el) => el.getBoundingClientRect().height)
    const begin = async () => { await one.getByTestId('org-thread-box-reply').last().click(); await page.keyboard.type('And could the'); await expect(field).toHaveValue('And could the'); await framesDrawn(page, 20) }
    const again = async (stands: (when: string) => Promise<void>) => {
      await at(page, 'org-threads-view-list').click()
      await framesDrawn(page, 20)
      await toTime()
      await stands('the List and back')
      await page.reload()
      await expect(at(page, 'org-threads-view-time')).toBeVisible({ timeout: 60_000 })
      await toTime()
      await stands('a reload')
    }
    await toTime()
    await expect(posts).toHaveCount(1)
    await expect(wires, 'acknowledged: in the line').toHaveCount(0)
    await begin()
    const was = await tall()
    await again(async (when) => {
      await expect(field, when).toHaveValue('And could the')
      await expect(posts, `${when}: unread`).toHaveCount(1)
      await expect(wires, `${when}: in its line`).toHaveCount(0)
      await expect(line, when).toHaveCount(1)
      expect(Math.abs(await tall() - was), `${when}: as tall as before`).toBeLessThanOrEqual(1)
      await shot(page, one, `done-folds-${w}-begun-${when.replaceAll(' ', '-')}`)
    })
    await field.fill('')
    await field.blur()
    await line.click()
    await expect(wires, 'he opened the line').toHaveCount(1)
    await begin()
    await again(async (when) => {
      await expect(field, when).toHaveValue('And could the')
      await expect(wires, `${when}: what he was writing on`).toHaveCount(1)
      await expect(line, `${when}: nothing else was in the line`).toHaveCount(0)
      await shot(page, one, `done-folds-${w}-on-${when.replaceAll(' ', '-')}`)
    })
    await field.fill('')
  })
}

/** Every other place that draws a Request, the Card view in both its ways among them. */
const PLACES = [['org-threads-view-list', null], ['org-threads-view-time', 'org-threads-time-conversation'], ['org-threads-view-card', 'org-threads-card-request'], ['org-threads-view-card', 'org-threads-card-thread']] as const
for (const [run, [w, light]] of RUNS.entries()) {
  if (light) continue
  const narrow = w < 500
  test(`${w}: half a sentence in a Request's own field opens nothing that was in its line in the List, By conversation and the Card view, and after a reload of each`, async ({ page }) => {
    test.setTimeout(300_000)
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, [...FLAGS, 'threads_card_view'])
    await openLead(page, project(run), ID(run, 0))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const rail = page.locator('[data-testid="org-rail"]'), posts = rail.getByText('The posts are up.').filter({ visible: true }), wires = rail.getByText('The wires are up.').filter({ visible: true })
    const pick = async (id: string) => { const key = at(page, id); await expect(key).toBeVisible({ timeout: 60_000 }); if (await key.getAttribute('aria-checked') !== 'true') await key.click() }
    const see = async (view: string, way: string | null, when: string) => {
      await pick(view)
      // The Card view's bar says what is unread above in the place of this key: once he went there, the key is back.
      if (way && view.endsWith('card')) await expect(async () => { const up = rail.getByRole('button', { name: /^Unread above/ }); if (await up.count()) await up.click({ timeout: 2_000 }); await expect(at(page, way)).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 60_000 })
      if (way) await pick(way)
      await framesDrawn(page, 20)
      // The Card view has one at a time: on to this one.
      if (view.endsWith('card')) await expect(async () => { if (!await posts.count()) await at(page, 'one-card-next').click({ timeout: 2_000 }); await framesDrawn(page, 10); expect(await posts.count()).toBe(1) }).toPass({ timeout: 60_000 })
      await expect(posts, `${when}: unread`).toHaveCount(1)
      await expect(wires, `${when}: in its line`).toHaveCount(0)
    }
    const one = card(page, run, 8)
    await one.getByTestId('org-thread-box-reply').last().click()
    await page.keyboard.type('And could the')
    await framesDrawn(page, 20)
    await expect(wires, 'as he types').toHaveCount(0)
    for (const [view, way] of PLACES) {
      const name = way ?? view
      await see(view, way, name)
      await pick('org-threads-view-tree')
      await see(view, way, `${name}, away and back`)
      await page.reload()
      await see(view, way, `${name}, after a reload`)
      await shot(page, rail, `done-folds-${w}-place-${name}`)
    }
  })
}

for (const [run, [w, light]] of RUNS.entries()) {
  const narrow = w < 500, look = `${w}${light ? ' lighter' : ''}`
  test(`${look}: a decision that waits stands in its Request, with his choices, and once he chose the Request asks nothing`, async ({ page }) => {
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, [...FLAGS, ...(light ? ['threads_light_card'] : [])])
    await openLead(page, project(run), ID(run, 7))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const holds = async (one: ReturnType<typeof card>, when: string) => {
      await one.scrollIntoViewIfNeeded()
      await framesDrawn(page, 10)
      await shot(page, one, `done-asks-${look.replace(' ', '-')}-${when}`)
      const request = one.locator('[data-request]').first()
      await expect(one.getByTestId('org-answer-option').filter({ visible: true }), when).toHaveCount(2)
      await expect(request.getByTestId('org-answer-option').filter({ visible: true }), `${when}: in its Request`).toHaveCount(2)
      await expect(request.getByText(ASK).filter({ visible: true }), when).toHaveCount(1)
      if (!light) await expect(request.getByTestId('org-request-state').first(), when).toContainText('Needs you')
      // A message among the others: no box in the box.
      expect(await request.locator('.org-thread-box.is-decision').evaluate((el) => [getComputedStyle(el).borderTopWidth, getComputedStyle(el).boxShadow]), when).toEqual(['0px', 'none'])
    }
    await holds(card(page, run, 7), 'list')
    await at(page, 'org-threads-view-time').click()
    if (narrow && light) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    await holds(page.locator(`[data-testid="thread-time-item"][data-thread-id="${ID(run, 7)}"]`).first(), 'conversation')
    await at(page, 'org-threads-view-list').click()
    const one = card(page, run, 7)
    await one.getByTestId('org-answer-option').filter({ hasText: 'Sunday' }).click()
    await expect(one.locator('[data-chosen]').filter({ visible: true })).toContainText(['Sunday'])
    await framesDrawn(page, 10)
    await shot(page, one, `done-asks-${look.replace(' ', '-')}-chose`)
    await expect(one.getByText('Needs you').filter({ visible: true })).toHaveCount(0)
    // Coming back to the page must fold it too, without a reload.
    for (const to of ['hidden', 'visible']) { await page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, to); await framesDrawn(page, 30) }
    // As after a reload: nothing of it asks him, so it is in its own group further down, folded.
    await expect(card(page, run, 0)).toBeVisible()
    await expect(one.getByTestId('org-answer-option').filter({ visible: true }), 'he left and came back').toHaveCount(0)
    await shot(page, card(page, run, 0), `done-asks-${look.replace(' ', '-')}-back`)
  })
}
