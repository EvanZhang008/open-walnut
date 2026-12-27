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
})
