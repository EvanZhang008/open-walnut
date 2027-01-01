/**
 * The Threads route's work per read, counted in work, not time, on a board the size of a real home
 * (2026-12-14: GET /api/v1/tasks/:id/threads computed every node's view again on every read, Main's
 * read about 195 of them through the threads above (thread-popup.ts poppedIndex), and the memos it
 * had were keyed by the task store's list, which every task write replaces: 100 to 450 ms a read on
 * a quiet server, 1 to 2 s on a loaded Mac, while each open tab read again every 5 s).
 *
 *   1. After a write of a task in no node's tree, a second read computes no view at all.
 *   2. With nothing changed, or after such a write, a read's work stays under a measured number:
 *      views computed, tree walks (treeAround), and the task rows the shared view, the tree index
 *      and the own-thread index read. A related write recomputes only the views it can change.
 *
 * What's real: server, task store (about 9,000 tasks), threads store, status sync. Mocked: the
 * constants; askPointerView, treeAround and treeAroundTasks are wrapped to count calls, unchanged otherwise.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-read-work'))

const counts = vi.hoisted(() => ({ views: 0, walks: 0 }))
vi.mock('../../src/core/org/thread-task-ask.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/thread-task-ask.js')>()
  return { ...real, askPointerView: (...a: Parameters<typeof real.askPointerView>) => { counts.views++; return real.askPointerView(...a) } }
})
vi.mock('../../src/core/task-tree-index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/task-tree-index.js')>()
  return {
    ...real,
    treeAround: (...a: Parameters<typeof real.treeAround>) => { counts.walks++; return real.treeAround(...a) },
    // The node view's own tree read (rows only): a walk all the same.
    treeAroundTasks: (...a: Parameters<typeof real.treeAroundTasks>) => { counts.walks++; return real.treeAroundTasks(...a) },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import type { Task } from '../../src/core/types.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { log } from '../../src/logging/index.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTasksBulk, taskStoreSnapshot, updateTaskRaw } from '../../src/core/task-manager.js'
import { SHAPES } from '../../src/core/org/thread-shapes.js'
import { markClosedThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { treeAround } from '../../src/core/same-ask-tree.js'
import { treeShapeRowsRead } from '../../src/core/task-tree-index.js'
import { ownIndexRowsRead } from '../../src/core/org/thread-subject-pairs.js'
import { nodeViewStats } from '../../src/core/org/node-view.js'
import { setSqliteCallObserver } from '../../src/lib/sqlite.js'
import { cardHostsWorkedOut, exchangesWorkedOut } from '../../src/core/org/thread-view.js'
import { answerReplacedWorked } from '../../src/core/org/thread-answer-replaced.js'
import { viewerMapsBuilt } from '../../src/core/org/thread-popup.js'
import { replyCardRead } from '../../src/core/org/reads-nothing.js'

let server: Server
let port: number

const DAY = 86_400_000
const T0 = Date.now()
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const LEADS = 12
const PER_LEAD = 740
const ASKS = ['Pick the seed supplier for the east rows?', 'Approve the spring budget?', 'Choose the tray size?', 'Sign off the roof repair?']

const ids = { main: 'main', leads: [] as string[], owners: [] as string[], far: 'far-plot', related: '' }

/**
 * Main, 12 leads with 740 tasks each (three levels), 150 tasks keeping Threads. Like a real home,
 * most tasks are done: about 450 open, the owners, the ones asking him and a few more.
 */
