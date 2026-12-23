/**
 * The rows of the Tree of a Threads list (experiment threads_cards_tree; web/src/components/org/
 * thread-fold.tsx ThreadFoldedItem, stay-label.tsx, useAckStay.tsx useCardOpen) at a desk and on a
 * phone, after a first-use walk of 2026-12-23 found five faults. Each is held here as its class, on
 * made-up garden threads, with another task (its own session) as the second writer:
 *
 *  1. a greyed row (closed, snoozed, merged, moved by another's write) names its thread, says what
 *     happened inside the row, and its Show is on screen and takes the press, at 1280, 390 and 359 px;
 *  2. a thread another task closes, snoozes, merges or moves WHILE he reads the Tree keeps its row,
 *     greyed, with the words its card says in the List, and no row under it moves;
 *  3. a row of a task below gives its title the room: the "From ..." label is never wider than a cut
 *     title, and where the row has room for neither it is not drawn;
 *  4. a row has one key named Show, its own: a moved or merged row says where the thread went in words;
 *     a key of another name (Reopen, Unsnooze) stays on the row;
 *  5. a row has one dot: no unread dot beside a state mark that says it needs him already, and a row
 *     whose state says something else (Waiting) keeps its one unread dot.
 * Stills go to TREE_FIT_SHOTS when set.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { afterRest, framesDrawn } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD, RAIL, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { listKey, openTreeGroups, rowOf, tree, treeKey } from './thread-look-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Kitchen garden ${STAMP.slice(-6)}`
const WRITER = `Kitchen shelves ${STAMP.slice(-4)}`
/** The project a thread is moved to, whose lead keeps it then. */
const BESIDE = `Potting shed ${STAMP.slice(-4)}`
const BELOW = `Mend the shed roof ${STAMP.slice(-4)}`
const SHOTS = process.env.TREE_FIT_SHOTS ?? ''
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_node_closes_finished', 'threads_ack_clear', 'threads_organize', 'threads_ref_cards']
const SERVER_ON = Object.fromEntries(['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up', 'threads_ack_stays', 'threads_done_group', 'threads_node_closes_finished', 'threads_one_card', 'threads_layers'].map((k) => [k, true]))

const made: string[] = []
const lead = { task: '', below: '' }
const other = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const tid = (k: string) => `th-00000f17${k}`.padEnd(15, '0')
const GONE = ['move', 'close', 'snooze', 'merge'] as const
type Gone = (typeof GONE)[number]
const T = {
  first: tid('a0'), move: tid('a1'), close: tid('a2'), snooze: tid('a3'), merge: tid('a4'), into: tid('a5'),
  under: [tid('b0'), tid('b1'), tid('b2'), tid('b3')], wait: tid('c0'),
  below: [tid('d0'), tid('d1')],
}
const TITLES: Record<Gone | 'into', string> = {
  move: `Label every bed ${STAMP}`, close: `Move the herb pots ${STAMP}`, snooze: `Cover the young plants ${STAMP}`,
  merge: `Rake the leaves ${STAMP}`, into: `Clean the pond ${STAMP}`,
}
const WAIT_WORDS = 'Asked the nursery which day the seedlings come'

/** A thread with one answer he has not read: drawn for him to read. */
function readCard(id: string, title: string, min: number) {
  return {
    id, title, titled: true, createdAt: at(min + 30), updatedAt: at(min), state: 'answered', latest: 'The bulbs are in the shed, one day to pick',
    messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 5), text: `What is left for: ${title}?`, via: 'chat', answer: { text: 'The bulbs are in the shed and the beds are dug. One day is left to pick.', at: at(min), part: true } }],
  }
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

