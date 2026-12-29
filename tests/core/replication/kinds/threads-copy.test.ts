/**
 * The `threads` copy kind (core/replication/kinds/threads.ts, threads-follower.ts): a host holds the
 * Threads of the tasks that live on it and of nothing else, a removal never reaches the leader's own
 * files, a cut round leaves the version before it whole, and the leader reads a node again only when
 * it changed. One process is both sides: the role is the leader's but while a step is answered.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'
import { startCopyHarness, stepsSince, type CopyHarness } from '../../../helpers/copy-kind-harness.js'

const box = vi.hoisted(() => ({ cloud: false }))
vi.mock('../../../../src/constants.js', () => ({ ...createMockConstants('walnut-copy-threads'), get CLOUD_MODE() { return box.cloud } }))
const store = vi.hoisted(() => ({ tasks: [] as Array<Record<string, unknown>>, sessions: [] as Array<Record<string, unknown>>, writes: new Set<() => void>() }))
vi.mock('../../../../src/core/task-manager.js', async (orig) => ({ ...(await orig<object>()), taskStoreForReplica: async () => ({ tasks: store.tasks }) }))
vi.mock('../../../../src/core/session-tracker.js', async (orig) => ({ ...(await orig<object>()), sessionRowsForReplica: async () => store.sessions,
  onSessionStoreWrite: (cb: () => void) => { store.writes.add(cb); return () => { store.writes.delete(cb) } } }))

import { WALNUT_HOME } from '../../../../src/constants.js'
import { bus } from '../../../../src/core/event-bus.js'
import { _setRacyMsForTest } from '../../../../src/utils/json-kept.js'
import { _resetServerRoleForTesting } from '../../../../src/core/server-role.js'
import { syncCopyKinds, type CopyTarget } from '../../../../src/core/replication/kinds/copy-kind.js'
import { hostPrivacyOf } from '../../../../src/core/replication/host-private.js'
import { THREADS_KIND, _resetThreadsKindForTesting, _threadsCopyReadsForTesting } from '../../../../src/core/replication/kinds/threads.js'
import { THREAD_PART_BYTES, THREAD_PART_MAX_BYTES, threadOfParts, threadParts } from '../../../../src/core/replication/kinds/threads-wire.js'
import {
  THREADS_REMOVAL_FLOOR, _resetThreadsCopyForTesting, copiedThreadNodes, readCopiedNode, removeCopiedNode, threadsCopyAsOf,
} from '../../../../src/core/replication/kinds/threads-follower.js'
import { _resetReplicaStatusForTesting, forgetKindManifests } from '../../../../src/core/replication/replica-status.js'
import { emptyThreads, openThread, updateThread } from '../../../../src/core/org/threads-model.js'
import type { ThreadsFile } from '../../../../src/core/org/thread-types.js'

const ENV = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
const saved: Record<string, string | undefined> = {}
const T0 = '2026-12-29T08:00:00.000Z'
const HOLD = { target: 'acme', state: 'chosen', at: T0 }
let h: CopyHarness
let target: CopyTarget

function role(side: 'leader' | 'host' | 'companion'): void {
  for (const k of ENV) delete process.env[k]
  if (side === 'host') Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
  box.cloud = side === 'companion'
  _resetServerRoleForTesting()
}
/** A target whose steps are answered by this process as `side`. */
const answeredAs = (side: 'host' | 'companion', over: Partial<CopyTarget> = {}): CopyTarget => ({
  ...h.target, ...over,
  post: async (p, o) => { role(side); try { return await h.target.post(p, o) } finally { role('leader') } },
})
const onHost = async <T>(fn: () => Promise<T>): Promise<T> => { role('host'); try { return await fn() } finally { role('leader') } }

const nodeFile = (id: string): string => path.join(WALNUT_HOME, 'org', 'threads', `${id}.json`)
const copyDir = (id = ''): string => path.join(WALNUT_HOME, 'cache', 'replica', 'threads', id)
let stamp = Date.now() / 1000 - 100_000