function boardRows(): Array<Omit<Task, 'id'> & { id: string }> {
  const rows: Array<Omit<Task, 'id'> & { id: string }> = []
  const row = (id: string, extra: Partial<Task>) => rows.push({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', status: 'todo', created_at: iso(-60 * DAY), updated_at: iso(-60 * DAY), ...extra } as never)
  row(ids.main, { title: 'Main', org_role: 'main', project: '' })
  for (let l = 0; l < LEADS; l++) {
    const lead = `lead-${l}`
    const project = `Grove ${l}`
    ids.leads.push(lead)
    row(lead, { title: `Grove ${l} lead`, org_role: 'lead', project, parent_task_id: ids.main })
    for (let i = 0; i < PER_LEAD; i++) {
      const id = `g${l}-${i}`
      const top = i % 12 === 0
      const parent = top ? lead : `g${l}-${i - (i % 12) + (i % 12 > 4 ? 1 : 0)}`
      const owner = i % 60 === 1
      const asks = i % 37 === 2
      const done = !owner && !asks && i % 74 !== 0
      if (owner) ids.owners.push(id)
      row(id, {
        project, parent_task_id: parent === id ? lead : parent,
        ...(done ? { phase: 'COMPLETE', status: 'done' } : {}),
        ...(owner ? { threads_on: true } : {}),
        ...(asks ? { user_status: { state: 'needs', source: 'session', ask: ASKS[i % ASKS.length], at: iso(-DAY) } } : {}),
      } as never)
    }
  }
  row(ids.far, { title: 'A plot in no grove', project: 'Far field' })
  return rows
}

function threadsOf(node: string, n: number, linked: readonly string[]): OrgThread[] {
  return Array.from({ length: n }, (_, k) => {
    const state = k % 5 === 0 ? 'needs' : k % 5 === 1 ? 'answered' : k % 5 === 2 ? 'working' : 'pending'
    const closed = k >= n / 4 && k % 4 !== 0
    return {
      id: `th-${node}-${k}`, title: `Grove work ${k}`, state,
      // An answered one has the node's answer under his message, and his follow-up on some: the
      // readings a list asks of every answered thread (its exchanges, whether an answer was corrected).
      messages: [
        { id: `tm-${node}-${k}`, at: iso(-(k % 20) * DAY), text: `About grove work ${k}`, via: 'chat', ...(state === 'answered' || state === 'working' ? { answer: { text: `Grove work ${k} is under way.`, at: iso(-(k % 20) * DAY + 60_000), part: true } } : {}) },
        ...(state === 'answered' && k % 3 === 0 ? [{ id: `tm-${node}-${k}-f`, at: iso(-(k % 20) * DAY + 120_000), text: `And the east rows for ${k}?`, via: 'follow-up', answer: { text: `East rows done for ${k}.`, at: iso(-(k % 20) * DAY + 180_000), part: true } }] : []),
      ],
      tasks: [linked[k % linked.length]!, linked[(k * 7) % linked.length]!],
      ...(state === 'needs' ? { ask: ASKS[k % ASKS.length] } : {}),
      // Some summaries are the answer itself, written with it: the card's summary host (reply_of).
      ...(state === 'answered' ? (k % 10 === 1 ? { reply: `Grove work ${k} is under way.`, replyAt: iso(-(k % 20) * DAY + 60_000), by: `task:${node}` } : { reply: `Done: grove work ${k}.` }) : {}),
      ...(closed ? { closed: { how: 'ack', at: iso(-DAY), by: 'human' } } : {}),
      createdAt: iso(-(k % 20) * DAY), updatedAt: iso(-(k % 20) * DAY),
    } as unknown as OrgThread
  })
}

async function api(p: string): Promise<{ status: number; json: { threads?: unknown[] } }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`)
  return { status: res.status, json: await res.json().catch(() => ({})) }
}

/** The work of one read of `node`'s Threads, after `before` ran. */
async function workOf(node: string, before?: () => Promise<void>) {
  if (before) await before()
  await settleUserStatusSync()
  const c0 = { ...counts }
  const r0 = { shape: treeShapeRowsRead(), own: ownIndexRowsRead(), checked: nodeViewStats().rowsChecked }
  const w0 = { exchanges: exchangesWorkedOut(), verdicts: answerReplacedWorked(), viewerMaps: viewerMapsBuilt(), hosts: cardHostsWorkedOut() }
  // Every SQLite call on this thread while the read runs (the server's own ledger is set aside for it).
  let sqlite = 0
  const bySource = new Map<string, number>()
  setSqliteCallObserver({ begin: () => null, end: (source) => { sqlite++; bySource.set(source, (bySource.get(source) ?? 0) + 1) } })
  let read: Awaited<ReturnType<typeof api>>
  try { read = await api(`/tasks/${node}/threads`) } finally { setSqliteCallObserver(null) }
  expect(read.status).toBe(200)
  return {
    views: counts.views - c0.views,
    walks: counts.walks - c0.walks,
    rows: treeShapeRowsRead() - r0.shape + ownIndexRowsRead() - r0.own + nodeViewStats().rowsChecked - r0.checked,
    sqlite,
    // The per-thread readings worked out (not kept) and the walks of every holder of threads.
    exchanges: exchangesWorkedOut() - w0.exchanges,
    verdicts: answerReplacedWorked() - w0.verdicts,
    viewerMaps: viewerMapsBuilt() - w0.viewerMaps,
    hosts: cardHostsWorkedOut() - w0.hosts,
    listed: read.json.threads?.length ?? 0,
    replyOf: (read.json.threads as Array<{ reply_of?: string }> | undefined)?.filter((t) => t.reply_of).length ?? 0,
    sqliteTop: [...bySource].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${n} ${k.slice(0, 60)}`),
  }
}

