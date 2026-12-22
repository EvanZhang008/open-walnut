/**
 * The Threads list's bar row (ThreadListBar.tsx, ThreadSweepBar.tsx, thread-list-bar.css): its height
 * depends only on its WIDTH and on which LINES it has, never on the words in a line. The guard of the
 * class: 2026-12-21, on real data, an Acknowledge took the count from 11 to 10 and brought a
 * "1 decision open" key; it wrapped under the count, the row kept at the list's top grew from 72 to
 * 95 px and the card under the pointer went down with it.
 *
 * At every row width the list is drawn in (the Org page's side pane in a 1256 window and at its
 * narrowest, the wide pane above the chat, each threshold of thread-list-bar.css and one pixel under
 * it, on a desktop and in a phone layout, and a phone at 390 and at 359) the row is driven through
 * every wording it can have: the count "1 new" and "999 to acknowledge" (or, with nothing unseen,
 * "All seen" and "All recent seen, 999 older", the widest thing the count's line holds), no decisions
 * key, "1 decision open" and "99 decisions open", no note and a long one, Organize at rest and
 * running, the older cards' line at its shortest and its longest, and Clear all absent, there with 1
 * and there with 999. Then every part of the row that holds words is drawn with six times its words,
 * one part at a time: a new thing in these lines that can wrap fails here with no line added to this
 * file.
 *
 * What is walked: the lines that stand while he reads (the count's line, the keys, the older cards'
 * line). The lines that say what a press of his own on the row did (an Acknowledge refused, the batch
 * with its Undo, what an Undo could not bring back, why a press failed) come and go with that press
 * and are not drawn here; the last two wrap, so that he reads them whole.
 *
 *  1. the row is as tall, and the first card as far down, for every wording at one width;
 *  2. nothing he can press is cut or stands over another key; on a phone no two of their targets, each
 *     grown to 44 x 44 px about its middle, meet (the two segments of List / Tree are one control,
 *     drawn touching: that pair is not read);
 *  3. the keys stand at the right of the count's line exactly from the keys' threshold up, and the
 *     older cards' key beside its words exactly from its own; at each threshold the widest words fit,
 *     with no more to spare than a wider font may take (a threshold moved away from its sum fails).
 *
 * The parts are the ones the page drew (a real Acknowledge brings Clear all); only their words are
 * rewritten in place, since the row is laid out by its style sheet alone. Made-up garden threads.
 * BAR_ROW_SHOTS=<dir> writes pictures of the row; BAR_ROW_AB=1 reads a build without the rule (its
 * checks do not stop the walk).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { acknowledge } from './thread-clear-all-top-helpers'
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
const PLAIN = Array.from({ length: 16 }, (_, i) => `th-00000000c7${(i + 1).toString(16).padStart(2, '0')}`)
const NEED = ['th-00000000c7f1', 'th-00000000c7f2']
const OLD = ['th-00000000c781', 'th-00000000c782']
/** A list with one result unread: his Acknowledge leaves nothing unseen, and the words stand in the count key's place beside Clear all. One list per walk. */
const seenIds = (i: number) => ({ plain: `th-00000000c${i}a1`, need: `th-00000000c${i}f1`, old: [`th-00000000c${i}81`, `th-00000000c${i}82`] })

/**
 * The row's thresholds, read where they are written once (thread-list-bar.css): the width from which
 * the keys stand beside the count, and the one from which the older cards' key stands beside its words.
 */
