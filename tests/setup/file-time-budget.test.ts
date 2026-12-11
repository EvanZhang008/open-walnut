/**
 * The quick tier's per-file time budget (tests/setup/file-time-budget-rule.ts), and that every
 * vitest run of the base config judges each file by it (tests/setup/file-time-budget.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CPU_FAIL_MS, CPU_WARN_MS, FILE_WARN_MS, HOLD_CEILING_MS, HOLD_FAIL_MS, HOLD_WARN_MS, KNOWN_SLOW_QUICK_FILES, isQuickTierFile, judgeFileTime,
} from './file-time-budget-rule.js'
import { SLOW_TEST_FILES } from './slow-tests.js'
import { QUARANTINED_TEST_FILES } from './quarantine.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const QUICK = 'tests/core/some-quick.test.ts'
const at = (wallMs: number, holdMs = 0, scales = [1, 1], file = QUICK, cpuMs = 0, holdCpuMs = holdMs) => judgeFileTime({ file, wallMs, cpuMs, holdMs, holdCpuMs, scales })
const cpu = (cpuMs: number, file = QUICK) => at(cpuMs, 0, [1, 1], file, cpuMs)

describe('a quick-tier file over its time budget', () => {
  it('passes under the budget, is named over its wall or CPU budget, and fails only over CPU_FAIL_MS of its own CPU', () => {
    expect(at(FILE_WARN_MS - 1, 0, [1, 1], QUICK, CPU_WARN_MS - 1)).toEqual({ level: 'ok', lines: [] })
    expect(cpu(CPU_WARN_MS + 1_000).level).toBe('warn')
    const failed = cpu(CPU_FAIL_MS + 1_000)
    expect(failed.level).toBe('fail')
    // It says what the time was, where the bars are, and what to do.
    expect(failed.lines[0]).toMatch(/took 151 s and 151 s of its own CPU\. .*named over 60 s or 60 s of CPU, and fails over 150 s of CPU/)
    expect(failed.lines[0]).toContain('SLOW_TEST_FILES (tests/setup/slow-tests.ts)')
  })

  it('a long wall time with little CPU of its own is named, however long, and never fails', () => {
    const named = at(FILE_WARN_MS + 1_000)
    expect(named.level).toBe('warn')
    expect(named.lines.join('\n')).toContain(QUICK)
    expect(at(FILE_WARN_MS * 20, 0, [1, 1], QUICK, CPU_FAIL_MS - 1).level).toBe('warn')
  })

  it('the wall budget stretches by the larger load factor of the file\'s start and end, never below 1', () => {
    expect(at(FILE_WARN_MS * 2 - 1, 0, [1, 2]).level).toBe('ok')
    expect(at(FILE_WARN_MS * 2 + 1_000, 0, [2, 1]).lines[0]).toContain('at load factor 2')
    expect(at(FILE_WARN_MS + 1_000, 0, [0.2, Number.NaN]).level).toBe('warn')
    // CPU does not grow with the wait: its budget is not stretched.
    expect(at(CPU_FAIL_MS + 1_000, 0, [5], QUICK, CPU_FAIL_MS + 1_000).level).toBe('fail')
  })

  it('a file of the slow tier, the quarantine or the live tier is not judged', () => {
    for (const file of [SLOW_TEST_FILES[0], 'tests/e2e/x.test.ts', 'tests/mcp/a/b.test.ts', 'tests/core/x.live.test.ts', ...QUARANTINED_TEST_FILES.slice(0, 1)]) {
      expect(isQuickTierFile(file), file).toBe(false)
      expect(at(CPU_FAIL_MS * 10, HOLD_CEILING_MS * 2, [1], file, CPU_FAIL_MS * 10).level, file).toBe('ok')
    }
    expect(isQuickTierFile(QUICK)).toBe(true)
  })

  it('a known slow file is named and never failed for its CPU, but still for a held loop', () => {
    const file = Object.keys(KNOWN_SLOW_QUICK_FILES)[0]!
    const v = cpu(CPU_FAIL_MS * 4, file)
    expect(v.level).toBe('warn')
    expect(v.lines[0]).toContain('A known slow quick-tier file')
    expect(at(CPU_FAIL_MS * 4, HOLD_FAIL_MS + 1_000, [1], file, CPU_FAIL_MS * 4, HOLD_FAIL_MS + 1_000).level).toBe('fail')
  })
})

describe('a file that holds its worker\'s event loop', () => {
  it('is named over HOLD_WARN_MS and fails when the stretch spent over HOLD_FAIL_MS of CPU', () => {
    expect(at(30_000, HOLD_WARN_MS - 1).level).toBe('ok')
    expect(at(30_000, HOLD_WARN_MS + 1_000).level).toBe('warn')
    const failed = at(30_000, HOLD_FAIL_MS + 1_000)
    expect(failed.level).toBe('fail')
    expect(failed.lines[0]).toContain('Timeout calling onTaskUpdate')
    expect(HOLD_FAIL_MS).toBeLessThan(HOLD_CEILING_MS)
    expect(HOLD_CEILING_MS).toBeLessThan(60_000)
  })

  it('a stretch that mostly waited for a CPU is named, however long, and never fails', () => {
    expect(at(30_000, HOLD_FAIL_MS + 5_000, [1], QUICK, 0, 5_000).level).toBe('warn')
    expect(at(30_000, HOLD_CEILING_MS * 2, [1], QUICK, 0, HOLD_FAIL_MS - 1).level).toBe('warn')
  })

  it('load stretches when it is named, never past the ceiling', () => {
    expect(at(30_000, HOLD_WARN_MS * 2 - 1_000, [2], QUICK, 0, 1_000).level).toBe('ok')
    expect(at(30_000, HOLD_CEILING_MS - 1_000, [10], QUICK, 0, 1_000).level).toBe('ok')
    expect(at(30_000, HOLD_CEILING_MS + 1_000, [10], QUICK, 0, 1_000).level).toBe('warn')
    // CPU spent in the stretch does not grow with the wait: its bar is not stretched.
    expect(at(30_000, HOLD_CEILING_MS + 1_000, [10], QUICK, 0, HOLD_FAIL_MS + 1_000).level).toBe('fail')
  })

  it('a file over both budgets is named for both', () => {
    expect(at(FILE_WARN_MS + 1_000, HOLD_FAIL_MS + 1_000).lines).toHaveLength(2)
  })
})

describe('the known slow list and the wiring', () => {
  it('lists only quick-tier files on disk, each with its reason, and only shrinks', () => {
    for (const [file, why] of Object.entries(KNOWN_SLOW_QUICK_FILES)) {
      expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
      expect(isQuickTierFile(file), file).toBe(true)
      expect(why.length, file).toBeGreaterThan(20)
    }
    // A file fixed under the budget leaves the list; a new slow file never joins it.
    expect(Object.keys(KNOWN_SLOW_QUICK_FILES).length).toBeLessThanOrEqual(KNOWN_SLOW_LIMIT)
  })

  it('every run of the base config judges each file, before the load factor setup file (which stays last)', () => {
    const config = fs.readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8')
    const budget = config.indexOf("'tests/setup/file-time-budget.ts'")
    const scale = config.indexOf("'tests/setup/load-timeout-scale.ts'")
    expect(budget).toBeGreaterThan(-1)
    expect(scale).toBeGreaterThan(budget)
  })
})

/** The list's length when it was made (2026-12-11). */
const KNOWN_SLOW_LIMIT = 1
