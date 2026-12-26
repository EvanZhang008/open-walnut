/**
 * The feed probe (experiment threads_feed_stable): while he reads a Threads list, the server adds,
 * closes, moves, grows, shrinks or rewrites threads (as an agent's write, his Acknowledge from another
 * screen, a read after a reconnect would: thread-feed-stable-changes.ts). For every change x where
 * he is (the pointer on the row in the middle, the pointer outside the list, typing in that row, a
 * touch screen) x where he scrolled (the top, the middle, the end of one group with the next head in
 * view): how far each card he sees moves, in every painted frame.
 *
 * With the switch on, every card in view stays within 2 px, but where the card a change acts on
 * was on screen and the change is that card's own move to another group, its own growth (measured
 * only: the cards below it move with it) or a close (the close motion's own run). The very top is
 * no exception (2026-12-23, web/src/components/org/shows-new-at-top.ts is off): a card that enters
 * above what he sees there, typing in no field, is judged as every other cell (nothing he sees
 * moves) and that cell also checks the card is not drawn among the cards he sees. With it off
 * (FEED_STABLE=0) the cells are written and nothing is judged: the table before.
 *
 * Env: FEED_VIEW = w1440 | w800 | touch; FEED_SURFACES = only,pane,org; FEED_FULL=1 every presence
 * (by default the pointer on the row and outside the list); FEED_ONLY=<parts of the changes' names, with | between>.
 * Its switches are those of the build the user runs, on the page and on the server: he sees no other page.
 * Output: $FEED_OUT (test-results/feed) cells-<on|off>-<view>-<surface>.json and table-*.md.
 * Invented garden data on the test server; never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { STAMP, call, sel, type Node } from './threads-hold-changes'
import { keepSocket, settled } from './threads-hold-page'
import { CHANGES, HELD_DOT, releaseHeld, seed, takeLines, type Change, type FeedCtx, type Pick } from './thread-feed-stable-changes'
import { discoverBrowserFixture } from './codex-test-audit'
import { SEEN_LINE_PX } from '../../../web/src/hooks/scroll-anchor'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const OUT = process.env.FEED_OUT ?? 'test-results/feed'
const VIEW = (process.env.FEED_VIEW ?? 'w1440') as 'w1440' | 'w800' | 'touch'
const SURFACES = (process.env.FEED_SURFACES ?? 'only,pane').split(',') as Array<'only' | 'pane' | 'org'>
const STABLE = process.env.FEED_STABLE !== '0'
const ONLY = (process.env.FEED_ONLY ?? '').split('|').filter(Boolean)
const PROJECT = `Orchard feed ${STAMP}`
/** The Threads switches on in the build the user runs, beside those the feed itself is made of (FLAGS). */
const BUILD_FLAGS = [
  'threads_reply_tag', 'threads_done_has_result', 'threads_card_whole', 'ask_threads', 'threads_card_check', 'threads_line_words_current',
  'threads_layers_auto', 'threads_hand_quoted', 'threads_ask_is_needs', 'threads_ack_stays', 'threads_box_input', 'threads_holding_ack', 'threads_reply_said', 'threads_followup_joins',
  'threads_apart_own_card', 'threads_branch_keeps_parent', 'threads_settle_seen_own', 'threads_ack_every_card', 'threads_compact', 'threads_organize',
  'threads_explicit_open', 'threads_sweep', 'threads_cards_tree', 'threads_keys_below', 'threads_time_view', 'thread_id_links', 'threads_ref_cards', 'threads', 'reply_turn_threads',
  'threads_kept_by_walnut', 'threads_answer_before_ask', 'threads_working_by_task', 'threads_leave_at_once', 'threads_choice_reads_box', 'threads_requests',
  'threads_request_readable', 'threads_one_matter_open', 'threads_search', 'threads_conversation_status', 'threads_chat_cards', 'threads_chat_first',
]
const FLAGS = ['threads_card_boxes', 'threads_reply_is_card', 'threads_card_full', 'threads_close_motion', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_stream',
  'threads_layers', 'threads_one_matter', 'threads_modes', 'task_threads', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'ack_means_known', 'threads_one_card', 'brief_off',
  'org_leaders', 'quiet_rail', 'topics', ...(STABLE ? ['threads_feed_stable'] : []),
  // The page stays still by every rule of it: with the Clear all key no clock takes a "Moved to" line away under his eyes
  // (OrgThreadsByState.tsx MoveNote `kept`). Without it the line a step before left goes 6 s later, 38 px, in any cell.
  'threads_ack_clear', ...BUILD_FLAGS]
