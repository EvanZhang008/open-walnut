/**
 * A thread card as a stack of boxes (experiment threads_card_boxes; web/src/components/org/
 * thread-card-boxes.tsx): every way he uses the card, in the Threads-only page and in the Threads
 * pane beside the chat, on invented garden content.
 *
 *  1. Holding words for him: under automation nothing is ever marked seen; with the spec's opt-in
 *     (SEEN_AUTOMATION_OPT_IN) they are, once their box was in front of him for their reading time
 *     and then left the screen (the ack_answers write of their old Acknowledge); a real answer is
 *     never marked by itself. The page's clock jumps the reading time (page.clock), no sleep.
 *  2. Stills of states A to K at 1440 and 800, light and dark (CARDBOX_STILLS), for the picture review;
 *     K: every answer read, the footer's one plain Acknowledge (and K with the switch off beside it).
 *  3. Switch off: today's card (the numbered entries, no box), its DOM saved for the A/B with the base.
 *  4. Beside the chat (the Threads pane) his bubble is a button, its tip above it at 1440 and 800, and
 *     a click shows that message in the chat; so does the menu's Show in chat.
 *  5. With no chat beside (Threads only): his words are no button and the "..." menu has no Show in
 *     chat (an update box then has no menu); at 800 the menu stays in the window and off its own
 *     button; Split out takes that message to its own thread.
 *  6. Earlier opens and closes, writes nothing, and its boxes have no Acknowledge.
 *  7. A long answer is whole, nothing scrolls inside, and the list scrolls as one; resized from
 *     1440 to 800 nothing runs out sideways.
 *  8. Acknowledge on one box: only it goes (behind Earlier), the others stay, also after a reload.
 * Every press of his greys what it read in place (part of Threads, once threads_ack_stays): it goes when
 * the list's timer runs out (letGo runs it out now). A box of words for him he has not read, holding
 * words included, has its own Acknowledge (part of Threads, once threads_ack_every_card).
 *  9. A decision is the first box with its buttons (the recommended one primary); a click sends it.
 * 10. Follow up typed in the box below: his words come back as a new box.
 * 11. The earlier update a newer summary replaced is never a box: behind Earlier, marked by the one unread dot
 *     while the summary is unread, on the folded Earlier row (after "Earlier · N") or, open, on its entry alone;
 *     the summary's one box reads both, with the close motion too; the compact card above a chat draws its newest
 *     box alone, and its one line that opens the card whole carries the dot while Earlier holds that update.
 * Condition waits only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { mainComposer } from './threads-helpers'
import { endTimer } from './thread-leave-stay-helpers'
import { NO_ANSWER_YET, STILL_WORKING } from '../../../src/core/org/thread-card-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard boxes ${STAMP}`
const STILLS = process.env.CARDBOX_STILLS ?? 'test-results/cardbox-stills'
// threads_layers: the card's own "..." (ThreadLayerMenu, beside Snooze) shows only with it on and the list's layers context.
const BASE_ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off']
const ON = [...BASE_ON, 'threads_card_boxes']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true }
const T = { v: 'th-00000000b00e', a: 'th-00000000b001', b: 'th-00000000b002', c: 'th-00000000b003', d: 'th-00000000b004', g: 'th-00000000b005', j: 'th-00000000b006', k: 'th-00000000b007', h: 'th-00000000b008', m: 'th-00000000b009', n: 'th-00000000b00a', p: 'th-00000000b00b', s: 'th-00000000b00c', u: 'th-00000000b00d' }
const made: string[] = []
const lead = { task: '', sid: '', chip: '' }
let releaseServer: RestoreServerFlags | undefined

const GREEN = ['**Use the dark green for both.**', '', 'The gate and the fence take the same tin:', '', '1. Sand the loose flakes off the top rail first.', '2. One coat of the dark green; the primer under it is sound.', '', 'The light green fades in a summer on the south side.'].join('\n')
const WEEKEND = ['**Booked for Saturday morning.**', '', '- **Brushes:** two wide ones, washed and dry.', '- **Weather:** dry all day, a light wind from the west.', '', 'I will put the tins by the gate on Friday evening.'].join('\n')
const ORDERED = 'Ordered two heavy hinges for the barn door from the farm shop; they come on Thursday.'
const UPDATE = '**The hinges came early.** They are in the barn by the door, with the screws in a bag on the shelf.'
const EARLIER_NOTE = 'Hinges ordered; the shop said Thursday.'
// S (the card stays) and U (the compact card above the chat): his answer still unread, the node's update and the earlier note it carries.
const NET = { q: 'Is the berry netting up?', a: 'Yes, over both rows, pegged at the ends.', update: '**The birds found a gap.** I closed it with two more pegs at the north end.', note: 'Netting ordered; it comes on Friday.' }
/** A summary that is the one answer, plus the earlier note a write carried: one box, the note behind Earlier. */
const BEAN = { q: 'Are the bean poles up?', a: 'Yes, eight poles along the south bed, tied at the top.', note: 'Poles cut from the hazel by the gate.' }
const SEED = { q: 'Are the seed potatoes chitting?', a: 'Yes, on the windowsill in egg boxes.', update: '**They are ready to plant.** The shoots are a thumb long.', note: 'Potatoes laid out to chit in the shed.' }
const LADDER = 'Yes, the long ladder hangs on the back wall of the shed, and its feet are sound.'
const RUNG = '**The top rung is cracked, so not today by me.** The rest of the ladder is sound.\n\nI asked the repair task to fit a new rung; it has the timber and the glue.'
const HANDED = 'Handed to the repair task: it has the timber and the glue for the rung, and it writes here when the ladder is safe again. Nothing more from me until then.'
const HOLD_G = 'Still looking at the saws in the shed: the bow saw is too short for the old trees, and I am checking whether the long pruning saw on the top shelf still has a sharp blade before I answer.'
const ROWS = Array.from({ length: 12 }, (_, i) => `| Tree ${i + 1} | ${i % 3 ? 'light cut' : 'hard cut'} | ${i % 2 ? 'north row' : 'south row'} |`).join('\n')
const LONG_G = ['**The pruning plan, tree by tree.**', '', ...Array.from({ length: 8 }, (_, i) => `${i + 1}. Step ${i + 1}: cut the dead wood first, then open the middle of the tree so the light reaches the fruit.`), '', '| Tree | Cut | Where |', '| --- | --- | --- |', ROWS, '', 'The last line of the long plan: burn nothing, the cuttings go on the compost heap by the wall.'].join('\n')
const DECIDE = 'Which day do we paint the fence? Saturday is dry all day; Sunday has showers until noon. I will tell the neighbours an hour before we start.'
const OPTIONS = [
  { id: 'o-sat', label: 'Saturday morning', detail: 'Dry all day, two of us free', recommended: true },
  { id: 'o-sun', label: 'Sunday afternoon', detail: 'Showers until noon' },
  { id: 'o-next', label: 'Next weekend', detail: 'The paint waits a week' },
]
const JUMP_WORDS = 'Is the barn roof dry after the rain?'
/** A plain reaction of his: it asks nothing, so it is history behind Earlier (review round 2, R2-1). */
const THANKS = 'ok, thanks'
const START = 'snapshot-clean-turn:Started.'
/** thread-seen-write.ts SEEN_AUTOMATION_OPT_IN: a spec about the seen write opts this browser in. */
const SEEN_OPT_IN = 'walnut.threads.seen.allowAutomation'

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  lead.chip = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Ladder rung ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(lead.chip)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  type A = { text: string; minAgo: number; interim?: boolean; handedTo?: string[] }
  const m = (id: string, minAgo: number, text: string, a?: A, extra: Record<string, unknown> = {}) => ({
    id, at: at(minAgo), text, via: 'chat', readsNothing: true,
    ...(a ? { answer: { text: a.text, at: at(a.minAgo), part: true, ...(a.interim ? { interim: true } : {}), ...(a.handedTo ? { handedTo: a.handedTo } : {}) } } : {}), ...extra,
  })
  const base = (id: string, title: string, state: string, minAgo: number) => ({ id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(minAgo + 30), updatedAt: at(minAgo) })
  const threads = [
    { ...base(T.a, 'Paint for the orchard gate', 'answered', 28), reply: WEEKEND, replyAt: at(28), replyIs: 'reply', messages: [
      m('tm-00000000b0a1', 90, 'Is the gate primed?', { text: 'Yes, primed last week; it is dry.', minAgo: 88 }, { readAt: at(80), readsNothing: undefined }),
      m('tm-00000000b0a2', 60, 'Which green do we use for the gate and the fence?', { text: GREEN, minAgo: 58 }),
      m('tm-00000000b0a3', 30, 'Fine, paint it this weekend then.', { text: WEEKEND, minAgo: 28 }),
    ] },
    { ...base(T.b, 'Hinges for the barn door', 'answered', 20), reply: `${UPDATE}\n\n**Earlier on this card:** ${EARLIER_NOTE}`, replyAt: at(20), messages: [
      m('tm-00000000b0b1', 120, 'Order the heavy hinges for the barn door.', { text: ORDERED, minAgo: 118 }),
    ] },
    { ...base(T.s, 'Netting for the berries', 'answered', 2), reply: `${NET.update}\n\n**Earlier on this card:** ${NET.note}`, replyAt: at(2), messages: [
      m('tm-00000000b1c1', 40, NET.q, { text: NET.a, minAgo: 38 }),
    ] },
    { ...base(T.u, 'Seed potatoes', 'answered', 1), reply: `${SEED.update}\n\n**Earlier on this card:** ${SEED.note}`, replyAt: at(1), messages: [
      m('tm-00000000b1d1', 30, SEED.q, { text: SEED.a, minAgo: 28 }),
    ] },
    { ...base(T.v, 'Bean poles', 'answered', 18), reply: `${BEAN.a}\n\n**Earlier on this card:** ${BEAN.note}`, replyAt: at(18), replyIs: 'reply', messages: [
      m('tm-00000000b1e1', 20, BEAN.q, { text: BEAN.a, minAgo: 18 }),
    ] },
    { ...base(T.c, 'A ladder for the orchard', 'working', 10), tasks: [lead.chip], messages: [
      m('tm-00000000b0c1', 50, 'Is the long ladder still in the shed?', { text: LADDER, minAgo: 48 }),
      // A real answer that also hands a part on: its words, the task's chip, its time and its Acknowledge.
      m('tm-00000000b0c2', 40, 'Can someone fix its top rung today?', { text: RUNG, minAgo: 38, handedTo: [lead.chip] }),
      m('tm-00000000b0c3', 10, 'And is the short ladder safe to use?'),
    ] },
    { ...base(T.d, 'When do we paint the fence?', 'needs', 13), reply: DECIDE, replyAt: at(25), options: OPTIONS, messages: [
      m('tm-00000000b0d1', 20, 'Is the paint dry by the evening?', { text: 'Yes, in about six hours in this weather.', minAgo: 18 }),
      m('tm-00000000b0d2', 15, 'Are the brushes clean?', { text: 'Yes, washed and dried yesterday.', minAgo: 13 }),
    ] },
    { ...base(T.g, 'Pruning the apple trees', 'answered', 5), tasks: [lead.chip], messages: [
      m('tm-00000000b0e1', 70, 'Do we have a pruning saw that fits the old trees?', { text: HOLD_G, minAgo: 68, interim: true }),
      m('tm-00000000b0e2', 50, 'Then write me the whole plan.', { text: LONG_G, minAgo: 48 }),
      m('tm-00000000b0e3', 5, 'Which saw do we buy?'),
    ] },
    // J: a reply that only hands his request on: "No answer yet", the chip, no Acknowledge.
    { ...base(T.h, 'New handle for the spade', 'working', 6), tasks: [lead.chip], messages: [
      m('tm-00000000b081', 7, 'Can the spade get a new handle this week?', { text: HANDED, minAgo: 6, interim: true, handedTo: [lead.chip] }),
    ] },
    // K: an answered card whose answers he has all read: no box has an Acknowledge, the footer keeps the
    // card's own, the box's key in the answer row. His plain reaction after it asks nothing: behind Earlier.
    { ...base(T.n, 'Oil for the hinges', 'answered', 85), messages: [
      m('tm-00000000b0a8', 92, 'Which oil for the gate hinges?', { text: 'The light machine oil on the shelf by the door.', minAgo: 90 }, { readAt: at(88), readsNothing: undefined }),
      m('tm-00000000b0a9', 87, THANKS),
    ] },
    // The no-write test's own card: its Acknowledge is the write that comes after.
    { ...base(T.m, 'Rake for the leaves', 'answered', 95), messages: [
      m('tm-00000000b099', 100, 'Where is the leaf rake?', { text: 'On the hook by the shed door.', minAgo: 95 }),
    ] },
    { ...base(T.k, 'Compost and the wall', 'answered', 3), messages: [
      m('tm-00000000b0f1', 9, 'Is the compost heap ready to spread?', { text: 'Not yet: two more weeks.', minAgo: 8 }),
      m('tm-00000000b0f2', 4, 'And can we fix the wall behind it this week?', { text: 'Yes, on Wednesday.', minAgo: 3 }),
    ] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
/** What his press greyed in place leaves now: the list's timer run out (thread-leave-stay-helpers.ts endTimer). */
async function letGo(page: Page): Promise<void> {
  expect(await endTimer(page), 'something greyed waits for the timer').toBeGreaterThan(0)
}

/**
 * A card in a group that starts folded (Working, Waiting and the rest) starts folded itself, to one
 * row (thread-fold-default.ts CARD_STARTS): his Show opens it, as he would to read its boxes.
 */
async function unfold(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 15_000 })
  const row = card.getByTestId('org-thread-folded')
  if (await row.count()) await card.getByTestId('org-thread-show').click()
  await expect(row).toHaveCount(0)
}

