/**
 * The dot at the top edge of a Threads list that keeps still (experiment threads_feed_stable,
 * web/src/components/org/FeedDots.tsx TopDot) is what he sees and presses at its own place, at every
 * width, while a card's name is pinned at the list's top (threads_keys_below, thread-keys-below.css).
 *
 * A tester found it on a phone (390 x 844, 2026-12-23): scrolled to the middle of the list, a new
 * card for him arrived above what he saw, nothing moved, and the dot was drawn UNDER the pinned
 * name: nothing to see, and a tap there opened the name's edit box. So, at a phone's width and a
 * desktop's, with the flags he runs (every flag whose id names threads, less three):
 *
 *  - a card's name is pinned where the dot stands (at the view's top edge, under the list's bar while
 *    the list keeps one there: on the phone the bar scrolls away with the cards, ThreadListBar.tsx);
 *  - the dot is the top element at its middle and inside each of its corners;
 *  - it stands in the list's own margin, and no key of the list, a group's head among them, is ever under it as the list goes by;
 *  - nothing he sees moved more than the tolerance as the card arrived;
 *  - a tap on it brings the new card into view, and the dot goes.
 *
 * Made-up garden threads only (thread-look-helpers.ts). Stills go to LOOK_SHOTS.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { SHOTS, T, cleanLook, note, seedLook, type Look } from './thread-look-helpers'
import { call, nodeThread, sel, type Node } from './threads-hold-changes'
import { settled } from './threads-hold-page'
import { TOP_DOT } from './thread-feed-stable-changes'
import { THREAD_FLAGS, THREAD_OFF as OFF } from './threads-switches'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const TOLERANCE = 2
const BOX = `${RAIL} .org-rail-body:has(.org-threads)`
const FLAGS = [...new Set([...PROD, ...THREAD_FLAGS])]
const SERVER_FLAGS = ['threads_layers', 'task_threads', 'letters_as_threads', 'reply_thread_line', 'threads_modes', 'threads_feed_stable']

let look: Look | undefined
let lead: Node = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | null = null

test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  expect(THREAD_FLAGS).toContain('threads_keys_below')
  look = await seedLook(request, 'Top dot', STAMP)
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: look.lead })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${look!.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  lead = { task: look.lead, sid }
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  if (lead.sid) await request.post(`/api/v1/sessions/${lead.sid}/terminate`, { data: { force: true } })
  await cleanLook(request, look)
})

/** The cards he sees some of, and where each one's top is. */
const shownTops = (page: Page) => page.evaluate((box) => {
  const v = document.querySelector(box)!.getBoundingClientRect()
  return Object.fromEntries(Array.from(document.querySelectorAll<HTMLElement>(`${box} [data-testid="org-thread"]:not([data-copy])`))
    .filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom })
    .map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
}, BOX)

/** The worst move of the cards `ids` over `ms`, read every frame. */
const worstMove = (page: Page, ids: string[], ms: number) => page.evaluate(({ box, ids, ms }) => new Promise<number>((done) => {
  const at = (id: string) => document.querySelector(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)?.getBoundingClientRect().top ?? NaN
  const y0 = ids.map(at)
  let worst = 0
  const end = performance.now() + ms
  const tick = () => { ids.forEach((id, k) => { const d = Math.abs(at(id) - y0[k]!); if (Number.isFinite(d)) worst = Math.max(worst, d) }); if (performance.now() < end) requestAnimationFrame(tick); else done(worst) }
  tick()
}), { box: BOX, ids, ms })

