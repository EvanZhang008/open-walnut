/**
 * One read asks the file system about each file it reads once (core/read-scope.ts): a GET of a
 * node's Threads, a node's view, one pass of the status sync. Each threads file is stat'd at most
 * once (threads-sync.ts statForRead), the files of the nodes a view is about to read are stat'd all
 * at once (prefetchPointerReads), config.yaml is opened at most once (config-store.ts
 * readConfigDoc), and nothing in it is a sync file call on the loop thread. Every new read asks
 * again: a file changed outside, read with no wait, is what the next read gets. Inside one read, a
 * change it knows of reads again: its own write of config.yaml or of a node's file, an outside edit
 * of config.yaml the watcher announced; and a bad config.yaml (an editor mid-save) is not kept.
 *
 * Why once: without the scope, one read of a node's Threads stats the same few files and opens
 * config.yaml many times over, each a trip to the thread pool; on a loaded host each way back waits
 * for a CPU again, and those waits become most of the read's time. Why not a statSync on the loop
 * thread: it is fast when warm, but the same kind of call can block the loop for a long time when
 * the disk is slow to answer, such as after the machine wakes from sleep.
 *
 * What's real: the threads store on the database, threads-sync.ts, the task store, the node view,
 * the Threads routes, the config reader, the status sync. Mocked: the constants (a temp home).
 * Spied: every fs/promises call and every fs.*Sync call (counted, then run).
 *
 * The config kept in memory between reads (core/config-memory.ts), which a few of these reads take
 * (the letter language, the threads switches), is off here, as in a process with no config watch:
 * these tests are of the read scope, and a test process's default ('stat') would make the opens of
 * config.yaml depend on how long ago the file was written.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-read-once'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, _forgetNodeViewsForTesting } from '../../../src/core/org/node-view.js'
import { forgetPointerThreads } from '../../../src/core/org/node-view-compute.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { syncUserStatuses } from '../../../src/core/user-status-sync.js'
import { resolveThreadAnswers } from '../../../src/core/org/thread-answers.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import { _setConfigTimingsForTest, announceConfigWritten, modifyConfigDoc, readConfigDoc } from '../../../src/core/config-store.js'
import { _setConfigMemoryForTest } from '../../../src/core/config-memory.js'

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const MAIN = 'main-read-once'
const VP = 'vp-read-once'
const BELOW = ['bed-north', 'bed-south', 'bed-east', 'bed-west']
const NODES = [VP, ...BELOW]
const SUBJECT = 'Raised beds for the spring planting'
const fileOf = (node: string) => path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`)
const m = (id: string, at: string) => [{ id: `tm-${id}`, at, text: `About ${id}`, via: 'chat' }]

// ── the count: every fs/promises call and every fs.*Sync call, while `on` ──
type Call = { fn: string; path: string; startedAt: number; endedAt?: number }
const seen = { on: false, calls: [] as Call[], sync: [] as string[], seq: 0, answeredAt: Infinity }
/** Run on the next open of config.yaml (counted or not), with its file handle. */
const hooks = { configOpen: null as ((fh: FileHandle) => FileHandle) | null }
function spies(): void {
  const pool = fsp as unknown as Record<string, unknown>
  for (const name of Object.keys(pool)) {
    const real = pool[name]
    if (typeof real !== 'function' || name === 'constants') continue
    vi.spyOn(fsp as never, name as never).mockImplementation(((...args: unknown[]) => {
      const hook = name === 'open' && String(args[0]) === CONFIG_FILE ? hooks.configOpen : null
      if (hook) {
        hooks.configOpen = null
        return ((real as (...a: unknown[]) => Promise<FileHandle>).apply(fsp, args)).then(hook)
      }
      if (!seen.on) return (real as (...a: unknown[]) => unknown).apply(fsp, args)
      const call: Call = { fn: name, path: String(args[0]), startedAt: ++seen.seq }
      seen.calls.push(call)
      const out = (real as (...a: unknown[]) => unknown).apply(fsp, args)
      if (out instanceof Promise) void out.finally(() => { call.endedAt = ++seen.seq }).catch(() => {})
      return out
    }) as never)
  }
  const sync = fs as unknown as Record<string, unknown>
  for (const name of Object.keys(sync)) {
    const real = sync[name]
    if (!name.endsWith('Sync') || typeof real !== 'function') continue
    vi.spyOn(fs as never, name as never).mockImplementation(((...args: unknown[]) => {
      // Not the server's: a test run's own check that a wiped home's database is still there
      // (lib/sqlite-wiped.ts, TEST_PROCESS only), and the test runner loading its own modules.
      const harness = String(args[0]).includes(`${path.sep}node_modules${path.sep}`) || (name === 'existsSync' && /\breopenIfWiped\b/.test(new Error().stack ?? ''))
      if (seen.on && !harness) seen.sync.push(`${name} ${String(args[0])}`)
      return (real as (...a: unknown[]) => unknown).apply(fs, args)
    }) as never)
  }
}
async function counted<T>(run: () => Promise<T>): Promise<T> {
  seen.calls.length = 0; seen.sync.length = 0; seen.answeredAt = Infinity; seen.on = true
  try { return await run() } finally { seen.on = false }
}
const isThreadsFile = (p: string) => p.includes(`${path.sep}org${path.sep}threads${path.sep}`)
/**
 * The calls of the read just counted: up to its answer for a GET (what a read leaves running after
 * it answered, such as the route's answers read, thread-answers.ts, is a read of its own).
 */
