/**
 * Guard, the class "something in front of him to act on has no button" (2026-12-08, the user,
 * paraphrased: a card in the results group always has an Acknowledge; every box with a reply, interim,
 * a hand-off or final, has its own Acknowledge, and a reply never reads "No answer yet"; why is this not
 * ONE rule). With threads_holding_ack in force, on the real model functions (core/org/thread-groups.ts
 * threadGroupWhy, web thread-card-boxes-model.ts, thread-card-ack.ts):
 *
 *  - every box kind (BOX_KINDS), every group (THREAD_GROUPS) and every reason a card is drawn in the
 *    results group (READ_REASONS, and the finished kind drawn inside it) has a row in the tables below,
 *    checked against the source's own lists, so a new one fails until it says what offers him a button;
 *  - over generated threads (states, answers of every kind, read or not, his follow-ups, a box's
 *    question, a description, words from before the recorded moment): a card drawn in the results group
 *    offers an Acknowledge (a box's or the card's); a box with words of the node he has not read has its
 *    own; no box with words reads "No answer yet"; a box with no words has none; a card waiting on his
 *    decision draws its decision box (its options and its field); words from before the moment never
 *    put a card in the results group;
 *  - the shapes the writers really file are among them: a hand-off line (`interim` with `handedTo`, no
 *    `part`: thread-handed-on.ts handOffHold) and holding lines with no part, short and long;
 *  - with the switch in force every results card is carried by a box's Acknowledge (`result_in` too: a
 *    shape only the card's own Acknowledge could clear fails here), and no card reaches the results
 *    group with a reason outside READ_REASONS;
 *  - the same over the card of a task below (PoppedThreadCard.tsx, `owner`, with and without a result it
 *    carries for his thread) and over cards drawn without boxes: every surface asks thread-card-ack.ts;
 *  - a card drawn in the results group or Needs you starts open (thread-fold-default.ts): a folded row
 *    has no button.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, exchangesOf, hasNodeWords, listedForHim, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, unreadReplyOf, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { READ_REASONS, THREAD_GROUPS, drawnGroups, groupThreads, setDoneKindRead, threadGroupWhy, type ThreadGroup } from '../../src/core/org/thread-groups'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { BOX_KINDS, boxFootOf, boxesOfCard, type BoxKind, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { BOX_INPUT, compactCountsOf, compactLineOf, earlierNew, liveSlotOf, readByCard } from '../../web/src/components/org/thread-card-boxes-model'
import { NO_STAYS, stayAcked, stayBoxes } from '../../web/src/components/org/ack-stay'
import { drawStays } from '../../web/src/components/org/ack-stay-draw'
import { ackOffer, poppedCardAck } from '../../web/src/components/org/thread-card-ack'
import { entryAcks } from '../../web/src/components/org/thread-card-actions'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { cardStartsFolded } from '../../web/src/components/org/thread-fold-default'
import { unreadReplyAbove } from '../../src/core/org/thread-view'

const ROOT = path.resolve(__dirname, '../..')
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-09T12:00:00.000Z')
const GATES = { replyCard: true, asked: false, held: false, known: false, needs: false, choice: false, letter: false }

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined); setDoneKindRead(() => ({ counts: false, group: false })) })

/** What each box kind offers while it holds words of the node he has not read. */
const KIND_CASES: Record<BoxKind, string> = {
  answer: 'words of the node: its own Acknowledge until read',
  holding: 'words of the node (any length, a hand-off\'s too): its own Acknowledge until read; none with no words',
  waiting: 'no words of the node: no Acknowledge, "No answer yet"',
  update: 'words of the node (its summary): its own Acknowledge until read',
  opener: 'words of the node (its first post): its own Acknowledge until read',
  decision: 'his decision: answered by its options and its field, never acknowledged',
}
/** What a card drawn in each group offers him. */
const GROUP_CASES: Record<ThreadGroup, 'ack' | 'answer' | 'none'> = {
  needs: 'answer', read: 'ack', working: 'none', waiting: 'none', known: 'none', finished: 'none', done: 'none', archived: 'none',
}
/** Each reason a card is drawn in the results group, and what carries its Acknowledge. */
const READ_CASES: Record<keyof typeof READ_REASONS | 'finished_in_done', 'box'> = {
  unread_reply: 'box',
  result_in: 'box',
  chose_unread: 'box',
  finished_in_done: 'box',
}

