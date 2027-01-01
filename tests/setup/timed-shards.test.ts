import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { E2E_SECONDS, timedShard } from './timed-shards'

const ROOT = path.resolve(import.meta.dirname, '../..')
const e2eFiles = (fs.readdirSync(path.join(ROOT, 'tests/e2e'), { recursive: true }) as string[])
  .map((f) => `tests/e2e/${f.split(path.sep).join('/')}`)
  .filter((f) => f.endsWith('.test.ts') && !f.endsWith('.live.test.ts'))

describe('the legs of the e2e tier', () => {
  const legs = Array.from({ length: 12 }, (_, i) => timedShard(e2eFiles, E2E_SECONDS, i + 1, 12))

  it('run every file once', () => {
    expect(legs.flat().sort()).toEqual([...e2eFiles].sort())
  })

  it('are the same whatever order the files were found in', () => {
    const found = [...e2eFiles].reverse()
    expect(Array.from({ length: 12 }, (_, i) => timedShard(found, E2E_SECONDS, i + 1, 12))).toEqual(legs)
  })

  it('take about the same time, where equal counts left one leg three times another', () => {
    const totals = legs.map((l) => l.reduce((n, f) => n + (E2E_SECONDS[f] ?? 0), 0))
    expect(Math.max(...totals) / Math.min(...totals)).toBeLessThan(1.15)
  })

  it('know the time of most files, so the deal is not a guess', () => {
    const untimed = e2eFiles.filter((f) => !(f in E2E_SECONDS))
    expect(untimed.length, `files with no line in tests/setup/e2e-times.json: ${untimed.slice(0, 5).join(', ')}`).toBeLessThan(e2eFiles.length / 4)
  })
})
