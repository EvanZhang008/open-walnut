/**
 * A task's Threads view opens at once on a page as heavy as the user's (2026-12-11: in the Mac app,
 * view-open:threads took 500 to 1,600 ms to its first frame, 27 opens in three days, every one over
 * 300 ms; the user: "every click almost need like 1s", "show waht every u can show").
 *
 * The task keeps 40 open threads, each his request answered and followed up, and 150 closed ones
 * (his own lists hold 93 to 215 threads, 15 to 32 open), opened beside four long working chats
 * (heavy-page-fixture.ts), with every experiment off and on (his Mac app runs every_experiment).
 *
 *  1. The click's work before its first frame (the click dispatched in the page, and the style and
 *     layout it leaves, timed in the page) is within the paint budget grown by how much slower this
 *     machine draws a fixed reference (cpu-reference.ts), on every open, the first with the view's
 *     code and threads not read yet included.
 *  2. The first frame lists every open thread, its first cards drawn whole and the rest as their
 *     title (or who asked, on the new screen) until they draw; a few frames later every card is.
 *
 * Before (2026-12-11, 30 open threads, scaled to the reference machine): 86 to 104 ms with every
 * experiment on, every card made, styled and laid out in the click's frame. After
 * (web/src/components/org/cards-soon.tsx): 26 to 36, the first six cards in the click's frame and
 * three a frame after.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { longTaskBudget, referenceDrawMs } from './cpu-reference'
import { pinPageFlags } from './page-flags'
import { call, removeMade, taskWithThreads } from './threads-view-search-helpers'

test.use({ viewport: { width: 1600, height: 900 } })
test.describe.configure({ mode: 'serial' })
test.setTimeout(600_000)

const OPEN = 40
const CLOSED = 150
const ROUNDS = 2
const made: string[] = []
let lead = { id: '', sid: '', title: '' }

/** An answer as long as a real one: paragraphs, a list, a code block and a table. */
function answer(n: number): string {
  const para = (k: number) => `Part ${k} of answer ${n}: the north bed gets morning light only, so the plan moves the tomatoes to the south bed and keeps the lettuce and the herbs here, where the shade helps them through the hot weeks. The soil came back a little acid, so a light dressing of lime goes on before the next planting.`
  return [`## Answer ${n}`, para(1), para(2), '', '- Move the tomatoes to the south bed', '- Lime the north bed first', '- Keep the herbs where they are', '', '```ts', `const bed${n} = { side: 'north', light: 'morning' }`, '```', '', para(3), '| Bed | Light |', '|---|---|', '| North | morning |', '| South | full |'].join('\n')
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(900_000)
  lead = await taskWithThreads(request, `Garden plan ${Date.now().toString(36)}`, made)
  const url = `/api/v1/tasks/${lead.id}/threads`
  for (let i = 0; i < OPEN + CLOSED; i++) {
    // His words, filed as an import files them (no turn of the session), then answered.
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', url, { text: `What should happen with bed ${i} this season, given its light and soil?` })
    await call(request, 'patch', `${url}/${thread.id}`, { title: `Bed ${i} this season`, reply: answer(i), state: 'answered' })
    for (let k = 1; i < OPEN && k < ROUNDS; k++) {
      await call(request, 'post', url, { text: `And for bed ${i}: the compost before or after the lime? (${k})`, thread: thread.id })
      await call(request, 'patch', `${url}/${thread.id}`, { reply: answer(i * 10 + k), state: 'answered' })
    }
    if (i >= OPEN) await call(request, 'patch', `${url}/${thread.id}`, { close: 'acked' })
  }
})

test.afterAll(async ({ request }) => { await removeMade(request, made) })

/** Every open thread the pane lists: its card, its stand-in, or (the new screen) its row. */
const SHOWN = '[data-testid="org-thread"], [data-testid="org-thread-soon"], [data-testid="org-request-thread"]'
const WHOLE = '[data-testid="org-thread"], [data-testid="org-request"]'
const SOON = '[data-testid="org-thread-soon"], [data-testid="org-request-soon"]'