describe('the tables cover the source', () => {
  it('every box kind, group and results reason has its row', () => {
    expect(Object.keys(KIND_CASES).sort()).toEqual([...BOX_KINDS].sort())
    expect(Object.keys(GROUP_CASES).sort()).toEqual([...THREAD_GROUPS].sort())
    expect(Object.keys(READ_CASES).sort()).toEqual([...Object.keys(READ_REASONS), 'finished_in_done'].sort())
  })
  it('the results group is entered only through its reasons (`reads`), and the web draws only the finished kind inside it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-groups.ts'), 'utf8')
    expect(src.match(/group: 'read'/g)).toHaveLength(1)
    expect(src).toMatch(/const reads = \(why: ReadReason\): GroupWhy => \(\{ group: 'read', why \}\)/)
    expect(src).not.toMatch(/only\('read'\)/)
    const drawn = /export function drawnGroups[\s\S]*?\n\}/.exec(src)![0]
    expect(drawn.match(/read: /g)).toHaveLength(1)
    expect(drawn).toMatch(/\[\.\.\.groups\.read, \.\.\.groups\.finished\]/)
  })
})

const T0 = '2026-12-09T09:00:00.000Z'
const T1 = '2026-12-09T09:01:00.000Z'
const T2 = '2026-12-09T11:00:00.000Z'
const OLD0 = '2026-11-30T09:00:00.000Z'
const OLD1 = '2026-11-30T09:01:00.000Z'
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain, and the stakes are ordered for Friday.'
const ANSWERS: Record<string, ViewMessage['answer'] | undefined> = {
  none: undefined,
  result: { text: 'Cut the hedge in March.', at: T1, part: true },
  short: { text: 'On it.', at: T1, part: true, interim: true },
  long: { text: LONG, at: T1, part: true, interim: true },
  handedShort: { text: 'Handed to the pump task.', at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  handedLong: { text: LONG, at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  handedEmpty: { text: '', at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  oldShort: { text: 'On it.', at: OLD1, part: true, interim: true },
  oldLong: { text: LONG, at: OLD1, part: true, interim: true },
  // As the writers file them with no part: a hand-off line (handOffHold: the whole reply, interim and
  // handedTo), and holding lines a turn filed outside a part.
  handOff: { text: 'Handed to the pump task with your words.', at: T1, interim: true, handedTo: ['task-pump'] },
  handOffLong: { text: LONG, at: T1, interim: true, handedTo: ['task-pump'] },
  handOffNone: { text: 'Handed on.', at: T1, interim: true, handedTo: [] },
  shortNoPart: { text: 'On it.', at: T1, interim: true },
  longNoPart: { text: LONG, at: T1, interim: true },
  oldHandOff: { text: 'Handed to the pump task with your words.', at: OLD1, interim: true, handedTo: ['task-pump'] },
}
type T = ViewThread & { id: string; title: string; state: string; createdAt: string; updatedAt: string; doneAt?: string }

function shapes(): Array<{ name: string; t: T }> {
  const out: Array<{ name: string; t: T }> = []
  for (const state of ['answered', 'working', 'pending', 'new', 'needs']) for (const [ak, a] of Object.entries(ANSWERS)) for (const read of [false, true]) for (const via of ['chat', 'follow-up']) for (const second of ['none', 'unanswered', 'boxAsk', 'answered']) for (const desc of [false, true]) {
    if (read && !a) continue
    const old = ak.startsWith('old')
    const msgs: ViewMessage[] = [{ id: 'tm-q1', at: old ? OLD0 : T0, text: 'where do the tomatoes go?', via, ...(via === 'chat' ? { readsNothing: true } : {}), ...(a ? { answer: a } : {}), ...(read && a ? { readAt: a.at } : {}) }]
    if (second === 'unanswered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the hedge?', via: 'chat', readsNothing: true })
    if (second === 'boxAsk') msgs.push({ id: 'tm-q2', at: T2, text: 'which day?', via: 'follow-up', inBox: true, re: 'tm-q1', notLive: true, readsNothing: true } as ViewMessage)
    if (second === 'answered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the roses?', via: 'chat', readsNothing: true, answer: { text: 'Prune the roses after the frost.', at: '2026-12-09T11:01:00.000Z', part: true } })
    const t = { id: 'th-000000a11001', title: 'The north bed', state, createdAt: old ? OLD0 : T0, updatedAt: T2, messages: msgs,
      ...(desc ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}) } as T
    out.push({ name: `${state}/${ak}/${read ? 'read' : 'unread'}/${via}/${second}/${desc ? 'desc' : '-'}`, t })
  }
  // His choice on its decision (threads_choice_reads_box) left the node's opening post, and the update, unread.
  for (const state of ['working', 'pending', 'new']) for (const desc of [false, true]) {
    const t = { id: 'th-000000a11001', title: 'The north bed', state, createdAt: T0, updatedAt: T2,
      opener: { text: 'The north bed is dug and ready for planting.', at: T0, from: 'node' },
      messages: [{ id: 'tm-q1', at: T2, text: 'Plant the tomatoes there', via: 'follow-up', chose: true, notLive: true, readsNothing: true }],
      ...(desc ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}) } as T
    out.push({ name: `${state}/chose/unread/follow-up/none/${desc ? 'desc' : '-'}`, t })
  }
  return out
}

