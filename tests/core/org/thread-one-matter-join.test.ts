/**
 * One matter, one card, his own messages (experiment threads_one_matter, src/core/org/thread-one-matter.ts):
 * the Threads rule the session reads (one generic rule and one example in place of "each question is
 * its own thread", in no more bytes than before), the note on his message (says the thread is his
 * message's for now and names the join, in no more bytes), the join in the answering reply (the kept
 * card stays answered), and the join that is refused (a thread waiting on his decision). Invented
 * garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { fileRefusal, joinRefusal, setOneMatter, waitsOnHisDecision } from '../../../src/core/org/thread-one-matter.js'
import { setEachQuestion, mergedState } from '../../../src/core/org/thread-question.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { ONE_MATTER_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { JOIN_ASKS } from '../../../src/core/org/thread-asks.js'
import { orgRoleLine, THREADS_RULE_VARIANTS } from '../../../src/core/sessions/session-context.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const AT = '2026-11-30T12:00:00.000Z'
const SID = 'sess-garden'
const turn = { sid: SID, after: '2026-11-30T11:50:00.000Z', upTo: '2026-11-30T12:10:00.000Z' }
const msg = (id: string, at: string, text: string, answered = false) => ({ id, at, text, via: 'chat' as const, sid: SID, ...(answered ? { answer: { text: 'Done.', at } } : {}) })
const thread = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({ id, title: `Card ${id}`, state: 'answered', createdAt: AT, updatedAt: AT, messages: [], ...extra } as OrgThread)
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node-garden', threads })

afterEach(() => { setOneMatter(false); setEachQuestion(false); setThreadsKept(false); setReplyTag(false) })

describe('the rule the session reads', () => {
  it('one generic rule takes the place of the each-question rule, in no more bytes where a card line keeps the threads', () => {
    for (const who of ['task', 'org'] as const) {
      const v = THREADS_RULE_VARIANTS[who] as Record<'same' | 'each' | 'one', Record<string, string>>
      const tags = Object.keys(v.one).filter((k) => k.startsWith('tag'))
      expect(tags.length).toBeGreaterThan(0)
      for (const k of tags) {
        expect(v.one[k]).toContain(ONE_MATTER_TAG_RULE)
        expect(v.one[k]).not.toContain('Each question he asks is its own thread')
        expect(bytes(v.one[k]), `${who}.${k}`).toBeLessThanOrEqual(bytes(v.each[k]))
      }
    }
    expect(ONE_MATTER_TAG_RULE).toMatch(/time decides nothing/)
    expect(ONE_MATTER_TAG_RULE).toMatch(/never join a thread waiting on his decision/)
    // 2026-12-11: its pruning example left the always-loaded rule; the Stop hold that fires on a reply that
    // judged nothing gives it (reply-card-stop.ts), and the rule keeps the three classes in his words.
    expect(ONE_MATTER_TAG_RULE).not.toMatch(/pruning/)
    expect(ONE_MATTER_TAG_RULE).toContain(JOIN_ASKS)
    // No words about rules no longer in force (its size: thread-one-tag-size.test.ts).
    for (const who of ['task', 'org'] as const) for (const [k, text] of Object.entries(THREADS_RULE_VARIANTS[who].one)) if (k.startsWith('tag')) expect(text, `${who}.${k}`).not.toMatch(/no longer apply/)
  })
  it('the prompt carries it only with the switch on', () => {
    setEachQuestion(true); setThreadsKept(true); setReplyTag(true)
    const task = { threads_on: true }
    expect(orgRoleLine(task)).toContain('Each question he asks is its own thread')
    expect(orgRoleLine(task)).not.toContain(ONE_MATTER_TAG_RULE)
    setOneMatter(true)
    expect(orgRoleLine(task)).toContain(ONE_MATTER_TAG_RULE)
    expect(orgRoleLine(task)).not.toContain('Each question he asks is its own thread')
  })
})

describe('the note on his message', () => {
  const open = [{ id: 'th-bbbbbbbbbbbb', title: 'Pear pruning', state: 'answered' as const }, { id: 'th-cccccccccccc', title: 'Soil test', state: 'answered' as const }]
  const note = (question: boolean): ThreadHintState => ({ threadId: 'th-aaaaaaaaaaaa', title: 'x', created: true, followUp: false, duplicate: false, open, closed: [], card: true, untitled: true, question })
  it('says the new thread is his message\'s for now and names the join, his question too, in no more bytes than today', () => {
    setThreadsKept(true)
    for (const question of [true, false]) {
      const today = threadHintText(note(question))
      setOneMatter(true)
      const one = threadHintText(note(question))
      setOneMatter(false)
      expect(one).toContain('filed as new thread th-aaaaaaaaaaaa for now.')
      expect(one).toContain('same subject as one: <walnut-card thread="th-aaaaaaaaaaaa" merge="th-..."/>')
      expect(bytes(one), `question=${question}`).toBeLessThanOrEqual(bytes(today))
    }
  })
  it('switch off: today\'s words', () => {
    setThreadsKept(true)
    expect(threadHintText(note(true))).not.toContain('for now')
    expect(threadHintText(note(true))).not.toContain('merge="th-..."')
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
    // A node filing his free words onto it: refused; his own Follow up and Walnut's filing: not.
    expect(fileRefusal(ladder, 'task:node-garden')).toMatch(/his chat words are not filed onto it/)
    expect(fileRefusal(ladder, 'human')).toBeNull()
    expect(fileRefusal(ladder, 'agent')).toBeNull()
    expect(fileRefusal(thread('th-eeeeeeeeeeee'), 'task:node-garden')).toBeNull()
  })
})
