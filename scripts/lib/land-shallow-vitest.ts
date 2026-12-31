/**
 * The quick tier's config for scripts/land-shallow.mjs: many guards to a process, in the order they are
 * named (vitest puts the largest file first), so a run that is stopped did the likely ones.
 */
import path from 'node:path'
import { mergeConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import quick from '../../vitest.quick.config'

class AsNamed extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const at = new Map(process.argv.map((a, i) => [a, i]))
    return [...files].sort((a, b) => (at.get(a.moduleId) ?? 0) - (at.get(b.moduleId) ?? 0))
  }
}

export default mergeConfig(quick, { test: { isolate: false, setupFiles: [path.resolve(import.meta.dirname, 'land-shallow-room.ts')], sequence: { sequencer: AsNamed } } })
