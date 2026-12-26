/**
 * Organize on a real store (src/core/org/organize/), the parts that only a write under the node's
 * lock can show:
 *
 *   close      a close pressed by him is stored as a close by rule and gives no answer a known mark;
 *              past the model's reads, or in a read that failed, cards are LEFT, never closed unread
 *              by the model; with no model the rule alone closes and the result says so; an ask that
 *              appears while the model reads keeps its card open; `left` is what the next press would
 *              still find (never a thread another press closed meanwhile); a dropped Outdated flag is counted;
 *   merge      a proposal one of whose threads closed since is gone from the list and refused in
 *              words by Apply; an applied merge is listed for a split back, and gone after it;
 *   split back one write: the merged thread comes back under its own id; a failure in the middle writes nothing, and a reply that arrives while
 *              it runs is on the thread that came back, still unseen;
 *   preview    one read shared by every action, one deadline with `partial`.
 * Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-store-runs'))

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
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { _resetAuditWritesForTesting } from '../../../src/core/org/thread-audit-store.js'
import { ORGANIZE_ACTIONS } from '../../../src/core/org/organize/registry.js'
import { CLOSE_READ_MAX, CLOSE_READS_MAX, type CloseResult } from '../../../src/core/org/organize/close.action.js'
import { CLOSE_WHY } from '../../../src/core/org/organize/closed-words.js'
import { unseenWordsOf } from '../../../src/core/org/organize/guards.js'
import { applyMerge, listMerges, mergePairs, mergePairsInTurns } from '../../../src/core/org/organize/merge.action.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { organizePreview, previewShared } from '../../../src/core/org/organize/preview.js'
import type { OrganizeAction, OrganizeActionId } from '../../../src/core/org/organize/types.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { messagesOn } from '../../helpers/numbered-threads.js'

const NODE = 'node-organize-runs'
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
/** Answered, every reply seen: what the close action is for. */
const seen = (title: string, extra: Record<string, unknown> = {}, idle = 60) => thread(title, [q(idle + 30, 'How does it stand?', 'It is done.')], extra, idle)

async function seed(threads: OrgThread[]): Promise<ThreadsFile> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
  return store.readThreads(NODE)
}
const stored = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const action = (id: OrganizeActionId) => ORGANIZE_ACTIONS.find((a) => a.id === id)!
const close = (by: 'human' | `task:${string}` = 'human') => action('close').run(NODE, { by, prompt: 'Close what is finished.' }) as Promise<CloseResult>
const numbers = (input: string): string[] => [...input.matchAll(/^\s*(\d+)\. /gm)].map((m) => m[1]!)
const unseenIds = (t: OrgThread): string[] => exchangesOf(t).filter(unreadReplyOf).flatMap((x) => x.messages.map((m) => m.id))
const marksOf = (file: ThreadsFile): Map<string, string | undefined> => new Map(file.threads.flatMap((t) => t.messages.map((m) => [m.id, m.readAt] as const)))

