/**
 * An acknowledged card stays in place, greyed, until its list's one timer runs out, then the greyed
 * cards leave together (experiment threads_ack_stays: web/src/components/org/useAckStay.tsx,
 * ack-stay.ts, ack-stay-release.ts), through the built page, on a node's Threads in their groups:
 *  - two cards acknowledged 2 s apart, the list scrolled down and up: no card on screen moves more
 *    than 1 px in the list until the timer ends; the second Acknowledge starts the one timer again;
 *    the group's head counts them out at once and shows "2 acknowledged" with its ring; the greyed
 *    cards keep their size, their words read at 4.5:1 or more on their grey ground, their controls
 *    are gone and take no click; at the timer's end both leave in the same frame and the cards below
 *    move once;
 *  - a greyed card that gets news (reopened from elsewhere) is greyed no more, the other keeps the
 *    same timer;
 *  - with Reduce Motion they go at once, no copy drawn;
 *  - with the switch off his Acknowledge plays today's close (a copy, no greyed card);
 *  - with every group folding (threads_fold_by_state, on in production): a greyed card in Needs you,
 *    counted out on its head; he folds the group: its head keeps the count and the ring, the cards
 *    still leave at the timer's end, and the count is right when he opens it again; a folded group
 *    whose cards are all greyed shows no unread dot (they are acknowledged on the server already);
 *  - a greyed card stays text: its words can be selected; its controls take no focus and no click; it
 *    says "Acknowledged" as a status;
 *  - a watched card greys in Watching and in its group, and leaves both;
 *  - a card with two boxes, each with its own Acknowledge (threads_card_boxes, as on production): his
 *    press on one greys that box in place, no card on screen moves and the card keeps its height
 *    until the timer, which lets the box go in the one close; his press on the other later starts
 *    the timer again and greys the card as one; a question of his from elsewhere reads nothing: the
 *    greyed box stays, the other reply keeps its Acknowledge and the card its place in Needs you;
 *    a fresh load shows the card without that box, read on the server; stills of a greyed box; a
 *    link in a greyed box's words takes the pointer, the keyboard and the click (it opens, the box
 *    stays greyed in place, nothing is written), its other keys that act stay quiet;
 *  - Clear all (threads_ack_clear, stay-label.tsx StayLabel `clear`): three cards greyed in place, a
 *    fourth greyed and put back by its Undo; with the switch off no such key; turned on, every greyed
 *    card's label row keeps its height and Undo its left edge; Clear all on the middle card lets the
 *    three go in one close, the cards below end where the list without them puts them, nothing is
 *    written, and the closed fold holds the three; stills at 1280 light and dark; Clear all while his
 *    Undo on another card is still on its way: that card never plays a leave and is live in place once
 *    the server answers, the others leave in one close;
 *  - stills: light and dark at 1440x900 and 800x600 (two greyed cards with the ring; the moment after
 *    they left), a greyed card at phone width, and with every group folding at 1440 light and 800 dark.
 * The timer is one timeout to the end each greyed card and head carries (data-ack-until); a spec ends
 * it the way a page shown again after a sleep does: its clock moved to just past that end, then
 * visibilitychange (useAckStay.tsx armDeadline). Invented garden data, written
 * into each node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags, type PageFlags } from './page-flags'
import { holdServerFlags } from './server-flags'
import { CLEAR_ALL_WORD, clearAllName } from '../../../web/src/components/org/stay-words'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { ONE_FRAME_MS, startSpread, stopCopies, watchCopies, type CopiesSeen } from './thread-close-copies'
import { cssColorToRgba } from './css-color'
import { markTopAtPress, movedSincePress, writesFrom } from './chat-cards-mode-helpers'
import { STAY_LIVE_SELECTOR, STAY_QUIET_SELECTOR } from '../../../web/src/utils/stay-live'
// The list at rest: its node started and its cards' boxes still for 2 s (one rule with every stay spec).
import { resting } from './thread-leave-stay-helpers'

/**
 * What stays live on a greyed card, by the product's own rule (components/org/stay-label.tsx isLive):
 * inside the stay label or a live mark, and inside no quiet mark. Handed to page.evaluate as an argument.
 */
const LIVE_RULE = { live: `.thread-ack-stay-label, ${STAY_LIVE_SELECTOR}`, quiet: STAY_QUIET_SELECTOR }

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const BASE = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_leave_at_once', 'threads_close_motion']
const ON = [...BASE, 'threads_ack_stays']
// Every group folding, with the groups thread-group-folds-on.spec.ts draws.
const FOLD = [...ON, 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group']
// Boxed cards, as on production.
const BOXED = [...FOLD, 'threads_card_boxes']
const SHOTS = 'test-results/ackstay-shots'
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

type Case = { name: string; width: number; height: number; theme: 'light' | 'dark'; motion?: 'full' | 'reduced'; flags?: string[]; topics?: number; watched?: boolean; twoBoxes?: boolean; link?: boolean; chip?: boolean }
const CASES: Case[] = [
  { name: 'together', width: 1440, height: 900, theme: 'light' },
  { name: 'news', width: 1440, height: 900, theme: 'light' },
  { name: 'reduced', width: 1440, height: 900, theme: 'light', motion: 'reduced' },
  { name: 'off', width: 1440, height: 900, theme: 'light', flags: BASE },
  { name: 'text', width: 1440, height: 900, theme: 'light' },
  { name: 'chip', width: 1440, height: 900, theme: 'light', chip: true },
  { name: 'watch', width: 1440, height: 900, theme: 'light', watched: true },
  { name: 'fold', width: 1440, height: 900, theme: 'light', flags: FOLD },
  { name: 'fold-dot', width: 1440, height: 900, theme: 'light', flags: FOLD, topics: 2 },
  { name: 'still-1440-light', width: 1440, height: 900, theme: 'light' },
  { name: 'still-1440-dark', width: 1440, height: 900, theme: 'dark' },
  { name: 'still-800-light', width: 800, height: 600, theme: 'light' },
  { name: 'still-800-dark', width: 800, height: 600, theme: 'dark' },
  { name: 'still-phone', width: 800, height: 844, theme: 'light' },
  { name: 'still-fold-1440-light', width: 1440, height: 900, theme: 'light', flags: FOLD },
  { name: 'still-fold-800-dark', width: 800, height: 600, theme: 'dark', flags: FOLD },
  { name: 'box-hold', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-both', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-news', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-news-key', width: 1440, height: 900, theme: 'light', flags: [...BOXED, 'threads_ack_clear'], twoBoxes: true },
  { name: 'box-load', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-resize', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-link', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true, link: true },
  { name: 'box-still-1440-light', width: 1440, height: 900, theme: 'light', flags: BOXED, twoBoxes: true },
  { name: 'box-still-800-dark', width: 800, height: 600, theme: 'dark', flags: BOXED, twoBoxes: true },
  { name: 'clear', width: 1280, height: 900, theme: 'light' },
  { name: 'clear-dark', width: 1280, height: 900, theme: 'dark' },
  { name: 'clear-out', width: 1280, height: 900, theme: 'light' },
  { name: 'clear-past', width: 1440, height: 900, theme: 'light' },
]
const caseOf = (name: string): Case => CASES.find((c) => c.name === name)!
/** A link in the words of a box (case `link`): it opens on a greyed box as on any other. */
const LINK_WORDS = 'the bed plan'
const LINK_URL = 'https://garden.example/beds/plan'
/** A link in his own words, on a box beside the chat. */
const SHED_WORDS = 'the shed plan'
const SHED_URL = 'https://garden.example/shed/plan'
const TOPICS = ['tomato stakes', 'bean poles', 'compost heap', 'rain barrel', 'seed order', 'shed roof', 'garden gate', 'apple tree']
const nodes = new Map<string, { project: string; lead: string; plot: string; plotTitle: string; ids: string[] }>()
/** Each page's pinned flags, to turn one over while it is open (page-flags.ts `set`). */
const pins = new WeakMap<Page, PageFlags>()
let walnutHomeOfRun = ''
const made: string[] = []

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  for (const [i, c] of CASES.entries()) {
    const project = `Allotment ${c.name} ${STAMP}`
    const plotTitle = `Plot work ${i} ${STAMP}`
    const plot = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: plotTitle, project, source: 'local' })).task.id
    made.push(plot)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const hex = (n: number) => `th-${`e${i}f${n}`.padStart(12, '0')}`
    const tm = (n: number) => `tm-${`e${i}d${n}`.padStart(12, '0')}`
    const threads = TOPICS.slice(0, c.topics ?? TOPICS.length).map((topic, n) => ({
      id: hex(n), title: `The ${topic} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60 + n), updatedAt: at(2 + n),
      ...(c.watched && n === 0 ? { watched: { at: at(50), by: 'human' } } : {}),
      // Its first card names the plot's task, a chip that opens it (ThreadTaskChips.tsx).
      ...(c.chip && n === 0 ? { tasks: [plot] } : {}),
      // `part`: each answer is a reply as the writer files it today; one without it was written before the reply was the card, and keeps no card in his sight.
      messages: c.twoBoxes && n === 0
        // Two unread answers, one box each with its own Acknowledge (both asked before either answer).
        ? [
          { id: tm(n), at: at(40), text: `How deep do the ${topic} go?`, via: 'chat', readsNothing: true, answer: { text: `The ${topic} go about a spade deep; the soil is loose there.${c.link ? ` The bed plan: [${LINK_WORDS}](${LINK_URL}).` : ''}`, at: at(38), part: true } },
          { id: `${tm(n)}b`, at: at(39), text: 'And do they need feeding?', via: 'chat', readsNothing: true, answer: { text: 'Once in spring, with the compost from the heap.', at: at(1), part: true } },
        ]
        : [{
          id: tm(n), at: at(30 + n), text: `How are the ${topic} doing?`, via: 'chat', readsNothing: true,
          answer: { text: `The ${topic} are checked: all fine, nothing else is needed this week. They were looked at twice, on Monday and again on Thursday, after the rain.`, at: at(2 + n), part: true },
        }],
    }))
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    nodes.set(c.name, { project, lead, plot, plotTitle, ids: threads.map((t) => t.id) })
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, c: Case): Promise<Locator> {
  const n = nodes.get(c.name)!
  await page.setViewportSize({ width: c.width, height: c.height })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: c.theme, reducedMotion: c.motion === 'reduced' ? 'reduce' : 'no-preference' })
  await page.addInitScript(([theme, motion]) => { try { localStorage.setItem('walnut.motion', motion!); localStorage.setItem('open-walnut-theme', theme!) } catch { /* storage blocked */ } }, [c.theme, c.motion ?? 'full'])
  pins.set(page, await pinPageFlags(page, c.flags ?? ON))
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(n.project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(n.project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(cardSel(n.ids[0]!))).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  return rail
}

/** Every request to /api the page sends from now on that is not a GET or HEAD, only the page-use count left out (writesFrom leaves two out), as "METHOD path". */
function everyApiWrite(page: Page): string[] {
  const writes: string[] = []
  page.on('request', (r) => {
    const at = new URL(r.url()).pathname
    // The page-use count goes out by its own 4 s timer (web/src/api/page-visits.ts), whatever was clicked.
    if (at === '/api/page-visits') return
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && at.startsWith('/api/')) writes.push(`${r.method()} ${at}`)
  })
  return writes
}

/** His Acknowledge on a card, its write answered. */
async function acknowledge(page: Page, id: string): Promise<void> {
  const card = page.locator(cardSel(id))
  await card.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await card.getByTestId('org-thread-ack').click()
  await answered
}

/** The ends of the list's timers on the page: each greyed card and head carries its list's (data-ack-until). */
async function untils(page: Page): Promise<number[]> {
  return page.evaluate((rail) => [...new Set(Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-ack-until]`)).map((e) => Number(e.dataset.ackUntil)))], RAIL)
}
/**
 * The timer runs out now: the page's clock (Date.now) moves to just past the latest end, and the page
 * hears visibilitychange, as when it is shown again after a sleep; within LATE_MS of the end, so the
 * cards leave in their motion. How many ends there were.
 */
