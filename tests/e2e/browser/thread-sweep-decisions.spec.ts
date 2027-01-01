/**
 * The Threads sweep on the cards that wait on his decision, and where the focus is after a press
 * (experiment threads_sweep; web/src/components/org/useThreadSweep.ts, ThreadSweepBar.tsx). Invented
 * garden data.
 *
 *  1. beside a chat (a task's Threads pane, where a walk of the deployed build showed Enter doing
 *     nothing in WebKit, the ring and the hint on screen): Enter acknowledges the card the sweep is
 *     on, from the first landing to the ones after an option was clicked on a decision card. The
 *     walk: acknowledge a card, read a long one to its end and acknowledge it, go round with the
 *     count key, focus a decision by hand, click an option, then the count key and Enter. Frames
 *     come slowly there in that engine, so the card was drawn late and its keys came on later still:
 *     each press waits until the card says its keys act (`settle`), never for a time by the clock;
 *  2. on a lead's Threads on the Org page: a decision with nothing unseen is in the bar's one count with
 *     the results ("4 need you"), and a press goes to the next card of either kind, in list order, going
 *     round; on a decision the card's foot says which numbers choose, and the card says when its keys act
 *     ("arming", then "armed"); Enter does nothing there; a number picks that
 *     option, the card greys and reads his choice, the count falls by one and the sweep goes
 *     on to the next card that needs him; with the last one answered the bar says "All seen";
 *  3. the count key and a decision under the sweep's focus, at 1280 light and 390 dark, for the
 *     look review (SWEEP_OUT);
 *  5. decisions that came with an answer he has not read (the server serves each thread's status):
 *     each is in the count once, from the moment the list opens, and the count is the Threads tab's
 *     number; at 1440, 390 and 359;
 *  4. the focus after the bar's own line leaves: after Undo of "Acknowledged n older cards" it is on
 *     the older line's "Acknowledge all before" key; after an Undo that brought nothing back, and
 *     after the Dismiss of the line that says so, it is on the count key.
 *  6. a decision on a card with an update of another Request he has not read (2026-12-25): his pick reads what stood
 *     over it in its own Request (2026-12-29) and nothing of the other, so the card's head still says "Needs you",
 *     the count keeps the card, at his press and after a reload, the count key stops at it, and the update's
 *     Acknowledge takes it out.
 * A page of its own per scenario; 3 and 4 run in order on one lead's cards.
 * Condition waits only, but for the sweep's own settle time (`settle`: the time, then on while the
 * card says its keys are arming). Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, cardSel, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { DOT, asked, bar, belowBar, card, cardBase, cardBefore, greyed, holdSweepMoment, key, keysSay, numbered, openSessionPanel, rail, railShot, readToEnd, ringed, said, settle, showThreadsPane, sweepTo, swept, threadsOf } from './thread-sweep-helpers'
import { ACK_WORD } from '../../../web/src/components/org/stay-words'
import { READ_FIRST } from '../../../web/src/components/org/thread-sweep-page-model'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.SWEEP_OUT ?? 'test-results/thread-sweep-decisions'
const V: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID]
/** What the server itself reads here: a reply card's reads, and the sweep's routes. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')

/** The task whose Threads are beside its chat (1): four short results and a long one, two decisions with nothing unseen. */
const H = { short: [1, 2, 3, 4].map((n) => `th-${hx(0xc7a0 + n)}`), long: `th-${hx(0xc7e1)}`, need: [1, 2].map((n) => `th-${hx(0xc7d0 + n)}`) }
const ROWS = ['Carrot row', 'Leek row', 'Onion row', 'Beet row']
const LONG = ['**The bed plan for the season.**', '', ...Array.from({ length: 46 }, (_, i) => `Row ${i + 1}: sown in the second week, thinned once, watered every other evening; the netting stays on until the first true leaves.\n`), 'The last line of the plan: the paths stay clear.'].join('\n')
const SALAD = [
  { id: 'o-rocket', label: 'Rocket, sown now', detail: 'Ready in four weeks', recommended: true },
  { id: 'o-lettuce', label: 'Lettuce, sown under glass', detail: 'Ready in seven weeks' },
]
/** The first lead (3, 4): one result, one decision with nothing unseen, two cards from before the switch. */
const PROJECT = `Garden rows ${STAMP}`
const A = { keep: `th-${hx(0xa7a1)}`, need: `th-${hx(0xa7d1)}`, old: [1, 2].map((n) => `th-${hx(0xa600 + n)}`) }
/** The second lead (2): one result never acknowledged until its end, three decisions with nothing unseen, three options each. */
const PROJECT2 = `Garden trees ${STAMP}`
const B = { keep: `th-${hx(0xb7c1)}`, need: [1, 2, 3].map((n) => `th-${hx(0xb7d0 + n)}`) }
const TREES = ['Plum tree', 'Pear tree', 'Quince tree']
/** The task with a chat (1) stands in a project of its own: a lead's list draws the decisions of the tasks below it too. */
const PROJECT3 = `Garden beds ${STAMP}`
const STAKES = [
  { id: 'o-one', label: 'One stake, upright', detail: 'Enough in a sheltered corner', recommended: true },
  { id: 'o-two', label: 'Two stakes and a crossbar', detail: 'For the windy side' },
  { id: 'o-none', label: 'No stake this year', detail: 'The tree is short enough' },
]