const ofRead = () => seen.calls.filter((c) => c.startedAt <= seen.answeredAt)
/** Per threads file, its stats in the read just counted. */
function threadsStats(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of ofRead()) if (c.fn === 'stat' && isThreadsFile(c.path)) out[path.basename(c.path)] = (out[path.basename(c.path)] ?? 0) + 1
  return out
}
const configOpens = () => ofRead().filter((c) => c.fn === 'open' && c.path === CONFIG_FILE).length
const overOne = (counts: Record<string, number>) => Object.entries(counts).filter(([, n]) => n > 1)

let app: express.Express

/** The VP waits on four beds; each bed's own thread holds its result (results the VP carries). */
async function scene(): Promise<void> {
  const at = iso(Date.now() - 2 * DAY)
  // A card for each bed: a result is paired with the one card that names its task alone (thread-subject-pairs.ts).
  await writeThreadsFor(VP, (cur) => ({ file: { ...cur, threads: BELOW.map((bed) => ({ id: `th-ro-carry-${bed}`, title: `${SUBJECT}: ${bed}`, state: 'pending', tasks: [bed], messages: m(`carry-${bed}`, at), createdAt: at, updatedAt: at })) as unknown as OrgThread[] }, out: null }))
  for (const [i, bed] of BELOW.entries()) {
    const done = iso(Date.now() - 60_000 * (i + 1))
    await writeThreadsFor(bed, (cur) => ({ file: { ...cur, threads: [{ id: `th-ro-${bed}`, title: `${SUBJECT}: ${bed} is dug`, state: 'answered', reply: `The ${bed} bed is dug and edged.`, reply_by: `task:${bed}`, replyAt: done, tasks: [bed], messages: m(bed, done), createdAt: done, updatedAt: done }] as unknown as OrgThread[] }, out: null }))
  }
  // Every file current before anything is counted: no write of the store's own is under way.
  await flushThreadsExports()
}
/**
 * A read with nothing kept from before it: the views computed again, the pointers read again; and
 * the answers read an earlier GET left running (thread-answers.ts, a read of its own) done first.
 */
async function freshRead(): Promise<void> {
  await resolveThreadAnswers(VP)
  _forgetNodeViewsForTesting()
  for (const node of NODES) forgetPointerThreads(node)
}

