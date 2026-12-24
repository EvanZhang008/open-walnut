/**
 * cron-jobs.json and the steps beside it (src/core/cron/definition-steps-file.ts): a change of a few triggers
 * is one line, not the 1.4 MB file again. What must hold whatever happens between two writes: the files
 * say what the last finished persist said, no foreign file gets steps that are not its own, and an older
 * Walnut, which reads cron-jobs.json alone, finds everything there after a stop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cron-steps'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  CronStepsUnreadableError, STEPS_MAX_AGE_MS, cronStepsPath, cronStepsWaitSync, foldCronStepsSync, readCronDefinitionsSync,
} from '../../../src/core/cron/definition-steps-file.js'
import { appendCronStep, readCronDefinitions, readCronDefinitionsKept, readCronStore } from '../../../src/core/cron/definition-steps.js'
import { definitionChange, diskStampOf, ensureLoaded, flushCronSteps, keepsStore, persist } from '../../../src/core/cron/store.js'
import { syncExecutorFields } from '../../../src/core/cron/executor-compat.js'
import * as ops from '../../../src/core/cron/ops.js'
import { locked } from '../../../src/core/cron/timer.js'
import { WRITE_GATE_WAIT_MAX_MS, closeWrites, openWrites } from '../../../src/utils/write-gate.js'
import { _setRacyMsForTest } from '../../../src/utils/json-kept.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../../src/core/observability/disk-writes.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'
import type { CronDefinitionTexts, CronJob, CronServiceState } from '../../../src/core/cron/types.js'

const FILE = path.join(WALNUT_HOME, 'cron-jobs.json')
const STEPS = path.join(WALNUT_HOME, 'cron-jobs.steps.jsonl')
const read = (f: string): string => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any

/** An engine as a server start makes it: nothing in memory. */
function engine(): CronServiceState {
  return {
    deps: { nowMs: () => Date.now(), log, storePath: FILE, cronEnabled: false, broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), onEvent: vi.fn() },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

/** A definition as the engine stores one: a load changes nothing in it. */
function stored(job: unknown): CronJob {
  syncExecutorFields(job as CronJob)
  return job as CronJob
}
/** A made-up trigger, its prompt `chars` long. */
function trigger(id: string, chars = 3_000): CronJob {
  return stored({
    id, name: `Watch ${id}`, enabled: true, createdAtMs: 1_000, updatedAtMs: 1_000,
    schedule: { kind: 'every', everyMs: 60_000 }, sessionTarget: 'isolated', wakeMode: 'next-cycle',
    payload: { kind: 'agentTurn', message: `Look at ${id}. ${'x'.repeat(chars)}` },
    check: { run: `bash /srv/watch/${id}.sh`, host: 'box-1' }, state: {},
  })
}
function routine(id: string): CronJob {
  const { check: _check, executor: _executor, ...rest } = trigger(id) as CronJob & { check?: unknown; executor?: unknown }
  return stored({ ...rest, schedule: { kind: 'cron', expr: '0 8 * * *', tz: 'UTC' } })
}

/** One op of the engine: load under the lock, change the list, write. */
async function change(state: CronServiceState, fn: (jobs: CronJob[]) => CronJob[] | void): Promise<void> {
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true })
    const next = fn(state.store!.jobs)
    if (next) state.store!.jobs = next
    await persist(state)
  })
}
/** What a server that starts now on these files holds: each definition, in order. */
async function loaded(): Promise<unknown[]> {
  const files = [read(FILE), read(STEPS)]
  const state = engine()
  await locked(state, () => ensureLoaded(state, { skipRecompute: true }))
  expect([read(FILE), read(STEPS)]).toEqual(files) // a load writes nothing
  return defs(state)
}
const defs = (state: CronServiceState): unknown[] => JSON.parse(JSON.stringify(state.store!.jobs.map(({ state: _s, ...d }) => d)))
const idsOf = (list: unknown[]): string[] => list.map((j) => (j as { id: string }).id)
/** What an older Walnut reads: cron-jobs.json alone. */
const older = (): unknown[] => (JSON.parse(read(FILE)) as { jobs: unknown[] }).jobs
const stepCount = (): number => read(STEPS).split('\n').filter(Boolean).length

