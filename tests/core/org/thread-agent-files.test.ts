/**
 * Only the chat agent files his messages; Walnut only proposes (experiment threads_agent_files,
 * src/core/org/thread-agent-files.ts; 2026-12-16, the user saw the agent file a message of his right
 * and a Walnut step of its own put it on another thread). Each place Walnut itself moved his words,
 * with the switch on and off (off is today's behaviour):
 *   - the timing join (threads-model.ts fileMessage): a remark a minute after his last message;
 *   - the reaction join: "ok, thanks" with one, and with two, answers he has not reacted to (in his sight, by
 *     the node-wide receipt);
 *   - the remembered join (thread-join-due.ts joinsDue): a mark from before `asked`, one the node or its lead
 *     asked outside a reply turn, and one with its turn;
 *   - Walnut's own placing under a parent (thread-layers-auto-rules.ts): a thread of his, and one of the node's.
 * The source guard for the class: tests/core/org/thread-followup-joins-doors-guard.test.ts. Garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, normalizeThreads, SAME_CONVERSATION_MS, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { agentFilesNow, holdsHisWords, reactionHomeClear, setAgentFilesForTest } from '../../../src/core/org/thread-agent-files.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'
import { setJoinLater, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { joinsDue, mutateOrMark, type HeldRefusal } from '../../../src/core/org/thread-join-due.js'
import { normalizeJoinAfter } from '../../../src/core/org/thread-join-later.js'
import { applyAutoPlans, mayAutoPlace, planFile, planGroups } from '../../../src/core/org/thread-layers-auto-rules.js'

const TASK = 'garden-agent-files'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-16T09:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec), joinRecent: SAME_CONVERSATION_MS })
const find = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!

const COMPOST = 'which compost suits the balcony tomatoes?'
const TOMATO = 'also fix the tomato label'

afterEach(() => { setAgentFilesForTest(false); setEachQuestion(false); setOneMatter(false); setJoinLater(false) })

describe('the switch', () => {
  it('is off until set, and every reader follows it', () => {
    expect(agentFilesNow()).toBe(false)
    const his = { messages: [{ id: 'tm-1', at: at(0), text: 'x', via: 'chat' as const }] }
    expect(holdsHisWords(his)).toBe(false)
    setAgentFilesForTest(true)
    expect(holdsHisWords(his)).toBe(true)
    expect(holdsHisWords({ messages: [] })).toBe(false)
    expect(holdsHisWords({ messages: [], opened: { by: 'him' } as OrgThread['opened'] })).toBe(true)
  })
})

describe('no timing join: a remark a minute after his question', () => {
  /** His compost question, then, 60 s later, a remark on another subject that asks nothing. */
  const walk = () => {
    setEachQuestion(true)
    const q = chat(emptyThreads(TASK), COMPOST, 0)
    return { q, r: chat(q.file, TOMATO, 60) }
  }

  it('on: the remark gets its own thread, marked for the agent to place', () => {
    setAgentFilesForTest(true)
    const { q, r } = walk()
    expect(r.created).toBe(true)
    expect(r.joined).toBeUndefined()
    expect(r.thread.id).not.toBe(q.thread.id)
    expect(r.thread.messages.map((m) => m.text)).toEqual([TOMATO])
    expect(find(r.file, q.thread.id).messages.map((m) => m.text)).toEqual([COMPOST])
  })

  it('off: it joins the thread of his last message (today)', () => {
    const { q, r } = walk()
    expect(r.created).toBe(false)
    expect(r.joined).toBe('recent')
    expect(r.thread.id).toBe(q.thread.id)
  })

  it('on: his Follow up on a card still goes to that card', () => {
    setAgentFilesForTest(true)
    const { q } = walk()
    const fu = fileMessage(q.file, { text: TOMATO, via: 'follow-up', threadId: q.thread.id, at: at(60) })
    expect(fu.thread.id).toBe(q.thread.id)
    expect(fu.created).toBe(false)
  })
})