const SHEET = fs.readFileSync('web/src/styles/thread-list-bar.css', 'utf8')
const thresholdOf = (part: string): number => {
  const found = [...SHEET.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{\n([\s\S]*?)\n\}/g)].filter((r) => r[2]!.includes(part))
  return found.length === 1 ? Number(found[0]![1]) : NaN
}
const KEYS_BESIDE = thresholdOf('.thread-list-bar-keys')
const OLDER_BESIDE = thresholdOf('.thread-sweep-older-words')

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
  /** No key but Clear all (threads_cards_tree and threads_organize off): before it comes, the keys' line holds nothing. */
  noKeys?: boolean
  /**
   * The narrowest pane there is (a 300 px rail): the keys' line at its very widest, Clear all with
   * three digits or Organize while it runs, is wider than the row there (the keys keep their words at
   * every width), so those two wordings are read for the row's height only.
   */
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
    { name: 'one pixel under the keys\' threshold', view: DESK, force: KEYS_BESIDE - 1 },
    { name: 'at the older line\'s threshold', view: DESK, force: OLDER_BESIDE },
    { name: 'one pixel under the older line\'s threshold', view: DESK, force: OLDER_BESIDE - 1 },
    { name: 'a phone layout at the keys\' threshold', view: { width: 760, height: 900 }, force: KEYS_BESIDE, phone: true },
    { name: 'a phone layout one pixel under the keys\' threshold', view: { width: 760, height: 900 }, force: KEYS_BESIDE - 1, phone: true },
    { name: 'the side pane at its narrowest, a 300 px rail', view: DESK, side: 276, narrowest: true },
    { name: 'a phone at 390 with no List / Tree', view: { width: 390, height: 844 }, phone: true, noTree: true },
    { name: 'a phone at 390 with no key but Clear all', view: { width: 390, height: 844 }, phone: true, noKeys: true },
  ]),
  { name: 'a phone at 390', view: { width: 390, height: 844 }, phone: true, shot: '390' },
  { name: 'a phone at 359', view: { width: 359, height: 780 }, phone: true, shot: '359' },
]

/** The widths the words in the count's place are walked at: the side pane (and at its narrowest), the keys' threshold with a phone's keys (the widest line there is), a phone at 390 and at 359. */
const SEEN_LAYOUTS = LAYOUTS.filter((l) => l.shot === '442' || l.shot === '390' || l.shot === '359' || l.narrowest || (l.phone && l.force === KEYS_BESIDE))
const seenProject = (i: number) => `Garden all seen ${i + 1} ${STAMP}`

const made: string[] = []
const lead = { counts: '', seen: [] as string[] }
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
  for (let i = 0; i < SEEN_LAYOUTS.length; i++) {
    const ids = seenIds(i + 1)
    lead.seen.push(await seed(seenProject(i), [
      { ...cardBase(STAMP, ids.plain, 'Seed tray', 'answered', 10), messages: [m(`tm-${ids.plain.slice(3)}`, 13, 'Is the tray sown?', { text: 'Yes: the seed tray is sown, labelled and under glass on the south bench.', minAgo: 10 })] },
      need(ids.need, 0), ...ids.old.map((id, k) => cardBefore(STAMP, id, `Old path ${k + 1}`)),
    ]))
  }
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const t of [lead.counts, ...lead.seen]) if (home && t) fs.rmSync(`${home}/org/threads/${t}.json`, { force: true })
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
  /** With the widest words: the keys on the count's line, the older cards' key on its words' line, and what one line of each needs (px). */
  keysBeside: boolean | null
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
 * alone, so each rewrite is read at once), and every word put back. `clears`: Clear all is in the row.
 */