let flip = 0
const writeFar = () => updateTaskRaw(ids.far, { title: `A plot in no grove ${flip++}` } as never, { emitEvent: true }).then(() => undefined)
const writeRelated = () => updateTaskRaw(ids.related, { title: `Grove work renamed ${flip++}` } as never, { emitEvent: true }).then(() => undefined)

beforeAll(async () => {
  const told = vi.spyOn(log.task, 'info')
  process.env.WALNUT_THREAD_FOLLOW = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await addTasksBulk(boardRows())
  const below = (l: number) => Array.from({ length: PER_LEAD }, (_, i) => `g${l}-${i}`)
  // Node sizes like a real home's busiest: 90 to 200 threads on Main and the first leads.
  await writeThreadsFor(ids.main, (cur) => ({ file: { ...cur, threads: threadsOf(ids.main, 200, ids.leads) }, out: null }))
  for (const [l, lead] of ids.leads.entries()) {
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: threadsOf(lead, l < 5 ? 90 + 25 * l : 12, below(l)) }, out: null }))
  }
  for (const owner of ids.owners) await writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: threadsOf(owner, 4, [owner]) }, out: null }))
  ids.related = 'g0-12'
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const res = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_pop_up: true, threads_one_card: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true } }) })
  expect(res.status).toBe(200)
  // Each node's first write stamps what this seed left out (a summary's time, a decision's id), so the
  // sweep 60 s after the start would change every file, and every view with it, amid the counts. It is made here.
  await markClosedThreads()
  // The boot's status passes over the board, before anything is counted.
  await settleUserStatusSync()
  // The start's own look for cards with nothing left for him (thread-settle-run.ts), 10 s in, reads every node. Beside it each
  // step every install makes of its older cards (thread-shapes.ts) writes every node's file, and on a slow machine ends after it.
  const logged = (what: string, step?: string): boolean => told.mock.calls.some(([said, more]) => said === what && (!step || (more as { step?: string } | undefined)?.step === step))
  await vi.waitFor(() => {
    expect(logged('org threads: settled sweep done'), 'the settled sweep').toBe(true)
    for (const step of SHAPES) expect(logged('org threads: older cards changed by a step every install makes', step), step).toBe(true)
  }, { timeout: 180_000, interval: 200 })
  told.mockRestore()
}, 600_000)

