/**
 * The server's minute line of machine load (src/core/machine-load-log.ts): `ps` TIME read on
 * macOS and Linux, and the busiest processes of a minute named from two readings.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { START_CPU_READ_MS, busiestBetween, logStartLoad, parseCpuTime, parsePsCpu, seenCpuSec, startMachineLoadLog, type CpuTotals, type ProcCpu } from '../../src/core/machine-load-log.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('parseCpuTime', () => {
  it('reads macOS and Linux ps TIME', () => {
    expect(parseCpuTime('0:01.25')).toBeCloseTo(1.25)
    expect(parseCpuTime('12:30.00')).toBe(750)
    expect(parseCpuTime('1:02:03')).toBe(3723)
    expect(parseCpuTime('2-01:00:00')).toBe(2 * 86_400 + 3600)
    expect(parseCpuTime('00:00:07')).toBe(7)
    expect(parseCpuTime('n/a')).toBeNull()
  })
})

describe('parsePsCpu', () => {
  it('takes the pid, the time and the last part of a command path with spaces', () => {
    const text = [
      '    1   0:10.00 /sbin/launchd',
      '  412  12:01.50 /Applications/Example Browser.app/Contents/Frameworks/Example Browser Helper (Renderer).app/Contents/MacOS/Example Browser Helper (Renderer)',
      ' 9001 00:00:03 node',
      '   17 00:00:02 ksoftirqd/3',
      '   18 00:00:01 kworker/u96:2-events_unbound',
      ' 9002 00:00:04 ./node_modules/.bin/esbuild',
      'garbage line',
    ].join('\n')
    expect(parsePsCpu(text)).toEqual([
      { pid: 1, cpuSec: 10, name: 'launchd' },
      { pid: 412, cpuSec: 721.5, name: 'Example Browser Helper (Renderer)' },
      { pid: 9001, cpuSec: 3, name: 'node' },
      { pid: 17, cpuSec: 2, name: 'ksoftirqd/3' },
      { pid: 18, cpuSec: 1, name: 'kworker/u96:2-events_unbound' },
      { pid: 9002, cpuSec: 4, name: 'esbuild' },
    ])
  })
})

describe('busiestBetween', () => {
  it('names the names that used the most CPU in the minute, summed over their processes', () => {
    const prev = new Map([[10, 100], [11, 50], [12, 5], [13, 1]])
    const now = [
      { pid: 10, cpuSec: 130, name: 'Renderer' }, // 30 s
      { pid: 11, cpuSec: 80, name: 'Renderer' }, // 30 s
      { pid: 12, cpuSec: 50, name: 'indexer' }, // 45 s
      { pid: 13, cpuSec: 1.6, name: 'idle-thing' }, // 0.6 s: 1%
      { pid: 14, cpuSec: 6, name: 'new-one' }, // started in the minute: 6 s
    ]
    expect(busiestBetween(prev, now, 60)).toEqual(['Renderer:100', 'indexer:75', 'new-one:10'])
    expect(busiestBetween(prev, now, 60, 1)).toEqual(['Renderer:100'])
    expect(busiestBetween(prev, now, 0)).toEqual([])
  })
})

describe('the ps it runs', () => {
  it('asks each column with its own -o (Linux ps reads pid=,time=,comm= as one header and prints pids only), started off the loop', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/machine-load-log.ts'), 'utf8')
    expect(src).toContain("['-A', '-o', 'pid=', '-o', 'time=', '-o', 'comm=']")
    expect(src).toMatch(/import \{ execFile \} from '\.\.\/lib\/spawn-off-thread\.js'/)
    expect(src).not.toMatch(/from 'node:child_process'/)
  })
})

describe('the minute line', () => {
  it('runs no ps at start; its first tick writes a line without busiest, then one line a tick; skips a tick while ps is out', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const lines: Array<Record<string, unknown>> = []
    let cpu: CpuTotals = { idle: 0, total: 0 }
    let procs: ProcCpu[] = [{ pid: 1, cpuSec: 10, name: 'a' }]
    let calls = 0
    let stall = false
    const stop = startMachineLoadLog(60_000, {
      ps: () => { calls++; return stall ? new Promise<ProcCpu[] | null>(() => {}) : Promise.resolve(procs) },
      cpu: () => cpu,
      write: (line) => lines.push(line),
    })
    expect(calls).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toHaveProperty('busiest')
    // A minute: 8 cores x 60 s = 480 s of core time, 120 s of it busy; the one process seen used 30 s.
    cpu = { idle: 360_000, total: 480_000 }
    procs = [{ pid: 1, cpuSec: 40, name: 'a' }]
    await vi.advanceTimersByTimeAsync(60_000)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ cpuPct: 25, busiest: ['a:50'], unseenPct: 150 })
    // A ps still out when the next tick comes: that tick runs none.
    stall = true
    await vi.advanceTimersByTimeAsync(60_000)
    const before = calls
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(before)
    stop()
  })

  it('writes nothing once stopped, even for a ps that comes back after', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const lines: unknown[] = []
    let answer: ((p: ProcCpu[]) => void) | null = null
    const stop = startMachineLoadLog(60_000, {
      ps: () => new Promise<ProcCpu[] | null>((r) => { answer = r }),
      cpu: () => ({ idle: 0, total: 0 }),
      write: (line) => lines.push(line),
    })
    await vi.advanceTimersByTimeAsync(60_000)
    stop()
    ;(answer as ((p: ProcCpu[]) => void) | null)?.([])
    await vi.advanceTimersByTimeAsync(0)
    expect(lines).toEqual([])
  })

  it('counts the CPU of the processes it saw, a new one from 0', () => {
    expect(seenCpuSec(new Map([[1, 10]]), [{ pid: 1, cpuSec: 12, name: 'a' }, { pid: 2, cpuSec: 3, name: 'b' }])).toBe(5)
  })
})

describe('a start on an overloaded machine', () => {
  // `busy` is the share of the CPU in use during the start's reading; null: the counters did not move.
  const start = async (o: { load: number; busy: number | null; platform?: NodeJS.Platform }) => {
    const said: Array<[string, Record<string, unknown>]> = []
    const waits: number[] = []
    let cpu: CpuTotals = { idle: 500, total: 1000 }
    await logStartLoad({
      load1: () => o.load, cores: () => 14, cpu: () => cpu, platform: o.platform ?? 'darwin',
      wait: async (ms) => { waits.push(ms); if (o.busy !== null) cpu = { idle: 500 + (100 - o.busy), total: 1100 } },
      warn: (line) => said.push(['warn', line]), info: (line) => said.push(['info', line]),
    })
    return { said, waits }
  }

  it('on macOS a high load with CPU to spare is a plain line, with a busy CPU a warning', async () => {
    expect(await start({ load: 70, busy: 72 })).toEqual({ said: [['info', { load1: 70, cores: 14, cpuPct: 72 }]], waits: [START_CPU_READ_MS] })
    expect((await start({ load: 70, busy: 79.6 })).said[0]![0]).toBe('info')
    expect((await start({ load: 70, busy: 80 })).said).toEqual([['warn', { load1: 70, cores: 14, cpuPct: 80 }]])
    expect((await start({ load: 70, busy: null })).said).toEqual([['warn', { load1: 70, cores: 14, cpuPct: null }]])
  })

  it('elsewhere the load alone warns, at once', async () => {
    expect(await start({ load: 70, busy: 10, platform: 'linux' })).toEqual({ said: [['warn', { load1: 70, cores: 14 }]], waits: [] })
  })

  it('says nothing and reads nothing at 2 per core or less', async () => {
    expect(await start({ load: 28, busy: 99 })).toEqual({ said: [], waits: [] })
  })
})

describe('the server starts it', () => {
  it('beside the stall recorder, with a switch to turn it off', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/web/server.ts'), 'utf8')
    expect(src).toMatch(/process\.env\.WALNUT_MACHINE_LOAD_LOG !== '0' && !process\.env\.VITEST[\s\S]{0,200}startMachineLoadLog\(\)/)
    expect(src).toMatch(/shutdownStep\('machine load log', async \(\) => \{ stopMachineLoadLog\?\.\(\)/)
  })
})