const walk = (page: Page, clears: boolean, phone: boolean) => page.evaluate(([rail, clears, phone]) => {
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
  const note = part('thread-sweep-note'), clear = part('thread-list-clear'), organize = part('thread-organize-key')
  const olderWords = part('thread-sweep-older-words'), olderKey = part('thread-sweep-older-ack')
  const COUNT = count ? ['1 new', '999 to acknowledge'] : ['All seen', 'All recent seen · 999 older']
  const DECISIONS = [null, '1 decision open', '99 decisions open']
  const NOTE = ['', 'Read to the end of this long card first, then press Enter to acknowledge it and go on to the next one']
  const CLEAR = clears ? ['Clear all (1)', 'Clear all (999)'] : [null]
  const OLDER: Array<[string, string]> = [['1 older card not marked', 'Acknowledge all before May 1'], ['999 older cards not marked', 'Acknowledge all before Mar 30, 2026']]
  const heights: Record<string, string> = {}
  const faults: string[] = []
  const spin = document.createElement('span')
  spin.className = 'wn-spinner wn-spinner-sm'
  // The long note is this walk's own text in the page's (empty) live region: nothing the page drew is written over.
  const noteWas = note?.textContent ?? ''
  const noted = document.createTextNode('')
  note?.append(noted)
  const drawn = Object.entries({ count, said, decisions, note, clear, organize, 'older words': olderWords, 'older key': olderKey, 'list / tree': part('org-threads-view-list') }).filter(([, el]) => !!el).map(([n]) => n)
  const widest = (busy: boolean) => {
    say(count ?? said, COUNT[1]!)
    if (open) open.style.display = ''
    say(decisions, DECISIONS[2]!)
    say(clear, CLEAR[CLEAR.length - 1] ?? '')
    say(olderWords, OLDER[1]![0]); say(olderKey, OLDER[1]![1])
    if (busy && organize) { organize.prepend(spin); say(organize, 'Organizing') }
  }
  for (const c of COUNT) for (const d of DECISIONS) for (const n of NOTE) for (const k of CLEAR) for (const o of OLDER) for (const busy of [false, true]) {
    say(count ?? said, c)
    if (open) open.style.display = d ? '' : 'none'
    if (d) say(decisions, d)
    noted.data = n
    if (k) say(clear, k)
    say(olderWords, o[0]); say(olderKey, o[1])
    if (organize) { if (busy) { organize.prepend(spin); say(organize, 'Organizing') } else { spin.remove(); say(organize, 'Organize') } }
    const wording = [c, d ?? 'no decisions key', n ? 'a long note' : 'no note', k ?? 'no Clear all', o[0], busy ? 'Organize running' : 'Organize'].join(' | ')
    heights[wording] = read()
    for (const f of faultsNow()) faults.push(`${wording}: ${f}`)
  }
  // The widest words: where the keys and the older cards' key stand, and what one line of each needs.
  noted.data = ''
  widest(true)
  const top = row.querySelector<HTMLElement>('.thread-sweep-top'), keys = row.querySelector<HTMLElement>('.thread-list-bar-keys'), older = part('thread-sweep-older')
  const sameLine = (a: Element, b: Element) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return Math.abs((x.top + x.bottom) / 2 - (y.top + y.bottom) / 2) < Math.max(x.height, y.height) / 2 }
  const w = (el: Element | null) => el?.getBoundingClientRect().width ?? 0
  const keysBeside = top && keys ? sameLine(top, keys) : null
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
  spin.remove()
  noted.remove()
  for (const back of undo.splice(0).reverse()) back()
  if (open) open.style.display = ''
  // Every part that holds words, one at a time, with six times its words.
  const rest = read()
  const holders = Array.from(row.querySelectorAll<HTMLElement>('*')).filter((el) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim()) && el.getBoundingClientRect().width > 0)
  const stretched: string[] = []
  for (const el of holders) {
    const n = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim()) as Text
    const was = n.data
    n.data = Array.from({ length: 6 }, () => was).join(' ')
    const now = read()
    n.data = was
    if (now !== rest) stretched.push(`${name(el)} ("${was.trim()}"): ${rest} became ${now}`)
  }
  return { heights, faults, stretched, parts: holders.length, keysBeside, olderBeside, keysNeed, olderNeed, drawn, noteWas, sums }
}, [RAIL, clears, phone] as const)