/** What is at the dot's place: whether the dot is the top element at its middle and inside each corner, and what is pinned over the list's top. */
const dotPlace = (page: Page) => page.evaluate(({ box, dot }) => {
  // The dot's own box: the key and the 24 px place it is drawn in.
  const el = document.querySelector<HTMLElement>(`${box} ${dot}`)!.closest<HTMLElement>('.thread-feed-dot')!
  const r = el.getBoundingClientRect(), rect = r
  const list = document.querySelector(`${box} [data-testid="org-threads"]`)!
  const l = list.getBoundingClientRect()
  const view = document.querySelector(box)!.getBoundingClientRect()
  const name = (at: Element | null) => (at ? `${at.tagName.toLowerCase()}.${String((at as HTMLElement).className).split(' ').slice(0, 3).join('.')}` : 'none')
  const points: Array<[string, number, number]> = [['middle', (r.left + r.right) / 2, (r.top + r.bottom) / 2], ['top left', r.left + 3, r.top + 3], ['top right', r.right - 3, r.top + 3], ['bottom left', r.left + 3, r.bottom - 3], ['bottom right', r.right - 3, r.bottom - 3]]
  const under = points.map(([where, x, y]) => { const at = document.elementFromPoint(x, y); return { where, top: name(at), dot: !!at && el.contains(at) } })
  // What stays at the list's top while it scrolls: the list's own bar and the pinned name parts of the card at the top.
  const bar = Array.from(list.children).find((c) => c.hasAttribute('data-thread-list-bar'))?.getBoundingClientRect()
  const pinned = Array.from(document.querySelectorAll<HTMLElement>(`${box} [data-testid="org-thread"]:not([data-copy]) :is(.org-thread-head, .ask-card-question)`))
    .filter((h) => getComputedStyle(h).position === 'sticky')
    .map((h) => ({ card: h.closest<HTMLElement>('[data-testid="org-thread"]')!, r: h.getBoundingClientRect() }))
    // Pinned now, where the dot stands: its card began above the name, and the name's box holds the dot's middle.
    .filter(({ card, r }) => card.getBoundingClientRect().top < r.top - 0.5 && r.top <= (rect.top + rect.bottom) / 2 && r.bottom >= (rect.top + rect.bottom) / 2)
    .map(({ r }) => ({ top: Math.round(r.top), bottom: Math.round(r.bottom) }))
  return {
    dot: { top: Math.round(r.top), bottom: Math.round(r.bottom), x: Math.round((r.left + r.right) / 2) }, under,
    // The list's own margin: from its edge to where its parts begin.
    margin: { from: Math.round(l.left * 10) / 10, to: Math.round((l.left + parseFloat(getComputedStyle(list).paddingLeft)) * 10) / 10 }, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10,
    viewTop: Math.round(view.top), barBottom: bar ? Math.round(bar.bottom) : null, pinned,
  }
}, { box: BOX, dot: TOP_DOT })

/** Every key of the list whose box the dot's shares a pixel with, and what lies over the dot's middle. */
const underDot = (page: Page) => page.evaluate(({ box, dot }) => {
  const el = document.querySelector(box)!, key = el.querySelector(dot), out: string[] = []
  if (!key) return ['no dot']
  const d = key.closest('.thread-feed-dot')!.getBoundingClientRect(), own = document.elementFromPoint((d.left + d.right) / 2, (d.top + d.bottom) / 2)
  if (!own || !key.contains(own)) out.push(`the dot's middle is ${own?.className}`)
  for (const k of el.querySelectorAll<HTMLElement>('button, a[href], input, textarea, [role="button"]')) {
    const r = k.getBoundingClientRect()
    if (k !== key && k.checkVisibility({ visibilityProperty: true }) && Math.min(r.right, d.right) - Math.max(r.left, d.left) > 1 && Math.min(r.bottom, d.bottom) - Math.max(r.top, d.top) > 1) out.push(`over ${k.className} "${(k.textContent ?? '').slice(0, 20)}"`)
  }
  return out
}, { box: BOX, dot: TOP_DOT })

const VIEWS: Array<{ name: string; view: View; phone: boolean }> = [
  { name: 'a phone, 390 x 844', view: { width: 390, height: 844, theme: 'light' }, phone: true },
  { name: 'a desktop, 1440 x 900', view: { width: 1440, height: 900, theme: 'light' }, phone: false },
]

