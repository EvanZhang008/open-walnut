/**
 * The rows of the Tree of a Threads list (experiment threads_cards_tree; web/src/components/org/
 * thread-fold.tsx ThreadFoldedItem, stay-label.tsx, useAckStay.tsx useCardOpen) at a desk and on a
 * phone. Five rules are held here, each as its class, on made-up garden threads, with another task
 * (its own session) as the second writer:
 *
 *  1. a greyed row (closed, snoozed, merged, moved by another's write) names its thread, says what
 *     happened inside the row, and its Show is on screen and takes the press, at 1280, 390 and 359 px;
 *  2. a thread another task closes, snoozes, merges or moves WHILE the user reads the Tree keeps its row,
 *     greyed, with the words its card says in the List; the row is exactly as tall as it was and no row
 *     under it moves, at every width (the page stays still): a narrow row says the one word of what
 *     happened, the sentence being its label's hover and name;
 *  3. a row of a task below gives its title the room: the "From ..." label is never wider than a cut
 *     title, and where the row has room for neither it is not drawn;
 *  4. a row has one key named Show, its own: a moved or merged row says where the thread went in words;
 *     a key of another name (Reopen, Unsnooze) stays on the row;
 *  5. a row has one dot, its state mark's: red when its word is Needs you, quiet on every other row, one
 *     the user snoozed with a reply unread too; no second dot beside it.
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
import { wheelToMiddle } from './thread-light-helpers'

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
/** Each width has threads of its own to be taken: a walk changes what it reads. */
const WALKS = [{ width: 1280, height: 900, tag: '1' }, { width: 390, height: 844, tag: '2' }, { width: 359, height: 844, tag: '3' }] as const
type Walk = (typeof WALKS)[number]
const goneId = (w: Walk, g: Gone | 'into') => tid(`${w.tag}${['move', 'close', 'snooze', 'merge', 'into'].indexOf(g)}`)
const T = {
  first: tid('f0'), under: [tid('e0'), tid('e1'), tid('e2'), tid('e3')], wait: tid('c0'), waitUnread: tid('c1'), asideUnread: tid('c2'), seen: tid('f1'),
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

/** The same card opened by its node with a result, for the close: over an unread answer to a question of his no close goes through (4877ff083c). */
function resultCard(id: string, title: string, min: number) {
  const { messages, ...c } = readCard(id, title, min)
  return { ...c, messages: [], opener: { from: 'node', text: messages[0]!.answer.text, at: at(min) } }
}

/**
 * A decision with nothing on it left to read. Since 2026-12-24 (a session's wait is a snooze with a time) a task's own
 * snooze puts away only what he has read, and since 2026-12-28 no question that still asks him (thread-view.ts snoozedNow),
 * so another task takes this one with its question taken back in the same write.
 */
function decideCard(id: string, title: string, min: number) {
  const c = readCard(id, title, min)
  return { ...c, state: 'needs', needsAt: at(min), askId: `ask-${id.slice(3)}`, ask: 'Which day do we start?', messages: c.messages.map((m) => ({ ...m, readAt: at(min - 1) })) }
}

// One worker, in order, and a test that fails leaves the next to run.
test.describe.configure({ mode: 'default' })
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
    // The same with its answer read: still his to close, nothing unread on it.
    (() => { const c = readCard(T.seen, `Water the tomatoes ${STAMP}`, 21); return { ...c, messages: c.messages.map((m) => ({ ...m, readAt: at(19) })) } })(),
    // A question of his that waits, with an answer for him he has not read.
    {
      id: T.waitUnread, title: `Book the chipper ${STAMP}`, titled: true, state: 'pending', createdAt: at(125), updatedAt: at(72), latest: 'The hire shop holds one for Saturday', latest_at: at(72),
      messages: [{ id: `tm-${T.waitUnread.slice(3)}1`, at: at(125), text: 'Can we hire a chipper for Saturday?', via: 'chat', answer: { at: at(72), text: 'The hire shop holds one for Saturday, they confirm the price tomorrow.', part: true } }],
    },
    // An answer he has not read, on a card he put aside: its row says Snoozed.
    { ...readCard(T.asideUnread, `Sharpen the shears ${STAMP}`, 76), snoozed: { until: new Date(now + 3 * 86_400_000).toISOString(), at: at(75) } },
    ...WALKS.flatMap((w, n) => [...GONE, 'into' as const].map((g, i) => (g === 'snooze' ? decideCard : g === 'close' ? resultCard : readCard)(goneId(w, g), TITLES[g], 30 + n * 6 + i))),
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

const WIDTHS = WALKS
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
  /** The stay's label (a greyed row): the sentence it holds, its hover, and what of it is drawn (the sentence, or narrow its one word) with its width. */
  label: { text: string; hover: string; drawn: string; width: number } | null
  /** The "From ..." label: its drawn width and hover text; null when not drawn. */
  from: { width: number; hover: string } | null
  /** The row's dots: its state mark's (drawn, and red or not), and any other dot drawn in the row. */
  dots: { state: number; red: boolean; other: number }
}

