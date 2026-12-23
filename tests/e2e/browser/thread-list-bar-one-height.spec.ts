/**
 * The Threads list's bar row (ThreadListBar.tsx, ThreadSweepBar.tsx, thread-list-bar.css): its height
 * depends only on its WIDTH and on which LINES it has, never on the words in a line. The guard of the
 * class: 2026-12-21, on real data, an Acknowledge took the count from 11 to 10 and brought a
 * "1 decision open" key; it wrapped under the count, the row kept at the list's top grew from 72 to
 * 95 px and the card under the pointer went down with it.
 *
 * At every row width the list is drawn in (the Org page's side pane in a 1256 window and at its
 * narrowest, the wide pane above the chat, each threshold of thread-list-bar.css and one pixel under
 * it, on a desktop and in a phone layout, the narrowest rail, and a phone at 390 and at 359) the row is
 * driven through every wording it can have: the count "1 new" and "999 to acknowledge" (or, with nothing unseen,
 * "All seen" and "All recent seen · 999 older", the widest thing the count's line holds), no decisions
 * key, "1 decision open" and "99 decisions open", no note and a long one, Organize at rest and
 * running, the older cards' line at its shortest and its longest, before and after a card is greyed
 * (the row holds no Clear all: that key is the greyed card's own). Then every part
 * of the row that holds words is drawn with six times its words, one part at a time, and the whole row
 * with wider letters, as a font wider than this host's draws it: a new thing in these lines that can
 * wrap fails here with no line added to this file.
 *
 * Every line the row can have is drawn. The walks above draw the count's line, the keys and the older
 * cards' line. One more test, in the narrowest rail, draws the others, each made by the page itself:
 * the batch with its Undo, why its Undo failed, what an Undo could not bring back; then the line of an
 * Acknowledge the server refused and a line nobody has written yet, put into the row with the page's
 * own parts (the sweep draws the first only after a press it made and left). Each is one line whatever
 * it says. A last test draws the keys with the sweep off in that rail: the keys never run out of the row.
 *
 *  1. the row is as tall, and the first card as far down, for every wording at one width;
 *  2. nothing he can press is cut or stands over another key; on a phone no two of their targets, each
 *     grown to 44 x 44 px about its middle, meet (the two segments of List / Tree are one control,
 *     drawn touching: that pair is not read);
 *  3. the keys stand at the right of the count's line exactly from the keys' threshold up, and the
 *     older cards' key beside its words exactly from its own. No check reads a width of words against
 *     a number: on a host whose font is wider the words that give way are cut (the note, the words in
 *     the count's place, the decisions key's), and 1 and 2 hold as they are; what each line needs is logged.
 *  4. the keys' line never runs out of the row and the list never scrolls sideways; List / Tree and
 *     Organize keep their size, and Organize is as wide at rest as while it runs.
 *
 * The parts are the ones the page drew; only their words are
 * rewritten in place, since the row is laid out by its style sheet alone. Made-up garden threads.
 * BAR_ROW_SHOTS=<dir> writes pictures of the row (and, in the side pane, of a greyed card under it
 * with its own Clear all); BAR_ROW_AB=1 reads a build without the rule (its
 * checks do not stop the walk).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { KEYS_BESIDE, OLDER_BESIDE, ONE_LINE, acknowledge } from './thread-clear-all-top-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const COUNTS = `Garden one height ${STAMP}`
const SHOTS = process.env.BAR_ROW_SHOTS
const AB = !!process.env.BAR_ROW_AB
/** BAR_ROW_SOFT=1: every check of a walk is read before it fails (for reading what a line needs when a threshold is set anew). */
const check = AB || process.env.BAR_ROW_SOFT ? expect.soft : expect
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const RAIL = '[data-testid="org-rail"]'
const PLAIN = Array.from({ length: 20 }, (_, i) => `th-00000000c7${(i + 1).toString(16).padStart(2, '0')}`)
const NEED = ['th-00000000c7f1', 'th-00000000c7f2']
const OLD = ['th-00000000c781', 'th-00000000c782']
/** A list with one result unread: his Acknowledge leaves nothing unseen, and the words stand in the count key's place. One list per walk. */
const seenIds = (i: number) => ({ plain: `th-00000000c${i}a1`, need: `th-00000000c${i}f1`, old: [`th-00000000c${i}81`, `th-00000000c${i}82`] })

/** The row's thresholds (KEYS_BESIDE, OLDER_BESIDE) are read where they are written once: thread-clear-all-top-helpers.ts. */

