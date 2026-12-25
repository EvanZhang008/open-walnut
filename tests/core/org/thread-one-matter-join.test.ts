/**
 * One matter, one card, his own messages (experiment threads_one_matter, src/core/org/thread-one-matter.ts):
 * the note on his message (names the join as the call, as with the switch off), the join in the answering
 * reply (the kept card stays answered), and the join that is refused (a thread waiting on his decision).
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { joinRefusal, setOneMatter, waitsOnHisDecision } from '../../../src/core/org/thread-one-matter.js'
import { mergedState } from '../../../src/core/org/thread-question.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-11-30T12:00:00.000Z'
const SID = 'sess-garden'
const turn = { sid: SID, after: '2026-11-30T11:50:00.000Z', upTo: '2026-11-30T12:10:00.000Z' }
const msg = (id: string, at: string, text: string, answered = false) => ({ id, at, text, via: 'chat' as const, sid: SID, ...(answered ? { answer: { text: 'Done.', at } } : {}) })
const thread = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({ id, title: `Card ${id}`, state: 'answered', createdAt: AT, updatedAt: AT, messages: [], ...extra } as OrgThread)
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node-garden', threads })

afterEach(() => { setOneMatter(false); setThreadsKept(false); setReplyTag(false) })

describe('the note on his message', () => {
  const open = [{ id: 'th-bbbbbbbbbbbb', title: 'Pear pruning', state: 'answered' as const }, { id: 'th-cccccccccccc', title: 'Soil test', state: 'answered' as const }]
  const note: ThreadHintState = { threadId: 'th-aaaaaaaaaaaa', title: 'x', created: true, followUp: false, duplicate: false, open, closed: [], card: true, untitled: true }
  it('the same words with the switch on and off: the join is the call, never a line\'s merge=, and no "for now"', () => {
    setThreadsKept(true)
    const off = threadHintText(note)
    setOneMatter(true)
    const on = threadHintText(note)
    expect(on).toBe(off)
    expect(on).toContain('filed as new thread th-aaaaaaaaaaaa.')
    expect(on).toContain('Same subject as an open one: thread_update {"id":"th-aaaaaaaaaaaa","merge_into":"th-..."} instead.')
    expect(on).not.toContain('for now')
    expect(on).not.toContain('merge="th-..."')
  })
})

describe('the join in the reply that answers it', () => {
  it('his words of the merging turn join an answered card and leave it answered; earlier unanswered words still make it working', () => {
    const inTurn = { messages: [msg('tm-000000000001', '2026-11-30T12:05:00.000Z', 'No, I meant the old branches')], opener: undefined, createdAt: AT, state: 'new' as const }
    expect(mergedState(inTurn, { state: 'answered' }, turn)).toEqual({})
    expect(mergedState(inTurn, { state: 'pending' }, turn)).toEqual({ state: 'answered' })
    expect(mergedState(inTurn, { state: 'answered' })).toEqual({ state: 'working' })
    const earlier = { ...inTurn, messages: [msg('tm-000000000002', '2026-11-30T11:40:00.000Z', 'And the plum tree?')] }
    expect(mergedState(earlier, { state: 'answered' }, turn)).toEqual({ state: 'working' })
    // A turn whose start is not known (after a restart) proves nothing: as before.
    expect(mergedState(inTurn, { state: 'answered' }, { sid: SID, upTo: turn.upTo })).toEqual({ state: 'working' })
  })
  it('a thread waiting on his decision takes no join of his words while the switch is on', () => {
    expect(waitsOnHisDecision(thread('th-1', { state: 'needs' }))).toBe(true)
    expect(waitsOnHisDecision(thread('th-1', { options: [{ id: 'o1', label: 'Larch' }] as OrgThread['options'] }))).toBe(true)
    expect(waitsOnHisDecision(thread('th-1', { letter: { id: 'lt-1' } as OrgThread['letter'] }))).toBe(true)
    expect(waitsOnHisDecision(thread('th-1'))).toBe(false)
    const his = thread('th-aaaaaaaaaaaa', { state: 'working', messages: [msg('tm-000000000003', AT, 'Is a three metre ladder enough?')] })
    const ladder = thread('th-dddddddddddd', { state: 'needs', options: [{ id: 'o1', label: 'Borrow' }, { id: 'o2', label: 'Buy' }] as OrgThread['options'] })
    const f = file([his, ladder])
    // Off: as today.
    expect(() => mergeThreads(f, his.id, ladder.id, 'task:node-garden', AT)).not.toThrow()
    setOneMatter(true)
    expect(joinRefusal(his, ladder, 'task:node-garden', false)).toMatch(/waits on his decision.*leave them apart/)
    expect(() => mergeThreads(f, his.id, ladder.id, 'task:node-garden', AT)).toThrow(ThreadError)
    // His own words asking to combine them, him, and a node's own post move as before.
    expect(joinRefusal(his, ladder, 'task:node-garden', true)).toBeNull()
    expect(joinRefusal(his, ladder, 'human', false)).toBeNull()
    // A thread the node opened that holds a reply of his is his words too (review 2026-11-30).
    expect(joinRefusal({ ...his, opener: { text: 'Ladder note', at: AT, from: 'task' } as OrgThread['opener'] }, ladder, 'task:node-garden', false)).toMatch(/waits on his decision/)
    expect(joinRefusal({ ...his, messages: [], opener: { text: 'Ladder note', at: AT, from: 'task' } as OrgThread['opener'] }, ladder, 'task:node-garden', false)).toBeNull()
    // A node filing his free words onto it goes through (the user, 12-21: freedom first): thread_file has no refusal.
  })
})
