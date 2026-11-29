/**
 * A test server removes, when it ends, every folder its run keeps of the data: the snapshot and each folder a daemon
 * keeps beside a data dir (2026-11-29: a task move on a test server left `<snapshot>-transfers`, the moved session's
 * staged transcript, in the temp dir after the server was gone).
 *
 * The class: every `<data dir> + '-<name>'` folder the daemon source makes. A new one fails here until
 * snapshotDirsToRemove names it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { snapshotDirsToRemove } from '../../src/commands/ephemeral-snapshot.js'

const REPO = path.resolve(import.meta.dirname, '../..')

function siblingSuffixes(): string[] {
  const found = new Set<string>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.ts')) {
        // A path, resolved, with a dash-named folder beside it: `path.resolve(bound) + '-transfers'`.
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/resolve\([^()]*\)\s*\+\s*'(-[a-z][a-z-]*)'/g)) found.add(m[1]!)
      }
    }
  }
  walk(path.join(REPO, 'src'))
  return [...found].sort()
}

describe('a test server removes every folder its run kept of the data', () => {
  it('the snapshot and each folder beside a data dir the daemon makes', () => {
    const suffixes = siblingSuffixes()
    expect(suffixes).toContain('-transfers')
    const dirs = snapshotDirsToRemove('/tmp/open-walnut-1-abc')
    expect(dirs[0]).toBe('/tmp/open-walnut-1-abc')
    for (const s of suffixes) expect(dirs).toContain(`/tmp/open-walnut-1-abc${s}`)
  })
})
