/**
 * The rules behind "a box his choice left unread keeps its card for him" (experiment
 * threads_choice_reads_box; review round 1 of 2026-12-09), pure:
 *   - a merge brings nothing onto the card he chose on (choice-card-at.ts onCardAtChoice, M2): what
 *     it moved after his choice, the kept card's own entries when his choice moved in, a summary a
 *     merge after it may have carried;
 *   - a choice not sent live reads the decision's box only when that box was written before he sent
 *     and nothing newer was asked since (choice-reads.ts decisionBoxSeen `sentAt`, m1);
 *   - every reader passes the shared answers its listing reads (m2);
 *   - `chose` counts only as `true`, and the normalizer keeps no other value (m3);
 *   - the stored marks say no first, and the card is drawn once per thread object in a read (m4).
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { choiceLeftUnread, inViewMemo, newViewMemo, setChoiceReadsRead, setReadsNothingRead, unreadReplyAbove, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { decisionBoxSeen } from '../../../src/core/org/choice-reads.js'
import { threadGroupWhy } from '../../../src/core/org/thread-groups.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'

const T0 = Date.parse('2026-11-10T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; updatedAt: string; needsAt?: string }

/** His choice on the decision, filed at minute 20 (`from`: the thread a merge brought it from). */
const choice = (from?: string): M => ({ id: 'tm-cr-chose', at: at(20), text: 'Bamboo canes', via: 'follow-up', chose: true, notLive: true, readsNothing: true, ...(from ? { mergedFrom: from } : {}) } as M)
/** His question with the node's answer, both before the choice and unread (`from`: the thread a merge brought it from). */
const asked = (id: string, from?: string): M => ({ id, at: at(3), text: 'How tall do they get?', via: 'chat', readsNothing: true, answer: { text: 'About six feet by August.', at: at(5), part: true }, ...(from ? { mergedFrom: from } : {}) } as M)
const thread = (over: Partial<T>): T => ({ id: 'th-0000cr000001', title: 'Tomato stakes', state: 'working', updatedAt: at(40), messages: [], ...over } as T)

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false) })

describe('a merge brings nothing onto the card he chose on (M2)', () => {
  it('his choice moved in with a merge: the kept card\'s own opening post was never on his card', () => {
    const t = thread({ opener: { text: 'The tomatoes lean.', at: at(0), from: 'node' }, messages: [choice('th-0000cr0000b0')], wasBy: { 'th-0000cr0000b0': { at: at(30) } } } as Partial<T>)
    expect(choiceLeftUnread(t)).toBe(false)
  })
  it('his choice moved in with its own card\'s answer: that answer was on his card', () => {
    const t = thread({ opener: { text: 'The tomatoes lean.', at: at(0), from: 'node' }, entriesRead: { opener: at(0) }, messages: [asked('tm-cr-a1', 'th-0000cr0000b0'), choice('th-0000cr0000b0')], wasBy: { 'th-0000cr0000b0': { at: at(30) } } } as Partial<T>)
    expect(choiceLeftUnread(t)).toBe(true)
  })
  it('a thread merged in after his choice: its older answer was never on his card', () => {
    const t = thread({ messages: [asked('tm-cr-a1', 'th-0000cr0000a0'), choice()], wasBy: { 'th-0000cr0000a0': { at: at(30) } } } as Partial<T>)
    expect(choiceLeftUnread(t)).toBe(false)
  })
  it('a thread merged in before his choice: its answer was on his card', () => {
    const t = thread({ messages: [asked('tm-cr-a1', 'th-0000cr0000a0'), choice()], wasBy: { 'th-0000cr0000a0': { at: at(10) } } } as Partial<T>)
    expect(choiceLeftUnread(t)).toBe(true)
  })
  it('a merge with no record of when (older than the record, so than every choice mark): on his card', () => {
    const t = thread({ messages: [asked('tm-cr-a1', 'th-0000cr0000a0'), choice()] })
    expect(choiceLeftUnread(t)).toBe(true)
  })
  it('the summary: on his card with no merge after his choice; not known to be with one', () => {
    const t = thread({ reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5), messages: [choice()] })
    expect(choiceLeftUnread(t)).toBe(true)
    expect(choiceLeftUnread({ ...t, wasBy: { 'th-0000cr0000a0': { at: at(30) } } })).toBe(false)
  })
})

