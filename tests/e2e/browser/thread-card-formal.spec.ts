/**
 * A thread card reads as a formal thread (experiment threads_conversation_status): like a task, it
 * has a title, a TLDR and a description hidden by default, and under them the conversations, older at
 * the top, newer at the bottom, earlier ones loaded on request. A bold title, one small grey line and
 * a few old boxes are not enough to show that structure.
 *
 * On the Threads page (a lead's own cards and a thread of its task below) and on a task's own Threads
 * tab beside its chat, for an opened FYI with several old boxes (its summary read), a task-opened
 * card waiting on the user's decision (a long opener and summary, its own description field) and a closed
 * copy, every folded row first and then every card opened:
 *  1. a folded row draws the title and a line under it;
 *  2. an open card's head draws the title and ONE TLDR (never a second, grey latest line);
 *  3. its Description row is folded by default, above the conversations, and its words, opened, are
 *     no box's words (nothing read twice); it is the thread's own description field alone: the FYI,
 *     with none, has no row, its read summary drawn once, as its box;
 *  4. its conversations are ONE time line, oldest first, read or not, with Load earlier above them
 *     holding only boxes older than every box shown; pressing it shows them above, the boxes shown
 *     where they were on screen, the same control turned to "Hide earlier" with the focus on it
 *     (`mixed`: a card with a read reply newer than an unread one); pressed again it folds them, the
 *     boxes shown still where they were, the focus still on it, so opening them can be undone;
 *  5. in the lean room above a chat the TLDR is one line cut short;
 *  6. the head's TLDR is never read again as a box's opening: a newest
 *     answer that opens with the stored latest draws from its next sentence on; one that is only that
 *     line keeps its words while the head takes another line; its folded row keeps the latest.
 * The chat card is covered by tests/web/thread-formal-guard.test.ts. Invented garden data.
 *
 * FORMAL_SHOTS names where the stills go (<FORMAL_LABEL>-<card>[-pane].png); each is taken before the
 * checks, so a build without the change still leaves its "before" picture.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Cold frame ${STAMP}`
const SHOTS = process.env.FORMAL_SHOTS ?? 'test-results/formal'
const LABEL = process.env.FORMAL_LABEL ?? 'after'
/** The thread switches with every experiment on, so the card draws with all of them combined. */
const FLAGS = [
  'every_experiment', 'threads_conversation_status', 'threads_ack_stays', 'threads_box_input', 'threads_card_boxes',
  'threads_fold_by_state', 'threads_layers', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up',
  'threads_reply_is_card', 'threads_reply_tag', 'threads_ack_every_card',
]
const ON = Object.fromEntries(FLAGS.map((f) => [f, true]))
const T = { fyi: 'th-00000000f101', decide: 'th-00000000f102', below: 'th-00000000f103', closed: 'th-00000000f104', mixed: 'th-00000000f105', explicit: 'th-00000000f106' }
const T2 = { fyi: 'th-00000000f201', decide: 'th-00000000f202', below: 'th-00000000f203', closed: 'th-00000000f204', mixed: 'th-00000000f205', explicit: 'th-00000000f206' }
/** Read and unread across times: the newest reply alone is acknowledged, an older one is still unread. */
const MIXED = { title: `Where the rhubarb goes ${STAMP}`, latest: 'The rhubarb moves to the shady corner', summary: 'The rhubarb crown moves to the shady corner by the shed in March.' }
const FYI = {
  title: `Which tomatoes go in the cold frame ${STAMP}?`,
  latest: 'Three kinds chosen for the cold frame',
  summary: 'Three kinds go in the cold frame: two cherry and one plum. The frame gets its lid at night until the middle of May, and the plum one gets the warm corner by the wall.',
}
const ASK = `Should we net the strawberry bed before the blackbirds find it ${STAMP}?`
const OPENER = 'The strawberries on the south bed are turning red, and the blackbirds came twice this week to look at them. '.repeat(3)
  + 'Last June they took about half the crop in four days, so a net needs to go on before the first ripe ones.'
