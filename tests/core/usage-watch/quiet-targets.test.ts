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
 *   - the watch is armed all the same on one used too little;
 *   - one nobody used at all is refused, with what was used lately that is most like it, unless its setter
 *     says it is new in this ship (2026-12-27: named only, such targets were armed all the same, and 41
 *     watches in three days ended with nothing judged);
 *   - a page target reads its visits by the day too, as its verdict does;
 *   - a Too little use verdict says no failure was seen; every other verdict keeps its words;
 *   - it is told to nobody, unless it holds a new error code.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetUsageRecorderForTesting, flushUsage, recordHttp, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, markAlive, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { TARGET_RE, getWatch, listWatches, newWatch, putWatch, quietTargets, type Watch, type WatchChecks } from '../../../src/core/usage-watch/watches.js'
import { runUsageWatchAction } from '../../../src/core/usage-watch/actions.js'
import { checkDueWatches, nextOfVerdict, nothingToTell, routeDeps, stopRealUse } from '../../../src/core/usage-watch/runtime.js'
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
    expect(busy.next).toContain('a pass or a failure comes here (too little use tells nobody')
  })

  it('one nobody used last week is refused with what was used instead, of every kind; new in this ship, it is armed', async () => {
    await week(30)
    const set = (targets: string[], more: Record<string, unknown> = {}) => runUsageWatchAction({ action: 'set', targets, check_after: '24h', ...more }, ctx) as Promise<Record<string, any>>
    // The page asks /api/v1/skills: /api/skills is served too, and nobody calls it.
    const refused: Record<string, { unused: string; instead: string }> = {
      op: { unused: 'op:skill_write', instead: 'op:skill_read' },
      route: { unused: 'route:GET /api/v1/skills/:dirName', instead: 'route:GET /api/v1/skills' },
      page: { unused: 'page:org', instead: 'page:home' },
    }
    expect(Object.keys(refused).sort()).toEqual(Object.keys(EXAMPLES).sort())
    for (const { unused, instead } of Object.values(refused)) {
      const err = await set(['op:task_get', unused]).then(() => null, (e: Error & { code?: string }) => e)
      expect(err, unused).toMatchObject({ code: 'unused_target', status: 409 })
      expect(err!.message).toContain(`Not armed: nobody used ${unused} in the last 7 days`)
      expect(err!.message).toContain(`used lately: ${instead}`)
      expect(err!.message).toContain(`"new_targets":["${unused}"]`)
      expect(err!.message).not.toContain('op:task_get in the last')
    }
    expect(listWatches({ states: ['watching'] })).toEqual([])
    // Several at once: each has its own suggestion.
    const all = await set(Object.values(refused).map((r) => r.unused)).then(() => '', (e: Error) => e.message)
    for (const { instead } of Object.values(refused)) expect(all).toContain(instead)
    // Another method of the route is used: named too, after its own.
    await expect(set(['route:POST /api/v1/skills'])).rejects.toThrow('route:GET /api/v1/skills')
    // A tool Walnut does not have is never "new".
    const known = { ...ctx, toolKnown: (name: string) => name !== 'tasksend' }
    await expect(runUsageWatchAction({ action: 'set', targets: ['op:tasksend'], new_targets: ['op:tasksend'] }, known)).rejects.toMatchObject({ code: 'bad_target' })
    // A tool tried a moment ago, still in memory, is used.
    recordOpCall({ op: 'board_post', client: 'mcp', cls: 'ok', size: 200, overLimit: false, ms: 20, now: NOW - 30_000 })
    await expect(set(['op:board_post'])).resolves.toBeTruthy()
    // Named new, yet used: still said to be too quiet.
    expect((await set(['op:skill_read'], { new_targets: ['op:skill_read'] })).outcome).toContain('Too quiet to judge: op:skill_read')
    const fresh = await set(['op:task_get', 'op:skill_write'], { new_targets: ['op:skill_write'] })
    expect(fresh.watch.targets).toEqual(['op:task_get', 'op:skill_write'])
    expect(fresh.outcome).not.toContain('Too quiet')
    // A new store (less than a day recorded) refuses nothing: it cannot know.
    await expect(runUsageWatchAction({ action: 'set', targets: ['op:skill_write'] }, { ...ctx, now: NOW - 6 * DAY - 20 * H })).resolves.toBeTruthy()
  })
})