const boxesOf = (t: T, decision = false): CardBoxes => boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), decision, NOW)
const foot = (b: CardBoxes['open'][number], t: T) => boxFootOf(b, { earlier: false, live: false, state: t.state }, (x) => x) ?? ''
/** A box's words he has not read: an exchange's that are his to read (unreadReplyOf), or an unread entry's. */
const unreadWords = (b: CardBoxes['open'][number]): boolean => !!b.text?.trim() && (b.entry ? true : !!b.exchange && unreadReplyOf(b.exchange))

describe('every card and box offers what it must (generated threads)', () => {
  const all = shapes()
  it('generates every kind of box', () => {
    const kinds = new Set(all.flatMap(({ t }) => [...boxesOf(t).open, ...(boxesOf(t, t.state === 'needs').decision ? [boxesOf(t, true).decision!] : [])].map((b) => b.kind)))
    expect([...kinds].sort()).toEqual(['answer', 'decision', 'holding', 'opener', 'update', 'waiting'].sort())
  })

  it('a card in the results group offers an Acknowledge; a card in Needs you its decision box', () => {
    const loose: string[] = []
    let reads = 0
    for (const { name, t } of all) {
      const listed = listedForHim([t], NOW).length > 0
      const g = threadGroupWhy(t, listed, NOW).group
      if (GROUP_CASES[g] === 'ack') {
        reads++
        if (!ackOffer(t, cardView(t, new Set(), { reply: true }), boxesOf(t), GATES)) loose.push(`${name}: in ${g} with no Acknowledge`)
      }
      if (GROUP_CASES[g] === 'answer' && !boxesOf(t, true).decision) loose.push(`${name}: in ${g} with no decision box`)
    }
    expect(reads).toBeGreaterThan(100)
    expect(loose).toEqual([])
  })

  it('a box with words he has not read has its own Acknowledge; no box with words reads "No answer yet"; a box with no words has none', () => {
    const loose: string[] = []
    for (const { name, t } of all) {
      if (t.state === 'needs') continue
      for (const b of boxesOf(t).open) {
        if (unreadWords(b) && !b.ack) loose.push(`${name}: ${b.kind} box with unread words and no Acknowledge`)
        if (hasNodeWords(b.text) && foot(b, t).startsWith('No answer yet')) loose.push(`${name}: ${b.kind} box with words reads No answer yet`)
        if (!hasNodeWords(b.text) && b.ack) loose.push(`${name}: ${b.kind} box with no words has an Acknowledge`)
      }
    }
    expect(loose).toEqual([])
  })

  it('words he never reacted to, filed after the moment, of every kind the writers file: their box has its Acknowledge and the card is in the results group (judged by the shape, not by the predicate)', () => {
    const loose: string[] = []
    let n = 0
    for (const { name, t } of all) {
      const [state, ak, read, , second] = name.split('/')
      const a = ANSWERS[ak!]
      if (state === 'needs' || read !== 'unread' || second !== 'none' || !a || ak!.startsWith('old') || !a.text.trim()) continue
      n++
      const box = boxesOf(t).open.find((b) => b.messages.some((m) => m.id === 'tm-q1'))
      if (!box?.ack) loose.push(`${name}: no Acknowledge on its box`)
      if (threadGroupWhy(t, listedForHim([t], NOW).length > 0, NOW).group !== 'read') loose.push(`${name}: not in the results group`)
    }
    expect(n).toBeGreaterThan(50)
    expect(loose).toEqual([])
  })

  it('read words have no button, unread words do: a box he read that still waits is behind Earlier in a results card, and open again when its result comes', () => {
    // A shape from the replay of his data (2026-12-08): holding replies he read (he replied on the card
    // after them), result not in, drawn open beside unread boxes with nothing to press.
    let seen = 0
    for (const { name, t } of all) {
      if (threadGroupWhy(t, listedForHim([t], NOW).length > 0, NOW).group !== 'read') continue
      const { open, earlier } = boxesOf(t)
      expect(open.some((b) => !!b.ack), name).toBe(true)
      const read = earlier.filter((b) => b.kind === 'holding' && hasNodeWords(b.text))
      if (!read.length) continue
      seen++
      for (const b of read) expect(unreadWords(b), `${name}: a box behind Earlier holds unread words`).toBe(false)
    }
    expect(seen).toBeGreaterThan(5)
    // Its result comes: the box is open and unread again.
    const t = { id: 'th-000000a11003', title: 'The north bed', state: 'working', createdAt: T0, updatedAt: T2, messages: [
      { id: 'tm-q1', at: T0, text: 'where do the tomatoes go?', via: 'chat', readsNothing: true, answer: ANSWERS.long, readAt: T1 },
      { id: 'tm-q2', at: T2, text: 'and the roses?', via: 'chat', readsNothing: true, answer: { text: 'Prune the roses after the frost.', at: '2026-12-09T11:01:00.000Z', part: true } },
    ] } as unknown as T
    // Behind Earlier: the read holding box itself, its words whole, with no button and marked as moved there by this rule.
    expect(boxesOf(t).earlier.filter((b) => b.messages.some((m) => m.id === 'tm-q1'))).toEqual([expect.objectContaining({ kind: 'holding', text: ANSWERS.long!.text, ack: null, heldRead: true })])
    expect(boxesOf(t).open.some((b) => b.messages.some((m) => m.id === 'tm-q1'))).toBe(false)
    const result = { ...t, messages: [{ ...t.messages[0]!, answer: { text: 'The tomatoes go in the north bed.', at: '2026-12-09T11:30:00.000Z', part: true } }, t.messages[1]!] } as T
    const back = boxesOf(result).open.find((b) => b.messages.some((m) => m.id === 'tm-q1'))
    expect(back?.ack).toBeTruthy()
    // A card with nothing unread keeps its waiting box open: it is what the card is about.
    const quiet = { ...t, messages: [t.messages[0]!] } as T
    expect(boxesOf(quiet).open.some((b) => b.messages.some((m) => m.id === 'tm-q1'))).toBe(true)
  })

  it('every OPEN box of a results card has a button: its Acknowledge, or the no-words box with its field, or the decision; a new open state with words and no button fails', () => {
    // Each state an open box can be in there, by kind, words of the node, and its Acknowledge; with what offers him a button.
    const OPEN_STATES: Record<string, string> = {
      'answer/words/ack': 'its Acknowledge', 'holding/words/ack': 'its Acknowledge', 'update/words/ack': 'its Acknowledge',
      'opener/words/ack': 'its Acknowledge', 'waiting/none/-': 'no words of the node: its Follow up field (BOX_INPUT)', 'holding/none/-': 'a hand-off with no words: its Follow up field',
    }
    const seen = new Set<string>()
    const loose: string[] = []
    for (const { name, t } of all) {
      if (t.state === 'needs' || threadGroupWhy(t, listedForHim([t], NOW).length > 0, NOW).group !== 'read') continue
      for (const b of boxesOf(t).open) {
        const state = `${b.kind}/${hasNodeWords(b.text) ? 'words' : 'none'}/${b.ack ? 'ack' : '-'}`
        seen.add(state)
        if (!(state in OPEN_STATES)) loose.push(`${name}: ${state}`)
        if (!b.ack && BOX_INPUT[b.kind] !== true) loose.push(`${name}: ${state} has no field`)
      }
    }
    expect([...new Set(loose)]).toEqual([])
    expect(seen.size).toBeGreaterThan(3)
  })

  it('words from before the recorded moment never put a card in the results group', () => {
    for (const { name, t } of all.filter((s) => s.name.split('/')[1]!.startsWith('old') && s.name.endsWith('/none/-'))) {
      const listed = listedForHim([t], NOW).length > 0
      expect(threadGroupWhy(t, listed, NOW).group, name).not.toBe('read')
      expect(exchangesOf(t)[0]!.known, name).toBe(true)
    }
  })

  it('each results reason is found on a generated card with what carries its Acknowledge', () => {
    const seen = new Map<string, Set<string>>()
    for (const { t } of all) {
      const listed = listedForHim([t], NOW).length > 0
      const why = threadGroupWhy(t, listed, NOW)
      if (why.group !== 'read') continue
      const offer = ackOffer(t, cardView(t, new Set(), { reply: true }), boxesOf(t), GATES)!
      if (!seen.has(why.why!)) seen.set(why.why!, new Set())
      seen.get(why.why!)!.add(offer)
    }
    expect([...seen.keys()].sort()).toEqual(Object.keys(READ_REASONS).sort())
    for (const [why, offers] of seen) expect([...offers], why).toEqual([READ_CASES[why as keyof typeof READ_CASES]])
  })

  it('no card reaches the results group with a reason outside READ_REASONS', () => {
    const loose: string[] = []
    for (const { name, t } of all) {
      for (const shape of [t, { ...t, owner: { task_id: 'task-below', title: 'Pond' } }, { ...t, owner: { task_id: 'task-below', title: 'Pond' }, carries: 'th-000000a11009' }]) {
        const listed = listedForHim([shape], NOW).length > 0
        const why = threadGroupWhy(shape, listed, NOW)
        if (why.group === 'read' && !(why.why && why.why in READ_REASONS)) loose.push(`${name}: why ${why.why}`)
      }
    }
    expect(loose).toEqual([])
  })

  it('the card of a task below (PoppedThreadCard) in the results group offers an Acknowledge, its own result or a box\'s', () => {
    const loose: string[] = []
    let reads = 0
    for (const { name, t } of all) {
      for (const carries of [undefined, 'th-000000a11009']) {
        const shape = { ...t, owner: { task_id: 'task-below', title: 'Pond' }, ...(carries ? { carries } : {}) } as T
        const listed = listedForHim([shape], NOW).length > 0
        const b = threadBadge(shape as never, listed, NOW)
        if (b.group !== 'read') continue
        reads++
        const card = cardView(shape, new Set(), { reply: true })
        const carried = poppedCardAck(shape, b.group, b.stands)
        const boxes = boxesOfCard(shape as never, card, new Set(), shape.state === 'needs', NOW)
        const popped = { group: b.group, ...(b.stands ? { stands: b.stands } : {}) }
        if (!ackOffer(shape, card, carried ? readByCard(boxes) : boxes, GATES, { popped })) loose.push(`${name}${carries ? ' carries' : ''}: boxed, no Acknowledge`)
        // A box his choice left unread lists its card only with the boxes on (threads_card_boxes): no card without boxes is drawn for it.
        const boxedOnly = threadGroupWhy(shape, listed, NOW).why === 'chose_unread'
        if (!boxedOnly && !ackOffer(shape, card, null, GATES, { popped, rows: { ackEach: unreadReplyAbove(shape, NOW), decision: shape.state === 'needs' } })) loose.push(`${name}${carries ? ' carries' : ''}: unboxed, no Acknowledge`)
      }
    }
    expect(reads).toBeGreaterThan(50)
    expect(loose).toEqual([])
  })

  it('with the switch in force a node\'s card is always drawn with boxes: the card without boxes is the switch-off path, as trunk draws it', () => {
    // The rule above holds on the boxes; a card without boxes is drawn only with threads_card_boxes off,
    // where threads_holding_ack is not in force (both switch readers ask for it).
    for (const f of ['web/src/components/org/holding-ack-switch.ts', 'src/core/org/holding-ack-switch.ts']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/threads_card_boxes/)
    // So is a box his choice left unread (threads_choice_reads_box): both readers of its listing ask for the boxes.
    expect(fs.readFileSync(path.join(ROOT, 'web/src/components/org/reads-nothing-switch.ts'), 'utf8')).toMatch(/threads_choice_reads_box'\) && experimentalOn\('threads_card_boxes'\)/)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/choice-reads-switch.ts'), 'utf8')).toMatch(/setChoiceReadsRead\(\(\) => choiceReadsNow\(\) && cardBoxesNow\(\)\)/)
    // Its rows still ask the one rule (thread-card-ack.ts), never a judgement of their own.
    const rows = fs.readFileSync(path.join(ROOT, 'web/src/components/org/thread-reply-entries.tsx'), 'utf8')
    expect(rows).toMatch(/entryAckDrawn\(t, e, \{ ackEach, decision \}\)/)
    expect(rows).toMatch(/holdAckDrawn\(t, h, ackEach\)/)
    expect(rows).not.toMatch(/unreadReplyOf\(/)
    const popped = fs.readFileSync(path.join(ROOT, 'web/src/components/org/PoppedThreadCard.tsx'), 'utf8')
    expect(popped).toMatch(/poppedCardAck\(t, group, badge\.stands\)/)
    expect(popped).not.toMatch(/carries && group === 'read'/)
  })

  it('a card drawn in the results group or Needs you starts open: a folded row has no button', () => {
    const loose: string[] = []
    for (const { name, t } of all) {
      for (const shape of [t, { ...t, owner: { task_id: 'task-below', title: 'Pond' } }]) {
        const listed = listedForHim([shape], NOW).length > 0
        const b = threadBadge(shape as never, listed, NOW)
        if ((b.group === 'read' || b.group === 'needs') && cardStartsFolded(b)) loose.push(`${name}${shape.owner ? ' below' : ''}: ${b.group} folded`)
      }
    }
    expect(loose).toEqual([])
  })

  it('the finished kind drawn inside the results group keeps an Acknowledge', () => {
    setDoneKindRead(() => ({ counts: true, group: false }))
    try {
      const t = { id: 'th-000000a11002', title: 'The shed door', state: 'answered', createdAt: T0, updatedAt: T1, doneAt: T1,
        messages: [{ id: 'tm-q9', at: T0, text: 'paint the shed door', via: 'chat', readsNothing: true, answer: { text: 'Painted green.', at: T1, part: true } }] } as unknown as T
      const groups = groupThreads([t], NOW)
      expect(groups.finished).toHaveLength(1)
      expect(drawnGroups(groups).read).toHaveLength(1)
      expect(ackOffer(t, cardView(t, new Set(), { reply: true }), boxesOf(t), GATES)).not.toBeNull()
    } finally { setDoneKindRead(() => ({ counts: false, group: false })) }
  })
})