afterAll(async () => {
  await stopServer()
  delete process.env.WALNUT_THREAD_FOLLOW
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('the Threads route on a real-size board', () => {
  it('the board is real-size, and the unrelated task is in no node\'s tree', async () => {
    const all = await taskStoreSnapshot()
    expect(all.length).toBeGreaterThan(8_800)
    for (const node of [ids.main, ...ids.leads, ...ids.owners]) {
      expect(treeAround(node, all, { allOpen: true }).some((a) => a.task.id === ids.far), node).toBe(false)
    }
    expect(treeAround(ids.leads[0]!, all, { allOpen: true }).some((a) => a.task.id === ids.related)).toBe(true)
  })

  it('after a write of a task in no node\'s tree, a second read computes no view', async () => {
    for (const node of [ids.main, ids.leads[0]!]) {
      await workOf(node)
      await workOf(node)
      for (let i = 0; i < 3; i++) expect((await workOf(node, writeFar)).views, `${node}, unrelated write ${i}`).toBe(0)
      expect((await workOf(node)).views, `${node}, nothing changed`).toBe(0)
    }
  }, 300_000)

  it('a read works each thread out at most once, and a read of what did not change works none out', async () => {
    // His reply as the card is in force, so every list asks each thread's unread replies (unreadReplies).
    expect(replyCardRead(), 'threads_reply_is_card in force').toBe(true)
    for (const node of [ids.main, ids.leads[0]!]) {
      await workOf(node)
      const unchanged = await workOf(node)
      const unrelated = await workOf(node, writeFar)
      const related = await workOf(node, writeRelated)
      console.log('[threads-read-work] readings', node, JSON.stringify(Object.fromEntries(Object.entries({ unchanged, unrelated, related }).map(([k, w]) => [k, { exchanges: w.exchanges, verdicts: w.verdicts, hosts: w.hosts, replyOf: w.replyOf, viewerMaps: w.viewerMaps, listed: w.listed }]))))
      for (const [k, w] of [['nothing changed', unchanged], ['an unrelated write', unrelated]] as const) {
        expect(w.exchanges, `${node}, ${k}: exchanges worked out`).toBe(0)
        expect(w.verdicts, `${node}, ${k}: corrections judged`).toBe(0)
        expect(w.hosts, `${node}, ${k}: summary hosts worked out`).toBe(0)
        expect(w.replyOf, `${node}, ${k}: rows whose summary is an answer (reply_of)`).toBeGreaterThan(0)
      }
      expect(unchanged.viewerMaps, `${node}, nothing changed: holders walked`).toBe(0)
      // A write gives a new task list: its holders are walked once, by the first read on it.
      expect(unrelated.viewerMaps, `${node}, an unrelated write: holders walked`).toBeLessThanOrEqual(1)
      expect(related.exchanges, `${node}, a related write: exchanges worked out, at most one per thread listed`).toBeLessThanOrEqual(related.listed)
      expect(related.hosts, `${node}, a related write: summary hosts worked out, at most one per thread listed`).toBeLessThanOrEqual(related.listed)
    }
  }, 300_000)

  // threads_one_card: a client reads `one_card` off each thread (org/one-card.ts). It was set by a
  // copy of every row made (6 ms of Main's read on his data); now each row is made with it, the last
  // field as before, so the bytes a client reads (the phone, a page not reloaded) are the same. Only
  // what a client's read draws comes after it, as it did: the summary's earlier note in its own field
  // (drawnSummary), how far the card served goes (drawn_to, request-replied.ts drawnTo), and that an answer to its
  // decision may leave this machine (leavesHere, leaves-here-served.ts): a copy is made of the rows that ask alone.
  const DRAWN_AFTER = new Set(['replyEarlier', 'replyKey', 'seenNote', 'drawn_to', 'leavesHere'])
  it('each listed row carries one_card, once, as its last field', async () => {
    for (const q of ['', '?lines=1', '?answer_max=400&lines=1']) {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${ids.main}/threads${q}`)
      const text = await res.text()
      const threads = (JSON.parse(text) as { threads: Array<Record<string, unknown>> }).threads
      expect(threads.length, `${q}: rows listed`).toBeGreaterThan(10)
      for (const t of threads) {
        const keys = Object.keys(t)
        expect(keys.slice(keys.indexOf('one_card') + 1).filter((k) => !DRAWN_AFTER.has(k)), `${q}: ${String(t.id)}: fields after one_card`).toEqual([])
        expect(keys.filter((k) => k === 'one_card'), `${q}: ${String(t.id)}`).toHaveLength(1)
        expect(t.one_card).toBe(true)
      }
      expect(text.match(/"one_card":true/g)?.length, `${q}: in the bytes, one per row`).toBe(threads.length)
    }
  }, 120_000)

  // Measured on this board (2026-12-14, the shared view): Main's read with nothing changed 0 views,
  // 0 tree walks, 0 rows; after an unrelated write 0 views, 0 walks and 17,788 rows (one pass over
  // the board per task list the read holds, the store's and the Org's view of it: each row compared
  // with the last list's, shared by every kept view); after a related write 1 view, 1 walk, 26,680
  // rows. About 535 SQLite calls a read either way, as before the shared view, none of them the
  // view's (PRAGMA data_version, the sessions' changed rows, a session id per owner listed). The
  // bounds leave room for small changes and fail on any return to computing the views per read
  // (169 views and 169 tree walks a read before).
  const BOUND = {
    unchanged: { views: 0, walks: 0, rows: 0 },
    unrelated: { views: 0, walks: 0, rows: 20_000 },
    related: { views: 4, walks: 8, rows: 30_000 },
  }

  it('the work of a read of Main stays under the measured bounds', async () => {
    const node = ids.main
    await workOf(node)
    const got = {
      unchanged: await workOf(node),
      unrelated: await workOf(node, writeFar),
      related: await workOf(node, writeRelated),
    }
    console.log('[threads-read-work] Main', JSON.stringify(got))
    for (const k of ['unchanged', 'unrelated', 'related'] as const) {
      expect(got[k].views, `${k}: views`).toBeLessThanOrEqual(BOUND[k].views)
      expect(got[k].walks, `${k}: tree walks`).toBeLessThanOrEqual(BOUND[k].walks)
      expect(got[k].rows, `${k}: rows read`).toBeLessThanOrEqual(BOUND[k].rows)
    }
  }, 300_000)
})
