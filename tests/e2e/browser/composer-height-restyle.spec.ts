/**
 * The composer gains or loses a line (a line break typed, a long message sent) and only the boxes
 * that read its height are styled again, the chat body and its timeline: never the Threads view
 * beside the chat, nor what the timeline's rows hold. (Chrome looks at the outer boxes of each row
 * whenever the timeline itself is styled in full, whatever changed on it.)
 *
 * The height was an inherited custom property on the panel (useHeightVar), so every element of the
 * panel was styled again for each line, and the full-screen sheet's edges (SheetWidthEdges) read the
 * panel's style in the middle of that frame, which paid for all of it at once. Counted in elements
 * from Chrome's own style passes, never in time. The same page then shows that the readers still
 * follow: the timeline pads by the composer's height and stays at its end.
 */
import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const THREADS = 16
const ROWS = 40
let task = ''

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

test.beforeAll(async ({ request }) => {
  task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Composer height ${STAMP}`, project: `Composer height ${STAMP}`, source: 'local' })).task.id
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  writeLeadThreads(walnutHome, task, Array.from({ length: THREADS }, (_, n) => ({
    id: `th-0000000c${String(n + 1).padStart(4, '0')}`, title: `Matter ${n}`, titled: true, state: 'working', createdAt: at(400 - n), updatedAt: at(200 - n),
    messages: [{ id: `tm-c${n}`, at: at(300 - n), text: `How is matter ${n} going?`, via: 'chat', sid: MOCK_SESSION_ID }],
  })))
})
test.afterAll(async ({ request }) => { if (task) await removeTask(request, task) })

/** The elements Chrome styled again while `act` ran, summed over its style passes. */
async function restyled(cdp: CDPSession, page: Page, act: () => Promise<void>): Promise<number> {
  const events: Array<{ name: string; ph: string; args?: { elementCount?: number } }> = []
  const take = (e: { value: unknown[] }) => { events.push(...e.value as typeof events) }
  cdp.on('Tracing.dataCollected', take as never)
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] }, transferMode: 'ReportEvents' })
  await act()
  // The height is written the frame after the resize, and the timeline follows it a frame later.
  await page.evaluate(() => new Promise<void>((done) => { let n = 6; const step = () => { if (n-- === 0) done(); else requestAnimationFrame(step) }; requestAnimationFrame(step) }))
  const ended = new Promise<void>((done) => cdp.once('Tracing.tracingComplete', () => done()))
  await cdp.send('Tracing.end')
  await ended
  cdp.off('Tracing.dataCollected', take as never)
  return events.filter((e) => e.name === 'UpdateLayoutTree').reduce((n, e) => n + (e.args?.elementCount ?? 0), 0)
}

/** The heights the readers hold, the composer's own, and how far the timeline is from its end. */
const heights = (panel: Locator) => panel.evaluate((p) => {
  const history = p.querySelector<HTMLElement>('.session-panel-body .session-history')!
  const composer = p.querySelector<HTMLElement>('.session-panel-input')!.offsetHeight
  return {
    composer,
    under: -parseFloat(getComputedStyle(p.querySelector('.session-panel-body')!).marginBottom),
    pad: parseFloat(getComputedStyle(history).paddingBottom) - 12,
    gap: Math.round(history.scrollHeight - history.clientHeight - history.scrollTop),
  }
})

test('a composer that gains or loses a line styles the boxes that read its height, not the panel', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', "Chrome's count of the elements a style pass visits")
  await isolateUiPrefs(page)
  await pinPageFlags(page, { chat_glass_edges: true, threads_modes: true })
  await mockSession(page, Array.from({ length: ROWS }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', text: `row ${i}\n\n- one point\n- another point\n\nand \`some code\` after it`, timestamp: at(ROWS - i), msgId: `h-${i}`,
  })), 'idle', undefined, { taskId: task, project: `Composer height ${STAMP}` })
  await page.setViewportSize({ width: 1500, height: 900 })
  await seedColumns(page, [MOCK_SESSION_ID])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(panel.locator('.session-history')).toContainText(`row ${ROWS - 1}`)
  await panel.locator('.session-panel-expand').first().click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await panel.getByTestId('session-threads-chip').click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.locator('.org-thread')).toHaveCount(THREADS)
  const box = panel.locator('.session-panel-input textarea.chat-input-textarea').first()
  await box.click()
  await expect.poll(async () => { const h = await heights(panel); return [h.under - h.composer, h.pad - h.composer, h.gap] }).toEqual([0, 0, 0])

  const cdp = await page.context().newCDPSession(page)
  const beside = await pane.locator('*').count()
  const { rows, inRows } = await panel.locator('.session-panel-body .session-history').evaluate((el) => ({ rows: el.children.length, inRows: el.querySelectorAll('*').length }))
  const outerBoxes = rows * 3
  expect(Math.min(beside, inRows), 'the page holds far more than the outer boxes of its rows').toBeGreaterThan(outerBoxes * 4)
  // The first letter also turns an empty box into a filled one, which styles more than a letter does:
  // it is typed before the count, so that a letter is what a line is held against.
  await page.keyboard.type('a')
  await expect(box).toHaveValue('a')
  const typed = await restyled(cdp, page, () => page.keyboard.type('b'))
  const before = (await heights(panel)).composer
  const grown = await restyled(cdp, page, () => page.keyboard.press('Shift+Enter'))
  await expect.poll(async () => { const h = await heights(panel); return [h.composer > before, h.under - h.composer, h.pad - h.composer, h.gap] }, 'the timeline follows a taller composer').toEqual([true, 0, 0, 0])
  const shrunk = await restyled(cdp, page, () => page.keyboard.press('Backspace'))
  await expect.poll(async () => { const h = await heights(panel); return [h.composer - before, h.under - h.composer, h.pad - h.composer, h.gap] }, 'and a shorter one').toEqual([0, 0, 0, 0])
  console.log(`[composer-height] elements styled: a letter ${typed}, a line more ${grown}, a line less ${shrunk}; the Threads view holds ${beside}, the ${rows} rows ${inRows}`)
  for (const [what, n] of [['a line more', grown], ['a line less', shrunk]] as const) {
    expect(n - typed, `${what}: neither the Threads view (${beside} elements) nor what the rows hold (${inRows}) is styled again`).toBeLessThan(outerBoxes)
  }
})
