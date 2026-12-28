/**
 * Split back on a real store (src/core/org/thread-merge-back.ts), the parts that only a write under the
 * node's lock can show: one write, the merged thread comes back under its own id with the title and
 * summary it had; a failure in the middle writes nothing; a reply that arrives while it runs is on the
 * thread that came back, still unseen; and the merge is gone from the page's list after it.
 * Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-split-back-runs'))

const hook = vi.hoisted(() => ({ failUnmerge: false }))
vi.mock('../../../src/core/org/thread-unmerge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/thread-unmerge.js')>()
  const { ThreadError } = await import('../../../src/core/org/threads-model.js')
  return {
    ...actual,
    // The step worked out whole, then a failure before the write: what a half-done split back would meet.
    unmergeThread: (...args: Parameters<typeof actual.unmergeThread>) => {
      const r = actual.unmergeThread(...args)
      if (hook.failUnmerge) throw new ThreadError('bad_input', 409, 'The merge could not be taken back.')
      return r
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { threadIdNow, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { exchangesOf, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers, unreadReplyOf } from '../../../src/core/org/thread-view.js'
import { unseenWordsOf } from '../../../src/core/org/organize/guards.js'
import { mergedPairs } from '../../../src/core/org/organize/merge.action.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { messagesOn, storeNumbered } from '../../helpers/numbered-threads.js'

const NODE = 'node-split-back-runs'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

let seq = 0
const hex = (n: number) => n.toString(16).padStart(8, '0')
/** His message asked `min` minutes ago, the node's answer a minute later; `seen`: he read it. */
const q = (min: number, asked: string, said: string, seen = true) => ({
  id: `tm-${hex(++seq)}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}),
})
const thread = (title: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 60): OrgThread => ({
  id: `th-${hex(++seq)}`, title, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), by: `task:${NODE}`, messages, ...extra,
}) as unknown as OrgThread

async function seed(threads: OrgThread[]): Promise<ThreadsFile> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
  await storeNumbered(NODE)
  return store.readThreads(NODE)
}
const stored = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const unseenIds = (t: OrgThread): string[] => exchangesOf(t).filter(unreadReplyOf).flatMap((x) => x.messages.map((m) => m.id))
const marksOf = (file: ThreadsFile): Map<string, string | undefined> => new Map(file.threads.flatMap((t) => t.messages.map((m) => [m.id, m.readAt] as const)))

beforeEach(async () => {
  closeThreadsDb()
  hook.failUnmerge = false
  seq = 0
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true } })
  setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
/** A merge as the node's own `merge_into` makes one: the summary of the moving card carried. */
const applyMerge = (node: string, from: string, into: string, by: 'human' | `task:${string}`) => store.mergeThread(node, from, into, by, { carry: true })
/** What the page lists as merged, each with what a split back needs. */
const merges = async () => mergedPairs(await store.readThreads(NODE), Date.now())

/** One subject told twice: the moving card holds two messages, the kept one three; he has read them all. */
const pair = (): [OrgThread, OrgThread] => [
  thread('Greenhouse heater trips again', [q(200, 'Does the heater still trip?', 'It tripped once more on Tuesday.'), q(190, 'And since?', 'Not since the fuse was changed.')], {}, 80),
  thread('Greenhouse heater trips at night', [q(330, 'Why does the heater trip?', 'The breaker is too small.'), q(320, 'What do we do?', 'A bigger breaker is ordered.'), q(310, 'When?', 'It comes on Monday.')], {}, 100),
]

describe('split back', () => {
  // Every message filed and numbered, as he runs it.
  beforeEach(async () => { await updateConfig({ experimental: { threads_requests: true } } as never) })
  async function merged(): Promise<{ from: OrgThread; into: OrgThread; file: ThreadsFile }> {
    const [moving, kept] = pair()
    const into = { ...kept, reply: 'The heater trips at night because the breaker is too small; a bigger one comes on Monday.', replyAt: ago(309) } as OrgThread
    // The moving card has a summary of its own he has not read: the merge carries it, the split back gives it back.
    const from = { ...moving, reply: 'The heater tripped once more on Tuesday, and not since the fuse was changed.', replyAt: ago(189), latest: 'No trip since the fuse change', latest_at: ago(189) } as OrgThread
    await seed([from, into])
    await applyMerge(NODE, from.id, into.id, 'human')
    return { from, into, file: await store.readThreads(NODE) }
  }

  it('gives the merged thread back under its own id with the title and summary it had, no record of it left, every read mark as it was', async () => {
    const { from, into, file } = await merged()
    const back = await splitBack(NODE, into.id, from.id, 'human')
    const after = await store.readThreads(NODE)
    expect(back.thread!.id).toBe(from.id)
    const restored = after.threads.find((t) => t.id === back.thread!.id)!
    expect([restored.title, restored.closed, restored.mergedInto, restored.mergeKept]).toEqual(['Greenhouse heater trips again', undefined, undefined, undefined])
    // One card of that title, and its summary as it was before the merge; the kept card's own summary too.
    expect(after.threads.filter((t) => t.title === 'Greenhouse heater trips again').map((t) => t.id)).toEqual([from.id])
    expect([restored.reply, restored.replyAt, restored.latest, restored.state]).toEqual([from.reply, from.replyAt, from.latest, from.state])
    expect([(await stored(into.id)).reply, (await stored(into.id)).was]).toEqual([into.reply, undefined])
    expect(threadIdNow(after, from.id)).toBe(from.id)
    expect(restored.messages.map((m) => m.id)).toEqual(from.messages.map((m) => m.id))
    expect((await stored(into.id)).messages.map((m) => m.id)).toEqual(into.messages.map((m) => m.id))
    expect(marksOf(after)).toEqual(marksOf(file))
    // Nothing left to take back.
    expect(await splitBack(NODE, into.id, from.id, 'human')).toEqual({ thread: null, messages: [], node: NODE })
  }, 60_000)

  for (const first of ['older', 'newer'] as const) {
    it(`two merges into one thread are split back through the guards in either order: the ${first} merge first`, async () => {
      const [moving, kept] = pair()
      const from = { ...moving, reply: 'The heater tripped once more on Tuesday, and not since the fuse was changed.', replyAt: ago(189) } as OrgThread
      const into = { ...kept, reply: 'The heater trips at night because the breaker is too small; a bigger one comes on Monday.', replyAt: ago(309) } as OrgThread
      const fan = thread('Greenhouse heater fan rattles', [q(170, 'Does the heater fan still rattle?', 'The fan was oiled on Friday.', false)], { reply: 'The heater fan was oiled on Friday and runs quietly.', replyAt: ago(168) }, 70)
      await seed([from, fan, into])
      await applyMerge(NODE, from.id, into.id, 'human')
      await applyMerge(NODE, fan.id, into.id, 'human')
      // The kept card has all three summaries now, each a message of its own.
      const wordsOn = async (id: string) => messagesOn(await stored(id), new Date().toISOString()).map(([w]) => w)
      const all = await wordsOn(into.id)
      for (const t of [from, fan, into]) expect(all.filter((w) => w === t.reply), t.title).toHaveLength(1)
      for (const t of first === 'older' ? [from, fan] : [fan, from]) {
        const back = await splitBack(NODE, into.id, t.id, 'human')
        expect(back.thread!.id).toBe(t.id)
      }
      const after = await store.readThreads(NODE)
      expect(after.threads.filter((t) => t.mergedInto).map((t) => t.id)).toEqual([])
      for (const t of [from, fan, into]) {
        const now = after.threads.find((x) => x.id === t.id)!
        expect([now.reply, now.replyAt, now.messages.map((m) => m.id)], t.title).toEqual([t.reply, t.replyAt, t.messages.map((m) => m.id)])
        expect(threadIdNow(after, t.id)).toBe(t.id)
        // Its words went home with it: on no other card.
        for (const other of [from, fan, into]) if (other !== t) expect(await wordsOn(other.id), `${t.title} on ${other.title}`).not.toContain(t.reply)
      }
      expect((await merges())).toEqual([])
    }, 60_000)
  }

  it('a merged thread that held only its first post is listed for a split back and comes back whole', async () => {
    const post = (text: string, min: number) => ({ text, at: ago(min), from: 'task', by: `task:${NODE}` })
    const [, kept] = pair()
    const from = { id: `th-${hex(++seq)}`, title: 'Greenhouse heater tripped again', titled: true, state: 'answered', createdAt: ago(300), updatedAt: ago(300), by: `task:${NODE}`, messages: [], opener: post('The greenhouse heater tripped again last night.', 300), latest: 'Tripped again last night', latest_at: ago(300) } as unknown as OrgThread
    const into = { ...kept, opener: post('The greenhouse heater trips at night.', 400) } as OrgThread
    await seed([from, into])
    await applyMerge(NODE, from.id, into.id, 'human')
    expect((await stored(from.id)).mergedInto?.id).toBe(into.id)
    expect((await stored(into.id)).messages.some((m) => m.mergedFrom === from.id)).toBe(false)
    expect((await merges()).map((m) => [m.from, m.into])).toEqual([[from.id, into.id]])
    const back = await splitBack(NODE, into.id, from.id, 'human')
    expect([back.thread!.id, back.messages]).toEqual([from.id, []])
    const restored = await stored(from.id)
    expect([restored.opener?.text, restored.latest, restored.state, restored.closed, restored.mergedInto]).toEqual(['The greenhouse heater tripped again last night.', 'Tripped again last night', 'answered', undefined, undefined])
    expect((await stored(into.id)).opener?.text).toBe('The greenhouse heater trips at night.')
    expect((await merges())).toEqual([])
  }, 60_000)

  it('a task he attached to the kept thread after the merge stays on it; one attached to the merged thread before the merge goes home with it', async () => {
    const [from, into] = pair()
    await seed([from, into])
    // The card's own door (thread_update / the card's task chips): these beside the ones it has.
    await store.patchThread(NODE, from.id, { add_tasks: ['task-fuse'] }, 'human')
    await store.patchThread(NODE, into.id, { add_tasks: ['task-breaker'] }, 'human')
    await applyMerge(NODE, from.id, into.id, 'human')
    expect((await stored(into.id)).tasks).toEqual(['task-breaker', 'task-fuse'])
    await store.patchThread(NODE, into.id, { add_tasks: ['task-electrician'] }, 'human')
    const back = await splitBack(NODE, into.id, from.id, 'human')
    expect(back.thread!.id).toBe(from.id)
    expect((await stored(from.id)).tasks).toEqual(['task-fuse'])
    expect((await stored(into.id)).tasks).toEqual(['task-breaker', 'task-electrician'])
    // One he dropped from the kept thread since stays dropped, and the merged thread's still goes home.
    await applyMergeAgain()
    async function applyMergeAgain(): Promise<void> {
      const [a, b] = pair()
      await seed([a, b])
      await store.patchThread(NODE, a.id, { add_tasks: ['task-fuse'] }, 'human')
      await store.patchThread(NODE, b.id, { add_tasks: ['task-breaker'] }, 'human')
      await applyMerge(NODE, a.id, b.id, 'human')
      await store.patchThread(NODE, b.id, { tasks: ['task-fuse'] }, 'human')
      await splitBack(NODE, b.id, a.id, 'human')
      expect((await stored(a.id)).tasks).toEqual(['task-fuse'])
      expect((await stored(b.id)).tasks).toBeUndefined()
    }
  }, 60_000)

  it('a merged thread whose summary he had read, into a kept thread whose summary he has not: the split back goes through, each as it was', async () => {
    const [moving, kept] = pair()
    // He read the moving card's summary on its own card (its own mark); the kept card's he has not read.
    const from = { ...moving, reply: 'The heater tripped once more on Tuesday, and not since the fuse was changed.', replyAt: ago(189), entriesRead: { description: ago(189) } } as OrgThread
    const into = { ...kept, reply: 'The heater trips at night because the breaker is too small; a bigger one comes on Monday.', replyAt: ago(309) } as OrgThread
    const seeded = await seed([from, into])
    const unseenOf = (f: ThreadsFile, tid: string) => unseenWordsOf(f.threads.find((t) => t.id === tid)!, NOW, sharedAnswers(f.threads)).map((u) => u.id)
    const before = await store.readThreads(NODE)
    expect([unseenOf(before, from.id), unseenOf(before, into.id)]).toEqual([[], ['description']])
    await applyMerge(NODE, from.id, into.id, 'human')
    expect(unseenOf(await store.readThreads(NODE), into.id)).toEqual(['description'])
    const back = await splitBack(NODE, into.id, from.id, 'human')
    expect(back.thread!.id).toBe(from.id)
    const after = await store.readThreads(NODE)
    expect([unseenOf(after, from.id), unseenOf(after, into.id)]).toEqual([[], ['description']])
    expect([after.threads.find((t) => t.id === from.id)!.reply, after.threads.find((t) => t.id === into.id)!.reply]).toEqual([from.reply, into.reply])
    expect(seeded.threads.length).toBe(2)
  }, 60_000)

  it('a failure in the middle writes nothing: no half split', async () => {
    const { from, into, file } = await merged()
    hook.failUnmerge = true
    await expect(splitBack(NODE, into.id, from.id, 'human')).rejects.toThrow('The merge could not be taken back.')
    hook.failUnmerge = false
    expect(await store.readThreads(NODE)).toEqual(file)
    // Still listed, and it goes through whole the next time.
    expect((await merges()).length).toBe(1)
    expect((await splitBack(NODE, into.id, from.id, 'human')).messages).toEqual(from.messages.map((m) => m.id))
  }, 60_000)

  it('a reply that arrives while it runs is on the thread that came back, still unseen', async () => {
    const { from, into } = await merged()
    // His follow-up on the moved subject, filed on the kept card and not answered yet.
    const asked = from.messages[1]!.id
    await store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === into.id ? { ...t, messages: t.messages.map((m) => { if (m.id !== asked) return m; const { answer: _a, readAt: _r, ...rest } = m; return rest as typeof m }) } : t)) },
      out: undefined,
    }))
    const said = { text: 'The fuse blew again this morning.', at: new Date(NOW + 1000).toISOString(), part: true }
    // Both start in the same turn: the reply's write and the split's, each under the node's lock.
    const [filed, back] = await Promise.all([store.setThreadAnswers(NODE, new Map([[asked, said]])), splitBack(NODE, into.id, from.id, 'human')])
    expect(filed).toBe(1)
    const after = await store.readThreads(NODE)
    const restored = after.threads.find((t) => t.id === back.thread!.id)!
    expect(restored.messages.map((m) => m.id)).toEqual(from.messages.map((m) => m.id))
    const m = restored.messages.find((x) => x.id === asked)!
    expect(m.answer?.text).toBe(said.text)
    expect(m.readAt).toBeUndefined()
    expect(unseenIds(restored)).toContain(asked)
    // Nothing of the merge is left on the kept card, and no message is on two cards.
    const kept = after.threads.find((t) => t.id === into.id)!
    expect(kept.messages.some((x) => x.mergedFrom === from.id)).toBe(false)
    const ids = after.threads.flatMap((t) => t.messages.map((x) => x.id))
    expect(new Set(ids).size).toBe(ids.length)
  }, 60_000)
})