// threads_feed_stable on the server too: it stamps when each thread entered its group and serves it (core/org/thread-entry-read.ts).
const SERVER_FLAGS = ['task_threads', 'letters_as_threads', 'reply_thread_line', 'org_leaders', 'threads_modes', 'threads_one_matter', ...(STABLE ? ['threads_feed_stable'] : []),
  // The statuses are the server's to serve: without them the page falls back to an older rule his build never draws.
  'threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up',
  'threads_ack_stays', 'threads_holding_ack', 'threads_choice_reads_box']
let releaseServer: RestoreServerFlags | null = null
const made: string[] = []
const ids = { task: '', sid: '', lead: '', leadSid: '' }
const TOLERANCE = 2

test.describe.configure({ mode: 'serial' })
// It ends by itself (2026-12-26: a run stood still after its last printed cell until the host's own limit, over an hour later): no
// step waits longer than STEP_MS, no cell longer than CELL_MS, and past RUN_MS the cells left are named, not driven.
const STEP_MS = 30_000
const CELL_MS = 4 * 60_000
const RUN_MS = 45 * 60_000
test.setTimeout(RUN_MS + 10 * 60_000)
const VIEWPORTS = { w1440: { viewport: { width: 1440, height: 900 } }, w800: { viewport: { width: 800, height: 900 } }, touch: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } }
test.use({ ...VIEWPORTS[VIEW], actionTimeout: STEP_MS })

type Presence = 'rest' | 'outside' | 'touch' | 'focus'
type Pos = 'top' | 'middle' | 'boundary'
const PRESENCES: Presence[] = VIEW === 'touch' ? ['touch', 'focus'] : process.env.FEED_FULL ? ['rest', 'outside', 'focus'] : ['rest', 'outside']

/**
 * The row at the middle of the view, the cards around it, and the nearest tall (open) card above it. A row he sees, by the
 * page's own rule (SEEN_LINE_PX: a line of it shows), and the first one too for a change that needs no card above (`first`):
 * at the very top a tall first card is what he looks at, and the 17 px of the next one under it are not (2026-12-26).
 */
function pickMid(page: Page, a: { box: string; focus: boolean; first: boolean; prefer?: string | null }) {
  return page.evaluate((a) => {
    const box = document.querySelector<HTMLElement>(a.box)!
    const r = box.getBoundingClientRect()
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight)
    const mid = (top + bottom) / 2
    const cards = [...box.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')].filter((el) => el.getClientRects().length > 0)
    const groupOf = (el: Element) => (el.getAttribute('data-state') === 'needs' ? 'needs' : 'read')
    const hasIn = (el: HTMLElement) => { const i = el.querySelector('[data-testid="org-thread-follow-input"]')?.getBoundingClientRect(); return !!i && i.top >= top && i.bottom <= bottom && i.height > 0 }
    let pick = -1
    let best = Infinity
    cards.forEach((el, i) => {
      if ((a.prefer && el.dataset.threadId !== a.prefer) || (i < 1 && !a.first)) return
      const c = el.getBoundingClientRect()
      if (Math.min(c.bottom, bottom) - Math.max(c.top, top) < a.line || (a.focus && !hasIn(el))) return
      const d = c.top <= mid && c.bottom >= mid ? 0 : Math.min(Math.abs(c.top - mid), Math.abs(c.bottom - mid))
      if (d < best) { best = d; pick = i }
    })
    if (pick < 0) return null
    const el = cards[pick]!
    const c = el.getBoundingClientRect()
    let open = -1
    for (let i = pick - 1; i >= 0; i--) if (cards[i]!.getAttribute('data-state') === 'answered' && cards[i]!.getBoundingClientRect().height > 110) { open = i; break }
    const idOf = (i: number) => (i >= 0 && cards[i] ? cards[i]!.dataset.threadId! : null)
    return {
      id: el.dataset.threadId!, group: groupOf(el), top: c.top, height: c.height, above: idOf(pick - 1), aboveGroup: pick ? groupOf(cards[pick - 1]!) : null, above2: idOf(pick - 2),
      open: idOf(open), openGroup: open >= 0 ? groupOf(cards[open]!) : null, offMid: Math.round((c.top + c.height / 2 - mid) * 10) / 10,
    }
  }, { ...a, line: SEEN_LINE_PX }) as Promise<Pick | null>
}

