/**
 * Compact, what keeps a record standing (experiment threads_compact, src/core/org/thread-compact.ts),
 * after review round 1:
 *
 *   R2  a part is told by its words too. One test per write path of an answer that changes its words
 *       (thread-answer-write.ts fileAnswer and replacesAnswer; threads-model.ts updateThread for the
 *       node's own summary), each saying whether the time moves. Two paths keep the time (the same
 *       turn end heard again with fuller words; the answered check's replacement of the same time),
 *       so a record keeps a mark of each part's words (`h`) and stands only on the words it was
 *       written from;
 *   8   a compact he undid is kept on the thread as a memory (`undone`), never drawn. After review
 *       round 2 (C4, C5): a run that is not his own ask for the thread counts only the replies
 *       outside the ones he undid (compactPlanOf), a record it writes keeps them beside it (`apart`),
 *       and the memory goes once none of them is unread (compactWithoutSpentUndo).
 * Invented garden data (thread-compact-shapes.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model'
import { fileAnswer } from '../../../src/core/org/thread-answer-write'
import {
  COMPACT_ASKED_MIN, compactDrawn, compactHolds, compactParts, compactPlanOf, compactRecordOf, compactRefusal, compactWithoutSpentUndo,
  liveParts, normalizeCompact, partMark, partRef, partsToCompact, sameParts, undoneAmong, undoneRecord, undoneRefs,
} from '../../../src/core/org/thread-compact'
import { NONE, NOW, SAID, at, heater, marked, record, ref, switchesOff, switchesOn, view } from './thread-compact-shapes'

beforeAll(switchesOn)
afterAll(switchesOff)

/** A caller that asks for at least three (`min` is the caller's own; he and a session ask from COMPACT_ASKED_MIN). */
const FROM_THREE = 3

