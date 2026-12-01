/**
 * With ask_threads off, the threads Walnut opened for questions that nobody wrote on are out of
 * sight again, as before the flag existed (src/core/org/ask-threads.ts askThreadsView), while the
 * stored file keeps them for the flag turned on again (2026-12-01, a measurement on a copy of real
 * data: off after on listed 13 more threads, in needs, than before it was ever on).
 *
 *   1. The class guard: every reader of a node's threads goes through readThreads, which returns the
 *      view; only the store itself reads the stored threads raw. A new raw reader fails here.
 *   2. The view: which threads it leaves out, and that it keeps one anyone wrote on.
 *   3. The place rule with the flag off reads the same view: such a thread neither takes an ask
 *      nor keeps a place.
 * Invented words (a bakery).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { askThreadsView, walnutsOwnAskThread } from '../../../src/core/org/ask-threads.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { placeOnThreads } from '../../../src/core/org/thread-report-ask.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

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
    expect(code('src/core/org/threads-store.ts')).toMatch(/export async function readThreads\(taskId: string\): Promise<ThreadsFile> \{\s*if \(isFollower\(\)\) return emptyThreads\(taskId\);\s*return askThreadsView\(await readStoredThreads\(taskId\)\);\s*\}/)
  })

  it('only the store reads the stored threads raw', () => {
    const RAW = /\bnormalizeThreads\(|\bdbReadThreads\(|\breadStoredThreads\(|\bthreadsFile\(|\bsharedView\(|\bloadNode\(|\breadNodeForCheck\(/
    const STORE: Record<string, string> = {
      'src/core/org/threads-store.ts': 'the store: readThreads gives the view, its writes read the file whole',
      'src/core/org/threads-sync.ts': 'the database mode under the store',
      'src/core/org/threads-db.ts': 'the database itself',
      'src/core/org/threads-backend.ts': 'the move between the file and the database, and its check: every thread as stored',
      'src/core/org/threads-model.ts': 'normalizeThreads itself',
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

  it('the place rule off: such a thread neither takes the ask nor keeps its place; on again, its own thread takes it back', () => {
    const ask = { id: 'ask-bake01', ask: 'Rye at dawn or at noon?' }
    const f = file(opened())
    const off = placeOnThreads(f, ask, T(10), undefined, undefined, () => { throw new Error('never opens off') })
    expect(off.threads.map((t) => [t.id, t.reportAsk?.id ?? null])).toEqual([['th-ffff0001', null]])
    // On again: the same thread, never a second.
    const on = placeOnThreads(off, ask, T(20), undefined, { markedOnly: false }, () => { throw new Error('opens no second thread') })
    expect(on.threads.map((t) => [t.id, t.reportAsk?.id ?? null])).toEqual([['th-ffff0001', 'ask-bake01']])
  })
})