async function endTimer(page: Page): Promise<number> {
  return page.evaluate((rail) => {
    const ends = [...new Set(Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-ack-until]`)).map((e) => Number(e.dataset.ackUntil)))]
    if (!ends.length) return 0
    const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
    if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
    w.__ackShift! += Math.max(0, Math.max(...ends) + 50 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
    return ends.length
  }, RAIL)
}

/** One frame of the list: where each card on screen stands in its list's content, and the greyed cards. */
interface StayFrame { cards: Record<string, number>; greyed: string[] }
/**
 * Page side, every frame: where each card on screen stands in its list's content (its top less the
 * scroll box's, plus the scroll), and the greyed cards; and the copies of a close as the page changes
 * (watchCopies: a frame may never be drawn while a copy lives). Stopped by stopRecord.
 */
async function record(page: Page): Promise<void> {
  await page.evaluate((rail) => {
    const rec = { frames: [] as StayFrame[], stop: false }
    ;(window as unknown as { __stay: typeof rec }).__stay = rec
    const boxOf = (el: Element): Element => { let s = el.parentElement; while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement; return s ?? document.documentElement }
    const tick = () => {
      if (rec.stop) return
      const root = document.querySelector(rail)
      const cards: Record<string, number> = {}
      for (const c of Array.from(root?.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])') ?? [])) {
        const box = boxOf(c)
        const br = box.getBoundingClientRect()
        const r = c.getBoundingClientRect()
        if (r.bottom <= br.top || r.top >= br.bottom) continue
        cards[c.dataset.threadId!] = r.top - br.top + box.scrollTop
      }
      const greyed = Array.from(root?.querySelectorAll<HTMLElement>('[data-ack-stay][data-thread-id]') ?? []).map((c) => c.dataset.threadId!)
      rec.frames.push({ cards, greyed })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, RAIL)
  await watchCopies(page, RAIL)
}
async function stopRecord(page: Page): Promise<{ frames: StayFrame[]; copies: CopiesSeen }> {
  const frames = await page.evaluate(() => { const r = (window as unknown as { __stay: { frames: StayFrame[]; stop: boolean } }).__stay; r.stop = true; return r.frames })
  return { frames, copies: await stopCopies(page) }
}
/** How far each card on screen moved in its list across `frames` (px). */
function moved(frames: Array<{ cards: Record<string, number> }>): Record<string, number> {
  const span: Record<string, [number, number]> = {}
  for (const f of frames) for (const [id, y] of Object.entries(f.cards)) { const s = span[id] ??= [y, y]; s[0] = Math.min(s[0], y); s[1] = Math.max(s[1], y) }
  return Object.fromEntries(Object.entries(span).map(([id, [lo, hi]]) => [id, hi - lo]))
}

/** WCAG contrast of two computed colours (opaque), read by css-color.ts. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = cssColorToRgba(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x! + 0.05) / (y! + 0.05)
}

/** The group a card is drawn in: its head's count and its "N acknowledged" with the ring. */
async function headOf(card: Locator): Promise<{ count: string; stay: string | null; ring: boolean }> {
  return card.evaluate((el) => {
    const g = el.closest('[data-testid="org-thread-group"]')!
    const head = g.querySelector('[data-testid="org-thread-group-head"]')!
    const stay = head.querySelector('[data-testid="thread-ack-stay-head"]')
    return { count: head.querySelector('[data-testid="org-thread-group-count"]')!.textContent ?? '', stay: stay?.textContent ?? null, ring: !!stay?.querySelector('svg circle') }
  })
}

test('two cards acknowledged 2 s apart stay greyed in place while he scrolls, under one timer, then leave together', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const c = CASES[0]!
  const ids = nodes.get(c.name)!.ids
  const rail = await openLead(page, c)
  const [a, b, below] = [ids[1]!, ids[3]!, ids[4]!]
  const before = await headOf(page.locator(cardSel(a)))
  const heights = Object.fromEntries(await Promise.all([a, b].map(async (id) => [id, (await page.locator(cardSel(id)).boundingBox())!.height] as const)))
  const liveTitle = await page.locator(cardSel(ids[0]!)).getByTestId('org-thread-title').evaluate((el) => getComputedStyle(el).color)
  await rail.hover()
  await record(page)
  await acknowledge(page, a)
  await expect(page.locator(`${cardSel(a)}[data-ack-stay]`)).toHaveCount(1)
  const first = await untils(page)
  expect(first, 'one timer for the list').toHaveLength(1)
  await page.waitForTimeout(2_000)
  await acknowledge(page, b)
  await expect(page.locator(`${cardSel(b)}[data-ack-stay]`)).toHaveCount(1)
  const second = await untils(page)
  expect(second, 'still one timer for the list').toHaveLength(1)
  expect(second[0]!, 'his second Acknowledge started it again').toBeGreaterThanOrEqual(first[0]! + 1_900)
  // The head counts them out at once, with how many and the ring.
  const head = await headOf(page.locator(cardSel(a)))
  expect(Number(head.count)).toBe(Number(before.count) - 2)
  expect(head.stay).toBe('\u00b7 2 acknowledged')
  expect(head.ring).toBe(true)
  // The greyed look: same size, words readable on the grey, controls gone, its label inside.
  for (const id of [a, b]) {
    const card = page.locator(cardSel(id))
    const look = await card.evaluate((el) => {
      const cs = getComputedStyle(el)
      const title = el.querySelector('[data-testid="org-thread-title"]')!
      const label = el.querySelector('[data-testid="thread-ack-stay-label"]')
      const r = el.getBoundingClientRect(), lr = label?.getBoundingClientRect()
      return {
        ground: cs.backgroundColor, page: getComputedStyle(document.body).backgroundColor, title: getComputedStyle(title).color, inert: (el as HTMLElement).inert || !!el.closest('[inert]'),
        actions: getComputedStyle(el.querySelector('.org-thread-actions')!).visibility,
        label: label?.textContent ?? null, inside: !!lr && lr.left >= r.left && lr.right <= r.right && lr.top >= r.top && lr.bottom <= r.bottom,
      }
    })
    console.log(`ackstay look ${id}`, JSON.stringify(look))
    expect((await card.boundingBox())!.height, 'its height').toBeCloseTo(heights[id]!, 0)
    expect(look.inert, 'its words stay text: never inert').toBe(false)
    expect(look.actions).toBe('hidden')
    expect(look.label).toBe('Acknowledged')
    expect(look.inside).toBe(true)
    expect(contrast(look.title, look.ground), `its words ${look.title} on ${look.ground}`).toBeGreaterThanOrEqual(4.5)
    expect(look.title, 'its words read greyed').not.toBe(liveTitle)
    expect(look.ground, 'its ground reads greyed').not.toBe(look.page)
  }
  // He scrolls down and up again; nothing leaves.
  await page.mouse.wheel(0, 500)
  await framesDrawn(page, 20)
  await page.mouse.wheel(0, -500)
  await framesDrawn(page, 20)
  const { frames: held, copies: heldCopies } = await stopRecord(page)
  expect(held.length).toBeGreaterThan(30)
  const moves = moved(held)
  console.log('ackstay moved before the timer', JSON.stringify(moves))
  for (const [id, px] of Object.entries(moves)) expect(px, `card ${id} moved in its list before the timer ran out`).toBeLessThanOrEqual(1)
  expect(heldCopies.most, 'no copy plays before the timer').toBe(0)
  // Nothing runs per frame while they wait: no animation on the page's root or in the list (the timer
  // is one timeout, the ring moves in steps), and the ring starts as a countdown already under way.
  const waiting = await page.evaluate((rail) => document.getAnimations().filter((x) => {
    const t = (x.effect as KeyframeEffect | null)?.target
    // A hover's short CSS transition is no wait's work.
    return x.playState === 'running' && !(x instanceof CSSTransition) && (!t || t === document.documentElement || !!(t as Element).closest?.(rail))
  }).length, RAIL)
  expect(waiting, 'no animation runs while the cards wait').toBe(0)
  const offset = await page.locator(`${RAIL} .thread-ack-stay-ring-left`).first().evaluate((el) => parseFloat(getComputedStyle(el).strokeDashoffset))
  expect(offset, 'the ring shows time already gone').toBeGreaterThan(1)
  // The timer runs out: both leave in the same frame, one motion.
  await page.locator(cardSel(a)).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await framesDrawn(page, 4)
  await record(page)
  expect(await endTimer(page)).toBe(1)
  await expect(page.locator(cardSel(a))).toHaveCount(0)
  await expect(page.locator(cardSel(b))).toHaveCount(0)
  await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await framesDrawn(page, 6)
  const { frames: out, copies } = await stopRecord(page)
  const goneAt = (id: string) => out.findIndex((f) => !f.greyed.includes(id))
  expect(goneAt(a), 'both leave in the same frame').toBe(goneAt(b))
  expect(copies.ids.sort(), 'the copies are the two cards').toEqual([a, b].sort())
  expect(copies.most, 'both copies play the one close').toBe(2)
  expect(startSpread(copies), `their fades start in the same frame (starts ${JSON.stringify(copies.starts)})`).toBeLessThanOrEqual(ONE_FRAME_MS)
  // The card below them moves once: up, never back.
  const ys = out.map((f) => f.cards[below]).filter((y): y is number => y !== undefined)
  for (let i = 1; i < ys.length; i++) expect(ys[i]!, `the card below, frame ${i}`).toBeLessThanOrEqual(ys[i - 1]! + 0.5)
  const after = await headOf(page.locator(cardSel(ids[0]!)))
  expect(after.count).toBe(head.count)
  expect(after.stay).toBeNull()
  expect(errors).toEqual([])
})

test('a greyed card that gets news is greyed no more; the other keeps the same timer', async ({ page, request }) => {
  const c = CASES[1]!
  const { ids, lead } = nodes.get(c.name)!
  await openLead(page, c)
  const [a, b] = [ids[1]!, ids[2]!]
  await acknowledge(page, a)
  await acknowledge(page, b)
  await expect(page.locator(`${RAIL} [data-ack-stay]`)).toHaveCount(2)
  const timer = await untils(page)
  // He reopens it from elsewhere (another screen): news on that card.
  await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${a}`, { reopen: true })
  await expect(page.locator(`${RAIL} [data-thread-id="${a}"][data-ack-stay]`)).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator(`${cardSel(b)}[data-ack-stay]`)).toHaveCount(1)
  const still = await untils(page)
  expect(still).toEqual(timer)
})

