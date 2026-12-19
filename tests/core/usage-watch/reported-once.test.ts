/**
 * A failure one watch's verdict told a task is never counted again by another watch's verdict
 * (src/core/usage-watch/reported.ts).
 *
 * 2026-12-18: one page error at 01:04:40Z ("Unable to preload CSS" at a page's start) failed three
 * page:home watches of three tasks; each verdict reopened a finished task, and each read the same
 * error (rq-cd32c20a3471). Pinned, for every kind of target a watch takes (TARGET_RE: a new kind
 * fails here until it has an example):
 *   - the second watch over the same hours does not count what the first one's told verdict failed
 *     on, and names that watch and its task;
 *   - a failure in an hour the first did not count, or more of them in the same hour, still fails it;
 *   - a verdict that reached nobody ("not told: ...") claims nothing;
 *   - a failed verdict judged before verdicts kept their hours (2026-12-19) claims what it failed on
 *     too: watch uw-7ac3bebd-48c was still armed over the 12-18 01:04:40Z error that four failed
 *     page:home verdicts had already told.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetUsageRecorderForTesting, flushUsage, recordHttp, recordOpCall, recordPageError, recordPageVisit } from '../../../src/core/usage-watch/record.js'
import { closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { TARGET_RE, judgeWatch, newWatch, putWatch, type Watch } from '../../../src/core/usage-watch/watches.js'
import { _resetBackfilledForTesting } from '../../../src/core/usage-watch/reported.js'

const T0 = Date.parse('2026-12-18T00:00:00Z')
const H = 3_600_000
let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reported-once-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  _resetBackfilledForTesting()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Recorded minute by minute from T0 to T0 + 6 h, uses and failures flushed as they come. */
function live(): void {
  for (let m = 0; m <= 6 * 60; m++) flushUsage(T0 + m * 60_000)
}

/** For each target kind: a target, its uses, and one failure of its own at `at`. */
interface Example { target: string; use: (at: number) => void; fail: (at: number) => void }

const EXAMPLES: Record<string, Example[]> = {
  op: [{
    target: 'op:task_get',
    use: (at) => { for (let i = 0; i < 9; i++) recordOpCall({ op: 'task_get', client: 'mcp', cls: 'ok', size: 200, overLimit: false, ms: 20, now: at + i }) },
    fail: (at) => recordOpCall({ op: 'task_get', client: 'mcp', cls: 'error', code: 'internal', size: 50, overLimit: false, ms: 20, now: at }),
  }],
  route: [{
    target: 'route:GET /api/tasks/:id',
    use: (at) => { for (let i = 0; i < 9; i++) recordHttp({ method: 'GET', template: '/api/tasks/:id', status: 200, ms: 10, waits: false, now: at + i }) },
    fail: (at) => recordHttp({ method: 'GET', template: '/api/tasks/:id', status: 500, ms: 10, waits: false, now: at }),
  }],
  page: [
    {
      // A place whose visits are counted (page-uses.ts).
      target: 'page:home',
      use: (at) => { for (let i = 0; i < 9; i++) recordPageVisit('page:home', at + i) },
      fail: (at) => recordPageError({ kind: 'Error in the index chunk', request: false }, at, 'page:home'),
    },
    {
      // An older target naming no place: judged by the page error kinds its words name.
      target: 'page:weird chunk',
      use: () => {},
      fail: (at) => recordPageError({ kind: 'TypeError in the weird chunk', request: false }, at, null),
    },
  ],
}

const watchOf = (taskId: string, target: string): Watch => newWatch({ taskId, targets: [target], checks: { min_uses: 1 }, who: 'this task', checkAt: T0 + 6 * H, createdAt: T0 })

/** Judged, then stored as runtime.ts stores a verdict told to its task. */
function judgeAndTell(w: Watch, told = w.taskId) {
  const v = judgeWatch(w, T0 + 6 * H)
  if (v.state !== 'extended') putWatch({ ...w, state: v.state, checkedAt: T0 + 6 * H, result: v.results, told })
  return v
}

