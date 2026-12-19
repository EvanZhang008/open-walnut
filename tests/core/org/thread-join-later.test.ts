/**
 * A join that waited on his decision (experiment threads_join_later, src/core/org/thread-join-due.ts,
 * thread-join-later.ts): the refusal keeps the join on the moving thread, and the first write after
 * which the target no longer waits makes it, exactly as the reply's own join would have. Each way a
 * decision ends, enumerated from the source (thread-one-matter.ts waitsOnHisDecision reads state,
 * options, letter and choice):
 *   - his answer from the card (a button or his Follow up: fileMessage files it on the thread, which
 *     leaves needs for working and drops its options) -> joined while his card is out of his sight;
 *     an answered card of his he sees waits until the node answers the decision card, then joins;
 *   - the node settles it (updateThread state answered) -> joined;
 *   - a decision letter answered for him (settleLetterThread for_him: answered, letter done) -> joined;
 *     answered by him (kind his: the thread closes as acked) -> given up, the target closed;
 *   - a Board choice answered for him (settleChoiceThread for_him) -> joined;
 *   - superseded by a newer ask of its node (thread-supersede.ts: pending with a line naming where it
 *     is asked now) -> given up, set aside; taken off by another node (setAsideNamed, closed) -> given up.
 *   - the node takes its question back with no word of his (working) -> not set aside: joined, or,
 *     with an answered card of his he sees, once the node answers the decision card;
 * Each with his card as it is in real use: unanswered (working), and answered by the reply that asked
 * the join (the node gave his words their own line). Invented bakery data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { fileMessage, mergeThreads, normalizeThreads, threadIdNow, updateThread, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { joinLaterNow, joinRefusal, setJoinLater, setOneMatter, waitsOnHisDecision } from '../../../src/core/org/thread-one-matter.js'
import { joinLaterWords, normalizeJoinAfter, refusedJoinOf } from '../../../src/core/org/thread-join-later.js'
import { joinsDue, JOIN_LATER_MAX_MS, markJoinLater, mutateOrMark, type HeldRefusal } from '../../../src/core/org/thread-join-due.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { settleHeldTitles } from '../../../src/core/sessions/status-thread-title.js'
import { openLetterThread, settleLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { openChoiceThread, settleChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { setAsideNamed } from '../../../src/core/org/thread-supersede.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'
import { releaseThreadsReader } from '../../helpers/release-threads-reader.js'

const NODE = 'task:node-bakery' as const
const SID = 'sess-bakery'
const T0 = '2026-12-01T09:00:00.000Z'
const T1 = '2026-12-01T09:01:00.000Z'
const T2 = '2026-12-01T09:07:00.000Z'
const turn = { sid: SID, after: '2026-12-01T08:55:00.000Z', upTo: T1 }
const HIS = 'th-a1a1a1a1a1a1'
const DEC = 'th-d1d1d1d1d1d1'
const OTHER = 'th-c1c1c1c1c1c1'
const ASK = 'Rye or spelt for the Saturday loaf?'

const msg = (id: string, at: string, text: string) => ({ id, at, text, via: 'chat' as const, sid: SID })
/** His chat words, a thread of their own for now. */
const his = (extra: Partial<OrgThread> = {}): OrgThread => ({ id: HIS, title: 'Starter feeding', state: 'working', createdAt: T0, updatedAt: T0, messages: [msg('tm-a1a1a1a1a1a1', T0, 'Does the rye starter need feeding twice a day?')], ...extra } as OrgThread)
/** His chat words with the reply's answer under them and its summary: the card he sees. */
const answered = (extra: Partial<OrgThread> = {}): OrgThread => his({
  state: 'answered', reply: 'Once a day is enough for a rye starter.', replyAt: T1, reply_by: NODE, updatedAt: T1,
  messages: [{ ...msg('tm-a1a1a1a1a1a1', T0, 'Does the rye starter need feeding twice a day?'), answer: { text: 'Once a day is enough for a rye starter.', at: T1 } }], ...extra,
})
/** The node's decision card, waiting on him. */
const decision = (extra: Partial<OrgThread> = {}): OrgThread => ({
  id: DEC, title: 'Saturday loaf flour', titled: true, state: 'needs', ask: ASK, reply: 'Rye keeps longer; I recommend it.', replyAt: T0, reply_by: NODE,
  options: [{ id: 'o1', label: 'Rye', recommended: true }, { id: 'o2', label: 'Spelt' }], messages: [], createdAt: T0, updatedAt: T0, by: NODE, needsAt: T0,
  opener: { text: 'Which flour for the Saturday loaf?', at: T0, from: 'task', by: NODE }, ...extra,
} as OrgThread)
const file = (threads: OrgThread[]): ThreadsFile => normalizeThreads({ version: 1, taskId: 'node-bakery', threads }, 'node-bakery')
const find = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
const on = () => { setOneMatter(true); setJoinLater(true) }

