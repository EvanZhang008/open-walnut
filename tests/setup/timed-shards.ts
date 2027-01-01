/**
 * Deals a tier's files to its CI legs by the time each took, not by how many there are.
 * vitest's own `--shard` cuts a sorted list of hashes into equal counts, so legs of the e2e tier
 * ran from 17 to 49 minutes of the same machine's time, and one was cut off at its 40-minute limit
 * with every test green. Each leg works the same deal out from the same table and the same files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

/** What a file costs beside its tests: its worker, its setup and its imports. */
const PER_FILE_SECONDS = 3

/** The files of leg `index` (from 1) of `count`: the longest first, each to the leg with least so far. */
export function timedShard(files: readonly string[], seconds: Readonly<Record<string, number>>, index: number, count: number): string[] {
  const known = Object.values(seconds).sort((a, b) => a - b)
  const middle = known[known.length >> 1] ?? 1
  const cost = (f: string) => (seconds[f] ?? middle) + PER_FILE_SECONDS
  const legs = Array.from({ length: count }, () => ({ total: 0, files: [] as string[] }))
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const leg = legs.reduce((least, l) => (l.total < least.total ? l : least))
    leg.total += cost(f)
    leg.files.push(f)
  }
  return legs[index - 1]?.files ?? []
}

export const E2E_SECONDS: Readonly<Record<string, number>> =
  (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'e2e-times.json'), 'utf8')) as { seconds: Record<string, number> }).seconds

export class TimedE2eSequencer extends BaseSequencer {
  override async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config
    if (!shard) return specs
    const nameOf = (s: TestSpecification) => path.relative(root, s.moduleId).split(path.sep).join('/')
    const mine = new Set(timedShard(specs.map(nameOf), E2E_SECONDS, shard.index, shard.count))
    return specs.filter((s) => mine.has(nameOf(s)))
  }
}