// One leave rule (close-motion.ts closePlan): with Reduce Motion the greyed cards let go fade fast
// where they stand, as any card that leaves does, and nothing glides (2026-12-08: no longer gone at once).
test('with Reduce Motion the greyed cards fade fast where they stand when the timer ends, nothing glides', async ({ page }) => {
  const c = CASES[2]!
  const ids = nodes.get(c.name)!.ids
  await openLead(page, c)
  await acknowledge(page, ids[1]!)
  await expect(page.locator(`${cardSel(ids[1]!)}[data-ack-stay]`)).toHaveCount(1)
  await record(page)
  expect(await endTimer(page)).toBe(1)
  await expect(page.locator(cardSel(ids[1]!))).toHaveCount(0)
  await expect(page.locator(`${RAIL} [data-testid="thread-leaving"]`)).toHaveCount(0, { timeout: 5_000 })
  await framesDrawn(page, 4)
  const { frames, copies } = await stopRecord(page)
  // A fast fade where it stands (MOTION_MS.fast), one copy at a time.
  expect(copies.most, 'one copy').toBeLessThanOrEqual(1)
  // Each card below takes its place in one step: never a top between where it stood and where it ends.
  for (const id of new Set(frames.flatMap((f) => Object.keys(f.cards)))) {
    const tops = frames.map((f) => f.cards[id]).filter((y): y is number => y !== undefined)
    const steps = tops.filter((y, i) => i > 0 && Math.abs(y - tops[i - 1]!) > 0.5).length
    expect(steps, `card ${id} glided (${JSON.stringify([...new Set(tops.map(Math.round))])})`).toBeLessThanOrEqual(1)
  }
})

test('with the switch off his Acknowledge plays today\'s close: a copy, never a greyed card', async ({ page }) => {
  const c = CASES[3]!
  const ids = nodes.get(c.name)!.ids
  await openLead(page, c)
  await record(page)
  await acknowledge(page, ids[1]!)
  await expect(page.locator(`${RAIL} [data-testid="thread-leaving"]`)).toHaveCount(1)
  await expect(page.locator(cardSel(ids[1]!))).toHaveCount(0)
  const { frames } = await stopRecord(page)
  expect(frames.every((f) => f.greyed.length === 0)).toBe(true)
  expect(await untils(page)).toEqual([])
})