/** The reply's join, refused inside a write: the file that write keeps. */
function refusedIn(f: ThreadsFile, into = DEC): ThreadsFile {
  const later: { refused: HeldRefusal | null } = { refused: null }
  const r = mutateOrMark(f, (cur) => ({ file: mergeThreads(cur, HIS, into, NODE, T1, { replyTurn: turn }).file, out: null }), later, T1)
  expect(later.refused?.words).toBe(joinLaterWords(HIS, into))
  return r.file
}
const answerFromCard = (f: ThreadsFile, at = T2) => fileMessage(f, { text: `Answer to "${ASK}": Rye`, via: 'follow-up', threadId: DEC, at }).file
const nodeAnswers = (f: ThreadsFile, at = T2) => updateThread(f, DEC, { state: 'answered', reply: 'Rye it is: ordered two sacks for Saturday.' }, NODE, at).file
const T3 = '2026-12-01T09:20:00.000Z'

afterEach(() => { setOneMatter(false); setJoinLater(false); setEachQuestion(false) })

describe('the refused join is kept on the moving thread', () => {
  it('the refusal carries its join; inside a write it is kept with its first time, writer and turn', () => {
    on()
    const f = file([his(), decision()])
    let thrown: unknown
    try { mergeThreads(f, HIS, DEC, NODE, T1, { replyTurn: turn }) } catch (err) { thrown = err }
    expect(thrown).toBeInstanceOf(ThreadError)
    expect(refusedJoinOf(thrown)).toEqual({ from: HIS, into: DEC, by: NODE, turn })
    const kept = refusedIn(f)
    expect(find(kept, HIS).joinAfter).toEqual({ into: DEC, at: expect.any(String), by: NODE, turn, asked: true })
    // Asked again: the first time stands.
    const first = find(kept, HIS).joinAfter!.at
    expect(find(markJoinLater(kept, { from: HIS, into: DEC, by: NODE }, '2026-12-01T10:00:00.000Z')!, HIS).joinAfter!.at).toBe(first)
    // Both threads stay as they were otherwise: the decision untouched, his thread its own.
    expect(find(kept, DEC)).toEqual(find(f, DEC))
    expect(kept.threads).toHaveLength(2)
    // A thread not here (made only in the refused write) keeps nothing.
    expect(markJoinLater(f, { from: 'th-000000000000', into: DEC, by: NODE }, T1)).toBeNull()
  })

  it('switch off: the words, the throw and the predicate are today\'s', () => {
    setOneMatter(true)
    expect(joinLaterNow()).toBe(false)
    const f = file([his(), decision()])
    expect(joinRefusal(his(), decision(), NODE, false)).toMatch(/do not join it: leave them apart/)
    const later: { refused: HeldRefusal | null } = { refused: null }
    expect(() => mutateOrMark(f, (cur) => ({ file: mergeThreads(cur, HIS, DEC, NODE, T1).file, out: null }), later)).toThrow(/leave them apart/)
    expect(later.refused).toBeNull()
    // A letter that ended still counts as waiting, as before.
    expect(waitsOnHisDecision({ state: 'answered', letter: { id: 'lt-1', task: 'x', options: [], done: true } })).toBe(true)
    setJoinLater(true)
    expect(waitsOnHisDecision({ state: 'answered', letter: { id: 'lt-1', task: 'x', options: [], done: true } })).toBe(false)
    expect(waitsOnHisDecision({ state: 'needs', letter: { id: 'lt-1', task: 'x', options: [] } })).toBe(true)
  })

  it('the mark reads back whole, a broken one is dropped, a broken turn alone goes', () => {
    expect(normalizeJoinAfter({ into: DEC, at: T1, by: NODE, turn })).toEqual({ into: DEC, at: T1, by: NODE, turn })
    expect(normalizeJoinAfter({ into: DEC, at: T1, by: NODE, turn: { sid: SID } })).toEqual({ into: DEC, at: T1, by: NODE })
    expect(normalizeJoinAfter({ into: DEC, at: 'soon', by: NODE })).toBeUndefined()
    expect(file([his({ joinAfter: { into: 7 } as unknown as OrgThread['joinAfter'] }), decision()]).threads[0]!.joinAfter).toBeUndefined()
  })
})