describe('a bare reaction joins only the one answer he has not reacted to', () => {
  const BASIL = 'is the basil getting enough sun on the sill'
  const DAY = 24 * 3_600_000
  /**
   * His compost question at 0 and his basil question at 10 min, each on its own card. `late`: both answered
   * after his basil question (11 and 12 min), so he has read neither; else compost answered at 30 s, before
   * he typed the basil question. `basilAnswered`: false leaves the basil card waiting on the node.
   */
  const twoCards = (late: boolean, basilAnswered = true) => {
    let f = chat(emptyThreads(TASK), COMPOST, 0).file
    const compost = f.threads[0]!.id
    const answerCompost = (sec: number) => { f = updateThread(f, compost, { state: 'answered', reply: 'Use a peat-free mix with some grit.' }, NODE, at(sec)).file }
    if (!late) answerCompost(30)
    const two = chat(f, BASIL, 10 * 60)
    const basil = two.thread.id
    f = two.file
    if (late) answerCompost(11 * 60)
    if (basilAnswered) f = updateThread(f, basil, { state: 'answered', reply: 'Six hours is enough for basil.' }, NODE, at(12 * 60)).file
    return { f, compost, basil }
  }

  it('on, two answers he has read neither of: "ok, thanks" is not joined to the newest; it is his own message for the agent', () => {
    setAgentFilesForTest(true)
    const { f, compost, basil } = twoCards(true)
    expect(reactionHomeClear(f, at(15 * 60), find(f, basil), DAY)).toBe(false)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBeUndefined()
    expect(ok.created).toBe(true)
    expect(find(ok.file, basil).messages.map((m) => m.text)).not.toContain('ok, thanks')
    expect(find(ok.file, compost).messages.map((m) => m.text)).not.toContain('ok, thanks')
  })

  it('off, two unreacted answers: joined to the newest (today)', () => {
    const { f, basil } = twoCards(true)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(basil)
  })

  it('on, one unreacted answer: joined to it, as today', () => {
    setAgentFilesForTest(true)
    const { f, compost } = twoCards(false, false)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(compost)
  })

  it('on, he wrote a newer request on another card after an answer: that answer reads as read, node-wide (reactedSince)', () => {
    // Review 2026-12-16, F3: compost answered, then his basil question, then the basil answer; his "ok" is about basil.
    setAgentFilesForTest(true)
    const { f, compost, basil } = twoCards(false)
    expect(find(f, compost).messages.some((m) => m.at > find(f, compost).replyAt!)).toBe(false)
    expect(reactionHomeClear(f, at(15 * 60), find(f, basil), DAY)).toBe(true)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(basil)
  })

  it('on, two answers but he reacted on one since: joined to the other', () => {
    setAgentFilesForTest(true)
    const { f, compost, basil } = twoCards(true)
    // His word on the compost card since its answer: that answer is no longer unreacted.
    const read = fileMessage(f, { text: 'got it', via: 'follow-up', threadId: compost, at: at(13 * 60) }).file
    expect(reactionHomeClear(read, at(15 * 60), find(read, basil), DAY)).toBe(true)
    const ok = chat(read, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(basil)
  })

  it('on, only cards in his sight count: a working card\'s fresh summary, a snoozed or a closed answer never hold the join back', () => {
    // Review 2026-12-16, F2: a busy node's status line rewrites a working card's summary every turn.
    setAgentFilesForTest(true)
    const { f: base, compost, basil } = twoCards(true, false)
    const working = updateThread(base, basil, { state: 'working', reply: 'Checking how much light the sill gets.' }, NODE, at(13 * 60)).file
    expect(find(working, basil).replyAt).toBe(at(13 * 60))
    // compost holds the newest answer once the node's last word on it comes after the working line.
    const f = updateThread(working, compost, { reply: 'Use a peat-free mix with some grit, and water it well.' }, NODE, at(14 * 60)).file
    expect(reactionHomeClear(f, at(15 * 60), find(f, compost), DAY)).toBe(true)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.thread.id).toBe(compost)
    // Answered, but put aside until tomorrow, or closed: out of his sight, so his "ok" is not about it.
    const answered = twoCards(true)
    const snoozed: ThreadsFile = { ...answered.f, threads: answered.f.threads.map((t) => (t.id === answered.compost ? { ...t, snoozed: { until: at(DAY / 1000), at: at(13 * 60), by: 'human' } } : t)) }
    expect(reactionHomeClear(snoozed, at(15 * 60), find(snoozed, answered.basil), DAY)).toBe(true)
    const closed: ThreadsFile = { ...answered.f, threads: answered.f.threads.map((t) => (t.id === answered.compost ? { ...t, closed: { how: 'acked', at: at(13 * 60), by: 'human' } } : t)) }
    expect(reactionHomeClear(closed, at(15 * 60), find(closed, answered.basil), DAY)).toBe(true)
  })
})