/** The third lead (5): two decisions, each with an answer he has not read, and one result. */
const PROJECT4 = `Garden vines ${STAMP}`
const C = { keep: `th-${hx(0xc9c1)}`, need: [1, 2].map((n) => `th-${hx(0xc9d0 + n)}`) }
const VINES = ['Grape vine', 'Hop vine']
/** The fifth lead (6): a decision under an update of its own Request, an update of another Request of the same card, none of them read, and one result. */
const PROJECT5 = `Garden frames ${STAMP}`
const D = { keep: `th-${hx(0xd9c1)}`, need: `th-${hx(0xd9d1)}` }
const FRAME_NEWS = 'The cold frame lid is mended and shuts flat.'
const FRAME_STANDS = 'The frame stands level on its bricks.'

const made: string[] = []
const lead = { task: '' }
const lead2 = { task: '' }
const lead3 = { task: '' }
const lead4 = { task: '' }
const host = { task: '', sid: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const base = (id: string, title: string, state: string, minAgo: number) => cardBase(STAMP, id, title, state, minAgo)
/** A result with one answer he has not read. */
const plain = (id: string, title: string, minAgo: number) => ({ ...base(id, title, 'answered', minAgo), messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 3, 'Is the row sown?', { text: `Yes: the ${title.toLowerCase()} is sown and netted.`, minAgo }),
] })
/** A card that waits on his decision with nothing on it he has not seen: counted for its decision. */
const decision = (id: string, title: string, minAgo: number, ask: string, options: typeof SALAD) => ({ ...base(id, title, 'needs', minAgo), reply: `${title}: ${ask}`, replyAt: new Date(Date.now() - (minAgo + 2) * 60_000).toISOString(), options, messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 6, `Plan the ${title.toLowerCase()}.`),
] })
/** A decision that came with an answer he has not read: one card, counted once. */
const decisionUnread = (id: string, title: string, minAgo: number, ask: string, options: typeof SALAD) => ({ ...decision(id, title, minAgo, ask, options), messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 6, `Plan the ${title.toLowerCase()}.`, { text: `The ${title.toLowerCase()} can go on either wall; the choice is yours.`, minAgo: minAgo + 3 }),
] })
const fileOf = (task: string) => `${home}/org/threads/${task}.json`

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  const task = async (body: Record<string, unknown>) => { const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { source: 'local', ...body })).task.id; made.push(id); return id }
  const leadOf = async (project: string) => { const id = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id; made.push(id); return id }
  // Every card is seeded once, before the server first reads its node: a file is never rewritten under it.
  await task({ title: `Row work ${STAMP}`, project: PROJECT })
  lead.task = await leadOf(PROJECT)
  fs.writeFileSync(fileOf(lead.task), JSON.stringify({ version: 1, taskId: lead.task, threads: [
    decision(A.need, 'Salad bed', 30, 'rocket or lettuce?', SALAD),
    plain(A.keep, 'Carrot row', 20),
    ...A.old.map((id, i) => cardBefore(STAMP, id, i ? 'The old cold frame' : 'The old water trough')),
  ] }))
  await task({ title: `Tree work ${STAMP}`, project: PROJECT2 })
  lead2.task = await leadOf(PROJECT2)
  fs.writeFileSync(fileOf(lead2.task), JSON.stringify({ version: 1, taskId: lead2.task, threads: [
    ...B.need.map((id, i) => decision(id, TREES[i]!, 30 - i, 'how is it staked?', STAKES)),
    plain(B.keep, 'Tool shed inventory', 25),
  ] }))
  await task({ title: `Vine work ${STAMP}`, project: PROJECT4 })
  lead3.task = await leadOf(PROJECT4)
  fs.writeFileSync(fileOf(lead3.task), JSON.stringify({ version: 1, taskId: lead3.task, threads: [
    ...C.need.map((id, i) => decisionUnread(id, VINES[i]!, 30 - i, 'which wall?', STAKES)),
    plain(C.keep, 'Trellis wire', 25),
  ] }))
  await task({ title: `Frame work ${STAMP}`, project: PROJECT5 })
  lead4.task = await leadOf(PROJECT5)
  const min = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  fs.writeFileSync(fileOf(lead4.task), JSON.stringify({ version: 1, taskId: lead4.task, threads: [
    { ...base(D.need, 'Cold frame lid', 'needs', 10), needsAt: min(10), ask: 'How is the frame held open?', askId: 'ask-frame', options: STAKES, messages: [
      { ...asked(`tm-${hx(0xd9e3)}`, 45, 'Is the lid mended?'), req: 1, round: 'A', asks: 'Is the lid mended?', replies: [
        { name: 'A1', n: 1, id: `rp-${hx(0xd9e1)}`, at: min(30), filedAt: min(30), kind: 'update', from: 'summary', text: FRAME_NEWS },
      ] },
      { ...asked(`tm-${D.need.slice(3)}`, 40, 'See to the cold frame.'), req: 2, round: 'A', asks: 'Set up the cold frame', replies: [
        { name: 'A1', n: 1, id: `rp-${hx(0xd9e4)}`, at: min(20), filedAt: min(20), kind: 'update', from: 'summary', text: FRAME_STANDS },
        { name: 'A2', n: 2, id: `rp-${hx(0xd9e2)}`, at: min(10), filedAt: min(10), kind: 'ask', from: 'ask', text: 'How is the frame held open?', ask: 'How is the frame held open?', askId: 'ask-frame', options: STAKES.map((o) => o.label) },
      ] },
    ] },
    plain(D.keep, 'Frame hinges', 25),
  ] }))
  // The task with a chat: its Threads kept, a session for its panel.
  host.task = await task({ title: `Sow the rows ${STAMP}`, project: PROJECT3 })
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_on: true })
  fs.writeFileSync(fileOf(host.task), JSON.stringify({ version: 1, taskId: host.task, threads: [
    decision(H.need[0]!, 'Herb pots', 30, 'rocket or lettuce between them?', SALAD), decision(H.need[1]!, 'Cold frame', 28, 'rocket or lettuce under it?', SALAD),
    ...H.short.map((id, i) => plain(id, ROWS[i]!, 20 - i)),
    { ...base(H.long, 'Bed plan', 'answered', 6), messages: [asked(`tm-${H.long.slice(3)}`, 8, 'Write me the bed plan for the season.', { text: LONG, minAgo: 6 })] },
  ] }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).some((t) => t.id === A.keep), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, lead2.task)).some((t) => t.id === B.keep), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, host.task)).some((t) => t.id === H.long), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, lead3.task)).some((t) => t.id === C.keep), { timeout: 30_000 }).toBe(true)
  await expect.poll(async () => (await threadsOf(request, lead4.task)).some((t) => t.id === D.keep), { timeout: 30_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: host.task })
  await expect.poll(async () => (host.sid = ((await (await request.get(`/api/tasks/${host.task}`)).json()) as { task?: { session_id?: string } }).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** A lead's Threads on the Org page, the sweep on. */
async function open(p: Page, project: string, first: string): Promise<void> {
  await preparePage(p, V, ON)
  await openLead(p, project, first)
  await expect(rail(p).getByTestId('thread-sweep')).toBeVisible({ timeout: 30_000 })
}
const options = (p: Page, id: string) => card(p, id).locator('[data-testid="org-answer-option"]')
/** The label of the option an option key of a card stands for (its `data-value` is the option's id). */
const labelOf = (among: ReadonlyArray<{ id: string; label: string }>, value: string | null) => among.find((o) => o.id === value)!.label
/** One press of the count key: the card it goes to, another than the one the sweep was on. */
async function pressKey(p: Page, k = key(p)): Promise<string> {
  const was = await swept(p)
  await k.click()
  await expect.poll(async () => { const on = await swept(p); return on !== null && on !== was }, { timeout: 30_000 }).toBe(true)
  return (await swept(p))!
}
const focused = (p: Page) => p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.testid ?? document.activeElement?.tagName.toLowerCase() ?? null)
/** His choice on a decision, as the server has it: the option's own words on the thread. */
const choseOn = async (request: APIRequestContext, task: string, id: string, label: string) => (await threadsOf(request, task)).find((t) => t.id === id)?.messages.some((x) => x.text === label) ?? false

test('beside a chat: Enter acknowledges the next card after an option was clicked on a decision card', async ({ page: p, request }) => {
  await openSessionPanel(p, host.sid, V, ON)
  const pane = await showThreadsPane(p, host.sid)
  const inPane = (testId: string) => p.locator(`${pane} [data-testid="${testId}"]`)
  const paneCard = (id: string) => p.locator(cardSel(id, pane))
  const paneOptions = (id: string) => paneCard(id).locator('[data-testid="org-answer-option"]')
  const countKey = inPane('thread-sweep-key')
  await expect(paneCard(H.long)).toBeVisible({ timeout: 30_000 })
  // Five results and two decisions.
  await expect(countKey).toHaveText('7 need you', { timeout: 30_000 })
  // Enter acknowledges a short card, and the sweep moves on.
  const first = await sweepTo(p, H.short, countKey)
  await settle(p)
  await p.keyboard.press('Enter')
  await greyed(paneCard(first))
  await expect(countKey).toHaveText('6 need you')
  // The long card: Space to its end, then Enter.
  await sweepTo(p, [H.long], countKey)
  await settle(p)
  await p.keyboard.press('Enter')
  await expect(inPane('thread-sweep-note')).toHaveText(`${READ_FIRST}${DOT}Space scrolls`)
  await readToEnd(p, H.long, pane)
  await settle(p)
  await p.keyboard.press('Enter')
  await greyed(paneCard(H.long))
  await expect(countKey).toHaveText('5 need you')
  // Round the five that are left with the count key, read or decide alike.
  const round = new Set<string>()
  for (let i = 0; i < 5; i++) round.add(await pressKey(p, countKey))
  expect(round, 'five presses, the five cards that are left').toEqual(new Set([...H.short.filter((id) => id !== first), ...H.need]))
  // On a result, then a decision's frame focused by hand: no key of the sweep acts there.
  await sweepTo(p, H.short, countKey)
  await paneCard(H.need[0]!).scrollIntoViewIfNeeded()
  await paneCard(H.need[0]!).focus()
  await p.keyboard.press('2')
  await settle(p)
  expect((await threadsOf(request, host.task)).find((t) => t.id === H.need[0])).toMatchObject({ state: 'needs' })
  // A CLICK on an option of the other decision: his choice, by the pointer.
  await expect(paneOptions(H.need[1]!)).toHaveCount(2, { timeout: 90_000 })
  const second = labelOf(SALAD, await paneOptions(H.need[1]!).nth(1).getAttribute('data-value'))
  await paneOptions(H.need[1]!).nth(1).scrollIntoViewIfNeeded()
  await paneOptions(H.need[1]!).nth(1).click()
  await expect.poll(() => choseOn(request, host.task, H.need[1]!, second), { timeout: 30_000 }).toBe(true)
  await greyed(paneCard(H.need[1]!))
  await expect(countKey).toHaveText('4 need you', { timeout: 30_000 })
  // The count key to a result, then Enter: the card the sweep landed on is acknowledged, as before the click.
  for (const left of [3, 2]) {
    const on = await sweepTo(p, H.short, countKey)
    await expect(paneCard(on).getByTestId('thread-sweep-keys').first()).toBeVisible()
    await settle(p)
    await p.keyboard.press('Enter')
    await greyed(paneCard(on))
    await expect(countKey).toHaveText(`${left} need you`)
  }
})

test('the count key goes through results and decisions in list order: a number picks on a decision, and the sweep goes on to the next', async ({ page: p, request }) => {
  await open(p, PROJECT2, B.keep)
  const acks: string[] = []
  p.on('request', (r) => { if (r.method() === 'PATCH' && /\/threads\/th-[0-9a-f]+$/.test(new URL(r.url()).pathname) && /"ack_|"close"/.test(r.postData() ?? '')) acks.push(r.url()) })
  // One card to acknowledge, three decisions with nothing unseen: one count of the four.
  await expect(key(p)).toHaveText('4 need you')
  expect(await key(p).evaluate((el) => el.tagName)).toBe('BUTTON')
  for (const id of B.need) await expect(options(p, id)).toHaveCount(3, { timeout: 90_000 })
  // Each press goes to the next card that needs him, in list order: as the cards are drawn top to bottom.
  const round: string[] = []
  for (let i = 0; i < 4; i++) round.push(await pressKey(p))
  const drawn = await p.evaluate((ids) => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid="org-thread"]:not([data-copy])')).map((el) => el.dataset.threadId!).filter((id) => ids.includes(id)), [B.keep, ...B.need])
  expect(drawn, 'the four cards are drawn').toHaveLength(4)
  expect(round).toEqual(drawn)
  // The fifth is round at the first. The card says when its keys act: not yet as the sweep lands (the press and the read in one turn of the page), then armed.
  expect(await key(p).evaluate((k: HTMLElement) => { k.click(); return document.activeElement?.getAttribute('data-sweep-keys') ?? null }), 'as the sweep lands').toBe('arming')
  await expect.poll(() => keysSay(p), { timeout: 30_000 }).toBe('armed')
  expect(await swept(p), 'the fifth press is round at the first').toBe(round[0])
  // On to the first decision: the ring, below the bar, the foot's line.
  const needs = round.filter((id) => B.need.includes(id))
  const first = needs[0]!
  await sweepTo(p, [first])
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([first])
  await belowBar(p, first)
  await expect(key(p)).not.toBeFocused()
  // The card has no Acknowledge: its foot says which numbers choose, and its options carry them.
  await expect(card(p, first).getByTestId('thread-sweep-pick')).toBeVisible()
  await expect(card(p, first).getByTestId('thread-sweep-pick')).toHaveText('1 to 3 Choose')
  await expect(card(p, first).getByTestId('thread-sweep-keys')).toBeHidden()
  expect(await numbered(card(p, first))).toEqual([true, true, true])
  // Enter has nothing to press on a card with no Acknowledge: nothing is written, the sweep stays.
  await settle(p)
  await p.keyboard.press('Enter')
  await settle(p)
  expect(await swept(p)).toBe(first)
  await expect(card(p, first)).not.toHaveAttribute('data-ack-stay', '')
  expect(acks, 'Enter wrote no Acknowledge').toEqual([])
  expect((await threadsOf(request, lead2.task)).find((t) => t.id === first)).toMatchObject({ state: 'needs' })
  // "2" picks the second option drawn: the server has his choice, the card greys in place and reads it.
  const second = labelOf(STAKES, await options(p, first).nth(1).getAttribute('data-value'))
  await p.keyboard.press('2')
  await expect.poll(() => choseOn(request, lead2.task, first, second), { timeout: 30_000 }).toBe(true)
  await greyed(card(p, first))
  await expect(card(p, first).getByText(`Chose ${second}`).first()).toBeVisible({ timeout: 30_000 })
  // The count falls by one, and the sweep is on the next card that needs him: the next decision.
  await expect(key(p)).toHaveText('3 need you', { timeout: 30_000 })
  await expect.poll(() => swept(p), { timeout: 30_000 }).toBe(needs[1])
  await expect.poll(() => ringed(p), { timeout: 5_000 }).toEqual([needs[1]])
  await belowBar(p, needs[1]!)
  // The same on the next: "1" picks its first option, and the sweep goes on to the last one.
  const firstOption = labelOf(STAKES, await options(p, needs[1]!).nth(0).getAttribute('data-value'))
  await settle(p)
  await p.keyboard.press('1')
  await expect.poll(() => choseOn(request, lead2.task, needs[1]!, firstOption), { timeout: 30_000 }).toBe(true)
  await expect(key(p)).toHaveText('2 need you', { timeout: 30_000 })
  await expect.poll(() => swept(p), { timeout: 30_000 }).toBe(needs[2])
  // Escape hands the focus to the bar's key.
  await p.keyboard.press('Escape')
  await expect(key(p)).toBeFocused()
  expect(await swept(p)).toBeNull()
  // Round to the one result; acknowledged, the count is the last decision's and the sweep goes on to it.
  await key(p).click()
  await expect.poll(() => swept(p), { timeout: 30_000 }).toBe(B.keep)
  await settle(p)
  await p.keyboard.press('Enter')
  await greyed(card(p, B.keep))
  await expect(key(p)).toHaveText('1 needs you', { timeout: 30_000 })
  await expect(said(p)).toHaveCount(0)
  await expect.poll(() => swept(p), { timeout: 30_000 }).toBe(needs[2])
  // Its third option by "3": none needs him, and the words stand in the key's place.
  const third = labelOf(STAKES, await options(p, needs[2]!).nth(2).getAttribute('data-value'))
  await settle(p)
  await p.keyboard.press('3')
  await expect.poll(() => choseOn(request, lead2.task, needs[2]!, third), { timeout: 30_000 }).toBe(true)
  await greyed(card(p, needs[2]!))
  await expect(said(p)).toHaveText('All seen', { timeout: 30_000 })
  await expect(key(p)).toHaveCount(0)
})

test('at 1280 light and 390 dark: the count key and a decision under the sweep\'s focus fit and read', async ({ page: p }) => {
  for (const v of [{ width: 1280, height: 900, theme: 'light' }, { width: 390, height: 844, theme: 'dark' }] as const) {
    // The page opens wide (its sidebar leads to the node), then takes the size under test.
    await preparePage(p, { width: V.width, height: V.height, theme: v.theme }, ON)
    await openLead(p, PROJECT, A.need)
    await p.setViewportSize({ width: v.width, height: v.height })
    await framesDrawn(p, 10)
    // One result, one decision, two cards from before the switch.
    await expect(key(p)).toHaveText('4 need you')
    const fits = async (l: Locator, what: string) => { const b = (await l.boundingBox())!; expect(b.x, `${what}: left edge`).toBeGreaterThanOrEqual(0); expect(b.x + b.width, `${what}: right edge`).toBeLessThanOrEqual(v.width) }
    await fits(key(p), 'the count key')
    await railShot(p, OUT, `${v.theme}-${v.width}-count-key`)
    await expect(options(p, A.need)).toHaveCount(2, { timeout: 90_000 })
    await sweepTo(p, [A.need])
    await belowBar(p, A.need)
    const hint = card(p, A.need).getByTestId('thread-sweep-pick')
    await expect(hint).toBeVisible()
    await expect(hint).toHaveText('1 to 2 Choose')
    await fits(card(p, A.need), 'the focused decision')
    await fits(hint, 'its foot\'s line')
    expect(await numbered(card(p, A.need))).toEqual([true, true])
    // The picture is of the card once its keys act: until then its foot's line is fainter.
    await settle(p)
    expect(await keysSay(p)).toBe('armed')
    await railShot(p, OUT, `${v.theme}-${v.width}-decision-focused`)
    // Where the list's view is shorter than the card (390 px), his own scroll brings the foot's line into it, below the bar.
    const footInView = async () => { const h = (await hint.boundingBox())!; const b = (await bar(p).boundingBox())!; const r = (await rail(p).boundingBox())!; return h.y >= b.y + b.height && h.y + h.height <= Math.min(r.y + r.height, v.height) }
    const view = (await rail(p).boundingBox())!
    // The wheel over the list's own margin, left of the cards. Over the card the pointer comes to rest on
    // its reply field as the card moves, and there (headless Chromium, 390 px) the wheel moved nothing.
    await p.mouse.move(view.x + 4, Math.min(view.y + view.height, v.height) - 20)
    for (let n = 0; n < 60 && !(await footInView()); n++) { await p.mouse.wheel(0, 40); await framesDrawn(p, 2) }
    expect(await footInView(), 'the foot\'s line is in view below the bar').toBe(true)
    expect(await swept(p), 'the sweep stays on the card while he scrolls').toBe(A.need)
    await railShot(p, OUT, `${v.theme}-${v.width}-decision-focused-foot`)
  }
})

test('decisions that came with an unread answer are in the count once, from the start', async ({ page: p, request }) => {
  // The server serves each thread's status (threads_conversation_status): the count reads it.
  const release = await holdServerFlags(request, home, { threads_conversation_status: true })
  try {
    const served = async () => ((await (await request.get(`/api/v1/tasks/${lead3.task}/threads`)).json()) as { threads?: Array<{ id: string; status5?: { thread: string } }> }).threads ?? []
    await expect.poll(async () => (await served()).filter((t) => C.need.includes(t.id)).map((t) => t.status5?.thread), { timeout: 30_000 }).toEqual(['decide', 'decide'])
    const heights: Record<string, number> = {}
    for (const v of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 359, height: 640 }] as const) {
      await preparePage(p, { ...V, theme: 'light' }, ON)
      await openLead(p, PROJECT4, C.keep)
      await p.setViewportSize(v)
      await framesDrawn(p, 10)
      // The list at its top, as a phone that opened it has it: taking the window from wide to a phone
      // takes the search field's row away above the list, and the list moves by that row's height.
      const view = (await rail(p).boundingBox())!
      await p.mouse.move(view.x + 4, view.y + view.height / 2)
      await p.mouse.wheel(0, -400)
      await expect.poll(() => bar(p).evaluate((row) => (row.closest('.org-rail-body') as HTMLElement).scrollTop), { timeout: 10_000 }).toBe(0)
      await framesDrawn(p, 6)
      // One number with nothing acknowledged yet, each card in it once: two decisions, each with an unread answer, and one result.
      await expect(key(p)).toHaveText('3 need you', { timeout: 30_000 })
      // It is the Threads tab's number.
      await expect(p.locator('.org-top-count').first()).toHaveText('3')
      // The count key is the first thing the bar says.
      expect(await bar(p).evaluate((row) => row.querySelector('button')?.getAttribute('data-testid')), 'the first key of the row').toBe('thread-sweep-key')
      const k = (await key(p).boundingBox())!
      // On screen for real: a press at its middle meets the key itself, nothing drawn over it.
      expect(await key(p).evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }), `at ${v.width}: the count key can be pressed`).toBe(true)
      expect(k.x, 'inside the window').toBeGreaterThanOrEqual(0)
      expect(k.x + k.width, 'inside the window').toBeLessThanOrEqual(v.width)
      heights[`${v.width}`] = Math.round((await bar(p).boundingBox())!.height)
      await railShot(p, OUT, `unread-decisions-${v.width}`)
      const b = (await bar(p).boundingBox())!
      await p.screenshot({ path: `${OUT}/unread-decisions-${v.width}-bar.png`, clip: { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(b.width + 16, v.width), height: b.height + 16 } })
    }
    fs.writeFileSync(`${OUT}/unread-decisions-bar-heights.json`, JSON.stringify(heights))
    // His presses reach each of the three once.
    const round = [await pressKey(p), await pressKey(p), await pressKey(p)]
    expect(new Set(round), 'three presses, three cards').toEqual(new Set([C.keep, ...C.need]))
  } finally {
    await release(request)
  }
})