beforeAll(async () => {
  _setConfigMemoryForTest('off')
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await fsp.writeFile(CONFIG_FILE, 'version: 1\nexperimental:\n  threads_pop_up: true\n')
  const at = iso(Date.now() - 30 * DAY)
  const row = (id: string, extra: Partial<Task>) => ({ id, title: `Task ${id}`, project: 'Allotment', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra } as never)
  await addTasksBulk([
    row(MAIN, { title: 'Main', org_role: 'main', project: '' }),
    row(VP, { title: 'Allotment VP', org_role: 'lead', parent_task_id: MAIN }),
    ...BELOW.map((id) => row(id, { parent_task_id: VP, user_status: { state: 'working', source: 'session', at } } as never)),
  ])
  _resetThreadsBackendForTesting(true)
  _setThreadsExportEveryForTesting(60_000)
  expect(await useThreadsDb()).toBe(true)
  setThreadsPopUp(true)
  await scene()
  app = express()
  app.use((_req, res, next) => { res.on('finish', () => { if (seen.on && seen.answeredAt === Infinity) seen.answeredAt = seen.seq }); next() })
  app.use(express.json())
  app.use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
  // Warm: every module the reads below load is loaded (a first import reads files).
  await request(app).get(`/api/v1/tasks/${VP}/threads`).expect(200)
  await syncUserStatuses(new Set(NODES))
  await resolveThreadAnswers(VP)
  spies()
}, 120_000)
afterAll(async () => {
  _setConfigMemoryForTest(null)
  vi.restoreAllMocks()
  setThreadsPopUp(false)
  _setThreadsExportEveryForTesting(undefined)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('one read asks about each file once', () => {
  it('a GET of a lead\'s Threads: each threads file stat\'d once at most, config.yaml opened once at most, no sync file call', async () => {
    await freshRead()
    const res = await counted(() => request(app).get(`/api/v1/tasks/${VP}/threads`).expect(200))
    expect(res.body.threads.length, 'the read answers').toBeGreaterThan(0)
    expect(seen.sync, 'sync file calls on the loop thread').toEqual([])
    const stats = threadsStats()
    expect(Object.keys(stats), 'the read took in the VP\'s file and the beds\'').toEqual(expect.arrayContaining([`${VP}.json`, ...BELOW.map((b) => `${b}.json`)]))
    expect(overOne(stats), 'threads files stat\'d more than once in one read').toEqual([])
    expect(configOpens(), 'config.yaml opened in one read').toBeLessThanOrEqual(1)
  })

  it('a node\'s view: the beds\' files are stat\'d at once, not one after another', async () => {
    await freshRead()
    const view = await counted(() => nodeThreadsView(VP))
    expect(view.carried).toHaveLength(BELOW.length)
    const beds = seen.calls.filter((c) => c.fn === 'stat' && BELOW.some((b) => c.path === fileOf(b)))
    expect(beds.map((c) => path.basename(c.path)).sort()).toEqual(BELOW.map((b) => `${b}.json`).sort())
    // Each sent before any of them came back: one wait for the thread pool.
    const lastStart = Math.max(...beds.map((c) => c.startedAt))
    expect(beds.every((c) => c.endedAt! > lastStart), 'every bed\'s stat sent before the first came back').toBe(true)
    expect(seen.sync).toEqual([])
  })

  it('one pass of the status sync: each threads file stat\'d once at most, config.yaml opened once at most', async () => {
    await freshRead()
    await counted(() => syncUserStatuses(new Set(NODES)))
    expect(overOne(threadsStats()), 'threads files stat\'d more than once in one pass').toEqual([])
    expect(configOpens(), 'config.yaml opened in one pass').toBeLessThanOrEqual(1)
  })
})

describe('every read asks again', () => {
  it('two reads, one after the other: each stats the files itself', async () => {
    for (const n of [1, 2]) {
      await resolveThreadAnswers(VP)
      await counted(() => request(app).get(`/api/v1/tasks/${VP}/threads`).expect(200))
      expect(threadsStats()[`${VP}.json`], `read ${n}: the VP's file, once`).toBe(1)
      expect(configOpens(), `read ${n}: config.yaml, once`).toBe(1)
    }
  })

  it('a file changed outside in place, then a read with no wait: the change', async () => {
    const node = BELOW[0]!
    expect((await readThreads(node)).threads[0]!.reply).toBe(`The ${node} bed is dug and edged.`)
    const raw = JSON.parse(await fsp.readFile(fileOf(node), 'utf8'))
    raw.threads[0].reply = `The ${node} bed is dug, edged and mulched (another writer).`
    await fsp.writeFile(fileOf(node), JSON.stringify(raw, null, 2) + '\n')
    expect((await readThreads(node)).threads[0]!.reply).toBe(`The ${node} bed is dug, edged and mulched (another writer).`)
    // And the next GET that carries it, made afresh, carries the new words.
    await freshRead()
    const res = await request(app).get(`/api/v1/tasks/${VP}/threads`).expect(200)
    expect(JSON.stringify(res.body)).toContain('dug, edged and mulched (another writer)')
  })

  it('a write here, then a read with no wait: the write', async () => {
    const node = BELOW[1]!
    await readThreads(node)
    await patchThread(node, `th-ro-${node}`, { title: `${SUBJECT}: ${node} is dug and planted` }, 'human')
    expect((await readThreads(node)).threads[0]!.title).toBe(`${SUBJECT}: ${node} is dug and planted`)
  })
})

describe('inside one read, a change it knows of reads again', () => {
  const garden = async () => {
    const read = await readConfigDoc()
    return read.source === 'primary' ? read.doc.garden_note : undefined
  }
  const setGarden = (note: string) => modifyConfigDoc((doc) => { doc.garden_note = note; return { write: true, result: null } })

  it('a write of config.yaml here: the next ask in the same read gets the new text', async () => {
    await setGarden('beans first')
    const seenIn = await withReadScope(async () => {
      const before = await garden()
      await setGarden('peas first')
      return [before, await garden()]
    })
    expect(seenIn).toEqual(['beans first', 'peas first'])
  })

  it('an edit of config.yaml made outside, once the watcher announced it: the next ask in the same read gets it', async () => {
    await setGarden('leeks first')
    const seenIn = await withReadScope(async () => {
      const before = await garden()
      const text = await fsp.readFile(CONFIG_FILE, 'utf8')
      await fsp.writeFile(CONFIG_FILE, text.replace('leeks first', 'onions first'))
      // What config-file-watch.ts does when it sees the edit.
      announceConfigWritten()
      return [before, await garden()]
    })
    expect(seenIn).toEqual(['leeks first', 'onions first'])
  })

  it('a config.yaml that does not parse at the read\'s first ask is not kept: once mended, the next ask in the same read gets it', async () => {
    await setGarden('chard first')
    const good = await fsp.readFile(CONFIG_FILE, 'utf8')
    // The read's own look again at a bad file, at once.
    _setConfigTimingsForTest({ readRetryMs: 0 })
    const seenIn = await withReadScope(async () => {
      // An editor's save caught half way.
      await fsp.writeFile(CONFIG_FILE, 'version: 1\nexperimental: [threads_pop_up\n')
      const broken = await readConfigDoc()
      await fsp.writeFile(CONFIG_FILE, good)
      return [broken.source, await garden()]
    }).finally(() => _setConfigTimingsForTest(null))
    expect(seenIn[0]).not.toBe('primary')
    expect(seenIn[1]).toBe('chard first')
  })

  it('a config.yaml read while it changed (a save caught half way that still parses) is not kept: the next ask in the same read reads it again', async () => {
    await setGarden('kale first')
    const saved = (await fsp.readFile(CONFIG_FILE, 'utf8')).replace('kale first', 'kale and chard first')
    // The save lands between the read's two looks at the file: what it read parses, but the file moved under it.
    hooks.configOpen = (fh) => {
      const read = fh.readFile.bind(fh)
      ;(fh as { readFile: unknown }).readFile = async (...a: unknown[]) => {
        const text = await (read as (...x: unknown[]) => Promise<string>)(...a)
        await fsp.writeFile(CONFIG_FILE, saved)
        return text
      }
      return fh
    }
    const seenIn = await withReadScope(async () => [await garden(), await garden()])
    expect(hooks.configOpen, 'the read opened config.yaml').toBeNull()
    expect(seenIn).toEqual(['kale first', 'kale and chard first'])
  })

  it('a node\'s file written by its export inside the read: the next read of it stats the file again', async () => {
    const node = BELOW[2]!
    await flushThreadsExports()
    const statsOf = () => seen.calls.filter((c) => c.fn === 'stat' && c.path === fileOf(node)).length
    const counts = await counted(() => withReadScope(async () => {
      await readThreads(node)
      const first = statsOf()
      await readThreads(node)
      const again = statsOf()
      await patchThread(node, `th-ro-${node}`, { title: `${SUBJECT}: ${node} is dug and fenced` }, 'human')
      await flushThreadsExports()
      const beforeRead = statsOf()
      const file = await readThreads(node)
      return { first, again, beforeRead, after: statsOf(), title: file.threads[0]!.title }
    }))
    expect(counts.first, 'the read\'s first ask stats it').toBe(1)
    expect(counts.again, 'a second ask in the same read does not').toBe(1)
    expect(counts.after - counts.beforeRead, 'after its export, the next ask stats it again').toBe(1)
    expect(counts.title).toBe(`${SUBJECT}: ${node} is dug and fenced`)
  })
})