async function session(request: APIRequestContext, task: string, cwd: string): Promise<string> {
  await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // The second writer: a task of its own beside the lead, with its session.
  other.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: WRITER, project: PROJECT, source: 'local' })).task.id
  made.push(other.task)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed trays ${STAMP}`, project: BESIDE, source: 'local' })).task.id)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: BESIDE })).task.id)
  writeLeadThreads(walnutHome, lead.task, [
    readCard(T.first, `Feed the lawn ${STAMP}`, 20),
    ...GONE.map((g, i) => readCard(T[g], TITLES[g], 30 + i * 2)),
    readCard(T.into, TITLES.into, 40),
    ...T.under.map((id, i) => readCard(id, `${['Mend the gate', 'Sow the peas', 'Tie up the vines', 'Stack the pots'][i]} ${STAMP}`, 50 + i * 2)),
    // His question answered with words for him under a waiting line: drawn for him, reading Waiting, a reply unread.
    {
      id: T.wait, title: `Order the seedlings ${STAMP}`, titled: true, state: 'pending', createdAt: at(120), updatedAt: at(70), latest: WAIT_WORDS, latest_at: at(70),
      messages: [{ id: `tm-${T.wait.slice(3)}1`, at: at(120), text: 'Which day do the seedlings come?', via: 'chat', answer: { at: at(70), text: 'The nursery is asked, they answer by Friday. Two trays are held for us meanwhile.', part: true, interim: true } }],
    },
  ])
  lead.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: BELOW, project: PROJECT, source: 'local', parent_task_id: lead.task })).task.id
  made.push(lead.below)
  writeLeadThreads(walnutHome, lead.below, T.below.map((id, i) => ({
    ...readCard(id, `${['Pear tree pruning before the frost', 'Order the tiles for the shed roof'][i]} ${STAMP}`, 10 + i), state: 'needs', needsAt: at(9 + i), by: `task:${lead.below}`,
    askId: `ask-00000f17d${i}`, ask: 'Which day do we start?', reply: 'The ladder is booked for both days.', replyIs: 'reply', replyAt: at(9 + i),
  })))
  await send(request, 'patch', `/api/tasks/${lead.below}`, { threads_on: true })
  other.sid = await session(request, other.task, `${fixtureRoot}/projects/walnut`)
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

/** One write of the other task on a thread of the lead's, through its own session. */
async function write(request: APIRequestContext, id: string, data: Record<string, unknown>, tail = ''): Promise<void> {
  const res = await request[tail ? 'post' : 'patch'](`/api/v1/tasks/${lead.task}/threads/${id}${tail}`, { data, headers: { 'x-walnut-caller-sid': other.sid } })
  expect(res.ok(), `${id}${tail} ${JSON.stringify(data)}: ${await res.text()}`).toBe(true)
}

const WIDTHS = [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 359, height: 844 }] as const
const isPhone = (w: { width: number }) => w.width < 768

/** The lead's Threads on the Org page as its Tree, at a desk's width (the side bar leads to the node). */
async function openTree(page: Page): Promise<void> {
  await preparePage(page, { ...WIDTHS[0], theme: 'light' }, PAGE_ON)
  await openLead(page, PROJECT, T.first)
  // The pane at its widest: a desk's rows are one line each, wider than the width a row's words fold at.
  const wide = page.locator(`${RAIL} [data-testid="org-rail-fullscreen"]`)
  if ((await wide.getAttribute('aria-pressed')) !== 'true') await wide.click()
  await expect(wide).toHaveAttribute('aria-pressed', 'true')
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  await expect(rowOf(page, T.first).getByTestId('org-thread-show')).toBeVisible({ timeout: 20_000 })
  await afterRest(page)
}

/** The same page at `w`: a phone's width draws the phone layout. */
async function atWidth(page: Page, w: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(w)
  if (isPhone(w)) await expect.poll(() => page.evaluate((rail) => !!document.querySelector(rail)?.closest('.app-shell-navigation, .is-phone-layer') && window.matchMedia('(max-width: 768px)').matches, RAIL), { timeout: 10_000, message: 'drawn in a phone layout' }).toBe(true)
  await expect(tree(page)).toBeVisible()
  await afterRest(page)
}

async function still(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await page.locator(RAIL).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}

interface Fit {
  /** The row's own box. */
  row: { left: number; right: number; height: number }
  /** The title as drawn: its width, and whether it is cut (an ellipsis). */
  title: { width: number; cut: boolean }
  /** What the row draws past its own edges, each by its class. */
  past: string[]
  /** The row's Show: inside the window, and what a press at its middle lands on. */
  show: { inWindow: boolean; takesPress: boolean; zone: number }
  /** Keys of the row named "Show", and every key's name. */
  keys: string[]
  /** The stay's words (a greyed row): their drawn width, the lines they take. */
  label: { text: string; width: number; height: number } | null
  /** The "From ..." label: its drawn width and hover text; null when not drawn. */
  from: { width: number; hover: string } | null
  dots: { state: number; unread: number }
}

/** What the Tree's row of `id` draws, measured as drawn: each part cut to the boxes that clip it. */
async function fitOf(page: Page, id: string): Promise<Fit> {
  await rowOf(page, id).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 4)
  return rowOf(page, id).first().evaluate((row) => {
    const r = row.getBoundingClientRect()
    // The part of `el` that is drawn: its box inside every box between it and the row that clips its overflow.
    const drawn = (el: Element): DOMRect | null => {
      let b = el.getBoundingClientRect()
      if (b.width <= 0 || b.height <= 0) return null
      for (let p = el.parentElement; p && p !== row.parentElement; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
        const c = p.getBoundingClientRect()
        const left = Math.max(b.left, c.left), right = Math.min(b.right, c.right), top = Math.max(b.top, c.top), bottom = Math.min(b.bottom, c.bottom)
        if (right <= left || bottom <= top) return null
        b = new DOMRect(left, top, right - left, bottom - top)
      }
      return b
    }
    const past = Array.from(row.querySelectorAll('*')).filter((el) => {
      const b = drawn(el)
      return !!b && (b.right > r.right + 0.5 || b.left < r.left - 0.5 || b.bottom > r.bottom + 0.5 || b.top < r.top - 0.5)
    }).map((el) => (typeof el.className === 'string' && el.className) || el.tagName)
    const title = row.querySelector<HTMLElement>('[data-testid="org-thread-title"]')!
    const show = row.querySelector<HTMLElement>('[data-testid="org-thread-show"]')!
    const s = show.getBoundingClientRect()
    const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)
    const word = row.querySelector<HTMLElement>('[data-testid="thread-ack-stay-label"]')
    const wordBox = word ? drawn(word.querySelector('.thread-ack-stay-word') ?? word) : null
    const from = row.querySelector<HTMLElement>('[data-testid="org-thread-from"]')
    const fromBox = from ? drawn(from) : null
    const stateDot = row.querySelector<HTMLElement>('[data-testid="org-thread-state"] > i')
    return {
      row: { left: r.left, right: r.right, height: r.height },
      title: { width: drawn(title)?.width ?? 0, cut: title.scrollWidth > title.clientWidth + 1 },
      past,
      show: { inWindow: s.left >= 0 && s.right <= window.innerWidth && s.top >= 0 && s.bottom <= window.innerHeight, takesPress: !!hit && (hit === show || show.contains(hit)), zone: row.querySelector('.top-thread-line')!.getBoundingClientRect().height },
      keys: Array.from(row.querySelectorAll('button')).filter((b) => b.getClientRects().length > 0).map((b) => (b.textContent ?? '').trim()),
      label: word && wordBox ? { text: (word.textContent ?? '').trim(), width: wordBox.width, height: wordBox.height } : null,
      from: from && fromBox ? { width: fromBox.width, hover: from.title } : null,
      dots: { state: stateDot && stateDot.getClientRects().length > 0 && getComputedStyle(stateDot).opacity !== '0' ? 1 : 0, unread: Array.from(row.querySelectorAll('[data-testid="org-thread-folded-unread"]')).filter((d) => d.getClientRects().length > 0).length },
    }
  })
}

/** Every row of the Tree: its thread and where its top is on screen. */
const tops = (page: Page) => tree(page).evaluate((el) => Object.fromEntries(Array.from(el.querySelectorAll<HTMLElement>('li[data-thread-id]')).map((c) => [c.dataset.threadId!, Math.round(c.getBoundingClientRect().top)])))

const plain = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('<when>', '.+')}$`)
/** The least a title keeps of a greyed row, and of a row with a "From ..." label (px). */
const TITLE_MIN = { greyed: 120, from: 64 }