interface Layout {
  name: string
  view: { width: number; height: number }
  /** The rail beside the chat, its row this wide (px, border box): the Org page's list drawn narrow, the rail's own width set. */
  side?: number
  /** The row's width inside set to this (px): a threshold, or one under it. */
  force?: number
  phone?: boolean
  /** No List / Tree among the keys (threads_cards_tree off): the row has no segmented switch. */
  noTree?: boolean
  /** No key at all (threads_cards_tree and threads_organize off): the row has no keys' line. */
  noKeys?: boolean
  /** The narrowest pane there is (a 300 px rail): the keys' line under the count, the older cards' key under its words. */
  narrowest?: boolean
  /** The pictures' name for this width. */
  shot?: string
}
const DESK = { width: 1256, height: 775 }
const LAYOUTS: Layout[] = [
  { name: 'the side pane in a 1256 window', view: DESK, side: 442, shot: '442' },
  { name: 'the wide pane above the chat', view: DESK, shot: 'wide' },
  ...(AB ? [] : [
    { name: 'at the keys\' threshold', view: DESK, force: KEYS_BESIDE },
    // The middle range: the keys beside the count, the decisions key a line of its own.
    { name: 'at the one line\'s threshold', view: DESK, force: ONE_LINE },
    { name: 'one pixel under the one line\'s threshold', view: DESK, force: ONE_LINE - 1 },
    { name: 'a side pane 441 px wide', view: DESK, side: 441, shot: '441' },
    { name: 'one pixel under the keys\' threshold', view: DESK, force: KEYS_BESIDE - 1 },
    { name: 'at the older line\'s threshold', view: DESK, force: OLDER_BESIDE },
    { name: 'one pixel under the older line\'s threshold', view: DESK, force: OLDER_BESIDE - 1 },
    { name: 'a phone layout at the keys\' threshold', view: { width: 760, height: 900 }, force: KEYS_BESIDE, phone: true },
    { name: 'a phone layout one pixel under the keys\' threshold', view: { width: 760, height: 900 }, force: KEYS_BESIDE - 1, phone: true },
    { name: 'the side pane at its narrowest, a 300 px rail', view: DESK, side: 276, narrowest: true, shot: '300' },
    { name: 'a side pane 356 px wide', view: DESK, side: 356, shot: '356' },
    { name: 'a phone at 390 with no List / Tree', view: { width: 390, height: 844 }, phone: true, noTree: true },
    { name: 'a phone at 390 with no keys', view: { width: 390, height: 844 }, phone: true, noKeys: true },
  ]),
  { name: 'a phone at 390', view: { width: 390, height: 844 }, phone: true, shot: '390' },
  { name: 'a phone at 359', view: { width: 359, height: 780 }, phone: true, shot: '359' },
]

/** The widths the words in the count's place are walked at: the side pane (and at its narrowest), the keys' threshold with a phone's keys (the widest line there is), a phone at 390 and at 359. */
const SEEN_LAYOUTS = LAYOUTS.filter((l) => l.shot === '442' || l.shot === '390' || l.shot === '359' || l.narrowest || (l.phone && l.force === KEYS_BESIDE))
const seenProject = (i: number) => `Garden all seen ${i + 1} ${STAMP}`

const made: string[] = []
const lead = { counts: '', seen: [] as string[], lines: '', keys: '' }
const LINES = `Garden lines ${STAMP}`
const KEYS = `Garden keys ${STAMP}`
const linesIds = seenIds(8), keysIds = seenIds(9)
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
/** The next card an Acknowledge greys: one per walk. */
let nextPlain = 1

