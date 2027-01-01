/**
 * A task's Threads view opens at once on a heavy page. Whatever is ready to show must be drawn
 * without waiting for the rest, so a long list does not hold back the first frame.
 *
 * The task keeps 40 open threads, each a request answered and followed up, and 150 closed ones
 * (a deliberately heavy load), opened beside four long working chats (heavy-page-fixture.ts), with
 * every experiment off and on.
 *
 *  1. The click's work before its first frame (the click dispatched in the page, and the style and
 *     layout it leaves, in ms of the main thread's CPU: the wall clock on a shared machine also counts
 *     the page's wait for a core) is within the paint budget grown by how much slower this
 *     machine draws a fixed reference (cpu-reference.ts), on every open, the first with the view's
 *     code and threads not read yet included.
 *  2. The first frame lists every open thread, its first cards drawn whole and the rest as their
 *     title (or who asked, on the new screen) until they draw; a few frames later every card is.
 *
 * Making, styling and laying out every card in the click's frame makes its cost grow with the list.
 * So web/src/components/org/cards-soon.tsx draws the first cards in the click's frame (six at most)
 * and the rest after, a few a frame at most and none while the reader scrolls or presses. A switch
 * between the view's own List and Time is held to the same rule, and to the 300 ms a switch may take:
 * the first visit to Time once drew every card in its click.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { drawWholeChats } from './heavy-page'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { cpuClock, cpuOfScript, longTaskBudget, referenceDrawMs } from './cpu-reference'
import { pinPageFlags } from './page-flags'
import { TEST_PORT, call, removeMade, taskWithThreads } from './threads-view-search-helpers'
import { holdServerFlags } from './server-flags'
import { nodeSays } from './thread-reply-card-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

test.use({ viewport: { width: 1600, height: 900 } })
test.describe.configure({ mode: 'serial' })
test.setTimeout(600_000)

const OPEN = 40
const CLOSED = 150
const ROUNDS = 2
const made: string[] = []
let lead = { id: '', sid: '', title: '' }

/** A long answer: paragraphs, a list, a code block and a table. */
function answer(n: number): string {
  const para = (k: number) => `Part ${k} of answer ${n}: the north bed gets morning light only, so the plan moves the tomatoes to the south bed and keeps the lettuce and the herbs here, where the shade helps them through the hot weeks. The soil came back a little acid, so a light dressing of lime goes on before the next planting.`
  return [`## Answer ${n}`, para(1), para(2), '', '- Move the tomatoes to the south bed', '- Lime the north bed first', '- Keep the herbs where they are', '', '```ts', `const bed${n} = { side: 'north', light: 'morning' }`, '```', '', para(3), '| Bed | Light |', '|---|---|', '| North | morning |', '| South | full |'].join('\n')
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(900_000)
  lead = await taskWithThreads(request, `Garden plan ${Date.now().toString(36)}`, made)
  const url = `/api/v1/tasks/${lead.id}/threads`
  for (let i = 0; i < OPEN + CLOSED; i++) {
    // The user's request, filed as an import files it (no turn of the session), then answered.
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', url, { text: `What should happen with bed ${i} this season, given its light and soil?` })
    await nodeSays(request, lead.id, thread.id, { title: `Bed ${i} this season`, reply: answer(i), state: 'answered' })
    for (let k = 1; i < OPEN && k < ROUNDS; k++) {
      await call(request, 'post', url, { text: `And for bed ${i}: the compost before or after the lime? (${k})`, thread: thread.id })
      await nodeSays(request, lead.id, thread.id, { reply: answer(i * 10 + k), state: 'answered' })
    }
    if (i >= OPEN) await call(request, 'patch', `${url}/${thread.id}`, { close: 'acked' })
  }
})

test.afterAll(async ({ request }) => { await removeMade(request, made) })

/** Every open thread the pane lists: its card, its stand-in, or (the new screen) its row. */
const SHOWN = '[data-testid="org-thread"], [data-testid="org-thread-soon"]'
const WHOLE = '[data-testid="org-thread"], [data-testid="org-request"]'
const SOON = '[data-testid="org-thread-soon"], [data-testid="org-request-soon"]'