/** The Threads-only page at `width`, the flags pinned (`off`: pinned off). */
async function openThreadsOnly(page: Page, request: Parameters<typeof send>[0], width: number, flags = ON, off: string[] = []): Promise<Locator> {
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, flags, off)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = panelOf(page).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  await expect(cardIn(view, T.a)).toBeVisible({ timeout: 30_000 })
  return view
}

/** The box menu is inside the window and leaves its own "..." button uncovered. */
async function expectMenuPlaced(page: Page, menu: Locator, button: Locator): Promise<void> {
  const box = (await menu.boundingBox())!
  const btn = (await button.boundingBox())!
  const win = page.viewportSize()!
  expect(box.x, 'menu left edge').toBeGreaterThanOrEqual(0)
  expect(box.y, 'menu top edge').toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, 'menu right edge').toBeLessThanOrEqual(win.width)
  expect(box.y + box.height, 'menu bottom edge').toBeLessThanOrEqual(win.height)
  const apart = box.x + box.width <= btn.x + 1 || btn.x + btn.width <= box.x + 1 || box.y + box.height <= btn.y + 1 || btn.y + btn.height <= box.y + 1
  expect(apart, 'the menu leaves its button uncovered').toBe(true)
}

/**
 * A boxed card's own Acknowledge (review round 2, state K): the box's key (`boxAck`, the same class and
 * look), in the answer row after the box and before Snooze, the row on one line, nothing cut.
 */
