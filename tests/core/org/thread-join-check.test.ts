/**
 * A node's split of a message his chat joined to a thread, once it is out already
 * (src/core/org/thread-join-check.ts splitWhereItIs, threads-store.ts splitThread). Once the check of
 * each message joined by timing took it out (2026-11-24); that join and its check went on 2026-12-19
 * (only the agent files his chat messages), and a message an older release joined keeps its mark
 * (ThreadMessage.joined), which a node's split still takes out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-join-check'))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as store from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, mergeThreads, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { splitOutRun, splitWhereItIs } from '../../../src/core/org/thread-join-check.js'

const NODE = 'orchard-join-node'
const T0 = Date.now() - 30 * 60_000
const at = (s: number) => new Date(T0 + s * 1000).toISOString()

/** His leak report, then 40 s later a message about the fence (another subject), joined to it by an older release's timing rule. */
function pair(second = 'and order larch posts for the north fence'): { f: ThreadsFile; first: string; joined: string; thread: string } {
  const a = fileMessage(emptyThreads(NODE), { text: 'the sprinkler in bed three leaks again', via: 'chat', at: at(0) })
  const b = fileMessage(a.file, { text: second, via: 'chat', at: at(40) })
  const msg = { ...b.message, joined: 'recent' as const }
  const f = { ...a.file, threads: a.file.threads.map((t) => (t.id === a.thread.id ? { ...t, messages: [...t.messages, msg], updatedAt: msg.at } : t)) }
  return { f, first: a.message.id, joined: msg.id, thread: a.thread.id }
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a node splits a message the check already took out (real use, 2026-11-24: thread_split no_message 4 s after the check)', () => {
  it('the split it asked for is done: the message is its own thread, nothing moves twice', async () => {
    const { f, joined, thread } = pair()
    const moved = splitOutRun(f, thread, [joined], 'agent', at(50))
    await store.writeThreadsFor(NODE, () => ({ file: moved.file, out: null }))
    const out = await store.splitThread(NODE, thread, joined, 'agent')
    expect(out.already).toBe(true)
    expect(out.thread.id).toBe(moved.id)
    const after = await store.readThreads(NODE)
    expect(after.threads.length).toBe(2)
    expect(after.threads.find((t) => t.id === thread)!.messages.length).toBe(1)
  })

  it('with merge_into it goes there from where it is now, its own thread merged in', () => {
    const { f, joined, thread } = pair()
    const other = fileMessage(f, { text: 'the gate hinge squeaks', via: 'chat', at: at(5) }).file
    const target = other.threads[other.threads.length - 1].id
    const moved = splitOutRun(other, thread, [joined], 'agent', at(50))
    const r = splitWhereItIs(moved.file, thread, joined, target, 'agent', at(60))!
    expect(r.already).toBe(true)
    expect(r.thread.id).toBe(target)
    expect(r.thread.messages.some((m) => m.id === joined)).toBe(true)
    // Its own thread is merged away: gone, or closed pointing at the target.
    const left = r.file.threads.find((t) => t.id === moved.id)
    expect(!left || !!left.closed || !!left.movedTo).toBe(true)
    // Into the thread that holds it already: nothing to do.
    expect(splitWhereItIs(moved.file, thread, joined, moved.id, 'agent', at(60))!.file).toBe(moved.file)
  })

  it('the only message of a thread: alone it is its own thread already, and into another thread the whole thread goes', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'Water the seedlings', via: 'chat', at: at(0) }).file
    const [one] = f.threads
    f = fileMessage(f, { text: 'Paint the fence', via: 'chat', at: at(1), newThread: true } as never).file
    const other = f.threads.find((t) => t.id !== one.id)!
    const same = splitWhereItIs(f, one.id, one.messages[0].id, undefined, 'agent', at(60))!
    expect([same.file, same.thread.id, same.already]).toEqual([f, one.id, true])
    const into = splitWhereItIs(f, one.id, one.messages[0].id, other.id, 'agent', at(60))!
    expect(into.thread.messages.map((m) => m.text)).toEqual(['Water the seedlings', 'Paint the fence'])
    expect(into.from.mergedInto?.id).toBe(other.id)
    // One the agent wrote on says what it leaves open, as every merge of it does.
    const wrote = updateThread(f, one.id, { state: 'answered', reply: 'Watered.' }, 'agent', at(2)).file
    expect(() => splitWhereItIs(wrote, one.id, one.messages[0].id, other.id, 'agent', at(60))).toThrow(/left_open/)
  })

  it('a message still in the thread takes the usual split; one merged inside another thread is refused, naming where it is', () => {
    const { f, first, joined, thread } = pair()
    expect(splitWhereItIs(f, thread, joined, undefined, 'agent', at(60))).toBeNull()
    expect(splitWhereItIs(f, thread, 'tm-nowhere', undefined, 'agent', at(60))).toBeNull()
    const moved = splitOutRun(f, thread, [joined], 'agent', at(50))
    // Its own thread merged back into the first: the message now sits second in the source.
    const back = mergeThreads(moved.file, moved.id, thread, 'agent', at(55)).file
    expect(splitWhereItIs(back, thread, joined, undefined, 'agent', at(60))).toBeNull()
    // Merged into another thread behind its first message: no split from here, the refusal says where.
    const other = fileMessage(f, { text: 'the gate hinge squeaks', via: 'chat', at: at(5) }).file
    const target = other.threads[other.threads.length - 1].id
    const out = splitOutRun(other, thread, [joined], 'agent', at(50))
    const inside = mergeThreads(out.file, out.id, target, 'agent', at(55)).file
    expect(() => splitWhereItIs(inside, thread, joined, undefined, 'agent', at(60))).toThrow(new RegExp(`it is in thread ${target} now`))
    expect(first).toBeTruthy()
  })
})