/** A home of `n` triggers and one routine, written whole by an engine that then runs on. */
async function home(n = 40, chars?: number): Promise<CronServiceState> {
  const state = engine()
  await change(state, () => [routine('daily'), ...Array.from({ length: n }, (_, i) => trigger(`t${i}`, chars))])
  expect(cronStepsWaitSync(FILE)).toBe(false)
  return state
}

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  _setRacyMsForTest(0)
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  _setRacyMsForTest(null)
  resumeLeaderClocks()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('a change of a few triggers', () => {
  it('is appended beside the file, which stays as it is, and a new start reads the same list', async () => {
    const state = await home()
    const whole = read(FILE)
    await change(state, (jobs) => { jobs.push(trigger('new-1')) })
    await change(state, (jobs) => jobs.filter((j) => j.id !== 't3'))
    await change(state, (jobs) => { jobs.find((j) => j.id === 't5')!.enabled = false })
    await change(state, (jobs) => [...jobs.filter((j) => j.id !== 't0' && j.id !== 'new-1'), trigger('new-2'), trigger('new-3')])
    expect(read(FILE)).toBe(whole)
    expect(stepCount()).toBe(4)
    expect(await loaded()).toEqual(defs(state))
    expect(idsOf(await loaded()).slice(-2)).toEqual(['new-2', 'new-3'])
    expect((await readCronDefinitions(FILE) as { jobs: unknown[] }).jobs).toEqual(defs(state))
    expect((readCronDefinitionsSync(FILE) as { jobs: unknown[] }).jobs).toEqual(defs(state))
    expect((await readCronDefinitionsKept(FILE)).jobs).toEqual(defs(state))
  })

  it('goes on from the steps an earlier server left', async () => {
    await change(await home(), (jobs) => { jobs.push(trigger('before-crash')) })
    const next = engine()
    await change(next, (jobs) => { jobs.push(trigger('after-crash')) })
    expect(stepCount()).toBe(2)
    expect(idsOf(await loaded()).slice(-2)).toEqual(['before-crash', 'after-crash'])
  })

  it('writes 20 adds and 20 removes over a 1.4 MB file as lines, not as 40 files', async () => {
    const state = await home(367, 1_620)
    const whole = fs.statSync(FILE).size
    expect(whole).toBeGreaterThan(1_350_000)
    _resetDiskWritesForTesting()
    for (let i = 0; i < 20; i += 1) {
      await change(state, (jobs) => { jobs.push(trigger(`add-${i}`, 1_620)) })
      await change(state, (jobs) => jobs.filter((j) => j.id !== `t${i}`))
    }
    const rows = diskWritesSince().filter((r) => r.kind.includes('cron-jobs'))
    const written = rows.reduce((n, r) => n + r.bytes, 0)
    console.log(`cron definitions, 20 adds and 20 removes over ${whole} bytes: before ${whole * 40}, now ${written} (lines ${fs.statSync(STEPS).size})`)
    expect(written).toBeLessThan(whole)
    expect(await loaded()).toEqual(defs(state))
  })
})