/** What the Tree's row of `id` draws, measured as drawn: each part cut to the boxes that clip it. */
async function fitOf(page: Page, id: string): Promise<Fit> {
  // By the wheel, as a person gets there: the page puts a list back that a script moved.
  await wheelToMiddle(rowOf(page, id).first())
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
    const sentence = word?.querySelector<HTMLElement>('.thread-ack-stay-word') ?? null
    const short = word?.querySelector<HTMLElement>('.thread-ack-stay-short') ?? null
    // What of the label is drawn: its one word where that is shown, else the sentence (a clipped part is 1 px: not drawn).
    const shown = short && getComputedStyle(short).display !== 'none' ? short : sentence
    const shownBox = shown ? drawn(shown) : null
    const wordDrawn = !!shownBox && shownBox.width > 2
    const from = row.querySelector<HTMLElement>('[data-testid="org-thread-from"]')
    const fromBox = from ? drawn(from) : null
    const stateDot = row.querySelector<HTMLElement>('[data-testid="org-thread-state"] > i')
    // The red of what needs him, as the browser says a colour.
    const probe = document.createElement('i')
    probe.style.background = 'var(--error, #FF3B30)'
    row.append(probe)
    const red = getComputedStyle(probe).backgroundColor
    probe.remove()
    return {
      row: { left: r.left, right: r.right, height: r.height },
      title: { width: drawn(title)?.width ?? 0, cut: title.scrollWidth > title.clientWidth + 1 },
      past,
      show: { inWindow: s.left >= 0 && s.right <= window.innerWidth && s.top >= 0 && s.bottom <= window.innerHeight, takesPress: !!hit && (hit === show || show.contains(hit)), zone: row.querySelector('.top-thread-line')!.getBoundingClientRect().height },
      keys: Array.from(row.querySelectorAll('button')).filter((b) => b.getClientRects().length > 0).map((b) => (b.textContent ?? '').trim()),
      label: word && sentence ? { text: (sentence.textContent ?? '').trim(), hover: word.title, drawn: wordDrawn ? (shown!.textContent ?? '').trim() : '', width: wordDrawn ? shownBox!.width : 0 } : null,
      from: from && fromBox ? { width: fromBox.width, hover: from.title } : null,
      dots: { state: stateDot && stateDot.getClientRects().length > 0 && getComputedStyle(stateDot).opacity !== '0' ? 1 : 0, red: !!stateDot && getComputedStyle(stateDot).backgroundColor === red, other: Array.from(row.querySelectorAll('.task-unread-dot, .top-thread-dot')).filter((d) => d.getClientRects().length > 0).length },
    }
  })
}

/** Every row of the Tree: its thread, where its top is on screen and how tall it is. */
const boxes = (page: Page) => tree(page).evaluate((el) => Object.fromEntries(Array.from(el.querySelectorAll<HTMLElement>('li[data-thread-id]')).map((c) => { const r = c.getBoundingClientRect(); return [c.dataset.threadId!, { top: r.top, height: r.height }] })))