test('a greyed card stays text he can select; its controls take no focus and no click; it says Acknowledged once', async ({ page }) => {
  const c = caseOf('text')
  const ids = nodes.get(c.name)!.ids
  await openLead(page, c)
  const id = ids[6]!
  await acknowledge(page, id)
  const card = page.locator(`${cardSel(id)}[data-ack-stay]`)
  await expect(card).toHaveCount(1)
  // Its words: a triple click selects the answer's paragraph, as on any text.
  await card.getByText('are checked: all fine', { exact: false }).click({ clickCount: 3 })
  expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toContain('are checked: all fine')
  await page.evaluate(() => getSelection()?.removeAllRanges())
  // Said once, as a status.
  await expect(card.getByRole('status')).toHaveText('Acknowledged')
  // No control in it that acts is in the keyboard's way: Tab from the card above passes them by. A key
  // that only goes somewhere (its thread id, when shown) stays live (utils/stay-live.ts STAY_LIVE); one
  // is left out here only by the product's own rule (LIVE_RULE), so a quiet part inside live words (an
  // island's Send to AI) still counts. A key that acts inside a live wrapper with no quiet mark is the
  // guards' to catch (tests/web/stay-live-nav-guard.test.ts, stay-live-words-guard.test.ts), not this walk's.
  const reachable = await card.evaluate((el, r) => Array.from(el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]')).filter((b) => b.tabIndex >= 0 && getComputedStyle(b).visibility !== 'hidden' && !(b.closest(r.live) && !b.closest(r.quiet))).length, LIVE_RULE)
  expect(reachable).toBe(0)
  await page.locator(cardSel(ids[5]!)).getByTestId('org-thread-head').focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(({ sel, r }) => { const a = document.activeElement; return !!a?.closest(sel) && !(a.closest(r.live) && !a.closest(r.quiet)) }, { sel: cardSel(id), r: LIVE_RULE }), `Tab ${i + 1} lands outside the greyed card or on a key of it the product keeps live`).toBe(false)
  }
  // A click on its head, a pointer's or one sent to the element (a screen reader's), opens nothing.
  const head = card.getByTestId('org-thread-head')
  const expanded = await head.getAttribute('aria-expanded')
  const tall = (await card.boundingBox())!.height
  await head.click({ force: true })
  await head.dispatchEvent('click')
  await framesDrawn(page, 4)
  expect(await head.getAttribute('aria-expanded')).toBe(expanded)
  expect((await card.boundingBox())!.height).toBeCloseTo(tall, 0)
  await expect(card).toHaveCount(1)
})

// A key on a greyed card that only goes somewhere stays live (utils/stay-live.ts STAY_LIVE): a task chip
// opens its task beside the node; nothing is written to the thread, the card stays greyed; its
// Acknowledge, a key that writes, stays quiet (tests/web/stay-live-nav-guard.test.ts).
test('on a greyed card a task chip opens its task, the card stays greyed, and Acknowledge stays quiet', async ({ page }) => {
  const c = caseOf('chip')
  const n = nodes.get(c.name)!
  const id = n.ids[0]!
  await openLead(page, c)
  await acknowledge(page, id)
  const card = page.locator(`${cardSel(id)}[data-ack-stay]`)
  await expect(card).toHaveCount(1)
  const chip = card.getByTestId('org-thread-task')
  await expect(chip).toHaveAttribute('data-task-id', n.plot)
  expect(await chip.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))).toEqual({ tab: 0, off: null, pointer: 'auto' })
  const writes = everyApiWrite(page)
  // His Acknowledge, sent as a screen reader sends a click (it is hidden under "Acknowledged"): refused.
  await card.getByTestId('org-thread-ack').dispatchEvent('click')
  await framesDrawn(page, 4)
  await expect(card).toHaveCount(1)
  // A real mouse click on the chip opens the plot's task beside the node.
  const box = (await chip.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.getByTestId('org-side-title')).toHaveText(n.plotTitle, { timeout: 15_000 })
  await framesDrawn(page, 30)
  await expect(card).toHaveCount(1)
  await expect(card.getByRole('status')).toHaveText('Acknowledged')
  // Not only the thread's routes: no request but a GET, a HEAD or the page-use count went to /api from the clicks to the settled panel.
  expect(writes, 'the clicks write nothing').toEqual([])
})

test('a watched card greys in Watching and in its group, and leaves both', async ({ page }) => {
  const c = caseOf('watch')
  const ids = nodes.get(c.name)!.ids
  const rail = await openLead(page, c)
  const watching = rail.locator('section[data-testid="org-thread-group"][data-group="watching"]')
  await expect(watching).toHaveCount(1)
  if ((await watching.getAttribute('data-open')) !== 'true') await watching.getByTestId('org-thread-group-head').click()
  const both = rail.locator(`[data-testid="org-thread"][data-thread-id="${ids[0]}"]`)
  await expect(both).toHaveCount(2)
  await acknowledge(page, ids[0]!)
  await expect(rail.locator(`[data-testid="org-thread"][data-thread-id="${ids[0]}"][data-ack-stay]`)).toHaveCount(2)
  await expect(watching.getByTestId('thread-ack-stay-head')).toHaveText('\u00b7 1 acknowledged')
  expect(await endTimer(page)).toBe(1)
  await expect(both).toHaveCount(0)
  await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  await expect(rail.locator('[data-ack-stay]')).toHaveCount(0)
})

/** A group of the rail by its name (Needs you is "needs"), and its folding head. */
const groupOf = (rail: Locator, g: string) => rail.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)

test('with every group folding: a greyed card in Needs you leaves at the timer while its group is folded, and the count is right on opening it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const c = caseOf('fold')
  const ids = nodes.get(c.name)!.ids
  const rail = await openLead(page, c)
  const review = groupOf(rail, 'needs')
  const head = review.getByTestId('org-thread-group-head')
  const count = head.getByTestId('org-thread-group-count')
  const stay = head.getByTestId('thread-ack-stay-head')
  await expect(review).toHaveAttribute('data-open', 'true')
  const [a, b] = [ids[1]!, ids[2]!]
  const before = Number(await count.textContent())
  await acknowledge(page, a)
  await acknowledge(page, b)
  for (const id of [a, b]) {
    await expect(page.locator(`${cardSel(id)}[data-ack-stay]`)).toHaveCount(1)
    expect(await page.locator(cardSel(id)).evaluate((el) => el.closest('[data-testid="org-thread-group"]')?.getAttribute('data-group'))).toBe('needs')
  }
  await expect(count).toHaveText(String(before - 2))
  await expect(stay).toHaveText('\u00b7 2 acknowledged')
  // He folds Needs you: its head keeps the count, the words and the ring.
  await head.click()
  await expect(review).toHaveAttribute('data-open', 'false')
  await expect(page.locator(cardSel(a))).toHaveCount(0)
  await expect(count).toHaveText(String(before - 2))
  await expect(stay).toHaveText('\u00b7 2 acknowledged')
  await expect(stay.locator('svg circle')).toHaveCount(2)
  // The timer runs out while it is folded: they leave, the count stays right.
  expect(await endTimer(page)).toBe(1)
  await expect(stay).toHaveCount(0)
  await expect(count).toHaveText(String(before - 2))
  // He opens it again: the two are gone, the rest are there, none greyed.
  await head.click()
  await expect(review).toHaveAttribute('data-open', 'true')
  await expect(page.locator(cardSel(a))).toHaveCount(0)
  await expect(page.locator(cardSel(b))).toHaveCount(0)
  await expect(review.locator('[data-testid="org-thread"]:not([data-copy])')).toHaveCount(before - 2)
  await expect(rail.locator('[data-ack-stay]')).toHaveCount(0)
  await expect(count).toHaveText(String(before - 2))
  expect(errors).toEqual([])
})

test('with every group folding, a folded group whose cards are all greyed shows no unread dot', async ({ page }) => {
  const c = caseOf('fold-dot')
  const ids = nodes.get(c.name)!.ids
  const rail = await openLead(page, c)
  const review = groupOf(rail, 'needs')
  const head = review.getByTestId('org-thread-group-head')
  // Folded with its two cards waiting for him: the dot, as the fold's rule says.
  await head.click()
  await expect(review).toHaveAttribute('data-open', 'false')
  await expect(head.getByTestId('org-thread-group-unread')).toHaveCount(1)
  await head.click()
  await expect(review).toHaveAttribute('data-open', 'true')
  for (const id of ids) await acknowledge(page, id)
  await expect(rail.locator('[data-ack-stay]')).toHaveCount(2)
  await head.click()
  await expect(review).toHaveAttribute('data-open', 'false')
  await expect(head.getByTestId('org-thread-group-count')).toHaveText('0')
  await expect(head.getByTestId('thread-ack-stay-head')).toHaveText('\u00b7 2 acknowledged')
  await expect(head.getByTestId('org-thread-group-unread')).toHaveCount(0)
  // At the timer's end the group has nothing left to draw.
  expect(await endTimer(page)).toBe(1)
  await expect(review).toHaveCount(0)
})