describe('a failure is told once, whatever kind of target watched it', () => {
  it('every kind of target a watch takes has an example here', () => {
    const kinds = [...TARGET_RE.source.matchAll(/(?:\^\(|\|)([a-z]+):/g)].map((m) => m[1]!)
    expect(kinds.sort()).toEqual(Object.keys(EXAMPLES).sort())
  })

  for (const [kind, examples] of Object.entries(EXAMPLES)) {
    for (const ex of examples) {
      it(`${kind}: ${ex.target}: a second watch leaves out what the first one's told verdict failed on`, () => {
        ex.use(T0 + H + 60_000)
        ex.fail(T0 + H + 120_000)
        live()
        const first = judgeAndTell(watchOf('task-aaaa1111', ex.target))
        expect(first.state).toBe('failed')
        expect(first.results[0]!.counted?.length).toBeGreaterThan(0)
        const second = judgeWatch(watchOf('task-bbbb2222', ex.target), T0 + 6 * H)
        expect(second.state).not.toBe('failed')
        expect(second.results[0]!.notes.join('; ')).toMatch(/not counted: watch uw-[a-f0-9-]+ of task task-aaa already failed on it/)
      })

      it(`${kind}: ${ex.target}: a failure in another hour still fails the second watch`, () => {
        ex.use(T0 + H + 60_000)
        ex.fail(T0 + H + 120_000)
        live()
        judgeAndTell(watchOf('task-aaaa1111', ex.target))
        ex.use(T0 + 3 * H + 60_000)
        ex.fail(T0 + 3 * H + 120_000)
        live()
        const second = judgeWatch(watchOf('task-bbbb2222', ex.target), T0 + 6 * H)
        expect(second.state).toBe('failed')
      })

      it(`${kind}: ${ex.target}: a verdict that reached nobody claims nothing`, () => {
        ex.use(T0 + H + 60_000)
        ex.fail(T0 + H + 120_000)
        live()
        judgeAndTell(watchOf('task-aaaa1111', ex.target), 'not told: its task is complete and no lead')
        expect(judgeWatch(watchOf('task-bbbb2222', ex.target), T0 + 6 * H).state).toBe('failed')
      })
    }
  }

  it('page:home: more errors in the hour the first verdict counted still count, the ones it had do not', () => {
    const ex = EXAMPLES.page![0]!
    ex.use(T0 + H + 60_000)
    ex.fail(T0 + H + 120_000)
    live()
    judgeAndTell(watchOf('task-aaaa1111', ex.target))
    ex.fail(T0 + H + 180_000)
    ex.fail(T0 + H + 240_000)
    live()
    const second = judgeWatch(watchOf('task-bbbb2222', ex.target), T0 + 6 * H)
    expect(second.state).toBe('failed')
    expect(second.summary).toContain('page:home: 9 uses, 2 page errors; 1 page error not counted: watch uw-')
  })

  it('op: a new code the first verdict named is not new again; the same watch judged again still counts its own', () => {
    const ex = EXAMPLES.op![0]!
    // 1 fault in 10 calls is 10%: the rate fails too. With a high limit only the new code fails it.
    ex.use(T0 + H)
    ex.fail(T0 + H + 120_000)
    live()
    const a = watchOf('task-aaaa1111', ex.target)
    a.checks = { min_uses: 1, max_fail_pct: 50 }
    const first = judgeAndTell(a)
    expect(first.summary).toContain('new error code: internal')
    expect(first.results[0]!.counted).toEqual([{ row: 'op:task_get', hour: T0 + H, codes: { internal: 1 } }])
    const b = watchOf('task-bbbb2222', ex.target)
    b.checks = { min_uses: 1, max_fail_pct: 50 }
    const second = judgeWatch(b, T0 + 6 * H)
    expect(second.state).toBe('passed')
    expect(second.summary).toContain('codes not counted: watch uw-')
    // A watch never takes out what its own verdict counted.
    expect(judgeWatch({ ...a, state: 'watching' }, T0 + 6 * H).state).toBe('failed')
  })

  for (const [kind, examples] of Object.entries(EXAMPLES)) {
    for (const ex of examples) {
      it(`${kind}: ${ex.target}: a failed verdict kept before verdicts had their hours claims what it failed on`, () => {
        ex.use(T0 + H + 60_000)
        ex.fail(T0 + H + 120_000)
        live()
        const a = watchOf('task-aaaa1111', ex.target)
        const v = judgeWatch(a, T0 + 6 * H)
        expect(v.state).toBe('failed')
        // As an older version stored it: no hours.
        putWatch({ ...a, state: 'failed', checkedAt: T0 + 6 * H, result: v.results.map(({ counted: _, ...r }) => r), told: a.taskId })
        const second = judgeWatch(watchOf('task-bbbb2222', ex.target), T0 + 6 * H)
        expect(second.state).not.toBe('failed')
        expect(second.results[0]!.notes.join('; ')).toContain(`watch ${a.id} of task task-aaa already failed on it`)
      })
    }
  }
})