describe('the join is made when the decision ends, by each way it ends', () => {
  type Outcome = 'joined' | 'waits' | 'target_set_aside'
  const ended: Array<[string, (f: ThreadsFile) => ThreadsFile, Outcome, Outcome]> = [
    // [way, the write that ends it, outcome with his card unanswered, outcome with his card answered]
    ['his answer from the card (a button or his Follow up)', (f) => answerFromCard(f), 'joined', 'waits'],
    ['the node settles it', (f) => nodeAnswers(f), 'joined', 'joined'],
    // No word of his, and not set aside: the node took its question back and works on. His answered card joins it too: the
    // merge carries its summary onto the working card (every merge but his own carries), so the card stays in his sight.
    ['the node takes its question back and works on (working, no word of his)', (f) => updateThread(f, DEC, { state: 'working' }, NODE, T2).file, 'joined', 'joined'],
    ['superseded by a newer ask of its node (pending, with the line naming where it is asked now)', (f) => updateThread(f, DEC, { state: 'pending', reply: `Asked now in ${OTHER}.` }, NODE, T2).file, 'target_set_aside', 'target_set_aside'],
  ]
  for (const [name, end, plain, seen] of ended) {
    for (const [card, mover, outcome] of [['unanswered', his, plain], ['answered', answered, seen]] as const) {
      it(`${name}, his card ${card}: ${outcome}`, () => {
        on()
        const kept = end(refusedIn(file([mover(), decision()])))
        expect(waitsOnHisDecision(find(kept, DEC))).toBe(false)
        const due = joinsDue(kept, T2)!
        if (outcome === 'joined') {
          expect(due.made).toEqual([{ from: HIS, into: DEC, waitedMs: expect.any(Number) }])
          expect(find(due.file, DEC).messages.map((m) => m.text)).toContain('Does the rye starter need feeding twice a day?')
          expect(threadIdNow(due.file, HIS)).toBe(DEC)
          // A card he saw is still in his sight, merged.
          if (card === 'answered') expect(shownToHim(find(due.file, DEC), undefined, Date.parse(T2))).toBe(true)
        } else if (outcome === 'waits') {
          // His card stays in sight and keeps the mark; the node's answer on the decision card makes the join.
          expect(due).toEqual({ file: kept, made: [], dropped: [] })
          expect(shownToHim(find(kept, HIS), undefined, Date.parse(T2))).toBe(true)
          const after = joinsDue(nodeAnswers(kept, T3), T3)!
          expect(after.made).toEqual([{ from: HIS, into: DEC, waitedMs: expect.any(Number) }])
          expect(shownToHim(find(after.file, DEC), undefined, Date.parse(T3))).toBe(true)
        } else {
          expect(due.made).toEqual([])
          expect(due.dropped).toMatchObject([{ from: HIS, into: DEC, reason: outcome }])
          expect(find(due.file, HIS).joinAfter).toBeUndefined()
        }
      })
    }
  }

  it('a decision letter answered for him: joined; answered by him: its thread closes, so the join is given up', () => {
    on()
    const opened = openLetterThread(file([his()]), { letter: { id: 'lt-bakery-1', task: 'node-bakery', subject: ASK, options: [{ id: 'o1', label: 'Rye' }], createdAt: Date.parse(T0) }, by: NODE, at: T0 })
    const L = opened.thread.id
    const kept = refusedIn(opened.file, L)
    const forHim = settleLetterThread(kept, L, { kind: 'for_him', words: 'Answered for you by its lead: Rye' }, T2)!.file
    expect(joinsDue(forHim, T2)!.made.map((j) => j.into)).toEqual([L])
    const byHim = settleLetterThread(kept, L, { kind: 'his', words: 'You answered: Rye' }, T2)!.file
    const due = joinsDue(byHim, T2)!
    expect(due.made).toEqual([])
    expect(due.dropped).toMatchObject([{ from: HIS, into: L, reason: 'target_closed' }])
    expect(find(due.file, HIS).joinAfter).toBeUndefined()
  })

  it('a Board choice answered for him: joined', () => {
    on()
    const opened = openChoiceThread(file([his()]), { choice: { board: 'node-bakery', id: 'c-flour', title: ASK, options: [{ value: 'rye', label: 'Rye' }, { value: 'spelt', label: 'Spelt' }] }, by: NODE, at: T0 })
    const C = opened.thread.id
    const kept = refusedIn(opened.file, C)
    expect(joinsDue(kept, T1)!.made).toEqual([])
    const settled = settleChoiceThread(kept, C, { kind: 'for_him', words: 'Answered for you by its lead: Rye' }, T2)!.file
    expect(joinsDue(settled, T2)!.made.map((j) => j.into)).toEqual([C])
  })

  it('superseded and taken off by another node (setAsideNamed): nothing of his on it, so it closes and the join is given up', () => {
    on()
    const kept = refusedIn(file([his(), decision()]))
    const aside = setAsideNamed(kept, DEC, `Asked now in ${OTHER}.`, 'task:node-other', T2)
    expect(aside.out).toBe('closed')
    expect(joinsDue(aside.file, T2)!.dropped).toMatchObject([{ reason: 'target_closed' }])
  })

  it('the kept card reads exactly as the reply\'s own join made on the same threads', () => {
    on()
    const kept = answerFromCard(refusedIn(file([his(), decision()])))
    const deferred = joinsDue(kept, T2)!.file
    const { joinAfter: _j, ...plain } = find(kept, HIS)
    const direct = mergeThreads({ ...kept, threads: kept.threads.map((t) => (t.id === HIS ? plain as OrgThread : t)) }, HIS, DEC, NODE, T2, { replyTurn: turn }).file
    expect(deferred).toEqual(direct)
  })
})

