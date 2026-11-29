/**
 * A watch armed on a target real use is too quiet to judge says so when it is armed, and its verdict
 * asks nothing to be fixed (core/usage-watch/watches.ts quietTargets, actions.ts set, runtime.ts
 * nextOfVerdict).
 *
 * 2026-11-28: four watches of one task ended "No use, cannot judge" days after they were armed, on
 * routes the phone or a sign-in page calls a few times a week, and each verdict told the task to fix
 * what it names, ship and arm a new watch: nothing had failed. Pinned:
 *   - set names each target whose last week, at that rate, gives fewer uses by the watch's last check
 *     (its check time and once more as long again) than a verdict needs, of every target kind;
 *   - a busy target, or a quiet one given a long enough check_after or a low enough min_uses, is not named;
 *   - the watch is armed all the same (a target new in this ship has no week behind it);
 *   - a page target reads its visits by the day too, as its verdict does;
 *   - a Too little use verdict says no failure was seen; every other verdict keeps its words.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetUsageRecorderForTesting, flushUsage, recordHttp, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { TARGET_RE, getWatch, quietTargets } from '../../../src/core/usage-watch/watches.js'
import { runUsageWatchAction } from '../../../src/core/usage-watch/actions.js'
import { nextOfVerdict, stopRealUse } from '../../../src/core/usage-watch/runtime.js'
import { flushVisitsNow, recordVisits, setPageVisitsFileForTesting } from '../../../src/core/page-visits.js'

const ROOT = path.resolve(__dirname, '../../..')
const H = 3_600_000
const NOW = Date.parse('2026-11-28T10:00:00Z')
const DAY = 24 * H
let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-targets-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  setPageVisitsFileForTesting(path.join(dir, 'page-visits.json'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  stopRealUse()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  setPageVisitsFileForTesting(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A week of use: per day, `busy` calls of task_get and GET /api/tasks/:id, one of the quiet ones. */
async function week(busy: number): Promise<void> {
  for (let d = 0; d < 7; d++) {
    const at = NOW - 7 * DAY + d * DAY + H
    // Recorded from the hour of the first call on.
    flushUsage(at)
    for (let i = 0; i < busy; i++) {
      recordOpCall({ op: 'task_get', client: 'mcp', cls: 'ok', size: 200, overLimit: false, ms: 20, now: at + i })
      recordHttp({ method: 'GET', template: '/api/tasks/:id', status: 200, ms: 20, waits: false, now: at + i })
    }
    recordOpCall({ op: 'skill_read', client: 'mcp', cls: 'ok', size: 200, overLimit: false, ms: 20, now: at })
    recordHttp({ method: 'GET', template: '/api/v1/skills', status: 200, ms: 20, waits: false, now: at })
    for (let i = 0; i < busy; i++) await recordVisits(['page:home'], new Date(at + i * 60_000))
    flushUsage(at + 2 * H)
  }
  await flushVisitsNow()
}

const ctx = { callerTask: 't1', taskInfo: async (id: string) => ({ id, title: id, complete: false }), now: NOW }