describe('a crash', () => {
  it('in the middle of a line leaves what the last finished write said, at every byte of it', async () => {
    const state = await home(24)
    await change(state, (jobs) => { jobs.push(trigger('one', 40)) })
    const before = defs(state)
    const kept = read(STEPS)
    await change(state, (jobs) => [...jobs.filter((j) => j.id !== 't1'), trigger('two', 40)])
    const after = defs(state)
    const line = read(STEPS).slice(kept.length)
    for (let cut = 0; cut <= line.length; cut += cut < line.length - 3 ? 7 : 1) {
      fs.writeFileSync(STEPS, kept + line.slice(0, cut))
      expect(await loaded(), `cut at ${cut} of ${line.length}`).toEqual(cut === line.length ? after : before)
    }
  })

  it('in the middle of a line: the next write is whole, and nothing of the torn line comes back', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('kept')) })
    const kept = read(STEPS)
    await change(state, (jobs) => { jobs.push(trigger('torn')) })
    fs.writeFileSync(STEPS, kept + read(STEPS).slice(kept.length, -20))
    const next = engine()
    await change(next, (jobs) => { jobs.push(trigger('later')) })
    expect(cronStepsWaitSync(FILE)).toBe(false)
    expect(idsOf(older()).slice(-2)).toEqual(['kept', 'later'])
  })

  it('between the whole file and the end of its steps never lays them on the new file', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('gone-later')) })
    const oldSteps = read(STEPS)
    await change(state, (jobs) => [trigger('first'), ...jobs.filter((j) => j.id !== 'gone-later')]) // another order: whole
    const want = defs(state)
    fs.writeFileSync(STEPS, oldSteps)
    expect(await loaded()).toEqual(want)
    // The next step starts the steps anew.
    const next = engine()
    await change(next, (jobs) => { jobs.push(trigger('last')) })
    expect(stepCount()).toBe(1)
    expect(idsOf(await loaded())).toEqual([...idsOf(want), 'last'])
  })

  it('then a file with the very text those steps were written for: they stay ended', async () => {
    const state = await home()
    const original = read(FILE)
    await change(state, (jobs) => { jobs.push(trigger('removed')) })
    const oldSteps = read(STEPS)
    await flushCronSteps(state)
    fs.writeFileSync(STEPS, oldSteps) // killed before the steps were emptied
    const next = engine()
    next.stopped = true // every write is whole
    await change(next, (jobs) => jobs.filter((j) => j.id !== 'removed'))
    expect(read(FILE)).toBe(original)
    expect(idsOf(await loaded())).not.toContain('removed')
  })

  it('at random points of a long run of changes always leaves the last finished one', async () => {
    let state = await home(30)
    let seed = 7
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let i = 0; i < 120; i += 1) {
      const files = [read(FILE), read(STEPS)]
      const had = defs(state)
      await change(state, (jobs) => {
        const at = rnd(jobs.length)
        switch (rnd(7)) {
          case 0: case 1: jobs.push(trigger(`r${i}`)); return
          case 2: case 3: return jobs.filter((_, k) => k !== at)
          case 4: (jobs[at] as { description?: string }).description = `edit ${i}`; return
          case 5: return [...jobs.slice(at), ...jobs.slice(0, at)]
          default: jobs.push(routine(`q${i}`))
        }
      })
      const want = defs(state)
      expect(await loaded()).toEqual(want)
      const now = [read(FILE), read(STEPS)]
      if (now[0] === files[0]) {
        // Steps a crash left that did not count: the first step started the file anew.
        const start = now[1].startsWith(files[1]) ? files[1].length : 0
        fs.writeFileSync(STEPS, now[1].slice(0, start + rnd(Math.max(1, now[1].length - start))))
        expect(await loaded()).toEqual(had)
      } else {
        fs.writeFileSync(STEPS, files[1]) // the whole file is there, its old steps are not ended yet
        expect(await loaded()).toEqual(want)
      }
      if (rnd(2)) { fs.writeFileSync(STEPS, now[1]) } // else the server goes on from the crash
      state = engine()
      await locked(state, () => ensureLoaded(state, { skipRecompute: true }))
    }
  }, 60_000)

})

describe('a steps file that fails', () => {
  it('on the append: the whole file is written instead', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('x')) })
    fs.chmodSync(STEPS, 0o400)
    await change(state, (jobs) => { jobs.push(trigger('y')) })
    expect(idsOf(older()).slice(-2)).toEqual(['x', 'y'])
    expect(await loaded()).toEqual(defs(state))
  })

  it('on the read: the op fails and writes nothing, never taken for no steps', async () => {
    const state = await home()
    const whole = read(FILE)
    fs.mkdirSync(STEPS)
    await expect(change(state, (jobs) => { jobs.push(trigger('x')) })).rejects.toThrow(CronStepsUnreadableError)
    await expect(readCronDefinitionsKept(FILE)).rejects.toThrow(CronStepsUnreadableError)
    expect(read(FILE)).toBe(whole)
    fs.rmdirSync(STEPS)
    await change(state, (jobs) => { jobs.push(trigger('y')) })
    expect(idsOf(await loaded()).at(-1)).toBe('y')
  })
})

