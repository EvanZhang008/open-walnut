/**
 * Branch out, the pure half (src/core/org/thread-branch-out.ts): which messages a request takes with
 * it (its own, his reactions to it, the requests that follow it up), that the thread's first request
 * never branches, where a branch from one reply started, and that a parent's `from` survives a read
 * from disk (thread-layers.ts normalizeBranchOf). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { BRANCH_OUT, asksBranchOut, branchFromOf, branchOutRequest, requestMessageIds } from '../../../src/core/org/thread-branch-out.js'
import { normalizeBranchOf } from '../../../src/core/org/thread-layers.js'
import { boxOfWire } from '../../../src/core/org/box-ref.js'
import { isSubThread } from '../../../src/core/org/thread-branch-set.js'
import { ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.parse('2026-12-09T12:00:00Z') - min * 60_000).toISOString()
const reply = (name: string, min: number, text: string) => ({ name, at: at(min), filedAt: at(min), kind: 'answer' as const, text, from: 'answer' as const })

/** #1 his first question, #2 a later one with his "ok" to it, #3 his follow-up typed under #2's card, #4 another. */
function roses(): OrgThread {
  return {
    id: 'th-a1b2c3d4e5f6', title: 'Rose bed', titled: true, state: 'answered', tno: 1, createdAt: at(90), updatedAt: at(5), by: 'agent',
    messages: [
      { id: 'tm-b0000001', at: at(90), text: 'Which roses take clay soil?', via: 'chat', req: 1, round: 'A', replies: [reply('A1', 80, 'Morden Blush.')] },
      { id: 'tm-b0000002', at: at(60), text: 'How much compost for the bed?', via: 'chat', req: 2, round: 'B', replies: [reply('B1', 50, 'About 180 litres.')] },
      { id: 'tm-b0000003', at: at(49), text: 'ok', via: 'chat', reactsTo: { req: 2 } },
      { id: 'tm-b0000004', at: at(40), text: 'Bagged or loose?', via: 'chat', req: 3, round: 'C', re: 'tm-b0000002', replies: [reply('C1', 30, 'Loose is cheaper.')] },
      { id: 'tm-b0000005', at: at(20), text: 'When do I prune them?', via: 'chat', req: 4, round: 'D', replies: [] },
    ],
  } as unknown as OrgThread
}

describe('which messages a request takes when it branches out', () => {
  it('takes its own messages, his reaction to it and the request that follows it up, and nothing else', () => {
    expect(requestMessageIds(roses(), 'tm-b0000002')).toEqual({ ids: ['tm-b0000002', 'tm-b0000003', 'tm-b0000004'], first: false, asking: false })
    expect(requestMessageIds(roses(), 'tm-b0000005')).toEqual({ ids: ['tm-b0000005'], first: false, asking: false })
  })

  it('marks the thread\'s first request: it is the thread itself', () => {
    expect(requestMessageIds(roses(), 'tm-b0000001').first).toBe(true)
    const file: ThreadsFile = { version: 1, taskId: 'node', threads: [roses()] }
    expect(() => branchOutRequest(file, 'th-a1b2c3d4e5f6', 'tm-b0000001', 'human', at(0), { hang: true })).toThrow(ThreadError)
  })

  it('makes one sub-thread under the source holding the request with its numbers and replies; the source keeps the rest and stays open', () => {
    const file: ThreadsFile = { version: 1, taskId: 'node', threads: [roses()] }
    const r = branchOutRequest(file, 'th-a1b2c3d4e5f6', 'tm-b0000002', 'human', at(0), { hang: true, newId: 'th-c0c0c0c0c0c0' })
    expect(r.thread.id).toBe('th-c0c0c0c0c0c0')
    expect(r.thread.messages.map((m) => m.id)).toEqual(['tm-b0000002', 'tm-b0000003', 'tm-b0000004'])
    expect((r.thread.messages[0] as { replies?: unknown[] }).replies).toHaveLength(1)
    expect(r.thread.branchOf).toMatchObject({ id: 'th-a1b2c3d4e5f6', via: 'split', by: 'human', name: 'Rose bed' })
    expect(r.from.messages.map((m) => m.id)).toEqual(['tm-b0000001', 'tm-b0000005'])
    expect(r.from.closed).toBeUndefined()
  })

  it('keeps a request whose decision still waits on him where it is: the decision lives on the thread', () => {
    const t = roses()
    const ask = { name: 'D1', at: at(10), filedAt: at(10), kind: 'ask', text: 'Prune in March or April?', from: 'ask', options: ['March', 'April'] }
    ;(t.messages[4] as { replies?: unknown[] }).replies = [ask]
    expect(requestMessageIds(t, 'tm-b0000005').asking).toBe(true)
    const file: ThreadsFile = { version: 1, taskId: 'node', threads: [t] }
    expect(() => branchOutRequest(file, t.id, 'tm-b0000005', 'human', at(0), { hang: true })).toThrow(/still waits on his answer/)
    ;(t.messages[4] as { replies?: unknown[] }).replies = [{ ...ask, acted: { at: at(5), how: 'choice' } }]
    expect(requestMessageIds(t, 'tm-b0000005').asking).toBe(false)
  })

  it('with sub-threads off the request is only its own thread, under nothing', () => {
    const file: ThreadsFile = { version: 1, taskId: 'node', threads: [roses()] }
    expect(branchOutRequest(file, 'th-a1b2c3d4e5f6', 'tm-b0000005', 'human', at(0), { hang: false }).thread.branchOf).toBeUndefined()
  })
})

