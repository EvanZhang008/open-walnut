/**
 * A review card's click restyles what it changes, not the chat's paragraphs (Chromium). On the heavy
 * Home's first chat in full screen, a click on a review card's head opens its question's card: React
 * puts the card layer into .session-history and takes the review card's reply box out. With the topic
 * bubbles' bare `.topic-msg-bubble .markdown-body p + p` in the app CSS, each such insert or removal
 * made Chrome put one invalidation set naming every <p> on .session-history: 389 paragraphs at 306
 * rows (2026-12-22). A sibling rule whose left side names no class, id or attribute goes into a set
 * for the whole document, wherever it is scoped (tests/web/css-has-invalidation-ratchet.test.ts,
 * shape 2); the rule now reads `p.md-para + p`.
 *
 * The set is put on a parent only when its children are tested by a `+` or `~` rule. Until
 * 38f7954568 `[data-leaving][data-covers] ~ *` tested every element's siblings, .session-history's
 * too; it now asks for a covering list's children, so this click restyles no paragraph on that
 * trunk even with the bare rule. This holds the chat's click to 0 either way; the class guard on
 * the CSS is tests/web/css-has-invalidation-ratchet.test.ts.
 *
 * Read from Chrome's own trace of the click's task (invalidationTracking), counts only, no time: no
 * invalidation set matches a <p>. The `:has()` invalidations scheduled on the panel are logged, not
 * held here.
 */
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { openHeavyHome, rest } from './click-draws-page'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { serveProductionBundle } from './production-bundle'

test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(300_000)

type Data = Record<string, unknown> & { invalidationList?: Array<{ id: string; tagNames?: string[] }> }
type Ev = { name: string; ph: string; ts: number; dur?: number; tid: number; pid: number; args?: { data?: Data } }

test('a review card clicked in full screen restyles none of the chat\'s paragraphs', async ({ page, browser, browserName }, info) => {
  test.skip(browserName !== 'chromium', "Chrome's own trace of the click")
  await serveProductionBundle(page)
  await openHeavyHome(page)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${HEAVY_HOME_SESSIONS[0]}"]`)
  const history = panel.locator('.session-history')
  await expect(panel.locator('.session-panel-expand')).toBeVisible({ timeout: 30_000 })
  await panel.locator('.session-panel-expand').click()
  await expect(panel).toHaveClass(/open-walnut-fullscreen/)
  await expect(panel.locator('.thread-review-head').first()).toBeAttached({ timeout: 30_000 })
  await rest(page)
  // A head under the pointer where it will press (rows coming in above move it).
  const headAt = () => panel.evaluate((p) => {
    for (const el of Array.from(p.querySelectorAll<HTMLElement>('.thread-review-head'))) {
      const r = el.getBoundingClientRect()
      const x = r.left + Math.min(40, r.width / 2)
      const y = r.top + r.height / 2
      if (y > 120 && y < innerHeight - 120 && document.elementFromPoint(x, y)?.closest('.thread-review-head') === el) return { x, y }
    }
    return null
  })
  await expect.poll(async () => {
    if (await headAt()) return true
    await history.hover()
    await page.mouse.wheel(0, -400)
    return false
  }, { timeout: 30_000, message: 'a review card head on screen' }).toBe(true)
  await rest(page)
  const at = (await headAt())!
  await page.mouse.move(at.x, at.y)
  const path = info.outputPath('click-trace.json')
  await browser.startTracing(page, { path, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking'] })
  await page.mouse.down()
  await page.mouse.up()
  await expect(panel.locator('.thread-card')).toBeVisible()
  await rest(page)
  await browser.stopTracing()

  const evs = (JSON.parse(readFileSync(path, 'utf8')) as { traceEvents: Ev[] }).traceEvents
  const click = evs.find((e) => e.name === 'EventDispatch' && e.args?.data?.type === 'click')
  expect(click, 'the click in the trace').toBeTruthy()
  const task = evs.filter((e) => e.name === 'RunTask' && e.tid === click!.tid && e.pid === click!.pid && e.ts <= click!.ts && e.ts + (e.dur ?? 0) >= click!.ts + (click!.dur ?? 0))
    .sort((a, b) => (a.dur ?? 0) - (b.dur ?? 0))[0]
  expect(task, 'the task that ran the click').toBeTruthy()
  const inTask = evs.filter((e) => e.tid === task!.tid && e.pid === task!.pid && e.ts >= task!.ts && e.ts <= task!.ts + (task!.dur ?? 0))
  const node = (e: Ev) => String(e.args?.data?.nodeName ?? '')
  const onPanel = (n: string) => /class='(session-panel-body|session-panel( [^']*)?)'/.test(n)
  const hasSchedules = inTask.filter((e) => e.name === 'ScheduleStyleInvalidationTracking' && e.args?.data?.changedPseudo === 'has' && onPanel(node(e)))
  const paragraphs = inTask.filter((e) => e.name === 'StyleInvalidatorInvalidationTracking' && String(e.args?.data?.reason ?? '').startsWith('Invalidation set matched')
    && /^P\b/.test(node(e)))
  const rows = await history.evaluate((h) => h.querySelectorAll('[data-msg-index], [data-message-id]').length)
  console.log(`REVIEW-CLICK-PARAGRAPHS ${JSON.stringify({ rows, hasSchedulesOnThePanel: hasSchedules.length, paragraphsRestyledBySets: paragraphs.length })}`)
  // The trace saw the click's own invalidations (the card's attributes, its layer put in), so a 0 below is read, not missed.
  expect(inTask.filter((e) => e.name === 'StyleInvalidatorInvalidationTracking').length, 'the click task\'s invalidations are in the trace').toBeGreaterThan(0)
  expect(paragraphs.length, 'no invalidation set restyles a paragraph of the chat in the click').toBe(0)
})