/** A card's boxes that carry their own Acknowledge: their ack ids, top first. */
async function boxIds(card: Locator): Promise<string[]> {
  return card.locator('[data-testid="org-thread-entry"][data-ack-id]').evaluateAll((els) => els.filter((e) => !!e.querySelector('[data-testid="org-thread-entry-ack"]')).map((e) => (e as HTMLElement).dataset.ackId!))
}
/** His Acknowledge on one box of a card, its write answered. */
async function acknowledgeBox(page: Page, id: string, ack: string): Promise<void> {
  const box = page.locator(`${cardSel(id)} [data-testid="org-thread-entry"][data-ack-id="${ack}"]`)
  await box.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  await answered
}
/** The two-box card of `c`, shown with both its boxes. */
async function twoBoxCard(page: Page, c: Case): Promise<{ rail: Locator; id: string; card: Locator; boxes: string[] }> {
  const rail = await openLead(page, c)
  const id = nodes.get(c.name)!.ids[0]!
  const card = page.locator(cardSel(id))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await resting(page, rail)
  const boxes = await boxIds(card)
  expect(boxes, 'two boxes, each with its own Acknowledge').toHaveLength(2)
  return { rail, id, card, boxes }
}

test('a box he acknowledges stays greyed in place: nothing moves, the card keeps its height, until the timer lets the box go', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const c = caseOf('box-hold')
  const { rail, id, card, boxes } = await twoBoxCard(page, c)
  const before = (await card.boundingBox())!.height
  const head = await headOf(card)
  await rail.hover()
  await record(page)
  await acknowledgeBox(page, id, boxes[0]!)
  const box = card.locator(`[data-ack-id="${boxes[0]}"]`)
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  await expect(box.getByRole('status')).toHaveText('Acknowledged')
  await expect(card, 'the card is not greyed: one box is').not.toHaveAttribute('data-ack-stay', '')
  await expect(card.locator(`[data-ack-id="${boxes[1]}"] [data-testid="org-thread-entry-ack"]`), 'the other box keeps its Acknowledge').toBeVisible()
  // Its words stay text, its controls take no click; the head still counts the card (it has a box for him).
  await box.getByText('a spade deep', { exact: false }).click({ clickCount: 3 })
  expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toContain('a spade deep')
  await page.evaluate(() => getSelection()?.removeAllRanges())
  const now = await headOf(card)
  expect(now.count).toBe(head.count)
  expect(now.stay).toBeNull()
  await page.mouse.wheel(0, 300)
  await framesDrawn(page, 20)
  await page.mouse.wheel(0, -300)
  await framesDrawn(page, 30)
  const { frames: held, copies: heldCopies } = await stopRecord(page)
  const moves = moved(held)
  console.log('ackstay box moved before the timer', JSON.stringify(moves))
  for (const [cid, px] of Object.entries(moves)) expect(px, `card ${cid} moved before the timer`).toBeLessThanOrEqual(1)
  expect(heldCopies.most, 'no copy before the timer').toBe(0)
  expect((await card.boundingBox())!.height, 'the card keeps its height').toBeCloseTo(before, 0)
  // The timer runs out: the box leaves in the one close, the card stays with its other box.
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await framesDrawn(page, 4)
  await watchCopies(page, 'body', 'thread-entry-leaving')
  expect(await endTimer(page)).toBe(1)
  await expect(card.locator(`[data-testid="org-thread-boxes"] > ol [data-ack-id="${boxes[0]}"]`)).toHaveCount(0, { timeout: 10_000 })
  expect((await stopCopies(page)).most, 'the box left in the close motion').toBeGreaterThan(0)
  await expect(card).toHaveCount(1)
  await expect(card.locator(`[data-ack-id="${boxes[1]}"] [data-testid="org-thread-entry-ack"]`)).toBeVisible()
  await expect(rail.locator('[data-ack-stay-box]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('his press on the other box later starts the timer again and greys the card as one; at the timer it leaves in one close', async ({ page }) => {
  const c = caseOf('box-both')
  const { rail, id, card, boxes } = await twoBoxCard(page, c)
  await acknowledgeBox(page, id, boxes[0]!)
  const first = await untils(page)
  await page.waitForTimeout(2_000)
  await record(page)
  await acknowledgeBox(page, id, boxes[1]!)
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]'), 'one grey: no box greyed on its own in a greyed card').toHaveCount(0)
  await expect(card.getByRole('status')).toHaveCount(1)
  const second = await untils(page)
  expect(second).toHaveLength(1)
  expect(second[0]!).toBeGreaterThanOrEqual(first[0]! + 1_900)
  await framesDrawn(page, 20)
  const { frames: held } = await stopRecord(page)
  for (const [cid, px] of Object.entries(moved(held))) expect(px, `card ${cid} moved before the timer`).toBeLessThanOrEqual(1)
  await record(page)
  expect(await endTimer(page)).toBe(1)
  await expect(card).toHaveCount(0)
  await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
  const { copies } = await stopRecord(page)
  expect(copies.most, 'the card left in one close').toBe(1)
})

/** One box of the card greyed, then news on another part of it: drawn at once, the greyed box stays, the other box is live. */
async function newsBesideGreyedBox(page: Page, request: APIRequestContext, c: Case): Promise<{ rail: Locator; id: string; card: Locator; boxes: string[]; group: string | null; top: number }> {
  const { rail, id, card, boxes } = await twoBoxCard(page, c)
  await acknowledgeBox(page, id, boxes[0]!)
  await expect(card.locator('[data-ack-stay-box]')).toHaveCount(1)
  // News on the card that is not the box's own question: drawn at once, the box stays greyed.
  await send(request, 'patch', `/api/v1/tasks/${nodes.get(c.name)!.lead}/threads/${id}`, { title: `The tomato beds ${STAMP}` })
  await expect(card.getByText(`The tomato beds ${STAMP}`).first(), 'the new title is drawn').toBeVisible({ timeout: 30_000 })
  await expect(card.locator(`[data-ack-id="${boxes[0]}"]`), 'the box stays greyed').toHaveAttribute('data-ack-stay-box', '')
  await expect(card.locator(`[data-ack-id="${boxes[1]}"] [data-testid="org-thread-entry-ack"]`), 'the other box is live').toBeVisible()
  return { rail, id, card, boxes, group: await drawnGroup(card), top: (await card.boundingBox())!.y }
}
/** The group a card is drawn in now. */
const drawnGroup = (card: Locator) => card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? null)
/** His question on the card's thread, asked from elsewhere (the chat, another screen). */
const MULCH = 'And the mulch, is it spread?'
const asksElsewhere = (request: APIRequestContext, c: Case, id: string) => send(request, 'post', `/api/v1/tasks/${nodes.get(c.name)!.lead}/threads`, { text: MULCH, thread: id })
/**
 * His question asked from elsewhere reads nothing on the card: the box he greyed stays greyed, the other reply is still
 * his to read with its own Acknowledge, and holds the card in Needs you, where it stood, his question drawn on it.
 */
async function askedAndStillHis(rail: Locator, card: Locator, boxes: readonly string[], at: { group: string | null; top: number }): Promise<void> {
  await expect(card.getByText(MULCH, { exact: false }).first(), 'his question is drawn on the card').toBeVisible({ timeout: 30_000 })
  await expect(card.locator(`[data-ack-id="${boxes[0]}"]`), 'the box he pressed stays greyed').toHaveAttribute('data-ack-stay-box', '')
  await expect(card.locator(`[data-ack-id="${boxes[1]}"] [data-testid="org-thread-entry-ack"]`), 'the other reply is still his to read').toBeVisible()
  await expect(card, 'the card is not greyed whole').not.toHaveAttribute('data-ack-stay', '')
  expect(await drawnGroup(card), 'in the group it was drawn in').toBe(at.group)
  expect(Math.abs((await card.boundingBox())!.y - at.top), 'where it stood').toBeLessThan(1)
  await expect(groupOf(rail, 'working'), 'an unread reply is never filed in the folded Working').toHaveCount(0)
}
/** The card filed in Working, folded there by its state: opened, it shows his question, and what he had read is history with nothing greyed. */
async function filedInWorking(rail: Locator, card: Locator): Promise<void> {
  const working = groupOf(rail, 'working')
  await expect(working, 'the card is filed as the list now holds it').toHaveCount(1, { timeout: 30_000 })
  if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
  await expect(card).toHaveCount(1)
  expect(await drawnGroup(card), 'filed in Working').toBe('working')
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByText(MULCH, { exact: false }).first(), 'the news is drawn on the card').toBeVisible({ timeout: 30_000 })
  // He read every answer on it: they are Earlier now, history with no Acknowledge, nothing greyed.
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByText('a spade deep', { exact: false }).first()).toBeVisible()
  await expect(card.locator('[data-testid="org-thread-entry-ack"]')).toHaveCount(0)
  await expect(card.locator('[data-ack-stay-box]')).toHaveCount(0)
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
}