/** The cards he sees, whole or in part, by id: at least a line of each shows. */
const inView = (page: Page, box: string) => page.evaluate(({ b, line }) => {
  const r = document.querySelector<HTMLElement>(b)!.getBoundingClientRect()
  const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight)
  return [...document.querySelectorAll<HTMLElement>(`${b} [data-testid="org-thread"]:not([data-copy])`)].filter((e) => { const c = e.getBoundingClientRect(); return e.getClientRects().length > 0 && Math.min(c.bottom, bottom) - Math.max(c.top, top) >= line }).map((e) => e.dataset.threadId!)
}, { b: box, line: SEEN_LINE_PX })

/** A point outside the list box, over the chat or the page chrome. */
const outsidePoint = (page: Page, box: string) => page.evaluate((b) => {
  const el = document.querySelector<HTMLElement>(b)!
  const r = el.getBoundingClientRect()
  const cands = [{ x: 5, y: 5 }, { x: r.left / 2, y: (r.top + r.bottom) / 2 }, { x: (r.left + r.right) / 2, y: Math.max(2, r.top / 2) }, { x: r.left - 6, y: 80 }, { x: Math.min(window.innerWidth - 3, r.right + 6), y: 80 }]
  return cands.find((p) => p.x >= 0 && p.y >= 0 && p.x < window.innerWidth && !(p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) && !el.contains(document.elementFromPoint(p.x, p.y))) ?? { x: 5, y: 5 }
}, box)

