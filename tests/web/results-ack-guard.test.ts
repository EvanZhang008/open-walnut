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
 *    put a card in the results group.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, exchangesOf, hasNodeWords, listedForHim, setHoldingAckRead, setReadsNothingRead, unreadReplyOf, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { READ_REASONS, THREAD_GROUPS, drawnGroups, groupThreads, setDoneKindRead, threadGroupWhy, type ThreadGroup } from '../../src/core/org/thread-groups'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { BOX_KINDS, boxFootOf, boxesOfCard, type BoxKind, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { ackOffer } from '../../web/src/components/org/thread-card-ack'

const ROOT = path.resolve(__dirname, '../..')
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-09T12:00:00.000Z')
const GATES = { replyCard: true, asked: false, held: false, known: false, needs: false, choice: false, letter: false }

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setHoldingAckRead(() => undefined); setDoneKindRead(() => ({ counts: false, group: false })) })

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
const READ_CASES: Record<keyof typeof READ_REASONS | 'finished_in_done', 'box' | 'box or card'> = {
  unread_reply: 'box',
  result_in: 'box or card',
  finished_in_done: 'box or card',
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
    expect([...kinds].sort()).toEqual(['answer', 'decision', 'holding', 'update', 'waiting'].sort())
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
    expect([...seen.get('unread_reply')!]).toEqual(['box'])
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