describe('a remembered join the node did not ask is given up', () => {
  const HIS = 'th-a1a1a1a1a1a1'
  const DEC = 'th-d1d1d1d1d1d1'
  const T1 = at(60)
  const T2 = at(7 * 60)
  const turn = { sid: 'sess-garden', after: at(-300), upTo: T1 }
  const his: OrgThread = { id: HIS, title: 'Tomato label', state: 'working', createdAt: at(0), updatedAt: at(0), messages: [{ id: 'tm-a1a1a1a1a1a1', at: at(0), text: TOMATO, via: 'chat', sid: 'sess-garden' }] } as OrgThread
  const decision: OrgThread = {
    id: DEC, title: 'Label colour', titled: true, state: 'needs', ask: 'Green or white labels?', reply: 'Green reads better.', replyAt: at(0), reply_by: NODE,
    options: [{ id: 'o1', label: 'Green', recommended: true }, { id: 'o2', label: 'White' }], messages: [], createdAt: at(0), updatedAt: at(0), by: NODE, needsAt: at(0),
    opener: { text: 'Which colour for the labels?', at: at(0), from: 'task', by: NODE },
  } as OrgThread
  const LEAD = 'task:garden-lead' as const
  /**
   * A join of `by` (the node, or its lead's thread_update merge_into outside any reply turn), refused because
   * the decision waits on him, kept with or without its reply turn; `old`: the mark as a release before
   * `asked` wrote it. Then the node settles the decision.
   */
  const due = (withTurn: boolean, opts: { by?: typeof NODE | typeof LEAD; old?: boolean } = {}) => {
    setOneMatter(true)
    setJoinLater(true)
    const f = normalizeThreads({ version: 1, taskId: TASK, threads: [his, decision] }, TASK)
    const later: { refused: HeldRefusal | null } = { refused: null }
    let kept = mutateOrMark(f, (cur) => ({ file: mergeThreads(cur, HIS, DEC, opts.by ?? NODE, T1, withTurn ? { replyTurn: turn } : {}).file, out: null }), later, T1).file
    expect(find(kept, HIS).joinAfter?.turn).toEqual(withTurn ? turn : undefined)
    expect(find(kept, HIS).joinAfter?.asked).toBe(true)
    if (opts.old) kept = { ...kept, threads: kept.threads.map((t) => (t.id === HIS ? { ...t, joinAfter: { into: DEC, at: T1, by: opts.by ?? NODE } } : t)) }
    const settled = updateThread(kept, DEC, { state: 'answered', reply: 'Green it is.' }, NODE, T2).file
    return joinsDue(settled, T2)!
  }

  it('on, a mark from before this release (no turn, not asked): dropped with its reason, his thread stays its own', () => {
    setAgentFilesForTest(true)
    const d = due(false, { old: true })
    expect(d.made).toEqual([])
    expect(d.dropped).toEqual([expect.objectContaining({ from: HIS, into: DEC, reason: 'no_turn' })])
    expect(find(d.file, HIS).mergedInto).toBeUndefined()
    expect(find(d.file, HIS).joinAfter).toBeUndefined()
  })

  it('on, a join the node asked outside a reply turn, kept by this release: made (review 2026-12-16, F4)', () => {
    setAgentFilesForTest(true)
    expect(due(false).made).toEqual([expect.objectContaining({ from: HIS, into: DEC })])
  })

  it('on, a lead\'s thread_update merge_into outside a reply turn: made, as the refusal promised', () => {
    setAgentFilesForTest(true)
    expect(due(false, { by: LEAD }).made).toEqual([expect.objectContaining({ from: HIS, into: DEC })])
  })

  it('on, with its turn: made (today)', () => {
    setAgentFilesForTest(true)
    expect(due(true).made).toEqual([expect.objectContaining({ from: HIS, into: DEC })])
  })

  it('off, no turn, even an old mark: made (today)', () => {
    expect(due(false).made).toEqual([expect.objectContaining({ from: HIS, into: DEC })])
    expect(due(false, { old: true }).made).toEqual([expect.objectContaining({ from: HIS, into: DEC })])
  })

  it('the mark reads in both shapes: an older one with no `asked`, and one with it; anything else in it is no `asked`', () => {
    const mark = { into: DEC, at: T1, by: NODE }
    expect(normalizeJoinAfter(mark)).toEqual(mark)
    expect(normalizeJoinAfter({ ...mark, asked: true })).toEqual({ ...mark, asked: true })
    expect(normalizeJoinAfter({ ...mark, asked: 'yes' })).toEqual(mark)
    const disk = normalizeThreads({ version: 1, taskId: TASK, threads: [{ ...his, joinAfter: mark }, decision] }, TASK)
    expect(find(disk, HIS).joinAfter).toEqual(mark)
  })
})

