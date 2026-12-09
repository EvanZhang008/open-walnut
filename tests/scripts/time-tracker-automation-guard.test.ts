/**
 * A browser spec that reads what the page's time tracker banked opts the tracker in. Under
 * Playwright navigator.webdriver is set, and the tracker does not install unless localStorage
 * `walnut.time.allowAutomation` is '1' (web/src/utils/time-tracking.ts, since 2026-08-30, when
 * overnight UI checks banked hours of fake "your day"). A spec without it waits for human time
 * that can never come: action-cards-and-time.spec.ts sat in the known failures that way,
 * "the 30s heartbeat flush should have recorded human time for the task".
 *
 * What counts as reading the tracker: the banked human time (`humanMs`, /api/time/summary), or
 * the page's own heartbeat requests observed (waitForRequest / on('request') with
 * /api/time/heartbeats). A spec that posts heartbeats itself through page.request needs no tracker.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const OPT_IN = 'walnut.time.allowAutomation'

export function readsTracker(text: string): boolean {
  if (/\bhumanMs\b|\/api\/time\/summary/.test(text)) return true
  return /\/api\/time\/heartbeats/.test(text) && /waitForRequest\(|\.on\(\s*['"]request['"]/.test(text)
}

describe('time tracker opt-in in browser specs', () => {
  it('every spec that reads the tracker sets walnut.time.allowAutomation', () => {
    const files = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.spec.ts'))
    const readers = files.filter((f) => readsTracker(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(readers, 'the specs that read the tracker are found').toEqual(expect.arrayContaining([
      'action-cards-and-time.spec.ts', 'time-tracking-views.spec.ts',
    ]))
    const missing = readers.filter((f) => !fs.readFileSync(path.join(DIR, f), 'utf8').includes(OPT_IN))
    expect(missing, `set localStorage '${OPT_IN}' = '1' in an addInitScript before the page loads`).toEqual([])
  })

  it('tells a tracker reader from a spec that posts heartbeats itself', () => {
    expect(readsTracker("const t = await taskDayTime(request, id); expect(t.humanMs).toBeGreaterThan(0)")).toBe(true)
    expect(readsTracker("await request.get('/api/time/summary')")).toBe(true)
    expect(readsTracker("page.on('request', (r) => r.url().includes('/api/time/heartbeats'))")).toBe(true)
    expect(readsTracker("await page.request.post(`${base()}/api/time/heartbeats`, { data })")).toBe(false)
  })
})
