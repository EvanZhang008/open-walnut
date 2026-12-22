/**
 * Every thread keeps a TL;DR of its own, closed ones too (2026-12-18: of 56
 * closed threads of one task, 1 held its own line; the rest drew a line of the conversation).
 *  - A node's write of a closed thread's tldr and description alone goes on whoever closed it, and
 *    reopens nothing, moves no state, keeps its change time (src/core/org/thread-latest-write.ts closedLabelOnly).
 *  - A node's close goes through with no TL;DR (2026-12-21, freedom first: it once had to name one).
 *  - A merged thread's own TL;DR names that thread itself, never the one it went into (labelOwnId; 2026-12-18:
 *    such writes landed on the open parents and overwrote 8 of their TL;DRs).
 * Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { emptyThreads, fileMessage, updateThread, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { labelOwnId } from '../../../src/core/org/thread-latest-write.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
const BY = 'task:node-1' as const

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
    const { f, id } = closedByHim()
    expect(() => updateThread(f, id, { latest: 'Garlic: lifted.', state: 'answered' }, BY, at(9))).toThrow(ThreadError)
  })
})

// Review 2026-12-20 C9: any user_words freed a node's close from its TL;DR; only words of his do.
describe('a node\'s close with no TL;DR, on words said to be his', () => {
  /** His question, answered, still open, with no TL;DR; then his ask to close it, in his own message. */
  const open = (): { f: ThreadsFile; id: string } => {
    let f = fileMessage(emptyThreads('node-1'), { text: 'when do I lift the garlic?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: 'Garlic', state: 'answered', reply: 'Lift it when the lower leaves brown.' }, BY, at(1)).file
    f = fileMessage(f, { text: 'thanks, the garlic one is done, close it', via: 'follow-up', threadId: id, at: at(2) }).file
    return { f: { ...f, threads: f.threads.map((t) => ({ ...t, latest: undefined })) }, id }
  }
  it('his words, as his message holds them: the close goes through', () => {
    const { f, id } = open()
    const t = updateThread(f, id, { close: 'acked', user_words: 'the garlic one is done, close it' }, BY, at(9)).thread
    expect(t.closed?.how).toBe('acked')
  })
  it('words no message of his holds: never refused for its TL;DR, only by the close rules as any close is', () => {
    const { f, id } = open()
    let err: unknown
    try { updateThread(f, id, { close: 'acked', user_words: 'he said we can close this' }, BY, at(9)) } catch (e) { err = e }
    expect(String(err)).not.toMatch(/TL;DR/)
  })
})

// Review 2026-12-20 C18: the TL;DR is the node's own line: neither his follow-up nor a state change rewrites it.
describe('a thread\'s TL;DR stays through what is not a write of it', () => {
  const tldr = 'Garlic: lift when the lower leaves brown.'
  const open = (): { f: ThreadsFile; id: string } => {
    let f = fileMessage(emptyThreads('node-1'), { text: 'when do I lift the garlic?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: 'Garlic', state: 'answered', reply: 'Lift it when the lower leaves brown.', latest: tldr }, BY, at(1)).file
    return { f, id }
  }
  it('his follow-up on the card keeps it, and the card is the node\'s turn again', () => {
    const { f, id } = open()
    const r = fileMessage(f, { text: 'and the shallots?', via: 'follow-up', threadId: id, at: at(3) })
    expect(r.thread.state).toBe('working')
    expect(r.thread.latest).toBe(tldr)
  })
  it('a state change with no tldr keeps it; a new tldr replaces it', () => {
    const { f, id } = open()
    const moved = updateThread(f, id, { state: 'working' }, BY, at(4))
    expect(moved.thread.latest).toBe(tldr)
    expect(updateThread(moved.file, id, { state: 'answered', latest: 'Garlic: lifted; shallots next.' }, BY, at(5)).thread.latest).toBe('Garlic: lifted; shallots next.')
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
    const { f, parent, gone } = merged()
    expect(labelOwnId(f, gone, { latest: 'Garlic again: the same question, joined Garlic.' }, BY)).toBe(gone)
    const out = updateThread(f, gone, { latest: 'Garlic again: the same question, joined Garlic.' }, BY, at(9)).file
    expect(out.threads.find((t) => t.id === gone)!.latest).toBe('Garlic again: the same question, joined Garlic.')
    expect(out.threads.find((t) => t.id === parent)!.latest).toBe('Garlic: lift when the lower leaves brown.')
  })
  it('anything more, or his own write: the id resolves as before', () => {
    const { f, parent, gone } = merged()
    expect(labelOwnId(f, gone, { latest: 'x', state: 'answered' }, BY)).toBeUndefined()
    expect(labelOwnId(f, gone, { latest: 'x' }, 'human')).toBeUndefined()
    expect(labelOwnId(f, parent, { latest: 'x' }, BY)).toBeUndefined()
  })
})

describe('a close by a call goes through, with a TL;DR or none', () => {
  const open = () => {
    let f = fileMessage(emptyThreads('node-1'), { text: 'which mulch for the strawberries?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: 'Strawberry mulch', state: 'answered', reply: 'Straw, laid when the fruit sets.' }, BY, at(1)).file
    return { f, id }
  }
  it('closed with none, and its TL;DR written with one', () => {
    const { f, id } = open()
    expect(updateThread(f, id, { close: 'dropped', close_why: 'He chose straw already.' }, BY, at(3), undefined, { nodeCloses: true }).thread.closed).toBeTruthy()
    const t = updateThread(f, id, { close: 'dropped', close_why: 'He chose straw already.', latest: 'Strawberry mulch: straw, laid at fruit set.' }, BY, at(3), undefined, { nodeCloses: true }).thread
    expect(t.closed).toBeTruthy()
    expect(t.latest).toBe('Strawberry mulch: straw, laid at fruit set.')
  })
  it('his own close is never held', () => {
    const { f, id } = open()
    expect(updateThread(f, id, { close: 'acked' }, 'human', at(3)).thread.closed).toBeTruthy()
  })
})