/** Two threads on a node, as the leader stores them. */
function threadsOf(id: string, titles: string[]): ThreadsFile {
  let file = emptyThreads(id)
  for (const [i, title] of titles.entries()) {
    file = openThread(file, { title, text: `${title}, said first`, from: 'node', state: 'working', id: `th-${String(i + 1).repeat(12)}` }, `task:${id}`, T0).file
  }
  return file
}
async function writeLeader(file: ThreadsFile): Promise<void> {
  await fsp.mkdir(path.dirname(nodeFile(file.taskId)), { recursive: true })
  await fsp.writeFile(nodeFile(file.taskId), JSON.stringify(file))
  // Each write has a time of its own, long enough ago for the store to trust it.
  stamp += 10
  await fsp.utimes(nodeFile(file.taskId), stamp, stamp)
}
const task = (id: string, more: Record<string, unknown> = {}) => ({ id, title: id, phase: 'IN_PROGRESS', ...more })
const session = (sid: string, taskId: string, host: string, more: Record<string, unknown> = {}) => ({ claudeSessionId: sid, taskId, host, ...more })

async function round(t: CopyTarget = target) {
  forgetKindManifests(['threads'])
  const r = await syncCopyKinds([THREADS_KIND], { targets: () => [t], privacy: async () => hostPrivacyOf(store.tasks as never, store.sessions as never) })
  return r[0]
}
const titlesHere = (id: string) => onHost(async () => (await readCopiedNode(id))?.file.threads.map((t) => t.title))
const nodesHere = () => onHost(async () => (await copiedThreadNodes()).sort())

beforeAll(async () => {
  for (const k of ENV) saved[k] = process.env[k]
  h = await startCopyHarness()
  target = answeredAs('host')
})
afterAll(async () => {
  _setRacyMsForTest(null)
  await h.close()
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  role('leader')
  // A file written a moment ago has a version of its own at once.
  _setRacyMsForTest(0)
  _resetThreadsKindForTesting()
  _resetThreadsCopyForTesting()
  _resetReplicaStatusForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  h.calls.length = 0
  store.tasks = [
    task('lead-0001'), task('worker-01', { parent_task_id: 'lead-0001' }),
    // Held for a tracker, and run on another machine: never here, nor what is under it.
    task('held-away', { parent_task_id: 'lead-0001', sync_hold: HOLD }), task('held-kid', { parent_task_id: 'held-away' }),
    // Held, and run here.
    task('held-here', { parent_task_id: 'lead-0001', sync_hold: HOLD }),
    task('mac-task'), task('other-host'), task('no-thread', { parent_task_id: 'worker-01' }),
  ]
  store.sessions = [
    session('s-lead', 'lead-0001', 'devbox'), session('s-held', 'held-away', 'otherbox'), session('s-here', 'held-here', 'devbox'),
    session('s-mac', 'mac-task', '__local__'), session('s-other', 'other-host', 'otherbox'),
  ]
  for (const id of ['lead-0001', 'worker-01', 'held-away', 'held-kid', 'held-here', 'mac-task', 'other-host']) await writeLeader(threadsOf(id, [`${id} one`, `${id} two`]))
})