describe('nothing moves while either side waits, and the join is given up when it no longer can be made', () => {
  it('the target still waits: nothing; the moving thread itself waits on his decision: nothing', () => {
    on()
    const kept = refusedIn(file([his(), decision()]))
    expect(joinsDue(kept, T2)).toEqual({ file: kept, made: [], dropped: [] })
    const ended = answerFromCard(kept)
    const moverAsks = { ...ended, threads: ended.threads.map((t) => (t.id === HIS ? { ...t, state: 'needs' as const } : t)) }
    expect(joinsDue(moverAsks, T2)).toEqual({ file: moverAsks, made: [], dropped: [] })
  })

  it('a target merged into another: the join follows it there', () => {
    on()
    const kept = refusedIn(file([his(), decision(), decision({ id: OTHER, title: 'Saturday bake', state: 'answered', options: undefined, ask: undefined })]))
    const moved = mergeThreads(answerFromCard(kept), DEC, OTHER, NODE, T2).file
    const due = joinsDue(moved, T2)!
    expect(due.made).toEqual([{ from: HIS, into: OTHER, waitedMs: expect.any(Number) }])
  })

  it('the target closed, or gone: given up and the threads stay apart', () => {
    on()
    const kept = refusedIn(file([his(), decision()]))
    const closed = { ...kept, threads: kept.threads.map((t) => (t.id === DEC ? { ...t, state: 'answered' as const, options: undefined, closed: { how: 'dropped' as const, at: T2, by: 'human' as const } } : t)) }
    expect(joinsDue(closed, T2)!.dropped).toMatchObject([{ from: HIS, into: DEC, reason: 'target_closed' }])
    const gone = { ...kept, threads: kept.threads.filter((t) => t.id !== DEC) }
    const due = joinsDue(gone, T2)!
    expect(due.dropped).toMatchObject([{ reason: 'target_gone' }])
    expect(find(due.file, HIS).joinAfter).toBeUndefined()
  })

  it('the node placed the moving thread apart since: given up; the thread check\'s own apart: still joined', () => {
    on()
    const kept = answerFromCard(refusedIn(file([his(), decision()])))
    const at = find(kept, HIS).joinAfter!.at
    const apart = (by: OrgThread['by']) => ({ ...kept, threads: kept.threads.map((t) => (t.id === HIS ? { ...t, apart: { reason: 'Feeding the starter, not the flour', at, by: by!, from: [DEC] } } : t)) })
    expect(joinsDue(apart(NODE), T2)!.dropped).toMatchObject([{ reason: 'apart' }])
    expect(joinsDue(apart('agent'), T2)!.made).toHaveLength(1)
  })

  it('the deferred join keeps his question its own: one still waiting for its answer is not merged', () => {
    on()
    setEachQuestion(true)
    // His question, asked in no turn the mark knows (an op's join after a restart), still unanswered.
    const q = his({ messages: [msg('tm-a1a1a1a1a1a1', T0, 'Does the rye starter need feeding twice a day?')] })
    const kept = answerFromCard(markJoinLater(file([q, decision()]), { from: HIS, into: DEC, by: NODE }, T1)!)
    const due = joinsDue(kept, T2)!
    expect(due.made).toEqual([])
    expect(due.dropped).toMatchObject([{ from: HIS, into: DEC, reason: 'refused', detail: expect.stringMatching(/his own question and still waits for its answer/) }])
    expect(find(due.file, HIS).closed).toBeUndefined()
  })

  it('the moving thread closed or joined another: given up', () => {
    on()
    const kept = refusedIn(file([his(), decision(), decision({ id: OTHER, title: 'Starter care', state: 'answered', options: undefined, ask: undefined })]))
    const closed = { ...kept, threads: kept.threads.map((t) => (t.id === HIS ? { ...t, closed: { how: 'dropped' as const, at: T2, by: 'human' as const } } : t)) }
    expect(joinsDue(answerFromCard(closed), T2)!.dropped).toMatchObject([{ from: HIS, reason: 'moving_closed' }])
    // Joined elsewhere: the merged record carries no mark, so nothing is left to make.
    const elsewhere = mergeThreads(kept, HIS, OTHER, NODE, T2).file
    expect(joinsDue(answerFromCard(elsewhere), T2)).toBeNull()
  })
})