// One walk that fails stops the rest; a read of a build without the rule, or of every check, goes through them all.
test.describe.configure({ mode: check === expect ? 'serial' : 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  const need = (id: string, i: number) => ({ ...cardBase(STAMP, id, `Bed plan ${i + 1}`, 'needs', 40 + i), reply: `Bed plan ${i + 1}: which crop goes in?`, replyAt: new Date(Date.now() - (42 + i) * 60_000).toISOString(), options: [{ id: 'o-rocket', label: 'Rocket, sown now', recommended: true }, { id: 'o-lettuce', label: 'Lettuce under glass' }], messages: [m(`tm-${id.slice(3)}`, 46 + i, 'Plan the bed.')] })
  const seed = async (project: string, threads: unknown[]): Promise<string> => {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${project}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    fs.writeFileSync(`${home}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads }))
    await expect.poll(async () => (await threadsOf(request, task)).length, { timeout: 30_000 }).toBe(threads.length)
    return task
  }
  // Results he has not read (the count key), two decisions that are open, two cards unread from before the sweep (the older cards' line).
  lead.counts = await seed(COUNTS, [
    ...PLAIN.map((id, i) => ({ ...cardBase(STAMP, id, `Seed tray ${i + 1}`, 'answered', 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown, labelled and under glass on the south bench.`, minAgo: 10 + i })] })),
    ...OLD.map((id, i) => cardBefore(STAMP, id, `Old bed ${i + 1}`)),
    ...NEED.map(need),
  ])
  const small = (ids: ReturnType<typeof seenIds>) => [
    { ...cardBase(STAMP, ids.plain, 'Seed tray', 'answered', 10), messages: [m(`tm-${ids.plain.slice(3)}`, 13, 'Is the tray sown?', { text: 'Yes: the seed tray is sown, labelled and under glass on the south bench.', minAgo: 10 })] },
    need(ids.need, 0), ...ids.old.map((id, k) => cardBefore(STAMP, id, `Old path ${k + 1}`)),
  ]
  expect(SEEN_LAYOUTS.length, 'the lists of the last two tests have ids of their own').toBeLessThan(8)
  for (let i = 0; i < SEEN_LAYOUTS.length; i++) lead.seen.push(await seed(seenProject(i), small(seenIds(i + 1))))
  lead.lines = await seed(LINES, small(linesIds))
  lead.keys = await seed(KEYS, small(keysIds))
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const t of [lead.counts, ...lead.seen, lead.lines, lead.keys]) if (home && t) fs.rmSync(`${home}/org/threads/${t}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

/** The row's width inside (what its container query reads), its border box, and whether it is drawn in a phone layout. */
const rowAt = (page: Page) => page.evaluate((rail) => {
  const row = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!
  const cs = getComputedStyle(row)
  // The width a container query on the row reads: its content box, to the fraction.
  return { inner: Math.round((row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) * 100) / 100, box: Math.round(row.getBoundingClientRect().width), phone: !!row.closest('.app-shell-navigation, .is-phone-layer') && window.innerWidth <= 768, placement: document.querySelector(rail)!.getAttribute('data-placement') }
}, RAIL)

/** The list as wide as makes its row `px` wide inside, whatever the pane: the row's own layout reads only that width. */
async function forceRow(page: Page, px: number): Promise<void> {
  await page.evaluate(([rail, px]) => {
    const row = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!
    const list = row.parentElement!
    const inner = () => { const cs = getComputedStyle(row); return row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) }
    list.style.flex = 'none'
    list.style.maxWidth = 'none'
    // Set, read and set again: the first width is the list's own, to the fraction.
    for (let i = 0; i < 2; i++) list.style.width = `${list.getBoundingClientRect().width + (px as number) - inner()}px`
  }, [RAIL, px] as const)
  expect((await rowAt(page)).inner, 'the row\'s width inside (px)').toBe(px)
}

interface Walk {
  /** Row height and first card's top (px below the row's top), by wording. */
  heights: Record<string, string>
  /** What he can press that is cut or meets another key, by wording. */
  faults: string[]
  /** The parts that changed the row's height when drawn with six times their words. */
  stretched: string[]
  parts: number
  /** The Organize key's width (px) at rest and while it runs, and where List / Tree starts in each: one of each. */
  organize: string[]
  /** What the keys' threshold is the sum of, as measured here; and whether the decisions key is cut with the widest words. */
  sum99: string
  decisionsCut: boolean
  /** With the widest words: the keys on the count's line, the older cards' key on its words' line, and what one line of each needs (px). */
  keysBeside: boolean | null
  /** The decisions key stands in the count key's line (false: on a line of its own under it). */
  decisionsBeside: boolean | null
  olderBeside: boolean | null
  keysNeed: number
  olderNeed: number
  /** The parts the page drew, by name; and the note as the page left it (empty: nothing of the page's was written over). */
  drawn: string[]
  noteWas: string
  /** That need, part by part, as the sums beside the thresholds write it (thread-list-bar.css). */
  sums: string
}

/**
 * Every wording of the row as it is drawn now, read in one go (the row is laid out by its style sheet
 * alone, so each rewrite is read at once), and every word put back.
 */
const walk = (page: Page, phone: boolean) => page.evaluate(([rail, phone]) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const part = (t: string) => row.querySelector<HTMLElement>(`[data-testid="${t}"]`)
  const wordsOf = (el: Element | null): Text | null => {
    if (!el) return null
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n.textContent && n.textContent.trim()) return n as Text
    return null
  }
  const undo: Array<() => void> = []
  const say = (el: Element | null, words: string) => { const n = wordsOf(el); if (!n) return; const was = n.data; undo.push(() => { n.data = was }); n.data = words }
  const firstCard = body.querySelector<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')!
  const read = () => `${row.getBoundingClientRect().height.toFixed(1)} / ${(firstCard.getBoundingClientRect().top - row.getBoundingClientRect().top).toFixed(1)}`
  const name = (el: Element) => el.getAttribute('data-testid') || el.className || el.tagName
  const faultsNow = (): string[] => {
    const out: string[] = []
    const r0 = row.getBoundingClientRect()
    if (body.scrollWidth > body.clientWidth + 1) out.push(`the list scrolls sideways: ${body.scrollWidth} px in ${body.clientWidth}`)
    const line = row.querySelector<HTMLElement>('.thread-list-bar-keys')?.getBoundingClientRect()
    if (line && (line.left < r0.left - 0.5 || line.right > r0.right + 0.5)) out.push('the keys\' line runs out of the row')
    const keys = Array.from(row.querySelectorAll<HTMLElement>('button, a[href], [role="button"]')).filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' })
    const boxes = keys.map((el) => {
      const r = el.getBoundingClientRect()
      if (r.left < r0.left - 0.5 || r.right > r0.right + 0.5) out.push(`${name(el)} runs out of the row`)
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${name(el)}: its words are cut`)
      const w = phone ? Math.max(r.width, 44) : r.width, h = phone ? Math.max(r.height, 44) : r.height
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2
      return { el, left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 }
    })
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!
      // The two segments of List / Tree are one control, drawn touching.
      if (name(a.el).startsWith('org-threads-view') && name(b.el).startsWith('org-threads-view')) continue
      const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (x > 0.5 && y > 0.5) out.push(`${name(a.el)} and ${name(b.el)} meet: ${x.toFixed(1)} x ${y.toFixed(1)} px`)
    }
    return out
  }
  const count = part('thread-sweep-key'), said = part('thread-sweep-said'), open = part('thread-sweep-open'), decisions = part('thread-sweep-decisions')
  // A row with no decisions key is drawn as the page draws one: the key is out of the row, never
  // only unseen (what follows the key in the line is laid out by the key before it: thread-list-bar.css).
  const openIn = open?.parentElement ?? null, openBefore = open?.nextSibling ?? null
  const decisionsShown = (on: boolean) => { if (!open || !openIn) return; if (!on) open.remove(); else if (!open.isConnected) openIn.insertBefore(open, openBefore) }
  const note = part('thread-sweep-note'), organize = part('thread-organize-key')
  const olderWords = part('thread-sweep-older-words'), olderKey = part('thread-sweep-older-ack')
  const COUNT = count ? ['1 new', '999 to acknowledge'] : ['All seen', 'All recent seen · 999 older']
  const DECISIONS = [null, '1 decision open', '99 decisions open']
  const NOTE = ['', 'Read to the end of this long card first, then press Enter to acknowledge it and go on to the next one']
  const OLDER: Array<[string, string]> = [['1 older card not marked', 'Acknowledge all before May 1'], ['999 older cards not marked', 'Acknowledge all before Mar 30, 2026']]
  const heights: Record<string, string> = {}
  const faults: string[] = []
  // Organize while it runs, as the page draws it (ThreadOrganizeKey.tsx): its other words, the spinner in the caret's place.
  const spin = document.createElement('span')
  spin.className = 'wn-spinner wn-spinner-sm'
  const mark = organize?.querySelector<HTMLElement>('.org-organize-mark') ?? null, caret = mark?.firstElementChild ?? null
  const runs = (busy: boolean) => {
    if (!organize || !mark || !caret) return
    if (busy) { if (caret.parentElement) caret.replaceWith(spin); say(organize, 'Organizing') } else { if (spin.parentElement) spin.replaceWith(caret); say(organize, 'Organize') }
  }
  const view = part('org-threads-view-list')
  const organizeAt = new Set<string>()
  // The long note is this walk's own text in the page's (empty) live region: nothing the page drew is written over.
  const noteWas = note?.textContent ?? ''
  const noted = document.createTextNode('')
  note?.append(noted)
  const drawn = Object.entries({ count, said, decisions, note, organize, 'older words': olderWords, 'older key': olderKey, 'list / tree': part('org-threads-view-list') }).filter(([, el]) => !!el).map(([n]) => n)
  const widest = (busy: boolean) => {
    say(count ?? said, COUNT[1]!)
    decisionsShown(true)
    say(decisions, DECISIONS[2]!)
    say(olderWords, OLDER[1]![0]); say(olderKey, OLDER[1]![1])
    if (busy) runs(true)
  }
  for (const c of COUNT) for (const d of DECISIONS) for (const n of NOTE) for (const o of OLDER) for (const busy of [false, true]) {
    say(count ?? said, c)
    decisionsShown(!!d)
    if (d) say(decisions, d)
    noted.data = n
    say(olderWords, o[0]); say(olderKey, o[1])
    runs(busy)
    if (organize) organizeAt.add(`${organize.getBoundingClientRect().width.toFixed(1)} wide, List / Tree at ${view ? view.getBoundingClientRect().left.toFixed(1) : 'none'}`)
    const wording = [c, d ?? 'no decisions key', n ? 'a long note' : 'no note', o[0], busy ? 'Organize running' : 'Organize'].join(' | ')
    heights[wording] = read()
    for (const f of faultsNow()) faults.push(`${wording}: ${f}`)
  }
  noted.data = ''
  // What the keys' threshold is the sum of (thread-list-bar.css): a count of two digits, one decision, the keys.
  const first = count ?? said
  say(first, count ? '99 to acknowledge' : 'All seen'); decisionsShown(true); say(decisions, '9 decisions open'); runs(false)
  const spanOf = decisions?.querySelector('span') ?? null
  const wholeOpen = open ? open.getBoundingClientRect().width - (spanOf?.clientWidth ?? 0) + (spanOf?.scrollWidth ?? 0) : 0
  const keysLine = row.querySelector<HTMLElement>('.thread-list-bar-keys')
  const lineGap = parseFloat(getComputedStyle(row.querySelector('.thread-sweep-top') ?? row).columnGap) || 0
  const sum99 = `count ${first?.scrollWidth ?? 0} + ${lineGap} + decisions ${Math.ceil(wholeOpen)} + ${lineGap} (the note's gap) + 8 (the keys' margin) + keys [${keysLine ? Array.from(keysLine.children).map((k) => Math.ceil(k.getBoundingClientRect().width)).join(' + 6 + ') : ''}] = ${Math.ceil((first?.scrollWidth ?? 0) + lineGap + wholeOpen + lineGap + 8 + (keysLine?.getBoundingClientRect().width ?? 0))}`
  // The widest words: where the keys and the older cards' key stand, and what one line of each needs.
  widest(true)
  // With them the decisions key is the one that may be cut; the count key is whole (faultsNow reads every key but that span).
  const decisionsCut = !!spanOf && spanOf.scrollWidth > spanOf.clientWidth + 1
  const top = row.querySelector<HTMLElement>('.thread-sweep-top'), keys = row.querySelector<HTMLElement>('.thread-list-bar-keys'), older = part('thread-sweep-older')
  const sameLine = (a: Element, b: Element) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return Math.abs((x.top + x.bottom) / 2 - (y.top + y.bottom) / 2) < Math.max(x.height, y.height) / 2 }
  const w = (el: Element | null) => el?.getBoundingClientRect().width ?? 0
  const keysBeside = top && keys ? sameLine(top, keys) : null
  const decisionsBeside = first && decisions ? sameLine(first, decisions) : null
  const olderBeside = olderWords && olderKey ? sameLine(olderWords, olderKey) : null
  const gap = (el: Element, side: 'marginLeft' | 'columnGap' | 'paddingLeft' | 'paddingRight') => parseFloat(getComputedStyle(el)[side]) || 0
  // The decisions key behind the words takes back a part of the line's gap (its own margin, thread-sweep.css).
  const openGap = top && open ? gap(top, 'columnGap') + (parseFloat(getComputedStyle(open).marginLeft) || 0) : 0
  // The note is always in the line, cut to nothing: the line's gap before it counts.
  const noteGap = top && note ? gap(top, 'columnGap') : 0
  const keysNeed = top && keys ? Math.ceil((count ?? said)!.scrollWidth + openGap + w(open) + noteGap + gap(keys, 'marginLeft') + w(keys)) : 0
  const olderNeed = older && olderWords && olderKey ? Math.ceil(olderWords.scrollWidth + gap(older, 'columnGap') + w(olderKey) + gap(older, 'paddingLeft') + gap(older, 'paddingRight')) : 0
  const px = (n: number) => Math.ceil(n)
  const sums = top && keys && older && olderWords && olderKey
    ? `keys: count ${(count ?? said)!.scrollWidth} + ${openGap} + decisions ${px(w(open))} + ${noteGap} + ${gap(keys, 'marginLeft')} + [${Array.from(keys.children).map((k) => px(w(k))).join(` + ${gap(keys, 'columnGap')} + `)}]; older: ${gap(older, 'paddingLeft')} + words ${olderWords.scrollWidth} + ${gap(older, 'columnGap')} + key ${px(w(olderKey))} + ${gap(older, 'paddingRight')}`
    : ''
  runs(false)
  noted.remove()
  for (const back of undo.splice(0).reverse()) back()
  decisionsShown(true)
  // Every part that holds words, one at a time, with six times its words.
  const rest = read()
  const holders = Array.from(row.querySelectorAll<HTMLElement>('*')).filter((el) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim()) && el.getBoundingClientRect().width > 0)
  const stretched: string[] = []
  for (const el of holders) {
    const n = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim()) as Text
    const was = n.data
    n.data = Array.from({ length: 6 }, () => was).join(' ')
    const now = read()
    // The words of a line under the count give way: with six times as many, the line's keys are still whole and in the row.
    const gives = !el.closest('button') && !!el.closest('.thread-sweep > p')
    const pushed = gives ? faultsNow() : []
    n.data = was
    if (now !== rest) stretched.push(`${name(el)} ("${was.trim()}"): ${rest} became ${now}`)
    for (const f of pushed) stretched.push(`${name(el)} ("${was.trim()}") with six times its words: ${f}`)
  }
  // A font wider than this host's: every letter of the row a little wider, with the widest words. The
  // row is as tall, the keys stand where they stood, and nothing he presses is cut, out of the row or over another key.
  const sameLineNow = () => { const t = row.querySelector('.thread-sweep-top'), k = row.querySelector('.thread-list-bar-keys'); if (!t || !k) return null; const x = t.getBoundingClientRect(), y = k.getBoundingClientRect(); return Math.abs((x.top + x.bottom) / 2 - (y.top + y.bottom) / 2) < Math.max(x.height, y.height) / 2 }
  const besideWas = sameLineNow()
  for (const wider of ['0.5px', '1px', '1.5px']) {
    widest(true)
    row.style.letterSpacing = wider
    const now = read()
    if (now !== rest) stretched.push(`letters ${wider} wider: ${rest} became ${now}`)
    if (sameLineNow() !== besideWas) stretched.push(`letters ${wider} wider: the keys beside the count ${besideWas} became ${sameLineNow()}`)
    for (const f of faultsNow()) stretched.push(`letters ${wider} wider: ${f}`)
    row.style.letterSpacing = ''
    runs(false)
    for (const back of undo.splice(0).reverse()) back()
  }
  return { heights, faults, stretched, parts: holders.length, organize: [...organizeAt], sum99, decisionsCut, keysBeside, decisionsBeside, olderBeside, keysNeed, olderNeed, drawn, noteWas, sums }
}, [RAIL, phone] as const)

