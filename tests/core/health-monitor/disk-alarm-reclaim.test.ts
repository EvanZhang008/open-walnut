/**
 * The disk alarm and the reclaim its auto-fix runs agree on when the disk is low.
 * 2026-11-18: disk.free rang at 29 GB (its line is 30) while the task-dir sweep
 * counted the disk low only under its 20 GB floor, so the auto-fix ran a calm round
 * and freed 0.0 GB. Every alarm whose auto-fix is the sweep now makes the sweep a
 * low-disk round while it rings, and no other reclaim reads the floor on its own.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { allAlarms, BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { alarmRinging } from '../../../src/core/health-monitor/index.js'
import type { AlarmInstanceState, AlarmOverride } from '../../../src/core/health-monitor/types.js'
import { diskSweepDetail, tookWords } from '../../../src/core/health-monitor/auto-fix.js'
import { localDiskLow, sweepAlarmLineBytes, sweepAlarmRinging } from '../../../src/core/task-dir-sweep.js'
import { taskDirLowDiskFloorBytes } from '../../../src/lib/task-dir.js'

const GiB = 1024 ** 3
const NOW = Date.parse('2026-11-18T06:00:00Z')
const inst = (id: string, state: AlarmInstanceState['state']): AlarmInstanceState =>
  ({ id, defId: id, state, since: NOW - 60_000, value: 29, evaluatedAt: NOW, history: [], actions: [] })
const monitor = (alarms: AlarmInstanceState[], overrides: Record<string, AlarmOverride> = {}) =>
  ({ alarms: Object.fromEntries(alarms.map((a) => [a.id, a])), overrides, now: () => NOW })
const free = (gib: number) => async () => ({ bavail: (gib * GiB) / 4096, bsize: 4096 })

describe('alarmRinging', () => {
  it.each([
    ['in ALARM', [inst('disk.free', 'ALARM')], {}, true],
    ['OK', [inst('disk.free', 'OK')], {}, false],
    ['no data yet', [inst('disk.free', 'INSUFFICIENT_DATA')], {}, false],
    ['another alarm rings', [inst('host.link', 'ALARM')], {}, false],
    ['turned off', [inst('disk.free', 'ALARM')], { 'disk.free': { enabled: false } }, false],
    ['muted for an hour', [inst('disk.free', 'ALARM')], { 'disk.free': { mutedUntil: NOW + 3_600_000 } }, false],
    ['a mute that ran out', [inst('disk.free', 'ALARM')], { 'disk.free': { mutedUntil: NOW - 1 } }, true],
  ] as const)('%s', (_label, alarms, overrides, expected) => {
    expect(alarmRinging('disk.free', monitor([...alarms], overrides as Record<string, AlarmOverride>))).toBe(expected)
  })

  it('is false where no monitor runs (a test, an isolated server)', () => {
    expect(alarmRinging('disk.free', null)).toBe(false)
  })
})

describe('localDiskLow while the disk alarm rings', () => {
  const floorGiB = taskDirLowDiskFloorBytes(process.env) / GiB
  const disk = BUILTIN_ALARMS.find((a) => a.id === 'disk.free')!
  const between = (floorGiB + disk.threshold) / 2 // above the floor, under the alarm's line

  it('the alarm line sits above the floor, which is why the floor alone missed it', () => {
    expect(disk.threshold).toBeGreaterThan(floorGiB)
  })

  // 2026-12-05: the alarm's line was lowered to 25 GB to quiet its cards, so it stayed quiet at
  // 27.6 GB, and the floor (20) kept the sweep calm: 139 minutes under 30 GB with no low-disk round.
  it('counts the disk low under the built-in line even while the alarm is quiet (its line lowered)', async () => {
    expect(await localDiskLow(free(between), async () => false)).toBe(true)
    expect(await localDiskLow(free(disk.threshold - 0.5), async () => false)).toBe(true)
    expect(await localDiskLow(free(between), async () => { throw new Error('no monitor') })).toBe(true)
  })

  it('above the built-in line only a ringing alarm (its line raised) counts', async () => {
    expect(await localDiskLow(free(disk.threshold + 5), async () => true)).toBe(true)
    expect(await localDiskLow(free(disk.threshold + 5), async () => false)).toBe(false)
  })

  it('still reads the floor when the alarm is quiet or cannot be read', async () => {
    expect(await localDiskLow(free(floorGiB / 2), async () => false)).toBe(true)
    expect(await localDiskLow(free(floorGiB / 2), async () => { throw new Error('no monitor') })).toBe(true)
  })

  it('every built-in free-space alarm the sweep answers is read for its line, whatever its id', async () => {
    const lines = BUILTIN_ALARMS.filter((a) => a.action.autoFix === 'disk-sweep' && a.metric === 'disk.free_gb').map((a) => a.threshold)
    expect(lines.length).toBeGreaterThan(0)
    expect(await sweepAlarmLineBytes()).toBe(Math.max(...lines) * GiB)
    // A sweep-fixed alarm on another metric must say how the sweep reads it before it lands.
    const other = BUILTIN_ALARMS.filter((a) => a.action.autoFix === 'disk-sweep' && a.metric !== 'disk.free_gb')
    expect(other.map((a) => a.id), 'teach localDiskLow this alarm\'s metric').toEqual([])
  })
})

describe('every alarm whose auto-fix is the sweep makes it a low-disk round', () => {
  const sweepers = allAlarms().filter((a) => a.action.autoFix === 'disk-sweep')

  it('has at least the disk alarm', () => {
    expect(sweepers.map((a) => a.id)).toContain('disk.free')
  })

  it.each(sweepers.map((a) => [a.id]))('%s ringing counts', async (id) => {
    expect(await sweepAlarmRinging((a) => a === id)).toBe(true)
  })

  it('no other alarm ringing counts', async () => {
    const others = allAlarms().filter((a) => a.action.autoFix !== 'disk-sweep').map((a) => a.id)
    expect(await sweepAlarmRinging((a) => others.includes(a))).toBe(false)
  })

  it('the auto-fix asks the sweep for a low-disk round, never a calm one it could join', async () => {
    vi.resetModules()
    const sweepTaskDirsNow = vi.fn(async (): Promise<Array<{ host: string; notFinished?: string[]; leftAlone?: string[] }>> => [])
    vi.doMock('../../../src/core/task-dir-sweep.js', () => ({ sweepTaskDirsNow }))
    try {
      const { runAutoFix } = await import('../../../src/core/health-monitor/auto-fix.js')
      const r = await runAutoFix('disk-sweep', process.cwd())
      expect(r.ok).toBe(true)
      expect(sweepTaskDirsNow).toHaveBeenCalledWith({ lowDisk: true })
      // 2026-12-31: a round whose two freeing steps were cut short was recorded as a success.
      sweepTaskDirsNow.mockResolvedValueOnce([{ host: '__local__', notFinished: ['pruneRepos', 'pruneCaches'] }])
      expect(await runAutoFix('disk-sweep', process.cwd())).toMatchObject({ ok: false, detail: expect.stringMatching(/not finished: pruneRepos, pruneCaches; free space .*; took \d+ s$/) })
      sweepTaskDirsNow.mockResolvedValueOnce([{ host: '__local__', leftAlone: ['Xcode caches: a compile runs'] }])
      expect(await runAutoFix('disk-sweep', process.cwd())).toMatchObject({ ok: true, detail: expect.stringContaining('; left alone: Xcode caches: a compile runs;') })
    } finally {
      vi.doUnmock('../../../src/core/task-dir-sweep.js')
      vi.resetModules()
    }
  })
})

describe('the low-disk round the auto-fix asks for', () => {
  // 2026-12-22: 24 minutes for a round whose part on the low disk took 49 seconds.
  it('ends while a round over the other hosts still runs, and asks none of them itself', async () => {
    vi.resetModules()
    const calls: string[] = []
    let release = (): void => {}
    const slow = new Promise<void>((r) => { release = r })
    const conn = (host: string) => ({ host, hasCapability: (c: string) => c === 'task-dir-v1', send: async () => { calls.push(host); if (host !== '__local__') await slow; return { ok: true, dirs: [] } } })
    vi.doMock('../../../src/providers/daemon-connection.js', () => ({ listConnectedDaemonsByHost: () => new Map([['cloud', [conn('cloud')]], ['__local__', [conn('__local__')]]]) }))
    vi.doMock('../../../src/core/subagents/left-runs.js', () => ({ sweepLeftRuns: async () => { calls.push('left-runs') } }))
    vi.doMock('../../../src/core/subagents/registry.js', () => ({ isLightSubagentLive: () => false }))
    vi.doMock('../../../src/core/transfer/pack-cleanup.js', () => ({ pruneLocalTransfers: async () => 0, pruneTransfers: async () => { calls.push('transfers'); return 0 } }))
    vi.doMock('../../../src/core/data-copy-compact.js', () => ({ compactDataCopies: async () => [] }))
    vi.doMock('../../../src/core/workspaces/build-prune.js', () => ({ pruneKeptWorkspaceBuilds: async (o: { onlyHost?: string }) => { calls.push(`workspaces:${o.onlyHost ?? 'every host'}`); return [] } }))
    try {
      const { sweepTaskDirsNow } = await import('../../../src/core/task-dir-sweep.js')
      const all = sweepTaskDirsNow()
      await vi.waitFor(() => expect(calls).toContain('cloud'))
      expect(calls.indexOf('__local__')).toBeLessThan(calls.indexOf('cloud'))
      calls.length = 0
      const low = sweepTaskDirsNow({ lowDisk: true })
      expect(sweepTaskDirsNow({ lowDisk: true })).toBe(low)
      await low
      expect(calls.filter((c) => c !== 'workspaces:__local__')).toEqual(['__local__'])
      release()
      await all
    } finally {
      release()
      for (const m of ['providers/daemon-connection', 'core/subagents/left-runs', 'core/subagents/registry', 'core/transfer/pack-cleanup', 'core/data-copy-compact', 'core/workspaces/build-prune']) vi.doUnmock(`../../../src/${m}.js`)
      vi.resetModules()
    }
  })
})

describe('the line the auto-fix leaves on the alarm', () => {
  it('names what went by kind and the free space before and after', () => {
    const rows = [
      { host: '__local__', removed: ['a'], pruned: [{ taskId: 'b', repos: ['walnut'], builds: ['dd/Build'] }], reposPruned: [{ taskId: 'c', repos: ['x', 'y'], builds: [] }], cachesPruned: { files: 4, bytes: 2.6 * GiB }, workspaceBuilds: 2 },
    ]
    expect(diskSweepDetail(rows, [{ before: 2 * GiB, after: GiB / 2 }], 23.7 * GiB, 27 * GiB)).toBe(
      'cleaned this machine: 1 directory removed, 3 idle checkouts removed, 3 build folders removed, 2.6 GB of caches removed, 1 data copy compressed (1.5 GB saved); free space 23.7 GB before, 27.0 GB after')
  })

  it('says how long it took awake, and over how long when the machine slept in it', () => {
    expect(tookWords(49_000, 49_400)).toBe('; took 49 s')
    expect(tookWords(80_000, 54 * 60_000)).toBe('; took 80 s awake (this machine slept the rest of 54 minutes)')
  })

  it('says nothing was found only when everything was looked at', () => {
    expect(diskSweepDetail([{ host: '__local__' }], [], 24 * GiB, 23 * GiB)).toBe('cleaned this machine: nothing idle to remove was found; free space 24.0 GB before, 23.0 GB after')
    expect(diskSweepDetail([{ host: '__local__', notFinished: ['pruneCaches'] }], [], 24 * GiB, 24 * GiB)).toBe('cleaned this machine: nothing removed; not finished: pruneCaches; free space 24.0 GB before, 24.0 GB after')
    expect(diskSweepDetail([{ host: '__local__', cachesPruned: { files: 1, bytes: 12 * 1024 ** 2 } }], [], 24 * GiB, 24 * GiB)).toContain('12 MB of caches removed')
  })
})

describe('the low-disk floor has one reader for reclaim', () => {
  // A new reclaim that reads the floor itself would again wait under the alarm's line:
  // it goes through localDiskLow instead. The size notice reads it only for its repeat clock.
  const ALLOWED = new Set(['src/core/task-dir-sweep.ts', 'src/core/task-dir-size-notice.ts', 'src/lib/task-dir.ts'])

  it('only the allowed files call taskDirLowDiskFloorBytes', () => {
    const root = path.resolve(__dirname, '../../..')
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.ts') && fs.readFileSync(p, 'utf8').includes('taskDirLowDiskFloorBytes(')) hits.push(path.relative(root, p))
      }
    }
    walk(path.join(root, 'src'))
    expect(hits.filter((h) => !ALLOWED.has(h))).toEqual([])
  })
})
