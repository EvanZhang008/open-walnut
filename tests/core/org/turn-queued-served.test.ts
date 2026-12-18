/**
 * Guard, the class: a page that read a node's `queued` list (GET /api/v1/tasks/:id/threads) is never
 * left on a list the notifier does not correct (src/core/org/turn-queued.ts queuedServed).
 *
 * The defect (2026-12-18, tests/e2e/reply-card-live-box.test.ts red about one run in three): the
 * pages were told [q2] (his first question handed to the host, the second still in the leader's
 * queue); once the host judged the session a read served [q1, q2]; the host's CLI started q1's line
 * before the recheck that read asked for ran, so the recheck found [q2], the list last told, and told
 * nothing. The page that read stayed on [q1, q2], and the live words skipped q1, the one being answered.
 *
 * Members of the class: a reader that serves the list without telling the notifier, or with no
 * word of which threads it served (a partial read would then make every page hear a list per read),
 * and a recheck that measures a diverged read's correction against the list told instead of telling it.
 * Invented orchard data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-queued-served'))

const TASK = 'task-orchard'
const SID = 'sid-orchard'
const TH = 'th-apples'
/** What the session's queue holds now, by thread: the ids of his messages still waiting; and how many times it was read. */
let waiting: string[] = []
let reads = 0

vi.mock('../../../src/core/org/card-stream-switch.js', () => ({ cardStreamNow: () => true }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async (id: string) => ({ id, session_id: SID }) }))
vi.mock('../../../src/core/org/turn-cards-read.js', () => ({ turnCardsRead: () => undefined }))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async () => ({ threads: [{ id: TH, closed: false, messages: [{ id: 'q1', text: 'How many apples?' }, { id: 'q2', text: 'And pears?' }] }] }),
}))
vi.mock('../../../src/core/org/reply-queued.js', () => ({
  queuedLines: async () => (reads++, new Map(waiting.length ? [[TH, waiting.map((id) => ({ id, sid: SID, text: '', at: '' }))]] : [])),
  surelyQueued: (q: unknown) => q,
  surelyWaiting: (t: { id: string }, sure: Map<string, Array<{ id: string }>>, m: { id: string }) => (sure.get(t.id) ?? []).some((l) => l.id === m.id),
}))

import { bus, EventNames } from '../../../src/core/event-bus.js'
import { queuedServed, startTurnQueued, type NodeQueued } from '../../../src/core/org/turn-queued.js'

const ROOT = path.resolve(__dirname, '../../..')
const notices: Array<Record<string, Record<string, string[]>>> = []
let handle: { stop: () => void } | undefined
const listed = (ids: string[]): Record<string, Record<string, string[]>> => (ids.length ? { [TH]: { [SID]: ids } } : {})
const served = (ids: string[]): NodeQueued | undefined => (ids.length ? new Map([[TH, { [SID]: ids }]]) : undefined)
/** A queue fact of the node (his row joined, a line started): the notifier reads the list again. */
const fact = () => bus.emit(EventNames.SESSION_MESSAGE_QUEUED, { sessionId: SID, taskId: TASK }, ['web-ui'], { source: 'test' })
/** The queue moves to `ids` and the pages are told it (nothing told when it equals the last list). */
async function told(ids: string[]): Promise<void> {
  waiting = ids
  fact()
  await vi.waitFor(() => { expect(notices.at(-1)).toEqual(listed(ids)) }, { timeout: 5000, interval: 10 })
}

beforeAll(async () => {
  bus.subscribe('test-turn-queued-served', (e) => {
    const d = e.data as { taskId?: string; queued?: Record<string, Record<string, string[]>> }
    if (d.taskId === TASK) notices.push(d.queued!)
  }, { global: true, interest: [EventNames.ORG_THREADS_QUEUED] })
  handle = startTurnQueued()
  await vi.waitFor(() => { expect(bus.subscriberNames()).toContain('org-turn-queued') }, { timeout: 5000, interval: 10 })
})

afterAll(() => { handle?.stop(); bus.unsubscribe('test-turn-queued-served') })

describe('a read served a list the pages were not told', () => {
  it('the list moves back to the one told before the recheck runs: the recheck still tells it, so the reader is corrected', async () => {
    await told(['q2'])
    const mark = notices.length
    // The read serves [q1, q2] (the host judged the session since); before its recheck runs, the
    // host's CLI starts q1's line: the queue is back to the list told.
    waiting = ['q1', 'q2']
    const before = reads
    queuedServed(TASK, served(['q1', 'q2']), [TH])
    waiting = ['q2']
    // The recheck the read asked for has read the queue; rechecks of a node run in order, so
    // whatever it tells comes before the next list.
    await vi.waitFor(() => { expect(reads).toBeGreaterThan(before) }, { timeout: 5000, interval: 5 })
    await told([])
    expect(notices.slice(mark), 'the reader of [q1, q2] hears [q2]').toEqual([listed(['q2']), listed([])])
  })

  it('a read of other threads (closed only, the first few) tells nobody anything', async () => {
    await told(['q2'])
    const mark = notices.length
    const before = reads
    queuedServed(TASK, undefined, ['th-closed'])
    await vi.waitFor(() => { expect(reads).toBeGreaterThan(before) }, { timeout: 5000, interval: 5 })
    await told([])
    expect(notices.slice(mark)).toEqual([listed([])])
  })

  it('every reader that serves the list tells the notifier, with the threads it served', () => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel) } else if (/\.tsx?$/.test(e.name)) files.push(rel)
      }
    }
    walk('src')
    walk('web/src')
    const readers = files.filter((f) => f !== 'src/core/org/turn-queued.ts' && /\bqueuedOnThreads\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    // A new reader is placed here once it calls queuedServed with what it served and over which threads.
    expect(readers).toEqual(['src/web/routes/org-threads-v1.ts'])
    for (const f of readers) {
      const code = fs.readFileSync(path.join(ROOT, f), 'utf8')
      const calls = code.match(/\bqueuedOnThreads\(/g)?.length ?? 0
      const tells = code.match(/\bqueuedServed\([^,()]+,\s*[^,()]+,\s*[^)]/g)?.length ?? 0
      expect(tells, `${f}: each list it serves is told to queuedServed with the threads it served`).toBe(calls)
    }
  })
})
