/**
 * Guard: the Threads benchmark asks no model (2026-12-18: its small-model read of each day was
 * removed; the benchmark keeps only what it counts from the threads). Fails when a file of the
 * benchmark reaches a door to a model again: the thread check's reads (thread-audit-call.ts
 * auditRead), the fast-model call (fast-model-call.ts callFastModel) or the cheap-model route
 * (cheap-model.ts), by a static or a dynamic import. The runtime half is in
 * tests/e2e/thread-benchmark.test.ts (every door wrapped, none may be touched by a count).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const ORG = path.join(ROOT, 'src/core/org')
/** The benchmark's own files: its clock and counts, its rows, its op and its routes. */
const FILES = [
  ...fs.readdirSync(ORG).filter((f) => /^thread-benchmark.*\.ts$/.test(f)).map((f) => `src/core/org/${f}`),
  'src/ops/thread-benchmark.ts',
  'src/web/routes/thread-benchmark-v1.ts',
]
const DOORS = /thread-audit-call|fast-model-call|cheap-model|\bauditRead\b|\bcallFastModel\b|\bsetAuditReadOverride\b/

describe('the Threads benchmark asks no model', () => {
  it('finds its files', () => {
    expect(FILES).toEqual(expect.arrayContaining(['src/core/org/thread-benchmark.ts', 'src/core/org/thread-benchmark-rules.ts', 'src/core/org/thread-benchmark-store.ts']))
  })

  it.each(FILES.map((f) => [f]))('%s reaches no door to a model', (rel) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    const hits = text.split('\n').map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => DOORS.test(line) && !/^\s*(\*|\/\/)/.test(line))
    expect(hits.map(({ n, line }) => `${rel}:${n}: ${line.trim()}`), 'the benchmark counts from the threads alone: no model call').toEqual([])
  })
})