describe('a verdict asks what it found', () => {
  /** A watch at its last check, on a tool called `uses` times in it, `code` its last call's failure; whom its verdict told. */
  async function ended(uses: number, last: { cls: 'error' | 'refused'; code: string } | null, o: { checks?: WatchChecks; recorded?: number } = {}): Promise<{ w: Watch; told: string[] }> {
    // The server recorded every minute of it, or the first `recorded` ones.
    for (let m = 0; m < (o.recorded ?? 120); m++) markAlive(NOW - 2 * H + m * 60_000)
    const w = { ...newWatch({ taskId: 't1', targets: ['op:skill_read'], checks: o.checks ?? {}, who: 'this task', createdAt: NOW - 2 * H, checkAt: NOW }), extended: true }
    putWatch(w)
    for (let i = 0; i < uses; i++) {
      const bad = i === uses - 1 ? last : null
      recordOpCall({ op: 'skill_read', client: 'mcp', cls: bad?.cls ?? 'ok', ...(bad ? { code: bad.code } : {}), sid: 's1', size: 200, overLimit: false, ms: 20, now: NOW - H + i } as never)
    }
    flushUsage(NOW - H + 60_000)
    const told: string[] = []
    const saved = { ...routeDeps }
    Object.assign(routeDeps, {
      enabled: async () => true,
      taskInfo: async (id: string) => ({ id, title: id, complete: id === 't1', project: 'Garden' }), leadOf: async () => ({ id: 'lead', title: 'Lead' }),
      deliver: async (to: string, text: string) => { told.push(`${to}: ${text}`); return { ok: true, detail: 'told' } },
    })
    try {
      await checkDueWatches(NOW + 1)
    } finally {
      Object.assign(routeDeps, saved)
    }
    return { w: getWatch(w.id)!, told }
  }

  it('too little use wakes nobody, a new code of a refusal or of wrong arguments included; a failure of Walnut\'s own is told', async () => {
    const quiet = await ended(3, null)
    expect(quiet.w).toMatchObject({ state: 'too_little_use', told: 'kept on the Real Use page: too little use, nothing failed' })
    expect(quiet.told).toEqual([])
    // 2027-01-01: five such notes in ten hours woke the lead, each on a code like self_send.
    for (const cls of ['refused', 'bad_args'] as const) {
      const theirs = await ended(3, { cls, code: `brand_new_${cls}` })
      expect(theirs.w, cls).toMatchObject({ state: 'too_little_use', result: [{ callerSide: { newCodes: expect.arrayContaining([`brand_new_${cls}`]) } }] })
      expect(theirs.told, cls).toEqual([])
    }
    const failure = await ended(3, { cls: 'error', code: 'internal' })
    expect(failure.w.state).toBe('failed')
    expect(failure.told).toEqual([expect.stringContaining('op:skill_read: 12 uses, failures 8.3% over 5% (internal 1 time); new error code: internal 1 time')])
  })

  it('a note says nothing of refusals by design and wrong arguments: the watch keeps them', async () => {
    const r = await ended(30, { cls: 'refused', code: 'brand_new_rule' })
    expect(r.w).toMatchObject({ state: 'passed', result: [{ callerSide: { refused: 1, newCodes: ['brand_new_rule'] } }] })
    const failed = await ended(3, { cls: 'error', code: 'internal' })
    expect(failed.told).toHaveLength(1)
    expect(failed.told[0]).not.toMatch(/refused|brand_new_rule/)
  })

  it('a failure within its limit, on a target with enough use, wakes nobody for a quiet target beside it', () => {
    const judged = { target: 'op:task_create', uses: 151, ok: true, notes: [], failPct: 0.7, faults: { start_failed: 1 } }
    const quiet = { target: 'op:task_move', uses: 15, ok: true, notes: [], failPct: 0 }
    expect(nothingToTell({ state: 'too_little_use', checks: {}, result: [judged, quiet] })).toBe(true)
    expect(nothingToTell({ state: 'too_little_use', checks: { min_uses: 200 }, result: [judged, quiet] })).toBe(false)
  })

  it('a failure under the rate it may have, of a code it had before, is told too: something did fail', async () => {
    recordOpCall({ op: 'skill_read', client: 'mcp', cls: 'error', code: 'internal', size: 200, overLimit: false, ms: 20, now: NOW - 2 * DAY })
    flushUsage(NOW - 2 * DAY + 60_000)
    const r = await ended(50, { cls: 'error', code: 'internal' }, { checks: { min_uses: 100 } })
    expect(r.w.state).toBe('too_little_use')
    expect(r.told).toEqual([expect.stringMatching(/2% failed \(internal 1 time\)[\s\S]*Walnut itself failed: op:skill_read internal 1 time in 50 uses\./)])
  })

  it('too few uses with a tenth of the time unrecorded is Unknown, and told: nobody knows it was quiet', async () => {
    const r = await ended(3, null, { recorded: 60 })
    expect(r.w.state).toBe('unknown')
    expect(r.told).toHaveLength(1)
  })

  it('too little use names nothing to fix; every other verdict keeps its words', () => {
    expect(nextOfVerdict({ state: 'too_little_use' })).toMatch(/^No failure was seen and nothing was judged/)
    expect(nextOfVerdict({ state: 'too_little_use' })).not.toMatch(/fix what it names/)
    expect(nextOfVerdict({ state: 'passed' })).toBe('Nothing to do.')
    for (const state of ['failed', 'unknown'] as const) expect(nextOfVerdict({ state })).toMatch(/fix what it names, ship, and arm a new watch/)
  })

  it('every verdict told reads its next step there', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/usage-watch/runtime.ts'), 'utf8')
    expect(src.match(/fix what it names, ship, and arm a new watch/g)).toHaveLength(1)
    expect(src).toMatch(/\n {4}nextOfVerdict\(w\),\n/)
  })
})