describe('R2: an answer whose words change, path by path (thread-answer-write.ts), and what the record does', () => {
  const refs = [marked(0), marked(1), marked(2)]
  const NEW_WORDS = 'Fixed for good: a second breaker is in, and the log moved to /garden/logs/breaker.txt.'
  /** The heater thread with a record a run wrote (parts with their marks), and its newest message replaced by `m`. */
  const withNewest = (m: ThreadMessage) => { const t = heater(3, { compact: record(refs) }); t.messages[2] = m; return t }
  const was = () => heater(3).messages[2]!

  it('a record whose parts carry their marks holds on the words it was written from', () => {
    const t = heater(3, { compact: record(refs) })
    expect(liveParts(view(t), NONE, NOW)).toEqual(refs)
    // What a reader gets to acknowledge is each part as its Acknowledge sends it: no mark.
    expect(compactDrawn(view(t), NONE, NOW, true)!.parts).toEqual([ref(0), ref(1), ref(2)])
  })

  it('path 1, the same turn end heard again with fuller words (`again`): the words change and `at` stays; the record no longer holds', () => {
    const m = fileAnswer(was(), { text: NEW_WORDS, at: was().answer!.at, part: true }, { again: was().answer!.at })
    // This is the path that keeps the time: a part of the same end takes the place of that end's earlier part.
    expect(m.answer).toMatchObject({ text: NEW_WORDS, at: ref(2).at })
    const t = withNewest(m)
    expect(compactParts(view(t), NONE, NOW).at(-1)).toMatchObject({ ...ref(2), text: NEW_WORDS })
    expect(liveParts(view(t), NONE, NOW)).toEqual([marked(0), marked(1)])
    expect(compactDrawn(view(t), NONE, NOW, true)).toBeNull()
    // Told by `{ id, at }` alone (a record written before the mark was kept) it would still stand for the old words.
    const unmarked = { ...t, compact: record([ref(0), ref(1), ref(2)]) } as OrgThread
    expect(compactDrawn(view(unmarked), NONE, NOW, true)).not.toBeNull()
  })

  it('path 2, the answered check replaces a reply with one of the same time (`replace`): the words change and `at` stays; not drawn', () => {
    const whole = { ...was(), answer: { text: SAID[2]!, at: ref(2).at } }
    const m = fileAnswer(whole, { text: NEW_WORDS, at: ref(2).at, judged: true }, { replace: true })
    expect(m.answer).toMatchObject({ text: NEW_WORDS, at: ref(2).at })
    expect(compactDrawn(view(withNewest(m)), NONE, NOW, true)).toBeNull()
  })

  it('path 3, a turn\'s part goes over the whole reply the chat read filed first: the words change; with the same time, not drawn', () => {
    const whole = { ...was(), answer: { text: `${SAID[2]!} And more about other threads.`, at: ref(2).at, msgId: 'msg-1' } }
    const t0 = heater(3, { compact: record([marked(0), marked(1), { ...ref(2), h: partMark(whole.answer.text) }]) })
    t0.messages[2] = whole
    expect(compactDrawn(view(t0), NONE, NOW, true)).not.toBeNull()
    const m = fileAnswer(whole, { text: SAID[2]!, at: ref(2).at, part: true }, { own: { ids: ['msg-1'], texts: [whole.answer.text] } })
    expect(m.answer).toMatchObject({ text: SAID[2]!, at: ref(2).at, part: true })
    t0.messages[2] = m
    expect(compactDrawn(view(t0), NONE, NOW, true)).toBeNull()
  })

  it('path 4, a later turn\'s result fills holding words: a new time, so the part of the old time is gone either way', () => {
    const held = { ...was(), answer: { text: 'Still looking into the breaker.', at: ref(2).at, part: true, interim: true } } as ThreadMessage
    const m = fileAnswer(held, { text: NEW_WORDS, at: at('10:00'), part: true }, { fillsHeld: true })
    expect(m.answer).toMatchObject({ text: NEW_WORDS, at: at('10:00') })
    expect(compactDrawn(view(withNewest(m)), NONE, NOW, true)).toBeNull()
  })

  it('the same words filed again change nothing: the record holds', () => {
    const kept = was()
    const m = fileAnswer(kept, { text: SAID[2]!, at: ref(2).at, part: true }, { again: ref(2).at })
    expect(m).toBe(kept)
    expect(m.answer).toMatchObject({ text: SAID[2]!, at: ref(2).at })
    expect(compactDrawn(view(withNewest(m)), NONE, NOW, true)).not.toBeNull()
  })

  it('path 5, the node writes its summary anew (updateThread `reply`): its time moves, so its part of the old time is gone', () => {
    const base = heater(2, { reply: 'The greenhouse is checked every evening this week.', replyAt: at('07:30'), replyIs: 'reply' })
    const parts = compactParts(view(base), NONE, NOW)
    const t = { ...base, compact: record(parts.map(partRef)) } as OrgThread
    expect(compactDrawn(view(t), NONE, NOW, true)).not.toBeNull()
    const file: ThreadsFile = { version: 1, taskId: 'lead', threads: [t] }
    const next = updateThread(file, t.id, { reply: 'The greenhouse is checked every morning now.', reply_is: 'reply' }, 'agent', at('11:00')).thread
    expect(next.replyAt).toBe(at('11:00'))
    expect(compactDrawn(view(next), NONE, NOW, true)).toBeNull()
    // The same summary sent again keeps its time and its words: the record holds.
    const same = updateThread(file, t.id, { reply: 'The greenhouse is checked every evening this week.', reply_is: 'reply' }, 'agent', at('11:00')).thread
    expect(same.replyAt).toBe(at('07:30'))
    expect(compactDrawn(view(same), NONE, NOW, true)).not.toBeNull()
  })

  it('sameParts tells written-anew words apart when both sides carry the mark, and not when one side has none', () => {
    const anew = { ...ref(2), h: partMark(NEW_WORDS) }
    expect(sameParts(refs, [marked(0), marked(1), anew])).toBe(false)
    expect(sameParts(refs, [marked(0), marked(1), marked(2)])).toBe(true)
    expect(sameParts([ref(0), ref(1), ref(2)], [marked(0), marked(1), anew])).toBe(true)
  })
})

