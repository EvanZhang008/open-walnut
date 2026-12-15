/**
 * A pass over every node is one read too (core/read-scope.ts): the thread follow pass, the choice
 * and letter thread syncs, the reply sweep and the thread index's sweep each stat a node's threads
 * file at most once, and every node's stat is sent before the first comes back (one wait for the
 * thread pool, not one per node).
 *
 * 2026-12-15, a copy of his data (195 nodes): of the about 126 trips to the thread pool the server
 * made during one loaded read of Main's Threads, about 110 were not the read's own. By caller, most
 * were these passes: the follow pass read every node about three times (the quoted marks, the
 * leads, the Known threads), and each of the others read every node once, one stat after another.
 *
 * What's real: the threads store on the database, threads-sync.ts, the task store, the passes, a
 * search index file. Mocked: the constants (a temp home). Spied: every fs/promises call (counted,
 * then run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-pass-read-once'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { runThreadFollowPass } from '../../../src/core/org/thread-follow.js'
import { syncAllChoiceThreads } from '../../../src/core/boards/choice-threads.js'
import { syncAllLetterThreads } from '../../../src/core/human-inbox/letter-threads.js'
import { sweepThreadReplies } from '../../../src/core/org/thread-reply.js'
import { sweepThreadDocs } from '../../../src/core/search/thread-index.js'
import { createSearchIndex, type SearchIndex } from '../../../src/lib/hybrid-search/index.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const MAIN = 'main-pass-once'
const LEADS = ['lead-orchard', 'lead-meadow', 'lead-pond', 'lead-hedge', 'lead-barn']
const fileOf = (node: string) => path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`)

// ── the count: every fs/promises call while `on` ──
type Call = { fn: string; path: string; startedAt: number; endedAt?: number }
const seen = { on: false, calls: [] as Call[], seq: 0 }
function spies(): void {
  const pool = fsp as unknown as Record<string, unknown>
  for (const name of Object.keys(pool)) {
    const real = pool[name]
    if (typeof real !== 'function' || name === 'constants') continue
    vi.spyOn(fsp as never, name as never).mockImplementation(((...args: unknown[]) => {
      if (!seen.on) return (real as (...a: unknown[]) => unknown).apply(fsp, args)
      const call: Call = { fn: name, path: String(args[0]), startedAt: ++seen.seq }
      seen.calls.push(call)
      const out = (real as (...a: unknown[]) => unknown).apply(fsp, args)
      if (out instanceof Promise) void out.finally(() => { call.endedAt = ++seen.seq }).catch(() => {})
      return out
    }) as never)
  }
}
async function counted<T>(run: () => Promise<T>): Promise<T> {
  seen.calls.length = 0; seen.on = true
  try { return await run() } finally { seen.on = false }
}
/** The leads' threads files' stats in the pass just counted. */
const leadStats = () => seen.calls.filter((c) => c.fn === 'stat' && LEADS.some((l) => c.path === fileOf(l)))
function perFile(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of leadStats()) out[path.basename(c.path)] = (out[path.basename(c.path)] ?? 0) + 1
  return out
}

let index: SearchIndex

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await fsp.writeFile(CONFIG_FILE, 'version: 1\nexperimental:\n  threads_pop_up: true\n')
  const at = iso(Date.now() - 30 * DAY)
  const row = (id: string, extra: Partial<Task>) => ({ id, title: `Task ${id}`, project: 'Smallholding', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra } as never)
  await addTasksBulk([
    row(MAIN, { title: 'Main', org_role: 'main', project: '' }),
    ...LEADS.map((id) => row(id, { title: `${id} VP`, org_role: 'lead', parent_task_id: MAIN, project: id })),
  ])
  _resetThreadsBackendForTesting(true)
  _setThreadsExportEveryForTesting(60_000)
  expect(await useThreadsDb()).toBe(true)
  setThreadsPopUp(true)
  const when = iso(Date.now() - 2 * DAY)
  for (const lead of LEADS) {
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [{ id: `th-po-${lead}`, title: `Fencing for ${lead}`, state: 'pending', tasks: [lead], messages: [{ id: `tm-po-${lead}`, at: when, text: `Which posts does ${lead} need?`, via: 'chat' }], createdAt: when, updatedAt: when }] as unknown as OrgThread[] }, out: null }))
  }
  // Every file current before anything is counted: no write of the store's own is under way.
  await flushThreadsExports()
  index = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'pass-read-once.sqlite'), kinds: { thread: { weight: 0.9 } } })
  // Warm: every module the passes load is loaded (a first import reads files).
  await runThreadFollowPass(); await syncAllChoiceThreads(); await syncAllLetterThreads(); await sweepThreadReplies()
  await sweepThreadDocs(index, (doc) => index.upsert(doc), true, { force: true })
  spies()
}, 120_000)
afterAll(async () => {
  vi.restoreAllMocks()
  index?.close()
  setThreadsPopUp(false)
  _setThreadsExportEveryForTesting(undefined)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const PASSES: Array<[string, () => Promise<unknown>]> = [
  ['the thread follow pass', () => runThreadFollowPass()],
  ['the choice thread sync', () => syncAllChoiceThreads()],
  ['the letter thread sync', () => syncAllLetterThreads()],
  ['the reply sweep', () => sweepThreadReplies()],
  ['the thread index sweep', () => sweepThreadDocs(index, (doc) => index.upsert(doc), true, { force: true })],
]

describe('a pass over every node is one read', () => {
  for (const [name, pass] of PASSES) {
    it(`${name}: each lead's file stat'd once at most, every one sent before the first came back`, async () => {
      await counted(pass)
      const stats = leadStats()
      expect(Object.keys(perFile()).sort(), 'the pass read every lead').toEqual(LEADS.map((l) => `${l}.json`).sort())
      expect(Object.entries(perFile()).filter(([, n]) => n > 1), 'files stat\'d more than once in one pass').toEqual([])
      const lastStart = Math.max(...stats.map((c) => c.startedAt))
      expect(stats.filter((c) => !(c.endedAt! > lastStart)).map((c) => path.basename(c.path)), 'stats that came back before the last was sent').toEqual([])
    })
  }

  it('the next pass stats again: a pass shares nothing with the one before', async () => {
    await counted(() => runThreadFollowPass())
    const first = leadStats().length
    await counted(() => runThreadFollowPass())
    expect(leadStats().length).toBe(first)
    expect(first).toBe(LEADS.length)
  })
})