const plain = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('<when>', '.+')}$`)
/** The least a title keeps of a greyed row (wide, narrow), and of a row with a "From ..." label (px). */
const TITLE_MIN = { greyed: 120, narrow: 100, from: 64 }

const SHORT: Record<Gone, string> = { close: 'Closed', snooze: 'Snoozed', merge: 'Merged', move: 'Moved' }

for (const w of WALKS) {
  test(`${w.width} px: a thread another task takes while he reads the Tree keeps its row, greyed, as tall as it was, saying what its card says, with one Show`, async ({ page, request }) => {
    await openTree(page)
    await atWidth(page, w)
    const ways: Array<{ g: Gone; data: Record<string, unknown>; tail?: string; words: RegExp; key: string | null }> = [
      { g: 'close', data: { close: 'acked', close_why: 'Every bed has its label' }, words: plain(`Closed by ${WRITER}: Every bed has its label. Moved to Done`), key: 'Reopen' },
      { g: 'snooze', data: { state: 'pending', snooze: '3d' }, words: plain(`Snoozed until <when> by ${WRITER}`), key: 'Unsnooze' },
      { g: 'merge', data: { merge_into: goneId(w, 'into'), left_open: 'none' }, words: plain(`Merged into \u201c${TITLES.into}\u201d by ${WRITER}`), key: null },
      { g: 'move', data: { to: BESIDE, why: 'It is about the seed trays' }, tail: '/move', words: plain(`Moved to <when> by ${WRITER}`), key: null },
    ]
    // 2. Each write lands while the Tree shows: the row stays where it is, greyed, exactly as tall as it was, and no row under it moves.
    for (const { g, data, tail, words } of ways) {
      const id = goneId(w, g)
      const row = rowOf(page, id)
      await expect(row, `${g}: its row before the write`).toHaveCount(1)
      await row.first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await afterRest(page)
      const before = await boxes(page)
      await write(request, id, data, tail)
      await expect(row, `${g}: the row stays, greyed`).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
      await expect(row.locator('.thread-ack-stay-word'), `${g}: it says what happened`).toHaveText(words)
      await expect(row.getByTestId('thread-ack-stay-label'), `${g}: the whole of it is the label's hover`).toHaveAttribute('title', words)
      await expect(row.getByTestId('org-thread-title'), `${g}: it names its thread`).toHaveText(TITLES[g])
      await afterRest(page)
      const after = await boxes(page)
      const mine = before[id]!
      expect(Math.abs(after[id]!.height - mine.height), `${g} at ${w.width} px: the greyed row is as tall as it was (${mine.height} px, now ${after[id]!.height})`).toBeLessThanOrEqual(1)
      const moved = Object.entries(before).filter(([, b]) => b.top >= mine.top).map(([at, b]) => ({ id: at, by: after[at] === undefined ? null : Math.round((after[at]!.top - b.top) * 10) / 10 })).filter((m) => m.by === null || Math.abs(m.by) > 1)
      expect(moved, `${g} at ${w.width} px: its row and every row under it stand where they stood`).toEqual([])
    }

    // 1 and 4. The title, what happened and Show are inside the row, and Show is the row's one key of that name.
    const said: Partial<Record<Gone, string>> = {}
    for (const { g, key } of ways) {
      const fit = await fitOf(page, goneId(w, g))
      const what = `${g} at ${w.width} px`
      expect(fit.title.width, `${what}: the title keeps its share`).toBeGreaterThanOrEqual(isPhone(w) ? TITLE_MIN.narrow : TITLE_MIN.greyed)
      expect(fit.past, `${what}: nothing is drawn past the row's edges`).toEqual([])
      expect(fit.row.right, `${what}: the row ends inside the window`).toBeLessThanOrEqual(w.width)
      expect(fit.label, `${what}: its label`).not.toBeNull()
      if (!isPhone(w)) {
        // A wide row says the sentence.
        expect(fit.label!.drawn, `${what}: the sentence is drawn`).toBe(fit.label!.text)
        expect(fit.label!.width, `${what}: enough of it to read`).toBeGreaterThanOrEqual(120)
      } else if (!key) {
        // A narrow row says the one word; beside a key the key says it, and the word may give way.
        expect(fit.label!.drawn, `${what}: its one word`).toBe(SHORT[g])
        expect(fit.label!.width, `${what}: the word can be read`).toBeGreaterThanOrEqual(30)
      } else expect(['', SHORT[g]], `${what}: its one word, or none beside its key`).toContain(fit.label!.drawn)
      expect(fit.label!.hover, `${what}: the sentence is the label's hover`).toBe(fit.label!.text)
      expect(fit.show, `${what}: Show is on screen and takes the press`).toMatchObject({ inWindow: true, takesPress: true })
      if (isPhone(w)) expect(fit.show.zone, `${what}: a finger's zone`).toBeGreaterThanOrEqual(44)
      expect(fit.keys.filter((k) => k === 'Show'), `${what}: one key named Show`).toHaveLength(1)
      expect(fit.keys.filter((k) => k !== 'Show'), `${what}: its other key`).toEqual(key ? [key] : [])
      expect(fit.dots, `${what}: no dot on a greyed row`).toMatchObject({ state: 0, other: 0 })
      said[g] = fit.label!.text
    }
    await rowOf(page, goneId(w, 'move')).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `greyed-${w.width}`)
    if (isPhone(w)) return

    // The row's Show goes to the card in the List, which says the same words and has the key that goes where the thread went.
    await rowOf(page, goneId(w, 'merge')).getByTestId('org-thread-show').click()
    await expect(page.locator(cardSel(goneId(w, 'merge')))).toBeVisible({ timeout: 20_000 })
    for (const { g, key } of ways) {
      const card = page.locator(cardSel(goneId(w, g)))
      await expect(card, `${g}: its card in the List is greyed`).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
      await expect(card.getByTestId('thread-ack-stay-label'), `${g}: the row said what its card says`).toHaveText(said[g]!)
      await expect(card.getByTestId('thread-stay-gone-key'), `${g}: the card's key`).toHaveText(key ?? 'Show')
    }
    // A key of another name works from the row: Unsnooze brings the thread back, its row live again.
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    await rowOf(page, goneId(w, 'snooze')).getByTestId('thread-stay-gone-key').click()
    await expect(rowOf(page, goneId(w, 'snooze')), 'the row is live again').not.toHaveAttribute('data-ack-stay-box', '', { timeout: 20_000 })
    await listKey(page).click()
  })
}