/** Every id's top in each painted frame (and again after the page's own resize observers). */
const startSampling = (page: Page, box: string, rowIds: string[]) => page.evaluate(({ box, rowIds }) => {
  const w = window as Window & { feedS?: { on: boolean; ys: number[][]; ro: ResizeObserver; frames: number } }
  const read = (id: string) => { const e = document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`); return e && e.getClientRects().length ? e.getBoundingClientRect().top : NaN }
  const b = document.querySelector<HTMLElement>(box)!
  const st = { on: true, ys: rowIds.map(() => [] as number[]), frames: 0, ro: new ResizeObserver(() => { if (st.on && st.frames) rowIds.forEach((id, k) => { st.ys[k]![st.frames - 1] = read(id) }) }) }
  w.feedS = st
  for (const c of Array.from(b.children)) st.ro.observe(c)
  const tick = () => requestAnimationFrame(() => { if (!st.on) return; rowIds.forEach((id, k) => st.ys[k]!.push(read(id))); st.frames++; tick() })
  tick()
}, { box, rowIds })
const stopSampling = (page: Page) => page.evaluate(() => {
  const st = (window as Window & { feedS?: { on: boolean; ys: number[][]; ro: ResizeObserver; frames: number } }).feedS!
  st.on = false
  st.ro.disconnect()
  return { ys: st.ys, frames: st.frames }
})

/** No close plays: what a change took away has gone. */
async function played(page: Page, box: string) {
  await expect.poll(() => page.locator(`${box} [data-leaving]`).count(), { timeout: 20_000 }).toBe(0)
}
/** The page settles between two cells: no close plays, and each "Moved to" line is taken away by its own key (no clock does it: FLAGS). */
async function quiet(page: Page, box: string) {
  await expect.poll(async () => {
    await takeLines(page, box)
    return page.locator(`${box} [data-testid="org-thread-move-note"]`).count()
  }, { timeout: 20_000 }).toBe(0)
  await played(page, box)
}

interface Cell {
  surface: string; view: string; stable: boolean; pos: Pos; presence: Presence; change: string; row?: string; targetOnScreen?: boolean; judged?: boolean; exempt?: string
  rowMaxDev?: number; visMaxDev?: number; visWorst?: string | null; visible?: number; held?: boolean; frames?: number; scrollTop?: string; note?: string; changedBy?: string; moves?: string[]
}
const round = (v: number) => Math.round(v * 10) / 10

async function setPos(page: Page, box: string, pos: Pos) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  await page.evaluate((b) => { document.querySelector<HTMLElement>(b)!.scrollTop = 0 }, box)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.evaluate(([b, p]) => {
    const el = document.querySelector<HTMLElement>(b!)!
    if (p === 'top') { el.scrollTop = 0; return }
    if (p === 'middle') { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); return }
    // The end of the first open list at 40% of the view (a group, or the plain list's open cards), the next one's start below it.
    const first = el.querySelector('[data-testid="org-thread-group"][data-open="true"]') ?? el.querySelector('[data-testid="org-thread-list"][data-show="open"]')
    const cards = first ? [...first.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')] : []
    const last = cards.at(-1)
    if (!last) return
    const br = el.getBoundingClientRect()
    el.scrollTop += last.getBoundingClientRect().bottom - (br.top + el.clientHeight * 0.4)
  }, [box, pos])
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  if (pos !== 'boundary') return
  // A boundary cell tests something only when the list really scrolled there and a row of the next list shows below.
  const real = await page.evaluate((b) => {
    const el = document.querySelector<HTMLElement>(b)!
    const first = el.querySelector('[data-testid="org-thread-group"][data-open="true"]') ?? el.querySelector('[data-testid="org-thread-list"][data-show="open"]')
    const last = first ? [...first.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')].at(-1) : null
    const r = el.getBoundingClientRect()
    const below = [...el.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy]), [data-testid="org-thread-group-head"], .org-threads-closed-toggle')]
      .some((x) => !first!.contains(x) && x.getBoundingClientRect().top > (last?.getBoundingClientRect().bottom ?? Infinity) - 1 && x.getBoundingClientRect().top < Math.min(r.bottom, window.innerHeight) - 1)
    return { scrolled: el.scrollTop > 0, below, last: !!last }
  }, box)
  if (!real.scrolled || !real.below || !real.last) throw new Error(`not a boundary: ${JSON.stringify(real)}`)
}

/** Where a cell is, on the run's output (FEED_TRACE=1): a cell that hangs says at which step. */
const phase = (what: string) => { if (process.env.FEED_TRACE) console.log(`[phase] ${new Date().toISOString().slice(11, 19)} ${what}`) }

async function runCell(page: Page, request: APIRequestContext, surface: 'only' | 'pane' | 'org', node: Node, box: string, pos: Pos, presence: Presence, ch: Change): Promise<Cell> {
  const cell: Cell = { surface, view: VIEW, stable: STABLE, pos, presence, change: ch.name }
  phase(`${pos} ${presence} ${ch.name}: start`)
  const away = async () => { if (VIEW !== 'touch') { const o = await outsidePoint(page, box); await page.mouse.move(o.x, o.y) } }
  await away()
  await releaseHeld(page, box)
  await quiet(page, box)
  await settled(page, box)
  phase('settled')
  await setPos(page, box, pos)
  phase('placed')
  const first = ch.who === 'any' || ch.who === 'self'
  let p = await pickMid(page, { box, first, focus: presence === 'focus' })
  // A change that acts on no card in view and makes the list its own first needs no row yet: the one there after that is read.
  const later = !!ch.prepare && ch.who === 'any'
  if (!p && !later) return { ...cell, note: 'cannot drive: no row with a card above it at the middle (or no Follow up box in view)' }
  const other = node.task === ids.task ? { task: ids.lead, sid: ids.leadSid } : { task: ids.task, sid: ids.sid }
  const mk = (q: Pick | null): FeedCtx => ({ page, request, node, other, box, target: !q ? null : ch.who === 'above' ? q.above : ch.who === 'open' ? q.open : ch.who === 'self' ? q.id : null, targetGroup: !q ? null : ch.who === 'above' ? q.aboveGroup : ch.who === 'open' ? q.openGroup : ch.who === 'self' ? q.group : null })
  if (ch.who !== 'any' && !mk(p).target) return { ...cell, note: `cannot drive: no ${ch.who === 'open' ? 'tall open card' : 'card'} above the middle row` }
  if (ch.prepare) {
    await ch.prepare(mk(p))
    await settled(page, box)
    await setPos(page, box, pos)
    const again = await pickMid(page, { box, first, focus: presence === 'focus', prefer: p?.id })
      // A change of the card above, or of no card in view, takes whatever row the first step brought to the middle.
      ?? (ch.who === 'above' || ch.who === 'any' ? await pickMid(page, { box, first, focus: presence === 'focus' }) : null)
    if (!again) return { ...cell, note: 'cannot drive: the row left the middle after the first step' }
    p = { ...again, open: ch.who === 'open' ? p!.open : again.open, openGroup: ch.who === 'open' ? p!.openGroup : again.openGroup }
  }
  if (!p) return { ...cell, note: 'cannot drive: no row at the middle' }
  const rowBox = (await page.locator(sel(box, p.id)).boundingBox())!
  const bb = (await page.locator(box).boundingBox())!
  if (presence === 'rest') await page.mouse.move(rowBox.x + Math.min(24, rowBox.width / 2), Math.min(Math.max(bb.y + bb.height / 2, rowBox.y + 2), rowBox.y + rowBox.height - 2), { steps: 4 })
  else if (presence === 'focus') {
    await page.evaluate((s) => document.querySelector<HTMLElement>(s)?.focus({ preventScroll: true }), `${sel(box, p.id)} [data-testid="org-thread-follow-input"]`)
    await page.keyboard.type('net it', { delay: 5 })
  }
  await page.waitForTimeout(300)
  const c = mk(p)
  const visible = await inView(page, box)
  const watch = [...new Set([p.id, ...visible])]
  const y0 = await page.evaluate((ws) => ws.map((id) => { const e = document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`); return e ? e.getBoundingClientRect().top : NaN }), watch)
  const heightOf = (id: string) => page.locator(sel(box, id)).evaluate((e) => e.getBoundingClientRect().height)
  const h0 = await page.evaluate((ws) => ws.map((id) => document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)?.getBoundingClientRect().height ?? 0), watch)
  cell.row = p.id
  cell.targetOnScreen = !!c.target && visible.includes(c.target)
  cell.visible = visible.length
  const startTop = await page.evaluate((b) => document.querySelector<HTMLElement>(b)!.scrollTop, box)
  await startSampling(page, box, watch)
  phase('run')
  const run = await ch.run(c, p, surface)
  if (!run) { await stopSampling(page); return { ...cell, note: 'cannot drive: the change had no card to act on' } }
  await expect.poll(run.done, { timeout: 30_000, message: `${surface} ${pos} ${presence}: ${ch.name}` }).toBe(true)
  // A close plays to its end before the frames are read (its hold, its fade, the cards closing up).
  await page.waitForTimeout(700)
  await played(page, box).catch(() => undefined)
  await page.waitForTimeout(300)
  phase('read')
  const s = await stopSampling(page)
  cell.held = (await page.locator(`${box} ${HELD_DOT}`).count()) > 0
  const devOf = (k: number) => s.ys[k]!.filter((v) => !Number.isNaN(v)).reduce((m, v) => (Math.abs(v - y0[k]!) > Math.abs(m) ? v - y0[k]! : m), 0)
  let worst = 0
  let worstId: string | null = null
  const shorter = run.shrinks && watch.includes(run.shrinks) ? Math.max(0, h0[watch.indexOf(run.shrinks)]! - await heightOf(run.shrinks)) : 0
  // At the very top with the pointer on no card the list holds the card at the top of the view (useThreadsHold.ts) and makes no
  // room above it (useScrollAnchor.ts `own`): a card he sees that gets shorter keeps its top, and the cards under it come up by
  // exactly what it lost. With the pointer on a card, that one holds, and the shorter card above comes down to it.
  const topHeld = shorter > 0 && startTop === 0 && presence === 'outside'
  const movedOf = (k: number) => {
    const d = devOf(k)
    if (topHeld) return d < 0 && y0[k]! > y0[watch.indexOf(run.shrinks!)]! ? d + shorter : d
    // It came down by what it lost, its foot where it was: only what goes past that is a move.
    return watch[k] === run.shrinks && d > 0 ? Math.max(0, d - shorter) : d
  }
  cell.rowMaxDev = round(topHeld ? movedOf(0) : devOf(0))
  watch.forEach((id, k) => {
    if (id === c.target || Number.isNaN(y0[k]!)) return
    const d = movedOf(k)
    if (Math.abs(d) > Math.abs(worst)) { worst = d; worstId = id }
  })
  cell.visMaxDev = round(worst)
  cell.visWorst = worstId
  cell.frames = s.frames
  cell.scrollTop = `${startTop}->${await page.evaluate((b) => document.querySelector<HTMLElement>(b)!.scrollTop, box)}`
  // A card kept where he reads it moved nothing: the cell is judged, to a pixel.
  const kept = STABLE && ((await run.kept?.()) ?? false)
  cell.exempt = cell.targetOnScreen && !kept ? ch.onScreen : undefined
  if (kept) cell.changedBy = 'kept in his view'
  else if (topHeld) cell.changedBy = `a card he sees got ${round(shorter)} px shorter, its top held`
  if (kept && Math.max(...[cell.rowMaxDev, cell.visMaxDev, c.target && watch.includes(c.target) ? devOf(watch.indexOf(c.target)) : 0].map(Math.abs)) > 1) {
    cell.note = 'error: a card in view moved more than 1 px while one was kept in its place'
    await page.screenshot({ path: `${OUT}/kept-moved-${surface}-${pos}-${presence}.png` })
  }
  // At the very top, typing in no field, as everywhere: a card that enters above what he sees is
  // never drawn among the cards he sees (shows-new-at-top.ts is off). It is drawn above the view, the
  // keeper holding what he reads, or it waits behind a dot; the cell is judged as every other, so
  // what he saw must not have moved either.
  if (STABLE && ch.entersAbove && pos === 'top' && presence !== 'focus') {
    const shown = run.shown
    const at = shown ? await page.evaluate(({ b, s, first, y }) => {
      const el = document.querySelector(s); const v = document.querySelector<HTMLElement>(b)!; const r = el?.getBoundingClientRect()
      const f = document.querySelector(`[data-testid="org-thread"][data-thread-id="${first}"]:not([data-copy])`)?.getBoundingClientRect()
      // Out of his view: not drawn, or wholly above the first card he saw, which stands where it stood.
      return { drawn: !!r, outOfView: !r || (!!f && r.bottom <= f.top + 1 && Math.abs(f.top - y) <= 2), scrollTop: v.scrollTop }
    }, { b: box, s: sel(box, shown), first: visible[0]!, y: y0[watch.indexOf(visible[0]!)]! }) : null
    if (!at?.outOfView) cell.note = `error: the new card is drawn among the cards he sees at the very top (${JSON.stringify(at)})`
  } else if (STABLE && ch.enters && pos === 'top' && presence !== 'focus') {
    // The same for a card entering anywhere in the list: it is judged as every other cell (no card he
    // sees moves), and it is drawn or it waits behind its dot: never lost.
    const drawn = run.shown ? await page.locator(sel(box, run.shown)).count() : 0
    if (run.shown && drawn !== 1 && !cell.held) cell.note = `error: the entering card is neither drawn nor behind a dot at the very top (drawn ${drawn})`
  }
  cell.judged = STABLE && !cell.exempt
  // A red says each card he saw: its name, where it stood, how tall, how far it went and in which frame it first moved.
  if (cell.judged && Math.max(Math.abs(cell.rowMaxDev), Math.abs(cell.visMaxDev)) > TOLERANCE) {
    const now = await page.evaluate((ws) => ws.map((id) => { const e = document.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`); return { name: e?.querySelector('[data-testid="org-thread-title"]')?.textContent?.slice(0, 20) ?? 'gone', h: e?.getBoundingClientRect().height ?? 0 } }), watch)
    cell.moves = watch.map((id, k) => `${id === p.id ? 'the row, ' : ''}${id === run.shrinks ? 'the shorter one, ' : ''}${now[k]!.name}: at ${round(y0[k]!)}, ${round(h0[k]!)} tall then ${round(now[k]!.h)}, moved ${round(devOf(k))} from frame ${s.ys[k]!.findIndex((v) => Math.abs(v - y0[k]!) > TOLERANCE)} of ${s.frames}`)
    await page.screenshot({ path: `${OUT}/moved-${surface}-${pos}-${presence}-${ch.name.slice(0, 24).replace(/\W+/g, '-')}.png` })
  }
  if (run.note) cell.changedBy = run.note()
  await away()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  phase('cleanup')
  await run.cleanup?.()
  await releaseHeld(page, box)
  await settled(page, box)
  return cell
}

/** `work`, or an error that says so once it took longer than a cell may. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const end = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${what} did not end within ${CELL_MS / 60_000} min`)), CELL_MS) })
  try { return await Promise.race([work, end]) } finally { clearTimeout(timer) }
}