/** The decisions key taken out of the row for a picture of a row with none, and put back where it stood (the page draws nothing meanwhile: the list is at rest). */
const decisionsKey = (page: Page, on: boolean) => page.evaluate(([rail, on]) => {
  const w = window as unknown as { __barOpen?: { el: HTMLElement; into: HTMLElement; before: Node | null } }
  if (!on) { const el = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-sweep-open"]`)!; w.__barOpen = { el, into: el.parentElement!, before: el.nextSibling }; el.remove(); return }
  if (w.__barOpen) { w.__barOpen.into.insertBefore(w.__barOpen.el, w.__barOpen.before); w.__barOpen = undefined }
}, [RAIL, on] as const)

/** A picture of the row and the top of the first card under it. */
async function shot(page: Page, l: Layout, state: string): Promise<void> {
  if (!SHOTS || !l.shot) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(0, 0)
  await frames(page, 8)
  const r = (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x - 8)
  console.log(`[thread-list-bar-one-height] picture ${AB ? 'before' : 'one'}-${l.shot}-${state}: the row is ${r.height} px tall, ${r.width} px wide`)
  await page.screenshot({ path: `${SHOTS}/${AB ? 'before' : 'one'}-${l.shot}-${state}.png`, clip: { x, y: Math.max(0, r.y - 8), width: Math.min(1280, r.width + 16, vp.width - x), height: Math.min(r.height + 110, vp.height - Math.max(0, r.y - 8)) } })
}

/** A picture of the row with the greyed card `id` brought under it: the card's own Clear all stands beside its Undo. */
async function shotGreyed(page: Page, l: Layout, id: string): Promise<void> {
  if (!SHOTS || !l.shot) return
  const card = page.locator(cardSel(id))
  await expect(card.getByTestId('thread-ack-stay-clear'), 'the greyed card offers its own Clear all').toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('thread-ack-stay-undo'), 'beside its Undo').toBeVisible()
  await page.evaluate(([rail, sel]) => {
    const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
    const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
    body.scrollTop += Math.round(document.querySelector<HTMLElement>(sel)!.getBoundingClientRect().top - row.getBoundingClientRect().bottom - 8)
  }, [RAIL, cardSel(id)] as const)
  await page.mouse.move(0, 0)
  await frames(page, 8)
  const r = (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).boundingBox())!
  const c = (await card.boundingBox())!
  // The picture ends under the card's Clear all, which is in the window.
  const k = (await card.getByTestId('thread-ack-stay-clear').boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x - 8), y = Math.max(0, r.y - 8)
  expect(k.y + k.height, 'the greyed card\'s Clear all is inside the window for its picture').toBeLessThanOrEqual(vp.height)
  console.log(`[thread-list-bar-one-height] picture one-${l.shot}-greyed: the row is ${r.height} px tall, ${r.width} px wide; the greyed card ${c.height} px tall`)
  await page.screenshot({ path: `${SHOTS}/one-${l.shot}-greyed.png`, clip: { x, y, width: Math.min(1280, r.width + 16, vp.width - x), height: Math.min(Math.max(c.y + Math.min(c.height, 480), k.y + k.height) + 8 - y, vp.height - y) } })
  await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
  await frames(page, 6)
}

