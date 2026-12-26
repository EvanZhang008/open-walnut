/**
 * The sweep of a Threads list (experiment threads_sweep; web/src/components/org/useThreadSweep.ts,
 * ThreadSweepBar.tsx): the count key at the top, the jump to the next card that needs him, and the
 * keys on the card that has the sweep's focus, on a lead's Threads on the Org page. Invented garden data.
 *
 *  1. switch off: no bar, no card frame takes the focus;
 *  2. on: the key counts every card that needs him ("7 need you"), the ones from before the switch
 *     among them, which the line under it counts too; a press puts the focus and the one ring on the
 *     first of them, its top below the bar;
 *  3. the key opens the group he folded when the next card is in it; Enter acknowledges the focused
 *     card and moves on; the card with two unread boxes takes one press for both; a card taller than
 *     the view first asks to be read to its end;
 *  4. on the card that waits on his decision the options carry their numbers, Enter only acknowledges
 *     (the decision stays open and in the count), and 2 picks the second option;
 *  5. news written while the page is open comes into the count and the key goes to it;
 *  6. the cards unread from before the switch came on: the choice of which cards, one act ("All
 *     seen"), one Undo, nothing closed; news beside them stays his; then every Threads view's;
 *  7. a key pressed in a button or a field inside the card keeps its own meaning;
 *  8. pictures at 1440 light and 390 dark for the look review (SWEEP_OUT);
 *  9. a second lead's list, a page of its own per scenario: a held key or a quick second press never
 *     acts on a card he has not seen; the jump is this list's own (one ring in the whole page, a card
 *     folded to one line unfolds); a refused Acknowledge is said in the bar with a key back, and so
 *     is a decision's answer by its number that was not sent; Escape; a card of a task below; a
 *     refused "Acknowledge all before" inside its choice; an Undo that could not bring a card back,
 *     one that reopened a card, one too late;
 *     a waiting place's dot under the bar;
 * 10. the list's two other hosts (the session's Threads pane, Threads only): the bar stays at the top,
 *     the jump lands a card below it, and no other view takes the jump (no card anywhere gets a
 *     jump's mark; beside the chat no card is drawn above it, under Threads only the one kept with
 *     the chat holds its thread).
 * One page for 2 to 7, in order: the sweep's own state (where the focus was) is part of
 * what is tested. Condition waits only, but for the sweep's own settle time (`settle`). Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { ACK_WORD } from '../../../web/src/components/org/stay-words'
import { ackRepliesLabel } from '../../../web/src/components/org/thread-card-ack'
import { ago as at, asked as m, bar, belowBar, card, cardBase, cardBefore, countOf, greyed, holdSweepMoment, key, nodeOpens, numbered, openSessionPanel, paneSel, panelSel as panelOf, railShot, readToEnd, rail, ringed, said, settle, showThreadsPane, sweepTo, swept, threadsOf, twice } from './thread-sweep-helpers'
import { OLDER_SCOPE_NOTE, READ_FIRST, REFUSED_BACK, refusedWords, undoneWords } from '../../../web/src/components/org/thread-sweep-page-model'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden sweep ${STAMP}`
const OUT = process.env.SWEEP_OUT ?? 'test-results/thread-sweep'
const V: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID]
/** What the server itself reads here: a reply card's reads, and the sweep's routes. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, [SWEEP_ID]: true }
const T = { decide: 'th-00000000c5d1', one: 'th-00000000c5a1', two: 'th-00000000c5b1', long: 'th-00000000c5e1', folded: 'th-00000000c5f1', seen: 'th-00000000c5c1', old1: 'th-00000000c601', old2: 'th-00000000c602', away: 'th-00000000c6a1' }
const OPTIONS = [
  { id: 'o-sat', label: 'Saturday, two cubic metres', detail: 'Fits the bed you clear this week', recommended: true },
  { id: 'o-wed', label: 'Wednesday, three cubic metres', detail: 'Enough for the new bed too' },
]
const LONG = ['**The heater report for the week.**', '', ...Array.from({ length: 46 }, (_, i) => `Night ${i + 1}: the greenhouse heater held twelve degrees until four in the morning, then the frost outside pulled it down a little; the seedlings on the lower shelf did not suffer.\n`), 'The last line of the report: the log keeps running.'].join('\n')

/** The second lead's list (9): two decisions side by side, plain results (one of them never acknowledged: `keep`), two cards from before the switch, one of a task below. */
const PROJECT2 = `Garden beds ${STAMP}`
const hx = (n: number) => n.toString(16).padStart(12, '0')
const G = { d1: `th-${hx(0xe5d1)}`, d2: `th-${hx(0xe5d2)}`, d3: `th-${hx(0xe5d3)}`, a: [1, 2, 3, 4, 5, 6].map((n) => `th-${hx(0xe5a0 + n)}`), keep: `th-${hx(0xe5c1)}`, old: `th-${hx(0xe601)}`, old2: `th-${hx(0xe602)}`, below: `th-${hx(0xe7b1)}` }
const PLAIN = ['Seed tray one', 'Seed tray two', 'Seed tray three', 'Seed tray four', 'Seed tray five', 'Seed tray six']
const OPTIONS2 = [
  { id: 'o-oak', label: 'Oak boards, twice the price', detail: 'Lasts fifteen years', recommended: true },
  { id: 'o-pine', label: 'Pine boards, treated', detail: 'Lasts five years' },
]
/** The other two hosts' task (10): its Threads beside its chat, then as its whole page. */
const H = { long: `th-${hx(0xf5e1)}`, p: [1, 2, 3, 4].map((n) => `th-${hx(0xf5a0 + n)}`) }
const MEDIUM = ['**The watering log.**', '', ...Array.from({ length: 22 }, (_, i) => `Bed ${i + 1}: watered at seven, two cans; the soil under the mulch was still damp from the rain.\n`), 'The last line of the log.'].join('\n')

