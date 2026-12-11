/**
 * What a write did to its threads' identity (src/core/org/thread-identity-change.ts): a merge, a move
 * or a split is found from the file before and after; a close, a reopen, a drop or a summary is none.
 */
import { describe, expect, it } from 'vitest'
import { identityChange } from '../../../src/core/org/thread-identity-change.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = '2026-12-11T10:00:00.000Z'
const msg = (id: string) => ({ id, text: `the ${id} bed`, at, from: 'user' })
const thread = (id: string, messages: string[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title: `beds ${id}`, state: 'answered', messages: messages.map(msg), createdAt: at, updatedAt: at, by: 'human', ...extra }) as unknown as OrgThread
const file = (...threads: OrgThread[]): ThreadsFile => ({ taskId: 'task-garden', threads }) as unknown as ThreadsFile

const A = thread('th-aaaaaaaaaaaa', ['tm-a1', 'tm-a2'])
const B = thread('th-bbbbbbbbbbbb', ['tm-b1'])

describe('identityChange', () => {
  it('a merge with its record: merged, into the kept thread', () => {
    const after = file(thread(A.id, [], { closed: { how: 'dropped', at, by: 'human' }, mergedInto: { id: B.id, title: B.title, at, by: 'human' } } as never), thread(B.id, ['tm-b1', 'tm-a1', 'tm-a2']))
    expect(identityChange(file(A, B), after)).toEqual({ kind: 'merged', threadId: B.id })
  })

  it('a merge that leaves no record (messages went into a thread that was here): merged', () => {
    expect(identityChange(file(A, B), file(thread(B.id, ['tm-b1', 'tm-a1', 'tm-a2'])))).toEqual({ kind: 'merged', threadId: B.id })
  })

  it('a split into a new thread: split, naming the new one', () => {
    expect(identityChange(file(A, B), file(thread(A.id, ['tm-a1']), B, thread('th-cccccccccccc', ['tm-a2'])))).toEqual({ kind: 'split', threadId: 'th-cccccccccccc' })
  })

  it('a move away, and a merge recorded on the pointer it left', () => {
    const moved = thread(A.id, [], { closed: { how: 'moved', at, by: 'human' }, movedTo: { task: 'task-shed', title: 'Shed', at, by: 'human', kind: 'work' } } as never)
    expect(identityChange(file(A, B), file(moved, B))).toEqual({ kind: 'moved', threadId: A.id })
    const mergedThere = { ...moved, movedTo: { ...moved.movedTo!, merged: 'th-dddddddddddd' } } as OrgThread
    expect(identityChange(file(moved, B), file(mergedThere, B))).toEqual({ kind: 'merged', threadId: 'th-dddddddddddd' })
  })

  it('a close, a reopen, a summary, a new message, a new thread or a drop: none', () => {
    const before = file(A, B)
    expect(identityChange(before, before)).toBeNull()
    expect(identityChange(before, file(thread(A.id, ['tm-a1', 'tm-a2'], { closed: { how: 'dropped', at, by: 'human' } } as never), B))).toBeNull()
    expect(identityChange(file(thread(A.id, ['tm-a1', 'tm-a2'], { closed: { how: 'acked', at, by: 'human' } } as never), B), before)).toBeNull()
    expect(identityChange(before, file(thread(A.id, ['tm-a1', 'tm-a2'], { reply: 'The beds are dug.' } as never), B))).toBeNull()
    expect(identityChange(before, file(thread(A.id, ['tm-a1', 'tm-a2', 'tm-a3']), B, thread('th-eeeeeeeeeeee', ['tm-e1'])))).toBeNull()
    expect(identityChange(before, file(B))).toBeNull()
  })

  it('several merges into different threads: merged, no one thread named', () => {
    const C = thread('th-cccccccccccc', ['tm-c1'])
    const D = thread('th-dddddddddddd', ['tm-d1'])
    expect(identityChange(file(A, B, C, D), file(thread(B.id, ['tm-b1', 'tm-a1', 'tm-a2']), thread(D.id, ['tm-d1', 'tm-c1'])))).toEqual({ kind: 'merged' })
  })
})
