/**
 * With ask_threads off, the threads Walnut opened for questions that nobody wrote on are out of
 * sight again, as before the flag existed (src/core/org/ask-threads.ts askThreadsView), while the
 * stored file keeps them for the flag turned on again (2026-12-01, a measurement on a copy of real
 * data: off after on listed 13 more threads, in needs, than before it was ever on).
 *
 *   1. The class guard: every reader of a node's threads goes through readThreads, which returns the
 *      view; only the store itself reads the stored threads raw. A new raw reader fails here.
 *   2. The view: which threads it leaves out, and that it keeps one anyone wrote on.
 *   3. Every write by id with the flag off (2026-12-01 review): such a thread's id answers as one
 *      that does not exist (update, close, snooze, watch, his Acknowledge, merge from and into, split,
 *      his message naming it, a move, a card line), in both stores, decided in the one locked write
 *      (threads-store.ts mutateThreads, ask-threads.ts askThreadsWriteView); it stays as stored, and
 *      on again a write reaches it. The class guard: the stored file is written only there.
 *      What the guard cannot catch: a write inside the store's own files that edits the stored file
 *      outside mutateThreads' step, a writer acting on a copy of a thread it kept from a read made
 *      while the flag was on, and records outside the threads store that name a thread id (a task's
 *      item, a letter, a session record): those read no thread and write none.
 *   4. In the database store the view keeps the readers' one shared value per version.
 * Invented words (a bakery).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-threads-view-guard'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { askThreadsView, askThreadsWriteView, walnutsOwnAskThread } from '../../../src/core/org/ask-threads.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { placeOnThreads } from '../../../src/core/org/thread-report-ask.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import { fileThreadMessage, mergeThread, moveThread, patchThread, readThreads, splitThread, writeOwnThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { _resetJsonKeptForTesting } from '../../../src/utils/json-kept.js'

const ROOT = path.resolve(__dirname, '../../..')
const code = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel)
  }
  return out
}

const T = (min: number) => new Date(Date.parse('2026-12-01T08:00:00Z') + min * 60_000).toISOString()
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'task-bake', threads })
const opened = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-ffff0001', title: 'Rye at dawn or at noon?', titled: true, state: 'pending', createdAt: T(1), updatedAt: T(1), by: 'task:task-bake', messages: [],
  opener: { text: 'Dawn frees the oven.', at: T(1), from: 'task', by: 'task:task-bake' }, askThread: { id: 'ask-bake01', at: T(1) }, reportAsk: { id: 'ask-bake01', at: T(1) }, ...over,
} as OrgThread)
const plain = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-ffff0002', title: 'Ovens', state: 'answered', createdAt: T(0), updatedAt: T(0), reply: 'Both ovens run.', messages: [{ id: 'tm-ffff0002', at: T(0), text: 'Are both ovens fine?', via: 'chat' }], ...over,
} as OrgThread)

afterEach(() => setAskThreads(false))

describe('every reader of a node\'s threads sees the view', () => {
  it('readThreads returns askThreadsView of the stored threads', () => {
    expect(code('src/core/org/threads-store.ts')).toMatch(/export async function readThreads\(taskId: string\): Promise<ThreadsFile> \{\s*if \(isFollower\(\)\) \{\s*const copied = await threadsCopyNow\(\)\?\.file\(taskId\);\s*return copied \? askThreadsView\(await handedOut\(copied\)\) : emptyThreads\(taskId\);\s*\}\s*return askThreadsView\(await readStoredThreads\(taskId\)\);\s*\}/)
  })

  it('the stored threads are written only by the one locked write, which hands every write the view', () => {
    const store = code('src/core/org/threads-store.ts')
    const body = store.slice(store.indexOf('async function mutateThreads<R>('), store.indexOf('/** What a write of Walnut\'s own changed'))
    expect(body).toMatch(/const \{ view, back, hidden: unseen \} = askThreadsWriteView\(read\);\s*hidden = unseen;\s*const cur = stampLegacyReplyAt\(view\);\s*const res = mutate\(cur\);/)
    expect(body).toMatch(/return back\(/)
    // The raw writes of either store: here once each, and once in the one change of older threads (thread-one-shape-run.ts),
    // which writes what is stored and never the view, under the same locks.
    const rewrite = store.slice(store.indexOf('export async function rewriteThreads('), store.indexOf('\n}\n', store.indexOf('export async function rewriteThreads(')))
    expect(rewrite.match(/\bupdateJsonFile(?:<[^>]*>)?\(/g)).toHaveLength(1)
    expect(rewrite.match(/\bdbRewriteNode\(/g)).toHaveLength(1)
    expect(store.match(/\bdbRewriteNode\(/g)).toHaveLength(1)
    expect(store.match(/\bdbMutateThreads\(/g)).toHaveLength(1)
    // And once in what a start gives older cards (thread-old-reads.ts), put on what is stored: a card the view leaves out gets its own too.
    const oldReads = store.slice(store.indexOf('const OLD_READS: StepStore = {'), store.indexOf('\n};\n', store.indexOf('const OLD_READS: StepStore = {')))
    expect(oldReads.match(/\bupdateJsonFile(?:<[^>]*>)?\(/g)).toHaveLength(1)
    expect(store.replace(rewrite, '').replace(oldReads, '').match(/\bupdateJsonFile(?:<[^>]*>)?\(/g)).toHaveLength(1)
    expect(body).toMatch(/\bdbMutateThreads\(/)
    expect(body).toMatch(/\bupdateJsonFile(?:<[^>]*>)?\(/)
    const raw = srcFiles().filter((f) => /\b(?:dbMutateThreads|dbRewriteNode)\(/.test(code(f))).sort()
    expect(raw, 'a new raw writer of a node\'s threads: write through threads-store.ts (mutateThreads)').toEqual(['src/core/org/threads-store.ts', 'src/core/org/threads-sync.ts'])
  })

  it('only the store reads the stored threads raw', () => {
    const RAW = /\bnormalizeThreads\(|\bdbReadThreads\(|\breadStoredThreads\(|\bthreadsFile\(|\bsharedView\(|\bloadNode\(|\breadNodeForCheck\(/
    const STORE: Record<string, string> = {
      'src/core/org/threads-store.ts': 'the store: readThreads gives the view, its writes read the file whole',
      'src/core/org/threads-sync.ts': 'the database mode under the store',
      'src/core/org/threads-db.ts': 'the database itself',
      'src/core/org/threads-backend.ts': 'the move between the file and the database, and its check: every thread as stored',
      'src/core/org/threads-model.ts': 'normalizeThreads itself',
      'src/core/org/thread-swept-back.ts': 'no reader: takes a deleted card of the git history in as the import of a threads file does',
    }
    const raw = srcFiles().filter((f) => RAW.test(code(f))).sort()
    expect(raw, 'a new raw reader of a node\'s threads: read them with readThreads (the view), or say here why it is the store').toEqual(Object.keys(STORE).sort())
  })
})

describe('the view with the flag off', () => {
  it('leaves out Walnut\'s own ask thread nobody wrote on, open or closed by Walnut; the same file otherwise', () => {
    const f = file(plain(), opened(), opened({ id: 'th-ffff0003', closed: { how: 'dropped', at: T(5), by: 'agent', told: true }, updatedAt: T(5), reportAsk: undefined }))
    expect(askThreadsView(f, false).threads.map((t) => t.id)).toEqual(['th-ffff0002'])
    // Readers share one value.
    expect(askThreadsView(f, false)).toBe(askThreadsView(f, false))
    // On, or nothing to leave out: the file itself.
    expect(askThreadsView(f, true)).toBe(f)
    const none = file(plain())
    expect(askThreadsView(none, false)).toBe(none)
  })

  it('keeps one anyone wrote on: his message, a session\'s summary or line, his watch or snooze, his close, a move of its clock', () => {
    for (const t of [
      opened({ messages: [{ id: 'tm-ffff0009', at: T(2), text: 'Dawn', via: 'chat' }], state: 'working', by: 'human', updatedAt: T(2) }),
      opened({ reply: 'Baked at dawn.', replyAt: T(3), state: 'answered', updatedAt: T(3) }),
      opened({ lineState: T(3), state: 'working', updatedAt: T(3) }),
      opened({ watched: { at: T(2), by: 'human' }, updatedAt: T(2) }),
      opened({ snoozed: { until: T(90), at: T(2) }, updatedAt: T(2) }),
      opened({ closed: { how: 'acked', at: T(4), by: 'human' }, updatedAt: T(4) }),
      opened({ title: 'Rye loaves', updatedAt: T(4) }),
    ]) expect(walnutsOwnAskThread(t), JSON.stringify(t)).toBe(false)
    expect(walnutsOwnAskThread(opened())).toBe(true)
    expect(walnutsOwnAskThread(plain())).toBe(false)
  })

  it('a write gets the view and puts what it left out back where it was, untouched', () => {
    const hidden = opened()
    const f = file(plain(), hidden, plain({ id: 'th-ffff0004' }))
    const { view, back } = askThreadsWriteView(f, false)
    expect(view.threads.map((t) => t.id)).toEqual(['th-ffff0002', 'th-ffff0004'])
    expect(back(view)).toBe(f)
    const written = { ...view, threads: [...view.threads, plain({ id: 'th-ffff0005' })] }
    const out = back(written)
    expect(out.threads.map((t) => t.id)).toEqual(['th-ffff0002', 'th-ffff0001', 'th-ffff0004', 'th-ffff0005'])
    expect(out.threads[1]).toBe(hidden)
    // On, or nothing hidden: the file itself, and the write as written.
    const on = askThreadsWriteView(f, true)
    expect(on.view).toBe(f)
    expect(on.back(written)).toBe(written)
  })

  it('the place rule on the view off, then on again: its own thread takes it back, never a second', () => {
    const ask = { id: 'ask-bake01', ask: 'Rye at dawn or at noon?' }
    const f = file(opened())
    const { view, back } = askThreadsWriteView(f, false)
    const off = back(placeOnThreads(view, ask, T(10), undefined, undefined, () => { throw new Error('never opens off') }))
    // Off: nothing takes it, and the hidden thread keeps its stored place as it is.
    expect(off).toBe(f)
    const on = placeOnThreads(off, ask, T(20), undefined, { markedOnly: false }, () => { throw new Error('opens no second thread') })
    expect(on.threads.map((t) => [t.id, t.reportAsk?.id ?? null])).toEqual([['th-ffff0001', 'ask-bake01']])
  })
})

const NODE = 'node-bakery'
const OTHER = 'node-mill'
const HIDDEN = 'th-ffff00a1'
const UNKNOWN = 'th-0000dead'
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** What a write answered: its error code and status, or ok. */
async function outcome(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return 'ok' } catch (err) { const e = err as { code?: string; status?: number }; return `${e.code ?? 'error'}:${e.status ?? ''}` }
}