test('a row of a task below gives its title the room, and every row has one dot, at every width', async ({ page }) => {
  await openTree(page)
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
    // 5. One dot a row, its state mark's: red when the row needs him, to decide or to read, or a reply waits unread.
    await openTreeGroups(page)
    const dotsOf = async (id: string) => (await fitOf(page, id)).dots
    for (const id of T.below) expect(await dotsOf(id), `a row that asks him to decide at ${w.width} px`).toEqual({ state: 1, red: true, other: 0 })
    for (const id of [T.first, ...T.under, T.waitUnread]) {
      await expect(rowOf(page, id), 'the fixture row holds a reply he has not read').toHaveAttribute('data-unread', 'true')
      await expect(rowOf(page, id).getByTestId('org-thread-state')).toHaveText('Needs you')
      expect(await dotsOf(id), `the row of ${id} at ${w.width} px, a reply unread: one red dot`).toEqual({ state: 1, red: true, other: 0 })
      await expect(rowOf(page, id).getByTestId('org-thread-folded-unread'), 'said once for a screen reader').toHaveText('A reply you have not read')
    }
    // A thread the user snoozed: its row says Snoozed and nothing beside that word, even with a reply unread.
    await expect(rowOf(page, T.asideUnread).getByTestId('org-thread-state')).toHaveText('Snoozed')
    await expect(rowOf(page, T.asideUnread).getByTestId('org-thread-folded-unread')).toHaveCount(0)
    for (const id of [T.seen, T.wait, T.asideUnread]) {
      await expect(rowOf(page, id), 'the row asks him to read nothing').not.toHaveAttribute('data-unread', 'true')
      expect(await dotsOf(id), `the row of ${id} at ${w.width} px, nothing asked of him: one quiet dot`).toEqual({ state: 1, red: false, other: 0 })
    }
    await rowOf(page, T.below[0]!).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await still(page, `from-${w.width}`)
    await still(page, `dots-${w.width}`)
  }
})