async function open(page: Page, surface: 'only' | 'pane' | 'org', request: APIRequestContext): Promise<{ box: string; node: Node }> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await keepSocket(page)
  if (surface === 'org') {
    await loadHome(page)
    if (VIEW === 'touch') await page.getByTestId('sidebar-org').evaluate((el) => (el as HTMLElement).click())
    else await page.getByTestId('sidebar-org').click({ timeout: 10_000 })
    await expect(page.getByTestId('org-page')).toBeVisible()
    await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
    await expect(page.getByTestId('org-detail').getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
    await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 20_000 })
    return { box: '[data-testid="org-rail"] .org-rail-body:has(> .org-threads)', node: { task: ids.lead, sid: ids.leadSid } }
  }
  if (surface === 'only') {
    await call(request, 'patch', `/api/tasks/${ids.lead}`, { threads_only: true })
    await seedColumns(page, [ids.leadSid])
    await loadHome(page)
    await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.leadSid}"]`).getByTestId('threads-only-view')).toBeVisible({ timeout: 30_000 })
    return { box: '[data-testid="threads-only-view"]', node: { task: ids.lead, sid: ids.leadSid } }
  }
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  if (VIEW === 'touch') {
    await panel.getByText('Show all').click({ timeout: 15_000 })
    // Show all asks for the top card (thread-focus.ts): it is kept aligned while the pane settles
    // (SETTLE_MS) unless he scrolls himself. The probe's own scroll is no input of his, so the cells
    // start once that settle is over, or they measure the asked card being brought back.
    await page.waitForTimeout(1_500)
  } else {
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  const paneBox = `.main-page-session-column .session-panel[data-session-id="${ids.sid}"] .session-threads-body`
  // Its in-progress cards open below his open ones (the review's list): the next list's rows in view at the boundary.
  // With every group folding the pane groups by state as the Org page does (thread-list-place.ts): its Waiting group.
  const inProgress = page.locator(`${paneBox} [data-testid="org-threads-hidden"], ${paneBox} section[data-testid="org-thread-group"][data-group="waiting"] [data-testid="org-thread-group-head"]`).first()
  await expect(inProgress).toBeVisible({ timeout: 20_000 })
  if ((await inProgress.getAttribute('aria-expanded')) !== 'true') await inProgress.click()
  return { box: paneBox, node: { task: ids.task, sid: ids.sid } }
}

