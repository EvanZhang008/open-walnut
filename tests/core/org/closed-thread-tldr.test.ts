/**
 * threads_explicit_open: every thread keeps a TL;DR of its own, closed ones too (2026-12-18: of 56
 * closed threads of one task, 1 held its own line; the rest drew a line of the conversation).
 *  - A node's write of a closed thread's tldr and description alone goes on whoever closed it, and
 *    reopens nothing, moves no state, keeps its change time (src/core/org/thread-latest-write.ts closedLabelOnly).
 *  - A node's close by a call names a TL;DR when the thread has none (closeNeedsTldr).
 *  - A merged thread's own TL;DR names that thread itself, never the one it went into (labelOwnId; 2026-12-18:
 *    such writes landed on the open parents and overwrote 8 of their TL;DRs).
 * Off: as before. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, updateThread, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { labelOwnId } from '../../../src/core/org/thread-latest-write.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
const BY = 'task:node-1' as const
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

/** His question, answered, then closed by him (Acknowledge). */
function closedByHim(): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('node-1'), { text: 'when do I lift the garlic?', via: 'chat', at: at(0) }).file
  const id = f.threads[0]!.id
  f = updateThread(f, id, { title: 'Garlic', state: 'answered', reply: 'Lift it when the lower leaves brown.' }, BY, at(1)).file
  f = updateThread(f, id, { close: 'acked' }, 'human', at(2)).file
  return { f, id }
}

describe('a closed thread\'s own TL;DR', () => {
  it('a node writes it, and its description, on a thread he closed: still closed, same state, same change time', () => {
    on(true)
    const { f, id } = closedByHim()
    const before = f.threads[0]!
    const t = updateThread(f, id, { latest: 'Garlic: lift when the lower leaves brown.', description: 'When to lift the garlic.' }, BY, at(9)).thread
    expect(t.latest).toBe('Garlic: lift when the lower leaves brown.')
    expect(t.description).toBe('When to lift the garlic.')
    expect(t.closed).toEqual(before.closed)
    expect(t.state).toBe(before.state)
    expect(t.updatedAt).toBe(before.updatedAt)
  })
  it('anything more with it is refused as before on his closed thread', () => {
    on(true)
    const { f, id } = closedByHim()
    expect(() => updateThread(f, id, { latest: 'Garlic: lifted.', state: 'answered' }, BY, at(9))).toThrow(ThreadError)
  })
  it('off: a node writes nothing on a thread he closed', () => {
    on(false)
    const { f, id } = closedByHim()
    expect(() => updateThread(f, id, { latest: 'Garlic: lifted.' }, BY, at(9))).toThrow(ThreadError)
  })
})

describe('a merged thread\'s own TL;DR', () => {
  /** Garlic (open) and a second card merged into it. */
  const merged = (): { f: ThreadsFile; parent: string; gone: string } => {
    const { f, id } = closedByHim()
    const parent = { ...f.threads[0]!, closed: undefined, latest: 'Garlic: lift when the lower leaves brown.' }
    const gone = { ...f.threads[0]!, id: 'th-9a71c0000002', title: 'Garlic again', latest: undefined, mergedInto: { id, at: at(3), by: BY } }
    return { f: { ...f, threads: [parent, gone] } as ThreadsFile, parent: id, gone: gone.id }
  }
  it('is written on the merged thread itself; the thread it went into keeps its own', () => {
    on(true)
    const { f, parent, gone } = merged()
    expect(labelOwnId(f, gone, { latest: 'Garlic again: the same question, joined Garlic.' }, BY)).toBe(gone)
    const out = updateThread(f, gone, { latest: 'Garlic again: the same question, joined Garlic.' }, BY, at(9)).file
    expect(out.threads.find((t) => t.id === gone)!.latest).toBe('Garlic again: the same question, joined Garlic.')
    expect(out.threads.find((t) => t.id === parent)!.latest).toBe('Garlic: lift when the lower leaves brown.')
  })
  it('anything more, his own write, or the switch off: the id resolves as before', () => {
    on(true)
    const { f, parent, gone } = merged()
    expect(labelOwnId(f, gone, { latest: 'x', state: 'answered' }, BY)).toBeUndefined()
    expect(labelOwnId(f, gone, { latest: 'x' }, 'human')).toBeUndefined()
    expect(labelOwnId(f, parent, { latest: 'x' }, BY)).toBeUndefined()
    on(false)
    expect(labelOwnId(f, gone, { latest: 'x' }, BY)).toBeUndefined()
  })
})

describe('a close by a call names the TL;DR', () => {
  const open = () => {
    let f = fileMessage(emptyThreads('node-1'), { text: 'which mulch for the strawberries?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: 'Strawberry mulch', state: 'answered', reply: 'Straw, laid when the fruit sets.' }, BY, at(1)).file
    return { f, id }
  }
  it('refused with none, written with one', () => {
    on(true)
    const { f, id } = open()
    expect(() => updateThread(f, id, { close: 'dropped', close_why: 'He chose straw already.' }, BY, at(3), undefined, { nodeCloses: true })).toThrow(/no TL;DR yet: close it with its tldr/)
    const t = updateThread(f, id, { close: 'dropped', close_why: 'He chose straw already.', latest: 'Strawberry mulch: straw, laid at fruit set.' }, BY, at(3), undefined, { nodeCloses: true }).thread
    expect(t.closed).toBeTruthy()
    expect(t.latest).toBe('Strawberry mulch: straw, laid at fruit set.')
  })
  it('his own close and a card line\'s are never held; off, no close is', () => {
    on(true)
    const { f, id } = open()
    expect(updateThread(f, id, { close: 'acked' }, 'human', at(3)).thread.closed).toBeTruthy()
    on(false)
    expect(updateThread(f, id, { close: 'dropped', close_why: 'He chose straw already.' }, BY, at(3), undefined, { nodeCloses: true }).thread.closed).toBeTruthy()
  })
})
