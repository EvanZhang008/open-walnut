/**
 * The outline over a transcript LONGER than the panel's lazy tail.
 *
 * The panel loads the newest HISTORY_TAIL_LIMIT (400) rows; the fixture here has 460.
 * A pin on one of the first rows is therefore a pin whose message is NOT loaded, and
 * two things were wrong about it (reported 2026-09-18, with a screenshot of the rail):
 *
 *  · it sorted LAST. The outline claims transcript order, and a two-day-old pin sat
 *    under a pin made an hour ago ("the activator one is really the later one");
 *  · its row was dead: the jump found no such message in the loaded array and
 *    silently returned.
 *
 * Now it is placed by its message's timestamp (before the whole loaded window, in
 * this case), its time label carries the DATE because a bare "3:08 PM" on another
 * day's row is what made the order look impossible, and clicking it loads the full
 * history and lands on the row.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { openOutline } from './outline-helpers'
import { taskRowFromSearch } from './home-search-open'
import { openAllTurnFolds } from './turn-fold-helpers'

const SESSION_ID = 'pw-outline-window-session'
const TASK_ID = 'pw-task-outline-window'
/** Transcript uuids (test-server.ts longTranscript, prefix 0199bd): pair n is
 *  1-based, written under `…-<n-1>`. */
const replyUuid = (n: number) => `0199bd03-0000-4aaa-8bbb-${String(n - 1).padStart(12, '0')}`
/** Row 3 of 460: two days old, well outside the 400-row tail. */
const EARLY = 3
/** Row 228: inside the tail, today. */
const LATE = 228
const LAST_REPLY = 'outline filler reply 230'

