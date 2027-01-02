/**
 * A greyed card hides by itself one minute after his last press on it (threads_ack_stays with threads_ack_clear and the lighter
 * card, web/src/components/org/stay-minute.ts, stay-ring.tsx), at a desk's width and at a phone's, on made-up garden threads:
 *  1. Four cards he acknowledged, three above the card he reads and one below: each shows its ring beside "Acknowledged" and is no
 *     taller for it; their minutes over, all four are gone, no copy plays a leave, and the card he reads has not moved a pixel.
 *  2. The card at the middle of the list, greyed: its minute over it stays where it is, its ring says what lets it go, and it goes
 *     once he has scrolled on, the card he reads by then not moved.
 *  3. His choice on a decision shows the ring too, and so does each Request of a card he acknowledged by its foot key.
 * And at the desk's width, in the List, By thread and By conversation (where a card becomes its line): the card he pressed leaves above the line he reads with his pointer on
 * it, and with his pointer out of the list; and the first card of the list, with no scroll to put the line back, waits till he scrolled.
 * No card is a pixel taller with its ring than without it.
 * How a test shortens the minute: endTimer moves the page's clock past the end each greyed card carries (data-ack-until) and fires
 * visibilitychange. 50 ms past it (as here) he is still there and what he reads is held; more than 10 s past it (its default) he
 * comes back to the page, and every card past its minute goes. STAY_MINUTE_SHOTS names a directory for the pictures.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { HIDES_AS_YOU_LEAVE } from '../../../web/src/components/org/stay-words'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { stopCopies, watchCopies } from './thread-close-copies'
import { framesDrawn } from './thread-close-motion-helpers'
import { endTimer, press } from './thread-leave-stay-helpers'
import { crowded, key, looksThrough, wheelToMiddle } from './thread-light-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true, threads_ack_stays: true, threads_ack_clear: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const WIDTHS = [1568, 390]
/** The list of the walk that leaves what it pressed above the line he reads. */
const ABOVE = WIDTHS.length
/** The walk of the rings has a lead of its own: the one above acknowledges cards this one presses. */
const RINGS = ABOVE + 1
const CARDS = 14
const hex = STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')
const id = (kind: string, run: number, n: number) => `${kind}-0a5c${hex}${run}${String(n).padStart(3, '0')}`
const BEDS = ['north bed', 'south bed', 'herb plot', 'bean poles', 'apple tree', 'rain barrel', 'shed roof', 'garden gate', 'compost heap', 'seed tray', 'rose arch', 'pond pump', 'gravel path', 'cold frame']
/** A Request whose title just fills its line at some width: a word or a ring put at the end of it at his press broke it into two. */
const LONG = 12, LONG_TITLE = 'Is the soil of the north bed dry enough for the bulbs and are the seed trays?'
/** The cards of walk 3, the last ones: a decision that waits on him, and three Requests on one card. */
const DECIDES = CARDS, THREE = CARDS + 1
const more = (run: number) => {
  const one = threadsOf(run)[CARDS - 1]!, m = one.messages[0]!, reply = (n: number, x: object) => ({ ...m.replies[0]!, id: id('rp', run, n), at: at(1100 - n), filedAt: at(1100 - n), ...x })
  const ASK = 'Which wood for the frame?', OPTIONS = ['Larch', 'Oak'], base = { ...one, createdAt: at(400), updatedAt: at(200) }
  return [
    { ...base, id: id('th', run, DECIDES), title: 'The raised bed', latest: 'Both kinds are dry', state: 'needs', ask: ASK, askId: id('ak', run, 1), needsAt: at(200), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [{ ...m, id: id('tm', run, 900), at: at(300), text: 'Which wood lasts?', asks: 'Choose the wood', replies: [reply(900, { from: 'ask', kind: 'ask', text: 'Larch is cheaper. Oak lasts longer.', ask: ASK, askId: id('ak', run, 1), options: OPTIONS })] }] },
    { ...base, id: id('th', run, THREE), title: 'The kitchen garden', latest: 'All three are fine',
      messages: [1, 2, 3].map((k) => ({ ...m, id: id('tm', run, 910 + k), at: at(300 - k), text: `And row ${k}?`, req: k, asks: `Look at row ${k}`, replies: [reply(910 + k, { text: `Row ${k} is weeded.` })] })) },
  ]
}
const threadsOf = (run: number) => Array.from({ length: CARDS }, (_, n) => {
  const min = 30 + n * 5, answer = { id: id('rp', run, n), name: 'A1', from: 'answer', kind: 'answer', placed: true, at: at(min), filedAt: at(min), text: `The ${BEDS[n]} was looked at twice this week, on Monday and again on Thursday after the rain. All of it is fine, and nothing else is needed before the weekend.` }
  return { id: id('th', run, n), title: `The ${BEDS[n]}`, titled: true, by: 'agent', tno: n + 1, createdAt: at(min + 60), updatedAt: at(min), latest: `The ${BEDS[n]} is fine`, state: 'answered',
    messages: [{ id: id('tm', run, n), at: at(min + 30), text: `How is the ${BEDS[n]} doing?`, via: 'chat', readsNothing: true, req: 1, round: 'A', asks: run === RINGS && n === LONG ? LONG_TITLE : `Look at the ${BEDS[n]}`, replies: [answer] }] }
})