const SUMMARY = 'Two nets fit the bed: a fine 2 cm mesh at 18 euros that also keeps the thrushes off, and a coarse 5 cm one at 9 euros. '
  + 'The fine one is easier to lift for picking and lasts about five seasons. '.repeat(2) + 'I recommend the fine one.'
const OWN_DESCRIPTION = 'Netting for the strawberry bed on the south side before the fruit ripens.'
/** Opened explicitly (thread_create: title, TLDR, description): its opener is its description's words, read (2026-12-18: no Description row). */
const EXPLICIT = { title: `Sow the broad beans ${STAMP}`, latest: 'Broad beans go under the fleece this week', description: 'The broad beans go in under the fleece on the east bed this week, two rows thirty centimetres apart.' }
/** 6. Its latest is word for word its newest answer's first sentence (ECHO), or the whole of it (ONLY). */
const E = { echo: 'th-00000000f107', only: 'th-00000000f108' }
const ECHO = { title: `Seal the cold frame ${STAMP}`, latest: 'The felt strip is on the frame', rest: 'It closes the front gap, so the lid sits tight.', summary: 'The frame is sealed on every side.' }
const ONLY = { title: `Wash the seed trays ${STAMP}`, latest: 'The seed trays are washed', summary: 'All twelve seed trays are washed and stacked by the shed.' }
const CLOSED = { title: `Mend the cold frame lid ${STAMP}`, latest: 'The lid hinge is mended', summary: 'The lid hinge is mended with a new brass pin. It closes flat again.' }
const made: string[] = []
const ids = { lead: '', below: '', task: '', taskBelow: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, ON)
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sow the beans ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Strawberry crew ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Frame beds ${STAMP}`, project: `Frame beds ${STAMP}`, source: 'local' })).task.id
  made.push(ids.task)
  ids.taskBelow = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Berry crew ${STAMP}`, project: `Frame beds ${STAMP}`, source: 'local', parent_task_id: ids.task })).task.id
  made.push(ids.taskBelow)
  for (const id of [ids.lead, ids.below, ids.task, ids.taskBelow]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  type A = { text: string; minAgo: number }
  /** His message with its answer; `read`: he read it (behind Earlier on a boxed card). */
  const m = (id: string, minAgo: number, text: string, a: A, read: boolean) => ({
    id, at: at(minAgo), text, via: 'chat', answer: { text: a.text, at: at(a.minAgo) }, ...(read ? { readAt: at(a.minAgo - 1) } : { readsNothing: true }),
  })
  // His opened FYI: three old conversations he read, two new answers, and a summary he read (its own Acknowledge).
  const fyi = (id: string, n: string) => ({
    id, title: FYI.title, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(30), reply: FYI.summary, replyAt: at(30), entriesRead: { description: at(30) },
    latest: FYI.latest, latest_at: at(30),
    messages: [
      m(`tm-0000000${n}a1`, 180, 'Which tomato seeds came in the post?', { text: 'Two cherry kinds and a plum one.', minAgo: 178 }, true),
      m(`tm-0000000${n}a2`, 160, 'Do they all fit in the frame?', { text: 'Yes, nine pots in three rows.', minAgo: 158 }, true),
      m(`tm-0000000${n}a3`, 140, 'When do they go in?', { text: 'In the second week of April.', minAgo: 138 }, true),
      m(`tm-0000000${n}a4`, 60, 'Is the frame lid tight?', { text: 'Tight on three sides; the front gap gets a strip of felt.', minAgo: 50 }, false),
      m(`tm-0000000${n}a5`, 59, 'And the watering?', { text: 'A can every second morning, more once they flower.', minAgo: 40 }, false),
    ],
  })
  // A task opened it, it waits on the user's decision: its title its ask, a long opener and summary, its own description field.
  const decide = (id: string, title: string, min: number) => ({
    id, title, titled: true, state: 'needs', ask: title, createdAt: at(min + 10), updatedAt: at(min), needsAt: at(min), reply: SUMMARY, replyAt: at(min),
    description: OWN_DESCRIPTION, opener: { text: OPENER, at: at(min + 10), from: 'node', by: 'agent' }, messages: [], user_kind: 'user_own', user_kind_why: 'Only the user can pick the shed colour.',
  })
  // Read and unread across times: the oldest read (hidden behind Load earlier), then an unread one, then the
  // newest, read (acknowledged alone): drawn after the unread one, in its place, never above it.
  const mixed = (id: string, n: string) => ({
    id, title: MIXED.title, titled: true, state: 'answered', createdAt: at(130), updatedAt: at(70), reply: MIXED.summary, replyAt: at(70), entriesRead: { description: at(70) },
    latest: MIXED.latest, latest_at: at(70),
    messages: [
      m(`tm-0000000${n}m1`, 120, 'Does rhubarb like shade?', { text: 'Half shade suits it well.', minAgo: 118 }, true),
      m(`tm-0000000${n}m2`, 100, 'How deep does the crown go?', { text: 'Just under the soil, five centimetres at most.', minAgo: 95 }, false),
      // Read by his Acknowledge alone: a message that reads nothing before it (never a reaction to the 100-min answer).
      { ...m(`tm-0000000${n}m3`, 80, 'Can it move in March?', { text: 'Yes, before the leaves open.', minAgo: 78 }, true), readsNothing: true },
    ],
  })
  // A closed copy, all read.
  const closed = (id: string, n: string) => ({
    id, title: CLOSED.title, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(250), reply: CLOSED.summary, replyAt: at(250), entriesRead: { description: at(250) },
    latest: CLOSED.latest, latest_at: at(250), closed: { how: 'acked', at: at(240), by: 'human' },
    messages: [m(`tm-0000000${n}c1`, 290, 'Is the lid hinge broken?', { text: 'The pin fell out; a new one is on order.', minAgo: 280 }, true)],
  })
  // Opened explicitly: its description written as its opener too, the opener read, one read conversation after it.
  const explicit = (id: string, n: string) => ({
    id, title: EXPLICIT.title, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(85), latest: EXPLICIT.latest, latest_at: at(85),
    description: EXPLICIT.description, opener: { text: EXPLICIT.description, at: at(90), from: 'node', by: 'agent' }, entriesRead: { opener: at(90) },
    messages: [m(`tm-0000000${n}e1`, 88, 'Which bed?', { text: 'The east bed, by the fence.', minAgo: 86 }, true)],
  })
  // 6. Its latest written with its newest answer, which he has not read; a summary he read, as his FYI's.
  const echo = (id: string, x: { title: string; latest: string; summary: string }, answer: string, n: string) => ({
    id, title: x.title, titled: true, state: 'answered', createdAt: at(70), updatedAt: at(10), reply: x.summary, replyAt: at(12), entriesRead: { description: at(12) },
    latest: x.latest, latest_at: at(10),
    messages: [m(`tm-0000000${n}${id.slice(-1)}x`, 15, 'How is it going?', { text: answer, minAgo: 10 }, false)],
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  for (const [own, below, x, n] of [[ids.lead, ids.below, T, '1'], [ids.task, ids.taskBelow, T2, '2']] as const) {
    writeLeadThreads(walnutHome, own, [fyi(x.fyi, n), decide(x.decide, ASK, 20), closed(x.closed, n), mixed(x.mixed, n), explicit(x.explicit, n),
      ...(n === '1' ? [echo(E.echo, ECHO, `${ECHO.latest}. ${ECHO.rest}`, n), echo(E.only, ONLY, `${ONLY.latest}.`, n)] : [])])
    writeLeadThreads(walnutHome, below, [decide(x.below, `Net the blueberries before the thrushes come ${STAMP}?`, 15)])
  }
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

/** Every group opened, as he opens them; the folded "in progress" line too. */
async function unfold(root: Locator): Promise<void> {
  await expect(root.locator('section[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  for (let i = 0; i < 12; i++) {
    const shut = root.locator('section[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  const hidden = root.getByTestId('org-threads-hidden')
  if ((await hidden.count()) && (await hidden.first().getAttribute('aria-expanded')) !== 'true') await hidden.first().click()
}

const isFolded = async (card: Locator) => (await card.getAttribute('data-user-folded')) === 'true'

/** A folded card opens with a click on its Show, as he opens it. */
async function opened(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (!(await isFolded(card))) return
  const show = card.getByRole('button', { name: 'Show', exact: true })
  if (await show.count()) await show.first().click()
  else await card.getByTestId('org-thread-folded-words').click()
  await expect(card.getByTestId('org-thread-head').or(card.getByTestId('org-thread-popped')).first()).toBeVisible({ timeout: 15_000 })
}

/** A card folded to its one line, by his × when its word did not fold it. */
async function folded(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await isFolded(card)) return
  await card.getByTestId('org-thread-close').first().click()
  await expect(card).toHaveAttribute('data-user-folded', 'true', { timeout: 15_000 })
}

async function still(page: Page, card: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.scrollIntoViewIfNeeded()
  // Its head below the list's sticky bars (the search bar of the narrow side panel), never under them.
  await card.evaluate((el) => {
    let box: HTMLElement | null = el.parentElement
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    if (!box) return
    const bars = [...box.querySelectorAll<HTMLElement>('*')].filter((x) => getComputedStyle(x).position === 'sticky' && !x.contains(el))
    const under = Math.max(box.getBoundingClientRect().top, ...bars.map((x) => x.getBoundingClientRect().bottom))
    const top = el.getBoundingClientRect().top
    if (top < under + 8) box.scrollTop -= under + 8 - top
  })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await card.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' })
}

/** 1. A folded row: the title and a line under it. */
async function foldedRowOf(card: Locator, title: string): Promise<void> {
  await expect(card.getByTestId('org-thread-title').first()).toHaveText(title)
  const line = card.getByTestId('org-thread-latest')
  await expect(line, 'a folded row draws a line under its title').toHaveCount(1)
  expect((await line.innerText()).trim().length).toBeGreaterThan(0)
}

/**
 * 2 to 4 on an open card. `description`: the words its Description must hold, null to take any it has,
 * false for none; `once`: words drawn in exactly one box of the conversations (with Load earlier pressed).
 */
async function formalOf(card: Locator, title: string, opts: { description?: string | null | false; once?: string; earlier?: boolean; order?: { shown: string[]; loaded: string[] } } = {}): Promise<void> {
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByTestId('org-thread-title').first()).toHaveText(title)
  // 2. One TLDR, not the title, and no grey latest line beside it.
  const tldr = card.getByTestId('org-thread-tldr')
  await expect(tldr, 'the head draws one TLDR').toHaveCount(1)
  const line = (await tldr.innerText()).trim()
  expect(line.length).toBeGreaterThan(0)
  expect(line.toLowerCase()).not.toBe(title.toLowerCase())
  await expect(card.getByTestId('org-thread-latest'), 'a second, grey line under the head').toHaveCount(0)
  // 3. The Description: folded by default, above the conversations, its words no box's.
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  let said: string | null = null
  const row = card.getByTestId('org-thread-description-row')
  if (opts.description === false) await expect(row, 'a thread with no description of its own draws no Description row').toHaveCount(0)
  else if (opts.description !== undefined && opts.description !== null) await expect(row, 'the card draws its Description row').toHaveCount(1)
  if (await row.count()) {
    const toggle = row.getByTestId('org-thread-description-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(card.getByTestId('org-thread-description'), 'the Description is open by default').toHaveCount(0)
    const ground = card.getByTestId('org-thread-boxes')
    if (await ground.count()) expect(await row.evaluate((r, g) => !!(r.compareDocumentPosition(g!) & Node.DOCUMENT_POSITION_FOLLOWING), await ground.elementHandle()), 'the Description is above the conversations').toBe(true)
    await toggle.click()
    const words = (await card.getByTestId('org-thread-description').innerText()).trim()
    if (opts.description) expect(words).toBe(opts.description)
    await toggle.click()
    await expect(card.getByTestId('org-thread-description')).toHaveCount(0)
    said = flat(words)
    for (const b of (await card.getByTestId('org-thread-entry').allInnerTexts()).map(flat)) expect(b.includes(said), `the Description is drawn as a box too: ${b}`).toBe(false)
  }
  // 4. ONE time line, oldest first, read or not, Load earlier above them.
  const open = card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
  const every = card.locator('[data-testid="org-thread-boxes"] > ol > [data-testid="org-thread-entry"]')
  const timeLine = async () => (await every.evaluateAll((els) => els.map((e) => e.getAttribute('data-at') ?? ''))).filter(Boolean)
  const times = await timeLine()
  expect(times, 'the conversations drawn are one time line, oldest first').toEqual([...times].sort())
  if (opts.order) expect(await every.evaluateAll((els) => els.map((e) => e.getAttribute('data-entry'))), 'the boxes drawn, in time order').toEqual(opts.order.shown)
  const load = card.getByTestId('org-thread-history')
  if (opts.earlier) await expect(load, 'the card hides its earlier conversations behind Load earlier').toHaveCount(1)
  if (!(await load.count())) return
  await expect(load).toContainText('Load earlier')
  await expect(load).toHaveAttribute('aria-expanded', 'false')
  if (await open.count()) expect(await load.evaluate((l, o) => !!(l.compareDocumentPosition(o!) & Node.DOCUMENT_POSITION_FOLLOWING), await open.first().elementHandle()), 'Load earlier is above the conversations').toBe(true)
  // Load earlier counts only the boxes it hides (older than every box shown).
  if (opts.order) await expect(load.getByTestId('org-thread-count')).toHaveText(String(opts.order.loaded.length - opts.order.shown.length))
  // His press: the earlier ones above, the open ones where they were on screen, the same control turned, his focus on it.
  const hiddenCount = (await load.getByTestId('org-thread-count').innerText()).trim()
  const before = (await open.count()) ? (await open.first().boundingBox())!.y : null
  await load.click()
  const earlier = card.getByTestId('org-thread-earlier-boxes')
  await expect(earlier).toBeVisible()
  await expect(load, 'Load earlier stays drawn once pressed, to fold them again').toHaveCount(1)
  await expect(load).toHaveAttribute('aria-expanded', 'true')
  await expect(load).toContainText(`Hide earlier \u00b7 ${hiddenCount}`)
  await expect(load, 'his focus stays on the control he pressed, not on the page').toBeFocused()
  const loaded = await timeLine()
  expect(loaded, 'loaded, the whole line is oldest first').toEqual([...loaded].sort())
  if (opts.order) expect(await every.evaluateAll((els) => els.map((e) => e.getAttribute('data-entry'))), 'loaded, the boxes in time order').toEqual(opts.order.loaded)
  if (before !== null) {
    await card.page().evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const after = (await open.first().boundingBox())!.y
    expect(Math.abs(after - before), `the open conversations moved ${after - before} px when earlier ones loaded`).toBeLessThanOrEqual(1)
    expect(await earlier.evaluate((e, o) => !!(e.compareDocumentPosition(o!) & Node.DOCUMENT_POSITION_FOLLOWING), await open.first().elementHandle()), 'the earlier ones are above the open ones').toBe(true)
  }
  const earlierTimes = (await earlier.locator('> [data-testid="org-thread-entry"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-at') ?? ''))).filter(Boolean)
  expect(earlierTimes, 'the earlier conversations are oldest first').toEqual([...earlierTimes].sort())
  if (said) for (const b of (await earlier.getByTestId('org-thread-entry').allInnerTexts()).map(flat)) expect(b.includes(said), `the Description is drawn behind Earlier too: ${b}`).toBe(false)
  const once = opts.once
  if (once) expect((await every.allInnerTexts()).map(flat).filter((b) => b.includes(flat(once))), 'its words drawn once, in a box').toHaveLength(1)
  // His second press folds them again by the same control: gone, what he reads where it was, his focus still on it.
  // In view first, so the click itself scrolls nothing between the two reads. What stays put is what he
  // reads: the first open box while it is in view at his press, else (the loaded ones taller than the
  // view) the control he pressed (thread-card-boxes.tsx foldEarlier); one of the two never moves.
  // Well inside the view, clear of the list's bar: from under it the press itself scrolls the list first, and that is no move of the page.
  await load.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const first = (await open.count()) ? open.first() : null
  const y = async (l: Locator | null) => (l ? (await l.boundingBox())!.y : 0)
  // Measured, not guessed: the button's scroller, and every scroll the page itself writes to it during the
  // fold (a keeper's or the card's own): with none, a change of its scrollTop is the browser's alone.
  const scrollOf = () => load.evaluate((el) => {
    let n = el.parentElement
    while (n && !(n.scrollHeight - n.clientHeight > 0.5 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement
    const box = n ?? document.scrollingElement!
    const view = n ? n.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
    const top = el.getBoundingClientRect().top
    return { scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight, top, inView: top >= view.top && el.getBoundingClientRect().bottom <= view.bottom }
  })
  await load.evaluate((el) => {
    let n = el.parentElement
    while (n && !(n.scrollHeight - n.clientHeight > 0.5 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement
    const box = (n ?? document.scrollingElement!) as HTMLElement & { __writes?: string[] }
    const writes: string[] = (box.__writes = [])
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(box, 'scrollTop', { configurable: true, get() { return desc.get!.call(this) }, set(v: number) { writes.push(`scrollTop=${v}`); desc.set!.call(this, v) } })
    for (const k of ['scrollTo', 'scrollBy'] as const) {
      const f = box[k].bind(box) as (...a: unknown[]) => void
      ;(box as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { writes.push(`${k}(${JSON.stringify(a)})`); f(...a) }
    }
  })
  const boxBefore = await y(first)
  const cardEnd = () => card.evaluate((el) => el.getBoundingClientRect().bottom)
  const endBefore = await cardEnd()
  const loadBefore = await y(load)
  const sBefore = await scrollOf()
  await load.click()
  await expect(earlier, 'Hide earlier folds the earlier ones back').toHaveCount(0)
  await expect(load).toHaveAttribute('aria-expanded', 'false')
  await expect(load).toContainText(`Load earlier · ${hiddenCount}`)
  await expect(load, 'his focus stays on the control after the fold').toBeFocused()
  await card.page().evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const boxMoved = (await y(first)) - boxBefore
  const loadMoved = (await y(load)) - loadBefore
  const endMoved = (await cardEnd()) - endBefore
  const sAfter = await scrollOf()
  const writes = await load.evaluate((el) => {
    let n = el.parentElement
    while (n && !(n.scrollHeight - n.clientHeight > 0.5 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement
    const box = (n ?? document.scrollingElement!) as HTMLElement & { __writes?: string[] }
    const w = box.__writes ?? []
    delete (box as unknown as Record<string, unknown>).scrollTop
    delete (box as unknown as Record<string, unknown>).scrollTo
    delete (box as unknown as Record<string, unknown>).scrollBy
    return w
  })
  const measured = `before ${JSON.stringify(sBefore)}, after ${JSON.stringify(sAfter)}, page writes ${JSON.stringify(writes)}; the open conversations ${boxMoved} px, the control ${loadMoved} px, the card's end ${endMoved} px`
  console.log(`[loadfold] ${measured}`)
  if (Math.min(first ? Math.abs(boxMoved) : Infinity, Math.abs(loadMoved)) > 1) {
    // The one move allowed: the browser's clamp (measured 2026-12-21: 2408 to 2173, the new end, the button
    // down 235 px). The list got shorter than its scrollTop plus its height allows, so the scroller's top
    // came down to its new end and the button moved down by exactly that; no code can hold a place past
    // the list's end. A write of the page's then may only name that end (the card's own hold, its half a
    // pixel of drift: measured scrollTop=2173.5), never move it elsewhere. The button stays in view.
    const end = Math.max(0, sAfter.scrollHeight - sAfter.clientHeight)
    // Where the control cannot be held (the list's new end is over its scrollTop), the page may keep all under the folded ones still instead:
    // the card's end and the cards below it, to the pixel (2026-12-31: 276 px folded, the list up by 276, its end 24 px off).
    if (sBefore.scrollTop > end + 1 && Math.abs(endMoved) <= 1) {
      expect(sAfter.inView, `the button left the view: ${measured}`).toBe(true)
      return
    }
    for (const w of writes) {
      const m = /^scrollTop=(-?[\d.]+)$/.exec(w)
      expect(m && Math.abs(Number(m[1]) - end) <= 1, `the page wrote a scroll other than to the list's end (${w}): ${measured}`).toBe(true)
    }
    expect(Math.abs(sAfter.scrollTop - Math.min(sBefore.scrollTop, end)), `not the clamp: ${measured}`).toBeLessThanOrEqual(1)
    expect(Math.abs(loadMoved - (sBefore.scrollTop - sAfter.scrollTop)), `the button moved by more than the clamp: ${measured}`).toBeLessThanOrEqual(1)
    expect(sAfter.inView, `the button left the view on the clamp: ${measured}`).toBe(true)
  }
}

async function checkAll(page: Page, root: Locator, x: typeof T, suffix: string, n: string): Promise<void> {
  await unfold(root)
  // Folded first: the closed copy by its × (or its word), then its row's title and line.
  const closedCard = cardIn(root, x.closed)
  await folded(closedCard)
  await still(page, closedCard, `${LABEL}-folded${suffix}`)
  for (const id of Object.values(x)) if (await isFolded(cardIn(root, id))) await foldedRowOf(cardIn(root, id), id === x.fyi ? FYI.title : id === x.closed ? CLOSED.title : id === x.decide ? ASK : id === x.mixed ? MIXED.title : id === x.explicit ? EXPLICIT.title : `Net the blueberries before the thrushes come ${STAMP}?`)
  for (const id of Object.values(x)) await opened(cardIn(root, id))
  await still(page, cardIn(root, x.fyi), `${LABEL}-fyi${suffix}`)
  await still(page, cardIn(root, x.decide), `${LABEL}-decision${suffix}`)
  await still(page, cardIn(root, x.mixed), `${LABEL}-mixed${suffix}`)
  // No description of its own: no row; the summary he read stays a box of its own, drawn once (2026-12-19).
  await formalOf(cardIn(root, x.fyi), FYI.title, { description: false, once: FYI.summary, earlier: true })
  await formalOf(cardIn(root, x.decide), ASK, { description: null })
  await formalOf(cardIn(root, x.below), `Net the blueberries before the thrushes come ${STAMP}?`, { description: null })
  await formalOf(cardIn(root, x.closed), CLOSED.title, { description: null })
  // Opened explicitly, its description its read opener: the row (folded), and that opener no box of the conversations.
  await formalOf(cardIn(root, x.explicit), EXPLICIT.title, { description: EXPLICIT.description })
  await expect(cardIn(root, x.explicit).locator('[data-testid="org-thread-entry"][data-entry="opener"]'), 'the read opener says the Description again').toHaveCount(0)
  // Read 120 min ago (hidden), unread 100 min ago, read 80 min ago (only the newest reply is acknowledged): 100 above 80.
  const k = (c: string) => `tm-0000000${n}${c}`
  // Its read summary (70 min ago) is its newest box, in its place on the line.
  await formalOf(cardIn(root, x.mixed), MIXED.title, { description: false, once: MIXED.summary, earlier: true, order: { shown: [k('m2'), k('m3'), 'description'], loaded: [k('m1'), k('m2'), k('m3'), 'description'] } })
}

test('the Threads page: every card a formal thread, title, TLDR, Description folded, then its conversations oldest first', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await checkAll(page, detail, T, '', '1')
  // 6. The head's TLDR is never read again as the opening of the box under it.
  const box = (card: Locator, id: string) => card.locator(`[data-testid="org-thread-entry"][data-entry="tm-00000001${id.slice(-1)}x"]`)
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const echoCard = cardIn(detail, E.echo)
  await opened(echoCard)
  await expect(echoCard.getByTestId('org-thread-tldr')).toHaveText(ECHO.latest)
  await expect(box(echoCard, E.echo)).toContainText(ECHO.rest)
  await still(page, echoCard, `${LABEL}-echo`)
  expect(flat(await box(echoCard, E.echo).innerText()), 'the box opens with the head\'s TLDR again').not.toContain(ECHO.latest)
  // Only that line: the box keeps its words, the head takes another line; folded, the row keeps the latest.
  const onlyCard = cardIn(detail, E.only)
  await opened(onlyCard)
  await expect(box(onlyCard, E.only)).toContainText(ONLY.latest)
  const onlyTldr = onlyCard.getByTestId('org-thread-tldr')
  const head = (await onlyTldr.count()) ? flat(await onlyTldr.innerText()) : ''
  expect(head.replace(/\.$/, ''), 'the head reads the box\'s only words again').not.toBe(ONLY.latest)
  await folded(onlyCard)
  await expect(onlyCard.getByTestId('org-thread-latest')).toHaveText(ONLY.latest)
  expect(errors).toEqual([])
})

test('a task\'s own Threads tab beside its chat (the side panel width): the same', async ({ page, request }) => {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread'])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  test.info().annotations.push({ type: 'pane-width', description: String(Math.round((await pane.boundingBox())?.width ?? 0)) })
  await checkAll(page, pane, T2, '-pane', '2')
})

test('above the chat, in the lean room: the TLDR is one line cut short', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...ON, top_thread: true }, [])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const top = panel.getByTestId('top-thread')
  const pos = top.getByTestId('top-thread-pos')
  await expect(pos).toHaveText(/^\d+ \/ \d+$/, { timeout: 30_000 })
  const total = Number((await pos.textContent())!.split('/')[1])
  for (let i = 0; i < total && (await top.getAttribute('data-thread-id')) !== T2.decide; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', T2.decide)
  const room = panel.getByTestId('session-top')
  let lean = false
  for (const height of [900, 840, 800, 760, 720, 680, 640, 600, 560, 520, 480]) {
    await page.setViewportSize({ width: 1280, height })
    await page.waitForTimeout(400)
    if ((await room.getAttribute('data-room')) === 'lean') { lean = true; break }
  }
  expect(lean, 'the top of the chat reached the lean room').toBe(true)
  const tldr = top.getByTestId('org-thread-tldr').first()
  await expect(tldr).toBeVisible()
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await room.screenshot({ path: `${SHOTS}/${LABEL}-lean.png`, animations: 'disabled' })
  const look = await tldr.evaluate((el) => { const cs = getComputedStyle(el); return { ws: cs.whiteSpace, to: cs.textOverflow, h: el.getBoundingClientRect().height, lh: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5, cut: el.scrollWidth > el.clientWidth } })
  expect(look.ws, 'the TLDR wraps in the lean room').toBe('nowrap')
  expect(look.to).toBe('ellipsis')
  expect(look.h, 'the TLDR takes more than one line in the lean room').toBeLessThanOrEqual(look.lh * 1.2)
  test.info().annotations.push({ type: 'lean-tldr-cut', description: String(look.cut) })
})
