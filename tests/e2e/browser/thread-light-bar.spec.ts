/**
 * The bar over a list of lighter cards (experiment threads_light_card; ThreadLightBar.tsx, useLightBar.ts), at 1510 and 390 px,
 * invented garden data:
 *  1. "2 to decide" and "6 to acknowledge" are the answers of the cards that need him (two on one card are two, a long one is
 *     one); the tab keeps its one number of cards; no heading is drawn over those cards, the other groups are one line each;
 *  2. each key goes to the next answer of its kind, right under the bar, and round again; its arrow turns up when that is above;
 *  3. his Acknowledge takes one off the count and moves nothing, and "Clear all, handled only" comes in a room that was there:
 *     it takes the handled card alone, and its Undo stands in the same seat;
 *  4. at 390 the counts are all that stays at the top; By conversation has the same bar with the same numbers.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { asked, cardBase, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'
import { scroller, setScroll } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LIGHT_BAR_OUT ?? 'test-results/thread-light-bar'
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_fold_by_state', 'threads_light_card'])]
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const HEATER = [{ id: 'o-gas', label: 'Gas', detail: 'Warm in an hour', recommended: true }, { id: 'o-electric', label: 'Electric', detail: 'Cheaper to put in' }]
const LONG = ['The plan for the season.', '', ...Array.from({ length: 30 }, (_, i) => `Row ${i + 1}: sown in the second week, thinned once.\n`)].join('\n')
/** One set of cards for each width: what one test reads is not gone for the other. */
const ids = (w: Width) => { const id = (n: number) => `th-${(0xe4a000 + w * 16 + n).toString(16).padStart(12, '0')}`; return { stakes: id(1), row: id(2), two: id(3), heater: id(4), long: id(5), last: id(6), more: id(7), wip: id(8), done: [id(9), id(10)] } }
const lead = {} as Record<Width, string>, project = (w: Width) => `Garden plan ${w} ${STAMP}`
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  const release: RestoreServerFlags = await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true })
  undo.push(release, await holdSweepMoment(request, home))
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.mkdirSync(OUT, { recursive: true })
  for (const w of WIDTHS) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig ${w} ${STAMP}`, project: project(w), source: 'local' })).task.id)
    lead[w] = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(w) })).task.id
    made.push(lead[w])
    const t = ids(w), tm = (id: string, n = 0) => `tm-${id.slice(3, -1)}${n}${id.slice(-1)}`
    const said = (id: string, title: string, min: number, words = `Yes: the ${title.toLowerCase()} is done.`, seen = false) => ({ ...cardBase(STAMP, id, title, 'answered', min), messages: [asked(tm(id), min + 3, `Is the ${title.toLowerCase()} done?`, { text: words, minAgo: min }, seen ? { readAt: new Date(Date.now() - min * 60_000).toISOString() } : {})] })
    const decides = (id: string, title: string, min: number) => ({ ...cardBase(STAMP, id, title, 'needs', min), reply: `${title}: gas or electric?`, replyAt: new Date(Date.now() - (min + 2) * 60_000).toISOString(), options: HEATER, messages: [asked(tm(id), min + 6, `Plan the ${title.toLowerCase()}.`)] })
    fs.writeFileSync(`${home}/org/threads/${lead[w]}.json`, JSON.stringify({ version: 1, taskId: lead[w], threads: [
      decides(t.stakes, 'Shed heater', 60), said(t.row, 'Carrot row', 58),
      { ...cardBase(STAMP, t.two, 'Leek row', 'answered', 56), messages: [asked(tm(t.two, 1), 59, 'Is the leek row sown?', { text: 'It is sown.', minAgo: 57 }), asked(tm(t.two, 2), 58, 'And netted?', { text: 'It is netted too.', minAgo: 56 })] },
      decides(t.heater, 'Glasshouse heater', 54), said(t.long, 'Bed plan', 52, LONG), said(t.last, 'Beet row', 50), said(t.more, 'Onion row', 48),
      { ...cardBase(STAMP, t.wip, 'Pond liner', 'working', 46), messages: [asked(tm(t.wip), 46, 'Mend the pond liner.')] },
      ...t.done.map((id, i) => said(id, i ? 'Gate hinge' : 'Tool rack', 44 - i, 'It is done.', true)),
    ] }))
    await expect.poll(async () => (await threadsOf(request, lead[w])).length, { timeout: 30_000 }).toBeGreaterThan(9)
  }
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const decide = (p: Page) => at(p, 'thread-sweep-decide'), ack = (p: Page) => at(p, 'thread-sweep-ack'), clear = (p: Page) => at(p, 'thread-light-clear')
/** What the key says to a reader: "2 to decide". */
const says = (key: Locator, words: string) => expect(key).toHaveAttribute('aria-label', new RegExp(`^${words}:`))
/** The answer marked now is the one before the press: on its way to the next the list passes other cards, and none of them is where it lands. */
const WAS = 'data-spec-was'
const markWas = (p: Page) => p.evaluate((was) => { document.querySelector(`[${was}]`)?.removeAttribute(was); document.querySelector('[data-testid="org-rail"] [data-light-here]')?.setAttribute(was, '') }, WAS)
/** The answer the last press brought him to, and how far under the bar it stands with its card's first line over it. */
const landed = (p: Page) => p.evaluate((was) => {
  const el = document.querySelector(`[data-testid="org-rail"] [data-light-here]:not([${was}])`), bar = document.querySelector('[data-testid="org-rail"] [data-thread-list-bar]')!.getBoundingClientRect(), box = el?.closest('.org-rail-body')?.getBoundingClientRect()
  if (!el || !box) return null
  const r = el.getBoundingClientRect(), card = el.closest('.org-thread:not(.thread-decision-only), .thread-time-item')!
  return { id: (card as HTMLElement).dataset.threadId ?? '', under: r.top >= bar.bottom - 0.5, seen: Math.min(r.bottom, r.top + 60) <= box.bottom + 0.5 }
}, WAS)
/** Where every card, key and group head stands. */
const places = (p: Page) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] :is(.org-thread, .thread-list-bar, .thread-light-key, .thread-list-bar-keys, .thread-light-group)')].map((el, i) => { const r = el.getBoundingClientRect(); return [`${i} ${el.dataset.threadId ?? el.className}`, [r.left, r.top, r.width].map((x) => Math.round(x * 10) / 10).join(' ')] })))

for (const w of WIDTHS) {
  test(`${w}: the two keys count the answers, go to each one and round, and a press moves nothing`, async ({ page }) => {
    const t = ids(w), narrow = w < 500
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, FLAGS)
    // The list wide at 1510: its side bar as wide as it goes (useResizablePanel).
    if (!narrow) await page.addInitScript(() => { try { localStorage.setItem('open-walnut-org-rail-w-vp', '75') } catch { /* storage blocked */ } })
    await openLead(page, project(w), t.row)
    if (narrow) await page.setViewportSize({ width: w, height: 844 })
    await framesDrawn(page, 8)

    // 1. What stands where.
    await says(decide(page), '2 to decide')
    await says(ack(page), '6 to acknowledge')
    await expect(page.locator('.org-top-count').first(), 'the tab says how many cards').toHaveText('7')
    const bars = await Promise.all([decide(page), ack(page), at(page, 'org-threads-view-list'), at(page, 'thread-organize-key')].map(async (l) => (await l.boundingBox())!))
    const mid = bars.map((b) => Math.round(b.y + b.height / 2)), left = bars.map((b) => b.x)
    expect(Math.abs(mid[0]! - mid[1]!), 'the two keys share a line').toBeLessThanOrEqual(1)
    if (narrow) { expect(mid[2]!, 'the views stand over the counts').toBeLessThan(mid[0]! - 20); expect(left[2]!).toBeLessThan(left[3]!) } else { expect(Math.abs(mid[0]! - mid[2]!)).toBeLessThanOrEqual(1); expect(left[1]!).toBeLessThan(left[2]!) }
    const heads = at(page, 'org-thread-group-head')
    expect(await heads.evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 4).map((e) => e.textContent)), 'the groups for him have no heading to the eye').toEqual(['WIP\u00b71', 'Closed\u00b72'])
    await page.screenshot({ path: `${OUT}/${w}-top.png` })

    // 2. To each answer, right under the bar, and round again.
    const goes = async (key: Locator): Promise<string> => { await markWas(page); await key.click(); await expect.poll(async () => { const at = await landed(page); return !!at?.under && at.seen }, { timeout: 15_000, message: 'the answer is in sight under the bar' }).toBe(true); await framesDrawn(page, 4); return (await landed(page))!.id }
    expect([await goes(decide(page)), await goes(decide(page))], 'in the list\'s own order, the newest first').toEqual([t.heater, t.stakes])
    await expect(decide(page), 'the next one is above').toHaveAttribute('data-up', '')
    expect(await goes(decide(page)), 'round again').toBe(t.heater)
    await setScroll(page, 0)
    const read: string[] = []
    for (let i = 0; i < 6; i++) read.push(await goes(ack(page)))
    expect(read, 'the card with two is gone to twice').toEqual([t.more, t.last, t.long, t.two, t.two, t.row])
    await page.screenshot({ path: `${OUT}/${w}-landed.png` })
    if (narrow) expect(await page.locator('[data-testid="org-rail"] [data-thread-list-bar]').evaluate((bar) => { const top = bar.closest('.org-rail-body')!.getBoundingClientRect().top; return [bar.getBoundingClientRect().bottom - top, bar.querySelector('.thread-list-bar-keys')!.getBoundingClientRect().bottom - top] }).then(([bar, keys]) => bar! <= 56 && keys! <= 4), 'only the counts stay').toBe(true)

    // 3. His Acknowledge: one less, nothing moves, and Clear all comes in the room it had.
    await setScroll(page, 0)
    await framesDrawn(page, 8)
    const seat = (await clear(page).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.right, w: r.width, shown: getComputedStyle(el).visibility } }))
    expect(seat.shown).toBe('hidden')
    const row = page.locator(cardSel(t.more)), press = row.getByRole('button', { name: 'Acknowledge', exact: true }).first()
    await press.scrollIntoViewIfNeeded()
    await framesDrawn(page, 6)
    const before = await places(page)
    await press.click()
    await says(ack(page), '5 to acknowledge')
    await expect(clear(page)).toBeVisible()
    await framesDrawn(page, 12)
    expect(await places(page), '0 px').toEqual(before)
    expect(await clear(page).evaluate((el) => el.getBoundingClientRect().right)).toBeCloseTo(seat.x, 0)
    await page.screenshot({ path: `${OUT}/${w}-acknowledged.png` })
    await clear(page).click()
    await expect(row).toHaveCount(0)
    await expect(page.locator(cardSel(t.two)), 'only what he handled goes').toHaveCount(1)
    await expect(clear(page)).toHaveAttribute('data-undo', '')
    expect(await clear(page).evaluate((el) => el.getBoundingClientRect().right), 'Undo in the same seat').toBeCloseTo(seat.x, 0)
    await clear(page).click()
    await expect(row).toHaveCount(1)

    // 4. By conversation: the same bar, the same numbers.
    await setScroll(page, 0, scroller(page))
    await at(page, 'org-threads-view-time').click()
    if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    await expect(at(page, 'thread-time-item').first()).toBeVisible()
    await says(decide(page), '2 to decide')
    await says(ack(page), '5 to acknowledge')
    await goes(ack(page))
    await page.screenshot({ path: `${OUT}/${w}-conversation.png` })
  })
}