/**
 * The click dispatched in the page, and the style and layout it leaves: a floor of the main thread's
 * work before its first frame (React renders a click's update in a microtask after the event). And
 * what `pane` holds right after it: what that first frame shows.
 */
async function openCounted(target: Locator, pane: string): Promise<{ ms: number; shown: number; whole: number; soon: number }> {
  return target.evaluate(async (el, sel) => {
    void document.body.offsetHeight
    const t0 = performance.now()
    ;(el as HTMLElement).click()
    await new Promise<void>((r) => queueMicrotask(r))
    void document.body.offsetHeight
    const ms = Math.round(performance.now() - t0)
    const root = document.querySelector(sel.pane)
    const n = (q: string) => root?.querySelectorAll(q).length ?? 0
    return { ms, shown: n(sel.shown), whole: n(sel.whole), soon: n(sel.soon) }
  }, { pane, shown: SHOWN, whole: WHOLE, soon: SOON })
}

const clickCost = async (target: Locator): Promise<number> => (await openCounted(target, 'body')).ms

async function openHeavyHome(page: Page): Promise<Locator> {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [lead.sid, ...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]!])
  await loadHome(page)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${lead.sid}"]`)
  await expect(panel.locator('.markdown-body').first()).toBeVisible({ timeout: 30_000 })
  // Each chat's window fully drawn (it grows a step a frame), then boot's own work settles.
  await page.waitForTimeout(4_000)
  return panel
}

for (const every of [false, true]) test(`a task's Threads view opens within the paint budget beside heavy chats${every ? ', every experiment on' : ''}`, async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'WebKit is measured by hand first (the task notes)')
  await pinPageFlags(page, { every_experiment: every })
  const panel = await openHeavyHome(page)
  const chip = panel.getByTestId('session-threads-chip')
  const pane = panel.getByTestId('session-threads-pane')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  const open: number[] = []
  const close: number[] = []
  // The first open loads the view's code and reads the threads; the cards come with the read.
  open.push(await clickCost(chip))
  await expect(pane).toBeVisible({ timeout: 30_000 })
  await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 15_000 })
  const drawn = await pane.locator(SHOWN).count()
  close.push(await clickCost(chip))
  await expect(pane).toHaveCount(0)
  await page.waitForTimeout(800)
  const firstFrame: Array<{ shown: number; whole: number; soon: number }> = []
  for (let i = 0; i < 3; i++) {
    const { ms, ...seen } = await openCounted(chip, `${REAL_PANEL}[data-session-id="${lead.sid}"] [data-testid="session-threads-pane"]`)
    open.push(ms)
    firstFrame.push(seen)
    await expect(pane.locator(SOON)).toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(800)
    close.push(await clickCost(chip))
    await expect(pane).toHaveCount(0)
    await page.waitForTimeout(800)
  }
  const reference = await referenceDrawMs(page, () => page.evaluate(() => performance.now()))
  const budget = longTaskBudget(100, reference)
  const facts = JSON.stringify({ browserName, every, open, close, drawn, firstFrame, reference, budget })
  console.log('THREADS OPEN ' + facts)
  test.info().annotations.push({ type: 'threads-open', description: facts })
  expect(drawn, `every open thread is in the view: ${facts}`).toBeGreaterThanOrEqual(OPEN)
  for (const f of firstFrame) {
    expect(f.shown, `the first frame lists every open thread, drawn or its title: ${facts}`).toBe(drawn)
    // Its first cards whole, the rest still to come: the list is drawn a few a frame (cards-soon.tsx).
    expect(f.whole, `the first frame draws its first cards whole: ${facts}`).toBeGreaterThan(0)
    expect(f.soon, `the rest come in the frames after, not in the click's: ${facts}`).toBeGreaterThan(0)
  }
  expect(Math.max(...open), `opening the Threads view: the click's work before its first frame, ms (budget ${budget}): ${facts}`).toBeLessThanOrEqual(budget)
  expect(Math.max(...close), `closing it, ms (budget ${budget}): ${facts}`).toBeLessThanOrEqual(budget)
})
