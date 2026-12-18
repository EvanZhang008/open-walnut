/**
 * threads_explicit_open: a lead's card line for a thread of a task below, one its open-thread list shows,
 * is written on that task's thread (src/core/org/card-line-below.ts): its state, words and TL;DR, by the
 * lead (2026-12-18, the user: "anyone can append to task"). A decision, a merge or a close stays the
 * owner's and is refused as before; a thread its list does not show is left for the own-thread write,
 * which refuses it. Off: nothing is taken. Made-up garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-line-below'))

const below: Array<{ id: string; closed?: unknown; owner?: { task_id: string; title: string } }> = []
vi.mock('../../../src/core/org/threads-held.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/threads-held.js')>()
  return { ...real, belowOf: async () => below }
})

import { belowPatch, belowThreads, linesForBelow } from '../../../src/core/org/card-line-below.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, updateThread } from '../../../src/core/org/threads-model.js'
import type { CardTag } from '../../../src/lib/card-tag-types.js'

const LEAD = 'lead-garden'
const CHILD = 'child-pond'
const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }

async function childThread(more: Record<string, unknown> = {}): Promise<string> {
  let id = ''
  await writeThreadsFor(CHILD, (cur) => {
    let f = fileMessage(cur.threads.length ? cur : emptyThreads(CHILD), { text: 'is the pond pump running?', via: 'chat', at: at(0) }).file
    id = f.threads[f.threads.length - 1]!.id
    f = updateThread(f, id, { title: 'Pond pump check', description: 'Whether the new pond pump runs.', state: 'working', latest: 'Pond pump: filter clogged, cleaning it.', ...more }, `task:${CHILD}`, at(1)).file
    return { file: f, out: undefined }
  })
  return id
}

describe('a lead\'s line for a thread of a task below', () => {
  beforeEach(() => { below.length = 0 })
  afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

  it('the patch a line makes: its state, words and TL;DR; none for a decision, merge or close', () => {
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag))
      .toEqual({ state: 'answered', reply: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'waiting' } as CardTag)).toEqual({ state: 'pending' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'needs', ask: 'Which pump?' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', merge: 'th-0a1d00000002' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'done', words: 'close it' } as CardTag)).toBeNull()
  })

  it('is written on the task below\'s thread, by the lead, and leaves the lead\'s own lines', async () => {
    on(true)
    const id = await childThread()
    below.push({ id, owner: { task_id: CHILD, title: 'Pond pump' } })
    const own = { thread: 'th-0a1d0000000a', state: 'working' } as CardTag
    const told: unknown[] = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [own, { thread: id, state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag], (...rs) => told.push(...rs))
    expect(left).toEqual([own])
    expect(told).toEqual([])
    const t = (await readThreads(CHILD)).threads.find((x) => x.id === id)!
    expect(t.state).toBe('answered')
    expect(t.reply).toBe('Pump runs; filter cleaned.')
    expect(t.latest).toBe('Pond pump runs since the filter clean')
    expect([...(await belowThreads(LEAD)).keys()]).toEqual([id])
  })

  it('a decision line, or a thread the list does not show, is left for the own-thread write (which refuses it)', async () => {
    on(true)
    const id = await childThread()
    below.push({ id, owner: { task_id: CHILD, title: 'Pond pump' } })
    const needs = { thread: id, state: 'needs', ask: 'Which pump?' } as CardTag
    const stranger = { thread: 'th-0a1d000000ff', state: 'answered', summary: 'x' } as CardTag
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [needs, stranger], () => {})).toEqual([needs, stranger])
  })

  it('the owner\'s rules hold there: a card waiting on his decision is not written, an unread answer keeps its state, a TL;DR that says the title is left off', async () => {
    on(true)
    const asked = await childThread({ state: 'needs', ask: 'Which pump should be ordered?', reply: 'Two pumps fit; pick one.', user_kind: 'user_own', user_kind_why: 'He asked to pick the pump himself.' })
    const done = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    below.push({ id: asked, owner: { task_id: CHILD, title: 'Pond pump' } }, { id: done, owner: { task_id: CHILD, title: 'Pond pump' } })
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
  })

  it('an outrun end writes nothing there; a moved copy in the lead\'s file is the task below\'s thread', async () => {
    on(true)
    const id = await childThread()
    below.push({ id, owner: { task_id: CHILD, title: 'Pond pump' } })
    const line = { thread: id, state: 'answered', summary: 'Pump runs.' } as CardTag
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], () => {}, { outrun: true })).toEqual([line])
    expect((await readThreads(CHILD)).threads.find((x) => x.id === id)!.state).toBe('working')
    await writeThreadsFor(LEAD, (cur) => ({ file: { ...(cur.threads.length ? cur : emptyThreads(LEAD)), threads: [{ id, title: 'Pond pump check', state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), movedTo: { task: CHILD, title: 'Pond pump', at: at(1) } } as never] }, out: undefined }))
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], () => {}, { at: at(3) })).toEqual([])
    expect((await readThreads(CHILD)).threads.find((x) => x.id === id)!.state).toBe('answered')
  })

  it('off: nothing is taken and nothing is written', async () => {
    on(false)
    const id = await childThread()
    below.push({ id, owner: { task_id: CHILD, title: 'Pond pump' } })
    const line = { thread: id, state: 'answered', summary: 'Pump runs.' } as CardTag
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], () => {})).toEqual([line])
    expect((await readThreads(CHILD)).threads.find((x) => x.id === id)!.state).toBe('working')
    expect((await belowThreads(LEAD)).size).toBe(0)
  })
})