interface Opened { cpu: number; ms: number; shown: number; whole: number; soon: number }
/**
 * The click dispatched in the page, and the style and layout it leaves: a floor of the main thread's
 * work before its first frame (React renders a click's update in a microtask after the event). And
 * what `pane` holds right after it: what that first frame shows. `cpu` is that work and is judged; `ms`, the
 * wall time it took, is only told: on a shared machine it also counts the page's wait for a core.
 */
async function openCounted(target: Locator, pane: string): Promise<Opened> {
  await target.evaluate((el) => el.setAttribute('data-counted-click', ''))
  const { cpu, value } = await cpuOfScript(target.page(), async (sel) => {
    const el = document.querySelector<HTMLElement>('[data-counted-click]')!
    el.removeAttribute('data-counted-click')
    void document.body.offsetHeight
    const t0 = performance.now()
    el.click()
    await new Promise<void>((r) => queueMicrotask(r))
    void document.body.offsetHeight
    const ms = Math.round(performance.now() - t0)
    const root = document.querySelector(sel.pane)
    const n = (q: string) => root?.querySelectorAll(q).length ?? 0
    return { ms, shown: n(sel.shown), whole: n(sel.whole), soon: n(sel.soon) }
  }, { pane, shown: SHOWN, whole: WHOLE, soon: SOON })
  return { cpu, ...value }
}

const clickCost = (target: Locator): Promise<Opened> => openCounted(target, 'body')

async function openHeavyHome(page: Page): Promise<Locator> {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [lead.sid, ...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]!])
  await loadHome(page)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${lead.sid}"]`)
  await expect(panel.locator('.markdown-body').first()).toBeVisible({ timeout: 30_000 })
  // Each chat's window fully drawn, then boot's own work settles.
  await drawWholeChats(page)
  await page.waitForTimeout(4_000)
  return panel
}

for (const every of [false, true]) test(`a task's Threads view opens within the paint budget beside heavy chats${every ? ', every experiment on' : ''}`, async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the CPU budget is judged in Chromium only')
  await pinPageFlags(page, { every_experiment: every })
  const panel = await openHeavyHome(page)
  const chip = panel.getByTestId('session-threads-chip')
  const pane = panel.getByTestId('session-threads-pane')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  const open: number[] = []
  const close: number[] = []
  // The same clicks by the wall clock, told beside them.
  const wall = { open: [] as number[], close: [] as number[] }
  const count = (kind: 'open' | 'close', c: Opened) => { (kind === 'open' ? open : close).push(c.cpu); wall[kind].push(c.ms) }
  // The first open loads the view's code and reads the threads; the cards come with the read.
  count('open', await clickCost(chip))
  await expect(pane).toBeVisible({ timeout: 30_000 })
  await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 15_000 })
  const drawn = await pane.locator(SHOWN).count()
  count('close', await clickCost(chip))
  await expect(pane).toHaveCount(0)
  await page.waitForTimeout(800)
  const firstFrame: Array<{ shown: number; whole: number; soon: number }> = []
  for (let i = 0; i < 3; i++) {
    const seen = await openCounted(chip, `${REAL_PANEL}[data-session-id="${lead.sid}"] [data-testid="session-threads-pane"]`)
    count('open', seen)
    firstFrame.push({ shown: seen.shown, whole: seen.whole, soon: seen.soon })
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(800)
    count('close', await clickCost(chip))
    await expect(pane).toHaveCount(0)
    await page.waitForTimeout(800)
  }
  const reference = await referenceDrawMs(page, (await cpuClock(page, browserName))!)
  const budget = longTaskBudget(100, reference)
  const facts = JSON.stringify({ browserName, every, open, close, wall, drawn, firstFrame, reference, budget })
  console.log('THREADS OPEN ' + facts)
  test.info().annotations.push({ type: 'threads-open', description: facts })
  expect(Math.max(...open), `the clock saw the work of the clicks: ${facts}`).toBeGreaterThan(5)
  expect(drawn, `every open thread is in the view: ${facts}`).toBeGreaterThanOrEqual(OPEN)
  for (const f of firstFrame) {
    expect(f.shown, `the first frame lists every open thread, drawn or its title: ${facts}`).toBe(drawn)
    // Its first cards whole, the rest still to come: the list is drawn a few a frame (cards-soon.tsx).
    expect(f.whole, `the first frame draws its first cards whole: ${facts}`).toBeGreaterThan(0)
    expect(f.soon, `the rest come in the frames after, not in the click's: ${facts}`).toBeGreaterThan(0)
  }
  expect(Math.max(...open), `opening the Threads view: the click's work before its first frame, ms of CPU (budget ${budget}): ${facts}`).toBeLessThanOrEqual(budget)
  expect(Math.max(...close), `closing it, ms of CPU (budget ${budget}): ${facts}`).toBeLessThanOrEqual(budget)
})