describe('every write by id with the flag off: a hidden thread is an id that does not exist', () => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    _resetJsonKeptForTesting()
    _setThreadsExportEveryForTesting(0)
  })
  afterAll(async () => {
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  for (const store of ['database', 'json'] as const) {
    it(`the ${store} store`, async () => {
      _resetThreadsBackendForTesting(store === 'database')
      expect(await useThreadsDb()).toBe(store === 'database')
      setAskThreads(true)
      const stored = opened({ id: HIDDEN, createdAt: at(30), updatedAt: at(30), askThread: { id: 'ask-bake01', at: at(30) }, reportAsk: { id: 'ask-bake01', at: at(30) } })
      const keep = plain({ id: 'th-ffff00a2', createdAt: at(40), updatedAt: at(40), messages: [{ id: 'tm-ffff00a2', at: at(40), text: 'Are both ovens fine?', via: 'chat' }] })
      await writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [keep, stored] }, out: null }))
      const before = (await readThreads(NODE)).threads.find((t) => t.id === HIDDEN)
      expect(before).toBeTruthy()

      setAskThreads(false)
      // Readers share one value per version, the view too (the JSON store once past its racy window,
      // json-kept.ts: waited for on the shared read itself, not on a clock).
      const r1 = await vi.waitFor(async () => {
        const read = await readThreads(NODE)
        expect(await readThreads(NODE)).toBe(read)
        return read
      }, { timeout: 5000, interval: 25 })
      expect(r1.threads.map((t) => t.id)).toEqual([keep.id])
      expect(await readThreads(NODE)).toBe(r1)

      const writes: Array<[string, (id: string) => Promise<unknown>]> = [
        ['a needs card by a session', (id) => patchThread(NODE, id, { state: 'needs', ask: 'Bake the rye at dawn?', reply: 'Dawn frees the oven for the buns. I recommend dawn.', user_kind: 'user_own', user_kind_why: 'It is his own bakery', options: ['Dawn', 'Noon'] } as never, 'agent')],
        ['a session\'s close', (id) => patchThread(NODE, id, { close: 'dropped' }, 'agent')],
        ['his Acknowledge', (id) => patchThread(NODE, id, { close: 'acked' }, 'human')],
        ['his snooze', (id) => patchThread(NODE, id, { snooze: new Date(Date.now() + 3_600_000).toISOString() } as never, 'human')],
        ['his watch', (id) => patchThread(NODE, id, { watch: true }, 'human')],
        ['a merge from it', (id) => mergeThread(NODE, id, keep.id, 'agent')],
        ['a merge into it', (id) => mergeThread(NODE, keep.id, id, 'agent')],
        ['a split of it', (id) => splitThread(NODE, id, 'tm-ffff00a9', 'agent')],
        ['a move of it', (id) => moveThread({ from: { task: NODE, title: 'Bakery' }, to: { task: OTHER, title: 'Mill' }, threadId: id, by: 'agent' } as never)],
        ['a card line from a reply', async (id) => { const changed = await writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { state: 'answered', reply: 'The rye is baked.' } }], opens: [] }), 'agent'); if (changed.length) throw Object.assign(new Error('wrote'), { code: 'wrote' }) }],
      ]
      for (const [what, write] of writes) {
        expect(await outcome(() => write(HIDDEN)), what).toBe(await outcome(() => write(UNKNOWN)))
      }
      // His message naming it is filed as one naming an id that does not exist: never on it.
      const named = await fileThreadMessage(NODE, { text: 'Bake it at dawn, please', via: 'chat', threadId: HIDDEN, at: at(1) })
      expect(named.thread.id).not.toBe(HIDDEN)
      const unknown = await fileThreadMessage(NODE, { text: 'And the buns at noon', via: 'chat', threadId: UNKNOWN, at: at(0) })
      expect(named.created).toBe(unknown.created)

      // Still out of sight, and stored as it was.
      expect((await readThreads(NODE)).threads.some((t) => t.id === HIDDEN)).toBe(false)
      setAskThreads(true)
      expect((await readThreads(NODE)).threads.find((t) => t.id === HIDDEN)).toEqual(before)
      // On again, a write reaches it.
      expect(await outcome(() => patchThread(NODE, HIDDEN, { close: 'acked' }, 'human'))).toBe('ok')
      setAskThreads(false)
    })
  }
})