async function expectFootAck(card: Locator, boxAck: Locator, where: string): Promise<void> {
  const ack = card.getByTestId('org-thread-ack')
  await expect(ack, where).toHaveText('Acknowledge')
  await expect(ack, where).toHaveClass(/\borg-thread-entry-ack\b/)
  await expect(ack, where).not.toHaveClass(/btn-primary/)
  const look = (el: Locator) => el.evaluate((n) => { const s = getComputedStyle(n); return [s.backgroundColor, s.color, s.height, s.borderRadius, s.fontSize, s.fontWeight, s.paddingLeft, s.borderTopWidth].join(' ') })
  expect(await look(ack), `${where}: the box's Acknowledge look`).toBe(await look(boxAck))
  const row = card.locator('.org-thread-actions, .ask-card-answer').last()
  const words = (await row.locator('.org-answer-words').boundingBox())!
  const a = (await ack.boundingBox())!
  const tools = row.locator('.ask-card-tools button')
  const snooze = (await tools.first().boundingBox())!
  const last = (await tools.last().boundingBox())!
  const mid = (r: { y: number; height: number }) => r.y + r.height / 2
  expect(Math.abs(mid(a) - mid(words)), `${where}: on the box's line`).toBeLessThanOrEqual(3)
  expect(Math.abs(mid(snooze) - mid(a)), `${where}: on Snooze's line`).toBeLessThanOrEqual(3)
  expect(words.x + words.width, `${where}: after the box`).toBeLessThanOrEqual(a.x + 1)
  expect(a.x + a.width, `${where}: before Snooze`).toBeLessThanOrEqual(snooze.x + 1)
  const c = (await card.boundingBox())!
  expect(last.x + last.width, `${where}: the last tool inside the card`).toBeLessThanOrEqual(c.x + c.width + 1)
  expect(await ack.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), `${where}: its word whole`).toBe(true)
}

/** What inside the card hides words below its end (a cut or a scroll of its own). */
async function cutsIn(card: Locator): Promise<string[]> {
  return card.evaluate((root) => [...root.querySelectorAll<HTMLElement>('*')].filter((el) => {
    const cs = getComputedStyle(el)
    const scrolls = /auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1
    const clips = /hidden|clip/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4 && !el.closest('.btn, button, .org-thread-task')
    return scrolls || clips
  }).map((el) => `${el.tagName}.${el.className}`))
}

/** The scroll offset of the list around `el`: its nearest ancestor that scrolls (-1: none). */
/** The Earlier row: its words, its name for a screen reader, and the unread dot after its count exactly when something in it is unread. */
async function expectEarlier(card: Locator, n: number, unread: number): Promise<void> {
  const toggle = card.getByTestId('org-thread-history')
  await expect(toggle).toHaveText(`Earlier · ${n}`)
  await expect(toggle).toHaveAttribute('aria-label', `Earlier, ${n} ${n === 1 ? 'entry' : 'entries'}${unread ? `, ${unread} unread` : ''}`)
  await expect(toggle.getByTestId('org-thread-earlier-unread')).toHaveCount(unread ? 1 : 0)
  if (!unread) return
  await expectDotOnLine(toggle, toggle.getByTestId('org-thread-count'))
}
/** The unread dot in `line` is drawn whole, on the line of `words`: centred on them. */
async function expectDotOnLine(line: Locator, words: Locator): Promise<void> {
  const dot = (await line.getByTestId('org-thread-earlier-unread').boundingBox())!
  // Its words alone (the first text in it: not the chevron, not the dot).
  const w = await words.evaluate((el) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
    const r = document.createRange()
    r.selectNodeContents(walk.nextNode() ?? el)
    const b = r.getBoundingClientRect()
    return { y: b.y, height: b.height }
  })
  expect(dot.width).toBeGreaterThan(5)
  expect(Math.abs(dot.y + dot.height / 2 - (w.y + w.height / 2)), 'the dot is centred on the line\'s words').toBeLessThan(3)
}
const listTopOf = (el: Locator) => el.evaluate((node) => {
  for (let p = node.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p.scrollTop
  return -1
})

/** G's box of holding words for him, after the reading time in front of him (the page's clock jumps it), then off the screen. */
async function readThenLeave(page: Page, view: Locator): Promise<Locator> {
  const held = cardIn(view, T.g).locator('[data-testid="org-thread-entry"][data-entry="tm-00000000b0e1"]')
  await held.scrollIntoViewIfNeeded()
  await expect(held).toBeInViewport({ ratio: 0.5 })
  await expect(held).toHaveAttribute('data-kind', 'holding')
  // Words for him he has not read: its own Acknowledge, and only his press marks them read.
  await expect(held.getByTestId('org-thread-entry-ack')).toHaveCount(1)
  // The node answered his next question after these words (b0e2), so the box no longer says it waits
  // (thread-answer-facts.ts stillWaits): its time alone. The question is still owed in the record.
  await expect(held.locator('.org-thread-entry-by')).not.toContainText(NO_ANSWER_YET)
  await expect(held.locator('.org-thread-entry-by')).not.toContainText(STILL_WORKING)
  // About 8 s of reading for these words: the clock jumps past it with the box in front of him.
  await page.clock.fastForward(30_000)
  await cardIn(view, T.a).scrollIntoViewIfNeeded()
  await expect(held).not.toBeInViewport()
  return held
}

const seenWrites = (page: Page) => {
  const writes: Array<{ url: string; body: unknown }> = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && /\/threads\//.test(r.url())) writes.push({ url: r.url(), body: r.postDataJSON() }) })
  return writes
}

test('under automation holding words are never marked seen', async ({ page, request }) => {
  const writes = seenWrites(page)
  await page.clock.install()
  const view = await openThreadsOnly(page, request, 1440)
  await page.bringToFront()
  await readThenLeave(page, view)
  // A write of his own after it (an Acknowledge on its own card) goes; the seen mark never went before it.
  const rake = cardIn(view, T.m)
  await rake.scrollIntoViewIfNeeded()
  const acked = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(T.m))
  await boxesOf(rake).first().getByTestId('org-thread-entry-ack').click()
  await acked
  expect(writes.filter((w) => JSON.stringify(w.body).includes('tm-00000000b0e1'))).toEqual([])
})

test('with the opt-in, holding words are marked seen once they leave the screen; a real answer never is', async ({ page, request }) => {
  const writes = seenWrites(page)
  await page.addInitScript((key) => window.localStorage.setItem(key, '1'), SEEN_OPT_IN)
  await page.clock.install()
  const view = await openThreadsOnly(page, request, 1440)
  await page.bringToFront()
  const held = await readThenLeave(page, view)
  await expect.poll(() => writes.filter((w) => JSON.stringify(w.body).includes('tm-00000000b0e1')).length, { timeout: 30_000 }).toBe(1)
  const body = writes.find((w) => JSON.stringify(w.body).includes('tm-00000000b0e1'))!.body as { ack_answers: Array<{ id: string; at: string }> }
  expect(body.ack_answers).toHaveLength(1)
  expect(body.ack_answers[0].id).toBe('tm-00000000b0e1')
  // Its box stays: his question still waits for its answer.
  await held.scrollIntoViewIfNeeded()
  await expect(held).toBeVisible()
  // No real answer was marked by itself.
  for (const w of writes) expect(JSON.stringify(w.body), w.url).not.toMatch(/tm-00000000b0(a|b|c|d|e2|f)|tm-00000000b099/)
})