describe('the read holding boxes behind Earlier change nothing else on the card (review of 2026-12-08, P3)', () => {
  const all = shapes()
  // The results cards with a read holding box behind Earlier.
  let held: typeof all = []
  // Read once the switches are set (beforeAll).
  beforeAll(() => { held = all.filter(({ t }) => threadGroupWhy(t, listedForHim([t], NOW).length > 0, NOW).group === 'read' && boxesOf(t).earlier.some((b) => b.heldRead)) })
  it('generates such cards', () => { expect(held.length).toBeGreaterThan(5) })

  it('a. no message is drawn twice: words being written for his message whose box is behind Earlier, Earlier open or folded', () => {
    const loose: string[] = []
    for (const { name, t } of held) {
      const b = boxesOf(t)
      for (const his of t.messages) for (const earlierOpen of [false, true]) {
        const shown = [...(b.decision ? [b.decision] : []), ...b.open, ...(earlierOpen ? b.earlier : [])]
        const slot = liveSlotOf(b.open, shown, his)
        // What the card draws (ThreadCardBoxes): the decision, each open box (a split one as its two), its own live box, and Earlier when open.
        const drawn = [...(b.decision ? [b.decision] : []), ...b.open.flatMap((x) => (slot.box && slot.split?.of === x ? [slot.box, slot.split.rest] : [x])), ...(slot.own ? [{ messages: slot.own.messages }] : []), ...(earlierOpen ? b.earlier : [])]
        const copies = drawn.filter((x) => x.messages.some((m) => m.id === his.id)).length
        if (copies > 1) loose.push(`${name} ${his.id} earlier ${earlierOpen ? 'open' : 'folded'}: ${copies} copies`)
      }
    }
    expect(loose).toEqual([])
  })

  it('b. the compact card\'s line is what it was before the rule: the moved boxes counted as the open boxes they were', () => {
    const loose: string[] = []
    for (const { name, t } of held) {
      const b = boxesOf(t)
      // The card as drawn before the rule: the moved boxes open, in time order, and the compact card draws its newest alone.
      const before = { open: [...b.open, ...b.earlier.filter((x) => x.heldRead)], earlier: b.earlier.filter((x) => !x.heldRead) }
      const was = compactLineOf(Math.max(0, before.open.length - 1), before.earlier.length, earlierNew(b))
      const c = compactCountsOf(b, Math.min(1, b.open.length))
      const now = compactLineOf(c.others, c.earlier, earlierNew(b))
      if (JSON.stringify(now) !== JSON.stringify(was)) loose.push(`${name}: ${JSON.stringify(now)} was ${JSON.stringify(was)}`)
    }
    expect(loose).toEqual([])
    expect(held.some(({ t }) => compactCountsOf(boxesOf(t), 1).others > 0)).toBe(true)
  })

  it('c. his press on the last unread box: through the stay the card is drawn with the same boxes in the same places; open again only when drawn anew', () => {
    const loose: string[] = []
    const at = Date.parse('2026-12-09T12:00:00.000Z')
    for (const { name, t } of held) {
      const b = boxesOf(t)
      const acks = [...(b.decision?.ack ? [b.decision] : []), ...b.open].filter((x) => !!x.ack)
      if (!acks.length) continue
      const split = (x: CardBoxes) => JSON.stringify({ open: x.open.map((y) => y.key), earlier: x.earlier.map((y) => y.key) })
      // The list as the server holds it after his press: every box he pressed read, the summary too.
      const read = (x: T, ids: readonly string[]): T => ({ ...x, messages: x.messages.map((m) => (m.answer && ids.some((id) => id === m.id || id === 'description') ? { ...m, readAt: m.answer.at } : m)), ...(ids.includes('description') && x.replyAt ? { entriesRead: { description: x.replyAt } } : {}) } as T)
      const ids = acks.map((x) => x.ackId)
      const live = read(t, ids)
      // Pressed as the card's whole Acknowledge (its last box) and as boxes of a card that stays.
      for (const [how, m] of [['whole', stayAcked(NO_STAYS, t as never, at)], ['boxes', stayBoxes(NO_STAYS, t as never, ids, at)]] as const) {
        const drawnT = drawStays([live as never], m)![0] as unknown as T
        if (split(boxesOf(drawnT)) !== split(b)) loose.push(`${name} ${how}: ${split(boxesOf(drawnT))} was ${split(b)}`)
      }
    }
    expect(loose).toEqual([])
  })
})