describe('a branch out from one reply', () => {
  it('is asked by BRANCH_OUT beside the card\'s name in the box\'s replies', () => {
    expect(asksBranchOut([BRANCH_OUT, 'A1'])).toBe(true)
    expect(asksBranchOut(['A1'])).toBe(false)
    expect(asksBranchOut(undefined)).toBe(false)
  })

  it('takes no reply\'s place in the box: a fold\'s 50 names and the mark pass whole; 51 names do not', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `A${i + 1}`)
    expect(boxOfWire({ threadRe: 'tm-b0000001', threadReplies: [BRANCH_OUT, ...fifty].join(',') })?.replies).toEqual([BRANCH_OUT, ...fifty])
    expect(boxOfWire({ threadRe: 'tm-b0000001', threadReplies: [...fifty, 'A51'].join(',') })?.replies).toBeUndefined()
  })

  it('started at the request its box names and the card\'s reply', () => {
    expect(branchFromOf(roses(), { re: 'tm-b0000002', reReplies: [BRANCH_OUT, 'B1'] })).toEqual({ req: 2, name: 'B1' })
    expect(branchFromOf(roses(), { re: 'tm-ffffffff', reReplies: [BRANCH_OUT, 'B1'] })).toBeNull()
    expect(branchFromOf(roses(), {})).toBeNull()
  })

  it('keeps where it started when read from disk, and drops a malformed one', () => {
    const base = { id: 'th-a1b2c3d4e5f6', name: 'Rose bed', by: 'human', at: at(0), via: 'split' }
    expect(normalizeBranchOf({ ...base, from: { req: 2, name: 'B1' } }, 'th-c0c0c0c0c0c0')?.from).toEqual({ req: 2, name: 'B1' })
    expect(normalizeBranchOf({ ...base, from: { req: 'two' } }, 'th-c0c0c0c0c0c0')?.from).toBeUndefined()
    expect(normalizeBranchOf({ ...base, from: { req: 2, name: 'not a name' } }, 'th-c0c0c0c0c0c0')?.from).toEqual({ req: 2 })
  })
})

describe('a sub-thread, by its stored parent (the one rule the server and the screen read)', () => {
  const parent = roses()
  it('is one under a live thread or a named parent, whoever placed it; not under a merged-away record, nor with no parent', () => {
    const viaWalnut = { id: 'th-c0c0c0c0c0c0', branchOf: { id: parent.id, via: 'walnut' } }
    expect(isSubThread([parent, viaWalnut], viaWalnut)).toBe(true)
    expect(isSubThread([parent], { branchOf: { id: 'tp-a1b2c3d4' } })).toBe(true)
    const gone = { id: 'th-d0d0d0d0d0d0', closed: { how: 'dropped' }, mergedInto: { id: parent.id } }
    expect(isSubThread([gone], { branchOf: { id: gone.id } })).toBe(false)
    expect(isSubThread([parent], {})).toBe(false)
  })
})