describe('only a node\'s own join is kept, and only while it still reads the cards as they are', () => {
  it('Walnut\'s own merge (by agent) leaves no mark and keeps today\'s words; his own is never refused', () => {
    on()
    const f = file([his(), decision()])
    const later: { refused: HeldRefusal | null } = { refused: null }
    expect(() => mutateOrMark(f, (cur) => ({ file: mergeThreads(cur, HIS, DEC, 'agent', T1).file, out: null }), later, T1)).toThrow(/do not join it: leave them apart/)
    expect(later.refused).toBeNull()
    expect(markJoinLater(f, { from: HIS, into: DEC, by: 'agent' }, T1)).toBeNull()
    expect(markJoinLater(f, { from: HIS, into: DEC, by: 'human' }, T1)).toBeNull()
    expect(() => mergeThreads(f, HIS, DEC, 'human', T1)).not.toThrow()
  })

  it('a mark older than 72 hours is given up as stale', () => {
    on()
    const kept = nodeAnswers(refusedIn(file([his(), decision()])))
    const late = new Date(Date.parse(T1) + JOIN_LATER_MAX_MS + 60_000).toISOString()
    expect(joinsDue(kept, late)!.dropped).toMatchObject([{ from: HIS, reason: 'stale' }])
    const inTime = new Date(Date.parse(T1) + JOIN_LATER_MAX_MS - 60_000).toISOString()
    expect(joinsDue(kept, inTime)!.made).toHaveLength(1)
  })

  it('he followed up on his card himself since: given up; chat words filed there: still joined', () => {
    on()
    const kept = refusedIn(file([his(), decision()]))
    const followed = nodeAnswers(fileMessage(kept, { text: 'And what about the wheat starter?', via: 'follow-up', threadId: HIS, at: T2 }).file, T3)
    expect(joinsDue(followed, T3)!.dropped).toMatchObject([{ from: HIS, reason: 'his_follow_up' }])
    const filed = nodeAnswers(fileMessage(kept, { text: 'And what about the wheat starter?', via: 'chat', threadId: HIS, at: T2 }).file, T3)
    expect(joinsDue(filed, T3)!.made).toHaveLength(1)
  })

  // 2026-12-16: the side answer is no line of the chat's: it never merges a thread of his words, so it leaves no join to make later either.
  it('the status answer\'s merge line of his thread into his waiting decision is neither made nor kept for later', () => {
    on()
    const out = settleHeldTitles(file([answered(), decision()]), [], [{ id: HIS, into: DEC }], NODE, T1)
    expect(out.merged).toEqual([])
    expect(find(out.file, HIS).joinAfter).toBeUndefined()
    expect(find(out.file, HIS).mergedInto).toBeUndefined()
    setJoinLater(false)
    expect(find(settleHeldTitles(file([answered(), decision()]), [], [{ id: HIS, into: DEC }], NODE, T1).file, HIS).joinAfter).toBeUndefined()
  })
})

