/**
 * A card line for a thread another node holds, any node, is written where it lives
 * (src/core/org/card-line-below.ts; 2026-12-18, the user: "anyone can append to task"; 2026-12-19:
 * "every task can change the thread status"): its state, words and TL;DR, a close on his words, a
 * merge into another thread of the same holder. What every writer meets still holds: a closed thread,
 * one waiting on his decision, a TL;DR that is none, and a decision line goes by thread_update. An id
 * no node holds is left for the own-thread write, which refuses it. Made-up garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-line-below'))

import { belowPatch, belowRefusal, holderOf, linesForBelow } from '../../../src/core/org/card-line-below.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, updateThread } from '../../../src/core/org/threads-model.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import type { CardTag } from '../../../src/lib/card-tag-types.js'

const LEAD = 'lead-garden'
const CHILD = 'child-pond'
const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()

async function threadOn(node: string, more: Record<string, unknown> = {}, text = 'is the pond pump running?'): Promise<string> {
  let id = ''
  await writeThreadsFor(node, (cur) => {
    let f = fileMessage(cur.threads.length ? cur : emptyThreads(node), { text, via: 'chat', at: at(0) }).file
    id = f.threads[f.threads.length - 1]!.id
    f = updateThread(f, id, { title: 'Pond pump check', description: 'Whether the new pond pump runs.', state: 'working', latest: 'Pond pump: filter clogged, cleaning it.', ...more }, `task:${node}`, at(1)).file
    return { file: f, out: undefined }
  })
  return id
}
const childThread = (more: Record<string, unknown> = {}) => threadOn(CHILD, more)
const threadOf = async (node: string, id: string) => (await readThreads(node)).threads.find((x) => x.id === id)!

describe('a line for a thread another node holds', () => {
  afterEach(() => { _forgetThreadHoldersForTesting(); setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

  it('the patch a state line makes: its state, words and TL;DR; none for a decision, merge or close', () => {
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag))
      .toEqual({ state: 'answered', reply: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'waiting' } as CardTag)).toEqual({ state: 'pending' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'needs', ask: 'Which pump?' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', merge: 'th-0a1d00000002' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'done', words: 'close it' } as CardTag)).toBeNull()
  })

  it('is written on the holder\'s thread, by the writer, and leaves the writer\'s own lines', async () => {
    const id = await childThread()
    const own = { thread: 'th-0a1d0000000a', state: 'working' } as CardTag
    const told: unknown[] = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [own, { thread: id, state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag], (...rs) => told.push(...rs))
    expect(left).toEqual([own])
    expect(told).toEqual([])
    const t = await threadOf(CHILD, id)
    expect(t.state).toBe('answered')
    expect(t.reply).toBe('Pump runs; filter cleaned.')
    expect(t.latest).toBe('Pond pump runs since the filter clean')
    expect((await holderOf(LEAD, id))?.node).toBe(CHILD)
  })

  it('a close on his words and a merge on the holder are written there', async () => {
    const shut = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const from = await threadOn(CHILD, {}, 'and the lily pads?')
    const into = await threadOn(CHILD, {}, 'what about the pond plants?')
    const told: Array<{ kind: string }> = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: shut, state: 'done', words: 'is the pond pump running?' } as CardTag,
      { thread: from, merge: into, words: 'and the lily pads?' } as CardTag,
    ], (...rs) => told.push(...(rs as Array<{ kind: string }>)))
    expect(left).toEqual([])
    expect(told.filter((r) => r.kind === 'merge' || r.kind === 'close')).toEqual([])
    expect((await threadOf(CHILD, shut)).closed).toMatchObject({ how: 'acked', by: `task:${LEAD}` })
    expect((await readThreads(CHILD)).threads.find((x) => x.id === from)?.mergedInto?.id).toBe(into)
  })

  it('a decision line is refused there (thread_update with user_kind puts it); an id no node holds is left for the own write', async () => {
    const id = await childThread()
    const needs = { thread: id, state: 'needs', ask: 'Which pump?' } as CardTag
    const stranger = { thread: 'th-0a1d000000ff', state: 'answered', summary: 'x' } as CardTag
    const told: Array<{ kind: string; reason: string }> = []
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [needs, stranger], (...rs) => told.push(...(rs as Array<{ kind: string; reason: string }>)))).toEqual([stranger])
    expect(told.map((r) => r.kind)).toEqual(['gone'])
    expect(told[0]!.reason).toMatch(/thread_update .*user_kind/)
    expect((await threadOf(CHILD, id)).state).toBe('working')
  })

  it('the rules every writer meets hold there: a card waiting on his decision or closed is not written, an unread answer keeps its state, a TL;DR that says the title is left off', async () => {
    // The TL;DR check is threads_explicit_open's (thread-tldr-check.ts).
    setAgentFiles(true); setChatFirst(true); setExplicitOpen(true)
    const asked = await childThread({ state: 'needs', ask: 'Which pump should be ordered?', reply: 'Two pumps fit; pick one.', user_kind: 'user_own', user_kind_why: 'He asked to pick the pump himself.' })
    const done = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const told: Array<{ key: string }> = []
    await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: asked, state: 'working', summary: 'Looking at both.' } as CardTag,
      { thread: done, state: 'working', summary: 'Checking the flow too.', latest: 'Pond pump check' } as CardTag,
    ], (...rs) => told.push(...(rs as Array<{ key: string }>)))
    const file = (await readThreads(CHILD)).threads
    expect(file.find((x) => x.id === asked)!.state).toBe('needs')
    const kept = file.find((x) => x.id === done)!
    expect(kept.state).toBe('answered')
    expect(kept.latest).toBe('Pond pump: filter clogged, cleaning it.')
    expect(told.map((r) => r.key).sort()).toEqual([`tldr:${done}`, `waits:${asked}`].sort())
    expect(belowRefusal({ ...kept, closed: { how: 'acked', at: at(5), by: 'human' } }, { thread: done, state: 'answered' } as CardTag)?.kind).toBe('closed')
  })

  it('an outrun end writes nothing there and says so; a moved copy in the writer\'s file names the node it moved to', async () => {
    const id = await childThread()
    const line = { thread: id, state: 'answered', summary: 'Pump runs.' } as CardTag
    const told: Array<{ kind: string }> = []
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { outrun: true })).toEqual([])
    expect(told.map((r) => r.kind)).toEqual(['gone'])
    expect((await threadOf(CHILD, id)).state).toBe('working')
    await writeThreadsFor(LEAD, (cur) => ({ file: { ...(cur.threads.length ? cur : emptyThreads(LEAD)), threads: [{ id, title: 'Pond pump check', state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), movedTo: { task: CHILD, title: 'Pond pump', at: at(1) } } as never] }, out: undefined }))
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], () => {}, { at: at(3) })).toEqual([])
    expect((await threadOf(CHILD, id)).state).toBe('answered')
  })
})