describe('which threads a host holds', () => {
  it('those of the tasks that run on it and of the tasks under them, a held one that runs elsewhere left out, and nothing else', async () => {
    expect(await round()).toMatchObject({ action: 'synced' })
    expect(await nodesHere()).toEqual(['held-here', 'lead-0001', 'no-thread', 'worker-01'])
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two'])
    // An open task with none yet says so.
    expect(await titlesHere('no-thread')).toEqual([])
    const sent = h.calls.map((c) => c.text).join('\n')
    for (const id of ['held-away', 'held-kid', 'mac-task', 'other-host']) expect(sent, `${id} never crossed the link`).not.toContain(id)
  })

  it('reads as the leader stores them, message for message', async () => {
    await round()
    const { readThreads } = await import('../../../../src/core/org/threads-store.js')
    const want = await readThreads('lead-0001')
    expect(await onHost(async () => JSON.parse(JSON.stringify((await readCopiedNode('lead-0001'))!.file)))).toEqual(JSON.parse(JSON.stringify(want)))
  })

  it('a task that moved to another host, or that the leader no longer has, is gone here at the next round', async () => {
    await round()
    store.sessions = store.sessions.map((s) => (s.claudeSessionId === 's-lead' ? { ...s, host: 'otherbox' } : s))
    await round()
    expect(await nodesHere()).toEqual(['held-here'])
    expect(fs.readdirSync(copyDir())).toEqual(['held-here'])
    store.tasks = store.tasks.filter((t) => t.id !== 'held-here')
    store.sessions = store.sessions.filter((s) => s.taskId !== 'held-here')
    await round()
    expect(await nodesHere()).toEqual([])
    expect(fs.readdirSync(copyDir())).toEqual([])
  })

  it('most of many copies go in one round when their tasks moved; a leader that lost its store removes none', async () => {
    const ids = Array.from({ length: THREADS_REMOVAL_FLOOR }, (_, i) => `bulk-${String(i).padStart(3, '0')}`)
    store.tasks = ids.map((id) => task(id))
    store.sessions = ids.map((id) => session(`s-${id}`, id, 'devbox'))
    for (const id of ids) await writeLeader(threadsOf(id, ['one']))
    await round()
    expect(await nodesHere()).toHaveLength(ids.length)
    await fsp.rename(path.join(WALNUT_HOME, 'org', 'threads'), path.join(WALNUT_HOME, 'org', 'lost'))
    store.tasks = []
    expect(await round()).toMatchObject({ action: 'failed', error: 'manifest_removes_most_rows' })
    expect(await nodesHere()).toHaveLength(ids.length)
    await fsp.rename(path.join(WALNUT_HOME, 'org', 'lost'), path.join(WALNUT_HOME, 'org', 'threads'))
    store.tasks = ids.map((id) => task(id))
    store.sessions = store.sessions.map((s) => ({ ...s, host: s.taskId === ids[0] ? 'devbox' : 'otherbox' }))
    await round()
    expect(await nodesHere()).toEqual([ids[0]])
  })
})

describe('what wakes a round', () => {
  it('a session that moved to another machine, was archived, or a task put under another; a session write that moves nothing does not', async () => {
    const soon = vi.fn()
    const stop = THREADS_KIND.watch!(soon)
    try {
      await vi.waitFor(() => expect(store.writes.size).toBe(1))
      const wrote = () => { for (const cb of store.writes) cb() }
      // Its first look is what later ones are compared with.
      const looked = vi.fn()
      store.sessions = new Proxy(store.sessions, { get: (o, k, r) => { if (k === 'map') looked(); return Reflect.get(o, k, r) } })
      wrote()
      await vi.waitFor(() => expect(looked).toHaveBeenCalled(), { timeout: 10_000 })
      expect(soon).not.toHaveBeenCalled()
      const after = async (change: () => void, n: number) => { change(); await vi.waitFor(() => expect(soon).toHaveBeenCalledTimes(n), { timeout: 10_000 }) }
      await after(() => { store.sessions = store.sessions.map((s) => (s.taskId === 'lead-0001' ? { ...s, host: 'otherbox' } : s)); wrote() }, 1)
      await after(() => { store.sessions = store.sessions.map((s) => (s.taskId === 'held-here' ? { ...s, archived: true } : s)); wrote() }, 2)
      await after(() => { store.tasks = store.tasks.map((t) => (t.id === 'mac-task' ? { ...t, parent_task_id: 'lead-0001' } : t)); bus.emit('task:updated', { id: 'mac-task' }, ['web-ui'], { source: 'test' }) }, 3)
    } finally { stop() }
    expect(store.writes.size).toBe(0)
  }, 60_000)
})