test('the focus after a line of the bar leaves: the older line\'s key after Undo, the count key when nothing came back', async ({ page: p }) => {
  await open(p, PROJECT, A.keep)
  const older = rail(p).getByTestId('thread-sweep-older-ack')
  const done = rail(p).getByTestId('thread-sweep-older-done')
  await expect(rail(p).getByTestId('thread-sweep-older-words')).toHaveText('2 older cards not marked')
  const acknowledge = async () => {
    await older.click()
    await p.getByTestId('thread-sweep-scope').locator('[data-scope="node"]').click()
    await expect(done).toContainText(`${ACK_WORD} 2 older cards`, { timeout: 30_000 })
    await expect(done).toBeFocused()
  }
  // Undo by the keyboard: the key leaves with its line, and the focus is on the key that is there now for the same cards
  // (sweep-keys: every Enter of this scenario is the focused button's own press, never a swept card's).
  await acknowledge()
  await done.getByTestId('thread-sweep-undo').focus()
  await p.keyboard.press('Enter')
  await expect(rail(p).getByTestId('thread-sweep-older-words')).toHaveText('2 older cards not marked', { timeout: 30_000 })
  await expect(done).toHaveCount(0)
  await expect.poll(() => focused(p), { timeout: 10_000 }).toBe('thread-sweep-older-ack')
  await expect(older).toBeFocused()
  // By the pointer too.
  await acknowledge()
  await done.getByTestId('thread-sweep-undo').click()
  await expect(done).toHaveCount(0)
  await expect.poll(() => focused(p), { timeout: 10_000 }).toBe('thread-sweep-older-ack')
  // An Undo that brought nothing back (the cards were closed since): no older line comes, so the count key takes it.
  await acknowledge()
  const nothing = (route: Route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cards: 0, answers: 0, gone: 2 }) })
  await p.route('**/api/v1/org/threads-sweep/undo', nothing)
  await done.getByTestId('thread-sweep-undo').focus()
  await p.keyboard.press('Enter')
  await expect(rail(p).getByTestId('thread-sweep-undone-words')).toHaveText('Nothing to bring back: 2 cards had been closed since')
  await p.unroute('**/api/v1/org/threads-sweep/undo', nothing)
  await expect(done).toHaveCount(0)
  await expect(key(p)).toBeVisible()
  await expect.poll(() => focused(p), { timeout: 10_000 }).toBe('thread-sweep-key')
  // The Dismiss of the line that says so: the same rule.
  await rail(p).getByTestId('thread-sweep-undone-close').focus()
  await p.keyboard.press('Enter')
  await expect(rail(p).getByTestId('thread-sweep-undone')).toHaveCount(0)
  await expect.poll(() => focused(p), { timeout: 10_000 }).toBe('thread-sweep-key')
  await framesDrawn(p, 4)
})