/** Each frame, the rows of the pane's list on screen: whether each is still a stand-in (cards-soon.tsx), and where a card stands. */
/**
 * What each painted frame shows in the pane: read after the frame's callbacks (a task after its
 * animation frame), so a frame whose own step drew the cards counts as drawn. `__clickAt`: the frame
 * count when a click came.
 */
async function watchFrames(page: Page, pane: string): Promise<void> {
  await page.evaluate((sel) => {
    const w = window as unknown as { __frames?: Array<{ soonInView: number; tops: Record<string, number> }>; __watching?: boolean; __clickAt?: number }
    w.__frames = []
    w.__watching = true
    w.__clickAt = -1
    document.addEventListener('click', () => { w.__clickAt = w.__frames!.length }, { capture: true })
    const after = (cb: () => void) => { const c = new MessageChannel(); c.port1.onmessage = () => cb(); c.port2.postMessage(0) }
    const look = () => {
      if (!w.__watching) return
      const box = document.querySelector(`${sel} .session-threads-body`)
      const f = { soonInView: 0, tops: {} as Record<string, number> }
      if (box) {
        const b = box.getBoundingClientRect()
        for (const r of Array.from(box.querySelectorAll('[data-testid="org-thread"][data-thread-id]:not([data-copy]), [data-testid="org-thread-soon"]'))) {
          const rr = r.getBoundingClientRect()
          if (!(rr.height > 0 && rr.bottom > b.top && rr.top < b.bottom)) continue
          // A title counts when its top shows or half of it does, the list's own rule (cards-soon.tsx):
          // the last 8 px of the one above a card at the top of the view (its head gap) show nothing to read.
          if (r.getAttribute('data-testid') === 'org-thread-soon') { if (rr.top >= b.top - 0.5 || Math.min(rr.bottom, b.bottom) - Math.max(rr.top, b.top) >= rr.height / 2) f.soonInView++ }
          else f.tops[r.getAttribute('data-thread-id')!] = Math.round(rr.top - b.top)
        }
      }
      w.__frames!.push(f)
      requestAnimationFrame(loop)
    }
    const loop = () => after(look)
    requestAnimationFrame(loop)
  }, pane)
}