describe('another writer', () => {
  it('that replaces the file wins, and the old steps never touch it', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('mine')) })
    const theirs = { version: 2, jobs: [routine('daily'), ...Array.from({ length: 30 }, (_, i) => trigger(`theirs-${i}`))].map(({ state: _s, ...d }) => d) }
    fs.writeFileSync(FILE, `${JSON.stringify(theirs, null, 2)}\n`)
    expect(idsOf(await loaded())).toEqual(theirs.jobs.map((j) => j.id))
    // The engine that runs reads it before its next change, which goes over their file.
    await change(state, (jobs) => { jobs.push(trigger('next')) })
    expect(idsOf(await loaded())).toEqual([...theirs.jobs.map((j) => j.id), 'next'])
    expect(idsOf((await readCronDefinitionsKept(FILE)).jobs)).toEqual([...theirs.jobs.map((j) => j.id), 'next'])
  })

  it('of the steps file changes the stamp, so a kept store is read again', async () => {
    const a = await home()
    const b = engine()
    expect(keepsStore(a, await diskStampOf(a))).toBe(true)
    await change(b, (jobs) => { jobs.push(trigger('from-b')) })
    expect(keepsStore(a, await diskStampOf(a))).toBe(false)
    await change(a, (jobs) => { jobs.push(trigger('from-a')) })
    expect(idsOf(await loaded()).slice(-2)).toEqual(['from-b', 'from-a'])
  })

  it('that replaces the file while an append waits for it: the append never goes beside a file it was not made for', async () => {
    const state = await home()
    expect(await closeWrites(1_000)).toBe(true) // a pull holds the writes
    const waiting = change(state, (jobs) => { jobs.push(trigger('waited')) })
    try {
      await vi.waitFor(() => expect(fs.existsSync(`${FILE}.lock`)).toBe(true))
      fs.writeFileSync(FILE, `${JSON.stringify({ version: 2, jobs: Array.from({ length: 30 }, (_, i) => trigger(`pulled-${i}`)) })}\n`)
    } finally { openWrites() }
    await waiting
    expect(idsOf(await loaded())).toEqual(defs(state).map((j) => (j as { id: string }).id))
    expect(idsOf(await loaded())).toContain('waited')
  })

  it('that still holds after an append waited its longest: no step goes beside the file it may replace', async () => {
    await home()
    const held = (await readCronStore(FILE, { version: 2, jobs: [] })).steps!
    expect(await closeWrites(1_000)).toBe(true)
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const append = appendCronStep(FILE, held, { set: [JSON.stringify(trigger('late'))], del: [] }, async () => true)
      await vi.advanceTimersByTimeAsync(WRITE_GATE_WAIT_MAX_MS + 1)
      vi.useRealTimers()
      expect(await append).toBeNull()
    } finally { openWrites() }
    expect(cronStepsWaitSync(FILE)).toBe(false)
  })

  it('left a step this version does not know: the steps before it count, the next write is whole', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('known')) })
    fs.appendFileSync(STEPS, `${JSON.stringify({ v: 2, base: 'x', n: 2 })}\n`)
    const next = engine()
    await change(next, (jobs) => { jobs.push(trigger('then')) })
    expect(cronStepsWaitSync(FILE)).toBe(false)
    expect(idsOf(older()).slice(-2)).toEqual(['known', 'then'])
  })
})