test('his pick reads the update over it in its Request, and one he has not read in another Request keeps the card in the count, at his press and after a reload, until he acknowledges it', async ({ page: p, request }) => {
  // As in daily use: each stored reply is a message of its own on the card (threads_request_response), so the update has its own Acknowledge.
  const STATUS = ['threads_conversation_status', 'threads_requests', 'threads_card_boxes', 'threads_choice_reads_box', 'threads_holding_ack', 'threads_keys_below', 'threads_request_response', 'threads_reply_said', 'threads_leave_at_once']
  const release = await holdServerFlags(request, home, Object.fromEntries(STATUS.map((f) => [f, true])))
  try {
    const status5 = async () => ((await (await request.get(`/api/v1/tasks/${lead4.task}/threads`)).json()) as { threads?: Array<{ id: string; status5?: { thread: string; messages: Record<string, string> } }> }).threads?.find((t) => t.id === D.need)?.status5
    const status = async () => (await status5())?.thread
    await expect.poll(status, { timeout: 30_000 }).toBe('decide')
    const load = async () => { await preparePage(p, V, [...ON, ...STATUS]); await openLead(p, PROJECT5, D.keep); await expect(key(p)).toBeVisible({ timeout: 30_000 }) }
    const head = card(p, D.need).getByTestId('org-thread-state').first()
    const ack = card(p, D.need).getByRole('button', { name: /^Acknowledge/ }).first()
    await load()
    await expect(key(p)).toHaveText('2 need you')
    await expect(options(p, D.need)).toHaveCount(3, { timeout: 90_000 })
    await expect(card(p, D.need)).toContainText(FRAME_NEWS)
    await expect(card(p, D.need)).toContainText(FRAME_STANDS)
    // Every text the count key has from the press on: it never says one card fewer, not for a moment.
    await key(p).evaluate((k) => {
      const w = window as unknown as { keySaid: string[] }
      w.keySaid = [k.textContent ?? '']
      new MutationObserver(() => w.keySaid.push(k.textContent ?? '')).observe(k, { subtree: true, childList: true, characterData: true })
    })
    const label = labelOf(STAKES, await options(p, D.need).first().getAttribute('data-value'))
    await options(p, D.need).first().click()
    await expect.poll(() => choseOn(request, lead4.task, D.need, label), { timeout: 30_000 }).toBe(true)
    await expect.poll(status, { timeout: 30_000 }).toBe('read')
    const messages = (await status5())!.messages
    expect([messages[`rp-${hx(0xd9e4)}`], messages[`rp-${hx(0xd9e1)}`]], 'his pick reads what stood over it in its Request, and nothing of the other').toEqual(['acknowledged', 'read'])
    await expect(head).toContainText('Needs you')
    await expect(key(p)).toHaveText('2 need you')
    expect(await p.evaluate(() => [...new Set((window as unknown as { keySaid: string[] }).keySaid)])).toEqual(['2 need you'])
    await railShot(p, OUT, 'pick-beside-unread-at-press')
    await load()
    await expect(head).toContainText('Needs you')
    await expect(ack).toBeVisible()
    await expect(key(p)).toHaveText('2 need you')
    await expect(p.locator('.org-top-count').first()).toHaveText('2')
    await railShot(p, OUT, 'pick-beside-unread-reloaded')
    expect(new Set([await pressKey(p), await pressKey(p)]), 'the count key stops at both').toEqual(new Set([D.keep, D.need]))
    await ack.click()
    await expect(key(p)).toHaveText('1 needs you', { timeout: 30_000 })
    await expect(head).not.toContainText('Needs you')
  } finally {
    await release(request)
  }
})

