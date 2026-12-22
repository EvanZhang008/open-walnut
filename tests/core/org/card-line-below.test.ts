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
import { holderToldWords } from '../../../src/core/org/thread-holder-told.js'
import { closedWhy } from '../../../src/core/org/reply-card-decision.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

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

  it('a close and a merge on his words, which he wrote in the writer\'s chat, are written on the holder with his words carried there', async () => {
    const shut = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const from = await threadOn(CHILD, {}, 'and the lily pads?')
    const into = await threadOn(CHILD, {}, 'what about the pond plants?')
    // His words are in the writer's own chat (its Threads), never on the holder's threads.
    await writeThreadsFor(LEAD, (cur) => {
      let f = fileMessage(cur.threads.length ? cur : emptyThreads(LEAD), { text: 'the pond pump works now, close that card', via: 'chat', at: at(5) }).file
      f = fileMessage(f, { text: 'lily pads and pond plants are one subject, combine them', via: 'chat', at: at(6), threadId: f.threads[f.threads.length - 1]!.id }).file
      return { file: f, out: undefined }
    })
    const told: Array<{ kind: string; reason?: string }> = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: shut, state: 'done', words: 'the pond pump works now, close that card' } as CardTag,
      { thread: from, merge: into, words: 'lily pads and pond plants are one subject' } as CardTag,
    ], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { at: at(8) })
    expect(left).toEqual([])
    expect(told.filter((r) => r.kind === 'merge' || r.kind === 'close'), JSON.stringify(told)).toEqual([])
    const closed = await threadOf(CHILD, shut)
    expect(closed.closed).toMatchObject({ how: 'acked', by: `task:${LEAD}` })
    expect(closed.messages.some((m) => m.text === 'the pond pump works now, close that card')).toBe(true)
    expect((await readThreads(CHILD)).threads.find((x) => x.id === from)?.mergedInto?.id).toBe(into)
    // A line naming the merged id writes the thread it went into, as the holder's own line would.
    await linesForBelow({ id: LEAD }, 'sid-lead', [{ thread: from, state: 'working', summary: 'Thinning the pads and the plants together.' } as CardTag], () => {}, { at: at(9) })
    expect((await threadOf(CHILD, into)).reply).toBe('Thinning the pads and the plants together.')
  })

  it('a close the holder\'s store would refuse (no words of his anywhere) is refused, never written', async () => {
    const id = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const told: Array<{ kind: string }> = []
    await linesForBelow({ id: LEAD }, 'sid-lead', [{ thread: id, state: 'done', words: 'shut the pump card please' } as CardTag], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { at: at(8) })
    expect(told.map((r) => r.kind)).toEqual(['close'])
    expect((await threadOf(CHILD, id)).closed).toBeUndefined()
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
    const asked = await childThread({ state: 'needs', ask: 'Which pump should be ordered?', reply: 'Two pumps fit; pick one.', options: [{ label: 'Order the quiet pump' }, { label: 'Order the cheap pump' }], user_kind: 'user_own', user_kind_why: 'He asked to pick the pump himself.' })
    const done = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const told: Array<{ key: string }> = []
    await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: asked, state: 'answered', summary: 'Both pumps fit.' } as CardTag,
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

describe('what the holder hears and reads after another task wrote its thread', () => {
  const t = { id: 'th-0a1d00000077', title: 'Pond pump check', state: 'working', reply: 'Cleaning the filter.', closed: undefined } as unknown as OrgThread

  it('one line names the writer, the thread and what changed; nothing changed says nothing', () => {
    const line = holderToldWords({ id: LEAD, title: 'Garden lead' }, t, { ...t, state: 'answered', reply: 'The pump runs again.' } as OrgThread)!
    expect(line).toContain(`Task "Garden lead" (${LEAD}) wrote your thread th-0a1d00000077 "Pond pump check"`)
    expect(line).toContain('set it answered')
    expect(line).toContain('its summary now: "The pump runs again."')
    expect(holderToldWords({ id: LEAD }, t, { ...t, closed: { how: 'acked', at: at(5), by: `task:${LEAD}`, why: 'The pump runs again.' } } as OrgThread)).toContain('closed it: The pump runs again.')
    expect(holderToldWords({ id: LEAD }, t, undefined, 'th-0a1d00000078')).toContain('merged it into th-0a1d00000078')
    expect(holderToldWords({ id: LEAD }, t, t)).toBeNull()
  })

  it('the holder\'s next line on a thread another task closed reads who closed it and why', () => {
    const closed = { ...t, closed: { how: 'acked', at: at(5), by: `task:${LEAD}`, why: 'The pump runs again.' } } as OrgThread
    expect(closedWhy(closed, CHILD)).toBe(`th-0a1d00000077 is closed by task ${LEAD} (The pump runs again): a new ask about it is a new thread, which Walnut files and names to you`)
    // Its own close, or his, reads as before.
    expect(closedWhy(closed, LEAD)).toBe('th-0a1d00000077 is closed: a new ask about it is a new thread, which Walnut files and names to you')
  })

  it('another task\'s words over an answer he has not read go above it: the answer stays on the card', () => {
    const f = { version: 1, taskId: CHILD, threads: [{ id: 'th-0a1d00000079', title: 'Pond pump check', titled: true, state: 'answered', reply: 'The pump runs again after the filter clean.', replyAt: at(2), createdAt: at(0), updatedAt: at(2), by: `task:${CHILD}`,
      messages: [{ id: 'tm-0a1d00000079', at: at(0), text: 'is the pond pump running?', via: 'chat', answer: { text: 'On it.', at: at(1), interim: true } }] }] } as never
    const r = updateThread(f, 'th-0a1d00000079', { reply: 'The flow is back to full too.' }, `task:${LEAD}`, at(4))
    expect(r.thread.reply).toContain('The flow is back to full too.')
    expect(r.thread.reply).toContain('The pump runs again after the filter clean.')
  })
})