test('a link to a card deep in the list, pressed while the cards draw: the cards on screen draw first, and the card stays where the link put it', async ({ page, request, browserName }) => {
  // The link is a card's Parent line (threads_layers); WebKit is judged with the glass bands off (software blur here).
  const release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_layers: true })
  try {
    await pinPageFlags(page, { every_experiment: true }, browserName === 'webkit' ? ['chat_glass_edges'] : [])
    const panel = await openHeavyHome(page)
    const chip = panel.getByTestId('session-threads-chip')
    const pane = panel.getByTestId('session-threads-pane')
    const paneSel = `${REAL_PANEL}[data-session-id="${lead.sid}"] [data-testid="session-threads-pane"]`
    await expect(chip).toBeVisible({ timeout: 30_000 })
    await chip.click()
    // The whole list drawn: more than 31 cards, none still a title.
    await expect.poll(() => pane.locator('[data-testid="org-thread"]:not([data-copy])').count(), { timeout: 60_000 }).toBeGreaterThan(31)
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 60_000 })
    const order = await pane.locator('[data-testid="org-thread"]:not([data-copy])').evaluateAll((cs) => cs.map((c) => c.getAttribute('data-thread-id')!))
    // The second card (drawn in the first frame) names the 31st as its parent.
    const deep = order[30]!
    await call(request, 'patch', `/api/v1/tasks/${lead.id}/threads/${order[1]}`, { branch_of: deep })
    const link = pane.locator(`[data-testid="org-thread"][data-thread-id="${order[1]}"] [data-testid="org-thread-parent-link"]`)
    await expect(link).toBeVisible({ timeout: 30_000 })
    await chip.click()
    await expect(pane).toHaveCount(0)
    await page.waitForTimeout(800)
    // Frames are watched from before the reopen: a slow engine draws several steps while a click returns.
    await watchFrames(page, paneSel)
    await chip.click()
    // Pressed in the first frame it shows, while most cards are still their titles (a locator's
    // click waits for the link to hold still, frames in which the list would fill).
    await page.evaluate((q) => new Promise<void>((done) => {
      const look = () => { const el = document.querySelector<HTMLElement>(q); if (el) { el.click(); done() } else requestAnimationFrame(look) }
      look()
    }), `${paneSel} [data-testid="org-thread"][data-thread-id="${order[1]}"] [data-testid="org-thread-parent-link"]`)
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 120_000 })
    await page.waitForTimeout(1_600)
    const { frames, clickAt } = await page.evaluate(() => { const w = window as unknown as { __frames: Array<{ soonInView: number; tops: Record<string, number> }>; __watching: boolean; __clickAt: number }; w.__watching = false; return { frames: w.__frames, clickAt: w.__clickAt } })
    // From the frame the card first stood on screen after the press: how many frames showed a title still waiting for its card.
    const landed = frames.findIndex((f, i) => i >= clickAt && deep in f.tops)
    const waiting = frames.slice(Math.max(0, landed)).filter((f) => f.soonInView > 0).length
    // Where the card stood in every frame from then on (null: out of view).
    const tops = frames.slice(Math.max(0, landed)).map((f) => f.tops[deep] ?? null)
    const moved = tops.filter((y) => y === null || Math.abs(y - 8) > 2).length
    const facts = JSON.stringify({ browserName, frames: frames.length, clickAt, landed, waiting, moved, first: tops.slice(0, 6), last: tops.at(-1) })
    console.log('THREADS LINK ' + facts)
    expect(landed, `the linked card comes into view: ${facts}`).toBeGreaterThanOrEqual(0)
    // The cards in view draw before the cards above the view, so none on screen stays a title for several frames.
    expect(waiting, `the cards on screen with it draw in the next step: ${facts}`).toBeLessThanOrEqual(1)
    // From its first frame in view to the end it stands at the top, never pushed down and back: a jump
    // must not stop short of the top and then move once the cards below it draw.
    expect(moved, `the card stands at the top of the view in every frame: ${facts}`).toBe(0)
  } finally {
    await release(request)
  }
})