const made: string[] = [], leads: Array<{ lead: string; sid: string }> = []
let release: RestoreServerFlags | undefined
test.setTimeout(300_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(400_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  // A worker runs this again for its next test, after afterAll took the leads of the one before.
  made.length = 0; leads.length = 0
  release = await holdServerFlags(api, walnutHome, FLAGS)
  for (const run of [...WIDTHS.keys(), ABOVE, RINGS]) {
    const project = `Stay minute ${run} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Home ${run} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const sid = await firstTurnOver(api, walnutHome, lead)
    await send(api, 'patch', `/api/tasks/${lead}`, { threads_on: true })
    writeLeadThreads(walnutHome, lead, [...threadsOf(run), ...more(run)])
    await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
    leads.push({ lead, sid })
  }
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

type Frame = Record<string, number>
/** Every frame from now: where the top of each card stands in the pane `sel` (px from the scroll box's top), by its thread. */
const watchTops = (page: Page, sel: string) => page.evaluate((sel) => {
  const w = window as Window & { tops?: { frames: Array<Record<string, number>>; stop: boolean } }, rec = (w.tops = { frames: [], stop: false })
  const read = () => {
    if (rec.stop) return
    const cards = Array.from(document.querySelectorAll<HTMLElement>(sel))
    let box: Element | null = cards[0] ?? null
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const top = box?.getBoundingClientRect().top ?? 0
    rec.frames.push(Object.fromEntries(cards.map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top - top])))
    requestAnimationFrame(read)
  }
  read()
}, sel)
const stopTops = (page: Page): Promise<Frame[]> => page.evaluate(() => { const r = (window as unknown as { tops: { frames: Array<Record<string, number>>; stop: boolean } }).tops; r.stop = true; return r.frames })
/** The rings drawn in `card` that do not stand right after a word that says what he did, on its line. */
const apart = (card: Locator) => card.evaluate((el) => {
  const words: DOMRect[] = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const at = /(Acknowledged|Replied)\s*$/.exec(n.textContent ?? '')
    if (!at || getComputedStyle(n.parentElement!).visibility === 'hidden') continue
    const range = document.createRange()
    range.setStart(n, at.index); range.setEnd(n, at.index + at[1]!.length)
    const r = range.getBoundingClientRect(), box = n.parentElement!.getBoundingClientRect()
    // A word only read aloud is clipped to a pixel.
    if (box.width > 2) words.push(r)
  }
  const rings = Array.from(el.querySelectorAll('.thread-ack-stay-ring')).map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0)
  // On the word's line, its middle on the word's.
  const off = rings.filter((r) => !words.some((w) => r.left - w.right > -2 && r.left - w.right <= 14 && Math.abs(r.top + r.bottom - w.top - w.bottom) / 2 <= 2))
  return { rings: rings.length, words: words.length, off: off.map((r) => Math.round(r.left)) }
})
/** How far the card `x` moved across these frames (px). */
const span = (frames: Frame[], x: string) => { const ys = frames.map((f) => f[x]!).filter((y) => y !== undefined); return Math.round((Math.max(...ys) - Math.min(...ys)) * 100) / 100 }
/** The card the middle line of the list runs through; `center` puts one's middle there first. */
const center = async (card: Locator) => { await card.evaluate((el) => el.scrollIntoView({ block: 'center' })); await framesDrawn(card.page(), 6) }
const atMiddle = (page: Page, sel: string) => page.evaluate((sel) => {
  const cards = Array.from(document.querySelectorAll<HTMLElement>(sel))
  let box: Element | null = cards[0] ?? null
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
  const r = box!.getBoundingClientRect(), mid = r.top + r.height / 2
  return cards.find((c) => { const q = c.getBoundingClientRect(); return q.top <= mid && q.bottom > mid })?.dataset.threadId ?? ''
}, sel)

for (const [run, width] of WIDTHS.entries()) {
  test(`${width} wide: greyed cards hide by themselves a minute after his press, and the card he reads stands still`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const { sid } = leads[run]!, th = (n: number) => id('th', run, n)
    await page.setViewportSize({ width, height: 900 })
    await isolateUiPrefs(page)
    await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
    await pinPageFlags(page, FLAGS)
    await seedColumns(page, [sid])
    await loadHome(page)
    const pane = `.main-page-session-column .session-panel[data-session-id="${sid}"]`, CARD = `${pane} [data-testid="org-thread"]:not([data-copy])`
    const card = (n: number) => page.locator(`${CARD}[data-thread-id="${th(n)}"]`).first()
    await expect(card(0)).toBeVisible({ timeout: 60_000 })
    /** Each ring of card `n` is seen, the card is as tall as without them, and nothing in it wraps or is cut. */
    const ringed = async (n: number, count: number) => {
      const rings = card(n).getByTestId('thread-ack-stay-ring').filter({ visible: true })
      await expect(rings, 'a ring beside its word').toHaveCount(count)
      for (const x of await rings.locator('svg').all()) expect((await x.boundingBox())!.width, 'its whole size').toBeGreaterThanOrEqual(11)
      const tall = await card(n).evaluate((el) => {
        const h = () => el.getBoundingClientRect().height, was = h(), off = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="thread-ack-stay-ring"]'))
        off.forEach((x) => { x.style.display = 'none' })
        const without = h()
        off.forEach((x) => { x.style.display = '' })
        return was - without
      })
      expect(tall, 'no taller for its rings').toBe(0)
      expect((await apart(card(n))).off, 'each right after its word').toEqual([])
      expect(await crowded(card(n)), 'nothing wraps or is cut').toEqual([])
      return rings.first()
    }
    const picture = async (n: number, name: string) => {
      const shots = process.env.STAY_MINUTE_SHOTS
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await card(n).screenshot({ path: `${shots}/${name}-${width}.png`, animations: 'disabled' }) }
    }
    const acknowledge = async (n: number) => {
      const k = key(card(n), 'Acknowledge').first()
      await center(card(n))
      const was = (await card(n).boundingBox())!.height
      expect(await press(page, k, th(n)), 'his press is taken').toBe(200)
      await expect(card(n)).toHaveAttribute('data-ack-stay', '')
      expect(Math.abs((await card(n).boundingBox())!.height - was), 'as tall as at his press').toBeLessThanOrEqual(0.5)
      return ringed(n, 1)
    }

    // 1. Three above the card he reads, one below it.
    const READS = 4, greyed = [1, 2, 3, 6]
    for (const n of greyed) {
      const ring = await acknowledge(n)
      if (n !== greyed[0]) continue
      await ring.hover()
      await expect(ring).toHaveAttribute('title', /^Hides by itself in \d+ s$/)
      await picture(n, 'greyed-ring')
    }
    await page.mouse.move(2, 2)
    await center(card(READS))
    expect(await atMiddle(page, CARD)).toBe(th(READS))
    await watchTops(page, CARD)
    await watchCopies(page, 'body')
    expect(await endTimer(page, 'last', 50)).toBeGreaterThan(0)
    for (const n of greyed) await expect(card(n), `card ${n} hid by itself`).toHaveCount(0)
    await framesDrawn(page, 30)
    const first = await stopTops(page), copies = await stopCopies(page)
    const px = span(first, th(READS))
    console.log(`stay-minute ${width}: four left at once, the card he reads moved ${px} px over ${first.length} frames`)
    expect(copies.most, 'no copy plays a leave').toBe(0)
    expect(px, 'the card he reads stands still').toBeLessThanOrEqual(0.5)

    // 2. The card at the middle of the list.
    const ring = await acknowledge(READS)
    await page.mouse.move(2, 2)
    await center(card(READS))
    expect(await atMiddle(page, CARD)).toBe(th(READS))
    await watchTops(page, CARD)
    expect(await endTimer(page, 'last', 50)).toBeGreaterThan(0)
    await framesDrawn(page, 60)
    await expect(card(READS), 'he is still in it').toHaveAttribute('data-ack-stay', '')
    expect(span(await stopTops(page), th(READS)), 'held where it stood').toBeLessThanOrEqual(0.5)
    await ring.hover()
    await expect(ring).toHaveAttribute('title', HIDES_AS_YOU_LEAVE)
    // He scrolls on: it goes once the scroll has ended.
    await watchTops(page, CARD)
    await page.mouse.wheel(0, 500)
    await expect(card(READS), 'he left it').toHaveCount(0, { timeout: 15_000 })
    await framesDrawn(page, 30)
    const reads = await atMiddle(page, CARD), frames = await stopTops(page)
    const gone = frames.findIndex((f) => f[th(READS)] === undefined)
    expect(gone, 'seen before it went').toBeGreaterThan(0)
    const moved = span(frames.slice(gone - 1), reads)
    console.log(`stay-minute ${width}: it left after the scroll, the card he reads by then moved ${moved} px`)
    expect(moved, 'the card he reads by then stands still').toBeLessThanOrEqual(0.5)

    // 3. His choice, and a card of three Requests by its foot key.
    await center(card(DECIDES))
    await card(DECIDES).getByText('Larch', { exact: true }).last().click()
    await expect(card(DECIDES), 'his choice is taken').toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    // On the lighter card the row under his choice says so, as under an answer (docs/reference/threads.md).
    await expect(card(DECIDES).locator('[data-decision-box] .org-thread-entry-meta')).toContainText('Acknowledged')
    await ringed(DECIDES, 1)
    await picture(DECIDES, 'chosen-ring')
    await looksThrough(card(THREE))
    await center(card(THREE))
    expect(await press(page, card(THREE).getByTestId('org-thread-ack-all'), th(THREE)), 'his press is taken').toBe(200)
    await ringed(THREE, 3)
    await picture(THREE, 'three-rings')
    await page.mouse.move(2, 2)
    expect(await endTimer(page)).toBeGreaterThan(0)
    for (const n of [DECIDES, THREE]) await expect(page.locator(`${CARD}[data-thread-id="${th(n)}"][data-ack-stay]`), 'hid by itself').toHaveCount(0, { timeout: 15_000 })
    expect(errors).toEqual([])
  })
}

test('1568 wide: what he pressed leaves above the line he reads, wherever his pointer rests, and at the top of the list it waits', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { sid } = leads[ABOVE]!
  // Tall enough that with the list at its top the middle line is in the second card, each with its field in sight.
  await page.setViewportSize({ width: 1568, height: 1100 })
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  const numbers: string[] = []
  for (const view of ['List', 'By thread', 'By conversation']) {
    if (view === 'By thread') { await pane.getByTestId('org-threads-view-time').first().click(); await expect(pane.getByTestId('org-thread').first()).toBeVisible() }
    if (view === 'By conversation') {
      const way = pane.getByTestId('thread-time-way').first(), wide = pane.getByTestId('org-threads-time-conversation').first()
      await expect(way.or(wide).filter({ visible: true }).first()).toBeVisible()
      if (await wide.isVisible()) await wide.click()
      else { await way.click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
      await expect(pane.getByTestId('thread-time-item').first()).toBeVisible()
    }
    const CARD = `.main-page-session-column .session-panel[data-session-id="${sid}"] [data-testid="${view === 'By conversation' ? 'thread-time-item' : 'org-thread'}"]:not([data-copy], .is-line)`
    /** The first card from `from` on, in the order drawn, that has an Acknowledge. */
    const pick = async (from: number) => {
      const all = page.locator(CARD)
      // A view just opened draws its cards over several frames.
      await expect.poll(() => all.count(), { timeout: 30_000 }).toBeGreaterThan(from)
      for (let n = from; n < await all.count(); n++) if (await key(all.nth(n), 'Acknowledge').first().isVisible()) return (await all.nth(n).getAttribute('data-thread-id'))!
      throw new Error(`no card with an Acknowledge from ${from} on in ${view}`)
    }
    const card = (id: string) => page.locator(`${CARD}[data-thread-id="${id}"]`).first()
    const box = async (id: string) => (await card(id).boundingBox())!
    const acknowledge = async (id: string) => {
      expect(await press(page, key(card(id), 'Acknowledge').first(), id), 'his press is taken').toBe(200)
      await expect(greyed(id), 'grey from his press on').toHaveCount(1)
    }
    /** It stands whole: in the List and By thread it is gone after its minute, By conversation it is its line. */
    const whole = (id: string) => page.locator(`${CARD}[data-thread-id="${id}"]`)
    const greyed = (id: string) => page.locator(`${CARD}[data-thread-id="${id}"]${view === 'By conversation' ? '.is-greyed' : '[data-ack-stay]'}`)
    for (const rests of ['on it', 'out of the list']) {
      const id = await pick(5)
      await center(card(id))
      await acknowledge(id)
      // The wheel takes it above the line, the pointer over the list; then he points at it, or at nothing of the list.
      await page.mouse.wheel(0, (await box(id)).height / 2 + 40)
      await framesDrawn(page, 20)
      const at = await box(id), reads = await atMiddle(page, CARD)
      expect(reads, 'he reads another').not.toBe(id)
      expect(reads).not.toBe('')
      if (rests === 'on it') await page.mouse.move(at.x + 60, at.y + at.height / 2, { steps: 4 })
      else await page.mouse.move(2, 2, { steps: 4 })
      await framesDrawn(page, 6)
      await watchTops(page, CARD)
      expect(await endTimer(page, 'last', 50)).toBeGreaterThan(0)
      await expect(greyed(id), 'it left').toHaveCount(0)
      await expect(whole(id), 'gone, or its line').toHaveCount(0)
      await framesDrawn(page, 30)
      const px = span(await stopTops(page), reads)
      numbers.push(`${view}, pointer ${rests}: a card of ${Math.round(at.height)} px left above, the line he reads moved ${px} px`)
      expect.soft(px, numbers.at(-1)).toBeLessThanOrEqual(0.5)
    }
    // The top of the list: he handled the first and reads one below it.
    await page.locator(CARD).first().evaluate((el) => { let b: Element | null = el; while (b && !/auto|scroll/.test(getComputedStyle(b).overflowY)) b = b.parentElement; b!.scrollTop = 0 })
    await framesDrawn(page, 10)
    const id = await pick(0)
    await acknowledge(id)
    await page.mouse.move(2, 2, { steps: 4 })
    const tall = (await box(id)).height, first = await atMiddle(page, CARD)
    expect(first).not.toBe(id)
    await watchTops(page, CARD)
    expect(await endTimer(page, 'last', 50)).toBeGreaterThan(0)
    await framesDrawn(page, 60)
    await expect(greyed(id), 'no scroll could hold the line: it waits').toHaveCount(1)
    const still = span(await stopTops(page), first)
    const ring = card(id).getByTestId('thread-ack-stay-ring').filter({ visible: true }).first()
    await ring.hover()
    await expect(ring).toHaveAttribute('title', HIDES_AS_YOU_LEAVE)
    await watchTops(page, CARD)
    await page.mouse.wheel(0, tall + 60)
    await expect(greyed(id), 'he scrolled on far enough').toHaveCount(0, { timeout: 15_000 })
    await expect(whole(id), 'gone, or its line').toHaveCount(0)
    await framesDrawn(page, 30)
    const reads = await atMiddle(page, CARD), frames = await stopTops(page), gone = frames.findIndex((f) => f[id] === undefined)
    const after = gone > 0 ? span(frames.slice(gone - 1), reads) : -1
    numbers.push(`${view}, top of the list: the line moved ${still} px while the first card (${Math.round(tall)} px) waited, ${after} px as it left after the scroll`)
    expect.soft(still, numbers.at(-1)).toBeLessThanOrEqual(0.5)
    expect.soft(after, numbers.at(-1)).toBeLessThanOrEqual(0.5)
    expect.soft(gone, 'seen before it went').toBeGreaterThan(0)
  }
  console.log(numbers.map((x) => `stay-minute 1568 ${x}`).join('\n'))
  expect(errors).toEqual([])
})

test('the ring stands right after the word on the card without the lighter look, at every width', async ({ page }) => {
  const { sid } = leads[RINGS]!, flags = { ...FLAGS, threads_light_card: false }
  await page.setViewportSize({ width: 2504, height: 900 })
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, flags)
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  const id2 = id('th', RINGS, THREE), many = pane.locator(`[data-testid="org-thread"][data-thread-id="${id2}"]`).first()
  // The question has an Acknowledge too (close it with nothing chosen), so the card of one answer is named, not found by its key.
  const single = pane.locator(`[data-testid="org-thread"][data-thread-id="${id('th', RINGS, CARDS - 1)}"]`).first()
  for (const card of [single, many]) {
    await looksThrough(card)
    await center(card)
    await card.getByRole('button', { name: /^Acknowledge/ }).last().click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  }
  // At the least width that keeps the long title on one line, his press moves nothing.
  const long = pane.locator(`[data-testid="org-thread"][data-thread-id="${id('th', RINGS, LONG)}"]`).first(), title = long.locator('.org-request-head').first()
  const lines = () => title.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const at = Array.from(r.getClientRects()).filter((x) => x.width > 1).map((x) => x.bottom); return at.length ? 1 + Math.round((Math.max(...at) - Math.min(...at)) / 22) : 0 })
  let fits = 0
  for (let width = 1568; width >= 1000; width -= 12) {
    await page.setViewportSize({ width, height: 900 })
    // In view: a card out of it is not laid out.
    await wheelToMiddle(long)
    await expect(title).toBeInViewport()
    if (await lines() > 1) break
    fits = width
  }
  expect(fits, 'there is a width where it breaks').toBeGreaterThan(1004)
  await page.setViewportSize({ width: fits, height: 900 })
  await wheelToMiddle(long)
  await expect.poll(lines, { message: `on one line at ${fits}` }).toBe(1)
  const was = (await long.boundingBox())!.height
  await long.getByRole('button', { name: /^Acknowledge/ }).last().click()
  await expect(long).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await framesDrawn(page, 20)
  const grew = (await long.boundingBox())!.height - was
  console.log(`stay-minute ${fits}, today's look, a title that just fills its line: the card grew ${Math.round(grew * 100) / 100} px at his press`)
  expect(Math.abs(grew), 'his press moves nothing').toBeLessThanOrEqual(0.5)
  for (const width of [2504, 1568, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [card, name] of [[single, 'one'], [many, 'three']] as const) {
      await center(card)
      const seen = await apart(card)
      console.log(`stay-minute ${width}, today's look, ${name}: ${JSON.stringify(seen)}`)
      const shots = process.env.STAY_MINUTE_SHOTS
      if (shots) await card.screenshot({ path: `${shots}/today-${name}-${width}.png`, animations: 'disabled' })
      // One a message, right after its word, and none beside the Undo or at a title.
      expect.soft(seen.rings, `${name} at ${width}`).toBe(name === 'one' ? 1 : 3)
      expect.soft(seen.off, `${name} at ${width}`).toEqual([])
    }
  }
})