/** A picture of the row and the top of the first card under it. */
async function shot(page: Page, l: Layout, state: string): Promise<void> {
  if (!SHOTS || !l.shot) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.mouse.move(0, 0)
  await frames(page, 8)
  const r = (await page.locator(`${RAIL} [data-testid="thread-list-bar"]`).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x - 8)
  await page.screenshot({ path: `${SHOTS}/${AB ? 'before' : 'after'}-${l.shot}-${state}.png`, clip: { x, y: Math.max(0, r.y - 8), width: Math.min(1280, r.width + 16, vp.width - x), height: Math.min(r.height + 110, vp.height - Math.max(0, r.y - 8)) } })
}

/** The list of `project` at this layout, at its top, its row as wide as the layout says. */
async function openAt(page: Page, l: Layout, project: string, first: string): Promise<Awaited<ReturnType<typeof rowAt>>> {
  // A phone layout is opened wide (the side bar leads to the node), then narrowed.
  const off = l.noKeys ? ['threads_cards_tree', 'threads_organize'] : l.noTree ? ['threads_cards_tree'] : []
  await preparePage(page, { ...(l.phone ? DESK : l.view), theme: 'light' }, ON.filter((f) => !off.includes(f)), off)
  // The side pane in a window this narrow: the Org page's own list drawn narrow (240 px), the node's rail set near the width wanted.
  if (l.side) await page.addInitScript(([list, rail]) => { try { localStorage.setItem('open-walnut-org-list-w', list!); localStorage.setItem('open-walnut-org-rail-w-vp', rail!) } catch { /* storage blocked */ } }, [String((240 / l.view.width) * 100), String(((l.side + 24) / l.view.width) * 100)])
  const rail = await openLead(page, project, first)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${RAIL} .thread-sweep-top`)).toBeVisible()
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

function holds(l: Layout, at: { inner: number }, w: Walk, what: string, clears: boolean): void {
  const tall = [...new Set(Object.values(w.heights))]
  // In the narrowest pane the keys' line at its very widest is read for the row's height only (Layout.narrowest).
  const faults = l.narrowest ? w.faults.filter((f) => !/Clear all \(999\)|Organize running/.test(f)) : w.faults
  console.log(`[thread-list-bar-one-height] ${l.name}, ${what}: row ${at.inner} px inside; ${Object.keys(w.heights).length} wordings, height / first card ${JSON.stringify(tall)}; ${w.parts} parts stretched; one line of keys needs ${w.keysNeed} px, of the older line ${w.olderNeed} px; keys beside ${w.keysBeside}, older key beside ${w.olderBeside}; faults ${faults.length}${l.narrowest ? ` (and ${w.faults.length - faults.length} at the keys' very widest)` : ''}; ${w.sums}`)
  // The walk read the parts it names: a part that was not drawn would be a wording never walked.
  const parts = ['decisions', 'note', 'older words', 'older key', ...(clears ? ['clear'] : []), ...(l.noKeys ? [] : ['organize']), ...(l.noKeys || l.noTree ? [] : ['list / tree'])]
  check(w.drawn, `${l.name}, ${what}: every part the walk rewrites is drawn`).toEqual(expect.arrayContaining(parts))
  check(w.drawn.includes('count') || w.drawn.includes('said'), 'the count key, or the words in its place, is drawn').toBe(true)
  check(w.noteWas, 'the page\'s own note is empty while the walk writes its own').toBe('')
  check(tall, `${l.name}, ${what}: one height and one place of the first card for every wording`).toHaveLength(1)
  check(w.stretched, `${l.name}, ${what}: no part of the row changes its height with its words`).toEqual([])
  check(w.parts, 'parts that hold words were stretched').toBeGreaterThanOrEqual(parts.length - 1)
  check(faults, `${l.name}, ${what}: nothing he can press is cut or meets another key`).toEqual([])
  if (AB) return
  check(w.keysBeside, `${l.name}, ${what}: the keys stand on the count's line exactly from ${KEYS_BESIDE} px`).toBe(at.inner >= KEYS_BESIDE)
  check(w.olderBeside, `${l.name}, ${what}: the older cards' key stands beside its words exactly from ${OLDER_BESIDE} px`).toBe(at.inner >= OLDER_BESIDE)
}