describe('a choice not sent live reads the decision he saw (m1)', () => {
  const card = (needs: number) => thread({ state: 'needs', needsAt: at(needs), reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5), messages: [] })
  it('its box written before he sent, nothing asked since: that box', () => {
    expect(decisionBoxSeen(card(4), new Set(), at(20))).toEqual({ id: 'description', at: at(5) })
  })
  it('its box written after he sent: nothing', () => {
    expect(decisionBoxSeen(card(4), new Set(), at(4.5))).toBeNull()
  })
  it('the card asked something newer since he sent: nothing', () => {
    const t = { ...card(4), needsAt: at(25), replyAt: at(26) }
    expect(decisionBoxSeen(t, new Set(), at(20))).toBeNull()
  })
})

describe('every reader passes the shared answers its listing reads (m2)', () => {
  // The only entry older than his choice is one reply shared with another thread: never his to read here.
  // Filed from a letter row, so it is no unread reply to his words (unreadReplyOf) that would list it anyway.
  const t = thread({ messages: [{ ...asked('tm-cr-s1'), via: 'letter' } as M, choice()] })
  const shared = new Set(['tm-cr-s1'])
  it('the group asks the rule with the node\'s shared set', () => {
    expect(choiceLeftUnread(t)).toBe(true)
    expect(choiceLeftUnread(t, shared)).toBe(false)
    expect(threadGroupWhy(t, true, Date.now(), undefined, undefined, shared).why).not.toBe('chose_unread')
  })
  it('the listing above a task passes its set on', () => {
    expect(unreadReplyAbove(t, Date.now(), shared)).toBe(false)
  })
})

describe('`chose` is only `true` (m3)', () => {
  it('the normalizer drops any other value, and the rule asks `=== true`', () => {
    const raw = { version: 1, taskId: 'node-cr', threads: [thread({ messages: [asked('tm-cr-a1'), { ...choice(), chose: 'yes' } as unknown as M] })] }
    const file = normalizeThreads(raw, 'node-cr')
    const m = file.threads[0]!.messages.find((x) => x.id === 'tm-cr-chose')!
    expect('chose' in m).toBe(false)
    expect(choiceLeftUnread(thread({ messages: [asked('tm-cr-a1'), { ...choice(), chose: 1 } as unknown as M] }))).toBe(false)
    const kept = normalizeThreads({ ...raw, threads: [thread({ messages: [asked('tm-cr-a1'), choice()] })] }, 'node-cr')
    expect(kept.threads[0]!.messages.find((x) => x.id === 'tm-cr-chose')!.chose).toBe(true)
  })
})

describe('the cost (m4)', () => {
  it('the stored marks say no first: no card is drawn', () => {
    const read = thread({ opener: { text: 'The tomatoes lean.', at: at(0), from: 'node' }, entriesRead: { opener: at(0) }, messages: [{ ...asked('tm-cr-a1'), readAt: at(6) }, choice()] } as Partial<T>)
    const vm = newViewMemo()
    expect(inViewMemo(vm, () => choiceLeftUnread(read))).toBe(false)
    expect(vm.chose.get(read)).toBeUndefined()
  })
  it('in a read, the card is drawn once per thread object: a second ask answers from the first', () => {
    const t = thread({ messages: [asked('tm-cr-a1'), choice()] })
    const vm = newViewMemo()
    expect(inViewMemo(vm, () => choiceLeftUnread(t))).toBe(true)
    // The same object, changed in place behind the read's back (a known mark the card's view reads and
    // the stored-marks check does not): the read keeps its one answer.
    ;(t as { known?: unknown }).known = { through: 'tm-cr-chose', at: at(21), by: 'human' }
    expect(inViewMemo(vm, () => [choiceLeftUnread(t), choiceLeftUnread(t), unreadReplyAbove(t)])).toEqual([true, true, true])
    // Outside a read nothing is kept: it is worked out anew.
    expect(choiceLeftUnread(t)).toBe(false)
  })
})
