/**
 * Ratchet: every scheduler of a leader's copies to its followers runs a round when the outward
 * doors open (this server got the write permission), not only at its sweep.
 *
 * A leader without the permission sends nothing: each round fails at the door, and a failed
 * round is not sent again before the sweep (5 to 10 minutes). A leader that got the permission
 * a few seconds after its first rounds left the companion without its config, and a phone's read
 * there was answered as if the experiment were off. The fix is one place: replica-targets.ts
 * tells its listeners when the doors open. A new scheduler that neither listens there nor to the
 * doors itself fails here. The pushes that are not a scheduler of this shape (the projection
 * sweep to the companion) are named in EXTRA.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src/core')

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? tsFiles(p) : e.name.endsWith('.ts') ? [p] : []
  })
}

/** A leader-side scheduler: it starts timers of its own and a follower starts none. */
const isScheduler = (text: string): boolean => /export function start\w+\(/.test(text) && /if \(isFollower\(\)[^)]*\) return \{ stop/.test(text) && /setInterval\(/.test(text)

/** Leader-side sweeps outside replication/ whose refused push waits for the sweep too. */
const EXTRA = ['host-replica-sync.ts', 'projection-cache.ts']

/** The code alone: a comment that names the listener is not a subscription. */
const code = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('copies go again when the doors open', () => {
  const extra = EXTRA.map((f) => path.join(SRC, f))
  const schedulers = [...tsFiles(path.join(SRC, 'replication')).filter((f) => isScheduler(fs.readFileSync(f, 'utf8'))), ...extra]

  it('finds the schedulers it guards', () => {
    const names = schedulers.map((f) => path.relative(SRC, f)).sort()
    expect(names).toEqual(expect.arrayContaining([
      'host-replica-sync.ts', 'projection-cache.ts', 'replication/device-replica.ts', 'replication/kinds/copy-kind.ts', 'replication/search-replica.ts', 'replication/task-replica.ts',
    ]))
  })

  it('each one listens for the doors opening, itself or through the replica targets', () => {
    const deaf = schedulers.filter((f) => !/onReplicaTargetsChanged\(|onOutwardDoorsOpened\(/.test(code(f))).map((f) => path.relative(SRC, f))
    expect(deaf, 'a scheduler whose refused round waits for its sweep: listen with onReplicaTargetsChanged (replica-targets.ts) or onOutwardDoorsOpened (doors.ts)').toEqual([])
  })

  it('the replica targets tell their listeners when the doors open', () => {
    expect(code(path.join(SRC, 'replication/replica-targets.ts'))).toMatch(/onOutwardDoorsOpened\(changed\)/)
  })
})