for (const [n, [w, h, how]] of ([[1568, 995, 'an option'], [390, 844, 'an option'], [1568, 995, 'words'], [390, 844, 'an Acknowledge'], [1568, 995, 'an Acknowledge'], [390, 844, 'words']] as const).entries()) test(`he answers one of two questions on a card by ${how}: the bar says that it needs him for the other, from his press on and after a reload, ${w}`, async ({ page: p, request }) => {
  test.setTimeout(240_000)
  const STATUS = ['threads_kept_by_walnut', 'threads_box_input', 'threads_conversation_status', 'threads_requests', 'threads_card_boxes', 'threads_choice_reads_box', 'threads_holding_ack', 'threads_keys_below', 'threads_request_response', 'threads_leave_at_once', 'threads_time_view', 'threads_answer_before_ask']
  const release = await holdServerFlags(request, home, Object.fromEntries(STATUS.map((f) => [f, true])))
  const own: string[] = []
  try {
    const project = `Garden poles ${n} ${STAMP}`
    own.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Set the poles ${STAMP}`, project, source: 'local' })).task.id)
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    own.push(node)
    const sid = await startNode(request, node)
    // Its agent asks one question, then another beside it: the older one stays open, the newer stands in the decision's box.
    const { thread: { id } } = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node}/threads`, { text: 'How are the bean poles doing?' })
    const asks = (ask: string, options: string[], title = {}) => nodeSays(request, node, id, { ...title, state: 'needs', decision: 'new', ask, reply: `${ask} Both are in the shed.`, options, user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    await asks('Reed or willow for the last one?', ['Reed', 'Willow'], { title: `Bean poles ${STAMP}` })
    await asks('Which can waters them?', ['The tin one', 'The long one'])
    await send(request, 'patch', `/api/tasks/${node}`, { threads_only: true })
    const pane = p.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view'), its = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`), bar = pane.getByTestId('thread-sweep')
    const open = async () => {
      await p.setViewportSize({ width: w, height: h })
      await isolateUiPrefs(p)
      await pinPageFlags(p, dailyPageFlags([...ON, ...STATUS]), ['threads_light_card'])
      await seedColumns(p, [sid])
      await loadHome(p)
      await expect(its).toBeVisible({ timeout: 60_000 })
    }
    await open()
    await pane.getByTestId('org-threads-view-list').click()
    await expect(bar).toContainText('1 needs you')
    await expect(its.locator('[data-testid="org-answer-option"]:enabled')).toHaveCount(4)
    // Every word the bar has from his press on.
    await bar.evaluate((el) => {
      const seen = (window as unknown as { barSaid: string[] }).barSaid = []
      const look = () => { const now = el.querySelector('[data-testid="thread-sweep-key"], [data-testid="thread-sweep-said"]')?.textContent ?? ''; if (seen.at(-1) !== now) seen.push(now); requestAnimationFrame(look) }
      look()
    })
    // The page's own read of the card with his answer on it: from then on the other question stands in the decision's box.
    const heard = p.waitForResponse(async (r) => new RegExp(`/api/v1/tasks/${node}/threads(\\?|$)`).test(r.url()) && r.request().method() === 'GET' && /"how":"(choice|close|reply)"/.test(await r.text().catch(() => '')), { timeout: 30_000 })
    const second = its.locator('[data-decision-box]')
    // sweep-keys: words in a field, and its Enter.
    if (how === 'an option') await second.getByTestId('org-answer-option').filter({ hasText: 'The long one' }).click()
    else if (how === 'words') { await second.getByPlaceholder(/Reply to this decision/).click(); await p.keyboard.type('Whichever holds more'); await p.keyboard.press('Enter') }
    else await second.getByTestId('org-thread-decision-ack').click()
    const status = async () => (await threadsOf(request, node) as unknown as Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: unknown }> }>; status5?: { thread: string } }>).find((t) => t.id === id)
    await expect.poll(async () => !!(await status())?.messages.flatMap((m) => m.replies ?? []).find((r) => r.ask === 'Which can waters them?')?.acted, { timeout: 30_000 }).toBe(true)
    expect((await status())?.status5?.thread, 'the other still waits').toBe('decide')
    await heard
    // The other question keeps its keys.
    await expect(its.getByTestId('org-answer-option').filter({ hasText: 'Reed' })).toBeEnabled()
    await framesDrawn(p, 90)
    await expect(bar).toContainText('1 needs you')
    expect(await p.evaluate(() => (window as unknown as { barSaid: string[] }).barSaid)).toEqual(['1 needs you'])
    await p.screenshot({ path: `${OUT}/two-questions-one-left-${n}-${w}.png` })
    await open()
    await expect(bar).toContainText('1 needs you')
    await its.getByTestId('org-answer-option').filter({ hasText: 'Reed' }).click()
    await expect(bar).toContainText('All seen', { timeout: 30_000 })
  } finally {
    await release(request)
    for (const t of [...own].reverse()) await removeTask(request, t)
  }
})