describe('the companion', () => {
  it('is never sent the kind, and refuses it, an older or a newer one alike', async () => {
    const companion = answeredAs('companion', { id: 'companion', kind: 'companion', program: undefined })
    expect(await round(companion)).toBeUndefined()
    expect(h.calls).toHaveLength(0)
    for (const op of ['sync', 'put', 'status', 'purge']) {
      const r = await companion.post({ op, kind: 'threads', schemaVersion: 1, entries: [], rows: [], asOf: Date.now() })
      expect(r).toMatchObject({ ok: false, status: 404, error: 'unknown_kind' })
    }
    expect(fs.existsSync(copyDir())).toBe(false)
  })

  it('an older host that knows no such kind rests it', async () => {
    const older: CopyTarget = { ...target, post: async () => ({ ok: false, outcome: 'unsupported', status: 404, error: 'unknown_kind' }) }
    expect(await round(older)).toMatchObject({ action: 'unsupported' })
    expect(await round(older)).toMatchObject({ action: 'unsupported', error: 'unknown_kind' })
  })
})

describe('a removal takes the copy alone', () => {
  it('beside the leader\'s own file of the same id: its bytes and time stay', async () => {
    await round()
    const before = { bytes: await fsp.readFile(nodeFile('lead-0001'), 'utf8'), mtime: fs.statSync(nodeFile('lead-0001')).mtimeMs }
    expect(fs.existsSync(copyDir('lead-0001'))).toBe(true)
    await onHost(() => removeCopiedNode('lead-0001'))
    expect(fs.existsSync(copyDir('lead-0001'))).toBe(false)
    expect({ bytes: await fsp.readFile(nodeFile('lead-0001'), 'utf8'), mtime: fs.statSync(nodeFile('lead-0001')).mtimeMs }).toEqual(before)
  })

  it('a leader process refuses to remove anything', async () => {
    await round()
    await expect(removeCopiedNode('lead-0001')).rejects.toThrow('only a follower')
    expect(fs.existsSync(path.join(copyDir('lead-0001'), 'node.json'))).toBe(true)
  })

  it('a name that is no task id, and a folder that is a link out of the copy, are refused', async () => {
    await round()
    for (const id of ['..', '../../../org/threads', '.', 'a/b', '']) await expect(onHost(() => removeCopiedNode(id)), id).rejects.toThrow('not a task id')
    await fsp.symlink(path.join(WALNUT_HOME, 'org', 'threads'), copyDir('linked'))
    await expect(onHost(() => removeCopiedNode('linked'))).rejects.toThrow('not a folder of the copy')
    expect(fs.readdirSync(path.join(WALNUT_HOME, 'org', 'threads'))).toHaveLength(7)
  })

  it('a purge (the host\'s choice turned the kind off) takes every copy and no original', async () => {
    await round()
    const r = await answeredAs('host').post({ op: 'purge', kind: 'threads', schemaVersion: 1 })
    expect(r).toMatchObject({ ok: true, reply: { purged: true, removed: 4 } })
    expect(await nodesHere()).toEqual([])
    expect(fs.readdirSync(path.join(WALNUT_HOME, 'org', 'threads'))).toHaveLength(7)
  })
})