/** The list of `project` at this layout, at its top, its row as wide as the layout says. */
async function openAt(page: Page, l: Layout, project: string, first: string, sweepOff = false): Promise<Awaited<ReturnType<typeof rowAt>>> {
  // A phone layout is opened wide (the side bar leads to the node), then narrowed.
  const off = [...(l.noKeys ? ['threads_cards_tree', 'threads_organize'] : l.noTree ? ['threads_cards_tree'] : []), ...(sweepOff ? [SWEEP_ID] : [])]
  await preparePage(page, { ...(l.phone ? DESK : l.view), theme: 'light' }, ON.filter((f) => !off.includes(f)), off)
  // The side pane in a window this narrow: the Org page's own list drawn narrow (240 px), the node's rail set near the width wanted.
  if (l.side) await page.addInitScript(([list, rail]) => { try { localStorage.setItem('open-walnut-org-list-w', list!); localStorage.setItem('open-walnut-org-rail-w-vp', rail!) } catch { /* storage blocked */ } }, [String((240 / l.view.width) * 100), String(((l.side + 24) / l.view.width) * 100)])
  const rail = await openLead(page, project, first)
  if (!sweepOff) {
    await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
    await expect(page.locator(`${RAIL} .thread-sweep-top`)).toBeVisible()
  }
  if (!l.noKeys) await expect(page.locator(`${RAIL} [data-testid="thread-organize-key"]`)).toBeVisible({ timeout: 30_000 })
  if (l.phone) await page.setViewportSize(l.view)
  await expect.poll(async () => (await rowAt(page)).phone, { timeout: 10_000, message: 'drawn in a phone layout' }).toBe(!!l.phone)
  if (l.side) {
    await expect(rail, 'the rail stands beside the chat').toHaveAttribute('data-placement', 'side')
    // The rail's own width, set so its row is the width read on his data.
    const at = await rowAt(page)
    if (at.box !== l.side) await rail.evaluate((el, by) => { el.style.flex = 'none'; el.style.width = `${el.getBoundingClientRect().width + by}px` }, l.side - at.box)
    expect((await rowAt(page)).box, 'the side pane\'s row (px)').toBe(l.side)
  }
  if (l.force) await forceRow(page, l.force)
  await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
  await frames(page, 6)
  // The keyboard's focus out of the list: the sweep's note is about the card that has it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return rowAt(page)
}