describe('Walnut never places a thread of his under a parent on its own read', () => {
  const AT = at(0)
  let n = 0
  const id = () => `th-${(++n).toString(16).padStart(12, '0')}`
  const hisThread = (title: string): OrgThread => ({ id: id(), title, state: 'answered', createdAt: AT, updatedAt: AT, by: 'human', messages: [{ id: `tm-${id().slice(3)}`, at: AT, text: `${title}?`, via: 'chat' }], reply: `${title}: done.` })
  const nodeThread = (title: string): OrgThread => ({ id: id(), title, state: 'answered', createdAt: AT, updatedAt: AT, by: NODE, messages: [], opener: { text: title, at: AT, from: 'task', by: NODE }, reply: `${title}: done.` } as OrgThread)
  const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: TASK, threads })

  it('on: the file read places a new thread of his nowhere; a node-only thread still goes under the open one', () => {
    setAgentFilesForTest(true)
    const beds = hisThread('Plan the raised beds')
    const soil = hisThread('Soil for the beds')
    const order = nodeThread('Order the soil delivery')
    const f = file([beds, soil, order])
    expect(mayAutoPlace(f, soil)).toBe(false)
    expect(planFile(f, soil.id, beds.id)).toBeNull()
    const plan = planFile(f, order.id, beds.id)
    expect(plan).toMatchObject({ under: beds.id, threads: [order.id] })
    const placed = applyAutoPlans(f, [plan!], AT).file
    expect(find(placed, order.id).branchOf).toMatchObject({ id: beds.id, via: 'walnut' })
    // A plan made before the switch was read again is checked on the write too.
    const stale = { under: beds.id, threads: [soil.id], why: '' }
    expect(find(applyAutoPlans(f, [stale], AT).file, soil.id).branchOf).toBeUndefined()
  })

  it('on: the group read makes no named parent of his threads; the node\'s own still group', () => {
    setAgentFilesForTest(true)
    const a = hisThread('Prune the roses')
    const b = hisThread('Feed the roses')
    const c = nodeThread('Rose feed order')
    const d = nodeThread('Rose pruning tools')
    const f = file([a, b, c, d])
    expect(planGroups(f, [{ threads: [1, 2], root: null, name: 'Roses', why: '' }], [a.id, b.id, c.id, d.id])).toEqual([])
    expect(planGroups(f, [{ threads: [3, 4], root: null, name: 'Roses', why: '' }], [a.id, b.id, c.id, d.id])).toEqual([expect.objectContaining({ name: 'Roses', threads: [c.id, d.id] })])
  })

  it('off: a thread of his is placed as today', () => {
    const beds = hisThread('Plan the raised beds')
    const soil = hisThread('Soil for the beds')
    const f = file([beds, soil])
    expect(planFile(f, soil.id, beds.id)).toMatchObject({ under: beds.id, threads: [soil.id] })
  })
})