describe('rule 8: a compact he undid is a memory on the thread, never a record', () => {
  const refs = [marked(0), marked(1), marked(2)]
  const undone = () => undoneRecord(record(refs, { auto: true, model: true }), at('09:30'), 'human')

  it('what Undo leaves: the parts, when and by whom; no words, no auto, no model', () => {
    expect(undone()).toEqual({ text: '', parts: refs, at: at('09:30'), by: 'human', undone: true })
  })

  it('it is never drawn and never holds; the replies count plainly, so he may ask again', () => {
    const t = heater(3, { compact: undone() })
    expect(compactDrawn(view(t), NONE, NOW, true)).toBeNull()
    expect(compactHolds(view(t), NONE, NOW)).toBe(false)
    expect(compactRecordOf(t.compact)).toBeNull()
    expect(compactRecordOf(record(refs))).toEqual(record(refs))
    expect(compactRecordOf(undefined)).toBeNull()
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_ASKED_MIN)).toBeNull()
    // The rule itself lets Walnut through; a run asks compactPlanOf.
    expect(compactRefusal(view(t), NONE, NOW, FROM_THREE)).toBeNull()
  })

  it('the replies he undid: an undone record\'s parts, a standing record\'s `apart`; among the unread ones by id, time and words', () => {
    const three = partsToCompact(view(heater(3)), NONE, NOW)
    expect(undoneRefs(undone())).toEqual(refs)
    expect(undoneRefs(record(refs))).toEqual([])
    expect(undoneRefs({ ...record([marked(1), marked(2)]), apart: [marked(0)] })).toEqual([marked(0)])
    expect(undoneRefs(undefined)).toEqual([])
    expect(undoneAmong(three, undone())).toEqual(refs)
    expect(undoneAmong(three.slice(1), undone())).toEqual(refs.slice(1))
    // One of them written anew is a new reply: no longer among the ones he undid.
    expect(undoneAmong([...three.slice(0, 2), { ...three[2]!, text: 'Other words.' }], undone())).toEqual(refs.slice(0, 2))
    expect(undoneAmong(three, record(refs))).toEqual([])
    expect(undoneAmong(three, undefined)).toEqual([])
  })

  it.each([
    ['a caller from three', FROM_THREE],
    ['a run of the whole node he or a session asked for', COMPACT_ASKED_MIN],
  ])('the plan of %s: only the replies outside the ones he undid count, and only they are named', (_who, min) => {
    const plan = (n: number, compact = undone()) => compactPlanOf(partsToCompact(view(heater(n)), NONE, NOW), { compact }, min, false)
    // The same replies, or fewer of them: nothing to combine, and the reason is his Undo.
    expect(plan(3)).toEqual({ why: 'undone', parts: [], apart: [] })
    expect(compactPlanOf(partsToCompact(view(heater(3)), NONE, NOW).slice(1), { compact: undone() }, min, false).why).toBe(min === FROM_THREE ? 'few' : 'undone')
    // One reply since: one reply outside is never enough.
    expect(plan(4)).toEqual({ why: 'undone', parts: [], apart: [] })
    // Two since: enough when he asked, not yet from three.
    const five = plan(5)
    if (min === FROM_THREE) expect(five).toEqual({ why: 'undone', parts: [], apart: [] })
    else expect(five).toMatchObject({ why: null, apart: refs })
    // Three since: enough for both. The record names only them; the undone ones are kept apart.
    const six = plan(6)
    expect(six.why).toBeNull()
    expect(six.parts.map(partRef)).toEqual([marked(3), marked(4), marked(5)])
    expect(six.apart).toEqual(refs)
    // A record that stands over the new ones with the undone ones beside it: nothing more to do.
    const standing = { ...record([marked(3), marked(4), marked(5)]), apart: refs }
    expect(plan(6, standing)).toEqual({ why: 'compacted', parts: [], apart: [] })
    // A closed thread is closed, whatever he undid.
    expect(compactPlanOf([], { closed: {} as never, compact: undone() }, min, false).why).toBe('closed')
  })

  it('his own ask for the thread goes over the memory: every unread reply, nothing kept apart', () => {
    const plan = (n: number, compact = undone()) => compactPlanOf(partsToCompact(view(heater(n)), NONE, NOW), { compact }, COMPACT_ASKED_MIN, true)
    expect(plan(3)).toMatchObject({ why: null, apart: [] })
    expect(plan(3).parts.map(partRef)).toEqual(refs)
    expect(plan(6).parts).toHaveLength(6)
    // Over a standing record with undone replies beside it: all six as one.
    const standing = { ...record([marked(3), marked(4), marked(5)]), apart: refs }
    expect(plan(6, standing)).toMatchObject({ why: null, apart: [] })
    expect(plan(6, standing).parts).toHaveLength(6)
    // With no memory at all the two plans are the same.
    const parts = partsToCompact(view(heater(3)), NONE, NOW)
    expect(compactPlanOf(parts, {}, COMPACT_ASKED_MIN, false)).toEqual(compactPlanOf(parts, {}, COMPACT_ASKED_MIN, true))
  })

  it('Undo of a record that kept undone replies beside it: the memory holds both, the older ones first', () => {
    const standing = { ...record([marked(3), marked(4), marked(5)], { auto: true }), apart: refs }
    expect(undoneRecord(standing, at('09:45'), 'human')).toEqual({ text: '', parts: [...refs, marked(3), marked(4), marked(5)], at: at('09:45'), by: 'human', undone: true })
  })

  it('the memory is spent once none of the replies he undid is unread', () => {
    const three = partsToCompact(view(heater(3)), NONE, NOW)
    const t = { compact: undone() }
    expect(compactWithoutSpentUndo(t, three)).toBe(t.compact)
    expect(compactWithoutSpentUndo(t, three.slice(2))).toBe(t.compact)
    // None of them unread any more: the undone record goes whole.
    expect(compactWithoutSpentUndo(t, [])).toBeUndefined()
    expect(compactWithoutSpentUndo(t, partsToCompact(view(heater(6)), NONE, NOW).slice(3))).toBeUndefined()
    // A standing record loses only `apart`.
    const standing = { ...record([marked(3), marked(4), marked(5)]), apart: refs }
    const six = partsToCompact(view(heater(6)), NONE, NOW)
    expect(compactWithoutSpentUndo({ compact: standing }, six)).toBe(standing)
    expect(compactWithoutSpentUndo({ compact: standing }, six.slice(3))).toEqual(record([marked(3), marked(4), marked(5)]))
    // No memory: the same record. A card that holds its task's own ask: its replies cannot be told now, the memory stays.
    expect(compactWithoutSpentUndo({ compact: record(refs) }, [])).toEqual(record(refs))
    expect(compactWithoutSpentUndo({}, [])).toBeUndefined()
    expect(compactWithoutSpentUndo({ ...t, reportAsk: { at: at('09:00') } }, [])).toBe(t.compact)
    // A closed thread holds no unread reply: spent.
    expect(compactWithoutSpentUndo({ ...t, closed: {} as never }, [])).toBeUndefined()
  })

  it('read from disk it is kept as it is; with no part it is dropped', () => {
    expect(normalizeCompact(undone())).toEqual(undone())
    expect(normalizeCompact({ ...undone(), text: 'left over', auto: true, model: true })).toEqual(undone())
    expect(normalizeCompact({ ...undone(), parts: [refs[0]] })).toEqual({ ...undone(), parts: [refs[0]] })
    expect(normalizeCompact({ ...undone(), parts: [] })).toBeNull()
    // An undone record carries no `apart`: its parts are the memory.
    expect(normalizeCompact({ ...undone(), apart: [marked(0)] })).toEqual(undone())
  })

  it('a standing record keeps `apart` when read from disk: whole parts only, none when empty', () => {
    const standing = { ...record([marked(1), marked(2)]), apart: [marked(0)] }
    expect(normalizeCompact(standing)).toEqual(standing)
    expect(normalizeCompact({ ...standing, apart: [marked(0), { id: '', at: 'x' }, null, 7] })).toEqual(standing)
    expect(normalizeCompact({ ...standing, apart: [] })).toEqual(record([marked(1), marked(2)]))
    expect(normalizeCompact({ ...standing, apart: 'no' })).toEqual(record([marked(1), marked(2)]))
  })

  it('a version that does not know `undone` drops it on read: a record with no words was never kept', () => {
    // The rule the reader had before the field existed, and still has for a record that is not undone: no words, no record.
    const { undone: _u, ...asOlderReads } = undone()
    expect(normalizeCompact(asOlderReads)).toBeNull()
  })
})