function holds(l: Layout, at: { inner: number }, w: Walk, what: string): void {
  const tall = [...new Set(Object.values(w.heights))]
  const faults = w.faults
  console.log(`[thread-list-bar-one-height] ${l.name}, ${what}: row ${at.inner} px inside; ${Object.keys(w.heights).length} wordings, height / first card ${JSON.stringify(tall)}; ${w.parts} parts stretched; one line of keys needs ${w.keysNeed} px, of the older line ${w.olderNeed} px; keys beside ${w.keysBeside}, older key beside ${w.olderBeside}; Organize ${JSON.stringify(w.organize)}; faults ${faults.length}; the decisions key cut with the widest words ${w.decisionsCut}; the threshold's sum: ${w.sum99}; ${w.sums}`)
  // The walk read the parts it names: a part that was not drawn would be a wording never walked.
  const parts = ['decisions', 'note', 'older words', 'older key', ...(l.noKeys ? [] : ['organize']), ...(l.noKeys || l.noTree ? [] : ['list / tree'])]
  check(w.drawn, `${l.name}, ${what}: every part the walk rewrites is drawn`).toEqual(expect.arrayContaining(parts))
  check(w.drawn.includes('count') || w.drawn.includes('said'), 'the count key, or the words in its place, is drawn').toBe(true)
  check(w.noteWas, 'the page\'s own note is empty while the walk writes its own').toBe('')
  // Between the keys' threshold and the one line's, the decisions key is a line of its own: the row
  // has that line or not (which lines it has), so two heights, each the same for every wording.
  const stacked = at.inner >= KEYS_BESIDE && at.inner < ONE_LINE
  const by = (has: boolean) => [...new Set(Object.entries(w.heights).filter(([wording]) => wording.includes('| no decisions key |') !== has).map(([, h]) => h))]
  if (stacked && !AB) {
    check(by(false), `${l.name}, ${what}: one height and one place of the first card for every wording with no decisions key`).toHaveLength(1)
    check(by(true), `${l.name}, ${what}: one height and one place of the first card for every wording with a decisions key`).toHaveLength(1)
    check(by(true)[0], `${l.name}, ${what}: the decisions key's line makes the row taller`).not.toBe(by(false)[0])
  } else check(tall, `${l.name}, ${what}: one height and one place of the first card for every wording`).toHaveLength(1)
  if (!AB && w.decisionsBeside !== null) check(w.decisionsBeside, `${l.name}, ${what}: the decisions key stands in the count's line except between ${KEYS_BESIDE} and ${ONE_LINE} px, where it is a line of its own`).toBe(!stacked)
  check(w.stretched, `${l.name}, ${what}: no part of the row changes its height with its words`).toEqual([])
  check(w.parts, 'parts that hold words were stretched').toBeGreaterThanOrEqual(parts.length - 1)
  check(faults, `${l.name}, ${what}: nothing he can press is cut, runs out of the row or meets another key`).toEqual([])
  if (!l.noKeys) check(w.organize, `${l.name}, ${what}: Organize is as wide at rest as while it runs, and List / Tree stays where it is`).toHaveLength(1)
  if (AB) return
  if (!l.noKeys) check(w.keysBeside, `${l.name}, ${what}: the keys stand on the count's line exactly from ${KEYS_BESIDE} px`).toBe(at.inner >= KEYS_BESIDE)
  check(w.olderBeside, `${l.name}, ${what}: the older cards' key stands beside its words exactly from ${OLDER_BESIDE} px`).toBe(at.inner >= OLDER_BESIDE)
}