describe('a target too quiet to judge is named when the watch is armed', () => {
  // One busy and one quiet example per target kind the watch takes (TARGET_RE): a new kind fails here.
  const EXAMPLES: Record<string, { busy: string; quiet: string }> = {
    op: { busy: 'op:task_get', quiet: 'op:skill_read' },
    route: { busy: 'route:GET /api/tasks/:id', quiet: 'route:GET /api/v1/skills' },
    page: { busy: 'page:home', quiet: 'page:org' },
  }

  it('of every kind, at last week\'s rate over the watch\'s whole span', async () => {
    const kinds = [...TARGET_RE.source.matchAll(/(?:\^\(|\|)([a-z]+):/g)].map((m) => m[1]!)
    expect(kinds.sort()).toEqual(Object.keys(EXAMPLES).sort())
    await week(30)
    const targets = Object.values(EXAMPLES).flatMap((e) => [e.busy, e.quiet])
    // A day's watch is judged on up to two days: 30 a day is plenty, one a day is 0 by then (2 / 7 of 7).
    const quiet = await quietTargets(targets, {}, DAY, NOW)
    expect(quiet.map((q) => q.target).sort()).toEqual(Object.values(EXAMPLES).map((e) => e.quiet).sort())
    expect(quiet.find((q) => q.target === 'op:skill_read')).toEqual({ target: 'op:skill_read', uses: 7, days: 7, expected: 2, needs: 20 })
    // A page needs one visit: page:org was never opened.
    expect(quiet.find((q) => q.target === 'page:org')).toMatchObject({ uses: 0, expected: 0, needs: 1 })
    // Long enough, or a low enough bar: judged, so not named.
    expect(await quietTargets(['op:skill_read'], {}, 14 * DAY, NOW)).toEqual([])
    expect(await quietTargets(['op:skill_read'], { min_uses: 2 }, DAY, NOW)).toEqual([])
  })

  it('reads the part of the week the store recorded, and nothing with less than a day behind it', async () => {
    // Recorded from three days back only: one call a day of three days is a rate of one a day.
    for (let d = 0; d < 3; d++) {
      const at = NOW - 3 * DAY + d * DAY + H
      flushUsage(at)
      recordOpCall({ op: 'skill_read', client: 'mcp', cls: 'ok', size: 200, overLimit: false, ms: 20, now: at })
      flushUsage(at + H)
    }
    expect(await quietTargets(['op:skill_read'], {}, DAY, NOW)).toEqual([{ target: 'op:skill_read', uses: 3, days: 3, expected: 2, needs: 20 }])
    // Less than a day recorded (a new install): no rate to read, nothing named.
    expect(await quietTargets(['op:skill_read'], {}, DAY, NOW - 3 * DAY + 20 * H)).toEqual([])
    // A page known only by its days (before page rows were kept by the hour) reads them, as its verdict does.
    const days = { visitDays: (key: string) => (key === 'page:home' ? { '2026-11-26': 5 } : undefined) }
    expect(await quietTargets(['page:home'], {}, DAY, NOW, days)).toEqual([])
    expect(await quietTargets(['page:home'], {}, DAY, NOW)).toMatchObject([{ target: 'page:home', uses: 0 }])
  })

  it('set arms the watch all the same, names the quiet targets with their numbers and what to do', async () => {
    await week(30)
    const quiet = await runUsageWatchAction({ action: 'set', targets: ['op:task_get', 'route:GET /api/v1/skills'], check_after: '24h' }, ctx) as Record<string, any>
    expect(getWatch(quiet.watch.id)?.state).toBe('watching')
    expect(quiet.outcome).toContain('Too quiet to judge: route:GET /api/v1/skills had 7 uses in the last 7 days, about 2 by its last check (it needs 20)')
    expect(quiet.outcome).not.toContain('op:task_get had')
    expect(quiet.quiet).toEqual([{ target: 'route:GET /api/v1/skills', uses: 7, days: 7, expected: 2, needs: 20 }])
    expect(quiet.next).toContain(`"action":"drop","id":"${quiet.watch.id}"`)
    // Never a lower bar: a watch that passes on one use judged nothing either.
    expect(quiet.next).not.toMatch(/min_uses/)
    const busy = await runUsageWatchAction({ action: 'set', targets: ['op:task_get'], check_after: '24h' }, ctx) as Record<string, any>
    expect(busy.quiet).toBeUndefined()
    expect(busy.outcome).not.toContain('Too quiet')
    expect(busy.next).toBe('An alarm on these targets comes to this task until then; at the check time each target is judged and the result comes here.')
  })
})

describe('a verdict asks what it found', () => {
  it('too little use names nothing to fix; every other verdict keeps its words', () => {
    expect(nextOfVerdict('too_little_use')).toMatch(/^No failure was seen and nothing was judged/)
    expect(nextOfVerdict('too_little_use')).not.toMatch(/fix what it names/)
    expect(nextOfVerdict('passed')).toBe('Nothing to do.')
    for (const state of ['failed', 'unknown'] as const) expect(nextOfVerdict(state)).toMatch(/fix what it names, ship, and arm a new watch/)
  })

  it('every verdict told reads its next step there', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/usage-watch/runtime.ts'), 'utf8')
    expect(src.match(/fix what it names, ship, and arm a new watch/g)).toHaveLength(1)
    expect(src).toMatch(/\n {4}nextOfVerdict\(w\.state\),\n/)
  })
})
