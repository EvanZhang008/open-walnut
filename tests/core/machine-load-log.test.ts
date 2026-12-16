/**
 * The server's minute line of machine load (src/core/machine-load-log.ts): `ps` TIME read on
 * macOS and Linux, and the busiest processes of a minute named from two readings.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { busiestBetween, parseCpuTime, parsePsCpu } from '../../src/core/machine-load-log.js'

afterEach(() => { vi.restoreAllMocks() })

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
      'garbage line',
    ].join('\n')
    expect(parsePsCpu(text)).toEqual([
      { pid: 1, cpuSec: 10, name: 'launchd' },
      { pid: 412, cpuSec: 721.5, name: 'Example Browser Helper (Renderer)' },
      { pid: 9001, cpuSec: 3, name: 'node' },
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
  it('asks each column with its own -o (Linux ps reads pid=,time=,comm= as one header and prints pids only)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/machine-load-log.ts'), 'utf8')
    expect(src).toContain("execFile('ps', ['-A', '-o', 'pid=', '-o', 'time=', '-o', 'comm=']")
  })
})

describe('the server starts it', () => {
  it('beside the stall recorder, with a switch to turn it off', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/web/server.ts'), 'utf8')
    expect(src).toMatch(/process\.env\.WALNUT_MACHINE_LOAD_LOG !== '0' && !process\.env\.VITEST[\s\S]{0,200}startMachineLoadLog\(\)/)
  })
})
