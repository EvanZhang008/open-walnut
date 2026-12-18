/**
 * A line through a merged id (src/core/org/reply-card-named.ts namedLinesNow): never the target's
 * title; kept apart, nothing of it on the target, told to thread_split naming both ids; a merge line
 * and a line naming its own id are left as they are. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { namedLinesNow } from '../../../src/core/org/reply-card-named.js'
import { apartStays } from '../../../src/core/org/reply-card-apart.js'
import type { LineRefusal } from '../../../src/core/org/reply-card-told.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const FENCE = 'th-00000000fe1c', SHED = 'th-000000005bed'
const apartLine: CardTag = { thread: FENCE, named: SHED, state: 'working', title: 'Shed door paint', summary: 'Two thin coats.', apart: 'painting the shed is its own job' }

function run(cards: CardTag[]): { now: CardTag[]; told: LineRefusal[] } {
  const told: LineRefusal[] = []
  return { now: namedLinesNow(cards, (...rs) => told.push(...rs)), told }
}

describe('a line kept apart through a merged id', () => {
  it('writes nothing on the target, and the session is told to split it out, naming both ids', () => {
    const { now, told } = run([apartLine])
    expect(now).toEqual([])
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ kind: 'unread', thread: FENCE })
    expect(told[0]!.reason).toContain('thread_split')
    expect(told[0]!.reason).toContain(SHED)
    expect(told[0]!.reason).toContain(FENCE)
  })
  it('splits nothing of the target\'s own messages either (apartStays)', () => {
    expect(apartStays({ id: FENCE, title: 'Orchard fence', titled: true, state: 'answered', messages: [], createdAt: '', updatedAt: '' } as unknown as OrgThread, apartLine)).toBe('merged')
  })
  it('at the Stop check (no refuse) it is left out the same, told once at the turn\'s end', () => {
    expect(namedLinesNow([apartLine])).toEqual([])
  })
})

describe('every other line', () => {
  it('a line naming its own id, a merge line and one through a merged id with no title are kept as given', () => {
    const own: CardTag = { thread: FENCE, state: 'working', title: 'Fence posts', apart: 'posts are their own job' }
    const merge: CardTag = { thread: FENCE, named: SHED, merge: 'th-0000000c0175' }
    const plain: CardTag = { thread: FENCE, named: SHED, state: 'answered', summary: 'Two thin coats.' }
    const { now, told } = run([own, merge, plain])
    expect(now).toEqual([own, merge, plain])
    expect(told).toEqual([])
  })
  it('a title through a merged id is taken off and told; its state and summary stay', () => {
    const { now, told } = run([{ ...apartLine, apart: undefined }])
    expect(now).toEqual([{ thread: FENCE, named: SHED, state: 'working', summary: 'Two thin coats.', apart: undefined }])
    expect(told).toEqual([expect.objectContaining({ kind: 'unread', thread: FENCE })])
  })
})

describe('threads_explicit_open: a line through a merged id keeps the target\'s TL;DR', () => {
  // QA cw7 2026-12-18 (r2): a merged thread's latest= in the merging turn became the parent's TL;DR.
  const line: CardTag = { thread: FENCE, named: SHED, state: 'answered', latest: 'Shed door: two thin coats.' }
  afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })
  it('on: its state stays, its latest= is not written on the target, and the session is told where to write it', () => {
    setAgentFiles(true); setChatFirst(true); setExplicitOpen(true)
    const { now, told } = run([line])
    expect(now).toEqual([{ thread: FENCE, named: SHED, state: 'answered' }])
    expect(told).toHaveLength(1)
    expect(told[0]!.reason).toContain(`thread_update {"id":"${SHED}","tldr":"..."}`)
  })
  it('off: the line is kept as given', () => {
    expect(run([line])).toEqual({ now: [line], told: [] })
  })
})