/** How much a threshold may keep to spare over what its line needs (px): room for a system font a little wider than this host's, and no more, so a threshold cannot drift from its sum. */
const SPARE = { keys: 48, older: 24 }

test('the thresholds are written once, each from the widest words its line can hold', () => {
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
    // Nothing greyed yet: no Clear all, and under the count the keys' line is there for it (with nothing in it where it is the only key).
    await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
    await expect(page.locator(`${RAIL} [data-testid="thread-list-bar-keys"]`), 'the keys\' line is there before Clear all').toHaveCount(1)
    if (l.noKeys) await expect(page.locator(`${RAIL} [data-testid="thread-list-bar-keys"] > *`)).toHaveCount(0)
    const before = await walk(page, false, !!l.phone)
    holds(l, at, before, 'no Clear all', false)
    // The pictures: the count alone, then with the decisions key (the row as the page drew it).
    const open = page.locator(`${RAIL} [data-testid="thread-sweep-open"]`)
    await open.evaluate((el) => { el.style.display = 'none' })
    await shot(page, l, 'count')
    await open.evaluate((el) => { el.style.display = '' })
    await shot(page, l, 'count-decisions')
    // His Acknowledge greys a card: Clear all comes into the row.
    await acknowledge(page, PLAIN[nextPlain++]!)
    await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(1, { timeout: 15_000 })
    await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
    await frames(page, 6)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await shot(page, l, 'count-decisions-clear')
    const after = await walk(page, true, !!l.phone)
    holds(l, at, after, 'with Clear all', true)
    check([...new Set(Object.values(after.heights))], `${l.name}: Clear all comes and the row and the first card stay`).toEqual([...new Set(Object.values(before.heights))])
    // At a threshold the widest words fit their line.
    if (l.force === KEYS_BESIDE) expect(after.keysNeed, 'the count\'s line with its widest words and keys (px) fits the threshold').toBeLessThanOrEqual(KEYS_BESIDE)
    if (l.force === OLDER_BESIDE) {
      expect(after.olderNeed, 'the older cards\' line with its widest words (px) fits the threshold').toBeLessThanOrEqual(OLDER_BESIDE)
      expect(OLDER_BESIDE - after.olderNeed, 'the older line\'s threshold keeps no more to spare than a wider font may take (px)').toBeLessThanOrEqual(SPARE.older)
    }
    expect(errors).toEqual([])
  })
}

SEEN_LAYOUTS.forEach((l, i) => {
  test(`one height for every wording, nothing unseen: ${l.name}`, async ({ page }) => {
    const ids = seenIds(i + 1)
    const at = await openAt(page, l, seenProject(i), ids.plain)
    // His Acknowledge of the one result: nothing is unseen, the words take the count key's place, and Clear all is in the row.
    await acknowledge(page, ids.plain)
    await expect(page.locator(`${RAIL} [data-testid="thread-sweep-said"]`), 'the words stand in the count key\'s place').toBeVisible({ timeout: 30_000 })
    await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(1, { timeout: 15_000 })
    await page.evaluate((rail) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = 0 }, RAIL)
    await frames(page, 6)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const w = await walk(page, true, !!l.phone)
    holds(l, at, w, 'the words in the count\'s place, with Clear all', true)
    // The widest line the row can hold, at the keys' threshold: it fits, with no more to spare than a wider font may take.
    if (l.force === KEYS_BESIDE) {
      expect(w.keysNeed, 'the count\'s line with its widest words and keys (px) fits the threshold').toBeLessThanOrEqual(KEYS_BESIDE)
      expect(KEYS_BESIDE - w.keysNeed, 'the keys\' threshold keeps no more to spare than a wider font may take (px)').toBeLessThanOrEqual(SPARE.keys)
    }
  })
})