describe('what a round costs', () => {
  it('a node is read again only when it changed, and only its changed rows are sent', async () => {
    await round()
    const reads = _threadsCopyReadsForTesting()
    // The nodes of tasks that live on no host are never read.
    expect(reads).toBe(6)
    const from = h.calls.length
    await round()
    expect(_threadsCopyReadsForTesting()).toBe(reads)
    expect(stepsSince(h.calls, from)).toEqual(['status:threads'])
    const next = updateThread(threadsOf('worker-01', ['worker-01 one', 'worker-01 two']), 'th-222222222222', { title: 'worker-01 two, renamed' }, 'task:worker-01', '2026-12-29T09:00:00.000Z').file
    await writeLeader(next)
    const at = h.calls.length
    expect(await round()).toMatchObject({ action: 'synced', sent: 2 })
    expect(_threadsCopyReadsForTesting()).toBe(reads + 1)
    // The thread's one part and its node row, proven by the digest: no manifest.
    expect(stepsSince(h.calls, at)).toEqual(['put:threads:2+digest'])
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two, renamed'])
    expect(fs.readdirSync(copyDir('worker-01')).filter((f) => f.startsWith('th-222222222222'))).toHaveLength(1)
  })

  it('a long thread goes in parts within the wire\'s batch, and a new message sends its last part and its head alone', async () => {
    const long = threadsOf('worker-01', ['long'])
    const words = (n: number) => ({ id: `tm-${String(n).padStart(12, '0')}`, at: T0, text: `message ${n} ${'x'.repeat(8_000)}`, via: 'chat' })
    ;(long.threads[0] as { messages: unknown[] }).messages = Array.from({ length: 60 }, (_, i) => words(i))
    await writeLeader(long)
    await round()
    const puts = h.calls.filter((c) => c.op === 'put')
    expect(Math.max(...puts.map((c) => c.bytes))).toBeLessThan(400 * 1024)
    expect(await onHost(async () => (await readCopiedNode('worker-01'))!.file.threads[0]!.messages.length)).toBe(60)
    ;(long.threads[0] as { messages: unknown[] }).messages.push(words(60))
    await writeLeader(long)
    const from = h.calls.length
    // The last part and the node row; part 0 only when the thread's own fields moved.
    expect(await round()).toMatchObject({ action: 'synced', sent: 2 })
    expect(h.calls.slice(from).reduce((n, c) => n + c.bytes, 0)).toBeLessThan(2 * THREAD_PART_BYTES)
    expect(await onHost(async () => (await readCopiedNode('worker-01'))!.file.threads[0]!.messages.at(-1)!.id)).toBe('tm-000000000060')
  })

  it('a thread with a part too large to cross is named as absent; the rest of its node is here', async () => {
    const big = threadsOf('worker-01', ['small', 'big'])
    ;(big.threads[1] as { messages: unknown[] }).messages = [{ id: 'tm-aaaaaaaaaaaa', at: T0, text: 'x'.repeat(THREAD_PART_MAX_BYTES), via: 'chat' }]
    await writeLeader(big)
    expect(await round()).toMatchObject({ action: 'synced' })
    const got = await onHost(async () => (await readCopiedNode('worker-01'))!)
    expect(got.file.threads.map((t) => t.title)).toEqual(['small'])
    expect(got.absent).toEqual(['th-222222222222'])
    expect(threadOfParts(threadParts('worker-01', big.threads[0]!)!.map((p) => p.row))).toEqual(JSON.parse(JSON.stringify(big.threads[0])))
  })
})

describe('a round cut half way', () => {
  it('leaves the version before it whole; the next round brings the new one', async () => {
    await round()
    const next = updateThread(threadsOf('worker-01', ['worker-01 one', 'worker-01 two']), 'th-111111111111', { title: 'new words' }, 'task:worker-01', '2026-12-29T09:00:00.000Z').file
    await writeLeader(next)
    // Only the part lands: the leader falls asleep before the node row.
    const cut: CopyTarget = { ...target, post: async (p, o) => {
      const rows = (p as { rows?: Array<{ th?: string }> }).rows
      if (!rows) return { ok: false, outcome: 'failed', error: 'connection lost' }
      await target.post({ ...p, rows: rows.filter((r) => r.th), last: undefined, digest: undefined }, o)
      return { ok: false, outcome: 'failed', error: 'connection lost' }
    } }
    expect((await round(cut))?.action).toBe('failed')
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two'])
    // Across a restart of the host too.
    _resetThreadsCopyForTesting()
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two'])
    await round()
    expect(await titlesHere('worker-01')).toEqual(['new words', 'worker-01 two'])
  })

  it('a node the leader cannot read keeps its copy; one whose files went here is asked for again', async () => {
    await round()
    await writeLeader({ ...threadsOf('worker-01', []), broken: 1 } as never)
    await fsp.writeFile(nodeFile('worker-01'), '{ not json')
    await round()
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two'])
    await writeLeader(threadsOf('worker-01', ['worker-01 one', 'worker-01 two']))
    await fsp.rm(copyDir('worker-01'), { recursive: true })
    _resetThreadsCopyForTesting()
    expect(await nodesHere()).not.toContain('worker-01')
    await round()
    expect(await titlesHere('worker-01')).toEqual(['worker-01 one', 'worker-01 two'])
    expect(await onHost(async () => threadsCopyAsOf())).toBeGreaterThan(Date.now() - 60_000)
  })
})