for (const width of [1440, 800]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`stills A to K at ${width}, ${theme}`, async ({ page, request }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      fs.mkdirSync(STILLS, { recursive: true })
      await page.emulateMedia({ colorScheme: theme })
      const view = await openThreadsOnly(page, request, width)
      const still = async (card: Locator, letter: string) => {
        // A card taller than the window is shot in a window tall enough to hold it whole (the panel scrolls inside the window).
        const tall = (await card.boundingBox())!.height
        if (tall > 700) await page.setViewportSize({ width, height: Math.ceil(tall) + 400 })
        await card.scrollIntoViewIfNeeded()
        await card.screenshot({ path: `${STILLS}/${letter}-${width}-${theme}.png`, animations: 'disabled' })
        if (tall > 700) await page.setViewportSize({ width, height: 900 })
      }
      // J asks nothing of him (its part went to a task): it is in the folded Working group, folded to one row, opened as he would.
      await view.getByRole('button', { name: /^Working \d+$/ }).click()
      await unfold(cardIn(view, T.h))
      for (const [letter, id] of [['A', T.a], ['B', T.b], ['C', T.c], ['D', T.d], ['E', T.c], ['G', T.g], ['J', T.h]] as const) {
        await expect(boxesOf(cardIn(view, id)).first()).toBeVisible()
        await still(cardIn(view, id), letter)
      }
      // F: A with Earlier open.
      const a = cardIn(view, T.a)
      await a.getByTestId('org-thread-history').click()
      await expect(a.getByTestId('org-thread-earlier-boxes')).toBeVisible()
      await still(a, 'F')
      await a.getByTestId('org-thread-history').click()
      // B: one box for its one thing; the earlier update it carries behind Earlier, marked new (2026-12-06).
      const bCard = cardIn(view, T.b)
      await expectEarlier(bCard, 1, 1)
      await bCard.getByTestId('org-thread-history').click()
      await expect(bCard.getByTestId('org-thread-earlier-boxes').getByTestId('org-thread-entry-head')).toHaveText(/'s earlier update$/)
      await expect(bCard.getByTestId('org-thread-earlier-boxes').getByTestId('org-thread-entry-unread')).toBeVisible()
      // Open, one signal per thing: the entry's dot alone; the row's name still says it is unread.
      await expect(bCard.getByTestId('org-thread-history').getByTestId('org-thread-earlier-unread')).toHaveCount(0)
      await expect(bCard.getByTestId('org-thread-history')).toHaveAttribute('aria-label', 'Earlier, 1 entry, 1 unread')
      await still(bCard, 'B-earlier')
      await bCard.getByTestId('org-thread-history').click()
      // K: every answer read, so no box has an Acknowledge; the footer row keeps the one plain Acknowledge.
      // A result he already read is in the folded Waiting group (thread-groups.ts), opened as he would.
      await view.getByRole('button', { name: /^Waiting \d+$/ }).click()
      const kCard = cardIn(view, T.n)
      await unfold(kCard)
      await expect(kCard.getByTestId('org-thread-entry-ack')).toHaveCount(0)
      await kCard.scrollIntoViewIfNeeded()
      await expectFootAck(kCard, boxesOf(cardIn(view, T.c)).nth(1).getByTestId('org-thread-entry-ack'), `K at ${width}`)
      await still(kCard, 'K')
      // K with Earlier open: the answer he read, and his plain reaction after it, behind it.
      await kCard.getByTestId('org-thread-history').click()
      const kEarlier = kCard.getByTestId('org-thread-earlier-boxes')
      await expect(kEarlier.getByTestId('org-thread-entry')).toHaveCount(2)
      await expect(kEarlier.getByTestId('org-thread-entry-ack')).toHaveCount(0)
      await expect(kEarlier).toContainText('The light machine oil on the shelf by the door.')
      await expect(kEarlier.getByTestId('org-thread-bubble').filter({ hasText: THANKS })).toBeVisible()
      await expect(kCard.getByText('No answer yet')).toHaveCount(0)
      await still(kCard, 'K-earlier')
      await kCard.getByTestId('org-thread-history').click()
      // H: the pointer on his first bubble of C. Threads only shows no chat beside it (review round 2,
      // R2-3): his words are not a button, no tip; the tip above a bubble is the chat jump test's (beside the chat).
      const c = cardIn(view, T.c)
      await c.scrollIntoViewIfNeeded()
      const bubble = boxesOf(c).first().getByTestId('org-thread-bubble')
      await expect(bubble).not.toHaveAttribute('role', 'button')
      await bubble.hover()
      await still(c, 'H')
      await expect(page.getByTestId('hover-tip')).toBeHidden()
      await page.mouse.move(2, 2)
      // C, E, H, I: its second box a real answer that also hands a part on (chip, time, Acknowledge); J: hand-off only.
      await expect(boxesOf(c).nth(1).getByTestId('org-thread-entry-ack')).toBeVisible()
      await expect(boxesOf(c).nth(1).locator('.org-thread-box-handed')).toBeVisible()
      await expect(boxesOf(cardIn(view, T.h)).first().getByTestId('org-thread-entry-ack')).toHaveCount(0)
      await expect(boxesOf(cardIn(view, T.h)).first().locator('.org-thread-entry-by')).toContainText('No answer yet')
      // The card's own "..." (threads_layers) beside Snooze.
      await expect(c.locator('.org-thread-actions .ask-card-tools button[aria-haspopup]').last()).toBeVisible()
      // I: the "..." of C's second box open, in the window, never over its own button.
      const more = boxesOf(c).nth(1).getByTestId('org-thread-box-more')
      await more.click()
      const menu = page.getByTestId('org-thread-box-menu')
      await expect(menu).toBeVisible()
      await expectMenuPlaced(page, menu, more)
      await still(c, 'I')
      await page.keyboard.press('Escape')
      expect(errors).toEqual([])
    })
  }
}