describe('an older build and the switch going off', () => {
  const reader = releaseThreadsReader('joinAfter')
  it.skipIf(!reader)('the last release reads a file holding the mark, keeps it as it was, and writes it back whole', async () => {
    on()
    const kept = refusedIn(file([his(), decision()]))
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const back = old.normalizeThreads(JSON.parse(JSON.stringify(kept)), 'node-bakery')
    expect(find(back, HIS).joinAfter).toEqual(find(kept, HIS).joinAfter)
    expect(normalizeThreads(JSON.parse(JSON.stringify(back)), 'node-bakery')).toEqual(kept)
  })
})

describe('the refusal says what happens and when', () => {
  // 2026-12-15 review: "joins them once that decision is made" promised the join at his answer; the
  // join waits until the kept card shows him something again (the node's answer there, joinsDue).
  it('names the decision, when the join is made, that nothing is lost, when it is given up, and not to ask again', () => {
    const words = joinLaterWords(HIS, DEC)
    expect(words).toContain(`after he answers on ${DEC}, at the first write after which ${DEC} shows him something again`)
    expect(words).toContain(`Nothing is lost meanwhile: his words stay in ${HIS}.`)
    expect(words).toContain(`${JOIN_LATER_MAX_MS / 3600_000} hours pass first, the join is given up`)
    // Each way joinsDue gives it up that a node can cause: closed or moved, the target set aside (pending, no new word), placed apart.
    expect(words).toContain(`If either thread is closed or moves away, ${DEC} is set pending with no new word on it, ${HIS} is placed apart or gets a new message of his`)
    expect(words).toContain('Do not ask the join again.')
    expect(words).not.toMatch(/once that decision is made/)
  })
})