test('a switch between List and Time draws the screen in the click and the rest after it, and what is read never moves while they come', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'chromium', 'the CPU budget is judged in Chromium only')
  await pinPageFlags(page, [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_cards_tree', 'threads_layers'])
  const release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  try {
    const panel = await openHeavyHome(page)
    const chip = panel.getByTestId('session-threads-chip')
    const pane = panel.getByTestId('session-threads-pane')
    const paneSel = `${REAL_PANEL}[data-session-id="${lead.sid}"] [data-testid="session-threads-pane"]`
    await expect(chip).toBeVisible({ timeout: 30_000 })
    await chip.click()
    const cards = pane.locator('[data-testid="org-thread"]:not([data-copy])')
    await expect.poll(() => cards.count(), { timeout: 60_000 }).toBeGreaterThan(31)
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 60_000 })
    const reference = await referenceDrawMs(page, (await cpuClock(page, browserName))!)
    const budget = longTaskBudget(300, reference)
    // Time first, never seen in this list: no place of it is kept, and it draws no more for that.
    const told: Array<Opened & { to: string; cards: number }> = []
    for (const to of ['time', 'list', 'time', 'list'] as const) {
      const seen = await openCounted(pane.getByTestId(`org-threads-view-${to}`), paneSel)
      told.push({ to, ...seen, cards: await cards.count() })
      await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 60_000 })
      await page.waitForTimeout(400)
    }
    const facts = JSON.stringify({ told, reference, budget })
    console.log('THREADS SWITCH ' + facts)
    for (const s of told) {
      expect(s.soon, `the click draws the screen's cards, the rest wait: ${facts}`).toBeGreaterThan(OPEN / 2)
      expect(s.cpu, `the click's work before its first frame, ms of CPU (budget ${budget}): ${facts}`).toBeLessThanOrEqual(budget)
    }

    // Back to the List, and scrolled down at once while its cards still come: the row read then stands
    // still in every frame until the last one is drawn, those above it included.
    await pane.getByTestId('org-threads-view-time').click()
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 60_000 })
    await pane.getByTestId('org-threads-view-list').click()
    const box = (await pane.locator('.session-threads-body').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 900)
    const still = await page.evaluate((sel) => new Promise<{ id: string; tops: number[]; waited: number }>((done) => {
      const root = document.querySelector<HTMLElement>(`${sel} .session-threads-body`)!
      const rows = () => [...root.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy]), [data-testid="org-thread-soon"]')]
      const soon = () => root.querySelectorAll('[data-testid="org-thread-soon"]').length
      const after = (cb: () => void) => { const c = new MessageChannel(); c.port1.onmessage = () => cb(); c.port2.postMessage(0) }
      let last = -1
      let quiet = 0
      // The wheel's own scroll is over once the box stood for ten frames.
      const settle = () => {
        quiet = root.scrollTop === last ? quiet + 1 : 0
        last = root.scrollTop
        if (quiet < 10) { requestAnimationFrame(settle); return }
        const top = root.getBoundingClientRect().top
        const read = rows().find((r) => r.getBoundingClientRect().bottom > top + 60)!
        const id = read.dataset.threadId!
        const waited = soon()
        const tops: number[] = []
        const look = () => {
          const r = rows().find((x) => x.dataset.threadId === id)
          tops.push(r ? Math.round((r.getBoundingClientRect().top - top) * 10) / 10 : NaN)
          if (soon() === 0 || tops.length > 6_000) done({ id, tops, waited })
          else requestAnimationFrame(() => after(look))
        }
        look()
      }
      requestAnimationFrame(settle)
    }), paneSel)
    const moved = still.tops.filter((y) => !(Math.abs(y - still.tops[0]!) <= 1))
    console.log('THREADS STILL ' + JSON.stringify({ frames: still.tops.length, waited: still.waited, first: still.tops[0], last: still.tops.at(-1), moved: moved.length }))
    expect(still.waited, 'cards were still to come when the scroll stopped').toBeGreaterThan(0)
    expect(moved, `the row read stands still while the cards around it draw: ${JSON.stringify(still.tops.slice(0, 40))}`).toEqual([])

    // He writes in a card far down the list and goes on writing as he presses Time: every key lands in
    // that card's field there, though the cards around it are still to come.
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 60_000 })
    const far = cards.nth(12)
    const id = (await far.getAttribute('data-thread-id'))!
    await far.locator('[data-testid="org-thread-reply-key"], textarea').first().click({ timeout: 15_000 })
    await page.keyboard.type('Half a')
    await pane.getByTestId('org-threads-view-time').click()
    expect(await pane.locator(SOON).count(), 'most cards are still to come').toBeGreaterThan(OPEN / 2)
    await page.keyboard.type(' sentence, then the rest', { delay: 60 })
    await expect(pane.locator(`[data-thread-id="${id}"] textarea`).first()).toHaveValue('Half a sentence, then the rest')
    // Back to the List with nothing typed since, and once more by the Tree, which draws no field: what he
    // types next, with no click in the field, still goes on in it.
    let words = 'Half a sentence, then the rest'
    for (const way of [['time', 'list'], ['time', 'list'], ['tree', 'list'], ['tree', 'time']] as const) {
      await pane.getByTestId(`org-threads-view-${way[0]}`).click()
      await page.waitForTimeout(1_200)
      await pane.getByTestId(`org-threads-view-${way[1]}`).click()
      await page.keyboard.type(' on', { delay: 60 })
      words += ' on'
      await expect(pane.locator(`[data-thread-id="${id}"] textarea`).first(), `typed on after ${way.join(' and ')}`).toHaveValue(words)
    }
  } finally {
    await release(request)
  }
})