const table = (cells: Cell[]) => [
  '| surface | pos | presence | change | row px | worst visible px | judged | exempt | note |', '|---|---|---|---|---|---|---|---|---|',
  ...cells.map((c) => `| ${c.surface} | ${c.pos} | ${c.presence} | ${c.change} | ${c.rowMaxDev ?? '-'} | ${c.visMaxDev ?? '-'} | ${c.judged ? 'yes' : 'no'} | ${c.exempt ?? ''} | ${[c.held ? 'held' : '', c.changedBy ?? '', c.note ?? ''].filter(Boolean).join('; ')} |`),
].join('\n')

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This probe writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  const cwd = `${fixtureRoot}/projects/walnut`
  const start = async (title: string, extra: Record<string, unknown> = {}) => {
    const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })
    made.push(task.id)
    if (Object.keys(extra).length) await call(request, 'patch', `/api/tasks/${task.id}`, extra)
    return task.id
  }
  ids.task = await start(`Garden ${STAMP}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the pears ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  await call(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (ids.leadSid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await seed(request, { task: ids.task, sid: ids.sid }, 5, 10, 3)
  await seed(request, { task: ids.lead, sid: ids.leadSid }, 4, 12, 4)
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

for (const surface of SURFACES) {
  test(`${surface} at ${VIEW}, ${STABLE ? 'kept still' : 'as before'}: no card in view moves`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const { box, node } = await open(page, surface, request)
    await expect.poll(() => page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).count(), { timeout: 40_000 }).toBeGreaterThanOrEqual(10)
    // Two cards stay opened (his own Show): a tall card of each kind above the middle.
    for (const b of await page.locator(`${box} [data-testid="org-thread"]:not([data-copy]) [data-testid="org-thread-show"]`).all().then((l) => l.slice(0, 2))) await b.click().catch(() => undefined)
    fs.mkdirSync(OUT, { recursive: true })
    const cells: Cell[] = []
    const ends = Date.now() + RUN_MS
    const name = `${STABLE ? 'on' : 'off'}-${VIEW}-${surface}${process.env.FEED_ONLY ? '-part' : ''}`
    for (const ch of CHANGES.filter((c) => c.on.includes(surface) && (!ONLY.length || ONLY.some((part) => c.name.includes(part))))) {
      for (const pos of (ch.at === 'boundary' ? ['boundary'] : ch.at === 'top' ? ['top'] : ['top', 'middle']) as Pos[]) {
        for (const presence of PRESENCES) {
          let cell: Cell
          if (Date.now() > ends) { cells.push({ surface, view: VIEW, stable: STABLE, pos, presence, change: ch.name, note: `error: not driven, the run was over ${RUN_MS / 60_000} min` }); continue }
          try { cell = await within(runCell(page, request, surface, node, box, pos, presence, ch), `${pos} ${presence} ${ch.name}`) } catch (e) {
            // How the page stood then.
            console.log(`[error] ${(await page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).evaluateAll((els) => els.map((el) => `${(el as HTMLElement).dataset.threadId} ${(el as HTMLElement).dataset.state} ${Math.round(el.getBoundingClientRect().top)}: ${(el as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 160)}`)).catch(() => [])).join('\n[error] ')}`)
            await page.screenshot({ path: `${OUT}/error-${surface}-${cells.length}.png` }).catch(() => undefined)
            cell = { surface, view: VIEW, stable: STABLE, pos, presence, change: ch.name, note: `error: ${String((e as Error).message).slice(0, 900)}` }
          }
          console.log(`[cell] ${name} ${pos} ${presence} | ${ch.name} | row ${cell.rowMaxDev ?? '-'} visible ${cell.visMaxDev ?? '-'} judged ${cell.judged ?? '-'} ${cell.exempt ?? ''} ${cell.held ? 'held' : ''} ${cell.note ?? ''} ${cell.changedBy ?? ''}`)
          if (cell.moves) console.log(cell.moves.map((l) => `[moved] ${l}`).join('\n'))
          cells.push(cell)
          fs.writeFileSync(`${OUT}/cells-${name}.json`, JSON.stringify(cells, null, 1))
        }
      }
    }
    fs.writeFileSync(`${OUT}/table-${name}.md`, table(cells))
    if (surface === 'only') await call(request, 'patch', `/api/tasks/${ids.lead}`, { threads_only: false })
    expect(errors).toEqual([])
    if (!STABLE) return
    const failed = cells.filter((c) => c.note?.startsWith('error') || (c.judged && (Math.abs(c.rowMaxDev ?? 0) > TOLERANCE || Math.abs(c.visMaxDev ?? 0) > TOLERANCE)))
    expect(failed.map((c) => `${c.pos} ${c.presence} | ${c.change} | row ${c.rowMaxDev} visible ${c.visMaxDev} ${c.note ?? ''}`)).toEqual([])
  })
}