test('a thread another task takes while he reads the Tree keeps its row, greyed, saying what its card says, with one Show, at every width', async ({ page, request }) => {
  await openTree(page)
  const ways: Array<{ g: Gone; data: Record<string, unknown>; tail?: string; words: RegExp; key: string | null }> = [
    { g: 'close', data: { close: 'acked', close_why: 'Every bed has its label' }, words: plain(`Closed by ${WRITER}: Every bed has its label. Moved to Done`), key: 'Reopen' },
    { g: 'snooze', data: { snooze: '3d' }, words: plain(`Snoozed until <when> by ${WRITER}`), key: 'Unsnooze' },
    { g: 'merge', data: { merge_into: T.into }, words: plain(`Merged into \u201c${TITLES.into}\u201d by ${WRITER}`), key: null },
    { g: 'move', data: { to: BESIDE, why: 'It is about the seed trays' }, tail: '/move', words: plain(`Moved to <when> by ${WRITER}`), key: null },
  ]
  // 2. Each write lands while the Tree shows: the row stays where it is, greyed, and no row under it moves
  // (a desk's row is one line greyed too; on a pane narrower than 600 px its words take a line of their own under the title).
  for (const { g, data, tail, words } of ways) {
    const row = rowOf(page, T[g])
    await expect(row, `${g}: its row before the write`).toHaveCount(1)
    const before = await tops(page)
    await write(request, T[g], data, tail)
    await expect(row, `${g}: the row stays, greyed`).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
    await expect(row.getByTestId('thread-ack-stay-label'), `${g}: it says what happened`).toHaveText(words)
    await expect(row.getByTestId('org-thread-title'), `${g}: it names its thread`).toHaveText(TITLES[g])
    await afterRest(page)
    const after = await tops(page)
    const mine = before[T[g]]!
    const moved = Object.entries(before).filter(([, y]) => y >= mine).map(([id, top]) => ({ id, by: after[id] === undefined ? null : after[id]! - top })).filter((m) => m.by === null || Math.abs(m.by) > 1)
    expect(moved, `${g}: its row and every row under it stand where they stood`).toEqual([])
  }
  const said: Partial<Record<Gone, string>> = {}

  // 1 and 4. At each width: the title, the words and Show are inside the row, and Show is the row's one key of that name.
  for (const w of WIDTHS) {
    await atWidth(page, w)
    for (const { g, key } of ways) {
      const fit = await fitOf(page, T[g])
      const what = `${g} at ${w.width} px`
      expect(fit.title.width, `${what}: the title keeps its share`).toBeGreaterThanOrEqual(TITLE_MIN.greyed)
      expect(fit.past, `${what}: nothing is drawn past the row's edges`).toEqual([])
      expect(fit.row.right, `${what}: the row ends inside the window`).toBeLessThanOrEqual(w.width)
      expect(fit.label, `${what}: its words are drawn`).not.toBeNull()
      expect(fit.label!.width, `${what}: enough of its words to read`).toBeGreaterThanOrEqual(120)
      expect(fit.show, `${what}: Show is on screen and takes the press`).toMatchObject({ inWindow: true, takesPress: true })
      if (isPhone(w)) expect(fit.show.zone, `${what}: a finger's zone`).toBeGreaterThanOrEqual(44)
      expect(fit.keys.filter((k) => k === 'Show'), `${what}: one key named Show`).toHaveLength(1)
      expect(fit.keys.filter((k) => k !== 'Show'), `${what}: its other key`).toEqual(key ? [key] : [])
      expect(fit.dots, `${what}: no dot on a greyed row`).toEqual({ state: 0, unread: 0 })
      said[g] = fit.label!.text
    }
    await rowOf(page, T.move).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `greyed-${w.width}`)
  }

  // The row's Show goes to the card in the List, which says the same words and has the key that goes where the thread went.
  await atWidth(page, WIDTHS[0])
  await rowOf(page, T.merge).getByTestId('org-thread-show').click()
  await expect(page.locator(cardSel(T.merge))).toBeVisible({ timeout: 20_000 })
  for (const { g, key } of ways) {
    const card = page.locator(cardSel(T[g]))
    await expect(card, `${g}: its card in the List is greyed`).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
    await expect(card.getByTestId('thread-ack-stay-label'), `${g}: the row said what its card says`).toHaveText(said[g]!)
    await expect(card.getByTestId('thread-stay-gone-key'), `${g}: the card's key`).toHaveText(key ?? 'Show')
  }
  // A key of another name works from the row: Unsnooze brings the thread back, its row live again.
  await treeKey(page).click()
  await expect(tree(page)).toBeVisible()
  await rowOf(page, T.snooze).getByTestId('thread-stay-gone-key').click()
  await expect(rowOf(page, T.snooze), 'the row is live again').not.toHaveAttribute('data-ack-stay-box', '', { timeout: 20_000 })
  await listKey(page).click()
})