// What he asks from elsewhere reads nothing by itself (docs/reference/threads.md), so it ends no stay and greys no card:
// only his own press on the last reply does, and then the card goes where the list holds it.
test('news on another part of the card is drawn at once and keeps the greyed box; with the Clear all key, his question from elsewhere reads nothing, and his Acknowledge of the last reply greys the card where it stands until his Clear all', async ({ page, request }) => {
  const c = caseOf('box-news-key')
  const { rail, id, card, boxes, group, top } = await newsBesideGreyedBox(page, request, c)
  await asksElsewhere(request, c, id)
  await askedAndStillHis(rail, card, boxes, { group, top })
  // He reads the last reply: the card greys whole, in its place.
  await acknowledgeBox(page, id, boxes[1]!)
  await expect(card, 'the card is greyed whole').toHaveAttribute('data-ack-stay', '')
  expect(await drawnGroup(card), 'in the group it was drawn in').toBe(group)
  await expect(groupOf(rail, 'working'), 'not filed in Working while its stay holds it').toHaveCount(0)
  // No clock takes it away: only his Clear all does, and then it is filed where the list now holds it.
  await endTimer(page)
  await framesDrawn(page, 10)
  await expect(card, 'greyed past its clock').toHaveAttribute('data-ack-stay', '')
  await card.getByTestId('thread-ack-stay-clear').click()
  await filedInWorking(rail, card)
})

test('without the Clear all key, news on another part of the card keeps the greyed box, his question from elsewhere reads nothing, and the card is filed in Working once he read the last reply', async ({ page, request }) => {
  const c = caseOf('box-news')
  const { rail, id, card, boxes, group, top } = await newsBesideGreyedBox(page, request, c)
  await asksElsewhere(request, c, id)
  await askedAndStillHis(rail, card, boxes, { group, top })
  await acknowledgeBox(page, id, boxes[1]!)
  expect(await endTimer(page)).toBe(1)
  await filedInWorking(rail, card)
  await expect(rail.locator('[data-ack-stay], [data-ack-stay-box]'), 'nothing greyed is left on the list').toHaveCount(0)
})

test('a greyed box keeps its Acknowledged label inside its foot, clear of the time, when the window narrows', async ({ page }) => {
  const c = caseOf('box-resize')
  const { rail, id, card, boxes } = await twoBoxCard(page, c)
  await acknowledgeBox(page, id, boxes[0]!)
  const box = card.locator(`[data-ack-id="${boxes[0]}"]`)
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  const place = async () => {
    await framesDrawn(page, 6)
    const label = (await box.getByTestId('thread-ack-stay-label').boundingBox())!
    const foot = (await box.locator('.org-thread-entry-meta').boundingBox())!
    const time = (await box.locator('.org-thread-entry-by').boundingBox())!
    expect(label.x, 'label inside the foot, left').toBeGreaterThanOrEqual(foot.x - 0.5)
    expect(label.x + label.width, 'label inside the foot, right').toBeLessThanOrEqual(foot.x + foot.width + 0.5)
    expect(label.y, 'label inside the foot, top').toBeGreaterThanOrEqual(foot.y - 0.5)
    expect(label.y + label.height, 'label inside the foot, bottom').toBeLessThanOrEqual(foot.y + foot.height + 0.5)
    const apart = label.x >= time.x + time.width || label.x + label.width <= time.x || label.y >= time.y + time.height || label.y + label.height <= time.y
    expect(apart, 'label clear of the time').toBe(true)
  }
  const shoot = async (w: number, h: number) => {
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    const rr = (await rail.boundingBox())!
    const clip = { x: Math.max(0, rr.x), y: Math.max(0, rr.y), width: Math.min(1280, rr.width, w), height: Math.min(rr.height, h - Math.max(0, rr.y)) }
    await page.screenshot({ path: `${SHOTS}/box-resize-${w}-greyed-box.png`, clip })
  }
  await place()
  await shoot(1440, 900)
  await page.setViewportSize({ width: 800, height: 600 })
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  await place()
  await shoot(800, 600)
})

test('a link in the words of a greyed box takes the pointer, the keyboard and the click; the keys that act stay quiet', async ({ page, context }) => {
  const c = caseOf('box-link')
  await context.route('https://garden.example/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Bed plan</title>' }))
  const { id, card, boxes } = await twoBoxCard(page, c)
  await acknowledgeBox(page, id, boxes[0]!)
  const box = card.locator(`[data-ack-id="${boxes[0]}"]`)
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  const link = box.getByRole('link', { name: LINK_WORDS })
  await expect(link).toHaveAttribute('href', LINK_URL)
  // Live: the pointer, the tab order, no aria-disabled.
  expect(await link.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))).toEqual({ tab: 0, off: null, pointer: 'auto' })
  // Every other control of the box, but the stay's own keys, stays quiet: out of the tab order, no pointer.
  const loud = await box.evaluate((el, r) => Array.from(el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [role="button"]'))
    .filter((b) => !(b.closest(r.live) && !b.closest(r.quiet)))
    .filter((b) => b.tabIndex >= 0 || getComputedStyle(b).pointerEvents !== 'none')
    .map((b) => b.dataset.testid ?? b.className), LIVE_RULE)
  expect(loud, 'the keys of a greyed box that act stay quiet').toEqual([])
  await expect(box.getByTestId('org-thread-entry-ack'), 'its Acknowledge stays gone').toBeHidden()
  // His click opens the link as on a box not greyed; the box stays greyed, in place, and nothing is written.
  const writes = writesFrom(page)
  await markTopAtPress(card)
  const popup = context.waitForEvent('page')
  await link.click()
  expect((await popup).url()).toBe(LINK_URL)
  await framesDrawn(page, 6)
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  await expect(box.getByTestId('org-thread-entry-ack')).toBeHidden()
  expect(await movedSincePress(card), 'the card keeps its top').toBeLessThanOrEqual(1)
  expect(writes, 'a click on a link writes nothing').toEqual([])
})

// The case the nearest-control rule is for: beside the chat his own words are a bubble that shows the
// message in the chat (thread-bubble.tsx), a quiet key on a greyed box; a link in those words still opens.
test('beside the chat, a link in his own words on a greyed box opens; the bubble around it stays quiet', async ({ page, context, request }) => {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await context.route('https://garden.example/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Shed plan</title>' }))
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shed work ${STAMP}`, project: `Allotment shed ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const id = 'th-0000000ee5b1'
  // Two unread answers, one box each with its own Acknowledge; his words in the first hold a link.
  fs.writeFileSync(`${walnutHomeOfRun}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: [{
    id, title: `The shed roof ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(1),
    messages: [
      { id: 'tm-0000000ee5c1', at: at(40), text: `Does [${SHED_WORDS}](${SHED_URL}) still hold?`, via: 'chat', readsNothing: true, answer: { text: 'It holds; the felt is new.', at: at(38), part: true } },
      { id: 'tm-0000000ee5c2', at: at(39), text: 'And the gutter?', via: 'chat', readsNothing: true, answer: { text: 'Cleared on Sunday.', at: at(1), part: true } },
    ],
  }] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await isolateUiPrefs(page)
  await pinPageFlags(page, BOXED)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  const [first] = await boxIds(card)
  const box = card.locator(`[data-ack-id="${first}"]`)
  const bubble = box.getByTestId('org-thread-bubble')
  // The chat is on screen beside the list: his words are the bubble that shows the message there.
  await expect(bubble).toHaveAttribute('role', 'button')
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await box.getByTestId('org-thread-entry-ack').click()
  await answered
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  // The bubble is quiet (no focus, no pointer); it carries no aria-disabled, which would pass to the
  // link inside it (ARIA): the link in it is live.
  expect(await bubble.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))).toEqual({ tab: -1, off: null, pointer: 'none' })
  const link = bubble.getByRole('link', { name: SHED_WORDS })
  await expect(link).toHaveAttribute('href', SHED_URL)
  expect(await link.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))).toEqual({ tab: 0, off: null, pointer: 'auto' })
  // Beside the chat a picture in his words is no control and takes the quiet bubble's pointer, which is
  // off: only a link opens here (utils/stay-live.ts). Where no chat is beside, the bubble is plain and a
  // picture in it opens whole.
  expect(await bubble.locator('[data-agent-text]').first().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  // His click opens the link; what the bubble's click does (the message lit in the chat, or the toast
  // that it is not there) does not happen, nothing is written, the box stays greyed and keeps its top.
  const writes = writesFrom(page)
  await markTopAtPress(card)
  const popup = context.waitForEvent('page')
  await link.click()
  expect((await popup).url()).toBe(SHED_URL)
  await framesDrawn(page, 6)
  await expect(panel.locator('.session-history .user-messages-highlight')).toHaveCount(0)
  // The bubble's other effect, its toast when the row is not in the chat (thread-card-boxes.tsx CHAT_ROW_GONE_TEXT): no toast at all.
  await expect(page.locator('.thread-toast')).toHaveCount(0)
  await expect(box).toHaveAttribute('data-ack-stay-box', '')
  await expect(box.getByTestId('org-thread-entry-ack')).toBeHidden()
  expect(await movedSincePress(card), 'the card keeps its top').toBeLessThanOrEqual(1)
  expect(writes, 'a click on a link writes nothing').toEqual([])
})