test('switch off: the card as before, with no box', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440, BASE_ON, ['threads_card_boxes'])
  const a = cardIn(view, T.a)
  await expect(a.getByTestId('org-thread-entries')).toBeVisible()
  await expect(a.getByTestId('org-thread-boxes')).toHaveCount(0)
  await expect(a.getByTestId('org-thread-bubble')).toHaveCount(0)
  await expect(a.getByTestId('org-thread-message').first()).toBeVisible()
  await expect(a.getByTestId('org-thread-ack')).toHaveText('Acknowledge all · 2')
  // K with the switch off, for the look of its footer Acknowledge beside the boxed card's (in the folded Waiting group).
  await view.getByRole('button', { name: /^Waiting \d+$/ }).click()
  const kOff = cardIn(view, T.n)
  await unfold(kOff)
  await expect(kOff.getByTestId('org-thread-ack')).toHaveText('Acknowledge')
  fs.mkdirSync(STILLS, { recursive: true })
  await kOff.scrollIntoViewIfNeeded()
  await kOff.screenshot({ path: `${STILLS}/K-off-1440-light.png`, animations: 'disabled' })
  // The DOM of every seeded card, its times, run stamp and task ids taken out, for the A/B with the base commit.
  const ids = { stamp: STAMP, chip: lead.chip, task: lead.task, sid: lead.sid }
  const dom = await view.evaluate((root, ids) => [...root.querySelectorAll('[data-testid="org-thread"][data-thread-id^="th-00000000b0"]')]
    .map((el) => el.outerHTML).join('\n').split(ids.stamp).join('STAMP').split(ids.chip).join('CHIP').split(ids.task).join('LEAD').split(ids.sid).join('SID')
    .replace(/(data-testid="org-thread-time"[^>]*>)[^<]*/g, '$1T').replace(/title="[^"]*\d{1,2}:\d{2}[^"]*"/g, 'title="T"')
    .replace(/>(\d+[smhd] ago|yesterday[^<]*|today[^<]*|\d{1,2}:\d{2}\s?[AP]M[^<]*)</g, '>T<').replace(/:r[0-9a-z]+:|_r_[0-9a-z]+_/g, ':r:').replace(/\b\d{1,2}:\d{2}\s?[AP]M\b/g, 'T'), ids)
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/switch-off-dom.html`, dom)
})

test('the menu with no chat beside (Threads only): Split out on his box, no menu on an update; Split out moves it', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const b = cardIn(view, T.b)
  const update = b.locator('[data-testid="org-thread-entry"][data-entry="description"]')
  await expect(update).toHaveAttribute('data-kind', 'update')
  await expect(update.getByTestId('org-thread-entry-head')).toContainText("'s update")
  // The summary it replaced is never a part of a box (one reply is one thing, point 7), and the note
  // it carries is never a box of its own (2026-12-06, one thing is one box): it is the entry behind
  // Earlier, marked new while the summary is unread.
  await expect(b.getByText('Earlier summary')).toHaveCount(0)
  await expect(b.getByTestId('org-thread-previous')).toHaveCount(0)
  await expect(update).not.toContainText(EARLIER_NOTE)
  await expect.poll(() => boxesOf(b).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')))).toEqual(['tm-00000000b0b1', 'description'])
  await expectEarlier(b, 1, 1)
  // No boxed card on the page says "Earlier summary".
  await expect(view.getByTestId('org-thread-boxes').getByText('Earlier summary')).toHaveCount(0)
  // No chat on screen here (review round 2, R2-3): an update box has nothing to offer, so no "...".
  await expect(update.getByTestId('org-thread-box-more')).toHaveCount(0)
  const menu = page.getByTestId('org-thread-box-menu')
  const k = cardIn(view, T.k)
  await k.scrollIntoViewIfNeeded()
  const second = boxesOf(k).nth(1)
  // His words are not a button here: no role, no tip.
  await expect(second.getByTestId('org-thread-bubble')).not.toHaveAttribute('role', 'button')
  await expect(second.getByTestId('org-thread-bubble')).not.toHaveAttribute('data-hover-tip', /.+/)
  await second.getByTestId('org-thread-box-more').click()
  await expect(menu.getByRole('menuitem')).toHaveText(['Split out'])
  // Opens upward into the box when there is room above its button.
  const mb = (await menu.boundingBox())!
  const kb = (await second.getByTestId('org-thread-box-more').boundingBox())!
  expect(mb.y + mb.height).toBeLessThanOrEqual(kb.y + 1)
  await expectMenuPlaced(page, menu, second.getByTestId('org-thread-box-more'))
  // At 800 too: in the window, never over its own button.
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 800, height: 900 })
  await second.scrollIntoViewIfNeeded()
  await second.getByTestId('org-thread-box-more').click()
  await expectMenuPlaced(page, menu, second.getByTestId('org-thread-box-more'))
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  await second.scrollIntoViewIfNeeded()
  await second.getByTestId('org-thread-box-more').click()
  await menu.getByRole('menuitem', { name: 'Split out' }).click()
  await expect(boxesOf(k)).toHaveCount(1, { timeout: 15_000 })
  await expect(k.locator('[data-entry="tm-00000000b0f2"]')).toHaveCount(0)
})

test('the earlier update is behind Earlier, marked new; opening Earlier reads nothing; the summary\'s one box reads both, and the card with nothing else on it closes', async ({ page, request }) => {
  const writes: string[] = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && /\/threads\//.test(r.url())) writes.push(r.postData() ?? '') })
  const view = await openThreadsOnly(page, request, 1440)
  const b = cardIn(view, T.b)
  const live = (key: string) => b.locator(`[data-testid="org-thread-entry"][data-entry="${key}"]:not([data-leaving])`)
  const toggle = b.getByTestId('org-thread-history')
  await expect.poll(() => boxesOf(b).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')))).toEqual(['tm-00000000b0b1', 'description'])
  await expectEarlier(b, 1, 1)
  await toggle.click()
  const note = b.getByTestId('org-thread-earlier-boxes').locator('[data-testid="org-thread-entry"][data-entry="earlier-note"]')
  await expect(note.getByTestId('org-thread-entry-head')).toHaveText(/'s earlier update$/)
  await expect(note.getByTestId('org-thread-entry-unread')).toBeVisible()
  await expect(toggle.getByTestId('org-thread-earlier-unread'), 'open, the entry carries the dot alone').toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-label', 'Earlier, 1 entry, 1 unread')
  await expect(note).toContainText(EARLIER_NOTE)
  await expect(note.locator('.org-thread-entry-by')).toHaveText(/^before /)
  await expect(note.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await toggle.click()
  expect(writes, 'opening Earlier reads nothing').toEqual([])
  // His answer first: only its box greys, then goes at the timer; the summary's box stays, and the note is still new.
  await live('tm-00000000b0b1').getByTestId('org-thread-entry-ack').click()
  await expect(live('tm-00000000b0b1')).toHaveAttribute('data-ack-stay-box', '')
  await letGo(page)
  await expect(live('tm-00000000b0b1')).toHaveCount(0, { timeout: 15_000 })
  await expect(live('description')).toHaveCount(1)
  await expectEarlier(b, 2, 1)
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(T.b))
  await live('description').getByTestId('org-thread-entry-ack').click()
  // The note has no item of its own: the summary's box sends its own, which reads both.
  expect(((await sent).postDataJSON() as { ack_answers: Array<{ id: string }> }).ack_answers.map((x) => x.id)).toEqual(['description'])
  // Nothing else on it: the card is his Acknowledge, greyed whole in place, and closes at the timer.
  await expect(b).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await letGo(page)
  await expect(cardIn(view, T.b)).toHaveCount(0, { timeout: 15_000 })
})

// The leave rule since 2026-12-07 (leave-motion.ts, close-motion.ts): no grey box and no hold; the box
// fades where it stands, nothing drawn over it, then the rows below close up. This test judged the
// striped grey box held about 3 s until 2026-12-08; it judges that one fade now, played when the list's
// timer lets the box his press greyed go (threads_ack_stays graduated).
test('with the close motion, the summary\'s one box fades where it stands and leaves while the card stays; the Earlier row\'s "new" goes with it once; his answer box does not move', async ({ page, request }) => {
  // The motion plays under automation only when the page asks for it (web/src/utils/motion.ts).
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  const view = await openThreadsOnly(page, request, 1440, [...ON, 'threads_close_motion'])
  const s = cardIn(view, T.s)
  await s.scrollIntoViewIfNeeded()
  const live = (key: string) => s.locator(`[data-testid="org-thread-entry"][data-entry="${key}"]:not([data-leaving])`)
  await expect.poll(() => boxesOf(s).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')))).toEqual(['tm-00000000b1c1', 'description'])
  await expectEarlier(s, 1, 1)
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(T.s))
  await live('description').getByTestId('org-thread-entry-ack').click()
  expect(((await sent).postDataJSON() as { ack_answers: Array<{ id: string }> }).ack_answers.map((x) => x.id)).toEqual(['description'])
  // It greys where it stands, the card as at his press, until the timer.
  await expect(live('description')).toHaveAttribute('data-ack-stay-box', '')
  await expectEarlier(s, 1, 1)
  // Every frame from the timer on: the summary's box live ('S'), its copy on its way out ('L', with its
  // opacity as drawn and whether anything is drawn over it) or gone ('-'), the Earlier row's words, and
  // the answer box's top.
  await page.evaluate((id) => {
    const w = window as unknown as { __f: Array<{ box: string; o: number | null; over: boolean; row: string; top: number | null; t: number }> }
    w.__f = []
    const t0 = performance.now()
    const sample = () => {
      const card = document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      const e = card?.querySelector<HTMLElement>('li[data-entry="description"]')
      const copy = e?.closest<HTMLElement>('[data-leaving]') ?? null
      const box = !e ? '-' : !copy ? 'S' : 'L'
      let o: number | null = null
      if (copy) { o = 1; for (let n: Element | null = e!; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity) }
      const rowEl = card?.querySelector<HTMLElement>('.org-thread-boxes-earlier-row')
      // Its dot drawn (a kept row holds it; a row waiting unseen draws nothing).
      const dot = Array.from(rowEl?.querySelectorAll<HTMLElement>('.org-thread-earlier-unread') ?? []).some((d) => d.getClientRects().length > 0)
      const a = card?.querySelector<HTMLElement>('[data-testid="org-thread-entry"][data-entry="tm-00000000b1c1"]')
      w.__f.push({ box, o, over: !!copy?.querySelector('.thread-leaving-fill'), row: `${(rowEl?.innerText ?? '').replace(/\s+/g, ' ').trim()}${dot ? ' +dot' : ''}`, top: a ? Math.round(a.getBoundingClientRect().top) : null, t: Math.round(performance.now() - t0) })
      if (performance.now() - t0 < 6000) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, T.s)
  await letGo(page)
  await expect(live('tm-00000000b1c1')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => { const f = (window as unknown as { __f: Array<{ t: number }> }).__f; return f[f.length - 1]?.t ?? 0 }), { timeout: 10_000 }).toBeGreaterThan(5900)
  const frames = await page.evaluate(() => (window as unknown as { __f: Array<{ box: string; o: number | null; over: boolean; row: string; top: number | null; t: number }> }).__f)
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/stays-frames.json`, JSON.stringify(frames))
  const out = frames.filter((f) => f.box === 'L')
  expect(out.length, 'its copy is drawn on its way out').toBeGreaterThan(2)
  expect(out.filter((f) => f.over), 'nothing drawn over the copy (the grey box is retired)').toEqual([])
  // One fade where it stands: its opacity only goes down, and it gets faint before it goes.
  const rose = Math.max(0, ...out.map((f, i) => (i ? f.o! - Math.min(...out.slice(0, i).map((x) => x.o!)) : 0)))
  expect(rose, 'its opacity only goes down').toBeLessThanOrEqual(0.02)
  expect(Math.min(...out.map((f) => f.o!)), 'it fades out').toBeLessThan(0.5)
  expect(frames.at(-1)!.box, 'gone once it faded').toBe('-')
  // The row changes once, whole, never before its copy began to leave (leave-own-rows.ts).
  const rows = frames.map((f) => f.row).filter((r, i, all) => i === 0 || r !== all[i - 1])
  expect(rows, 'the Earlier row, as it changed').toEqual(['Earlier · 1 +dot', 'Earlier · 2'])
  const changed = frames.find((f) => f.row === 'Earlier · 2')!.t
  expect(changed, 'the row changed before the box began to leave').toBeGreaterThanOrEqual(out[0]!.t)
  // His answer box above stays where it was until the box is gone.
  expect(new Set(frames.filter((f) => f.box !== '-').map((f) => f.top)).size, 'the answer box moved while the box left').toBe(1)
})