test('a row of a task below gives its title the room, and every row has one dot, at every width', async ({ page }) => {
  await openTree(page)
  const needsHim = [T.first, ...T.under, ...T.below]
  for (const w of WIDTHS) {
    await atWidth(page, w)
    // 3. The title before the label.
    for (const id of T.below) {
      const fit = await fitOf(page, id)
      const what = `a row of the task below at ${w.width} px`
      expect(fit.past, `${what}: nothing is drawn past the row's edges`).toEqual([])
      expect(fit.title.width, `${what}: the title keeps its room`).toBeGreaterThanOrEqual(TITLE_MIN.from)
      if (fit.from) {
        expect(fit.from.hover, `${what}: the label's hover says it whole`).toContain(BELOW)
        if (fit.title.cut) expect(fit.title.width, `${what}: a cut title is never the shorter of the two`).toBeGreaterThanOrEqual(fit.from.width)
        expect(fit.from.width, `${what}: a label drawn can be read`).toBeGreaterThanOrEqual(80)
      }
      if (!isPhone(w)) expect(fit.from, `${what}: the label is drawn where there is room`).not.toBeNull()
      expect(fit.show, `${what}: Show is on screen and takes the press`).toMatchObject({ inWindow: true, takesPress: true })
    }
    // 5. One dot says a row needs him: its state mark, never an unread dot beside it, though a reply waits unread on it.
    await expect(rowOf(page, T.under[0]!)).toHaveAttribute('data-unread', 'true')
    for (const id of needsHim) expect((await fitOf(page, id)).dots, `the row of ${id} at ${w.width} px: its state mark alone`).toEqual({ state: 1, unread: 0 })
    // A row whose state says something else (its group is folded until he opens it) keeps the one unread dot of a reply that waits on it.
    await openTreeGroups(page)
    const wait = rowOf(page, T.wait)
    await expect(wait.getByTestId('org-thread-state')).not.toHaveText(/Need you/)
    const waits = (await wait.getAttribute('data-unread')) === 'true'
    expect((await fitOf(page, T.wait)).dots, `a row that does not need him at ${w.width} px: its unread dot when a reply waits`).toEqual({ state: 1, unread: waits ? 1 : 0 })
    await rowOf(page, T.below[0]!).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `from-${w.width}`)
    await rowOf(page, T.first).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `dots-${w.width}`)
  }
})