beforeEach(async () => {
  closeThreadsDb()
  _resetAuditWritesForTesting()
  hook.failSplitInto = false
  seq = 0
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  for (const read of ['compact', 'organize-close', 'organize-merge', 'propose'] as const) setAuditReadOverride(read, null)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('close', () => {
  it('pressed by him it is stored as a close by rule, gives no answer a known mark, and his reopen opens it', async () => {
    const before = await seed([seen('Hedge trimming'), thread('Pond liner', [q(80, 'Is the liner sound?', 'One small tear, patched today.', false)])])
    const [hedge, pond] = before.threads
    const r = await close('human')
    expect(r).toEqual({ closed: [{ thread: hedge!.id, title: 'Hedge trimming', why: CLOSE_WHY, at: expect.any(String) }], kept: [], left: 0, model: false, unreadable: 0, outdatedDropped: 0 })
    const closed = await stored(hedge!.id)
    expect(closed.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy: 'human' })
    expect(exchangesOf(closed).map((x) => x.known)).toEqual(exchangesOf(hedge!).map((x) => x.known))
    expect({ ...closed, closed: undefined }).toEqual({ ...hedge, closed: undefined })
    // The thread with a reply he has not seen is as it was.
    expect(await stored(pond!.id)).toEqual(pond)
    const open = await store.patchThread(NODE, hedge!.id, { reopen: true }, 'human')
    expect([open.closed, open.state]).toEqual([undefined, 'answered'])
    expect(open.messages.map((m) => m.readAt)).toEqual(hedge!.messages.map((m) => m.readAt))
  }, 60_000)

  it('past the model\'s reads, in a read that failed, and with no line of its own, a card is left for the next press', async () => {
    const n = CLOSE_READ_MAX * CLOSE_READS_MAX + 10
    const before = await seed(Array.from({ length: n }, (_, i) => seen(`Seed tray ${i + 1} washed`, {}, 60 + i)))
    let reads = 0
    setAuditReadOverride('organize-close', async (input) => {
      reads++
      // The second read fails; the third keeps its first card and gives its second no line at all.
      if (reads === 2) throw new Error('the provider answered 503')
      return numbers(input).filter((k) => !(reads === 3 && k === '2')).map((k) => (reads === 3 && k === '1' ? `${k} KEEP: the trays are used again in March` : `${k} CLOSE: finished`)).join('\n')
    })
    const r = await close()
    expect(reads).toBe(CLOSE_READS_MAX)
    expect(r.model).toBe(true)
    expect(r.closed.length).toBe(2 * CLOSE_READ_MAX - 2)
    expect(r.kept.map((k) => k.why)).toEqual(['the trays are used again in March'])
    // The failed read's cards, the card with no line, and the ten past the last read.
    expect(r.left).toBe(CLOSE_READ_MAX + 1 + 10)
    const after = await store.readThreads(NODE)
    expect(after.threads.filter((t) => t.closed).length).toBe(r.closed.length)
    expect(r.closed.length + r.kept.length + r.left).toBe(before.threads.length)
    // The next press takes what was left (the model reads them now).
    setAuditReadOverride('organize-close', async (input) => numbers(input).map((k) => `${k} CLOSE: finished`).join('\n'))
    const next = await close()
    expect([next.closed.length, next.left, next.model]).toEqual([CLOSE_READ_MAX + 1 + 10 + 1, 0, true])
  }, 120_000)

  it('with no model at all the rule alone closes, and the result says so', async () => {
    await seed([seen('Hedge trimming'), seen('Lawn mower blade')])
    const r = await close()
    expect([r.closed.length, r.left, r.model]).toEqual([2, 0, false])
  }, 60_000)

  it('with every read failed the rule alone closes, and the result says so', async () => {
    await seed([seen('Hedge trimming'), seen('Lawn mower blade')])
    setAuditReadOverride('organize-close', async () => { throw new Error('the provider is down') })
    const r = await close()
    expect([r.closed.length, r.left, r.model]).toEqual([2, 0, false])
  }, 60_000)

  // The class of 2026-12-17: a model that answers, with no CLOSE or KEEP line for any card. It was
  // counted as a model that read the cards, so nothing closed at every press, under "Nothing to close".
  it.each<[string, (input: string) => string]>([
    ['an echo of what it was sent', (input) => `Hello! I processed your message: ${input}`],
    ['prose that says to keep them', () => 'Both of these still have a date to come: keep them open.'],
    ['no words at all', () => ''],
  ])('an answer with no line for any card (%s): asked once more, then nothing closes and the result says why', async (_name, answer) => {
    const before = await seed([seen('Hedge trimming'), seen('Lawn mower blade'), thread('Pond liner', [q(80, 'Is the liner sound?', 'One small tear, patched today.', false)])])
    let asked = 0
    setAuditReadOverride('organize-close', async (input) => { asked++; return answer(input) })
    const r = await close()
    expect(asked).toBe(2)
    // No model read them, and it is not the rule alone either: the two threads are left, counted as unreadable.
    expect(r).toEqual({ closed: [], kept: [], left: 2, model: false, unreadable: 2, outdatedDropped: 0 })
    expect(await store.readThreads(NODE)).toEqual(before)
    // The next press, with a model that answers as asked, takes them.
    setAuditReadOverride('organize-close', async (input) => numbers(input).map((k) => `${k} CLOSE: finished`).join('\n'))
    const next = await close()
    expect([next.closed.length, next.left, next.model, next.unreadable]).toEqual([2, 0, true, 0])
  }, 60_000)

  it('an answer it could not read, then one it could on the second ask: the model\'s verdicts stand', async () => {
    const before = await seed([seen('Hedge trimming'), seen('Lawn mower blade')])
    let asked = 0
    setAuditReadOverride('organize-close', async (input) => (++asked === 1 ? 'Let me look at these cards.' : numbers(input).map((k) => (k === '1' ? `${k} KEEP: the far side is still to cut` : `${k} CLOSE: finished`)).join('\n')))
    const r = await close()
    expect(asked).toBe(2)
    expect(r.model).toBe(true)
    expect([r.closed.length, r.kept.length, r.left, r.unreadable]).toEqual([1, 1, 0, 0])
    expect(r.closed.length + r.kept.length).toBe(before.threads.length)
  }, 60_000)

  it('the model is shown each card with the node\'s latest words and the day, never the text of his message', async () => {
    await seed([thread('Hedge trimming', [q(90, 'Is the hedge cut?', 'The hedge is cut. The clippings go on Friday.')])])
    let shown = ''
    setAuditReadOverride('organize-close', async (input) => { shown = input; return '1 KEEP: the clippings go on Friday' })
    const r = await close()
    expect(r.kept.map((k) => k.why)).toEqual(['the clippings go on Friday'])
    expect(shown).toMatch(/^1\. Title: Hedge trimming \| Latest reply \(\d{4}-\d\d-\d\d\): The hedge is cut\. The clippings go on Friday\.$/m)
    expect(shown).toMatch(/^Today is \d{4}-\d\d-\d\d\. /m)
    expect(shown).not.toContain('Is the hedge cut?')
  }, 60_000)

  it('a task that starts work again while the model reads keeps its card open', async () => {
    const task = (await addTask({ title: 'Water system', project: 'Allotment', source: 'local' } as never)).task.id
    await updateTaskRaw(task, { phase: 'COMPLETE' } as never, { source: 'test' })
    const before = await seed([seen('Drip line pressure', { tasks: [task] }), seen('Hedge trimming')])
    const [drip, hedge] = before.threads
    let shown = ''
    setAuditReadOverride('organize-close', async (input) => {
      shown = input
      // The read is pending: a new message reopened the linked task, which is at work again and will have something for him.
      const moved = await updateTaskRaw(task, { phase: 'IN_PROGRESS' } as never, { source: 'test', reopenTerminal: true })
      expect(moved.task?.phase).toBe('IN_PROGRESS')
      return numbers(input).map((k) => `${k} CLOSE: finished`).join('\n')
    })
    const r = await close()
    // The model was shown both (both were eligible when it read), and said CLOSE to both.
    expect(shown).toContain('Drip line pressure')
    expect(r.closed.map((c) => c.thread)).toEqual([hedge!.id])
    // Its card is no longer one the rule lets close: the next press would not take it, so it is not said to be left.
    expect(r.left).toBe(0)
    expect(await stored(drip!.id)).toEqual(drip)
  }, 60_000)

  it('two presses at once: the one that finds its threads closed by the other closes nothing and says nothing is left', async () => {
    const before = await seed([seen('Hedge trimming'), seen('Lawn mower blade'), seen('Gate latch'), thread('Pond liner', [q(80, 'Is the liner sound?', 'One small tear, patched today.', false)])])
    const ids = before.threads.slice(0, 3).map((t) => t.id)
    let other: CloseResult | undefined
    let reads = 0
    setAuditReadOverride('organize-close', async (input) => {
      // While the first press's read is out, a second press (another window) reads and closes the same threads.
      if (++reads === 1) other = await close()
      return numbers(input).map((k) => `${k} CLOSE: finished`).join('\n')
    })
    const r = await close()
    expect(other!.closed.map((c) => c.thread).sort()).toEqual([...ids].sort())
    expect(other!.left).toBe(0)
    // The first press meant to close the same three: none was its to close any more, and none waits for a next press.
    expect(r).toEqual({ closed: [], kept: [], left: 0, model: true, unreadable: 0, outdatedDropped: 0 })
    for (const id of ids) expect((await stored(id)).closed?.at).toBe(other!.closed.find((c) => c.thread === id)!.at)
  }, 60_000)

  it('threads whose answer could not be read and that he closed himself meanwhile are not said to be unread: only what still waits is counted', async () => {
    const before = await seed(Array.from({ length: CLOSE_READ_MAX * CLOSE_READS_MAX + 5 }, (_, i) => seen(`Seed tray ${i + 1}`, {}, 60 + i)))
    const idOf = new Map(before.threads.map((t) => [t.title, t.id] as const))
    let reads = 0
    setAuditReadOverride('organize-close', async (input) => {
      reads++
      // The first read's answer cannot be read, twice. While it is asked again he closes those cards himself.
      if (reads === 2) for (const m of input.matchAll(/^\s*\d+\. Title: (Seed tray \d+) \|/gm)) await store.patchThread(NODE, idOf.get(m[1]!)!, { close: 'acked' }, 'human')
      return reads <= 2 ? 'These all look fine to me.' : numbers(input).map((k) => `${k} CLOSE: finished`).join('\n')
    })
    const r = await close()
    expect(reads).toBe(CLOSE_READS_MAX + 1)
    // The two later reads closed theirs; the five past the last read wait; the unreadable twenty are closed, by him, so none is said.
    expect([r.closed.length, r.left, r.unreadable, r.model]).toEqual([2 * CLOSE_READ_MAX, 5, 0, true])
    expect((await store.readThreads(NODE)).threads.filter((t) => t.closed?.settled === 'organize').length).toBe(2 * CLOSE_READ_MAX)
  }, 120_000)

  it('a close that takes an Outdated flag off says how many: a reopen does not bring it back', async () => {
    const flag = { outdated: { why: 'The hedge was taken out in autumn.', at: ago(10), by: `task:${NODE}` } }
    const before = await seed([seen('Hedge trimming', flag), seen('Lawn mower blade')])
    expect((await stored(before.threads[0]!.id)).outdated?.why).toBe('The hedge was taken out in autumn.')
    const r = await close()
    expect([r.closed.length, r.outdatedDropped]).toEqual([2, 1])
    expect((await store.patchThread(NODE, before.threads[0]!.id, { reopen: true }, 'human')).outdated).toBeUndefined()
  }, 60_000)
})

describe('merge', () => {
  /** One subject told twice: the moving card holds two messages, the kept one three; he has read them all. */
  const pair = (): [OrgThread, OrgThread] => [
    thread('Greenhouse heater trips again', [q(200, 'Does the heater still trip?', 'It tripped once more on Tuesday.'), q(190, 'And since?', 'Not since the fuse was changed.')], {}, 80),
    thread('Greenhouse heater trips at night', [q(330, 'Why does the heater trip?', 'The breaker is too small.'), q(320, 'What do we do?', 'A bigger breaker is ordered.'), q(310, 'When?', 'It comes on Monday.')], {}, 100),
  ]
  const propose = async () => (await action('merge').run(NODE, { by: 'human', prompt: 'Are these one subject?' }) as { proposals: Array<{ from: { id: string }; into: { id: string } }> }).proposals

  it('a proposal one of whose threads closed since is gone from the list, and Apply refuses it in words', async () => {
    const [from, into] = pair()
    await seed([from, into])
    const proposals = await propose()
    expect(proposals.map((p) => [p.from.id, p.into.id])).toEqual([[from.id, into.id]])
    expect((await listMerges(NODE)).proposals.length).toBe(1)
    // He acknowledged the moving card meanwhile.
    await store.patchThread(NODE, from.id, { close: 'acked' }, 'human')
    const held = await store.readThreads(NODE)
    expect((await listMerges(NODE)).proposals).toEqual([])
    const err = await applyMerge(NODE, from.id, into.id, 'human').then(() => null, (e: Error) => e)
    expect(err?.message).toBe('Not merged. The thread "Greenhouse heater trips again" is closed now, so there is nothing to merge. Reopen it first if the two are still one subject.')
    expect(err).toMatchObject({ status: 409, code: 'thread_closed' })
    expect(await store.readThreads(NODE)).toEqual(held)
  }, 60_000)

  it('an applied merge is listed with what a split back needs, and is gone from the list once split back', async () => {
    const [from, into] = pair()
    await seed([from, into])
    await propose()
    await applyMerge(NODE, from.id, into.id, 'human')
    const list = await listMerges(NODE)
    expect(list.proposals).toEqual([])
    expect(list.merged).toEqual([{ from: from.id, into: into.id, title: 'Greenhouse heater trips again', intoTitle: 'Greenhouse heater trips at night', at: expect.any(String) }])
    const back = await splitBack(NODE, into.id, from.id, 'human')
    expect(back.messages).toEqual(from.messages.map((m) => m.id))
    expect((await listMerges(NODE)).merged).toEqual([])
  }, 60_000)

  // 2026-12-25 review: one answer of the model merged two cards by itself, while a card is put under another only on three.
  it('a run merges only a pair every one of three reads is sure of: with one that is not, the two stay two', async () => {
    const run = async (answers: string[]) => {
      const [from, into] = pair()
      await seed([from, into])
      let asked = 0
      setAuditReadOverride('organize-merge', async (input) => { const word = answers[asked++]!; return numbers(input).map((k) => `${k} ${word}: one heater told twice | both`).join('\n') })
      const r = await action('merge').run(NODE, { by: 'human', prompt: 'Are these one subject?' }) as { merged: unknown[]; proposals: Array<{ sure: boolean }> }
      return { asked, merged: r.merged.length, proposed: r.proposals.map((p) => p.sure) }
    }
    expect(await run(['SURE', 'UNSURE'])).toEqual({ asked: 2, merged: 0, proposed: [false] })
    expect(await run(['SURE', 'SURE', 'DIFFERENT'])).toEqual({ asked: 3, merged: 0, proposed: [false] })
    expect(await run(['DIFFERENT', 'DIFFERENT'])).toEqual({ asked: 2, merged: 0, proposed: [] })
    expect(await run(['SURE', 'SURE', 'SURE'])).toEqual({ asked: 3, merged: 1, proposed: [] })
  }, 60_000)

  it('mergePairsInTurns answers the pairs mergePairs does, and stops at `max`', async () => {
    const [from, into] = pair()
    const file = await seed([from, into, seen('Compost bins turning schedule'), seen('Compost bins turning by hand')])
    const all = mergePairs(NODE, file, { ctx: { now: NOW } })
    expect(all.length).toBe(2)
    expect((await mergePairsInTurns(NODE, file, { ctx: { now: NOW }, max: 10 })).pairs.map((p) => p.key)).toEqual(all.map((p) => p.key))
    expect(await mergePairsInTurns(NODE, file, { ctx: { now: NOW }, max: 1 })).toMatchObject({ pairs: [{ key: all[0]!.key }], cut: false })
  }, 60_000)

  describe('split back', () => {
    // Every message filed and numbered, as he runs it.
    beforeEach(async () => { await updateConfig({ experimental: { threads_requests: true } } as never); setThreadsRequests(true) })
    afterEach(() => setThreadsRequests(false))
    async function merged(): Promise<{ from: OrgThread; into: OrgThread; file: ThreadsFile }> {
      const [moving, kept] = pair()
      const into = { ...kept, reply: 'The heater trips at night because the breaker is too small; a bigger one comes on Monday.', replyAt: ago(309) } as OrgThread
      // The moving card has a summary of its own he has not read: the merge carries it, the split back gives it back.
      const from = { ...moving, reply: 'The heater tripped once more on Tuesday, and not since the fuse was changed.', replyAt: ago(189), latest: 'No trip since the fuse change', latest_at: ago(189) } as OrgThread
      await seed([from, into])
      await propose()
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

    it('the pair he split back is not proposed again, and Apply refuses it: the thread that came back is its own matter by his word', async () => {
      const { from, into } = await merged()
      await splitBack(NODE, into.id, from.id, 'human')
      expect((await propose()).filter((p) => [p.from.id, p.into.id].sort().join() === [from.id, into.id].sort().join())).toEqual([])
      expect((await listMerges(NODE)).proposals).toEqual([])
      await expect(applyMerge(NODE, from.id, into.id, 'human')).rejects.toThrow(/Not merged/)
      expect((await stored(from.id)).mergedInto).toBeUndefined()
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
        expect((await listMerges(NODE)).merged).toEqual([])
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
      expect((await listMerges(NODE)).merged.map((m) => [m.from, m.into])).toEqual([[from.id, into.id]])
      const back = await splitBack(NODE, into.id, from.id, 'human')
      expect([back.thread!.id, back.messages]).toEqual([from.id, []])
      const restored = await stored(from.id)
      expect([restored.opener?.text, restored.latest, restored.state, restored.closed, restored.mergedInto]).toEqual(['The greenhouse heater tripped again last night.', 'Tripped again last night', 'answered', undefined, undefined])
      expect((await stored(into.id)).opener?.text).toBe('The greenhouse heater trips at night.')
      expect((await listMerges(NODE)).merged).toEqual([])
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
      expect((await listMerges(NODE)).merged.length).toBe(1)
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
})

describe('the preview', () => {
  it('counts for every action, each under the names it declares, from one read of the node', async () => {
    await seed([seen('Hedge trimming'), seen('Greenhouse heater trips again'), seen('Greenhouse heater trips at night')])
    const p = await organizePreview(NODE)
    expect(p.partial).toBeUndefined()
    for (const a of ORGANIZE_ACTIONS) expect(Object.keys(p[a.id]!).sort(), a.id).toEqual([...a.counts].sort())
    expect(p.close).toEqual({ threads: 3 })
    expect(p.merge).toEqual({ pairs: 1 })
    expect(p.stale).toEqual({ agents: 0, cards: 0, unreached: 0 })
    const shared = previewShared(NODE, NOW, 5000)
    expect(shared.file()).toBe(shared.file())
    expect(shared.context()).toBe(shared.context())
    expect(shared.record()).toBe(shared.record())
  }, 60_000)

  it('answers at its deadline with what it has: an action that is not done counts as zero, and the answer says partial', async () => {
    await seed([seen('Hedge trimming')])
    const slow = { ...action('merge'), preview: () => new Promise<Record<string, number>>(() => {}) } as OrganizeAction
    // The slow action never answers: a preview that waited for it would never end, and this test with it.
    const p = await organizePreview(NODE, { ms: 2000, actions: [action('close'), slow] })
    expect(p).toEqual({ close: { threads: 1 }, merge: { pairs: 0 }, partial: true })
  }, 60_000)
})
