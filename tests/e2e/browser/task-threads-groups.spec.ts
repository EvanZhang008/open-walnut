/**
 * A task's own Threads group by state as the Org page does (web/src/components/org/thread-list-place.ts),
 * in both its views: the pane beside its chat (SessionThreadsPane) and Threads only (ThreadsOnlyView).
 * A task's Threads had drawn one flat list, so a Waiting card stood right above the cards he had to read
 * with no head between them.
 *
 * The task keeps Threads in every state (Needs you; two answered and unread; working; waiting; snoozed;
 * closed; one in Pending triage; one watched) and has one team task below it whose decision pops up to
 * it. Production's switches are set, on the server and pinned on the page (threads_fold_by_state on).
 * In BOTH views:
 *  1. the group heads come in the Org page's order with their counts, what he decides and what he reads under
 *     one head, Needs you, newest first (thread-groups.ts headOf); no card of one state stands
 *     between cards of another; Needs you open, the rest folded;
 *  2. a fold and an unfold are kept over a reload;
 *  3. the source chips (All / This task / the team task) filter before grouping, and the heads count
 *     what is shown;
 *  4. the heads, counts and folded lines fit: the pane at 360, 480 and 720 px, Threads only at 1440
 *     and 800 windows; light and dark stills (TG_STILLS, TG_LABEL names them before or after).
 * In the pane: an Acknowledge greys the card, it stays, then leaves its group; a Follow up from a
 * box; a new answer arriving enters Needs you first and nothing in view moves. The feed's rules in the
 * grouped pane (useFeedHold.ts): a new card waits behind one dot at its place and a click or Enter
 * lands it (R1); the window focused or the page shown again lands nothing; a chip pick leaves a new
 * card waiting behind its dot (thread-origin.ts pickBrings). In Threads only: his
 * message in the box is a card in Pending triage at once. With the switch off: the flat list.
 * Invented garden data, written into the tasks' files before their first read (each reply with its
 * answer in the same write); never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags, type PageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { afterRest, framesDrawn } from './thread-close-motion-helpers'
import { sessionComposer } from './session-composer'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Herb beds ${STAMP}`
const STILLS = process.env.TG_STILLS ?? 'test-results/task-threads-groups'
const LABEL = process.env.TG_LABEL ?? 'after'
/** TG_STILLS_ONLY=1: the widths walk takes its stills and judges nothing (the stills of the build before the change). */
const PLAIN = !!process.env.TG_STILLS_ONLY
/** Production's switches, as its Settings hold them. */
const PROD = [
  'every_experiment', 'sessions_attach_read_on', 'threads_ack_stays', 'threads_ask_is_needs', 'threads_box_input',
  'threads_card_boxes', 'threads_card_check', 'threads_card_full', 'threads_card_stream', 'threads_card_whole', 'threads_close_motion', 'threads_close_settled',
  'threads_decision_one_card', 'threads_done_group', 'threads_done_has_result', 'threads_feed_stable', 'threads_fold_by_state', 'threads_hand_quoted',
  'threads_join_later', 'threads_layers', 'threads_layers_auto', 'threads_line_words_current', 'threads_modes', 'threads_one_card',
  'threads_one_matter', 'threads_pop_up', 'threads_reply_is_card', 'threads_reply_tag', 'threads_sqlite',
]
const PROD_FLAGS = Object.fromEntries(PROD.map((f) => [f, true]))
/** The Org page's order with every group folding (thread-group-folds.ts FOLD_ORDER), the groups this task has. */
const ORDER = ['needs', 'watching', 'working', 'waiting', 'done', 'triage']
/** Once he has acknowledged a result (the first pane walk does), it is over at once (thread-known.ts resultOver): the folded Done group holds it, after Waiting. */
let resultRead = false
const orderNow = () => (resultRead ? [...ORDER.slice(0, 4), 'finished', ...ORDER.slice(4)] : ORDER)
const T = {
  needs: 'th-00000000f001', read1: 'th-00000000f002', read2: 'th-00000000f003', working: 'th-00000000f004', waiting: 'th-00000000f005',
  snoozed: 'th-00000000f006', closed: 'th-00000000f007', watched: 'th-00000000f008', triage: 'th-00000000f009', team: 'th-00000000f010',
}
const made: string[] = []
const ids = { task: '', sid: '', team: '', teamSid: '' }
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, PROD_FLAGS)
  const task = async (title: string, extra: Record<string, unknown>) => {
    const { task: t } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local', ...extra })
    made.push(t.id)
    await send(request, 'patch', `/api/tasks/${t.id}`, { threads_on: true })
    return t.id
  }
  ids.task = await task(`Herb garden ${STAMP}`, {})
  ids.team = await task(`Water butts ${STAMP}`, { parent_task_id: ids.task })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const asked = (id: string, title: string, q: string, a: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(min + 10), updatedAt: at(min), reply: a, replyAt: at(min),
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 10), text: q, via: 'chat', answer: { at: at(min), text: a, part: true } }], ...extra,
  })
  const posted = (id: string, title: string, state: string, words: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title: `${title} ${STAMP}`, titled: true, state, createdAt: at(min + 10), updatedAt: at(min), reply: words, replyAt: at(min),
    opener: { text: words, at: at(min + 10), from: 'node', by: 'agent' }, messages: [], ...extra,
  })
  /** His Acknowledge of all the words of a thread `posted` this many minutes ago: its first post's and its summary's. */
  const readAt = (min: number) => ({ entriesRead: { opener: at(min + 10), description: at(min) } })
  const own = [
    posted(T.needs, 'Mulch the roses now or after the frost', 'needs', 'The bark mulch came today. Mulching now keeps the roots warm, after the frost keeps slugs off. Which one?', 20, { user_kind: 'user_own', user_kind_why: 'It is his own garden.' }),
    asked(T.read1, 'Seed potatoes', 'Did the seed potatoes come?', 'They came this morning: two bags of first earlies, now chitting on the shed shelf.', 30),
    asked(T.read2, 'Shed key', 'Where is the shed key?', 'Under the blue pot by the gate, as before.', 35),
    // He has read both: words he has not read would put them under Needs you, whatever their state.
    posted(T.working, 'Mend the fence by the compost', 'working', 'Cutting the new posts now.', 40, readAt(40)),
    posted(T.waiting, 'Manure delivery', 'pending', 'The farm delivers on Friday.', 45, readAt(45)),
    posted(T.snoozed, 'Prune the apple tree', 'answered', 'Best done in late winter.', 50, { snoozed: { until: new Date(now + 3 * 86_400_000).toISOString(), at: at(5) } }),
    posted(T.closed, 'Cut the hedge', 'answered', 'The hedge is cut.', 55, { closed: { how: 'acked', at: at(5), by: 'human' } }),
    {
      id: T.watched, title: `Slug traps ${STAMP}`, titled: true, state: 'pending', createdAt: at(70), updatedAt: at(15), watched: { at: at(60), by: 'human' },
      latest: 'Asked the shop about beer traps', latest_at: at(15),
      messages: [{ id: 'tm-00000000f081', at: at(70), text: 'What keeps the slugs off the lettuce?', via: 'chat', answer: { at: at(15), text: 'Beer traps along the lettuce rows and a ring of copper tape round the bed. I asked the shop to keep a roll for us.', part: true, interim: true } }],
    },
    // His message, sent from another session, that no turn here has placed yet (thread-for-now.ts settleForNow): Pending triage.
    { id: T.triage, title: `Rhubarb forcing pots ${STAMP}`, titled: true, state: 'new', createdAt: at(1), updatedAt: at(1), forNow: at(1), messages: [{ id: 'tm-00000000f091', at: at(1), text: 'Do we have forcing pots for the rhubarb?', via: 'chat', sid: 'sess-garden-phone' }] },
  ]
  const team = [posted(T.team, 'A second water butt by the greenhouse', 'needs', 'A second butt costs forty and fills in one storm. Buy it?', 25, { user_kind: 'user_own', user_kind_why: 'It is his own money.' })]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.task}.json`, JSON.stringify({ version: 1, taskId: ids.task, threads: own }))
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.team}.json`, JSON.stringify({ version: 1, taskId: ids.team, threads: team }))
  const cwd = `${fixtureRoot}/projects/walnut`
  for (const [k, sk] of [['task', 'sid'], ['team', 'teamSid']] as const) {
    await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: ids[k] })
    await expect.poll(async () => (ids[sk] = (await (await request.get(`/api/tasks/${ids[k]}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
})

test.afterAll(async ({ request }) => {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false }).catch(() => undefined)
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

type View = 'pane' | 'only'
const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
const rootOf = (page: Page, view: View) => (view === 'pane' ? panelOf(page).getByTestId('session-threads-pane') : panelOf(page).getByTestId('threads-only-view'))
const head = (root: Locator, g: string) => root.locator(`section[data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`)
const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

/** The pane beside the chat at about `paneWidth` px: the chat's own resize handle dragged, as he would. Its width as drawn. */
async function sizePane(page: Page, paneWidth: number): Promise<number> {
  await page.setViewportSize({ width: 1440, height: 900 })
  const pane = rootOf(page, 'pane')
  const grip = panelOf(page).locator('.session-panel-chat-resize')
  let got = Math.round((await pane.boundingBox())!.width)
  for (let i = 0; i < 4 && Math.abs(got - paneWidth) > 12; i++) {
    const g = (await grip.boundingBox())!
    const x = g.x + g.width / 2
    const y = g.y + Math.min(200, g.height / 2)
    await page.mouse.move(x, y)
    await page.mouse.down()
    // The chat is on the right: the handle to the right gives the pane room.
    await page.mouse.move(x + (paneWidth - got), y, { steps: 6 })
    await page.mouse.up()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    got = Math.round((await pane.boundingBox())!.width)
  }
  return got
}

async function open(page: Page, request: APIRequestContext, view: View, opts: { flags?: Record<string, boolean>; width?: number; dark?: boolean } = {}): Promise<{ root: Locator; flags: PageFlags }> {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: view === 'only' })
  await page.setViewportSize({ width: opts.width ?? 1440, height: 900 })
  if (opts.dark) await page.emulateMedia({ colorScheme: 'dark' })
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, opts.flags ?? PROD_FLAGS)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  await expect(panelOf(page)).toBeVisible({ timeout: 30_000 })
  if (view === 'pane') {
    const chip = panelOf(page).getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  const root = rootOf(page, view)
  await expect(root).toBeVisible({ timeout: 30_000 })
  await expect(root.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  return { root, flags }
}

interface Drawn { group: string; open: boolean; count: string; dot: boolean; cards: number }
/** The groups drawn, top to bottom. */
const drawn = (root: Locator): Promise<Drawn[]> => root.getByTestId('org-threads').evaluate((el) => [...el.querySelectorAll<HTMLElement>('section[data-testid="org-thread-group"]')].map((s) => ({
  group: s.dataset.group!,
  open: s.dataset.open === 'true',
  count: s.querySelector('[data-testid="org-thread-group-count"]')?.textContent ?? '',
  dot: !!s.querySelector('[data-testid="org-thread-group-unread"]'),
  cards: s.querySelectorAll('[data-testid="org-thread"]').length,
})))

/** Each card of a state group, in the order drawn, with the group it is drawn in and the group its word says. */
const cardRuns = (root: Locator) => root.getByTestId('org-threads').evaluate((el) => [...el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')]
  .map((c) => ({ id: c.dataset.threadId!, in: c.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? null, word: c.dataset.group ?? null })))

/** No card of one state stands between cards of another: each state group's cards are one run, under its head. */
async function checkRuns(root: Locator): Promise<void> {
  const cards = (await cardRuns(root)).filter((c) => c.in !== 'triage' && c.in !== 'watching')
  expect(cards.every((c) => c.in !== null), 'every card is inside a group').toBe(true)
  // One he has to read stands under Needs you beside his decisions, wearing its own word.
  for (const c of cards) expect(c.word === 'read' ? 'needs' : c.word, `${c.id} wears its group's word`).toBe(c.in)
  const runs = cards.map((c) => c.in).filter((g, i, a) => i === 0 || a[i - 1] !== g)
  expect(new Set(runs).size, `one run per group: ${runs.join(' ')}`).toBe(runs.length)
}

/** Every head and folded line inside the list's width, its word and count on one line, nothing cut. */
async function checkFit(root: Locator): Promise<void> {
  const out = await root.getByTestId('org-threads').evaluate((el) => {
    const box = el.getBoundingClientRect()
    return [...el.querySelectorAll<HTMLElement>('[data-testid="org-thread-group-head"], [data-testid="org-thread-folded"]')].filter((h) => h.getClientRects().length > 0).map((h) => {
      const b = h.getBoundingClientRect()
      const word = h.querySelector<HTMLElement>('.org-thread-group-label')
      const count = h.querySelector<HTMLElement>('[data-testid="org-thread-group-count"]')
      const w = word?.getBoundingClientRect()
      const c = count?.getBoundingClientRect()
      return {
        name: h.dataset.testid + ':' + (h.textContent ?? '').slice(0, 30),
        inside: b.left >= box.left - 0.5 && b.right <= box.right + 0.5,
        oneLine: !w || !c || (Math.abs(w.top - c.top) < 6 && w.right <= c.left + 1),
        cut: !!word && word.scrollWidth > word.clientWidth + 1,
        sideways: el.scrollWidth > el.clientWidth + 1,
      }
    })
  })
  expect(out.length).toBeGreaterThan(0)
  for (const h of out) {
    expect(h.inside, `${h.name} inside the list`).toBe(true)
    expect(h.oneLine, `${h.name} word and count on one line`).toBe(true)
    expect(h.cut, `${h.name} word not cut`).toBe(false)
    expect(h.sideways, 'the list never scrolls sideways').toBe(false)
  }
}

async function still(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  const page = target.page()
  const b = (await target.boundingBox())!
  const view = page.viewportSize()!
  const x = Math.max(0, b.x)
  const y = Math.max(0, b.y)
  await page.screenshot({ path: `${STILLS}/${LABEL}-${name}.png`, clip: { x, y, width: Math.min(1280, Math.min(b.x + b.width, view.width) - x), height: Math.min(b.y + b.height, view.height) - y } })
}

const DEFAULT: Drawn[] = [
  { group: 'needs', open: true, count: '4', dot: false, cards: 4 },
  { group: 'watching', open: false, count: '1', dot: false, cards: 0 },
  { group: 'working', open: false, count: '1', dot: false, cards: 0 },
  // Waiting: the delivery, the snoozed one and the watched one (still waiting, its own word).
  { group: 'waiting', open: false, count: '3', dot: false, cards: 0 },
  { group: 'done', open: false, count: '1', dot: false, cards: 0 },
  { group: 'triage', open: false, count: '1', dot: false, cards: 0 },
]

for (const view of ['pane', 'only'] as const) {
  test(`${view}: the groups by state as on the Org page, folds kept over a reload, the chips filter before grouping`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    let { root } = await open(page, request, view)
    await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(ORDER).catch(async (e) => { console.log('[drawn]', JSON.stringify(await drawn(root))); throw e })
    // 1. The default: Needs you open, the rest folded with their counts, Pending triage last.
    expect(await drawn(root)).toEqual(DEFAULT)
    await expect(head(root, 'needs').locator('.org-thread-group-label')).toHaveText('Needs you')
    // Decisions and results mixed, newest first.
    expect((await cardRuns(root)).filter((c) => c.in === 'needs').map((c) => `${c.id} ${c.word}`)).toEqual([`${T.needs} needs`, `${T.team} needs`, `${T.read1} read`, `${T.read2} read`])
    await checkRuns(root)
    // 2. Needs you folded and Waiting opened by his clicks: kept over a reload.
    await head(root, 'needs').click()
    await head(root, 'waiting').click()
    await expect(head(root, 'waiting')).toHaveAttribute('aria-expanded', 'true')
    await checkRuns(root)
    await loadHome(page)
    if (view === 'pane') {
      const chip = panelOf(page).getByTestId('session-threads-chip')
      await expect(chip).toBeVisible({ timeout: 30_000 })
      if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
    }
    root = rootOf(page, view)
    await expect.poll(async () => (await drawn(root)).map((g) => `${g.group}:${g.open}`), { timeout: 30_000 }).toEqual(ORDER.map((g) => `${g}:${g === 'waiting'}`))
    const after = await drawn(root)
    expect(after.find((g) => g.group === 'needs')).toMatchObject({ open: false, count: '4', dot: true, cards: 0 })
    expect(after.find((g) => g.group === 'waiting')).toMatchObject({ open: true, count: '3', cards: 3 })
    await checkRuns(root)
    // Back to the default for the next steps.
    await head(root, 'needs').click()
    await head(root, 'waiting').click()
    await expect(head(root, 'waiting')).toHaveAttribute('aria-expanded', 'false')
    // 3. The chips: This task leaves the team task's card out of Needs you; the team task shows it alone.
    // A pick is his own: the cards it shows are drawn at once, never held behind the feed's dot.
    const chip = (o: string) => root.locator(`[data-testid="org-threads-origin-chip"][data-origin="${o}"]`)
    const noDot = async () => expect(root.getByTestId('thread-feed-dot'), 'nothing a pick shows waits behind a dot').toHaveCount(0)
    await expect(chip('all')).toBeVisible()
    await chip('own').click()
    await expect.poll(async () => (await drawn(root)).find((g) => g.group === 'needs')?.count).toBe('3')
    await expect(cardIn(root, T.team)).toHaveCount(0)
    await noDot()
    await checkRuns(root)
    await chip(ids.team).click()
    await expect.poll(async () => (await drawn(root)).map((g) => `${g.group}:${g.count}:${g.cards}`)).toEqual(['needs:1:1'])
    await expect(cardIn(root, T.team)).toBeVisible()
    await noDot()
    await chip('all').click()
    await expect.poll(async () => drawn(root)).toEqual(DEFAULT)
    await noDot()
    await checkRuns(root)
    expect(errors).toEqual([])
  })
}

/** Needs you folded by his click: every head in sight, the folded one with its dot; a still; open again. */
async function headsStill(root: Locator, name: string): Promise<void> {
  await head(root, 'needs').click()
  await expect(root.locator('section[data-testid="org-thread-group"][data-group="needs"]').getByTestId('org-thread-group-unread')).toBeVisible()
  await root.page().waitForTimeout(800)
  await root.getByTestId('org-threads').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await checkFit(root)
  await still(root, name)
  await head(root, 'needs').click()
  await expect(head(root, 'needs')).toHaveAttribute('aria-expanded', 'true')
}

test('widths and looks: heads, counts and folded lines fit in the pane at 360, 480 and 720 and in Threads only at 1440 and 800', async ({ page, request }) => {
  for (const dark of [false, true]) {
    const tone = dark ? 'dark' : 'light'
    let { root } = await open(page, request, 'pane', { dark })
    if (PLAIN) await expect(cardIn(root, T.needs)).toBeVisible({ timeout: 30_000 })
    else await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(ORDER)
    for (const w of [360, 480, 720]) {
      const got = await sizePane(page, w)
      console.log(`[pane] asked ${w}, drawn ${got}`)
      await root.getByTestId('org-threads').evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await still(root, `pane-${w}-${tone}`)
      if (PLAIN) continue
      await checkFit(root)
      await checkRuns(root)
      await headsStill(root, `pane-${w}-heads-${tone}`)
    }
    await sizePane(page, 480)
    await page.waitForTimeout(800)
    await root.getByTestId('org-threads-origin').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await still(root.getByTestId('org-threads-origin'), `pane-480-chips-${tone}`)
    for (const width of [1440, 800]) {
      ;({ root } = await open(page, request, 'only', { dark, width }))
      if (PLAIN) { await expect(cardIn(root, T.needs)).toBeVisible({ timeout: 30_000 }); await still(root, `only-${width}-${tone}`); continue }
      await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(ORDER)
      await checkFit(root)
      await checkRuns(root)
      await still(root, `only-${width}-${tone}`)
      await headsStill(root, `only-${width}-heads-${tone}`)
    }
  }
})

/** The page's clock moves past the list's Acknowledge timer, as after a sleep (useAckStay.tsx armDeadline). */
async function endAckTimer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const ends = [...new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-ack-until]')).map((e) => Number(e.dataset.ackUntil)))]
    if (!ends.length) return
    const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
    if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
    w.__ackShift! += Math.max(0, Math.max(...ends) + 50 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

/** The tops of the cards in view, by id, to the tenth of a px. */
const topsInView = (root: Locator) => root.evaluate((el) => {
  const out: Record<string, number> = {}
  for (const c of el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')) {
    const r = c.getBoundingClientRect()
    if (c.getClientRects().length && r.bottom > 0 && r.top < window.innerHeight) out[c.dataset.threadId!] = Math.round(r.top * 10) / 10
  }
  return out
})

/** An answered thread of the task as its agent opens one, from the task's own session: with no session the write is his own, and nothing in it is new to him. Its id. */
async function openAsAgent(request: APIRequestContext, words: { title: string; text: string; reply: string }): Promise<string> {
  const res = await request.post(`/api/v1/tasks/${ids.task}/threads/open`, { data: { ...words, from: 'node', state: 'answered', separate_reason: 'Its own bed.' }, headers: { 'x-walnut-caller-sid': ids.sid } })
  expect(res.ok(), await res.text()).toBe(true)
  return ((await res.json()) as { thread: { id: string } }).thread.id
}

test('pane: Acknowledge greys the card where it stands, then it leaves its group at his Clear all; a Follow up from a box; a new answer enters Needs you first and nothing in view moves', async ({ page, request }) => {
  const { root } = await open(page, request, 'pane')
  await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(ORDER)
  // A Follow up from the card's one field of a card he has to read, filed under its newest box: the box says so, the server files his words under it.
  const potatoes = cardIn(root, T.read1)
  const field = potatoes.locator('.org-thread-follow.is-card-field').getByTestId('org-thread-follow-input')
  await field.click()
  await page.keyboard.type('Which shelf are they on?')
  await page.keyboard.press('Enter')
  await expect(potatoes.getByTestId('thread-ack-stay-label').first()).toHaveText('Replied')
  await expect.poll(async () => {
    const list = (await (await request.get(`/api/v1/tasks/${ids.task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }
    return list.threads.find((t) => t.id === T.read1)?.messages.some((m) => m.text === 'Which shelf are they on?') ?? false
  }, { timeout: 30_000 }).toBe(true)
  // Acknowledge on the other: greyed in place, nothing moves, it stays in Needs you until the timer.
  const key = cardIn(root, T.read2)
  const ack = key.locator('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"]').first()
  // In view first: the click's own scroll is not the list moving.
  await ack.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const tops = await topsInView(root)
  await ack.click()
  await expect(key).toHaveAttribute('data-ack-stay', '')
  const greyed = await topsInView(root)
  for (const [id, y] of Object.entries(tops)) if (id in greyed) expect(Math.abs(greyed[id]! - y), `${id} keeps its place`).toBeLessThanOrEqual(2)
  expect((await cardRuns(root)).find((c) => c.id === T.read2)?.in).toBe('needs')
  // He has the Clear all key (threads_ack_clear, on with every experiment): no clock lets a greyed card go.
  // The page's clock past the stay's old end, the card is greyed where it stood, and so is the one he followed up on.
  await endAckTimer(page)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await expect(key).toHaveAttribute('data-ack-stay', '')
  await expect(potatoes).toHaveCount(1)
  // His Clear all lets every greyed card of the list go; a card under his pointer keeps its section, so the pointer leaves it.
  await key.getByTestId('thread-ack-stay-clear').first().click()
  await page.mouse.move(5, 5)
  await expect(cardIn(root, T.read2)).toHaveCount(0, { timeout: 15_000 })
  resultRead = true
  await expect(cardIn(root, T.read1)).toHaveCount(0, { timeout: 15_000 })
  await checkRuns(root)

  // A new answer arrives while he looks: nothing in view moves; it comes first in Needs you (every list is newest first, thread-view.ts orderedForHim).
  // Read once the cards he cleared have left and their motion has ended: the cards under them still rise till then.
  await afterRest(page)
  const before = await topsInView(root)
  const title = `Netting for the brassicas ${STAMP}`
  await openAsAgent(request, { title, text: `${title}: the net is up.`, reply: 'The net is up over the brassicas, pegged at every corner.' })
  const fresh = root.locator('[data-testid="org-thread"]:not([data-copy])', { hasText: title })
  const dot = root.locator('[data-testid="thread-feed-dot"]').first()
  await expect.poll(async () => (await fresh.count()) + (await dot.count()), { timeout: 30_000 }).toBeGreaterThan(0)
  const after = await topsInView(root)
  for (const [id, y] of Object.entries(before)) if (id in after) expect(Math.abs(after[id]! - y), `${id} did not move`).toBeLessThanOrEqual(2)
  if (await dot.count()) await dot.click()
  await expect(fresh).toBeVisible()
  const forHim = (await cardRuns(root)).filter((c) => c.in === 'needs')
  expect(forHim[0]?.id, 'the new card is first in Needs you').toBe(await fresh.getAttribute('data-thread-id'))
  await checkRuns(root)
})

/** A new answered thread of the task, opened by its agent: its id. */
async function answered(request: APIRequestContext, words: string): Promise<string> {
  const title = `${words} ${STAMP}`
  return openAsAgent(request, { title, text: `${title}: done.`, reply: `${words}: done this morning.` })
}

test('pane, grouped: a new card waits behind one dot at its place (R1), at his return too, and a chip pick leaves it waiting', async ({ page, request }) => {
  const { root } = await open(page, request, 'pane')
  await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(orderNow())
  // The head of Needs you is in view, so a card entering first there lands among rows he sees.
  await expect(head(root, 'needs')).toBeInViewport()
  await page.mouse.move(5, 5)
  await page.waitForTimeout(800)
  const dotOf = (id: string) => root.locator(`[data-testid="thread-feed-dot"][data-ids*="${id}"]`)
  const anyDot = root.locator('[data-testid="thread-feed-dot"]')
  /** A new answer waits behind its dot, not drawn, nothing in view moved. */
  const waits = async (id: string) => {
    await expect(dotOf(id)).toHaveCount(1, { timeout: 30_000 })
    await expect(cardIn(root, id)).toHaveCount(0)
  }
  // Landed first in Needs you, the list newest first, then closed from another screen, so the list stays short and the next
  // card's place stays in view.
  const firstInReview = async (id: string) => {
    await expect(cardIn(root, id)).toBeVisible({ timeout: 15_000 })
    expect((await cardRuns(root)).filter((c) => c.in === 'needs')[0]?.id, `${id} is first in Needs you`).toBe(id)
    await send(request, 'patch', `/api/v1/tasks/${ids.task}/threads/${id}`, { close: 'acked' })
    await expect(cardIn(root, id)).toHaveCount(0, { timeout: 15_000 })
    // Its close motion played out before the next card comes.
    await page.waitForTimeout(1500)
  }

  /** Every card he saw then is where it was. */
  const nothingMoved = async (tops: Record<string, number>) => {
    const after = await topsInView(root)
    for (const [id, y] of Object.entries(tops)) if (id in after) expect(Math.abs(after[id]! - y), `${id} did not move`).toBeLessThanOrEqual(2)
  }

  // R1: the dot waits at its place, nothing he sees moves; his click lands it there.
  const tops = await topsInView(root)
  const one = await answered(request, 'Bean poles')
  await waits(one)
  await nothingMoved(tops)
  await dotOf(one).click()
  await firstInReview(one)
  await expect(anyDot).toHaveCount(0)
  // R1 by the keyboard: focus on the dot, Enter.
  await page.mouse.move(5, 5)
  const two = await answered(request, 'Pea sticks')
  await waits(two)
  await page.keyboard.press('Tab')
  await dotOf(two).focus()
  await expect(dotOf(two)).toBeFocused()
  await page.keyboard.press('Enter')
  await firstInReview(two)

  // His return, the window focused again, then the page shown again: since 2026-12-23 it lands nothing and moves
  // nothing (da216cf5b1: the feed's R5 is gone, a card waits for his click), and his click lands it as ever.
  await page.mouse.move(5, 5)
  for (const [words, back] of [['Leek trench', () => window.dispatchEvent(new Event('focus'))], ['Onion sets', () => document.dispatchEvent(new Event('visibilitychange'))]] as const) {
    const id = await answered(request, words)
    await waits(id)
    const were = await topsInView(root)
    await page.evaluate(back)
    await framesDrawn(page, 60)
    await waits(id)
    await nothingMoved(were)
    await dotOf(id).click()
    await firstInReview(id)
    await expect(anyDot).toHaveCount(0)
    await page.mouse.move(5, 5)
  }

  // A chip pick lands what the pick brings back, never a new card waiting behind its dot.
  const chip = (o: string) => root.locator(`[data-testid="org-threads-origin-chip"][data-origin="${o}"]`)
  const five = await answered(request, 'Cold frame lid')
  await waits(five)
  const countNow = async () => Number((await drawn(root)).find((g) => g.group === 'needs')?.count)
  const all = await countNow()
  await chip('own').click()
  await page.mouse.move(5, 5)
  // The team task's one card is left out.
  await expect.poll(countNow).toBe(all - 1)
  await page.waitForTimeout(600)
  await waits(five)
  await chip('all').click()
  await page.mouse.move(5, 5)
  await expect.poll(countNow).toBe(all)
  await page.waitForTimeout(600)
  await waits(five)
  await dotOf(five).click()
  await firstInReview(five)
  await checkRuns(root)
})

test('pane: a decision that becomes something to read, and back, keeps its place, with no "Moved to" line', async ({ page, request }) => {
  const { root } = await open(page, request, 'pane')
  await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(orderNow())
  const card = cardIn(root, T.needs)
  await expect(card).toHaveAttribute('data-group', 'needs')
  await card.scrollIntoViewIfNeeded()
  await page.waitForTimeout(800)
  const order = async () => (await cardRuns(root)).filter((c) => c.in === 'needs').map((c) => c.id)
  const was = await order()
  const top = (await card.boundingBox())!.y
  // Its agent, from the task's own session, settles it, then asks again.
  const says = async (data: Record<string, unknown>) => {
    const res = await request.patch(`/api/v1/tasks/${ids.task}/threads/${T.needs}`, { data, headers: { 'x-walnut-caller-sid': ids.sid } })
    expect(res.ok(), await res.text()).toBe(true)
  }
  for (const [word, data] of [
    ['read', { state: 'answered', reply: 'The frost came last night, so the mulch goes on after it. The bags stand under the eaves.' }],
    ['needs', { state: 'needs', reply: 'The frost is gone again. Mulch the roses now or wait for the next one?', user_kind: 'user_own', user_kind_why: 'It is his own garden.', options: [{ label: 'Mulch now', recommended: true }, { label: 'Wait for the next frost' }] }],
  ] as const) {
    await says(data)
    await expect(card).toHaveAttribute('data-group', word, { timeout: 30_000 })
    expect(await order(), `${word}: every card where it was`).toEqual(was)
    expect(Math.abs((await card.boundingBox())!.y - top), `${word}: its top did not move`).toBeLessThanOrEqual(2)
    await expect(root.getByTestId('org-thread-move-note')).toHaveCount(0)
    await checkRuns(root)
  }
})

test('Threads only: his message in the box is a card in Pending triage at once, inside its group', async ({ page, request }) => {
  const { root } = await open(page, request, 'only')
  await expect.poll(async () => (await drawn(root)).map((g) => g.group), { timeout: 30_000 }).toEqual(orderNow())
  const composer = sessionComposer(panelOf(page))
  await composer.fill('snapshot-long-turn:8000:Sow the parsley in the cold frame')
  await composer.press('Enter')
  const triage = root.locator('section[data-testid="org-thread-group"][data-group="triage"]')
  await expect(triage).toHaveAttribute('data-open', 'true', { timeout: 5_000 })
  await expect(triage.locator('[data-testid="threads-only-pending"], [data-testid="org-thread"]', { hasText: 'Sow the parsley' }).first()).toBeVisible({ timeout: 5_000 })
  expect((await drawn(root)).map((g) => g.group).at(-1)).toBe('triage')
  await checkRuns(root)
})

test('the switch off: both views draw the flat list as before', async ({ page, request }) => {
  for (const view of ['pane', 'only'] as const) {
    const { root } = await open(page, request, view, { flags: { ...PROD_FLAGS, threads_fold_by_state: false } })
    await expect(root.locator('[data-testid="org-thread-list"][data-show="open"]')).toBeVisible({ timeout: 30_000 })
    await expect(root.getByTestId('org-thread-groups')).toHaveCount(0)
    await expect(root.locator('section[data-testid="org-thread-group"]:not([data-group="triage"]):not([data-group="watching"])')).toHaveCount(0)
  }
})