test('the thresholds are written once', () => {
  test.skip(AB, 'a build without the rule has none')
  expect(KEYS_BESIDE, 'the keys\' threshold (thread-list-bar.css)').toBeGreaterThan(0)
  expect(OLDER_BESIDE, 'the older line\'s threshold (thread-list-bar.css)').toBeGreaterThan(0)
  expect(LAYOUTS.length, 'a card to acknowledge for every walk').toBeLessThan(PLAIN.length)
})

for (const l of LAYOUTS) {
  test(`one height for every wording: ${l.name}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    const at = await openAt(page, l, COUNTS, PLAIN[0]!)
    // The row holds the count's line and the list's keys: no Clear all, greyed cards or not, and no line kept for one.
    const clear = page.locator(`${RAIL} [data-testid="thread-list-clear"]`)
    await expect(clear).toHaveCount(0)
    await expect(page.locator(`${RAIL} [data-testid="thread-list-bar-keys"]`), 'the keys\' line is there only with a key in it').toHaveCount(l.noKeys ? 0 : 1)
    const before = await walk(page, !!l.phone)
    holds(l, at, before, 'nothing greyed')
    // The pictures: the count alone, with the decisions key (the row as the page drew it), and with the widest words (the cut case).
    await decisionsKey(page, false)
    await shot(page, l, 'count')
    await decisionsKey(page, true)
    await shot(page, l, 'count-decisions')
    if (SHOTS && l.shot) {
      const words = (count: string | null, decisions: string | null) => page.evaluate(([rail, count, decisions]) => {
        const w = window as unknown as { __barWords?: Array<[Text, string]> }
        const text = (id: string) => { const el = document.querySelector(`${rail} [data-testid="${id}"]`); const t = el && document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(); return t as Text | null }
        if (count === null) { for (const [t, was] of w.__barWords ?? []) t.data = was; w.__barWords = []; return }
        w.__barWords = []
        for (const [id, say] of [['thread-sweep-key', count], ['thread-sweep-decisions', decisions!]] as const) { const t = text(id); if (t) { w.__barWords.push([t, t.data]); t.data = say } }
      }, [RAIL, count, decisions] as const)
      await words('999 to acknowledge', '99 decisions open')
      await shot(page, l, 'cut')
      await words(null, null)
    }
    // His Acknowledge greys a card: the row is as it was, and still holds no Clear all (that key is the greyed card's own).
    const greyedId = PLAIN[nextPlain++]!
    await acknowledge(page, greyedId)
    await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
    await frames(page, 6)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await expect(clear).toHaveCount(0)
    const after = await walk(page, !!l.phone)
    holds(l, at, after, 'a card greyed')
    check([...new Set(Object.values(after.heights))], `${l.name}: a card greys and the row and the first card stay`).toEqual([...new Set(Object.values(before.heights))])
    if (l.shot === '442' && !AB) await shotGreyed(page, l, greyedId)
    // The decisions key may be cut in a line too narrow for it; its name is its whole words at every width.
    await expect(page.locator(`${RAIL} [data-testid="thread-sweep-decisions"]`)).toHaveAccessibleName(/^\d+ decisions? open$/)
    expect(errors).toEqual([])
  })
}

SEEN_LAYOUTS.forEach((l, i) => {
  test(`one height for every wording, nothing unseen: ${l.name}`, async ({ page }) => {
    const ids = seenIds(i + 1)
    const at = await openAt(page, l, seenProject(i), ids.plain)
    // His Acknowledge of the one result: nothing is unseen, and the words take the count key's place.
    await acknowledge(page, ids.plain)
    await expect(page.locator(`${RAIL} [data-testid="thread-sweep-said"]`), 'the words stand in the count key\'s place').toBeVisible({ timeout: 30_000 })
    await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
    await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
    await frames(page, 6)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const w = await walk(page, !!l.phone)
    holds(l, at, w, 'the words in the count\'s place')
  })
})

const NARROWEST = LAYOUTS.find((l) => l.narrowest)

/** The row as it is drawn now: one height for every wording, no part that changes it with its words, nothing he can press cut or out of the row. */
function lineHolds(w: Walk, what: string): void {
  const tall = [...new Set(Object.values(w.heights))]
  console.log(`[thread-list-bar-one-height] the narrowest rail, ${what}: height / first card ${JSON.stringify(tall)}; ${w.parts} parts stretched; Organize ${JSON.stringify(w.organize)}; faults ${w.faults.length}`)
  check(tall, `${what}: one height and one place of the first card for every wording`).toHaveLength(1)
  check(w.stretched, `${what}: no part of the row changes its height, or pushes a key out, with its words`).toEqual([])
  check(w.faults, `${what}: nothing he can press is cut, runs out of the row or meets another key`).toEqual([])
  check(w.organize, `${what}: Organize is as wide at rest as while it runs`).toHaveLength(1)
}

/** The list at its top, still, the keyboard's focus out of it: as every walk reads it. */
async function atRest(page: Page): Promise<void> {
  await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
  await frames(page, 6)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test('every other line of the row is one line whatever it says: the narrowest rail', async ({ page }) => {
  test.skip(AB || !NARROWEST, 'the lines are read in a build with the rule')
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openAt(page, NARROWEST!, LINES, linesIds.plain)
  const rail = page.locator(RAIL)
  const UNDO = '**/api/v1/org/threads-sweep/undo'
  // The batch with its Undo: he acknowledges this view's older cards.
  await rail.getByTestId('thread-sweep-older-ack').click()
  await page.locator('[data-testid="thread-sweep-scope"] [data-scope="node"]').click()
  await expect(rail.getByTestId('thread-sweep-older-done')).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('thread-sweep-undo')).toBeVisible()
  await atRest(page)
  lineHolds(await walk(page, false), 'the batch with its Undo')
  // Its number: one card and 999 are one height, and the Undo is whole and in the row with both.
  const numbers = await rail.getByTestId('thread-sweep-older-done-words').evaluate((el) => {
    const row = el.closest<HTMLElement>('[data-testid="thread-list-bar"]')!, undo = row.querySelector<HTMLElement>('[data-testid="thread-sweep-undo"]')!
    // The words are several text nodes: the first holds the whole wording, the others nothing, then all are put back.
    const texts = Array.from(el.childNodes).filter((n): n is Text => n.nodeType === Node.TEXT_NODE)
    const were = texts.map((t) => t.data)
    const out = ['Acknowledged 1 older card', 'Acknowledged 999 older cards'].map((w) => { texts.forEach((t, i) => { t.data = i === 0 ? w : '' }); const r = row.getBoundingClientRect(), u = undo.getBoundingClientRect(); return { tall: r.height, undoIn: u.left >= r.left - 0.5 && u.right <= r.right + 0.5, undoWide: Math.round(u.width) } })
    texts.forEach((t, i) => { t.data = were[i]! })
    return out
  })
  expect(new Set(numbers.map((n) => n.tall)).size, `the row with 1 and with 999 cards acknowledged: ${JSON.stringify(numbers)}`).toBe(1)
  expect(new Set(numbers.map((n) => n.undoWide)).size, 'the Undo keeps its size').toBe(1)
  expect(numbers.every((n) => n.undoIn), 'the Undo is in the row').toBe(true)
  // Why its Undo failed: the server refuses it once.
  const refuse = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The garden gate is shut' }) })
  await page.route(UNDO, refuse)
  await rail.getByTestId('thread-sweep-undo').click()
  await expect(rail.getByTestId('thread-sweep-failure')).toBeVisible({ timeout: 30_000 })
  await page.unroute(UNDO, refuse)
  await atRest(page)
  lineHolds(await walk(page, false), 'why the Undo failed')
  // What an Undo could not bring back: the server's answer says one card stays closed.
  const partly = async (route: Route) => { const res = await route.fetch(); await route.fulfill({ response: res, json: { ...((await res.json()) as object), cards: 1, gone: 1 } }) }
  await page.route(UNDO, partly)
  await rail.getByTestId('thread-sweep-undo').click()
  await expect(rail.getByTestId('thread-sweep-undone')).toBeVisible({ timeout: 30_000 })
  await page.unroute(UNDO, partly)
  await expect(rail.getByTestId('thread-sweep-older')).toBeVisible({ timeout: 30_000 })
  await atRest(page)
  lineHolds(await walk(page, false), 'what an Undo could not bring back')
  // An Acknowledge the server refused (the sweep draws it only for a press it made on a card and
  // left), and a line nobody has written yet: both put into the row with the page's own parts, the
  // first where the page draws it. Neither has a rule of its own to be one line.
  await rail.getByTestId('thread-sweep').evaluate((sweep) => {
    const key = (words: string) => Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm', textContent: words })
    const words = (cls: string, text: string) => Object.assign(document.createElement('span'), { className: cls, textContent: text })
    const close = sweep.querySelector('.wn-notice-close')?.cloneNode(true)
    const refused = Object.assign(document.createElement('p'), { className: 'thread-sweep-refused' })
    refused.setAttribute('data-drawn-by-test', '')
    refused.append(words('org-thread-error thread-sweep-words thread-sweep-refused-words', 'Could not acknowledge: Seed tray'), key('Back to that card'), ...(close ? [close] : []))
    const fresh = document.createElement('p')
    fresh.setAttribute('data-drawn-by-test', '')
    fresh.append(words('thread-sweep-words', 'A line nobody has written a rule for'), key('Its key'))
    sweep.querySelector('.thread-sweep-top')!.after(refused)
    sweep.append(fresh)
  })
  await atRest(page)
  lineHolds(await walk(page, false), 'an Acknowledge refused, and a line with no rule of its own')
  await page.evaluate(() => { for (const el of document.querySelectorAll('[data-drawn-by-test]')) el.remove() })
  expect(errors).toEqual([])
})

test('the keys never run out of the row with the sweep off: the narrowest rail', async ({ page }) => {
  test.skip(AB || !NARROWEST, 'the keys are read in a build with the rule')
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openAt(page, NARROWEST!, KEYS, keysIds.plain, true)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep"]`)).toHaveCount(0)
  const clear = page.locator(`${RAIL} [data-testid="thread-list-clear"]`)
  // List / Tree and Organize on the row's one line.
  lineHolds(await walk(page, false), 'the sweep off')
  // A card greyed: the row is the same one line, with no Clear all in it.
  await acknowledge(page, keysIds.plain)
  await atRest(page)
  await expect(clear).toHaveCount(0)
  lineHolds(await walk(page, false), 'the sweep off, a card greyed')
  expect(errors).toEqual([])
})