async function shot(page: Page, name: string): Promise<void> {
  const dir = `/tmp/threads/e2e/${test.info().project.name}`
  await fs.mkdir(dir, { recursive: true })
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function openSession(page: Page, shows = LAST_REPLY): Promise<Locator> {
  const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  if (await panel.count() === 0) {
    const task = await taskRowFromSearch(page, SESSION_ID, TASK_ID)
    await task.locator('.todo-item-title').click()
  }
  await expect(panel).toBeVisible()
  await expect(panel.locator('.session-history')).toContainText(shows, { timeout: 30_000 })
  return panel
}

test.describe('Outline over a lazy tail', () => {
  test.setTimeout(120_000)

  test('a pin older than the loaded window sorts first, shows its date, and its jump loads the history', async ({ page, request }) => {
    // Two pins, pinned in the WRONG order on purpose (the late one first): a sort
    // by pin time would keep them this way, a sort by transcript order flips them.
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000)
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: {
        pinned_messages: [
          {
            msgId: replyUuid(LATE), role: 'assistant', label: `outline filler reply ${LATE}`,
            timestamp: new Date(Date.now() - 20_000).toISOString(),
            pinnedAt: new Date(Date.now() - 10_000).toISOString(),
          },
          {
            msgId: replyUuid(EARLY), role: 'assistant', label: `outline filler reply ${EARLY}`,
            timestamp: twoDaysAgo.toISOString(),
            pinnedAt: new Date(Date.now() - 5_000).toISOString(),
          },
        ],
      },
    })
    expect(res.ok(), await res.text()).toBe(true)

    await page.goto('/')
    await page.waitForLoadState('networkidle')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')

    // The early row is genuinely NOT loaded: it is outside the 400-row tail.
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toHaveCount(0)
    await expect(history).toContainText(`outline filler reply ${LATE}`)

    // 1. The rail reads in TRANSCRIPT order: the early (unloaded) pin first.
    const toc = panel.locator('.session-toc')
    await expect(toc.locator('.session-toc-tick')).toHaveCount(2)
    await openOutline(toc)
    const rows = toc.locator('.session-toc-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText(`reply ${EARLY}`)
    await expect(rows.nth(1)).toContainText(`reply ${LATE}`)

    // 2. The other-day row says which day; today's row is a bare clock.
    const earlyTime = (await rows.nth(0).locator('.session-toc-time').textContent()) ?? ''
    const lateTime = (await rows.nth(1).locator('.session-toc-time').textContent()) ?? ''
    expect(earlyTime, 'a row from another day carries its date').toMatch(/[A-Z][a-z]{2} \d/)
    expect(lateTime, "today's row is just the clock").not.toMatch(/[A-Z][a-z]{2} \d/)
    expect(lateTime).toMatch(/\d:\d\d/)
    await shot(page, '16-outline-unloaded-pin-first')

    // 3. Clicking the early pin is a real jump: the full history loads and the row
    //    is centred. Generous wait: the fetch is the whole 460-row transcript plus
    //    the two frames the jump chases after the rows mount.
    await rows.nth(0).click()
    const earlyRow = panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)
    await expect(earlyRow).toBeAttached({ timeout: 30_000 })
    await expect.poll(async () => history.evaluate((el, id) => {
      const box = el.getBoundingClientRect()
      const node = el.querySelector(`[data-message-id="${id}"]`)
      if (!node) return null
      const r = node.getBoundingClientRect()
      return Math.abs((r.top + r.height / 2) - (box.top + box.height / 2)) / box.height
    }, replyUuid(EARLY)), { timeout: 15_000 }).toBeLessThan(0.5)
    await shot(page, '17-outline-unloaded-pin-jump-landed')
  })

  test('Back after a jump that loaded older rows: the rows he was on, at their height', async ({ page, request }) => {
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: { pinned_messages: [{
        msgId: replyUuid(EARLY), role: 'assistant', label: `outline filler reply ${EARLY}`,
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000).toISOString(), pinnedAt: new Date().toISOString(),
      }] },
    })
    expect(res.ok(), await res.text()).toBe(true)
    await page.goto('/')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')
    const toc = panel.locator('.session-toc')
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toHaveCount(0)

    // He reads some way up from the end: a wheel, so the chat stops following it.
    await history.hover()
    await page.mouse.wheel(0, -1_500)
    /** The first message on screen and its height in the box, once two reads a frame apart agree. */
    const place = () => history.evaluate(async (el) => {
      const read = () => {
        const top = el.getBoundingClientRect().top
        const row = [...el.querySelectorAll('[data-message-id]')].find((r) => r.getBoundingClientRect().bottom > top)
        return row ? { id: row.getAttribute('data-message-id'), top: Math.round(row.getBoundingClientRect().top - top) } : null
      }
      const a = JSON.stringify(read())
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const b = read()
      return JSON.stringify(b) === a ? b : null
    })
    await openOutline(toc)
    let was: Awaited<ReturnType<typeof place>> = null
    await expect.poll(async () => { was = await place(); return was !== null }).toBe(true)

    await toc.locator('.session-toc-row').first().click()
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toBeInViewport({ timeout: 30_000 })
    await openOutline(toc)
    await toc.locator('.session-toc-back').click()
    // Measured by that row, not by the first one on screen: rows above it are drawn by now.
    await expect.poll(() => history.evaluate((el, { id, top }) => {
      const row = el.querySelector(`[data-message-id="${id}"]`)
      return row ? Math.abs(row.getBoundingClientRect().top - el.getBoundingClientRect().top - top) : null
    }, was!), { timeout: 20_000 }).toBeLessThanOrEqual(2)
  })

  // Tool calls have no message id, so a screen full of them gave Back nothing to go to: the button
  // showed, and its press moved nothing.
  for (const [name, target] of [['a reply already drawn', 'run-a-41'], ['a reply not drawn yet', 'run-a-1']] as const) {
    test(`Back to a screen that is all tool calls, from ${name}`, async ({ page, request }) => {
      const at = (i: number) => new Date(Date.UTC(2026, 10, 16, 8, 0, i)).toISOString()
      const messages: Array<Record<string, unknown>> = []
      for (let n = 0; n < 44; n++) {
        messages.push({ role: 'user', text: `run question ${n}`, timestamp: at(messages.length), msgId: `run-u-${n}` })
        if (n === 40) {
          for (let c = 0; c < 60; c++) {
            messages.push({
              role: 'assistant', text: '', timestamp: at(messages.length), msgId: `run-c-${c}`,
              tools: [{ name: 'Bash', toolUseId: `run-tool-${c}`, input: { command: `echo step ${c}` }, result: `step ${c}` }],
            })
          }
        }
        messages.push({ role: 'assistant', text: `run answer ${n}\n\n${'A line of the answer. '.repeat(40)}`, timestamp: at(messages.length), msgId: `run-a-${n}` })
      }
      await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
        const streams = new URL(route.request().url()).searchParams.get('source') === 'streams'
        await route.fulfill({ json: { messages, total: messages.length, ...(streams ? { firstPaintSource: 'snapshot' } : { cursor: messages.length }) } })
      })
      const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
        data: { pinned_messages: [{ msgId: target, role: 'assistant', label: 'the pin', timestamp: at(0), pinnedAt: new Date().toISOString() }] },
      })
      expect(res.ok(), await res.text()).toBe(true)
      await page.goto('/')
      const panel = await openSession(page, 'run answer 43')
      const history = panel.locator('.session-history')
      await openAllTurnFolds(panel)
      await panel.getByRole('button', { name: 'Ran 60 commands', exact: true }).click()

      // Up into the middle of the calls: only calls on screen, no row with a message id.
      const call = panel.getByText('echo step 30', { exact: false }).first()
      await history.hover()
      await expect(async () => {
        const [row, box] = [await call.boundingBox(), (await history.boundingBox())!]
        const off = row ? row.y - (box.y + box.height / 2) : -400
        if (Math.abs(off) > 60) await page.mouse.wheel(0, Math.max(-400, Math.min(400, off)))
        expect(Math.abs(off)).toBeLessThanOrEqual(60)
      }).toPass({ timeout: 30_000 })
      const toc = panel.locator('.session-toc')
      await openOutline(toc)
      const topOf = () => call.evaluate((el) => el.getBoundingClientRect().top - el.closest('.session-history')!.getBoundingClientRect().top)
      let was = await topOf()
      await expect.poll(async () => { const before = was; was = await topOf(); return was - before }).toBe(0)
      expect(await history.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return [...el.querySelectorAll('[data-message-id]')].filter((r) => {
          const b = r.getBoundingClientRect()
          return b.height > 0 && b.bottom > box.top && b.top < box.bottom
        }).length
      }), 'no row with a message id is on screen').toBe(0)

      await toc.locator('.session-toc-row').first().click()
      await expect(panel.locator(`[data-message-id="${target}"]`)).toBeInViewport({ timeout: 30_000 })
      await expect(call).not.toBeInViewport()
      await openOutline(toc)
      await toc.locator('.session-toc-back').click()
      await expect(call).toBeInViewport({ timeout: 20_000 })
      await expect.poll(async () => Math.abs(await topOf() - was)).toBeLessThanOrEqual(2)
    })
  }
})
