/**
 * Threads off as a whole (the experiment `threads`): what is kept on disk stays exactly as it is.
 * The store refuses every write at its one door (threads-store.ts mutateThreads, onOnly), so a sweep,
 * a settle or a late turn end changes nothing, and a new writer cannot forget the rule: the file is
 * byte for byte what it was, a closed thread past its week included. On again, the same calls write.
 * The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-off-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { keepOldMergedIds } from '../../../src/core/org/thread-merged-ids.js'
import { quietSettledThreads } from '../../../src/core/sessions/owed-waits.js'

const NODE = 'node-threads-off-store'
const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const OPEN = 'th-0000000f0001'
const OLD = 'th-0000000f0002'
const threads = () => [
  { id: OPEN, title: 'Fence posts', titled: true, createdAt: ago(2), updatedAt: ago(1), state: 'needs', tasks: ['task-fence'],
    messages: [{ id: 'tm-f00001', at: ago(2), text: 'Which wood for the posts?', via: 'chat' }] },
  { id: OLD, title: 'Compost bin', titled: true, createdAt: ago(30), updatedAt: ago(10), state: 'answered', reply: 'Built.', replyAt: ago(11),
    closed: { how: 'acked', by: 'human', at: ago(10) },
    messages: [{ id: 'tm-f00002', at: ago(30), text: 'Build the compost bin.', via: 'chat', answer: { text: 'Built.', at: ago(11) } }] },
]
const file = () => path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
function seed(): string {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  const bytes = JSON.stringify({ version: 1, taskId: NODE, threads: threads() })
  fs.writeFileSync(file(), bytes)
  return bytes
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => setThreadsOn(true))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the thread store while Threads are off', () => {
  it('refuses a write in plain words and leaves the file as it was', async () => {
    const bytes = seed()
    setThreadsOn(false)
    await expect(store.patchThread(NODE, OPEN, { state: 'pending' }, 'human')).rejects.toMatchObject({ status: 409, message: store.THREADS_OFF_WRITE })
    expect(store.THREADS_OFF_WRITE).toContain('Threads are off in this Walnut')
    expect(fs.readFileSync(file(), 'utf8')).toBe(bytes)
  })

  it('the pass over closed threads writes nothing', async () => {
    const bytes = seed()
    setThreadsOn(false)
    expect(await store.markClosedThreads()).toBe(0)
    expect(fs.readFileSync(file(), 'utf8')).toBe(bytes)
  })

  it('a close that settled its ask and the merged-ids pass write nothing', async () => {
    const bytes = seed()
    setThreadsOn(false)
    expect(await quietSettledThreads('task-fence', [{ threads: [`${NODE}/${OPEN}`] }], 'human')).toBe(0)
    expect(await keepOldMergedIds()).toEqual({ tasks: 0, added: 0 })
    expect(fs.readFileSync(file(), 'utf8')).toBe(bytes)
  })

  it('on again, a write lands and the closed thread past its week stays stored', async () => {
    const before = (JSON.parse(seed()) as { threads: Array<{ id: string }> }).threads.map((t) => t.id)
    setThreadsOn(false)
    expect(await store.markClosedThreads()).toBe(0)
    setThreadsOn(true)
    await store.markClosedThreads()
    expect((await store.readThreads(NODE)).threads.map((t) => t.id)).toEqual([OPEN])
    const moved = await store.patchThread(NODE, OPEN, { state: 'pending' }, 'human')
    expect(moved.state).toBe('pending')
    const kept = JSON.parse(fs.readFileSync(file(), 'utf8')) as { threads: Array<{ id: string }> }
    expect(kept.threads.map((t) => t.id)).toEqual(before)
  })

  it('every write of the store goes through the one door that asks (a new way to write fails here)', () => {
    const src = fs.readFileSync(new URL('../../../src/core/org/threads-store.ts', import.meta.url), 'utf8')
    // The door asks before anything else is read or written.
    expect(src).toMatch(/async function mutateThreads<R>\([^\n]*\n\s*leaderOnly\(\);\n\s*onOnly\(\);/)
    // So does the one change of older threads (thread-one-shape-run.ts), which writes the stored threads past that door.
    expect(src).toMatch(/export async function rewriteThreads\([^\n]*\n\s*leaderOnly\(\);\n\s*onOnly\(\);/)
    // The third is the marks older cards get once (thread-old-reads.ts), asked for by the two lines that ask whether Threads are on.
    expect(src).toMatch(/const oldReadsFirst = [^\n]*\(threadsOnNow\(\) && !isFollower\(\) \? oldReadsGiven\(/)
    expect(src).toMatch(/export const giveOldReadsEverywhere = [^\n]*if \(threadsOnNow\(\) && !isFollower\(\)\) await giveOldReads\(/)
    expect(src.match(/\bdbPutOnThreads\(/g) ?? []).toHaveLength(1)
    // The JSON store is written in those three places alone; the database's rows are marked only by the pass over closed threads, which asks too.
    expect(src.match(/\bupdateJsonFile</g) ?? []).toHaveLength(3)
    expect(src.match(/\bdbRewriteNode\(/g) ?? []).toHaveLength(1)
    expect(src.match(/\bdbMutateThreads\(/g) ?? []).toHaveLength(1)
    expect(src.match(/\bdbMarkParents\(/g) ?? []).toHaveLength(1)
    expect(src).toMatch(/export async function markClosedThreads\([^\n]*\n\s*if \(isFollower\(\) \|\| !threadsOnNow\(\)\) return 0;/)
  })
})