describe('the whole file is written', () => {
  it('by the stop, so an older Walnut finds everything in it', async () => {
    const state = await home()
    await change(state, (jobs) => [...jobs.filter((j) => j.id !== 't2'), trigger('added')])
    expect(idsOf(older())).not.toContain('added')
    await ops.stop(state)
    expect(older()).toEqual(defs(state))
    expect(cronStepsWaitSync(FILE)).toBe(false)
    // An op after the stop has no later write: whole at once.
    await change(state, (jobs) => { jobs.push(trigger('late')) })
    expect(older()).toEqual(defs(state))
    expect(await loaded()).toEqual(defs(state))
  })

  it('half an hour after the first waiting step, with no other write, and the store stays kept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('a')) })
    await vi.advanceTimersByTimeAsync(STEPS_MAX_AGE_MS / 2)
    await change(state, (jobs) => { jobs.push(trigger('b')) })
    expect(idsOf(older())).not.toContain('a')
    vi.advanceTimersByTime(STEPS_MAX_AGE_MS / 2)
    vi.useRealTimers()
    await vi.waitFor(() => expect(cronStepsWaitSync(FILE)).toBe(false), { timeout: 5_000 })
    await locked(state, async () => {})
    expect(older()).toEqual(defs(state))
    expect(state.disk?.stamp).toBe(await diskStampOf(state))
  })

  it('by a change that finds the first step that old, after a restart too', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('a')) })
    fs.writeFileSync(STEPS, read(STEPS).replace(/"at":\d+/, `"at":${Date.now() - STEPS_MAX_AGE_MS}`))
    const next = engine()
    await change(next, (jobs) => { jobs.push(trigger('b')) })
    expect(older()).toEqual(defs(next))
  })

  it('not by the clock once a leader switch stopped the home\'s writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('a')) })
    stopLeaderClocks()
    vi.advanceTimersByTime(STEPS_MAX_AGE_MS)
    vi.useRealTimers()
    await locked(state, async () => {})
    expect(cronStepsWaitSync(FILE)).toBe(true)
    await ops.stop(state)
    expect(older()).toEqual(defs(state))
  })

  it('when a routine changed, when the file is small, and when the steps reach half of it', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(routine('weekly')) })
    expect(idsOf(older())).toContain('weekly')
    await change(state, (jobs) => jobs.filter((j) => j.id !== 'daily'))
    expect(idsOf(older())).not.toContain('daily')
    const whole = read(FILE)
    let i = 0
    while (read(FILE) === whole && i < 100) {
      expect(fs.existsSync(STEPS) ? fs.statSync(STEPS).size : 0).toBeLessThanOrEqual(whole.length / 2)
      await change(state, (jobs) => { jobs.push(trigger(`fill-${i++}`)) })
    }
    expect(i).toBeGreaterThan(5)
    expect(i).toBeLessThan(100)
    await change(state, () => [trigger('small')])
    await change(state, (jobs) => { jobs.push(trigger('small-2')) })
    expect(idsOf(older())).toEqual(['small', 'small-2'])
  })

  it('for an empty list, with every definition, waiting steps included, in the backup', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('waiting')) })
    const had = defs(state)
    await change(state, () => [])
    expect(older()).toEqual([])
    expect(await loaded()).toEqual([])
    expect((JSON.parse(read(path.join(WALNUT_HOME, 'cron-jobs.backup.json'))) as { jobs: unknown[] }).jobs).toEqual(had)
  })
})

describe('the change between two lists', () => {
  const of = (...jobs: Array<[id: string, text: string, trigger?: boolean]>): CronDefinitionTexts =>
    ({ ids: jobs.map((j) => j[0]), texts: jobs.map((j) => j[1]), triggers: jobs.map((j) => j[2] ?? true) })
  it('is a step only when removals and additions at the end say it', () => {
    const was = of(['a', '1'], ['b', '2'], ['c', '3'])
    expect(definitionChange(was, of(['a', '1'], ['c', '4'], ['d', '5']))).toEqual({ set: ['4', '5'], del: ['b'] })
    expect(definitionChange(was, of(['b', '2'], ['a', '1'], ['c', '3']))).toBeNull()
    expect(definitionChange(was, of(['d', '5'], ['a', '1'], ['b', '2'], ['c', '3']))).toBeNull()
    expect(definitionChange(was, of())).toBeNull()
    expect(definitionChange(was, of(['a', '1'], ['a', '1']))).toBeNull()
    expect(definitionChange(of(['a', '1'], ['a', '1']), of(['a', '1']))).toBeNull()
    expect(definitionChange(was, of(['a', '9', false], ['b', '2'], ['c', '3']))).toBeNull()
    expect(definitionChange(of(['a', '1', false]), of(['b', '2']))).toBeNull()
    expect(definitionChange(of(['', '1'], ['b', '2']), of(['b', '2']))).toBeNull()
  })
})

describe('a home no server runs on', () => {
  it('takes the steps into the file before anything edits it', async () => {
    const state = await home()
    await change(state, (jobs) => { jobs.push(trigger('waiting')) })
    const want = defs(state)
    foldCronStepsSync(FILE)
    expect(older()).toEqual(want)
    expect(fs.statSync(cronStepsPath(FILE)).size).toBe(0)
    const whole = read(FILE)
    fs.writeFileSync(STEPS, '{"v":1,"base":"another"}\n') // no step of this file
    foldCronStepsSync(FILE)
    expect(read(FILE)).toBe(whole)
    expect(cronStepsWaitSync(FILE)).toBe(false)
  })

  it('a kept read hands back the same object for a definition no step touched', async () => {
    const state = await home()
    const a = await readCronDefinitionsKept(FILE)
    await change(state, (jobs) => { jobs.push(trigger('new')) })
    const b = await readCronDefinitionsKept(FILE)
    expect(b.jobs[4]).toBe(a.jobs[4])
    expect(await readCronDefinitionsKept(FILE)).toBe(b)
    expect(idsOf(b.jobs).at(-1)).toBe('new')
  })
})