for (const { name, view, phone } of VIEWS) {
  test(`${name}: the top dot is what he sees and presses under the pinned name, nothing moved, its tap goes to the new card`, async ({ page, request }) => {
    // The page's own writes to the list (a card marked seen as it scrolls by): for 8 s after one, a
    // card that enters is taken as moved by him and drawn at once with no dot (api/own-thread-writes.ts OWN_MOVE_MS).
    let wrote = Date.now()
    page.on('request', (r) => { if (r.method() !== 'GET' && /\/threads(?:[-/?]|$)|\/human-inbox\//.test(new URL(r.url()).pathname)) wrote = Date.now() })
    // A phone's width is opened wide (the side bar leads to the node), then narrowed.
    await preparePage(page, phone ? { width: 1256, height: 775, theme: view.theme } : view, FLAGS, OFF)
    await openLead(page, look!.project, T.pond)
    if (phone) {
      await page.setViewportSize({ width: view.width, height: view.height })
      await expect.poll(() => page.evaluate((rail) => !!document.querySelector(rail)?.closest('.app-shell-navigation, .is-phone-layer') && window.matchMedia('(max-width: 768px)').matches, RAIL), { timeout: 10_000, message: 'drawn in a phone layout' }).toBe(true)
    }
    await expect(page.locator(`${BOX} .org-threads.is-feed-stable`)).toHaveCount(1)
    await settled(page, BOX)
    // The middle of the list, a card cut by the top edge: its name is pinned there.
    await page.locator(BOX).evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
    await settled(page, BOX)
    // The last 200 px of that card in his view, its name still pinned, and the next card under it. Since 2026-12-24 each
    // message of a Request has its own Acknowledge, so a card is taller than a phone's list: in the middle he saw one alone.
    await page.locator(BOX).evaluate((el) => {
      const bar = el.querySelector('[data-testid="org-threads"] > [data-thread-list-bar]')?.getBoundingClientRect()
      const edge = Math.max(el.getBoundingClientRect().top, bar?.bottom ?? 0)
      const cut = Array.from(el.querySelectorAll('[data-testid="org-thread"]:not([data-copy])')).map((c) => c.getBoundingClientRect()).find((r) => r.top < edge && r.bottom > edge)!
      el.scrollTop += Math.round(cut.bottom - edge - 200)
    })
    await settled(page, BOX)
    expect(await page.locator(BOX).evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
    await page.mouse.move(5, 5)
    await expect.poll(() => Date.now() - wrote, { timeout: 60_000, intervals: [500], message: 'the page wrote nothing to the list for 8 s' }).toBeGreaterThan(8_500)
    const before = await shownTops(page)
    const shown = Object.keys(before)
    expect(shown.length).toBeGreaterThan(1)

    const moved = worstMove(page, shown, 5_000)
    const fresh = await nodeThread(request, lead, 'needs')
    const dot = page.locator(`${BOX} ${TOP_DOT}`)
    await expect(dot).toHaveCount(1, { timeout: 15_000 })
    expect(await moved, 'no card he sees moved as the new one arrived').toBeLessThanOrEqual(TOLERANCE)
    await expect(dot).toHaveAttribute('data-ids', fresh)
    await framesDrawn(page, 4)

    const at = await dotPlace(page)
    note(`top dot, ${name}`, at)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/top-dot-${view.width}x${view.height}.png` })
    expect(at.pinned.length, 'a card name is pinned where the dot stands').toBe(1)
    expect(at.under.filter((p) => !p.dot), 'the dot is the top element at its middle and inside each corner').toEqual([])
    // At the top edge of what he sees: the view's top, or the bottom of the bar the list keeps there.
    expect(Math.abs(at.dot.top - Math.max(at.viewTop, at.barBottom ?? 0)), 'at the top edge of what he sees').toBeLessThanOrEqual(1.5)
    expect.soft(at.left, 'in the list\'s own margin').toBeGreaterThanOrEqual(at.margin.from - 0.5)
    expect.soft(at.right, 'in the list\'s own margin').toBeLessThanOrEqual(at.margin.to + 0.5)

    // Whatever goes by under it keeps its own press, and it keeps its own.
    const by: string[] = []
    const lookAt = async (top: number) => { await page.locator(BOX).evaluate((el, y) => { el.scrollTop = y }, top); await framesDrawn(page, 3); by.push(...await underDot(page)) }
    const from = await page.locator(BOX).evaluate((el) => el.scrollTop)
    for (let i = 0; i < 16; i++) await lookAt(from + i * 31)
    await lookAt(from)
    expect.soft([...new Set(by)], 'no key under it, and nothing over it').toEqual([])

    // The group that holds the new card folded, the list near its top: the group's head stands at the height of the dot, and its middle unfolds it.
    const group = page.locator(`${BOX} [data-testid="org-thread-group"][data-group="needs"]`), head = group.getByTestId('org-thread-group-head')
    await head.evaluate((el) => (el as HTMLElement).click())
    await expect(group).toHaveAttribute('data-open', 'false')
    await expect(dot).toHaveCount(1)
    await lookAt(0)
    const gap = async () => { const d = (await dot.boundingBox())!, h = (await head.boundingBox())!; return h.y + h.height / 2 - d.y - d.height / 2 }
    await lookAt(await gap())
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/top-dot-folded-${view.width}x${view.height}.png` })
    note(`the folded group's head and the dot, ${name}`, { gap: await gap() })
    expect.soft([...new Set(by)], 'the folded group: no key under it, and nothing over it').toEqual([])
    const h = (await head.boundingBox())!
    await page.mouse.click(h.x + h.width / 2, h.y + h.height / 2)
    await expect(group, 'a press on the middle of the head unfolds it').toHaveAttribute('data-open', 'true')
    await page.locator(BOX).evaluate((el, y) => { el.scrollTop = y }, from)
    await framesDrawn(page, 4)
    await expect(dot).toHaveCount(1)

    // A real press at its middle goes to the new card (no retargeting: what is on top there takes it).
    const now = await dotPlace(page)
    await page.mouse.click(now.dot.x, (now.dot.top + now.dot.bottom) / 2)
    await expect.poll(() => page.locator(sel(BOX, fresh)).evaluate((el, b) => { const r = el.getBoundingClientRect(); const v = document.querySelector(b)!.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom }, BOX), { message: 'the new card is in view' }).toBe(true)
    await expect(dot).toHaveCount(0)
    // The tap opened no field of a card under it (the pinned name's edit box took it before).
    expect(await page.evaluate((box) => { const a = document.activeElement; return !!a && !!document.querySelector(box)?.contains(a) && a.matches('input, textarea, [contenteditable="true"]') }, BOX), 'no field of the list took the tap').toBe(false)
    await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${fresh}`, { close: 'acked' })
  })
}
