/**
 * The server half of task directory cleanup (src/core/task-dir-sweep.ts):
 * which directories it asks a host to remove, and that it asks only hosts
 * that can answer. The host half (the unmerged-work check) is
 * tests/providers/task-dir-core.test.ts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { localDiskLow, localUnderFreeTarget, pickBuildPrunable, pickPrunable, pickRemovable, pickRepoPrunable, resetSweepHostState, sweepTaskDirsOnce, type TaskStateForSweep } from '../../src/core/task-dir-sweep.js'
import { PHASE_ORDER } from '../../src/core/phase.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import type { TaskDirEntry } from '../../src/providers/task-dir-core.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-10-26T00:00:00Z')
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString()
const dir = (taskId: string, usedDaysAgo: number, home?: string): TaskDirEntry =>
  ({ taskId, path: `/r/${taskId}`, home, createdAt: iso(usedDaysAgo + 1), lastUsedAt: iso(usedDaysAgo), mtimeMs: NOW - usedDaysAgo * DAY })
const task = (id: string, phase: string, doneDaysAgo?: number): TaskStateForSweep =>
  ({ id, phase, ...(doneDaysAgo != null ? { completed_at: iso(doneDaysAgo) } : {}) })

describe('pickRemovable', () => {
  const opts = { now: NOW, keepDays: 7, home: '/data/home' }

  it.each([
    ['an open task, however old', [dir('a', 90)], [task('a', 'IN_PROGRESS')], []],
    ['a waiting task', [dir('a', 90)], [task('a', 'WAITING')], []],
    ['a task completed 3 days ago', [dir('a', 10)], [task('a', 'COMPLETE', 3)], []],
    ['a task completed 8 days ago, dir used yesterday (reopened and closed again)', [dir('a', 1)], [task('a', 'COMPLETE', 8)], []],
    ['a task completed 8 days ago, dir untouched since', [dir('a', 9)], [task('a', 'COMPLETE', 8)], ['a']],
    ['a completed task with no completion time', [dir('a', 30)], [task('a', 'COMPLETE')], []],
    ['a deleted task of this Walnut, idle 31 days', [dir('a', 31, '/data/home')], [], ['a']],
    ['a deleted task of this Walnut, idle 10 days', [dir('a', 10, '/data/home')], [], []],
    ['an unknown task of another Walnut sharing the host', [dir('a', 200, '/other/home')], [], []],
    ['an unknown task with no owner recorded', [dir('a', 200)], [], []],
  ])('%s', (_label, dirs, tasks, expected) => {
    expect(pickRemovable(dirs, new Map(tasks.map((t) => [t.id, t])), opts)).toEqual(expected)
  })

  it('falls back to phase_changed_at when completed_at is missing', () => {
    const t = { id: 'a', phase: 'COMPLETE', phase_changed_at: iso(9) }
    expect(pickRemovable([dir('a', 9)], new Map([['a', t]]), opts)).toEqual(['a'])
  })
})

describe('pickRepoPrunable', () => {
  it('picks every open task this Walnut knows, whatever its phase but complete; never one removed this round, an unknown task, or any at 0 days', () => {
    const phases = PHASE_ORDER.filter((p) => p !== 'COMPLETE')
    const tasks = new Map([...phases.map((p) => [p, task(p, p)] as const), ['done', task('done', 'COMPLETE', 1)] as const])
    const dirs = [...phases.map((p) => dir(p, 0)), dir('done', 5), dir('stranger', 40, '/data/home')]
    // A new open phase is covered by itself: only COMPLETE is left to the finished task's prune.
    const opts = { now: NOW, idleDays: 1, skip: new Set<string>() }
    expect(pickRepoPrunable(dirs, tasks, opts)).toEqual(phases)
    expect(pickRepoPrunable(dirs, tasks, { ...opts, skip: new Set(phases) })).toEqual([])
    expect(pickRepoPrunable(dirs, tasks, { ...opts, idleDays: 0 })).toEqual([])
  })

  it('looks at a task once per idle period: one looked at 2 hours ago waits, one a day and more ago goes again', () => {
    const tasks = new Map([['a', task('a', 'IN_PROGRESS')], ['b', task('b', 'IN_PROGRESS')]])
    const dirs = [{ ...dir('a', 0), reposPrunedAt: iso(2 / 24) }, { ...dir('b', 0), reposPrunedAt: iso(1.5) }]
    expect(pickRepoPrunable(dirs, tasks, { now: NOW, idleDays: 1, skip: new Set() })).toEqual(['b'])
  })
})

describe('pickPrunable', () => {
  const opts = { now: NOW, pruneDays: 1, removed: new Set<string>() }
  const pruned = (d: TaskDirEntry, daysAgo: number): TaskDirEntry => ({ ...d, prunedAt: iso(daysAgo) })

  it.each([
    ['an open task', [dir('a', 5)], [task('a', 'IN_PROGRESS')], []],
    ['a task completed 2 days ago, dir unused since', [dir('a', 2)], [task('a', 'COMPLETE', 2)], ['a']],
    ['a task completed 2 hours ago', [dir('a', 2)], [task('a', 'COMPLETE', 0.1)], []],
    ['a task completed 3 days ago, dir used 2 hours ago', [dir('a', 0.1)], [task('a', 'COMPLETE', 3)], []],
    ['already pruned since its last use', [pruned(dir('a', 3), 1)], [task('a', 'COMPLETE', 3)], []],
    ['pruned before a later use', [pruned(dir('a', 2), 4)], [task('a', 'COMPLETE', 3)], ['a']],
    ['a deleted task', [dir('a', 40, WALNUT_HOME)], [], []],
  ])('%s', (_label, dirs, tasks, expected) => {
    expect(pickPrunable(dirs, new Map(tasks.map((t) => [t.id, t])), opts)).toEqual(expected)
  })

  it('skips a directory removed whole this round, prunes one the removal kept, and is off at 0 days', () => {
    const tasks = new Map([['a', task('a', 'COMPLETE', 9)]])
    expect(pickPrunable([dir('a', 9)], tasks, { ...opts, removed: new Set(['a']) })).toEqual([])
    expect(pickPrunable([dir('a', 9)], tasks, opts)).toEqual(['a'])
    expect(pickPrunable([dir('a', 9)], tasks, { ...opts, pruneDays: 0 })).toEqual([])
  })
})

describe('pickBuildPrunable', () => {
  const opts = { now: NOW, idleDays: 2, home: '/data/home', skip: new Set<string>() }

  it.each([
    ['an open task idle 3 days', [dir('a', 3)], [task('a', 'IN_PROGRESS')], ['a']],
    ['a running task (the host judges each build folder by its own age)', [dir('a', 0.01)], [task('a', 'IN_PROGRESS')], ['a']],
    ['already build-pruned since its last use', [{ ...dir('a', 5), buildsPrunedAt: iso(1) }], [task('a', 'WAITING')], []],
    ['build-pruned before a later use', [{ ...dir('a', 3), buildsPrunedAt: iso(4) }], [task('a', 'NEED_ACTION')], ['a']],
    ['a fully pruned finished task is still build-pruned once', [{ ...dir('a', 5), prunedAt: iso(4) }], [task('a', 'COMPLETE', 6)], ['a']],
    ['a deleted task of this Walnut', [dir('a', 5, '/data/home')], [], ['a']],
    ['an unknown task of another Walnut', [dir('a', 5, '/other/home')], [], []],
    ['an unknown task with no owner recorded', [dir('a', 5)], [], []],
  ])('%s', (_label, dirs, tasks, expected) => {
    expect(pickBuildPrunable(dirs, new Map(tasks.map((t) => [t.id, t])), opts)).toEqual(expected)
  })

  it('skips what this round removes or prunes whole, and is off at 0 days', () => {
    const tasks = new Map([['a', task('a', 'TODO')]])
    expect(pickBuildPrunable([dir('a', 9)], tasks, { ...opts, skip: new Set(['a']) })).toEqual([])
    expect(pickBuildPrunable([dir('a', 9)], tasks, { ...opts, idleDays: 0 })).toEqual([])
  })

  // The class guard: 2026-11-08, directories of open tasks held 70 of 74 GB because only
  // COMPLETE was ever pruned. Every phase there is, and any phase added later, must have
  // its idle directory's build output reclaimed by one of the pickers.
  it.each(PHASE_ORDER)('an idle directory of a %s task loses its build output', (phase) => {
    const tasks = new Map([['a', task('a', phase, phase === 'COMPLETE' ? 10 : undefined)]])
    const dirs = [dir('a', 10)]
    const full = pickPrunable(dirs, tasks, { now: NOW, pruneDays: 1, removed: new Set() })
    const builds = pickBuildPrunable(dirs, tasks, { ...opts, skip: new Set(full) })
    expect([...full, ...builds]).toEqual(['a'])
  })
})

describe('sweepTaskDirsOnce', () => {
  // A timed-out step is remembered per host: each test starts with none.
  beforeEach(() => resetSweepHostState())
  function fakeConn(host: string, caps: string[], dirs: TaskDirEntry[]) {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    return {
      calls,
      conn: {
        host,
        hasCapability: (c: string) => caps.includes(c),
        send: async (cmd: string, p?: Record<string, unknown>) => {
          // The budget each sweep command names is pinned in tests/providers/task-dir-sweep-gate.test.ts.
          if (p && 'budgetMs' in p) { p = { ...p }; delete p.budgetMs }
          calls.push([cmd, p])
          if (cmd === 'taskdir.list') return { ok: true, dirs }
          if (cmd === 'taskdir.remove') return { ok: true, removed: (p!.taskIds as Array<{ taskId: string }>).slice(0, 1).map((i) => i.taskId), kept: [{ taskId: 'x', reasons: ['r'] }], missing: [] }
          if (cmd === 'taskdir.pruneBuilds') return { ok: true, pruned: (p!.taskIds as Array<{ taskId: string }>).map((i) => ({ taskId: i.taskId, repos: [], builds: ['node_modules'] })), kept: [], missing: [] }
          if (cmd === 'taskdir.pruneRepos') return { ok: true, pruned: (p!.taskIds as Array<{ taskId: string }>).map((i) => ({ taskId: i.taskId, repos: ['probe'], builds: [] })), kept: [], missing: [] }
          if (cmd === 'taskdir.pruneCaches') return { ok: true, removedFiles: 1, removedBytes: 10, dirs: [] }
          if (cmd === 'taskdir.prune') return { ok: true, pruned: (p!.taskIds as Array<{ taskId: string }>).map((i) => ({ taskId: i.taskId, repos: ['clone'], builds: [] })), kept: [], missing: [] }
          return { ok: false }
        },
      },
    }
  }

  it('asks each capable host to remove only what is done with, and skips hosts without task-dir-v1', async () => {
    const local = fakeConn('__local__', ['task-dir-v1'], [dir('done', 30), dir('open', 30), dir('gone', 40, WALNUT_HOME)])
    const old = fakeConn('old-host', [], [dir('done', 30)])
    const res = await sweepTaskDirsOnce({
      conns: [local.conn, old.conn],
      loadTasks: async () => [task('done', 'COMPLETE', 20), task('open', 'TODO')],
      now: NOW,
    })
    expect(local.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.remove'])
    expect(local.calls[1][1]).toEqual({ taskIds: [
      { taskId: 'done', usedBefore: Date.parse(iso(30)) },
      { taskId: 'gone', usedBefore: Date.parse(iso(40)) },
    ] })
    expect(old.calls).toEqual([])
    expect(res).toEqual([{ host: '__local__', removed: ['done'], kept: [{ taskId: 'x', reasons: ['r'] }], missing: [] }])
  })

  it('asks a host with task-dir-prune-v1 to prune a task done a day, and an older host nothing more', async () => {
    const both = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-v1'], [dir('old', 30), dir('recent', 2), dir('fresh', 0.1)])
    const older = fakeConn('old-host', ['task-dir-v1'], [dir('recent', 2)])
    const loadTasks = async () => [task('old', 'COMPLETE', 20), task('recent', 'COMPLETE', 2), task('fresh', 'COMPLETE', 0.1)]
    const res = await sweepTaskDirsOnce({ conns: [both.conn, older.conn], loadTasks, now: NOW, lowDisk: false })
    expect(both.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.remove', 'taskdir.prune'])
    expect(both.calls[2][1]).toEqual({ taskIds: [{ taskId: 'recent', usedBefore: Date.parse(iso(2)) }] })
    expect(older.calls.map((c) => c[0])).toEqual(['taskdir.list'])
    expect(res).toEqual([{ host: '__local__', removed: ['old'], kept: [{ taskId: 'x', reasons: ['r'] }], missing: [], pruned: [{ taskId: 'recent', repos: ['clone'], builds: [] }] }])
  })

  it('sends no removal when nothing qualifies, and survives a host that errors', async () => {
    const quiet = fakeConn('a', ['task-dir-v1'], [dir('open', 30)])
    const broken = {
      host: 'b', hasCapability: () => true,
      send: async () => { throw new Error('link down') },
    }
    const res = await sweepTaskDirsOnce({ conns: [broken, quiet.conn], loadTasks: async () => [task('open', 'IN_PROGRESS')], now: NOW })
    expect(res).toEqual([])
    expect(quiet.calls.map((c) => c[0])).toEqual(['taskdir.list'])
  })

  it('asks a host with task-dir-prune-builds-v1 for an idle open task\'s build output, an older host never', async () => {
    const both = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-v1', 'task-dir-prune-builds-v1'], [dir('lead', 3), { ...dir('busy', 0.5), buildsPrunedAt: iso(0.1) }])
    const older = fakeConn('cloud', ['task-dir-v1', 'task-dir-prune-v1'], [dir('lead', 3)])
    const loadTasks = async () => [task('lead', 'IN_PROGRESS'), task('busy', 'IN_PROGRESS')]
    const res = await sweepTaskDirsOnce({ conns: [both.conn, older.conn], loadTasks, now: NOW, lowDisk: false })
    expect(both.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.pruneBuilds'])
    expect(both.calls[1][1]).toEqual({ taskIds: [{ taskId: 'lead', usedBefore: Date.parse(iso(3)) }], idleBefore: NOW - 2 * DAY, live: true })
    expect(older.calls.map((c) => c[0])).toEqual(['taskdir.list'])
    expect(res).toEqual([{ host: '__local__', buildsPruned: [{ taskId: 'lead', repos: [], builds: ['node_modules'] }] }])
  })

  it('a host that can park is told how long the latest clone waits, here sooner on a low disk; one pruned before that is asked once more; an older host is told nothing new', async () => {
    const tasks = [task('open', 'IN_PROGRESS'), task('done', 'COMPLETE', 3)]
    const dirs: TaskDirEntry[] = [dir('open', 1), { ...dir('done', 4), prunedAt: iso(1) }]
    const caps = ['task-dir-v1', 'task-dir-prune-v1', 'task-dir-prune-repos-v1']
    const sent = (c: ReturnType<typeof fakeConn>, cmd: string) => c.calls.find((x) => x[0] === cmd)?.[1]
    const go = async (c: ReturnType<typeof fakeConn>, lowDisk: boolean) => { await sweepTaskDirsOnce({ conns: [c.conn], loadTasks: async () => tasks, now: NOW, lowDisk, sessionFolders: async () => [] }); return c }
    const calm = await go(fakeConn('__local__', [...caps, 'task-dir-park-v1'], dirs), false)
    expect(sent(calm, 'taskdir.pruneRepos')?.parkLatestBefore).toBe(NOW - 3 * DAY)
    expect(sent(calm, 'taskdir.prune')).toMatchObject({ taskIds: [{ taskId: 'done', keepPaths: [] }], parkBefore: NOW - DAY })
    expect(sent(await go(fakeConn('__local__', [...caps, 'task-dir-park-v1'], dirs), true), 'taskdir.pruneRepos')?.parkLatestBefore).toBe(NOW - DAY)
    const older = await go(fakeConn('devbox', caps, dirs), false)
    expect(sent(older, 'taskdir.pruneRepos')).not.toHaveProperty('parkLatestBefore')
    expect(sent(older, 'taskdir.prune')).toBeUndefined()
    const parked = [dirs[0], { ...dirs[1], parkedAt: iso(1) }]
    expect(sent(await go(fakeConn('__local__', [...caps, 'task-dir-park-v1'], parked), false), 'taskdir.prune')).toBeUndefined()
  })

  it("packs every task's own idle files, open or done, once an idle period, and a finished one no more after that", async () => {
    const tasks = [task('open', 'IN_PROGRESS'), task('again', 'IN_PROGRESS'), task('just', 'IN_PROGRESS'), task('done', 'COMPLETE', 2), task('settled', 'COMPLETE', 2)]
    const dirs: TaskDirEntry[] = [dir('open', 9), { ...dir('again', 9), filesPackedAt: iso(2) }, { ...dir('just', 9), filesPackedAt: iso(0.1) }, { ...dir('done', 9), filesPackedAt: iso(3) }, { ...dir('settled', 9), filesPackedAt: iso(3), filesPackedTo: iso(4) }]
    const conn = fakeConn('__local__', ['task-dir-v1', 'task-dir-pack-files-v1'], dirs)
    const older = fakeConn('devbox', ['task-dir-v1'], dirs)
    await sweepTaskDirsOnce({ conns: [conn.conn, older.conn], loadTasks: async () => tasks, now: NOW, lowDisk: false })
    expect(conn.calls.find((c) => c[0] === 'taskdir.packFiles')?.[1]).toMatchObject({ taskIds: ['open', 'done', 'again'], idleBefore: NOW - DAY })
    expect(older.calls.some((c) => c[0] === 'taskdir.packFiles')).toBe(false)
  })

  it("asks a host with task-dir-prune-repos-v1 for every open task's idle clones, a day idle or 6 hours on this machine's low disk; an older host never", async () => {
    const dirs = [dir('open', 0.1), dir('waiting', 5), dir('done', 0.1)]
    const both = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-repos-v1'], dirs)
    const older = fakeConn('cloud', ['task-dir-v1'], dirs)
    const loadTasks = async () => [task('open', 'IN_PROGRESS'), task('waiting', 'WAITING'), task('done', 'COMPLETE', 0.1)]
    // Each task carries the folders its sessions work in: the clone holding one is the task's own tree.
    const sessionFolders = async (id: string) => (id === 'open' ? ['/r/open/walnut'] : [])
    const res = await sweepTaskDirsOnce({ conns: [both.conn, older.conn], loadTasks, now: NOW, lowDisk: false, sessionFolders })
    expect(both.calls.find((c) => c[0] === 'taskdir.pruneRepos')?.[1]).toEqual({ taskIds: [{ taskId: 'open', keepPaths: ['/r/open/walnut'] }, { taskId: 'waiting', keepPaths: [] }], idleBefore: NOW - DAY })
    expect(older.calls.some((c) => c[0] === 'taskdir.pruneRepos')).toBe(false)
    expect(res.find((r) => r.host === '__local__')?.reposPruned).toEqual([{ taskId: 'open', repos: ['probe'], builds: [] }, { taskId: 'waiting', repos: ['probe'], builds: [] }])
    both.calls.length = 0
    await sweepTaskDirsOnce({ conns: [both.conn], loadTasks, now: NOW, lowDisk: true, sessionFolders })
    expect(both.calls.find((c) => c[0] === 'taskdir.pruneRepos')?.[1]).toEqual({ taskIds: [{ taskId: 'open', keepPaths: ['/r/open/walnut'] }, { taskId: 'waiting', keepPaths: [] }], idleBefore: NOW - 0.25 * DAY })
    // A task whose sessions could not be read waits for the next round.
    both.calls.length = 0
    await sweepTaskDirsOnce({ conns: [both.conn], loadTasks, now: NOW, lowDisk: false, sessionFolders: async (id) => { if (id === 'open') throw new Error('store busy'); return [] } })
    expect(both.calls.find((c) => c[0] === 'taskdir.pruneRepos')?.[1]).toEqual({ taskIds: [{ taskId: 'waiting', keepPaths: [] }], idleBefore: NOW - DAY })
  })

  it('a low disk shortens the wait to 6 hours on this machine only', async () => {
    const local = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-builds-v1'], [dir('a', 0.5)])
    const remote = fakeConn('cloud', ['task-dir-v1', 'task-dir-prune-builds-v1'], [dir('a', 0.5)])
    await sweepTaskDirsOnce({ conns: [local.conn, remote.conn], loadTasks: async () => [task('a', 'WAITING')], now: NOW, lowDisk: true })
    // Directories in use too (`live`) on every host; another host's disk is not the one measured.
    expect(local.calls[1]).toEqual(['taskdir.pruneBuilds', { taskIds: [{ taskId: 'a', usedBefore: Date.parse(iso(0.5)) }], idleBefore: NOW - 0.25 * DAY, live: true }])
    expect(remote.calls[1]).toEqual(['taskdir.pruneBuilds', { taskIds: [{ taskId: 'a', usedBefore: Date.parse(iso(0.5)) }], idleBefore: NOW - 2 * DAY, live: true }])
  })

  // 2026-12-22: the everyday target was 45 GB free, and running tasks' builds and clones grew until the 30 GB line.
  it("under the everyday free target this machine's idle builds go after 6 hours, a directory in use keeps 2 days; nothing else hurries", async () => {
    const caps = ['task-dir-v1', 'task-dir-prune-v1', 'task-dir-prune-builds-v1', 'task-dir-prune-repos-v1', 'host-cache-prune-v1', 'host-cache-prune-v2', 'task-dir-sizes-v1']
    const local = fakeConn('__local__', caps, [dir('a', 0.5), dir('done', 0.5)])
    const remote = fakeConn('cloud', caps, [dir('a', 0.5), dir('done', 0.5)])
    const loadTasks = async () => [task('a', 'IN_PROGRESS'), task('done', 'COMPLETE', 0.5)]
    await sweepTaskDirsOnce({ conns: [local.conn, remote.conn], loadTasks, now: NOW, lowDisk: false, underTarget: true, sessionFolders: async () => [] })
    const sent = (c: typeof local, cmd: string) => c.calls.find((x) => x[0] === cmd)?.[1] as Record<string, unknown> | undefined
    expect(sent(local, 'taskdir.pruneBuilds')).toMatchObject({ idleBefore: NOW - 0.25 * DAY, liveIdleBefore: NOW - 2 * DAY, live: true })
    expect(sent(remote, 'taskdir.pruneBuilds')).toEqual({ taskIds: expect.any(Array), idleBefore: NOW - 2 * DAY, live: true })
    // Clones keep their day: a session's tree is not taken because the target was missed.
    expect(sent(local, 'taskdir.pruneRepos')?.idleBefore).toBe(NOW - DAY)
    expect(sent(remote, 'taskdir.pruneRepos')?.idleBefore).toBe(NOW - DAY)
    // The low-disk steps stay calm: a finished task is not pruned within the hour, caches keep their days, nobody is told.
    expect(sent(local, 'taskdir.prune')).toBeUndefined()
    expect(sent(local, 'taskdir.pruneCaches')).toEqual({ olderThanMs: DAY, transpiler: false, installOlderThanMs: 14 * DAY })
    expect(local.calls.some((x) => x[0] === 'taskdir.sizes')).toBe(false)
  })

  it('the everyday free target is 45 GiB, at most a tenth of the disk, and 0 turns it off', async () => {
    const GiB = 1024 ** 3
    const disk = (totalGiB: number, freeGiB: number) => async () => ({ blocks: totalGiB * GiB / 4096, bsize: 4096, bavail: freeGiB * GiB / 4096 })
    expect(await localUnderFreeTarget(disk(460, 31))).toBe(true)
    expect(await localUnderFreeTarget(disk(460, 46))).toBe(false)
    // A 228 GiB disk: the target is 22.8 GiB, not 45.
    expect(await localUnderFreeTarget(disk(228, 30))).toBe(false)
    expect(await localUnderFreeTarget(disk(228, 20))).toBe(true)
    expect(await localUnderFreeTarget(async () => { throw new Error('no statfs') })).toBe(false)
    const prev = process.env.WALNUT_TASK_DIR_FREE_TARGET_GB
    process.env.WALNUT_TASK_DIR_FREE_TARGET_GB = '0'
    try { expect(await localUnderFreeTarget(disk(460, 1))).toBe(false) } finally {
      if (prev === undefined) delete process.env.WALNUT_TASK_DIR_FREE_TARGET_GB; else process.env.WALNUT_TASK_DIR_FREE_TARGET_GB = prev
    }
  })

  it("bun's package cache is capped on every host every round; its transpiler cache only on this machine's low disk", async () => {
    const v2 = fakeConn('__local__', ['task-dir-v1', 'host-cache-prune-v1', 'host-cache-prune-v2'], [dir('a', 0.1)])
    const remote = fakeConn('cloud', ['task-dir-v1', 'host-cache-prune-v1', 'host-cache-prune-v2'], [dir('a', 0.1)])
    const v1 = fakeConn('old', ['task-dir-v1', 'host-cache-prune-v1'], [dir('a', 0.1)])
    const loadTasks = async () => [task('a', 'IN_PROGRESS')]
    await sweepTaskDirsOnce({ conns: [v2.conn, remote.conn, v1.conn], loadTasks, now: NOW, lowDisk: false })
    expect(v2.calls.find((c) => c[0] === 'taskdir.pruneCaches')?.[1]).toEqual({ olderThanMs: DAY, transpiler: false, installOlderThanMs: 14 * DAY })
    expect(remote.calls.find((c) => c[0] === 'taskdir.pruneCaches')?.[1]).toEqual({ olderThanMs: DAY, transpiler: false, installOlderThanMs: 14 * DAY })
    // An older daemon reads any call as a transpiler prune: a calm round never asks it.
    expect(v1.calls.some((c) => c[0] === 'taskdir.pruneCaches')).toBe(false)

    for (const c of [v2, remote, v1]) c.calls.length = 0
    await sweepTaskDirsOnce({ conns: [v2.conn, remote.conn, v1.conn], loadTasks, now: NOW, lowDisk: true })
    expect(v2.calls.find((c) => c[0] === 'taskdir.pruneCaches')?.[1]).toEqual({ olderThanMs: DAY, installOlderThanMs: 3 * DAY })
    expect(remote.calls.find((c) => c[0] === 'taskdir.pruneCaches')?.[1]).toEqual({ olderThanMs: DAY, transpiler: false, installOlderThanMs: 14 * DAY })
    expect(v1.calls.some((c) => c[0] === 'taskdir.pruneCaches')).toBe(false)
  })

  it("Xcode's compile caches go only on this machine's low disk, from a host that knows them, after WALNUT_XCODE_CACHE_IDLE_HOURS (0 = never)", async () => {
    const caps = ['task-dir-v1', 'host-cache-prune-v1', 'host-cache-prune-v2', 'host-cache-prune-v3']
    const local = fakeConn('__local__', caps, [dir('a', 0.1)])
    const remote = fakeConn('cloud', caps, [dir('a', 0.1)])
    const older = fakeConn('__local__', caps.slice(0, 3), [dir('a', 0.1)])
    const loadTasks = async () => [task('a', 'IN_PROGRESS')]
    const asked = (c: typeof local) => c.calls.find((x) => x[0] === 'taskdir.pruneCaches')?.[1]?.xcodeOlderThanMs
    await sweepTaskDirsOnce({ conns: [local.conn, remote.conn], loadTasks, now: NOW, lowDisk: true })
    expect(asked(local)).toBe(6 * 3_600_000)
    expect(asked(remote)).toBeUndefined()
    await sweepTaskDirsOnce({ conns: [older.conn], loadTasks, now: NOW, lowDisk: true })
    expect(asked(older)).toBeUndefined()
    local.calls.length = 0
    await sweepTaskDirsOnce({ conns: [local.conn], loadTasks, now: NOW, lowDisk: false, underTarget: true })
    expect(asked(local)).toBeUndefined()
    vi.stubEnv('WALNUT_XCODE_CACHE_IDLE_HOURS', '0')
    try {
      local.calls.length = 0
      await sweepTaskDirsOnce({ conns: [local.conn], loadTasks, now: NOW, lowDisk: true })
      expect(asked(local)).toBeUndefined()
    } finally { vi.unstubAllEnvs() }
  })

  // 2026-12-22: the disk alarm's fix ran 24 minutes, 49 seconds of them on the Mac whose disk was low.
  describe('a low-disk round is this machine alone', () => {
    const caps = ['task-dir-v1', 'task-dir-prune-builds-v1']
    const loadTasks = async () => [task('a', 'IN_PROGRESS')]

    it('asks no other host, and waits only for the turn another round has on this machine', async () => {
      const local = fakeConn('__local__', caps, [dir('a', 0.1)])
      const remote = fakeConn('cloud', caps, [dir('a', 0.1)])
      let freeLocal = (): void => {}
      let freeRemote = (): void => {}
      const held = (c: typeof local, gate: Promise<void>) => ({ ...c.conn, send: async (cmd: string, p?: Record<string, unknown>) => { if (cmd === 'taskdir.list') await gate; return c.conn.send(cmd, p) } })
      // The round over every host: held on this machine, then on a host that never answers in time. The slow host is listed first.
      const all = sweepTaskDirsOnce({
        conns: [held(remote, new Promise<void>((r) => { freeRemote = r })), held(local, new Promise<void>((r) => { freeLocal = r }))],
        loadTasks, now: NOW, lowDisk: false,
      })
      const mine = fakeConn('__local__', caps, [dir('a', 0.1)])
      const other = fakeConn('cloud', caps, [dir('a', 0.1)])
      // The other round is let go as the low-disk round reaches this machine: one that did not wait would ask at once, before it.
      let doneBefore: number | undefined
      const reached = { ...mine.conn, hasCapability: (c: string) => { freeLocal(); return mine.conn.hasCapability(c) }, send: (cmd: string, p?: Record<string, unknown>) => { doneBefore ??= local.calls.length; return mine.conn.send(cmd, p) } }
      const rows = await sweepTaskDirsOnce({ conns: [other.conn, reached], loadTasks, now: NOW, lowDisk: true, localOnly: true })
      expect(doneBefore).toBe(2)
      expect(mine.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.pruneBuilds'])
      expect(other.calls).toEqual([])
      expect(rows.map((r) => r.host)).toEqual(['__local__'])
      // It ended while the other round was still on the slow host.
      expect(remote.calls).toEqual([])
      freeRemote()
      await all
      expect(remote.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.pruneBuilds'])
    })

    it('a step that failed, or a host that did not list, is on its row', async () => {
      const f = fakeConn('__local__', caps, [dir('a', 0.1)])
      const broken = { ...f.conn, send: async (cmd: string, p?: Record<string, unknown>) => { if (cmd === 'taskdir.pruneBuilds') throw new Error('nope'); return f.conn.send(cmd, p) } }
      expect(await sweepTaskDirsOnce({ conns: [broken], loadTasks, now: NOW, lowDisk: true, localOnly: true })).toEqual([{ host: '__local__', notFinished: ['pruneBuilds'] }])
      const gone = { ...f.conn, send: async () => { throw new Error('gone') } }
      expect(await sweepTaskDirsOnce({ conns: [gone], loadTasks, now: NOW, lowDisk: true, localOnly: true })).toEqual([{ host: '__local__', notFinished: ['list'] }])
      expect(await sweepTaskDirsOnce({ conns: [], loadTasks, now: NOW, lowDisk: true, localOnly: true })).toEqual([{ host: '__local__', notFinished: [expect.stringContaining('not looked at')] }])
    })

    it('a step cut short, one skipped after a timeout, and what a cache pass left out are on the row', async () => {
      const all = [...caps, 'host-cache-prune-v1']
      const answering = (over: Record<string, () => unknown>) => {
        const f = fakeConn('__local__', all, [dir('a', 0.1)])
        return { ...f.conn, send: async (cmd: string, p?: Record<string, unknown>) => over[cmd]?.() ?? f.conn.send(cmd, p) }
      }
      const row = async (over: Record<string, () => unknown>) => (await sweepTaskDirsOnce({ conns: [answering(over)], loadTasks, now: NOW, lowDisk: true, localOnly: true }))[0]
      const left = async (over: Record<string, () => unknown>) => (await row(over)).notFinished
      expect(await left({})).toBeUndefined()
      expect(await left({ 'taskdir.pruneBuilds': () => ({ ok: true, pruned: [], unfinished: ['a'] }) })).toEqual(['pruneBuilds'])
      expect(await row({ 'taskdir.pruneCaches': () => ({ ok: true, removedFiles: 0, removedBytes: 0, stopped: 'deadline', skipped: 'Xcode caches: a compile runs', inUse: true }) })).toMatchObject({ notFinished: ['pruneCaches'], leftAlone: ['Xcode caches: a compile runs'] })
      // In use is no failure: the step looked at everything.
      expect(await left({ 'taskdir.pruneCaches': () => ({ ok: true, removedFiles: 0, removedBytes: 0, skipped: 'Xcode caches: a compile runs', inUse: true }) })).toBeUndefined()
      // A check that did not read is a failure, from a host too old to tell the two apart as well.
      expect(await left({ 'taskdir.pruneCaches': () => ({ ok: true, removedFiles: 0, removedBytes: 0, skipped: 'Xcode caches: open files not readable' }) })).toEqual(['Xcode caches: open files not readable'])
      expect(await left({ 'taskdir.pruneBuilds': () => { throw Object.assign(new Error('an earlier one runs'), { errorKind: 'sweep_busy' }) } })).toEqual(['pruneBuilds', 'pruneCaches'])
    })

    it('a machine with no task directory still has its caches cleaned', async () => {
      const f = fakeConn('__local__', [...caps, 'host-cache-prune-v1', 'host-cache-prune-v3'], [])
      const rows = await sweepTaskDirsOnce({ conns: [f.conn], loadTasks: async () => { throw new Error('nothing to load') }, now: NOW, lowDisk: true, localOnly: true })
      expect(f.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.pruneCaches'])
      expect(rows[0].cachesPruned?.files).toBe(1)
    })
  })

  // 2026-11-08: the second refill (30 to 8 GiB) was running tasks' own run folders, not build output.
  // On a low disk the local host measures open tasks' directories and tells each one over the limit.
  it('a low disk tells an open task over the size limit, once a day or again after 2 GB more, never a done one', async () => {
    const GiB = 1024 ** 3
    let sizes = [
      { taskId: 'big', bytes: 9 * GiB, partial: false, top: [{ name: 'runs', bytes: 8 * GiB }, { name: 'notes.md', bytes: 4096 }] },
      { taskId: 'small', bytes: 1 * GiB, partial: false, top: [] },
      { taskId: 'done', bytes: 20 * GiB, partial: false, top: [] },
      { taskId: 'nosession', bytes: 20 * GiB, partial: false, top: [] },
    ]
    const mk = (host: string, caps: string[]) => {
      const f = fakeConn(host, caps, [dir('big', 0.1), dir('small', 0.1), dir('done', 0.1), dir('nosession', 0.1)])
      const send = f.conn.send
      f.conn.send = async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'taskdir.sizes') { f.calls.push([cmd, p]); return { ok: true, sizes: sizes.filter((s) => (p!.taskIds as string[]).includes(s.taskId)) } }
        return send(cmd, p)
      }
      return f
    }
    const loadTasks = async () => [
      { ...task('big', 'IN_PROGRESS'), session_id: 's-big' }, { ...task('small', 'WAITING'), session_id: 's-small' },
      { ...task('done', 'COMPLETE', 3), session_id: 's-done' }, task('nosession', 'TODO'),
    ]
    const told: Array<{ id: string; text: string; messageId: string }> = []
    const tellTask = async (t: { id: string }, text: string, messageId: string) => { told.push({ id: t.id, text, messageId }) }
    const noticeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-size-notice-')), 'told.json')
    const caps = ['task-dir-v1', 'task-dir-sizes-v1']
    const local = mk('__local__', caps)
    const remote = mk('cloud', caps)
    const res = await sweepTaskDirsOnce({ conns: [local.conn, remote.conn], loadTasks, now: NOW, lowDisk: true, freeBytes: 25 * GiB, tellTask, noticeFile, orgOn: true })
    // Only open tasks with a session are measured; only this machine's disk is low.
    expect(local.calls.find((c) => c[0] === 'taskdir.sizes')?.[1]).toEqual({ taskIds: ['big', 'small'] })
    expect(remote.calls.some((c) => c[0] === 'taskdir.sizes')).toBe(false)
    expect(told.map((t) => t.id)).toEqual(['big'])
    expect(told[0].text).toContain('takes 9.0 GB')
    expect(told[0].text).toContain('- runs: 8.0 GB')
    expect(told[0].text).not.toContain('notes.md')
    expect(told[0].text).toContain('Walnut deletes none of it for you')
    expect(res.find((r) => r.host === '__local__')?.toldSize).toEqual(['big'])
    // Not again the same day, also after a restart (the record is on disk) ...
    await sweepTaskDirsOnce({ conns: [mk('__local__', caps).conn], loadTasks, now: NOW + 3_600_000, lowDisk: true, freeBytes: 25 * GiB, tellTask, noticeFile })
    expect(told).toHaveLength(1)
    // ... unless it grew by 2 GB, or a day went by.
    sizes = sizes.map((s) => (s.taskId === 'big' ? { ...s, bytes: 11.5 * GiB } : s))
    await sweepTaskDirsOnce({ conns: [mk('__local__', caps).conn], loadTasks, now: NOW + 7_200_000, lowDisk: true, freeBytes: 25 * GiB, tellTask, noticeFile })
    expect(told).toHaveLength(2)
    // A new notice is new news: its own message id, never a retry the queue would skip.
    expect(told[1].messageId).not.toBe(told[0].messageId)
    await sweepTaskDirsOnce({ conns: [mk('__local__', caps).conn], loadTasks, now: NOW + 7_200_000 + DAY, lowDisk: true, freeBytes: 25 * GiB, tellTask, noticeFile })
    expect(told).toHaveLength(3)
    // A disk that is not low, or a host without the capability, measures nothing.
    const calm = mk('__local__', caps)
    await sweepTaskDirsOnce({ conns: [calm.conn], loadTasks, now: NOW + 3 * DAY, lowDisk: false, tellTask, noticeFile })
    const older = mk('__local__', ['task-dir-v1'])
    await sweepTaskDirsOnce({ conns: [older.conn], loadTasks, now: NOW + 3 * DAY, lowDisk: true, tellTask, noticeFile })
    expect([...calm.calls, ...older.calls].some((c) => c[0] === 'taskdir.sizes')).toBe(false)
    expect(told).toHaveLength(3)
  })

  // 2026-11-09: a task told at 5.45 GiB went on writing for 18 hours while the Mac sat at 13 to 15 GiB,
  // because the notice waited a day. Under the floor (20 GiB) it comes every 6 hours; low only by the
  // watermark, above the floor, once a day as before.
  it('the size notice repeats every 6 hours while free space is under the floor, daily above it', async () => {
    const GiB = 1024 ** 3
    const HOUR = 3_600_000
    const conn = {
      host: '__local__', hasCapability: (c: string) => ['task-dir-v1', 'task-dir-sizes-v1'].includes(c),
      send: async (cmd: string) => {
        if (cmd === 'taskdir.list') return { ok: true, dirs: [dir('big', 0.1)] }
        if (cmd === 'taskdir.sizes') return { ok: true, sizes: [{ taskId: 'big', bytes: 6 * GiB, partial: false, top: [] }] }
        return { ok: false }
      },
    }
    const loadTasks = async () => [{ ...task('big', 'IN_PROGRESS'), session_id: 's-big' }]
    const run = async (freeGiB: number) => {
      const told: number[] = []
      const noticeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-size-notice-')), 'told.json')
      for (const h of [0, 5, 6, 12, 17, 18, 23, 24]) {
        const n = await sweepTaskDirsOnce({ conns: [conn], loadTasks, now: NOW + h * HOUR, lowDisk: true, freeBytes: freeGiB * GiB, tellTask: async () => {}, noticeFile, orgOn: true })
        if (n.find((r) => r.host === '__local__')?.toldSize?.length) told.push(h)
      }
      return told
    }
    expect(await run(13)).toEqual([0, 6, 12, 18, 24])
    expect(await run(25)).toEqual([0, 24])
  })

  // 2026-11-09: finished tasks held 10 GB on a Mac under its floor, most completed hours earlier, and pruning
  // waited a day. A low disk shortens that to an hour on this machine; another host keeps the day.
  it('a low disk prunes a finished task an hour after it completed, on this machine only', async () => {
    const hours = (h: number) => h / 24
    const caps = ['task-dir-v1', 'task-dir-prune-v1']
    const local = fakeConn('__local__', caps, [dir('done2h', hours(2)), dir('done20m', hours(1 / 3))])
    const remote = fakeConn('cloud', caps, [dir('done2h', hours(2))])
    const loadTasks = async () => [task('done2h', 'COMPLETE', hours(2)), task('done20m', 'COMPLETE', hours(1 / 3))]
    await sweepTaskDirsOnce({ conns: [local.conn, remote.conn], loadTasks, now: NOW, lowDisk: true })
    expect(local.calls.find((c) => c[0] === 'taskdir.prune')?.[1]).toEqual({ taskIds: [{ taskId: 'done2h', usedBefore: Date.parse(iso(hours(2))) }] })
    expect(remote.calls.some((c) => c[0] === 'taskdir.prune')).toBe(false)
    const calm = fakeConn('__local__', caps, [dir('done2h', hours(2))])
    await sweepTaskDirsOnce({ conns: [calm.conn], loadTasks, now: NOW, lowDisk: false })
    expect(calm.calls.some((c) => c[0] === 'taskdir.prune')).toBe(false)
  })

  // 2026-11-08 20:08: taskdir.prune timed out on the Mac, and the whole round for that host stopped there.
  it('a step that fails never skips the next one; one that timed out ends the host round, as the host may still run it', async () => {
    const f = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-v1', 'task-dir-prune-builds-v1'], [dir('done', 3), dir('open', 3)])
    const send = f.conn.send
    let failure = 'taskdir.prune: a git call failed'
    f.conn.send = async (cmd: string, p?: Record<string, unknown>) => {
      if (cmd === 'taskdir.prune') { f.calls.push([cmd, p]); throw new Error(failure) }
      return send(cmd, p)
    }
    const loadTasks = async () => [task('done', 'COMPLETE', 2), task('open', 'IN_PROGRESS')]
    const res = await sweepTaskDirsOnce({ conns: [f.conn], loadTasks, now: NOW, lowDisk: false })
    expect(f.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.prune', 'taskdir.pruneBuilds'])
    expect(res[0].buildsPruned?.map((b) => b.taskId)).toEqual(['open'])
    f.calls.length = 0
    failure = 'daemon command timeout: taskdir.prune (300000ms)'
    await sweepTaskDirsOnce({ conns: [f.conn], loadTasks, now: NOW, lowDisk: false })
    expect(f.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.prune'])
  })

  // 2026-12-12: every prune on a dev host kept its directories for borrows it could not walk, and the
  // leader's log never said why nothing was freed. The host's answer names them; the leader says it once a round.
  it('borrows a host could not learn are in the logged result, and warned once for the round', async () => {
    const f = fakeConn('__local__', ['task-dir-v1', 'task-dir-prune-v1'], [dir('done', 30), dir('later', 3)])
    const send = f.conn.send
    const unknown = { count: 2, dirs: ['big-a', 'big-b'] }
    f.conn.send = async (cmd: string, p?: Record<string, unknown>) => {
      const res = await send(cmd, p) as Record<string, unknown>
      return cmd === 'taskdir.remove' || cmd === 'taskdir.prune' ? { ...res, borrowsUnknown: unknown } : res
    }
    const warn = vi.spyOn(log.session, 'warn')
    const info = vi.spyOn(log.session, 'info')
    try {
      const loadTasks = async () => [task('done', 'COMPLETE', 20), task('later', 'COMPLETE', 2)]
      const res = await sweepTaskDirsOnce({ conns: [f.conn], loadTasks, now: NOW, lowDisk: false })
      expect(f.calls.map((c) => c[0])).toEqual(['taskdir.list', 'taskdir.remove', 'taskdir.prune'])
      expect(res[0].borrowsUnknown).toEqual(unknown)
      const warned = warn.mock.calls.filter((c) => /borrows not known/.test(String(c[0])))
      expect(warned).toEqual([['task dir sweep: borrows not known on this host, so every lender stays', { host: '__local__', ...unknown }]])
      const swept = info.mock.calls.find((c) => c[0] === 'task dirs swept')
      expect(swept?.[1]).toMatchObject({ borrowsUnknown: unknown })
      const pruned = info.mock.calls.find((c) => c[0] === 'task dirs pruned')
      expect(pruned?.[1]).toMatchObject({ borrowsUnknown: unknown })
    } finally {
      warn.mockRestore()
      info.mockRestore()
    }
  })

  // Review round 5: no Walnut message reaches Main or a VP while the org is off; and a directory the host
  // did not reach (its deadline) is asked for first next round, so one huge tree cannot starve the rest.
  it('skips an org node while the org is off, and asks first for the directories measured longest ago', async () => {
    const GiB = 1024 ** 3
    const asked: string[][] = []
    const conn = {
      host: '__local__', hasCapability: (c: string) => ['task-dir-v1', 'task-dir-sizes-v1'].includes(c),
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'taskdir.list') return { ok: true, dirs: [dir('vp', 0.1), dir('a', 0.1), dir('b', 0.1)] }
        if (cmd !== 'taskdir.sizes') return { ok: false }
        const ids = p!.taskIds as string[]
        asked.push(ids)
        // The host reaches only the first one before its deadline.
        return { ok: true, sizes: [{ taskId: ids[0], bytes: 9 * GiB, partial: false, top: [] }] }
      },
    }
    const loadTasks = async () => [
      { ...task('vp', 'IN_PROGRESS'), session_id: 's-vp', org_role: 'lead' },
      { ...task('a', 'IN_PROGRESS'), session_id: 's-a' }, { ...task('b', 'IN_PROGRESS'), session_id: 's-b' },
    ]
    const told: string[] = []
    const tellTask = async (t: { id: string }) => { told.push(t.id) }
    const noticeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-size-notice-')), 'told.json')
    const round = (n: number, orgOn: boolean) => sweepTaskDirsOnce({ conns: [conn], loadTasks, now: NOW + n * 3_600_000, lowDisk: true, tellTask, noticeFile, orgOn })
    await round(0, false)
    await round(1, false)
    expect(asked).toEqual([['a', 'b'], ['b', 'a']])
    expect(told).toEqual(['a', 'b'])
    await round(2, true)
    expect(asked[2][0]).toBe('vp')
    expect(told).toEqual(['a', 'b', 'vp'])
  })

  // 2026-11-08: the Mac refilled from 30 to 12 GiB within hours while the watermark (10 GiB) still read ok.
  it('the disk counts as low under the placement floor (20 GiB), before the watermark', async () => {
    const GiB = 1024 ** 3
    expect(await localDiskLow(async () => ({ bavail: 12 * GiB / 4096, bsize: 4096 }))).toBe(true)
    expect(await localDiskLow(async () => ({ bavail: 30 * GiB / 4096, bsize: 4096 }))).toBe(false)
    expect(await localDiskLow(async () => { throw new Error('statfs failed') })).toBe(false)
  })
})