test('the compact card above the chat draws the newest box alone; the count is of the others; its press reads the earlier update too', async ({ page, request }) => {
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...ON, 'top_thread'])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const panel = panelOf(page)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  if (await chip.isVisible().catch(() => false) && (await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
  for (let i = 0; i < 14 && (await top.getAttribute('data-thread-id')) !== T.u; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', T.u)
  const card = top.getByTestId('org-thread')
  // The newest box (the update) alone; his answer is the one other, counted; the note is in no box. The
  // line that opens the card whole is one line for both: its words, with the one dot for the unread note.
  await expect.poll(() => boxesOf(card).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')))).toEqual(['description'])
  const line = card.getByTestId('org-thread-earlier-answers')
  await expect(line).toHaveCount(1)
  await expect(line).toHaveText('1 earlier answer')
  await expect(line.getByTestId('org-thread-earlier-unread')).toBeVisible()
  await expect(line).toHaveAttribute('aria-label', '1 earlier answer; Earlier, 1 entry, 1 unread')
  await expectDotOnLine(line, line)
  await expect(card).not.toContainText(SEED.note)
  fs.mkdirSync(STILLS, { recursive: true })
  await top.screenshot({ path: `${STILLS}/compact-note.png` })
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(T.u))
  await boxesOf(card).first().getByTestId('org-thread-entry-ack').click()
  expect(((await sent).postDataJSON() as { ack_answers: Array<{ id: string }> }).ack_answers.map((x) => x.id)).toEqual(['description'])
  // The card above a chat greys the same way: the box stands greyed until the timer.
  await expect(boxesOf(card).first()).toHaveAttribute('data-ack-stay-box', '')
  await letGo(page)
  // Read: the card now draws only his answer, which stays open with its Acknowledge; nothing to count, nothing unread: no line.
  await expect.poll(() => boxesOf(card).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry'))), { timeout: 15_000 }).toEqual(['tm-00000000b1d1'])
  await expect(card.getByTestId('org-thread-earlier-answers')).toHaveCount(0)
  // One box, its note unread behind Earlier: the line reads "Earlier · 1" with the dot, and opens the card whole.
  for (let i = 0; i < 15 && (await top.getAttribute('data-thread-id')) !== T.v; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', T.v)
  const bean = top.getByTestId('org-thread')
  await expect.poll(() => boxesOf(bean).evaluateAll((els) => els.map((el) => el.getAttribute('data-entry')))).toEqual(['tm-00000000b1e1'])
  const only = bean.getByTestId('org-thread-earlier-answers')
  await expect(only).toHaveText('Earlier · 1')
  await expect(only.getByTestId('org-thread-earlier-unread')).toBeVisible()
  await expect(only).toHaveAttribute('aria-label', 'Earlier, 1 entry, 1 unread')
  await expectDotOnLine(only, only)
  expect((await only.boundingBox())!.y, 'the line is above the box, in sight').toBeLessThan((await boxesOf(bean).first().boundingBox())!.y)
  await top.screenshot({ path: `${STILLS}/compact-earlier.png` })
  await only.click()
  const whole = page.locator(`[data-testid="org-thread"][data-thread-id="${T.v}"]:not([data-copy])`).filter({ hasNot: page.getByTestId('org-thread-earlier-answers') })
  await expect(whole.first()).toBeVisible({ timeout: 15_000 })
  await expectEarlier(whole.first(), 1, 1)
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})

test('Earlier opens and closes, writes nothing, and its boxes have no Acknowledge', async ({ page, request }) => {
  const writes: string[] = []
  page.on('request', (r) => { if (r.method() === 'PATCH' && /\/threads\//.test(r.url())) writes.push(r.postData() ?? '') })
  const view = await openThreadsOnly(page, request, 1440)
  const a = cardIn(view, T.a)
  const toggle = a.getByTestId('org-thread-history')
  await expect(toggle).toHaveText('Earlier · 1')
  await expect(a.getByTestId('org-thread-earlier-boxes')).toHaveCount(0)
  await toggle.click()
  const earlier = a.getByTestId('org-thread-earlier-boxes')
  await expect(earlier.getByTestId('org-thread-entry')).toHaveCount(1)
  await expect(earlier.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await expect(earlier.getByTestId('org-thread-box-more')).toHaveCount(1)
  await expect(earlier.getByTestId('org-thread-bubble')).toHaveText('Is the gate primed?')
  await toggle.click()
  await expect(a.getByTestId('org-thread-earlier-boxes')).toHaveCount(0)
  expect(writes.filter((w) => w.includes('b0a'))).toEqual([])
  // No number, no You asked, no Follow up tag, no Still waiting row, no card-level Acknowledge.
  for (const id of Object.values(T)) {
    const card = cardIn(view, id)
    if (!(await card.count())) continue
    // K keeps the footer's one plain Acknowledge: no box of it has one (review round 1, M2).
    for (const gone of ['org-thread-asked', 'org-thread-message', 'org-thread-entry-waits', 'org-thread-ack', 'org-thread-desc-more']) {
      if (gone === 'org-thread-ack' && id === T.n) continue
      await expect(card.getByTestId(gone), `${id} ${gone}`).toHaveCount(0)
    }
    await expect(card.locator('.org-thread-n, .org-thread-via')).toHaveCount(0)
  }
})

test('a long answer is whole, nothing scrolls inside, the list scrolls as one; 1440 to 800 runs out nowhere', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const g = cardIn(view, T.g)
  const long = g.locator('[data-entry="tm-00000000b0e2"]')
  await long.scrollIntoViewIfNeeded()
  await expect(long.getByTestId('org-thread-reply')).toContainText('The last line of the long plan')
  expect(await long.getByTestId('org-thread-desc').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  await expect(long.locator('table')).toBeVisible()
  expect(await cutsIn(g)).toEqual([])
  // The wheel over the long box moves the list, never a box inside it.
  const scrolledFrom = await listTopOf(long)
  expect(scrolledFrom).toBeGreaterThanOrEqual(0)
  await long.hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(() => listTopOf(long)).toBeGreaterThan(scrolledFrom)
  for (const width of [1440, 1100, 800]) {
    await page.setViewportSize({ width, height: 900 })
    for (const id of [T.a, T.c, T.g]) {
      const card = cardIn(view, id)
      const over = await card.evaluate((root) => {
        const r = root.getBoundingClientRect()
        return [...root.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"], [data-testid="org-thread-bubble"], .org-thread-box-end')].filter((el) => { const b = el.getBoundingClientRect(); return b.right > r.right + 1 || b.left < r.left - 1 }).length
      })
      expect(over, `${id} at ${width}`).toBe(0)
      expect(await card.evaluate((root) => root.scrollWidth <= root.clientWidth + 1), `${id} at ${width}`).toBe(true)
    }
  }
})

test('Acknowledge on one box: only it goes behind Earlier, the others stay, also after a reload', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const a = cardIn(view, T.a)
  await expect(boxesOf(a)).toHaveCount(2)
  await expect(a.getByTestId('org-thread-entry-ack')).toHaveCount(2)
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(T.a))
  await boxesOf(a).first().getByTestId('org-thread-entry-ack').click()
  const body = (await sent).postDataJSON() as { ack_answers: Array<{ id: string }> }
  expect(body.ack_answers.map((x) => x.id)).toEqual(['tm-00000000b0a2'])
  // It greys in place, the other box live, until the timer lets it go.
  await expect(boxesOf(a).first()).toHaveAttribute('data-ack-stay-box', '')
  await expect(boxesOf(a)).toHaveCount(2)
  await letGo(page)
  await expect(boxesOf(a)).toHaveCount(1)
  await expect(boxesOf(a).first()).toHaveAttribute('data-entry', 'tm-00000000b0a3')
  await expect(a.getByTestId('org-thread-history')).toHaveText('Earlier · 2')
  await page.reload()
  const again = cardIn(panelOf(page).getByTestId('threads-only-view'), T.a)
  await expect(boxesOf(again)).toHaveCount(1, { timeout: 30_000 })
  await expect(again.getByTestId('org-thread-history')).toHaveText('Earlier · 2')
})

test('a decision is the first box with its buttons, the recommended one primary; a click sends it', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const d = cardIn(view, T.d)
  const first = boxesOf(d).first()
  await expect(first).toHaveAttribute('data-kind', 'decision')
  // Its words say what it decides, so no quiet "<name> asks" head (2026-12-08, round 2, B1: one decision box).
  await expect(first.getByTestId('org-thread-entry-head')).toHaveCount(0)
  await expect(first.getByTestId('org-thread-reply')).toContainText('Which day do we paint the fence?')
  const options = first.getByTestId('org-thread-options')
  await expect(options.getByRole('button')).toHaveCount(3)
  await expect(options.getByRole('button', { name: /Saturday morning/ })).toHaveClass(/btn-primary/)
  await expect(first.getByTestId('org-thread-entry-ack')).toHaveCount(0)
  // The follow-ups after it, each its own Acknowledge; the answer row keeps its box and Snooze, no second set of buttons.
  await expect(boxesOf(d)).toHaveCount(3)
  await expect(d.getByTestId('org-thread-entry-ack')).toHaveCount(2)
  await expect(d.getByTestId('org-thread-ask').getByTestId('org-thread-options')).toHaveCount(0)
  await expect(d.getByTestId('org-thread-follow-input')).toBeVisible()
  await options.getByRole('button', { name: /Saturday morning/ }).click()
  await expect.poll(async () => {
    const list = (await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads?: Array<{ id: string; messages: Array<{ text: string }> }> }
    return list.threads?.find((t) => t.id === T.d)?.messages.some((x) => x.text === 'Saturday morning') ?? false
  }, { timeout: 30_000 }).toBe(true)
})

test('Follow up typed in the box below comes back as a new box with his words', async ({ page, request }) => {
  const view = await openThreadsOnly(page, request, 1440)
  const c = cardIn(view, T.c)
  const input = c.getByTestId('org-thread-follow-input')
  await input.click()
  await page.keyboard.type('Bring the long ladder to the barn')
  await page.keyboard.press('Enter')
  // His Follow up read what the card showed (its one unread answer): the card greys whole in place (every
  // press stays, useAckStay.tsx), then at the timer goes back to work, in the folded Working group.
  const working = view.getByRole('button', { name: /^Working \d+$/ })
  await expect(c).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
  await letGo(page)
  await expect(c).toHaveCount(0, { timeout: 30_000 })
  await working.click()
  await unfold(c)
  await expect(c.getByTestId('org-thread-bubble').filter({ hasText: 'Bring the long ladder to the barn' })).toBeVisible({ timeout: 30_000 })
})

// Last: its session's chat message may be filed by the server, so it runs after every card above was read.
test('a click on his bubble shows that message in the chat beside the Threads', async ({ page, request }) => {
  // A task of his own with Threads on: its chat, and its Threads beside it (a lead keeps its Threads on the Org page).
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Barn roof ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  // His words, filed on the card as the chat gets them: the bubble's click finds them in the chat beside.
  const at = new Date().toISOString()
  const answerAt = new Date(Date.now() + 1_000).toISOString()
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: [{
    id: T.j, title: `The barn roof ${STAMP}`, titled: true, state: 'answered', createdAt: at, updatedAt: answerAt,
    messages: [{ id: 'tm-00000000b091', at, text: JUMP_WORDS, via: 'chat', readsNothing: true, answer: { text: 'Dry by noon; the gutters ran clear.', at: answerAt, part: true } }],
  }, {
    // An answer he read: no box has an Acknowledge, so the card keeps its own (state K) beside the chat too.
    id: T.p, title: `Gutters of the barn ${STAMP}`, titled: true, state: 'answered', createdAt: at, updatedAt: at,
    messages: [{ id: 'tm-00000000b092', at, text: 'Are the barn gutters clear?', via: 'chat', readAt: at, answer: { text: 'Clear since Tuesday.', at, part: true } }],
  }] }))
  // MOCK_PERSIST_TURNS: the mock CLI files each later turn as its transcript, so his words come back as a chat row.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `${START} MOCK_PERSIST_TURNS`, taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // His words, as a chat message of their own, once the start's turn has ended (sent sooner, the mock
  // takes them into that turn and files no line of his).
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()) as { session?: { turnEnds?: { last?: string } } }).session?.turnEnds?.last ?? '', { timeout: 60_000 }).not.toBe('')
  await send(request, 'post', `/api/v1/sessions/${sid}/messages`, { text: JUMP_WORDS })
  type Row = { role?: string; text?: string }
  await expect.poll(async () => {
    const rows = ((await (await request.get(`/api/sessions/${sid}/history`)).json()) as { messages?: Row[] }).messages ?? []
    return rows.some((r) => r.role === 'user' && (r.text ?? '').includes(JUMP_WORDS))
  }, { timeout: 60_000 }).toBe(true)
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const chat = panel.locator('.session-history')
  // His own row in the chat (not the answer that repeats his words).
  await expect(chat.locator('[data-msg-index]').filter({ has: page.locator('.session-msg-user') }).filter({ hasText: JUMP_WORDS }).first()).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible()
  const j = cardIn(pane, T.j)
  await expect(j).toBeVisible({ timeout: 30_000 })
  // Beside the chat his words are a button, its tip above the bubble, never over the answer (H), at 1440 and 800.
  const bubble = j.getByTestId('org-thread-bubble').first()
  await expect(bubble).toHaveAttribute('role', 'button')
  for (const width of [1440, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await bubble.scrollIntoViewIfNeeded()
    await bubble.hover()
    const tip = page.getByTestId('hover-tip')
    await expect(tip).toHaveText('Show this message in the chat')
    const tipBox = (await tip.boundingBox())!
    const bubbleBox = (await bubble.boundingBox())!
    expect(tipBox.y + tipBox.height, `the tip sits above the bubble at ${width}`).toBeLessThanOrEqual(bubbleBox.y + 1)
    fs.mkdirSync(STILLS, { recursive: true })
    await j.screenshot({ path: `${STILLS}/H-beside-chat-${width}-light.png`, animations: 'disabled' })
    await page.mouse.move(2, 2)
  }
  // K beside the chat (its Threads pane), at 1440 and 800: the box's Acknowledge, on the box's line.
  // Nothing in it for him: in its folded group (the pane groups by state), opened as he would.
  const p = cardIn(pane, T.p)
  for (let i = 0; i < 3 && !(await p.count()); i++) {
    const fold = pane.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
    if (await fold.count()) await fold.first().click()
  }
  await unfold(p)
  for (const width of [1440, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await p.scrollIntoViewIfNeeded()
    await expectFootAck(p, j.getByTestId('org-thread-entry-ack').first(), `beside the chat at ${width}`)
    await p.screenshot({ path: `${STILLS}/K-beside-chat-${width}-light.png`, animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await bubble.scrollIntoViewIfNeeded()
  await bubble.click()
  const lit = chat.locator('.user-messages-highlight')
  await expect(lit).toHaveCount(1)
  await expect(lit).toContainText(JUMP_WORDS)
  // The mark goes after a moment; the menu's Show in chat does the same.
  await expect(lit).toHaveCount(0, { timeout: 5_000 })
  await j.getByTestId('org-thread-box-more').first().click()
  await page.getByTestId('org-thread-box-menu').getByRole('menuitem', { name: 'Show in chat' }).click()
  await expect(lit).toHaveCount(1)
})

// With the live card on too (threads_card_stream; card-stream.ts): the words being written go in the
// box of his message they answer (card-stream-model.ts answeredByLive), or a box of their own with it,
// marked Writing; a folded card keeps its one line; the stored answer takes their place in the same
// box, the words never doubled or gone in any frame (main's rule: the answer signature or the server's word).
const LIVE_FIRST = `The seed beds ${STAMP} take thirty centimetres of soil:`
const LIVE_SECOND = 'one part sand to two parts compost, raked level.'
const liveSay = (gate: string) => `chunk-delay:60 stream-partial-say:${Buffer.from(['Here is where the beds stand.', '', '<walnut-card open="{thread}"/>', `${LIVE_FIRST} [[gate]]${LIVE_SECOND}`, '<walnut-card thread="{thread}" state="answered" title="Seed bed soil" latest="Thirty centimetres of soil"/>', '', 'Ask me about the frames next.'].join('\n')).toString('base64url')} gate:${gate}`

test('with the live card on: the words being written are in the box of his message, and the stored answer takes their place there', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const release = await holdServerFlags(request, walnutHome, { threads_kept_by_walnut: true, threads_card_stream: true })
  const gate = `${fixtureRoot}/boxes-stream-gate-${STAMP}`
  fs.rmSync(gate, { force: true })
  try {
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id
    made.push(task)
    await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: task })
    let sid = ''
    await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
    await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()) as { session?: { turnEnds?: { last?: string } } }).session?.turnEnds?.last ?? '', { timeout: 60_000 }).not.toBe('')
    await isolateUiPrefs(page)
    await pinPageFlags(page, [...ON, 'threads_card_stream'])
    await seedColumns(page, [sid])
    await loadHome(page)
    const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
    const pane = panel.getByTestId('session-threads-pane')
    await expect(pane).toBeVisible()

    // He asks; the reply opens its thread's words and the stream stops half way.
    const composer = mainComposer(panel)
    await composer.fill(liveSay(gate))
    await composer.press('Enter')
    const live = pane.locator('[data-testid="org-thread-entry"] [data-testid="org-thread-live"]')
    // The pane groups by state: the card his question opens may sit in a group that starts folded and
    // start folded itself (thread-fold-default.ts), so a group or a card still folded is opened as he would.
    await expect.poll(async () => {
      if (await live.count()) return true
      for (const head of await pane.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]').all()) await head.click().catch(() => {})
      for (const show of await pane.locator('li.org-thread-folded [data-testid="org-thread-show"]').all()) await show.click().catch(() => {})
      return false
    }, { timeout: 60_000 }).toBe(true)
    await expect(live).toContainText(LIVE_FIRST, { timeout: 60_000 })
    await expect(live).not.toContainText(LIVE_SECOND)
    const box = pane.locator('[data-testid="org-thread-entry"]:has([data-testid="org-thread-live"])')
    await expect(box.getByTestId('org-thread-live-writing')).toHaveText('Writing')
    // In the box of his message: his words once, in that box; the card without boxes' live entry is not drawn.
    await expect(box.getByTestId('org-thread-bubble')).toHaveCount(1)
    await expect(pane.getByTestId('org-thread-bubble')).toHaveCount(1)
    await expect(pane.locator('[data-testid="org-thread-entries"] [data-testid="org-thread-live"]')).toHaveCount(0)
    await expect(pane).not.toContainText('walnut-c')
    const card = pane.locator('[data-testid="org-thread"]:has([data-testid="org-thread-live"])')
    const id = (await card.getAttribute('data-thread-id'))!
    fs.mkdirSync(STILLS, { recursive: true })
    await card.screenshot({ path: `${STILLS}/L-live-in-box-1440-light.png`, animations: 'disabled' })

    // Folded while written: its one line, the quiet Writing mark, no words drawn under it.
    await card.getByTestId('org-thread-close').click()
    const line = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
    await expect(line.getByTestId('org-thread-folded')).toBeVisible()
    await expect(line.getByTestId('org-thread-folded-writing')).toHaveText('Writing')
    await expect(pane.getByTestId('org-thread-live')).toHaveCount(0)
    const words = line.getByTestId('org-thread-title')
    await expect(words).toBeVisible()
    expect(await words.evaluate((el) => { const lh = parseFloat(getComputedStyle(el).lineHeight) || 20; return el.getBoundingClientRect().height <= lh * 1.5 }), 'one line').toBe(true)
    await line.getByTestId('org-thread-show').click()
    await expect(live).toContainText(LIVE_FIRST)

    // The stream goes on to its end line: from here on every change and frame counts the words in the pane.
    // The row's key (data-entry): the stored answer must come in the row of the same key, so React keeps it
    // within the card (the card itself may move to another group as its state changes, main's list rule).
    const liveKey = await box.getAttribute('data-entry')
    expect(liveKey, 'the live box is keyed by his message').toMatch(/^tm-/)
    await pane.evaluate((root, first) => {
      const w = window as unknown as { __seen: number[] }
      w.__seen = []
      const count = () => (root.textContent ?? '').split(first).length - 1
      new MutationObserver(() => w.__seen.push(count())).observe(root, { childList: true, subtree: true, characterData: true })
      const frame = () => { w.__seen.push(count()); requestAnimationFrame(frame) }
      requestAnimationFrame(frame)
    }, LIVE_FIRST)
    fs.writeFileSync(gate, 'open')
    const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
    await expect(own.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
    await expect(own).toContainText(LIVE_SECOND, { timeout: 30_000 })
    await expect(own.getByTestId('org-thread-live-writing')).toHaveCount(0)
    const text = (await own.textContent()) ?? ''
    expect(text.split(LIVE_FIRST).length - 1, 'the words are on the card once').toBe(1)
    expect(text).not.toContain('Here is where the beds stand.')
    const seen = await page.evaluate(() => (window as unknown as { __seen: number[] }).__seen)
    expect(seen.length).toBeGreaterThan(10)
    expect(Math.max(...seen), 'never doubled').toBe(1)
    expect(Math.min(...seen), 'never gone').toBe(1)
    // The stored answer is in the row of the same key as the live words were.
    await expect(own.locator(`[data-testid="org-thread-entry"][data-entry="${liveKey}"]`)).toContainText(LIVE_SECOND)
    await own.screenshot({ path: `${STILLS}/L-stored-in-box-1440-light.png`, animations: 'disabled' })
    expect(errors).toEqual([])
  } finally {
    fs.rmSync(gate, { force: true })
    await release(request)
  }
})