const made: string[] = []
const lead = { task: '' }
const other = { task: '' }
const lead2 = { task: '' }
const below2 = { task: '' }
const host = { task: '', sid: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
let page: Page

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const base = (id: string, title: string, state: string, minAgo: number) => cardBase(STAMP, id, title, state, minAgo)
/** A card whose one answer was written long before the switch came on, never read. */
const before = (id: string, title: string) => cardBefore(STAMP, id, title)
const fileOf = (task: string) => `${home}/org/threads/${task}.json`
test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  other.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mend the water butt ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(other.task)
  await send(request, 'patch', `/api/tasks/${other.task}`, { threads_on: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  const threads = [
    // Waits on his decision, with one answer he has not read: counted, and Enter reads only that answer.
    { ...base(T.decide, 'Compost delivery', 'needs', 13), reply: 'The farm can bring two cubic metres on Saturday or three next Wednesday. Which one?', replyAt: at(25), options: OPTIONS, messages: [
      m('tm-00000000c5d2', 20, 'Can the trailer reach the back gate?', { text: 'Yes, the lane is wide enough for the trailer.', minAgo: 18 }),
    ] },
    { ...base(T.one, 'Greenhouse heater', 'answered', 9), messages: [
      m('tm-00000000c5a2', 12, 'Did the new thermostat hold overnight?', { text: 'It held twelve degrees all night.', minAgo: 9 }),
    ] },
    { ...base(T.two, 'Spring seed order', 'answered', 3), messages: [
      m('tm-00000000c5b2', 9, 'Are the tomato seeds ordered?', { text: 'Yes, three kinds; they arrive on Thursday.', minAgo: 8 }),
      m('tm-00000000c5b3', 4, 'And the dwarf beans?', { text: 'Ordered with them, one packet.', minAgo: 3 }),
    ] },
    { ...base(T.long, 'Heater report', 'answered', 6), messages: [
      m('tm-00000000c5e2', 8, 'Write me the heater report for the week.', { text: LONG, minAgo: 6 }),
    ] },
    // Waiting on the node, an answer of its own unread: his to see beside the results.
    { ...base(T.folded, 'Drip line by bed three', 'pending', 15), messages: [
      m('tm-00000000c5f2', 18, 'Does the clamp on the drip line hold?', { text: 'It holds for now; a new joint takes about an hour.', minAgo: 15 }),
    ] },
    // Unread from before the switch came on: in the key's count, and in the quiet line under it.
    before(T.old1, 'The old water butt'),
    before(T.old2, 'The shed gutter'),
    // Everything on it read: never counted.
    { ...base(T.seen, 'Lawn reseeding', 'pending', 40), messages: [
      m('tm-00000000c5c2', 45, 'Is the lawn seed down?', { text: 'Yes, raked in before the rain.', minAgo: 40 }, { readAt: at(38), readsNothing: undefined }),
    ] },
  ]
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads }))
  // Another task's card from before the switch: only "every Threads view" reads it.
  fs.writeFileSync(fileOf(other.task), JSON.stringify({ version: 1, taskId: other.task, threads: [before(T.away, 'The back fence')] }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === T.decide), { timeout: 30_000 }).toBe(true)
  // The second lead: every card seeded before the server first reads the node.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bed work ${STAMP}`, project: PROJECT2, source: 'local' })).task.id)
  lead2.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT2 })).task.id
  made.push(lead2.task)
  const decision = (id: string, title: string, minAgo: number) => ({ ...base(id, title, 'needs', minAgo), reply: `${title}: oak or pine for the edging?`, replyAt: at(minAgo + 12), options: OPTIONS2, messages: [
    m(`tm-${id.slice(3)}`, minAgo + 6, 'How long is the edging?', { text: 'Eleven metres, both sides.', minAgo: minAgo + 4 }),
  ] })
  const plain = (id: string, title: string, minAgo: number) => ({ ...base(id, title, 'answered', minAgo), messages: [
    m(`tm-${id.slice(3)}`, minAgo + 3, 'Is the tray sown?', { text: `Yes: ${title.toLowerCase()} is sown and under glass.`, minAgo }),
  ] })
  fs.writeFileSync(fileOf(lead2.task), JSON.stringify({ version: 1, taskId: lead2.task, threads: [
    decision(G.d1, 'Rose bed edging', 30), decision(G.d2, 'Herb bed edging', 28),
    // A third decision, older than both (never drawn between them): the one whose answer is not sent.
    decision(G.d3, 'Fruit cage edging', 36),
    ...G.a.map((id, i) => plain(id, PLAIN[i]!, 20 - i)),
    // Never acknowledged by any scenario: the card each page waits for, whatever the ones before it read.
    plain(G.keep, 'Tool shed inventory', 25),
    before(G.old, 'The old cold frame'), before(G.old2, 'The old water trough'),
  ] }))
  // A task below it, its card's two follow-ups typed in the lead's list (delivery.via), answered and
  // unread: listed on the lead's rail as a card of a task below (thread-view.ts ABOVE_REASONS reply_unread).
  below2.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Tie in the climbers ${STAMP}`, project: PROJECT2, source: 'local', parent_task_id: lead2.task })).task.id
  made.push(below2.task)
  await send(request, 'patch', `/api/tasks/${below2.task}`, { threads_on: true })
  fs.writeFileSync(fileOf(below2.task), JSON.stringify({ version: 1, taskId: below2.task, threads: [{
    id: G.below, title: `Climbing beans ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(10),
    messages: [
      { id: `tm-${hx(0xe7b2)}`, at: at(50), text: 'Are the climbers tied in?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(50), via: lead2.task, seen: at(49) }, answer: { text: 'Tied in along the wall.', at: at(12), part: true } },
      { id: `tm-${hx(0xe7b3)}`, at: at(49), text: 'And the dead wood?', via: 'follow-up', readsNothing: true, delivery: { state: 'delivered', at: at(49), via: lead2.task, seen: at(48) }, answer: { text: 'Cut out and burned.', at: at(10), part: true } },
    ],
  }] }))
  await expect.poll(async () => (await threadsOf(request, lead2.task)).some((t) => t.id === G.d1), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, below2.task)).some((t) => t.id === G.below), { timeout: 30_000 }).toBe(true)
  // The other hosts' task: its Threads kept, a session for its panel.
  host.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Water the beds ${STAMP}`, project: PROJECT2, source: 'local' })).task.id
  made.push(host.task)
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_on: true })
  fs.writeFileSync(fileOf(host.task), JSON.stringify({ version: 1, taskId: host.task, threads: [
    { ...base(H.long, 'Watering log', 'answered', 9), messages: [m(`tm-${H.long.slice(3)}`, 12, 'Write me the watering log.', { text: MEDIUM, minAgo: 9 })] },
    ...H.p.map((id, i) => plain(id, `Water butt ${i + 1}`, 8 - i)),
  ] }))
  await expect.poll(async () => (await threadsOf(request, host.task)).some((t) => t.id === H.long), { timeout: 30_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: host.task })
  await expect.poll(async () => (host.sid = ((await (await request.get(`/api/tasks/${host.task}`)).json()) as { task?: { session_id?: string } }).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  fs.mkdirSync(OUT, { recursive: true })
  page = await browser.newPage({ viewport: { width: V.width, height: V.height } })
})

test.afterAll(async ({ request }) => {
  await page?.close()
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** A picture of the list for the look review (SWEEP_OUT). */
const shot = (p: Page, name: string) => railShot(p, OUT, name)

test('switch off: the list has no bar and no card frame takes the focus', async ({ page: off }) => {
  await preparePage(off, V, PROD, [SWEEP_ID])
  await openLead(off, PROJECT, T.decide)
  await expect(bar(off)).toHaveCount(0)
  await expect(rail(off).locator('[data-sweep-frame], [data-sweep-list], [data-testid="thread-sweep-keys"], [data-testid="thread-sweep-end"]')).toHaveCount(0)
  // No option holds the room of a number (the options are drawn once the node's session is up).
  await expect(card(off, T.decide).locator('[data-testid="org-answer-option"]')).toHaveCount(2, { timeout: 90_000 })
  await expect(rail(off).locator('.org-answer-option-n')).toHaveCount(0)
  expect(await card(off, T.decide).getAttribute('tabindex')).toBeNull()
  // A click on a card's words leaves the focus where a card without the sweep leaves it.
  await card(off, T.decide).getByTestId('org-thread-time').click()
  expect(await off.evaluate(() => document.activeElement?.matches('li[data-testid="org-thread"]') ?? false)).toBe(false)
})

test('the key counts the cards that need him, and a press puts the focus and the one ring on the first', async () => {
  await preparePage(page, V, ON)
  await openLead(page, PROJECT, T.decide)
  // Five written since the switch came on (the decision one of them) and the two from before it.
  await expect(key(page)).toHaveText('7 need you')
  // The two from before the switch are their own quiet line too.
  await expect(rail(page).getByTestId('thread-sweep-older-words')).toHaveText('2 older cards not marked')
  // The day carries its year: the switch came on in another year than this one.
  await expect(rail(page).getByTestId('thread-sweep-older-ack')).toHaveText('Acknowledge all before Jan 1, 2021')
  expect(await card(page, T.decide).getAttribute('tabindex')).toBe('-1')
  // A click on a card's words focuses its frame and draws nothing: only the sweep's own focus is ringed.
  await card(page, T.one).getByTestId('org-thread-time').click()
  expect(await swept(page)).toBeNull()
  await expect.poll(() => ringed(page), { timeout: 5_000 }).toEqual([])
  await shot(page, 'light-1440-before')
  await key(page).click()
  // The first of Needs you, newest change first: decisions and results stand in one list (thread-groups.ts headOf).
  await expect.poll(() => swept(page), { timeout: 15_000 }).toBe(T.two)
  await expect.poll(() => ringed(page), { timeout: 5_000 }).toEqual([T.two])
  await expect(key(page)).not.toBeFocused()
  await belowBar(page, T.two)
  // On to the card that waits on his decision, past the results above it.
  await sweepTo(page, [T.decide])
  await expect.poll(() => ringed(page), { timeout: 5_000 }).toEqual([T.decide])
  await belowBar(page, T.decide)
  // Its foot says what Enter does, and its options carry the numbers that press them.
  await expect(card(page, T.decide).getByTestId('thread-sweep-keys')).toBeVisible()
  await expect(card(page, T.decide).getByTestId('thread-sweep-keys')).toHaveText('Enter Acknowledge')
  await expect(card(page, T.decide).locator('[data-testid="org-answer-option"]')).toHaveCount(2, { timeout: 90_000 })
  expect(await numbered(card(page, T.decide))).toEqual([true, true])
  await expect(card(page, T.one).getByTestId('thread-sweep-keys')).toBeHidden()
  await shot(page, 'light-1440-decision-focused')
})

test('the key opens the group he folded; Enter acknowledges the focused card and moves on: one box, two boxes in one press, a long card only once read', async () => {
  // He folds Needs you away: its cards are still counted.
  const group = rail(page).locator('[data-testid="org-thread-group"][data-group="needs"]')
  await group.getByTestId('org-thread-group-head').click()
  await expect(group).toHaveAttribute('data-open', 'false')
  await expect(card(page, T.one)).toHaveCount(0)
  await expect(key(page)).toHaveText('7 need you')
  // The decision is kept for last: the key goes on to the next card after it in the folded group, which
  // opens. That is one from before the switch, the oldest of the list.
  await key(page).click()
  const results = [T.one, T.two, T.long, T.folded]
  await expect.poll(() => swept(page), { timeout: 30_000 }).not.toBeNull()
  await expect(group).toHaveAttribute('data-open', 'true')
  expect([T.old1, T.old2], 'the sweep went on from the decision to the card under it in the group it opened').toContain(await swept(page))
  let left = 7
  for (let i = 0; i < results.length; i++) {
    // The two from before the switch are left for the test of their own line: the key goes on past them.
    const at = (await swept(page))!
    const id = results.includes(at) ? at : await sweepTo(page, results)
    await expect.poll(() => ringed(page), { timeout: 5_000 }).toEqual([id])
    await belowBar(page, id)
    await settle(page)
    if (id === T.long) {
      // Taller than the view: Enter marks nothing until its end was in view once.
      const c = (await card(page, id).boundingBox())!
      expect(c.height).toBeGreaterThan(V.height)
      await page.keyboard.press('Enter')
      await expect(rail(page).getByTestId('thread-sweep-note')).toHaveText(`${READ_FIRST} · Space scrolls`)
      await shot(page, 'light-1440-long-read-first')
      await expect(card(page, id)).not.toHaveAttribute('data-ack-stay', '')
      await expect(key(page)).toHaveText(`${left} need you`)
      // Space is the browser's own scroll; the note goes with the next key.
      await readToEnd(page, id)
      await expect(rail(page).getByTestId('thread-sweep-note')).toHaveText('')
      expect(await swept(page), 'the focus stayed on the frame while he read').toBe(id)
    }
    const patch = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
    await page.keyboard.press('Enter')
    const sent = (await patch).postDataJSON() as { ack_answers?: unknown[]; close?: string }
    if (id === T.two) expect(sent.ack_answers, `${ackRepliesLabel(2)}: both answers in one write`).toHaveLength(2)
    await greyed(card(page, id))
    left -= 1
    await expect(key(page)).toHaveText(`${left} need you`)
    await expect.poll(async () => { const on = await swept(page); return on !== null && on !== id }, { message: 'the sweep moved on to another card', timeout: 15_000 }).toBe(true)
    if (i === 0) await shot(page, 'light-1440-after-enter')
  }
  // The decision and the two from before the switch; the next of them is the card that waits on his decision.
  await expect(key(page)).toHaveText('3 need you')
  await expect.poll(() => swept(page), { timeout: 30_000 }).toBe(T.decide)
})

/** A number answers once he saw the card's end, with the options in view: down to the end, and back to them. */
async function seenWithOptions(p: Page, id: string): Promise<void> {
  await readToEnd(p, id)
  const last = card(p, id).locator('[data-testid="org-answer-option"]').last()
  await last.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(last).toBeInViewport()
}

test('on the decision card Enter only acknowledges, the decision stays open, and 2 picks the second option', async ({ request }) => {
  const c = card(page, T.decide)
  const options = c.locator('[data-testid="org-answer-option"]')
  await expect(options).toHaveCount(2)
  expect(await numbered(c)).toEqual([true, true])
  expect(await options.locator('.org-answer-option-n').evaluateAll((els) => els.map((el) => getComputedStyle(el, '::before').content))).toEqual(['"1"', '"2"'])
  // Its decision and its answer are a box each: the card ends below the view, and Enter reads nothing before he saw its end.
  await readToEnd(page, T.decide)
  await settle(page)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await threadsOf(request, lead.task)).find((t) => t.id === T.decide)?.messages[0]?.readAt ?? null, { timeout: 30_000 }).not.toBeNull()
  // The decision is still his: the count is what it was, and the sweep went on to a card from before the switch.
  await expect(key(page)).toHaveText('3 need you')
  await expect.poll(async () => [T.old1, T.old2].includes((await swept(page)) ?? ''), { timeout: 15_000 }).toBe(true)
  for (const o of await options.all()) await expect(o).toBeEnabled()
  expect((await threadsOf(request, lead.task)).find((t) => t.id === T.decide)).toMatchObject({ state: 'needs' })
  // Back on it, its foot offers the choice alone.
  await sweepTo(page, [T.decide])
  await expect(c.getByTestId('thread-sweep-keys')).toBeHidden()
  await expect(c.getByTestId('thread-sweep-pick')).toHaveText('1 to 2 Choose')
  await shot(page, 'light-1440-decision-read-still-open')
  // The second option drawn (the recommended one is drawn first); its label is what his choice says.
  const drawnSecond = await options.nth(1).getAttribute('data-value')
  const second = OPTIONS.find((o) => o.id === drawnSecond)!.label
  expect(second).toBe(OPTIONS[1]!.label)
  await seenWithOptions(page, T.decide)
  await settle(page)
  await page.keyboard.press('2')
  // The server has his choice on the thread, in the option's own words, and the decision is no longer open.
  await expect.poll(async () => (await threadsOf(request, lead.task)).find((t) => t.id === T.decide)?.messages.some((x) => x.text === second), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, lead.task)).find((t) => t.id === T.decide)?.state, { timeout: 30_000 }).not.toBe('needs')
  await expect(c.getByText(`Chose ${second}`).first()).toBeVisible({ timeout: 30_000 })
  await expect(key(page)).toHaveText('2 need you', { timeout: 30_000 })
})

let news = ''
test('news written while the page is open comes into the count, and the key goes to it', async ({ request }) => {
  const opened = await nodeOpens(request, lead.task, { title: `Frost warning ${STAMP}`, text: 'Frost is forecast for Thursday night.', reply: 'Frost is forecast for Thursday night: I moved the seedlings inside and covered the bean row.' })
  news = opened.thread.id
  await expect(key(page)).toHaveText('3 need you', { timeout: 30_000 })
  await sweepTo(page, [news])
  await expect.poll(() => ringed(page), { timeout: 5_000 }).toEqual([news])
  await belowBar(page, news)
  // Enter reads it: the two from before the switch are left again.
  await readToEnd(page, news)
  await settle(page)
  await page.keyboard.press('Enter')
  await greyed(card(page, news))
  await expect(key(page)).toHaveText('2 need you', { timeout: 30_000 })
})

let recent = ''
test('the cards unread from before the switch: the choice of which cards, one act, one Undo, nothing closed; news beside them stays his', async ({ request }) => {
  const older = rail(page).getByTestId('thread-sweep-older')
  const words = rail(page).getByTestId('thread-sweep-older-words')
  await expect(words).toHaveText('2 older cards not marked')
  const link = older.getByTestId('thread-sweep-older-ack')
  await link.click()
  const scope = page.getByTestId('thread-sweep-scope')
  await expect(scope).toBeVisible()
  await expect(scope).toHaveAttribute('aria-label', 'Acknowledge all before Jan 1, 2021')
  const rows = scope.getByTestId('thread-sweep-scope-row')
  await expect(rows.nth(0)).toContainText('The 2 older cards in this view')
  await expect(rows.nth(0)).toContainText('Marks them seen. Decisions stay yours to decide.')
  // Every Threads view's: this view's two and the one on the other task.
  await expect(rows.nth(1)).toContainText(/Every older card, every Threads view \(\d+\)/, { timeout: 30_000 })
  await expect(rows.nth(1)).toContainText('The same, across all your Threads views.')
  const everywhere = Number(/\((\d+)\)/.exec((await rows.nth(1).textContent())!)![1])
  expect(everywhere).toBeGreaterThanOrEqual(3)
  // What the act does and does not do, as his own switches make it: it closes nothing itself, a seen card may close later, one Undo takes all back.
  await expect(scope.locator('.thread-sweep-scope-said')).toHaveText(OLDER_SCOPE_NOTE)
  await expect(scope).not.toContainText('Nothing is closed')
  // Inside the window.
  const box = (await scope.boundingBox())!
  const vp = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width)
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
  await expect(rows.nth(0)).toBeFocused()
  // A row reads from its left edge, what it does above what that means.
  const row = (await rows.nth(0).boundingBox())!
  const what = (await rows.nth(0).locator('.thread-sweep-scope-what').boundingBox())!
  const why = (await rows.nth(0).locator('.thread-sweep-scope-why').boundingBox())!
  expect(what.x - row.x, 'the row\'s words start at its left').toBeLessThan(24)
  expect(Math.abs(why.x - what.x)).toBeLessThan(2)
  expect(why.y).toBeGreaterThanOrEqual(what.y + what.height - 1)
  await shot(page, 'light-1440-older-ask')
  // Escape closes it and the focus is back on the line's key.
  await page.keyboard.press('Escape')
  await expect(scope).toHaveCount(0)
  await expect(link).toBeFocused()
  await link.click()
  const wasRows = await threadsOf(request, lead.task)
  await page.getByTestId('thread-sweep-scope').locator('[data-scope="node"]').click()
  const done = rail(page).getByTestId('thread-sweep-older-done')
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
  await expect(older).toHaveCount(0)
  await expect(page.getByTestId('thread-sweep-scope')).toHaveCount(0)
  // Nothing in this view needs him.
  await expect(said(page)).toHaveText('All seen', { timeout: 30_000 })
  await shot(page, 'light-1440-older-after')
  // Marked seen, nothing closed, no state changed; the other chat's card untouched.
  const now = await threadsOf(request, lead.task)
  for (const id of [T.old1, T.old2]) {
    expect(now.find((t) => t.id === id)).toMatchObject({ state: 'pending' })
    expect(now.find((t) => t.id === id)!.closed ?? null).toBeNull()
    expect(now.find((t) => t.id === id)!.messages[0]!.readAt).toBeTruthy()
  }
  expect(now.map((t) => [t.id, t.state, !!t.closed])).toEqual(wasRows.map((t) => [t.id, t.state, !!t.closed]))
  expect((await threadsOf(request, other.task))[0]!.messages[0]!.readAt ?? null).toBeNull()
  // One Undo takes the batch back: the line is there again.
  await done.getByTestId('thread-sweep-undo').click()
  await expect(words).toHaveText('2 older cards not marked', { timeout: 30_000 })
  await expect(done).toHaveCount(0)
  await expect(key(page)).toHaveText('2 need you')
  expect((await threadsOf(request, lead.task)).find((t) => t.id === T.old1)!.messages[0]!.readAt ?? null).toBeNull()
  // News from the node while the older ones wait: the key counts it with them, their line does not.
  recent = (await nodeOpens(request, lead.task, { title: `Rain gauge ${STAMP}`, text: 'The rain gauge read twelve millimetres.', reply: 'The rain gauge read twelve millimetres this morning; the butts are full.' })).thread.id
  await expect(key(page)).toHaveText('3 need you', { timeout: 30_000 })
  await expect(words).toHaveText('2 older cards not marked')
  // Every Threads view: the card on the other task is read too, the recent one not.
  await rail(page).getByTestId('thread-sweep-older-ack').click()
  await page.getByTestId('thread-sweep-scope').locator('[data-scope="all"]').click()
  await expect(done).toContainText(new RegExp(`${ACK_WORD} \\d+ older cards`), { timeout: 30_000 })
  await expect.poll(async () => (await threadsOf(request, other.task))[0]?.messages[0]?.readAt ?? null, { timeout: 30_000 }).not.toBeNull()
  expect((await threadsOf(request, other.task))[0]).toMatchObject({ state: 'pending' })
  await expect(key(page)).toHaveText('1 needs you')
  // Its Undo gives every view's back (the narrow view below reads this view's two again).
  await done.getByTestId('thread-sweep-undo').click()
  await expect(words).toHaveText('2 older cards not marked', { timeout: 30_000 })
  await expect.poll(async () => (await threadsOf(request, other.task))[0]?.messages[0]?.readAt ?? null, { timeout: 30_000 }).toBeNull()
  // The recent card is still his to acknowledge, one by one.
  await sweepTo(page, [recent])
})

test('a key pressed in a button or a field inside the card keeps its own meaning', async ({ request }) => {
  // The sweep is on the card of the news the last test left unread.
  const c = card(page, recent)
  // Enter on the card's head presses the head, never Acknowledge (sweep-keys: these keys are pressed in a control of the card, never on its frame).
  const head = c.getByTestId('org-thread-head')
  const was = await head.getAttribute('aria-expanded')
  await head.focus()
  await page.keyboard.press('Enter')
  await expect(head).not.toHaveAttribute('aria-expanded', was!)
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  await expect(key(page)).toHaveText('3 need you')
  // And back as it was, by the same key.
  await page.keyboard.press('Enter')
  await expect(head).toHaveAttribute('aria-expanded', was!)
  // The ring left with the focus: the sweep's mark is only on a frame that has the DOM focus.
  expect(await swept(page)).toBeNull()
  // In its Follow up field digits type and Enter sends, as without the sweep.
  const field = c.getByTestId('org-thread-box-follow-input').or(c.getByTestId('org-thread-follow-input')).first()
  await field.click()
  await page.keyboard.type('Water the 2 beds 1 more time')
  await expect(field).toHaveValue('Water the 2 beds 1 more time')
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  await page.keyboard.press('Enter')
  // Sent as his Follow up: the server has his words on the thread.
  await expect.poll(async () => (await threadsOf(request, lead.task)).find((t) => t.id === recent)?.messages.some((x) => x.text === 'Water the 2 beds 1 more time'), { timeout: 30_000 }).toBe(true)
  // His Follow up read the node's update it was typed under, and the card's first post is his own
  // (this spec opens the thread as he does, so it reads "You asked this task"): nothing on the card is
  // left to acknowledge, and a card that owes him an answer is not counted (thread-sweep.ts sweepCount).
  await expect(key(page)).toHaveText('2 need you', { timeout: 30_000 })
  expect((await threadsOf(request, lead.task)).find((t) => t.id === recent)?.closed ?? null).toBeNull()
})

test('at 390 px wide and dark: the bar, the focused card and the choice fit and read', async ({ page: narrow, request }) => {
  // One more unseen card beside the two from before the switch.
  const fresh = (await nodeOpens(request, lead.task, { title: `Bean poles ${STAMP}`, text: 'The bean poles are up.', reply: 'The bean poles are up along the south bed, eight of them, tied at the top.' })).thread.id
  await preparePage(narrow, { width: 1440, height: 900, theme: 'dark' }, ON)
  await openLead(narrow, PROJECT, fresh)
  // The page opened wide (its sidebar leads to the node), then narrowed.
  await narrow.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(narrow, 10)
  await expect(key(narrow)).toBeVisible()
  await expect(rail(narrow).getByTestId('thread-sweep-older-words')).toHaveText('2 older cards not marked')
  const fits = async (l: Locator, what: string) => { const b = (await l.boundingBox())!; expect(b.x, `${what}: left edge`).toBeGreaterThanOrEqual(0); expect(b.x + b.width, `${what}: right edge`).toBeLessThanOrEqual(390) }
  await fits(bar(narrow), 'the bar')
  await shot(narrow, 'dark-390-bar')
  await key(narrow).click()
  await expect.poll(() => swept(narrow), { timeout: 15_000 }).not.toBeNull()
  const id = (await swept(narrow))!
  await expect.poll(() => ringed(narrow), { timeout: 5_000 }).toEqual([id])
  await belowBar(narrow, id)
  await fits(card(narrow, id), 'the focused card')
  await shot(narrow, 'dark-390-focused')
  await rail(narrow).getByTestId('thread-sweep-older-ack').click()
  const scope = narrow.getByTestId('thread-sweep-scope')
  await expect(scope).toBeVisible()
  await fits(scope, 'the choice')
  // What the choice says under its rows reads in at most two lines here.
  const said = scope.locator('.thread-sweep-scope-said')
  await expect(said).toHaveText(OLDER_SCOPE_NOTE)
  const lines = await said.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))
  expect(lines, 'the words under the rows, in lines at 390 px').toBeLessThanOrEqual(2)
  await narrow.mouse.move(0, 0)
  await framesDrawn(narrow, 6)
  await narrow.screenshot({ path: `${OUT}/dark-390-older-ask.png` })
  await narrow.keyboard.press('Escape')
  await expect(scope).toHaveCount(0)
})

// ── 9. The second lead's list: a page of its own per scenario ──────────────────────────────────────────

/** The second lead's Threads on the Org page, the sweep on. */
async function openSecond(p: Page): Promise<void> {
  await preparePage(p, V, ON)
  await openLead(p, PROJECT2, G.keep)
  await expect(key(p)).toBeVisible({ timeout: 30_000 })
}
/** Which of `ids` are still his to acknowledge in the list `root` of this page: drawn, not greyed, with an Acknowledge. */
const ackLeft = (p: Page, root: string, ids: readonly string[]) => p.evaluate(({ ids, root }) => ids.filter((id) => {
  const c = Array.from(document.querySelectorAll<HTMLElement>(`${root} [data-testid="org-thread"]:not([data-copy])`)).find((el) => el.dataset.threadId === id)
  return !!c && !c.hasAttribute('data-ack-stay') && !!c.querySelector('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"], [data-testid="org-thread-ack-all"]')
}), { ids: [...ids], root })
/** The plain results of the second lead still his to acknowledge on this page. */
const plainLeft = (p: Page) => ackLeft(p, RAIL, G.a)
/** His choice on a decision, as the server has it: the option's own words on the thread. */
const choseOn = async (request: APIRequestContext, id: string) => (await threadsOf(request, lead2.task)).find((t) => t.id === id)?.messages.some((x) => OPTIONS2.some((o) => o.label === x.text)) ?? false
/** Every write of an Acknowledge the page sends, by thread. */
function watchAcks(p: Page): string[] {
  const acks: string[] = []
  p.on('request', (r) => {
    if (r.method() !== 'PATCH' || !/\/threads\/th-[0-9a-f]+$/.test(new URL(r.url()).pathname)) return
    const sent = (r.postDataJSON() ?? {}) as Record<string, unknown>
    if (sent.ack_answers || sent.ack_answer || sent.ack_replies || sent.close) acks.push(new URL(r.url()).pathname.split('/').pop()!)
  })
  return acks
}

test('two quick numbers answer only the first decision; after a moment the second press works', async ({ page: p, request }) => {
  await openSecond(p)
  // Two decisions stand next to each other in Needs you (nothing changed between their times), each with an answer he has not read.
  const first = await sweepTo(p, [G.d1, G.d2])
  const second = first === G.d1 ? G.d2 : G.d1
  await expect(card(p, first).locator('[data-testid="org-answer-option"]')).toHaveCount(2, { timeout: 90_000 })
  await expect(card(p, second).locator('[data-testid="org-answer-option"]')).toHaveCount(2, { timeout: 90_000 })
  expect(await numbered(card(p, first))).toEqual([true, true])
  await seenWithOptions(p, first)
  await settle(p)
  // "1" "1" with nothing between them: the second press lands while the sweep moves to, or has just reached, the next decision.
  await twice(p, '1', 'Digit1')
  await expect.poll(() => choseOn(request, first), { timeout: 30_000 }).toBe(true)
  await expect.poll(() => swept(p), { timeout: 15_000 }).toBe(second)
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([second])
  // The press that did nothing did not undo the jump either: the card is at the top, below the bar.
  await belowBar(p, second)
  await expect.poll(async () => (await card(p, second).boundingBox())!.y - ((await bar(p).boundingBox())!.y + (await bar(p).boundingBox())!.height), { timeout: 15_000 }).toBeLessThan(40)
  // Past the settle time and more: nothing was answered on the card he had not seen.
  await settle(p)
  await settle(p)
  expect(await choseOn(request, second), 'the second decision is still his').toBe(false)
  expect((await threadsOf(request, lead2.task)).find((t) => t.id === second)).toMatchObject({ state: 'needs' })
  for (const o of await card(p, second).locator('[data-testid="org-answer-option"]').all()) await expect(o).toBeEnabled()
  // Now that he has had the time to look, the same key works.
  await seenWithOptions(p, second)
  await settle(p)
  await p.keyboard.press('1')
  await expect.poll(() => choseOn(request, second), { timeout: 30_000 }).toBe(true)
})

test('a held Enter acknowledges exactly one card, and so does a quick second press', async ({ page: p }) => {
  await openSecond(p)
  const acks = watchAcks(p)
  const a = await sweepTo(p, await plainLeft(p))
  await settle(p)
  const before = await countOf(p)
  // Held: the first keydown, then the keyboard's repeats for longer than the next card's settle time.
  await p.keyboard.down('Enter')
  for (let i = 0; i < 24; i++) { await p.keyboard.down('Enter'); await framesDrawn(p, 2) }
  await settle(p)
  for (let i = 0; i < 12; i++) { await p.keyboard.down('Enter'); await framesDrawn(p, 2) }
  await p.keyboard.up('Enter')
  await greyed(card(p, a))
  await expect(key(p)).toHaveText(new RegExp(`^${before - 1} `), { timeout: 30_000 })
  expect(acks, 'one Acknowledge was written').toEqual([a])
  // The sweep moved on by one card, which nothing was pressed on.
  const next = (await swept(p))!
  expect(next).not.toBe(a)
  await expect(card(p, next)).not.toHaveAttribute('data-ack-stay', '')
  // Two presses with nothing between them: the first acknowledges the card he is on, the second does nothing to the next.
  const b = (await plainLeft(p)).includes(next) ? next : await sweepTo(p, await plainLeft(p))
  await settle(p)
  await twice(p, 'Enter', 'Enter')
  await greyed(card(p, b))
  await expect.poll(() => swept(p), { timeout: 15_000 }).not.toBe(b)
  await belowBar(p, (await swept(p))!)
  await expect(key(p)).toHaveText(new RegExp(`^${before - 2} `), { timeout: 30_000 })
  await settle(p)
  expect(acks, 'one more Acknowledge, no third').toEqual([a, b])
  const after = (await swept(p))!
  expect(after).not.toBe(b)
  await expect(card(p, after)).not.toHaveAttribute('data-ack-stay', '')
  // After the settle time Enter works on the card he is on (a plain one: the others have scenarios of their own).
  const c = (await plainLeft(p)).includes(after) ? after : await sweepTo(p, await plainLeft(p))
  await readToEnd(p, c)
  await settle(p)
  await p.keyboard.press('Enter')
  await expect.poll(() => acks.length, { timeout: 30_000 }).toBe(3)
  expect(acks[2]).toBe(c)
})

test('the jump is this list\'s own: one ring in the whole page, nothing else opens, and a card folded to one line unfolds', async ({ page: p }) => {
  await openSecond(p)
  const side = () => p.getByTestId('org-side').count()
  const sideWas = await side()
  const f = (await plainLeft(p))[0]!
  // He folds a card he has not read to its one line: still counted.
  const before = await countOf(p)
  await card(p, f).getByTestId('org-thread-close').click()
  await expect(card(p, f).getByTestId('org-thread-show')).toBeVisible({ timeout: 15_000 })
  await expect(key(p)).toHaveText(new RegExp(`^${before} `))
  // The key reaches it: the card is drawn whole again, with the focus and the page's only ring.
  expect(await sweepTo(p, [f])).toBe(f)
  await expect(card(p, f).getByTestId('org-thread-show')).toHaveCount(0)
  await expect(card(p, f).getByTestId('org-thread-close')).toBeVisible()
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([f])
  await belowBar(p, f)
  await expect(card(p, f).getByTestId('thread-sweep-keys')).toBeVisible()
  // Past the time a thread line's mark would stay: still one ring, and no jump mark anywhere.
  await framesDrawn(p, 30)
  expect(await ringed(p)).toEqual([f])
  await expect(p.locator('.org-thread.is-focused, .org-thread[data-focused="true"]')).toHaveCount(0)
  // No other view of the node took the jump: the side panel is as it was.
  expect(await side()).toBe(sideWas)
})

test('a refused Acknowledge is said in the bar with a key back to its card; a retry works', async ({ page: p }) => {
  await openSecond(p)
  const r = await sweepTo(p, await plainLeft(p))
  const title = `${PLAIN[G.a.indexOf(r)]} ${STAMP}`
  await settle(p)
  let refuse = true
  const match = (u: URL) => u.pathname.endsWith(`/threads/${r}`)
  const handler = (route: Route) => (refuse && route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The potting shed is locked.' }) })
    : route.fallback())
  await p.route(match, handler)
  const before = await countOf(p)
  await p.keyboard.press('Enter')
  // The sweep moved on; the bar says which card was not acknowledged, and the count is what it was.
  const line = rail(p).getByTestId('thread-sweep-refused')
  await expect(line).toBeVisible({ timeout: 30_000 })
  await expect(line).toHaveAttribute('role', 'alert')
  await expect(line.getByTestId('thread-sweep-refused-words')).toHaveText(refusedWords(title))
  expect(await swept(p)).not.toBe(r)
  await expect(key(p)).toHaveText(new RegExp(`^${before} `), { timeout: 30_000 })
  const back = line.getByTestId('thread-sweep-refused-back')
  await expect(back).toHaveText(REFUSED_BACK)
  // The line fits the bar: its key is inside the list's width.
  const lb = (await back.boundingBox())!
  const rb = (await rail(p).boundingBox())!
  expect(lb.x + lb.width).toBeLessThanOrEqual(rb.x + rb.width)
  await shot(p, 'light-1440-refused')
  refuse = false
  await back.click()
  await expect.poll(() => swept(p), { timeout: 15_000 }).toBe(r)
  await belowBar(p, r)
  // He is on the card: its own line says it from here, the bar's is gone.
  await expect(line).toHaveCount(0)
  await expect(card(p, r).getByTestId('org-thread-write-failed')).toBeVisible()
  await settle(p)
  await p.keyboard.press('Enter')
  await greyed(card(p, r))
  await expect(key(p)).toHaveText(new RegExp(`^${before - 1} `), { timeout: 30_000 })
  await expect(line).toHaveCount(0)
  await p.unroute(match, handler)
})

/** The page's socket with its sends refused while `fail` is on (a choice rides the page's socket to the node's session, never the thread PATCH). Before the page opens. */
async function failingSends(p: Page): Promise<{ fail: (on: boolean) => void; refused: () => number }> {
  let failing = false
  let refused = 0
  await p.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      let frame: { type?: string; method?: string; id?: string } = {}
      try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
      if (failing && frame.type === 'req' && frame.method === 'session:send') {
        refused++
        socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Internal server error.' }))
        return
      }
      server.send(message)
    })
    server.onMessage((message) => socket.send(message))
  })
  return { fail: (on) => { failing = on }, refused: () => refused }
}

test('a decision answered by its number whose send fails after the sweep moved on is said in the bar, with the key back to its card; a retry works', async ({ page: p, request }) => {
  const sends = await failingSends(p)
  await openSecond(p)
  expect(await sweepTo(p, [G.d3])).toBe(G.d3)
  const title = `Fruit cage edging ${STAMP}`
  const options = card(p, G.d3).locator('[data-testid="org-answer-option"]')
  await expect(options).toHaveCount(2, { timeout: 90_000 })
  await seenWithOptions(p, G.d3)
  await settle(p)
  const before = await countOf(p)
  sends.fail(true)
  await p.keyboard.press('1')
  // The sweep moved on with the press; the send then failed: the bar says which decision was not answered.
  const line = rail(p).getByTestId('thread-sweep-refused')
  await expect(line).toBeVisible({ timeout: 30_000 })
  await expect(line).toHaveAttribute('role', 'alert')
  await expect(line.getByTestId('thread-sweep-refused-words')).toHaveText(refusedWords(title, 'option'))
  await expect(line.getByTestId('thread-sweep-refused-words')).toHaveText(`Could not answer: ${title}`)
  expect(sends.refused(), 'the choice went by the socket and was refused').toBeGreaterThanOrEqual(1)
  expect(await swept(p)).not.toBe(G.d3)
  expect(await choseOn(request, G.d3), 'nothing was answered').toBe(false)
  expect((await threadsOf(request, lead2.task)).find((t) => t.id === G.d3)).toMatchObject({ state: 'needs' })
  await expect(key(p)).toHaveText(new RegExp(`^${before} `), { timeout: 30_000 })
  const back = line.getByTestId('thread-sweep-refused-back')
  await expect(back).toHaveText(REFUSED_BACK)
  const lb = (await back.boundingBox())!
  const rb = (await rail(p).boundingBox())!
  expect(lb.x + lb.width).toBeLessThanOrEqual(rb.x + rb.width)
  await shot(p, 'light-1440-answer-not-sent')
  sends.fail(false)
  await back.click()
  await expect.poll(() => swept(p), { timeout: 15_000 }).toBe(G.d3)
  await belowBar(p, G.d3)
  // He is on the card: its own line says it from here, the bar's is gone, and the options are his to press again.
  await expect(line).toHaveCount(0)
  await expect(card(p, G.d3).getByTestId('org-thread-ask-failed')).toBeVisible()
  for (const o of await options.all()) await expect(o).toBeEnabled()
  // Back on the card, he looks at it anew: its end first, as on the first visit.
  await seenWithOptions(p, G.d3)
  await settle(p)
  await p.keyboard.press('1')
  await expect.poll(() => choseOn(request, G.d3), { timeout: 30_000 }).toBe(true)
  await expect(line).toHaveCount(0)
})

test('Escape hands the focus to the count key, and the ring goes', async ({ page: p }) => {
  await openSecond(p)
  const on = await sweepTo(p, await plainLeft(p))
  await p.keyboard.press('Escape')
  await expect(key(p)).toBeFocused()
  expect(await swept(p)).toBeNull()
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([])
  await expect(card(p, on)).not.toHaveAttribute('data-ack-stay', '')
  // The key goes on from that card with the keyboard (sweep-keys: Enter here is the count key's own press).
  await p.keyboard.press('Enter')
  await expect.poll(() => swept(p), { timeout: 15_000 }).not.toBeNull()
  expect(await swept(p)).not.toBe(on)
})

test('a card of a task below: its frame takes the focus, the hint is inside the card, Enter presses its Acknowledge', async ({ page: p }) => {
  await openSecond(p)
  expect(await sweepTo(p, [G.below])).toBe(G.below)
  const c = card(p, G.below)
  await expect(c).toHaveClass(/\bis-popped\b/)
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([G.below])
  await belowBar(p, G.below)
  const hint = c.getByTestId('thread-sweep-keys')
  await expect(hint).toBeVisible()
  await expect(hint).toHaveText('Enter Acknowledge')
  // Inside the card's own frame, above its answer row.
  expect(await hint.evaluate((el) => {
    const frame = el.closest('[data-testid="org-thread-popped"]')
    const answer = frame?.querySelector(':scope > .ask-card-answer')
    if (!frame || !answer) return false
    const h = el.getBoundingClientRect(), f = frame.getBoundingClientRect(), a = answer.getBoundingClientRect()
    return h.top >= f.top && h.bottom <= f.bottom && h.left >= f.left && h.right <= f.right && h.bottom <= a.top + 1
  }), 'the hint is inside the card, above its answer row').toBe(true)
  await shot(p, 'light-1440-below-focused')
  await readToEnd(p, G.below)
  await settle(p)
  const patch = p.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(G.below), { timeout: 30_000 })
  await p.keyboard.press('Enter')
  const sent = (await patch).postDataJSON() as { ack_answers?: unknown[]; close?: string }
  expect(sent.close ?? sent.ack_answers, 'the card\'s own Acknowledge was pressed').toBeTruthy()
  if (sent.ack_answers) expect(sent.ack_answers, ackRepliesLabel(2)).toHaveLength(2)
  await expect.poll(async () => (await c.count()) === 0 || (await c.getAttribute('data-ack-stay')) !== null, { timeout: 30_000 }).toBe(true)
})

// 2026-12-23: with no older card in another view the choice had one row, which read as a description:
// the only thing in it that looked like a key was Cancel.
test('one scope alone: the choice is a confirm, the act its primary key beside Cancel, at 1440 and at 390', async ({ page: p }) => {
  await openSecond(p)
  const words = rail(p).getByTestId('thread-sweep-older-words')
  await expect(words).toHaveText('2 older cards not marked')
  // The server's numbers say this view's older cards are all there are.
  await p.route('**/api/v1/org/threads-sweep/older*', async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as { node: number }
    await route.fulfill({ response: res, json: { ...body, all: body.node } })
  })
  const link = rail(p).getByTestId('thread-sweep-older-ack')
  const scope = p.getByTestId('thread-sweep-scope')
  const act = scope.getByTestId('thread-sweep-scope-confirm')
  const cancel = scope.getByTestId('thread-sweep-scope-cancel')
  const paint = (l: Locator) => l.evaluate((el) => { const cs = getComputedStyle(el); return `${cs.backgroundColor} ${cs.color}` })
  for (const [name, size] of [['light-1440', { width: V.width, height: V.height }], ['light-390', { width: 390, height: 844 }]] as const) {
    await p.setViewportSize(size)
    await framesDrawn(p, 10)
    await link.click()
    await expect(act).toHaveText('Acknowledge 2', { timeout: 30_000 })
    // What the press reads is said in words, never as a row to press; the act is the one filled key, and it has the keyboard.
    await expect(scope.getByTestId('thread-sweep-scope-row')).toHaveCount(0)
    await expect(scope.getByTestId('thread-sweep-scope-one')).toContainText('The 2 older cards in this view')
    await expect(scope.getByTestId('thread-sweep-scope-one')).toContainText('Marks them seen. Decisions stay yours to decide.')
    await expect(scope.locator('.thread-sweep-scope-said')).toHaveText(OLDER_SCOPE_NOTE)
    await expect(act).toBeFocused()
    await expect(act).toHaveClass(/\bbtn-primary\b/)
    await expect.poll(async () => (await paint(act)) !== (await paint(cancel)), { message: `${name}: the act is painted as the primary key, Cancel as a plain one`, timeout: 5_000 }).toBe(true)
    // Beside Cancel, on its line and of its height, the whole choice inside the window.
    await expect.poll(async () => {
      const [a, c, s] = [(await act.boundingBox())!, (await cancel.boundingBox())!, (await scope.boundingBox())!]
      return Math.abs(a.y - c.y) <= 1 && Math.abs(a.height - c.height) <= 1 && a.x >= c.x + c.width && a.x + a.width <= s.x + s.width && s.x >= 0 && s.y >= 0 && s.x + s.width <= size.width && s.y + s.height <= size.height
    }, { message: `${name}: the two keys stand side by side inside the choice, the choice inside the window`, timeout: 5_000 }).toBe(true)
    await p.mouse.move(0, 0)
    await framesDrawn(p, 6)
    await p.screenshot({ path: `${OUT}/${name}-older-confirm.png`, clip: { x: Math.max(0, size.width - 1280), y: 0, width: Math.min(1280, size.width), height: size.height } })
    // Escape closes it and the focus is back on the line's key.
    await p.keyboard.press('Escape')
    await expect(scope).toHaveCount(0)
    await expect(link).toBeFocused()
  }
  // The key does the act; its Undo leaves the list as it was for the tests after this one.
  await link.click()
  await act.click()
  const done = rail(p).getByTestId('thread-sweep-older-done')
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
  await expect(scope).toHaveCount(0)
  await done.getByTestId('thread-sweep-undo').click()
  await expect(words).toHaveText('2 older cards not marked', { timeout: 30_000 })
})

test('a refused "Acknowledge all before" is said inside its choice; an Undo says what it could not bring back; one that came too late says so and goes', async ({ page: p }) => {
  await openSecond(p)
  const words = rail(p).getByTestId('thread-sweep-older-words')
  await expect(words).toHaveText('2 older cards not marked')
  const refuse = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The potting shed is locked.' }) })
  await p.route('**/api/v1/org/threads-sweep/ack-older', refuse)
  await rail(p).getByTestId('thread-sweep-older-ack').click()
  const scope = p.getByTestId('thread-sweep-scope')
  await expect(scope).toBeVisible()
  const row = scope.locator('[data-scope="node"]')
  await expect(row).toContainText('The 2 older cards in this view')
  // The rows are a menu's: the whole width of the choice to press, lit where the keyboard is, Down and Up between them.
  const sb = (await scope.boundingBox())!
  const rw = (await row.boundingBox())!
  expect(rw.width).toBeGreaterThan(sb.width - 32)
  await expect(row).toHaveAttribute('role', 'menuitem')
  await expect(row).toBeFocused()
  const fill = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor)
  // The fill fades in (the key family's transition): read once it is there, never at its first frame.
  await expect.poll(() => fill(row), { message: 'the row that has the keyboard is lit', timeout: 5_000 }).not.toBe('rgba(0, 0, 0, 0)')
  // The choice starts at its line's left edge and stays over this list, never out over the chat beside it.
  await expect.poll(async () => {
    const at = (await scope.boundingBox())!
    const link = (await rail(p).getByTestId('thread-sweep-older-ack').boundingBox())!
    const railBox = (await rail(p).boundingBox())!
    return Math.abs(at.x - link.x) <= 2 && at.x >= railBox.x && at.x + at.width <= railBox.x + railBox.width + 1
  }, { message: 'the choice starts where its line starts, inside the list', timeout: 5_000 }).toBe(true)
  const rows = scope.getByTestId('thread-sweep-scope-row')
  if (await rows.count() > 1) {
    await p.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await p.keyboard.press('ArrowUp')
    await expect(row).toBeFocused()
  }
  await row.click()
  // The choice stays open and says why inside itself, in view; nothing is said under it.
  const why = scope.getByTestId('thread-sweep-scope-failure')
  await expect(why).toHaveText('Not saved. Try again.', { timeout: 30_000 })
  await expect(why).toHaveAttribute('role', 'alert')
  await expect(scope).toBeVisible()
  const now = (await scope.boundingBox())!
  const wb = (await why.boundingBox())!
  expect(wb.y).toBeGreaterThanOrEqual(now.y)
  expect(wb.y + wb.height).toBeLessThanOrEqual(now.y + now.height)
  await expect(rail(p).getByTestId('thread-sweep-failure')).toHaveCount(0)
  await expect(rail(p).getByTestId('thread-sweep-older-done')).toHaveCount(0)
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  await p.screenshot({ path: `${OUT}/light-1440-older-refused.png`, clip: { x: 0, y: 0, width: 1280, height: 900 } })
  // The same choice, pressed again once the server answers: it goes.
  await p.unroute('**/api/v1/org/threads-sweep/ack-older', refuse)
  await row.click()
  const done = rail(p).getByTestId('thread-sweep-older-done')
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
  await expect(scope).toHaveCount(0)
  // Its Undo, the server's answer saying one card could not come back (closed since): the bar says so in plain words.
  const partly = async (route: Route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...((await res.json()) as object), cards: 1, gone: 1 } })
  }
  await p.route('**/api/v1/org/threads-sweep/undo', partly)
  await done.getByTestId('thread-sweep-undo').click()
  const undone = rail(p).getByTestId('thread-sweep-undone')
  await expect(undone.getByTestId('thread-sweep-undone-words')).toHaveText(undoneWords(1, 1)!, { timeout: 30_000 })
  await expect(undone.getByTestId('thread-sweep-undone-words')).toHaveText('Brought back 1 card · 1 had been closed since and stays closed')
  await expect(done).toHaveCount(0)
  await expect(words).toHaveText('2 older cards not marked', { timeout: 30_000 })
  await shot(p, 'light-1440-undo-partly')
  await p.unroute('**/api/v1/org/threads-sweep/undo', partly)
  // His next press on the line takes those words away.
  await rail(p).getByTestId('thread-sweep-older-ack').click()
  await expect(undone).toHaveCount(0)
  await p.getByTestId('thread-sweep-scope').locator('[data-scope="node"]').click()
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
  // Its Undo, the server's answer saying one of the cards it brought back had closed by itself since and was opened again: the bar says so.
  const again = async (route: Route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...((await res.json()) as object), cards: 2, gone: 0, reopened: 1 } })
  }
  await p.route('**/api/v1/org/threads-sweep/undo', again)
  await done.getByTestId('thread-sweep-undo').click()
  await expect(undone.getByTestId('thread-sweep-undone-words')).toHaveText(undoneWords(2, 0, 1)!, { timeout: 30_000 })
  await expect(undone.getByTestId('thread-sweep-undone-words')).toHaveText('Brought back 2 cards, 1 reopened')
  await expect(undone).toHaveAttribute('role', 'status')
  await expect(done).toHaveCount(0)
  await expect(words).toHaveText('2 older cards not marked', { timeout: 30_000 })
  await shot(p, 'light-1440-undo-reopened')
  await p.unroute('**/api/v1/org/threads-sweep/undo', again)
  await rail(p).getByTestId('thread-sweep-older-ack').click()
  await expect(undone).toHaveCount(0)
  await p.getByTestId('thread-sweep-scope').locator('[data-scope="node"]').click()
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
  // An Undo pressed after the server let the batch go (its 15 minutes): the line says so in plain words and the key stays, greyed, so nothing under it moves.
  const gone = (route: Route) => route.fulfill({ status: 410, contentType: 'application/json', body: JSON.stringify({ error: 'Too late to undo: that batch can no longer be taken back.', code: 'undo_gone' }) })
  await p.route('**/api/v1/org/threads-sweep/undo', gone)
  await done.getByTestId('thread-sweep-undo').click()
  await expect(rail(p).getByTestId('thread-sweep-failure')).toHaveText('Too late to undo.', { timeout: 30_000 })
  await expect(done.getByTestId('thread-sweep-undo')).toHaveAttribute('aria-disabled', 'true')
  await expect(done).toContainText(`${ACK_WORD} 2 older cards`)
  // It keeps his focus: never the page.
  await expect(done.getByTestId('thread-sweep-undo')).toBeFocused()
  await shot(p, 'light-1440-undo-too-late')
  await p.unroute('**/api/v1/org/threads-sweep/undo', gone)
})

// ── 10. The list's two other hosts ─────────────────────────────────────────────────────────────────────

type Host = 'pane' | 'only'
const panelSel = () => panelOf(host.sid)
const hostRoot = (where: Host) => (where === 'pane' ? paneSel(host.sid) : `${panelSel()} [data-testid="threads-only-view"]`)
const hostScroller = (where: Host) => (where === 'pane' ? `${panelSel()} .session-threads-body` : `${panelSel()} [data-testid="threads-only-view"]`)

/** The task's panel on Home with its Threads in `where`. */
async function openHost(p: Page, where: Host): Promise<void> {
  await openSessionPanel(p, host.sid, V, ON)
  if (where === 'pane') await showThreadsPane(p, host.sid)
  await expect(p.locator(hostRoot(where))).toBeVisible({ timeout: 30_000 })
  await expect(p.locator(cardSel(H.long, hostRoot(where)))).toBeVisible({ timeout: 30_000 })
}

/** In `where`: the bar stays at the top of the list's scroller, the jump lands each card below it with the page's one ring and no jump mark, and Enter acknowledges. */
async function hostWalk(p: Page, where: Host): Promise<void> {
  const root = hostRoot(where)
  const barIn = p.locator(`${root} [data-testid="thread-list-bar"]`)
  const keyIn = p.locator(`${root} [data-testid="thread-sweep-key"]`)
  const scroller = p.locator(hostScroller(where))
  await expect(keyIn).toHaveText(/^\d+ need you$/, { timeout: 30_000 })
  // The cards still his here (the host before this one acknowledged one of the short ones); the long one makes the list scroll.
  const all = await ackLeft(p, root, [H.long, ...H.p])
  expect(all).toContain(H.long)
  expect(all.length).toBeGreaterThanOrEqual(3)
  // The node's other view in this panel, the card above the chat (TopThread), which a jump asked of
  // every view of the node would step to the jump's thread. Said outright per host, never skipped:
  //  - beside the chat the top draws none of the threads again (SessionActionStrip.tsx topShown: the
  //    list shows them all), so none is there, before and after every jump;
  //  - Threads only keeps it mounted with the chat the list stands in place of, out of sight: it holds the thread it held.
  const top = p.locator(`${panelSel()} [data-testid="top-thread"][data-thread-id]`)
  await expect(top, where === 'pane' ? 'no thread card above the chat while its list is beside it' : 'the card above the chat is kept with the chat the list stands in place of').toHaveCount(where === 'pane' ? 0 : 1)
  const topWas = where === 'pane' ? null : await top.getAttribute('data-thread-id')
  if (where === 'only') expect(topWas, 'the card above the chat names its thread').toBeTruthy()
  const topStill = async () => { if (topWas === null) await expect(top).toHaveCount(0); else await expect(top).toHaveAttribute('data-thread-id', topWas) }
  // The mark a jump asked of every view of the node would leave on a card (thread-focus.ts askThreadFocus): the sweep's jump leaves none.
  const marked = p.locator('.org-thread.is-focused, .org-thread[data-focused="true"]')
  // What the scroller says a header covers of its top (Threads only: the see-through session header).
  const cover = await scroller.evaluate((el) => parseFloat(getComputedStyle(el).scrollPaddingTop) || 0)
  // The session header stands over no more of the view than the view says: its first `cover` px, or none of it where the search field sits between the two (threads-view-search.css).
  if (where === 'only') {
    const head = await p.locator(`${panelSel()} .session-panel-header`).first().boundingBox()
    const view = await scroller.boundingBox()
    expect(head && view, 'Threads only has its header and its view').toBeTruthy()
    expect(head!.y + head!.height, 'the header covers no more of the view than the view says').toBeLessThanOrEqual(view!.y + cover + 1)
  }
  const stuckAt: number[] = []
  const seen = new Set<string>()
  for (let n = 0; n < all.length; n++) {
    const id = await sweepTo(p, all.filter((x) => !seen.has(x)), keyIn)
    seen.add(id)
    await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([id])
    // No other view took the jump: one ring in the whole page, no jump mark on any card, the card above the chat as it was.
    await expect(marked).toHaveCount(0)
    await topStill()
    // Its top is in view, below the bar; the bar is inside the scroller and clear of the panel's header.
    await expect.poll(async () => {
      const b = (await barIn.boundingBox())!
      const c = (await p.locator(cardSel(id, root)).boundingBox())!
      const s = (await scroller.boundingBox())!
      return c.y >= b.y + b.height - 1 && c.y < s.y + s.height && b.y >= s.y - 1
    }, { timeout: 15_000 }).toBe(true)
    const b = (await barIn.boundingBox())!
    const s = (await scroller.boundingBox())!
    expect(b.y, 'the bar is below what a header covers of the view').toBeGreaterThanOrEqual(s.y + cover - 1)
    if (await barIn.getAttribute('data-stuck') !== null) stuckAt.push(Math.round(b.y))
  }
  expect(seen.size).toBe(all.length)
  // Scrolled: the bar stood at one height through every jump that scrolled the list under it.
  expect(stuckAt.length, 'the list scrolled under the bar').toBeGreaterThan(0)
  expect(new Set(stuckAt).size, `the bar stays where it is while the list scrolls (${stuckAt.join(', ')})`).toBe(1)
  // Past the time a thread line's mark would stay: still none anywhere, and the card above the chat as it was.
  await framesDrawn(p, 30)
  await expect(marked).toHaveCount(0)
  await topStill()
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  const pb = (await p.locator(panelSel()).boundingBox())!
  await p.screenshot({ path: `${OUT}/light-1440-host-${where}.png`, clip: { x: Math.max(0, pb.x), y: Math.max(0, pb.y), width: Math.min(1280, pb.width), height: Math.min(900 - Math.max(0, pb.y), pb.height) } })
  // The keys work here as on the Org page: Enter acknowledges the card the sweep is on (a short one: the long one stays for the next host).
  const on = await sweepTo(p, all.filter((x) => x !== H.long), keyIn)
  await readToEnd(p, on, root)
  await settle(p)
  const before = await countOf(p, keyIn)
  await p.keyboard.press('Enter')
  await greyed(p.locator(cardSel(on, root)))
  await expect(keyIn).toHaveText(new RegExp(`^${before - 1} `), { timeout: 30_000 })
}

test('beside the chat (the session\'s Threads pane): the bar stays at the top, the jump lands below it, no other view takes the jump', async ({ page: p }) => {
  await openHost(p, 'pane')
  await hostWalk(p, 'pane')
})

test('Threads only: the bar stays below the header, the jump lands below the bar', async ({ page: p, request }) => {
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_only: true })
  try {
    await openHost(p, 'only')
    await hostWalk(p, 'only')
  } finally {
    await send(request, 'patch', `/api/tasks/${host.task}`, { threads_only: false })
  }
})

test('a waiting place\'s dot never paints over the bar, and the dot at the view\'s top sits below it', async ({ page: p, request }) => {
  // Every list is newest change first, so a card that is new is first of its group, under the group's
  // head: no place a dot can be scrolled under the bar at (the card lands once the head has left the
  // view). A card that comes back into the results by its age stands between two cards: it is made
  // and put aside first, a newer card is made after it, and it is taken off the snooze from another
  // screen. Its place, after the newer card, has cards he sees below it, so it waits at its dot
  // (useFeedHold.ts R1). Cards in a group under the results (ones he acknowledged, in Done) give the
  // list the room to scroll that place up to the bar.
  // As the node does (nodeOpens): opened with no session it is his own request, read from the start, and never one of the results.
  const open = (title: string, words: string) => nodeOpens(request, lead2.task, { title: `${title} ${STAMP}`, text: words, reply: words })
  const slug = (await open('Slug traps', 'The slug traps are set along the lettuce row, six of them.')).thread.id
  await send(request, 'patch', `/api/v1/tasks/${lead2.task}/threads/${slug}`, { snooze: new Date(Date.now() + 3 * 86_400_000).toISOString() })
  const newer = (await open('Bean poles', 'The bean poles are up along the south bed, twelve of them, tied at the top.')).thread.id
  const belows: string[] = []
  for (const job of ['Compost turned', 'Leaves raked', 'Hose coiled', 'Seed trays washed', 'Cloches stacked']) {
    const id = (await nodeOpens(request, lead2.task, { title: `${job} ${STAMP}`, text: `${job}.`, reply: `${job}, and put away.` })).thread.id
    await send(request, 'patch', `/api/v1/tasks/${lead2.task}/threads/${id}`, { close: 'acked' })
    belows.push(id)
  }
  const below = belows[0]!
  await openSecond(p)
  // A short window, and the groups under the results open: the list has the room to scroll a place near its end up to the bar.
  await p.setViewportSize({ width: V.width, height: 460 })
  for (const g of ['working', 'waiting', 'done']) {
    const group = rail(p).locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
    if (!(await group.count())) continue
    if ((await group.getAttribute('data-open')) !== 'true') await group.getByTestId('org-thread-group-head').click()
    await expect(group).toHaveAttribute('data-open', 'true')
  }
  await expect(rail(p).locator(`[data-testid="org-thread-group"][data-group="done"] [data-thread-id="${below}"]`).first()).toBeVisible({ timeout: 30_000 })
  const body = p.locator(`${RAIL} .org-rail-body`)
  // He reads at the end of the newest card of the results: the card that comes back goes after it, in view.
  const last = rail(p).locator(`[data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"][data-thread-id="${newer}"]:not([data-copy])`)
  await expect(last).toBeVisible({ timeout: 30_000 })
  // Its end, where the card coming back goes, in the middle of what he sees below the bar (a card is taller
  // than this short view: centring the card would put its end, the place, below the view, R4).
  await last.evaluate((el) => {
    const box = el.closest('.org-rail-body')!
    const top = Math.max(box.getBoundingClientRect().top, box.parentElement!.querySelector('[data-testid="thread-list-bar"]')?.getBoundingClientRect().bottom ?? 0)
    box.scrollTop += el.getBoundingClientRect().bottom - (top + box.getBoundingClientRect().bottom) / 2
  })
  await framesDrawn(p, 6)
  // The pointer on the part of the card he sees, just above its end: its top stands under the bar.
  await last.hover({ position: { x: 30, y: Math.round((await last.boundingBox())!.height - 30) } })
  await send(request, 'patch', `/api/v1/tasks/${lead2.task}/threads/${slug}`, { snooze: '' })
  const place = p.locator(`${RAIL} .thread-feed-dot:not(.is-top)`)
  await expect(place.first()).toBeVisible({ timeout: 30_000 })
  // At its place: in the gap after the newer card, a card of the results below it, and the card itself not drawn.
  const at = await place.first().evaluate((dot, id) => {
    const r = dot.getBoundingClientRect()
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"][data-group="needs"] [data-testid="org-thread"]:not([data-copy])')]
    const k = cards.findIndex((c) => c.dataset.threadId === id)
    return { mid: (r.top + r.bottom) / 2, aboveEnd: cards[k]?.getBoundingClientRect().bottom ?? NaN, belowTop: cards[k + 1]?.getBoundingClientRect().top ?? NaN }
  }, newer)
  expect(at.mid).toBeGreaterThanOrEqual(at.aboveEnd - 1.5)
  expect(at.mid).toBeLessThanOrEqual(at.belowTop + 1.5)
  expect(await rail(p).locator(`[data-testid="org-thread"][data-thread-id="${slug}"]:not([data-copy])`).count()).toBe(0)
  // Where each dot stands against the bar: what is drawn at the points they share, and whether it is clear of the bar.
  const dotsNow = () => p.evaluate((root) => {
    const br = document.querySelector(`${root} [data-testid="thread-list-bar"]`)!.getBoundingClientRect()
    return Array.from(document.querySelectorAll<HTMLElement>(`${root} .thread-feed-dot`)).filter((dot) => getComputedStyle(dot).visibility !== 'hidden').map((dot) => {
      const r = dot.getBoundingClientRect()
      const top = Math.max(r.top, br.top), bottom = Math.min(r.bottom, br.bottom)
      const shared = bottom - top > 1
      const under = shared ? document.elementFromPoint(r.left + r.width / 2, (top + bottom) / 2) : null
      const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { top: dot.classList.contains('is-top'), shared, barOnTop: !shared || !!under?.closest('[data-testid="thread-list-bar"]'), below: r.top >= br.bottom - 1, own: !!mid?.closest('.thread-feed-dot') }
    })
  }, RAIL)
  // The list scrolled by hand until the place is as near under the bar's bottom edge as a waiting place gets
  // (the card lands once the row above its place has left the view, useFeedHold.ts landingAt): the upper
  // part of the dot's box is under the bar.
  const d = (await place.first().boundingBox())!
  const b = (await bar(p).boundingBox())!
  await body.evaluate((el, by) => { el.scrollTop += by }, d.y + d.height / 2 - (b.y + b.height) - 7)
  await framesDrawn(p, 8)
  await expect(bar(p)).toHaveAttribute('data-stuck', '')
  const under = await dotsNow()
  expect(under.some((o) => !o.top && o.shared), `a waiting place's dot stands partly under the bar (${JSON.stringify(under)})`).toBe(true)
  for (const o of under) expect(o.barOnTop, 'the bar is drawn over a dot scrolled under it').toBe(true)
  await shot(p, 'light-1440-dot-under-bar')
  // Scrolled a little more, the place is above the view: the card lands there, and the dot that says so stands at the view's top edge, below the bar and clear of it.
  await body.evaluate((el) => { el.scrollTop += 16 })
  const topDot = p.locator(`${RAIL} .thread-feed-dot.is-top`)
  await expect(topDot).toBeVisible({ timeout: 30_000 })
  await framesDrawn(p, 8)
  const after = (await dotsNow()).filter((o) => o.top)
  expect(after).toHaveLength(1)
  expect(after[0]!.below, 'the dot at the view\'s top edge is below the bar').toBe(true)
  expect(after[0]!.own, 'nothing is drawn over the dot at the view\'s top edge').toBe(true)
  await shot(p, 'light-1440-top-dot-below-bar')
})