test('a fresh load shows the card without the box he acknowledged, read on the server', async ({ page, context, request }) => {
  const c = caseOf('box-load')
  const { id, boxes } = await twoBoxCard(page, c)
  await acknowledgeBox(page, id, boxes[0]!)
  await expect(page.locator(`${cardSel(id)} [data-ack-stay-box]`)).toHaveCount(1)
  const again = await context.newPage()
  await openLead(again, c)
  const card = again.locator(cardSel(id))
  await expect(card).toHaveCount(1)
  await expect(card.locator('[data-ack-stay-box], [data-ack-stay]')).toHaveCount(0)
  expect(await boxIds(card), 'only the box he did not acknowledge').toEqual([boxes[1]])
  const res = await request.get(`/api/v1/tasks/${nodes.get(c.name)!.lead}/threads/${id}`)
  expect(res.ok()).toBe(true)
  const thread = ((await res.json()) as { thread: { messages: Array<{ id: string; readAt?: string; answer?: { readAt?: string } }> } }).thread
  const m = thread.messages.find((x) => x.id === boxes[0])!
  expect(!!(m.readAt || m.answer?.readAt), 'his Acknowledge reached the server at once').toBe(true)
  await again.close()
})

for (const name of ['box-still-1440-light', 'box-still-800-dark']) {
  test(`stills: ${name}`, async ({ page }) => {
    const c = caseOf(name)
    const { rail, id, card, boxes } = await twoBoxCard(page, c)
    await acknowledgeBox(page, id, boxes[0]!)
    // The greyed box from its top, the live one under it where the pane is tall enough.
    await card.locator(`[data-ack-id="${boxes[0]}"]`).evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    const rr = (await rail.boundingBox())!
    const clip = { x: Math.max(0, rr.x), y: Math.max(0, rr.y), width: Math.min(1280, rr.width), height: c.height - Math.max(0, rr.y) }
    await page.screenshot({ path: `${SHOTS}/${name}-greyed-box.png`, clip })
  })
}

for (const c of CASES.filter((x) => x.name.startsWith('still-'))) {
  test(`stills: ${c.name}`, async ({ page }) => {
    const ids = nodes.get(c.name)!.ids
    const rail = await openLead(page, c)
    const phone = c.name === 'still-phone'
    await acknowledge(page, ids[0]!)
    if (!phone) await acknowledge(page, ids[1]!)
    // At phone width: the page opened wide (its sidebar leads to the node), then narrowed with the card greyed.
    if (phone) { await page.setViewportSize({ width: 390, height: 844 }); await framesDrawn(page, 10) }
    await page.locator(cardSel(ids[0]!)).evaluate((el) => el.closest('[data-testid="org-thread-group"]')!.scrollIntoView({ block: 'start' }))
    await page.mouse.move(0, 0)
    await framesDrawn(page, 6)
    const rr = (await rail.boundingBox())!
    const vh = phone ? 844 : c.height
    const clip = { x: Math.max(0, rr.x), y: Math.max(0, rr.y), width: Math.min(1280, rr.width, phone ? 390 : 1440), height: vh - Math.max(0, rr.y) }
    await page.screenshot({ path: `${SHOTS}/${c.name}-greyed.png`, clip })
    if (phone) return
    await endTimer(page)
    await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator(`${RAIL} [data-ack-stay]`)).toHaveCount(0)
    await framesDrawn(page, 6)
    await page.screenshot({ path: `${SHOTS}/${c.name}-after.png`, clip })
  })
}

/** Where every card of the list stands in its list's content (its top less the scroll box's, plus the scroll), on screen or not. */
async function places(page: Page): Promise<Record<string, number>> {
  return page.evaluate((rail) => {
    const out: Record<string, number> = {}
    for (const c of Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-thread"][data-thread-id]:not([data-copy])`))) {
      let box = c.parentElement
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
      const b = box ?? document.documentElement
      out[c.dataset.threadId!] = c.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop
    }
    return out
  }, RAIL)
}

/** A greyed card's label row: the row's height, the slot's, and Undo's left edge (null without one). */
async function labelRow(card: Locator): Promise<{ row: number; slot: number; undo: number | null; card: number }> {
  return card.evaluate((el) => {
    const slot = el.querySelector('[data-testid="thread-ack-stay-slot"]')!
    const undo = slot.querySelector('[data-testid="thread-ack-stay-undo"]')
    return { row: slot.parentElement!.getBoundingClientRect().height, slot: slot.getBoundingClientRect().height, undo: undo ? undo.getBoundingClientRect().left : null, card: el.getBoundingClientRect().height }
  })
}

