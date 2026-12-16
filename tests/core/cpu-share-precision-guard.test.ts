/**
 * A test that holds a process's CPU share under a limit reads CPU time precisely enough for it.
 *
 * The bug (2026-12-13, tests/e2e/replica-boot-e2e.test.ts): an idle check read CPU time with
 * `ps -o time=`; procps on Linux prints whole seconds there, so a 15 s window read one crossed
 * second as 1.00 s (6.7%) against a 1% limit (0.15 s) it could never measure, and failed 4 runs in
 * 6 on a Linux dev host. On Linux a test reads /proc/<pid>/stat (utime + stime, in clock ticks).
 *
 * The scan: every file under tests/ that asks ps for the `time=` column also reads
 * /proc/<pid>/stat. A file that reads the column for another reason goes in KEPT with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

const KEPT: Record<string, string> = {
  'tests/scripts/mac-ps-broker.test.ts': 'lists the ps argument shapes the Mac broker accepts; it measures nothing',
  'tests/core/machine-load-log.test.ts': 'checks the ps arguments of the machine load line, which names the busiest processes of a minute (whole seconds are enough there); it holds no share under a limit',
}

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(p)
    return /\.(ts|mjs|js)$/.test(e.name) ? [p] : []
  })
}

describe('a CPU share limit is read with sub-second CPU time', () => {
  it('every test that reads ps TIME also reads /proc/<pid>/stat for Linux', () => {
    const found: string[] = []
    const used = new Set<string>()
    for (const f of files(path.join(ROOT, 'tests'))) {
      const rel = path.relative(ROOT, f)
      const src = fs.readFileSync(f, 'utf8')
      if (!/['"]time=['"]/.test(src)) continue
      if (KEPT[rel]) { used.add(rel); continue }
      if (!/\/proc\/\$\{[^}]+\}\/stat/.test(src)) found.push(rel)
    }
    expect(found, 'read /proc/<pid>/stat utime + stime on Linux: ps TIME there is whole seconds').toEqual([])
    expect(Object.keys(KEPT).filter((k) => !used.has(k)), 'a KEPT entry that matches no file').toEqual([])
  })
})
