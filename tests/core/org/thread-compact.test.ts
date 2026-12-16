/**
 * Compact, the pure rules (experiment threads_compact, src/core/org/thread-compact.ts), one test per
 * rule of the approved design:
 *
 *   1. combining is not seeing: no rule here changes the thread it reads;
 *   2. only replies he has not read are parts;
 *   3. the originals stay: taking the record off gives the thread back as it was;
 *   4. only the parts the record names: a later reply is outside it;
 *   5. a decision is never folded;
 *   6. by itself from 3, when he asks from 2 (and a record that holds counts as one);
 *   7. the model's words are checked (tests/core/org/thread-compact-facts.test.ts);
 *   8. a compact he undid is a memory on the thread (tests/core/org/thread-compact-words.test.ts).
 *
 * And: the record holds only while its newest part is still unread (review round 1, R1; the words
 * it was written from, R2, are in thread-compact-words.test.ts); the entries that take parts already
 * worked out say what the ones that take a thread say (N4); the record goes with its thread through
 * the model's own writes (read from disk, merge, move, split). Invented garden data
 * (thread-compact-shapes.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mergeThreads, moveThreadIn, moveThreadOut, normalizeThreads, relocateThreadOut, splitThreadMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model'
import {
  COMPACT_ASKED_MIN, COMPACT_AUTO_MIN, COMPACT_HOLD_MIN, COMPACT_ID, COMPACT_PARTS_MAX, COMPACT_REFUSALS, COMPACT_TEXT_MAX,
  compactDrawn, compactDrawnOf, compactHolds, compactParts, compactRefusal, compactRefusalOf, liveParts, livePartsOf, normalizeCompact,
  partMark, partRef, partsOfBoxes, partsToCompact, sameParts, undoneRecord, withoutCompact,
  type CompactPart,
} from '../../../src/core/org/thread-compact'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental'
import { ASKED, NONE, NOW, Q, SAID, at, frozen, heater, marked, record, ref, switchesOff, switchesOn, view } from './thread-compact-shapes'

beforeAll(switchesOn)
afterAll(switchesOff)

describe('what a part is', () => {
  it('rule 2: the replies he has not read, oldest first, each named as its Acknowledge sends it', () => {
    const parts = compactParts(view(heater(3)), NONE, NOW)
    expect(parts).toEqual([0, 1, 2].map((i) => ({ ...ref(i), text: SAID[i], kind: 'answer' })))
  })

  it('rule 2: a reply he read stays out; the others are still parts', () => {
    const t = heater(3)
    t.messages[0] = { ...t.messages[0]!, readAt: at('03:10') }
    expect(compactParts(view(t), NONE, NOW).map(({ id, at: when }) => ({ id, at: when }))).toEqual([ref(1), ref(2)])
  })

  it('the node\'s own news is a part too: its update, named "description" with the time it was written', () => {
    const t = heater(2, { reply: 'The greenhouse is checked every evening this week.', replyAt: at('07:30'), replyIs: 'reply' })
    const parts = compactParts(view(t), NONE, NOW)
    expect(parts.map((p) => p.id)).toEqual([Q[0], Q[1], 'description'])
    expect(parts[2]).toMatchObject({ id: 'description', at: at('07:30'), kind: 'update', text: 'The greenhouse is checked every evening this week.' })
  })

  it('rule 5: the reply that asks his decision is never a part; the other unread replies still are', () => {
    const asks = { reply: 'Shall I order a second breaker for the pump?', replyAt: at('07:30'), replyIs: 'reply' }
    // The same card, answered: its update is one more reply to read.
    expect(compactParts(view(heater(2, asks)), NONE, NOW).map((p) => p.id)).toEqual([Q[0], Q[1], 'description'])
    // Waiting on his decision: the question is the decision box, never folded.
    const needs = compactParts(view(heater(2, { ...asks, state: 'needs', needsAt: at('07:30') })), NONE, NOW)
    expect(needs.map((p) => p.id)).toEqual([Q[0], Q[1]])
    expect(needs.some((p) => p.text.includes('second breaker'))).toBe(false)
  })

  it('a part as a record names it carries the mark of its words; other words give another mark', () => {
    const parts = compactParts(view(heater(3)), NONE, NOW)
    expect(parts.map(partRef)).toEqual([marked(0), marked(1), marked(2)])
    expect(partMark(SAID[0]!)).toMatch(/^[0-9a-f]{8}$/)
    expect(partMark(SAID[0]!)).not.toBe(partMark(`${SAID[0]!} `))
  })

  it('rule 5: a card that holds its task\'s own ask is not combined at all', () => {
    expect(compactParts(view(heater(3, { reportAsk: { id: 'ask-1', at: at('07:00') } })), NONE, NOW)).toEqual([])
    expect(compactParts(view(heater(3, { heldAsk: { id: 'ask-1', ask: 'Order the breaker?', was: 'answered' } })), NONE, NOW)).toEqual([])
    expect(compactRefusal(view(heater(3, { reportAsk: { id: 'ask-1', at: at('07:00') } })), NONE, NOW, COMPACT_ASKED_MIN)).toBe('few')
  })

  it('a closed thread has none, and says why', () => {
    const closed = heater(3, { closed: { how: 'acked', at: at('09:00'), by: 'human' } })
    expect(compactParts(view(closed), NONE, NOW)).toEqual([])
    expect(compactRefusal(view(closed), NONE, NOW, COMPACT_ASKED_MIN)).toBe('closed')
  })

  it('a question with no answer yet is no part', () => {
    const t = heater(3)
    t.messages.push({ id: Q[3]!, at: at('09:00'), text: ASKED[3]!, via: 'chat', readsNothing: true } as never)
    expect(compactParts(view(t), NONE, NOW).map((p) => p.id)).toEqual([Q[0], Q[1], Q[2]])
  })

  it('rule 1: reading the parts changes nothing on the thread', () => {
    const t = frozen(heater(3, { compact: record([ref(0), ref(1), ref(2)]) }))
    const before = JSON.stringify(t)
    compactParts(view(t), NONE, NOW); liveParts(view(t), NONE, NOW); compactHolds(view(t), NONE, NOW)
    compactRefusal(view(t), NONE, NOW, COMPACT_ASKED_MIN); compactDrawn(view(t), NONE, NOW, true); partsToCompact(view(t), NONE, NOW)
    expect(JSON.stringify(t)).toBe(before)
  })
})

describe('rule 6: thresholds', () => {
  it('the constants: by itself from 3, when he asks from 2', () => {
    expect([COMPACT_AUTO_MIN, COMPACT_ASKED_MIN, COMPACT_HOLD_MIN, COMPACT_TEXT_MAX]).toEqual([3, 2, 2, 4000])
    expect(COMPACT_ID).toBe('threads_compact')
    expect([...COMPACT_REFUSALS]).toEqual(['closed', 'few', 'compacted'])
  })

  it.each([
    [1, 'few', 'few'],
    [2, null, 'few'],
    [3, null, null],
    [4, null, null],
  ] as const)('%i unread replies: asked %s, by itself %s', (n, asked, auto) => {
    expect(compactRefusal(view(heater(n)), NONE, NOW, COMPACT_ASKED_MIN)).toBe(asked)
    expect(compactRefusal(view(heater(n)), NONE, NOW, COMPACT_AUTO_MIN)).toBe(auto)
  })

  it('a record that covers every unread reply: nothing to do', () => {
    const t = heater(3, { compact: record([ref(0), ref(1), ref(2)]) })
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_ASKED_MIN)).toBe('compacted')
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_AUTO_MIN)).toBe('compacted')
  })

  it('a record that holds is one reply he sees: one new reply beside it combines when he asks, two when Walnut does', () => {
    const one = heater(4, { compact: record([ref(0), ref(1), ref(2)]) })
    expect(compactRefusal(view(one), NONE, NOW, COMPACT_ASKED_MIN)).toBeNull()
    expect(compactRefusal(view(one), NONE, NOW, COMPACT_AUTO_MIN)).toBe('few')
    const two = heater(5, { compact: record([ref(0), ref(1), ref(2)]) })
    expect(compactRefusal(view(two), NONE, NOW, COMPACT_AUTO_MIN)).toBeNull()
    // The new record would name every unread reply, the earlier parts among them.
    expect(partsToCompact(view(two), NONE, NOW).map((p) => p.id)).toEqual(Q.slice(0, 5))
  })

  it('a record that no longer holds counts for nothing: the replies are counted plainly', () => {
    const t = heater(3, { compact: record([ref(0), { id: 'tm-0000000c0aff', at: at('01:00') }]) })
    expect(compactHolds(view(t), NONE, NOW)).toBe(false)
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_AUTO_MIN)).toBeNull()
  })

  it('one record names at most what one Acknowledge can read', () => {
    expect(COMPACT_PARTS_MAX).toBe(50)
  })
})

describe('the record: only the parts it names, and only while they are unread', () => {
  const refs = [ref(0), ref(1), ref(2)]

  it('holds while its parts are unread replies, and is drawn only with the switch on', () => {
    const t = heater(3, { compact: record(refs) })
    expect(liveParts(view(t), NONE, NOW)).toEqual(refs)
    expect(compactHolds(view(t), NONE, NOW)).toBe(true)
    expect(compactDrawn(view(t), NONE, NOW, true)).toEqual({ record: t.compact, parts: refs })
    // Switch off: a record written while it was on is ignored, the card as before.
    expect(compactDrawn(view(t), NONE, NOW, false)).toBeNull()
    expect(compactDrawn(view(heater(3)), NONE, NOW, true)).toBeNull()
  })

  it('rule 4: a reply that came after the record is a part of the thread, never of the record', () => {
    const t = heater(4, { compact: record(refs) })
    expect(compactParts(view(t), NONE, NOW).map((p) => p.id)).toEqual([Q[0], Q[1], Q[2], Q[3]])
    expect(liveParts(view(t), NONE, NOW)).toEqual(refs)
    expect(compactDrawn(view(t), NONE, NOW, true)!.parts).toEqual(refs)
  })

  it('R1: he reads the OLDEST part: the record is still drawn, with one part fewer', () => {
    const t = heater(3, { compact: record(refs) })
    t.messages[0] = { ...t.messages[0]!, readAt: at('09:00') }
    expect(liveParts(view(t), NONE, NOW)).toEqual([ref(1), ref(2)])
    expect(compactHolds(view(t), NONE, NOW)).toBe(true)
    expect(compactDrawn(view(t), NONE, NOW, true)).toEqual({ record: t.compact, parts: [ref(1), ref(2)] })
    // One more of the older ones: a single part left is no combined reply.
    t.messages[1] = { ...t.messages[1]!, readAt: at('09:01') }
    expect(liveParts(view(t), NONE, NOW)).toEqual([ref(2)])
    expect(compactHolds(view(t), NONE, NOW)).toBe(false)
    expect(compactDrawn(view(t), NONE, NOW, true)).toBeNull()
    // The record itself is untouched: nothing rewrote it.
    expect(t.compact!.parts).toEqual(refs)
  })

  it('R1: he reads the NEWEST part elsewhere: not drawn, though two parts are still unread; the replies count plainly again', () => {
    const t = heater(3, { compact: record(refs) })
    t.messages[2] = { ...t.messages[2]!, readAt: at('09:00') }
    // The combined words lead with what the newest reply says: with that reply read they stand for nothing he still has to read.
    expect(liveParts(view(t), NONE, NOW)).toEqual([ref(0), ref(1)])
    expect(compactHolds(view(t), NONE, NOW)).toBe(false)
    expect(compactDrawn(view(t), NONE, NOW, true)).toBeNull()
    // The card is as without a record: two unread replies, which he may ask to combine anew.
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_ASKED_MIN)).toBeNull()
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_AUTO_MIN)).toBe('few')
  })

  it('R1: the node files the NEWEST part anew (a new time): not drawn; three unread replies may be combined anew, by Walnut too', () => {
    const t = heater(3, { compact: record(refs) })
    t.messages[2] = { ...t.messages[2]!, answer: { text: 'Fixed for good: a second breaker is in.', at: at('10:00'), part: true } }
    expect(liveParts(view(t), NONE, NOW)).toEqual([ref(0), ref(1)])
    expect(compactParts(view(t), NONE, NOW).at(-1)).toMatchObject({ id: Q[2], at: at('10:00') })
    expect(compactHolds(view(t), NONE, NOW)).toBe(false)
    expect(compactDrawn(view(t), NONE, NOW, true)).toBeNull()
    expect(compactRefusal(view(t), NONE, NOW, COMPACT_AUTO_MIN)).toBeNull()
  })

  it('R1: an OLDER part filed anew leaves the record drawn without it: the newest still says what stands', () => {
    const t = heater(3, { compact: record(refs) })
    t.messages[0] = { ...t.messages[0]!, answer: { text: 'It trips at about 4 am.', at: at('10:00'), part: true } }
    expect(compactDrawn(view(t), NONE, NOW, true)!.parts).toEqual([ref(1), ref(2)])
  })

  it('rule 3: taking the record off gives the thread back exactly; a thread with none is returned as it is', () => {
    const plain = heater(3)
    const withRecord = { ...plain, compact: record(refs) }
    expect(withoutCompact(withRecord)).toEqual(plain)
    expect(JSON.stringify(withoutCompact(withRecord))).toBe(JSON.stringify(plain))
    expect(withoutCompact(plain)).toBe(plain)
  })

  it('sameParts compares the names in order', () => {
    expect(sameParts(refs, [ref(0), ref(1), ref(2)])).toBe(true)
    expect(sameParts(refs, [ref(0), ref(2), ref(1)])).toBe(false)
    expect(sameParts(refs, [ref(0), ref(1)])).toBe(false)
    expect(sameParts(refs, [ref(0), ref(1), { ...ref(2), at: at('10:00') }])).toBe(false)
  })
})

describe('N4: the entries that take the parts already worked out', () => {
  const refs = [marked(0), marked(1), marked(2)]
  const cases: Array<[string, OrgThread]> = [
    ['no record', heater(3)],
    ['a record that holds', heater(3, { compact: record(refs) })],
    ['a record and a new reply', heater(4, { compact: record(refs) })],
    ['a record and two new replies', heater(5, { compact: record(refs) })],
    ['one reply', heater(1)],
    ['a compact he undid', heater(3, { compact: undoneRecord(record(refs), at('09:30'), 'human') })],
    ['a closed thread', heater(3, { compact: record(refs), closed: { how: 'acked', at: at('09:00'), by: 'human' } })],
  ]

  it.each(cases)('%s: compactDrawnOf and compactRefusalOf answer what compactDrawn and compactRefusal answer', (_name, t) => {
    const parts = compactParts(view(t), NONE, NOW)
    for (const on of [true, false]) expect(compactDrawnOf(parts, t.compact, on)).toEqual(compactDrawn(view(t), NONE, NOW, on))
    for (const min of [COMPACT_ASKED_MIN, COMPACT_AUTO_MIN]) expect(compactRefusalOf(parts, view(t), min)).toBe(compactRefusal(view(t), NONE, NOW, min))
    expect(livePartsOf(parts, t.compact)).toEqual(liveParts(view(t), NONE, NOW))
  })

  it('partsOfBoxes: the open boxes with an Acknowledge, less the answer being written, the new words of a held box and a decision; none on a closed card or one holding its task\'s ask', () => {
    const box = (id: string, extra: Record<string, unknown> = {}) => ({ ack: { id, at: at('05:00') }, kind: 'answer' as const, text: ` words of ${id} `, ...extra })
    const open = [box('tm-1'), box('tm-2', { live: true }), box('tm-3', { part: true }), box('tm-4', { kind: 'decision' }), { ack: null, kind: 'waiting' as const }, box('description', { kind: 'update' })] as never
    expect(partsOfBoxes({}, open)).toEqual([
      { id: 'tm-1', at: at('05:00'), text: 'words of tm-1', kind: 'answer' },
      { id: 'description', at: at('05:00'), text: 'words of description', kind: 'update' },
    ])
    expect(partsOfBoxes({ closed: { how: 'acked' } }, open)).toEqual([])
    expect(partsOfBoxes({ heldAsk: { id: 'ask-1' } }, open)).toEqual([])
    expect(partsOfBoxes({ reportAsk: { at: at('07:00') } }, open)).toEqual([])
  })

  it('N3: a newest reply with no words is never combined: nothing could stand in for the combined words', () => {
    const part = (i: number, text: string): CompactPart => ({ ...ref(i), text, kind: 'answer' })
    expect(compactRefusalOf([part(0, SAID[0]!), part(1, SAID[1]!), part(2, '')], {}, COMPACT_ASKED_MIN)).toBe('few')
    expect(compactRefusalOf([part(0, ''), part(1, SAID[1]!), part(2, SAID[2]!)], {}, COMPACT_ASKED_MIN)).toBeNull()
    // And a record with no words is dropped on read, as before.
    expect(normalizeCompact({ ...record([ref(0), ref(1)]), text: '' })).toBeNull()
  })
})

describe('the record read from disk', () => {
  const good = record([ref(0), ref(1)], { auto: true, model: true })

  it('a whole record is kept as it is', () => {
    expect(normalizeCompact(good)).toEqual(good)
    expect(normalizeCompact({ ...good, auto: undefined, model: undefined })).toEqual({ text: good.text, parts: good.parts, at: good.at, by: 'agent' })
    // A node entry the card drew with no time is named with "".
    expect(normalizeCompact({ ...good, parts: [{ id: 'opener', at: '' }, ref(1)] })!.parts[0]).toEqual({ id: 'opener', at: '' })
    // The mark of a part's words is kept as written; one that is no short string is left out, the part stays.
    expect(normalizeCompact({ ...good, parts: [marked(0), marked(1)] })!.parts).toEqual([marked(0), marked(1)])
    expect(normalizeCompact({ ...good, parts: [{ ...ref(0), h: 7 }, { ...ref(1), h: 'x'.repeat(64) }] })!.parts).toEqual([ref(0), ref(1)])
  })

  it.each([
    ['no words', { ...good, text: '  ' }],
    ['a time that is none', { ...good, at: 'soon' }],
    ['no writer', { ...good, by: '' }],
    ['parts that are no list', { ...good, parts: 'all' }],
    ['fewer than two parts', { ...good, parts: [ref(0)] }],
    ['parts with no id', { ...good, parts: [{ at: at('03:05') }, { id: 7, at: at('04:05') }] }],
    ['nothing', null],
    ['a string', 'compact'],
  ])('%s: dropped', (_what, raw) => {
    expect(normalizeCompact(raw)).toBeNull()
  })

  it('auto is kept only as true, model only as a boolean, and unknown keys are left out', () => {
    expect(normalizeCompact({ ...good, auto: 'yes', model: 'maybe', extra: 1 })).toEqual({ text: good.text, parts: good.parts, at: good.at, by: 'agent' })
  })
})

describe('the record goes with its thread through the model\'s writes', () => {
  const refs = [ref(0), ref(1), ref(2)]
  const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'lead', threads })
  const other = (): OrgThread => ({
    id: 'th-00000000c0b2', title: 'Compost bins', titled: true, state: 'answered', createdAt: at('02:00'), updatedAt: at('02:30'), by: 'task:lead',
    messages: [{ id: 'tm-0000000c0b01', at: at('02:00'), text: 'Are the compost bins turned?', via: 'chat', readsNothing: true, answer: { text: 'Yes, both bins on Monday.', at: at('02:05'), part: true } }],
  }) as unknown as OrgThread

  it('read from disk: a whole record survives, a broken one is dropped and the thread stays', () => {
    const kept = normalizeThreads(fileOf(heater(3, { compact: record(refs) })), 'lead').threads[0]!
    expect(kept.compact).toEqual(record(refs))
    const broken = normalizeThreads(fileOf(heater(3, { compact: { text: '', parts: [] } })), 'lead').threads[0]!
    expect(broken.compact).toBeUndefined()
    expect(broken.messages).toHaveLength(3)
  })

  it('a write of something else keeps it: his Acknowledge of one part, a state, a reopen', () => {
    const file = fileOf(heater(3, { compact: record(refs) }))
    const acked = updateThread(file, 'th-00000000c0a1', { ack_answers: [ref(0)] }, 'human', at('09:00')).thread
    expect(acked.compact).toEqual(record(refs))
    expect(liveParts(view(acked), NONE, NOW)).toEqual([ref(1), ref(2)])
    const closed = updateThread(file, 'th-00000000c0a1', { close: 'acked' }, 'human', at('09:05'))
    expect(closed.thread.compact).toEqual(record(refs))
    const reopened = updateThread(closed.file, 'th-00000000c0a1', { reopen: true }, 'human', at('09:10')).thread
    expect(reopened.closed).toBeUndefined()
    expect(reopened.compact).toEqual(record(refs))
  })

  it('a merge: the moving thread\'s record is dropped, the kept thread\'s stays and still names only its own parts', () => {
    const into = heater(3, { compact: record(refs) })
    const from = { ...other(), compact: record([{ id: 'tm-0000000c0b01', at: at('02:05') }, { id: 'description', at: at('02:20') }]) } as OrgThread
    const merged = mergeThreads(fileOf(into, from), from.id, into.id, 'human', at('09:00'))
    expect(merged.thread.compact).toEqual(record(refs))
    expect(merged.thread.messages.map((m) => m.id)).toContain('tm-0000000c0b01')
    // What is left of the moving thread is its record of the merge: no reply, and no combined reply.
    const left = merged.file.threads.find((t) => t.id === from.id)!
    expect(left.mergedInto?.id).toBe(into.id)
    expect(left.compact).toBeUndefined()
    // The reply that came with the merge is unread, a part of the thread, outside the record.
    expect(liveParts(view(merged.thread), NONE, NOW)).toEqual(refs)
    expect(compactParts(view(merged.thread), NONE, NOW).map((p) => p.id)).toContain('tm-0000000c0b01')
  })

  it('a move to another node: the record goes with the thread, and what stays behind keeps none', () => {
    const file = fileOf(heater(3, { compact: record(refs) }))
    const out = moveThreadOut(file, 'th-00000000c0a1', { task: 'pump-lead', title: 'Pump' }, 'agent', at('09:00'))
    expect(out.thread.compact).toEqual(record(refs))
    expect(out.file.threads[0]!.compact).toBeUndefined()
    expect(relocateThreadOut(file, 'th-00000000c0a1', { task: 'pump-lead', title: 'Pump' }, 'agent', at('09:00')).file.threads[0]!.compact).toBeUndefined()
    const there = moveThreadIn({ version: 1, taskId: 'pump-lead', threads: [] }, out.thread, { task: 'lead', title: 'Garden' }, 'agent', at('09:00'))
    expect(there.thread.compact).toEqual(record(refs))
    expect(liveParts(view(there.thread), NONE, NOW)).toEqual(refs)
  })

  it('a split: the record stays on the thread the message left and no longer counts that part; the new thread has none', () => {
    const file = fileOf(heater(3, { compact: record(refs) }))
    const split = splitThreadMessage(file, 'th-00000000c0a1', Q[2]!, 'human', at('09:00'), 'th-00000000c0c3', 'en', { keepOpen: true })
    expect(split.thread.compact).toBeUndefined()
    expect(split.from.compact).toEqual(record(refs))
    expect(liveParts(view(split.from), NONE, NOW)).toEqual([ref(0), ref(1)])
    // The newest part is the one that left: the card it left is drawn as without a record (R1).
    expect(compactHolds(view(split.from), NONE, NOW)).toBe(false)
  })
})

describe('the switch', () => {
  it('is registered, off by default, turned on with every experiment, with a short summary', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === COMPACT_ID)! as { id: string; name: string; description: string; summary?: string; default: boolean; ownSwitchOnly?: boolean }
    expect(f).toBeTruthy()
    expect(f.default).toBe(false)
    // Own switch only: "every experiment on" never turns it on (it changes what a card shows and runs a model).
    expect(f.ownSwitchOnly).toBe(true)
    expect(f.name).toBe('Several replies you have not seen on one thread become one card')
    expect(f.summary!.length).toBeLessThanOrEqual(120)
    expect(f.description).toMatch(/Off: every reply is its own box, as before\.$/)
    // N1: it names every switch it needs, each by the name Settings shows.
    for (const id of ['threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']) {
      const name = EXPERIMENTAL_FEATURES.find((x) => x.id === id)!.name
      expect(f.description, id).toContain(`"${name}"`)
    }
  })
})