// The server records a press for its Undo only while greyed cards stay (thread-ack-undo.spec.ts): held for these two walks alone.
for (const name of ['clear', 'clear-dark']) {
  test(name === 'clear'
    ? 'Clear all on a greyed card lets every greyed card of the list go now, in one close; Undo before it still puts a card back; off, no such key'
    : 'Clear all on greyed cards, a still at 1280 dark', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const release = await holdServerFlags(request, walnutHomeOfRun, { threads_ack_stays: true })
    try {
      const c = caseOf(name)
      const ids = nodes.get(c.name)!.ids
      const rail = await openLead(page, c)
      const [a, b, d, u] = [ids[1]!, ids[3]!, ids[5]!, ids[2]!]
      const was = await places(page)
      for (const id of [a, u, b, d]) await acknowledge(page, id)
      await expect(rail.locator('[data-ack-stay]')).toHaveCount(4)
      // Undo before the clear still puts a card back, live in its place.
      const undoU = page.locator(cardSel(u)).getByTestId('thread-ack-stay-undo')
      await expect(undoU).toBeVisible({ timeout: 15_000 })
      const undone = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(u), { timeout: 30_000 })
      await undoU.click()
      expect((await undone).status()).toBe(200)
      await expect(page.locator(`${cardSel(u)}[data-ack-stay]`)).toHaveCount(0)
      await expect(rail.locator('[data-ack-stay]')).toHaveCount(3)
      const greyed = [a, b, d].map((id) => page.locator(`${cardSel(id)}[data-ack-stay]`))
      for (const g of greyed) await expect(g.getByTestId('thread-ack-stay-undo')).toBeVisible()
      // Off: no such key. Measured, then the switch is turned on on this page.
      await expect(rail.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
      const off = await Promise.all(greyed.map(labelRow))
      await pins.get(page)!.set({ threads_ack_clear: true })
      for (const g of greyed) await expect(g.getByTestId('thread-ack-stay-clear')).toHaveCount(1)
      const on = await Promise.all(greyed.map(labelRow))
      console.log('ackclear label rows off/on', JSON.stringify({ off, on }))
      for (const [i, o] of on.entries()) {
        expect(o.row, 'the label row keeps its height').toBeCloseTo(off[i]!.row, 1)
        expect(o.slot, 'the label keeps its height').toBeCloseTo(off[i]!.slot, 1)
        expect(o.card, 'the card keeps its height').toBeCloseTo(off[i]!.card, 1)
        expect(o.undo, 'Undo keeps its left edge').not.toBeNull()
        expect(o.undo!, 'Undo keeps its left edge').toBeCloseTo(off[i]!.undo!, 1)
      }
      const key = greyed[1]!.getByTestId('thread-ack-stay-clear')
      await expect(key).toHaveText(CLEAR_ALL_WORD)
      await expect(key).toHaveAccessibleName(clearAllName(3))
      // It is the live key of a greyed card: in the keyboard's way, taking a click.
      expect(await key.evaluate((el) => ({ tab: (el as HTMLElement).tabIndex, off: el.getAttribute('aria-disabled'), pointer: getComputedStyle(el).pointerEvents }))).toEqual({ tab: 0, off: null, pointer: 'auto' })
      await page.locator(cardSel(a)).evaluate((el) => el.closest('[data-testid="org-thread-group"]')!.scrollIntoView({ block: 'start' }))
      await page.mouse.move(0, 0)
      await framesDrawn(page, 6)
      const rr = (await rail.boundingBox())!
      const clip = { x: Math.max(0, rr.x), y: Math.max(0, rr.y), width: Math.min(1280, rr.width), height: c.height - Math.max(0, rr.y) }
      await page.screenshot({ path: `${SHOTS}/${c.name}-greyed.png`, clip })
      if (name !== 'clear') return
      // Clear all on the middle one: the three leave in one close, nothing is written.
      const writes: string[] = []
      page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/threads')) writes.push(`${r.method()} ${r.url()}`) })
      await record(page)
      await key.click()
      for (const id of [a, b, d]) await expect(page.locator(cardSel(id))).toHaveCount(0)
      await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
      await framesDrawn(page, 6)
      const { frames: out, copies } = await stopRecord(page)
      const goneAt = (id: string) => out.findIndex((f) => !f.greyed.includes(id))
      expect(new Set([a, b, d].map(goneAt)).size, 'all three leave in the same frame').toBe(1)
      expect(copies.ids.sort(), 'the copies are the three cards').toEqual([a, b, d].sort())
      expect(copies.most, 'the three copies play the one close').toBe(3)
      expect(startSpread(copies), `their fades start in the same frame (starts ${JSON.stringify(copies.starts)})`).toBeLessThanOrEqual(ONE_FRAME_MS)
      expect(writes, 'Clear all writes nothing').toEqual([])
      await expect(page.locator(`${cardSel(u)}:not([data-ack-stay])`), 'the card put back by its Undo stays').toHaveCount(1)
      // The cards below end where the list without the three puts them: each moved up by the room
      // (its top to the next card's) of every one of the three that stood above it.
      const now = await places(page)
      const order = Object.entries(was).sort((x, y) => x[1] - y[1]).map(([id]) => id)
      const room = (id: string) => was[order[order.indexOf(id) + 1]!]! - was[id]!
      // With the switch on the list keeps the room of its bar row, key or no key (ThreadListBar.tsx: the key's coming
      // and going moves no card), so every card stands that much lower than `was`, read with the switch off.
      const kept = await rail.locator('.thread-list-bar').evaluateAll((rows) => rows.reduce((sum, el) => sum + ((el.nextElementSibling?.getBoundingClientRect().top ?? el.getBoundingClientRect().bottom) - el.getBoundingClientRect().top), 0))
      for (const id of order.filter((x) => ![a, b, d].includes(x))) {
        const want = was[id]! + kept - [a, b, d].filter((x) => was[x]! < was[id]!).reduce((sum, x) => sum + room(x), 0)
        expect(now[id]!, `card ${id} ends where the list without them puts it`).toBeCloseTo(want, 0)
      }
      await page.screenshot({ path: `${SHOTS}/${c.name}-after.png`, clip })
      // Where closed cards already are: the folded Closed group holds the three, and only them.
      const closed = groupOf(rail, 'done')
      await expect(closed.getByTestId('org-thread-group-count')).toHaveText('3')
      await closed.getByTestId('org-thread-group-head').click({ timeout: 15_000 })
      for (const id of [a, b, d]) await expect(closed.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)).toHaveCount(1)
      await expect(rail.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await release(request)
    }
  })
}

// The page stays still (the user, 2026-12-23): with the Clear all key no clock takes a greyed card away.
test('with Clear all on, a greyed card stays past its timer, same place and height, and leaves only at his Clear all', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_ack_stays: true })
  try {
    // A list of its own: the first walk of this file closed the cards it pressed.
    const c = caseOf('clear-past')
    const ids = nodes.get(c.name)!.ids
    const rail = await openLead(page, c)
    const [a, b] = [ids[1]!, ids[3]!]
    await pins.get(page)!.set({ threads_ack_clear: true })
    for (const id of [a, b]) await acknowledge(page, id)
    await expect(rail.locator('[data-ack-stay]')).toHaveCount(2)
    await expect(page.locator(cardSel(a)).getByTestId('thread-ack-stay-clear')).toHaveCount(1)
    const was = await places(page)
    const height = (await page.locator(cardSel(a)).boundingBox())!.height
    expect(await endTimer(page), 'the list still carries one end').toBe(1)
    await framesDrawn(page, 30)
    await expect(rail.locator('[data-ack-stay]'), 'both stay greyed past the end').toHaveCount(2)
    await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    const now = await places(page)
    for (const id of Object.keys(was)) expect(now[id]!, `card ${id} did not move`).toBeCloseTo(was[id]!, 0)
    expect((await page.locator(cardSel(a)).boundingBox())!.height, 'the greyed card keeps its height').toBeCloseTo(height, 0)
    await page.locator(cardSel(a)).getByTestId('thread-ack-stay-clear').click()
    for (const id of [a, b]) await expect(page.locator(cardSel(id))).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await release(request)
  }
})

// Clear all while a write is out (2026-12-11 review item 1, ack-stay-draw.ts clearPast): his Undo held on its way.
test('Clear all while his Undo is on its way: that card never plays a leave and is live in place once answered; the others leave in one close', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const release = await holdServerFlags(request, walnutHomeOfRun, { threads_ack_stays: true })
  try {
    const c = caseOf('clear-out')
    const ids = nodes.get(c.name)!.ids
    const rail = await openLead(page, c)
    await pins.get(page)!.set({ threads_ack_clear: true })
    const [a, u, b] = [ids[1]!, ids[2]!, ids[3]!]
    for (const id of [a, u, b]) await acknowledge(page, id)
    await expect(rail.locator('[data-ack-stay]')).toHaveCount(3)
    const undoU = page.locator(cardSel(u)).getByTestId('thread-ack-stay-undo')
    await expect(undoU).toBeVisible({ timeout: 15_000 })
    const group = await page.locator(cardSel(u)).evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group)
    // His Undo's write held on its way until the test lets it go.
    let letGo: () => void = () => {}
    const gate = new Promise<void>((r) => { letGo = r })
    let held = 0
    await page.route(`**/threads/${u}**`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      held++
      await gate
      return route.continue()
    })
    await undoU.click()
    await expect.poll(() => held, { timeout: 10_000 }).toBe(1)
    // Every frame from now: whether the card is drawn; and, as the page changes, which cards a copy of the close motion plays (watchCopies).
    await page.evaluate(([sel]) => {
      const rec = { missing: 0, stop: false }
      ;(window as unknown as { __out: typeof rec }).__out = rec
      const tick = () => {
        if (rec.stop) return
        if (!document.querySelector(sel!)) rec.missing++
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, [cardSel(u)])
    await watchCopies(page, 'body')
    await page.locator(cardSel(a)).getByTestId('thread-ack-stay-clear').click()
    for (const id of [a, b]) await expect(page.locator(cardSel(id))).toHaveCount(0)
    await expect(page.locator(`${cardSel(u)}[data-ack-stay]`), 'its Undo is out: it keeps its grey').toHaveCount(1)
    const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(u), { timeout: 30_000 })
    letGo()
    expect((await answered).status()).toBe(200)
    await expect(page.locator(`${cardSel(u)}:not([data-ack-stay])`), 'live once the server answered').toHaveCount(1)
    await expect(rail.locator('[data-testid="thread-leaving"]')).toHaveCount(0, { timeout: 15_000 })
    await framesDrawn(page, 6)
    const rec = await page.evaluate(() => { const r = (window as unknown as { __out: { missing: number; stop: boolean } }).__out; r.stop = true; return r })
    const copies = await stopCopies(page)
    expect(rec.missing, 'the card was drawn in every frame').toBe(0)
    expect(copies.ids, 'no leave played for it').not.toContain(u)
    expect(copies.ids.sort(), 'the others left').toEqual([a, b].sort())
    expect(copies.most, 'in one close').toBe(2)
    expect(await page.locator(cardSel(u)).evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group), 'in its place').toBe(group)
    await expect(page.locator(cardSel(u)).getByTestId('org-thread-ack'), 'its keys take a press again').toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await release(request)
  }
})
