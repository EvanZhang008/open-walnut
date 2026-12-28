/**
 * Only the chat agent files his messages; Walnut only proposes (once the experiment threads_agent_files,
 * everyone's since 2026-12-19; src/core/org/thread-agent-files.ts; 2026-12-16, the user saw the agent
 * file a message of his right and a Walnut step of its own put it on another thread). Each place Walnut
 * itself once moved his words:
 *   - the timing join (threads-model.ts fileMessage): a remark a minute after his last message;
 *   - the reaction join: "ok, thanks" with one, and with two, answers he has not reacted to (in his sight, by
 *     the node-wide receipt).
 * The source guard for the class: tests/core/org/thread-followup-joins-doors-guard.test.ts. Garden data.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, normalizeThreads, SAME_CONVERSATION_MS, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { hasHisMessage, reactionHomeClear } from '../../../src/core/org/thread-agent-files.js'

const TASK = 'garden-agent-files'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-16T09:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec), joinRecent: SAME_CONVERSATION_MS })
const find = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!

const COMPOST = 'which compost suits the balcony tomatoes?'
const TOMATO = 'also fix the tomato label'


describe('hasHisMessage', () => {
  it('a thread holding a message of his, or one his message opened', () => {
    const his = { messages: [{ id: 'tm-1', at: at(0), text: 'x', via: 'chat' as const }] }
    expect(hasHisMessage(his)).toBe(true)
    expect(hasHisMessage({ messages: [] })).toBe(false)
    expect(hasHisMessage({ messages: [], opened: { by: 'him' } as OrgThread['opened'] })).toBe(true)
  })
})

describe('no timing join: a remark a minute after his question', () => {
  /** His compost question, then, 60 s later, a remark on another subject that asks nothing. */
  const walk = () => {
    const q = chat(emptyThreads(TASK), COMPOST, 0)
    return { q, r: chat(q.file, TOMATO, 60) }
  }

  it('the remark gets its own thread, for the agent to place', () => {
    const { q, r } = walk()
    expect(r.created).toBe(true)
    expect(r.joined).toBeUndefined()
    expect(r.thread.id).not.toBe(q.thread.id)
    expect(r.thread.messages.map((m) => m.text)).toEqual([TOMATO])
    expect(find(r.file, q.thread.id).messages.map((m) => m.text)).toEqual([COMPOST])
  })

  it('his Follow up on a card still goes to that card', () => {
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

  it('two answers he has read neither of: "ok, thanks" is not joined to the newest; it is his own message for the agent', () => {
    const { f, compost, basil } = twoCards(true)
    expect(reactionHomeClear(f, at(15 * 60), find(f, basil), DAY)).toBe(false)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBeUndefined()
    expect(ok.created).toBe(true)
    expect(find(ok.file, basil).messages.map((m) => m.text)).not.toContain('ok, thanks')
    expect(find(ok.file, compost).messages.map((m) => m.text)).not.toContain('ok, thanks')
  })

  it('one unreacted answer: joined to it', () => {
    const { f, compost } = twoCards(false, false)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(compost)
  })

  it('he wrote a newer request on another card after an answer: a request acknowledges nothing, so both answers stand and his ok joins neither', () => {
    // Compost answered, then his basil question, then the basil answer.
    const { f, compost, basil } = twoCards(false)
    expect(find(f, compost).messages.some((m) => m.at > find(f, compost).replyAt!)).toBe(false)
    expect(reactionHomeClear(f, at(15 * 60), find(f, basil), DAY)).toBe(false)
    const ok = chat(f, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBeUndefined()
    expect([compost, basil]).not.toContain(ok.thread.id)
  })

  it('two answers but he reacted on one since: joined to the other', () => {
    const { f, compost, basil } = twoCards(true)
    // His word on the compost card since its answer: that answer is no longer unreacted.
    const read = fileMessage(f, { text: 'got it', via: 'follow-up', threadId: compost, at: at(13 * 60) }).file
    expect(reactionHomeClear(read, at(15 * 60), find(read, basil), DAY)).toBe(true)
    const ok = chat(read, 'ok, thanks', 15 * 60)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(basil)
  })

  it('only cards in his sight count: a working card\'s fresh summary, a snoozed or a closed answer never hold the join back', () => {
    // Review 2026-12-16, F2: a busy node's status line rewrites a working card's summary every turn.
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
