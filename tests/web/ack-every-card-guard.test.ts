/**
 * Guard, the class "a card with words for the user that are unread draws no Acknowledge" (seen 2026-12-15
 * on a Working card in For your information, which offered no action). Every card with unread words has
 * Acknowledge, whatever the thread's state; it marks seen only what the
 * card shows, never closes the thread or changes its state. With threads_ack_every_card in force, on
 * the real model functions the Threads card asks (OrgThreads.tsx ThreadCard):
 *
 *  - over generated threads of every state (new, pending, working, answered, needs; closed by its node;
 *    acknowledged before a reply), answers of every kind, read or not, with and without threads_holding_ack,
 *    a card drawn as boxes: every open box with unread words carries its own Acknowledge (everyBoxAck);
 *    one drawn without boxes: every unread word drawn has its row's key, or the card's own
 *    (everyCardAckSeen), drawn in the card's key row (none on a decision card: its rows carry theirs);
 *  - the card's own key reads exactly the unread words drawn, never a close, a state, or a decision;
 *    reading them leaves a thread that is not answered in its state and open (thread-left.ts answersReadOn),
 *    but for the server's own rule on a hand-off read (Working to Waiting for the task's result);
 *  - off, every model reads as before.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { cardView, unreadReplyAbove, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, unreadReplyOf, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { boxesOfCard, BOX_KINDS, type BoxKind, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { cardAckDrawn, cardAckPatch, cardDrawn, entryAckDrawn, everyBoxAck, everyCardAckSeen, holdAckDrawn, unreadDrawn } from '../../web/src/components/org/thread-card-ack'
import { entryAcks, showsAcknowledge } from '../../web/src/components/org/thread-card-actions'
import { cardStartsFolded } from '../../web/src/components/org/thread-fold-default'
import { setAckEveryCard } from '../../web/src/components/org/ack-every-card'
import { answersReadOn } from '../../web/src/components/org/thread-left'
import type { OrgThread } from '../../web/src/api/org-threads'

const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-09T12:00:00.000Z')
const T0 = '2026-12-09T09:00:00.000Z'
const T1 = '2026-12-09T09:01:00.000Z'
const T2 = '2026-12-09T11:00:00.000Z'
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain, and the stakes are ordered for Friday.'
const ANSWERS: Record<string, ViewMessage['answer']> = {
  result: { text: 'Cut the hedge in March.', at: T1, part: true },
  resultNoPart: { text: 'Cut the hedge in March.', at: T1 },
  short: { text: 'On it.', at: T1, part: true, interim: true },
  long: { text: LONG, at: T1, part: true, interim: true },
  handed: { text: LONG, at: T1, interim: true, handedTo: ['task-pump'] },
}
const STATES = ['new', 'pending', 'working', 'answered', 'needs'] as const
type T = ViewThread & { id: string; title: string; state: string; createdAt: string; updatedAt: string; closed?: { how: string; at: string; by: string; why?: string } }

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined); setAckEveryCard(() => false) })

function shapes(): Array<{ name: string; t: T }> {
  const out: Array<{ name: string; t: T }> = []
  for (const state of STATES) for (const [ak, a] of Object.entries(ANSWERS)) for (const read of [false, true]) for (const via of ['chat', 'follow-up']) for (const second of ['none', 'unanswered', 'answered']) for (const desc of ['none', 'own', 'older', 'isAnswer']) for (const closed of [false, true]) for (const acked of [false, true]) {
    const msgs: ViewMessage[] = [{ id: 'tm-q1', at: T0, text: 'where do the tomatoes go?', via, ...(via === 'chat' ? { readsNothing: true } : {}), answer: a, ...(read ? { readAt: a!.at } : {}) }]
    if (second === 'unanswered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the hedge?', via: 'chat', readsNothing: true })
    if (second === 'answered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the roses?', via: 'follow-up', answer: { text: 'Prune the roses after the frost.', at: '2026-12-09T11:01:00.000Z', part: true } })
    const t = {
      id: 'th-000000a11001', title: 'The north bed', state, createdAt: T0, updatedAt: T2, messages: msgs,
      ...(desc === 'own' ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}),
      // A summary older than the answer under it: the answer's earlier update (a history box with its own Acknowledge).
      ...(desc === 'older' ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:00:30.000Z', replyIs: 'reply' } : {}),
      ...(desc === 'isAnswer' ? { reply: a!.text, replyAt: a!.at, replyIs: 'reply' } : {}),
      // Closed by its node (finished): his unread words stay unread (a close of his reads them all).
      ...(closed ? { closed: { how: 'acked', at: T2, by: 'node', why: 'The beds are planted.' } } : {}),
      // He acknowledged it before the reply came.
      ...(acked ? { ackedAt: '2026-12-09T08:00:00.000Z' } : {}),
    } as T
    out.push({ name: `${state}${closed ? '+closed' : ''}${acked ? '+acked' : ''}/${ak}/${read ? 'read' : 'unread'}/${via}/${second}/${desc}`, t })
  }
  return out
}

const gatesOf = (t: T) => ({ replyCard: true, asked: false, held: false, known: false, needs: t.state === 'needs' && !t.closed, choice: false, letter: false })
const boxesOf = (t: T): CardBoxes => boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), t.state === 'needs' && !t.closed, NOW)
type Box = CardBoxes['open'][number]
/** An open box's words he has not read, as the card draws them: an unread entry's, or an exchange's reply for him (unreadReplyOf). */
const drawnUnread = (b: Box): boolean => !!b.text?.trim() && (b.entry ? true : !!b.exchange && unreadReplyOf(b.exchange))
/**
 * Every box kind, by name, and when an open one holds words he has not read: a new kind fails the type
 * check until placed here. An open earlier update (`history`) is an older summary he has not read (the
 * newest answer's `previous`, kept only while the description is unread). Never a decision's words.
 */
const UNREAD_OF: Record<BoxKind, (b: Box) => boolean> = {
  answer: drawnUnread, holding: drawnUnread, waiting: drawnUnread, opener: drawnUnread,
  update: (b) => (b.history ? !!b.text?.trim() : drawnUnread(b)),
  decision: () => false,
}
const unreadWords = (b: Box): boolean => UNREAD_OF[b.kind](b)

/** The card drawn without boxes, as ThreadCard draws it: its rows, their keys, and the card's own keys. */
function unboxed(t: T) {
  const card = cardView(t, new Set(), { reply: true })
  const g = gatesOf(t)
  const drawn = cardDrawn(card, g)
  const ackEach = entryAcks(t, { entries: drawn.entries.length, holding: drawn.holding.length, needs: g.needs })
  const own = cardAckPatch(t, card, g)
  const cardAck = cardAckDrawn(t, g, own) && showsAcknowledge(t) && !!own
  const every = everyCardAckSeen(t, drawn, { ackEach, decision: g.needs, cardAck })
  return { card, g, drawn, ackEach, cardAck, every }
}

describe('threads_ack_every_card: every card with unread words for him has an Acknowledge (generated threads)', () => {
  const all = shapes()
  for (const hold of [false, true]) {
    it(`a box with unread words carries its own Acknowledge, every state${hold ? ', threads_holding_ack in force' : ''}`, () => {
      setHoldingAckRead(() => (hold ? MOMENT : undefined)); setAckEveryCard(() => true)
      const loose: string[] = []
      let n = 0
      const kinds = new Set<string>()
      for (const { name, t } of all) for (const b of everyBoxAck(boxesOf(t)).open) {
        if (!unreadWords(b)) continue
        n++
        kinds.add(`${b.kind}${b.history ? '+history' : ''}${t.closed ? '+closed' : ''}`)
        if (!b.ack) loose.push(`${name}: ${b.kind}${b.history ? ' (earlier update)' : ''} box with unread words and no Acknowledge`)
      }
      expect(n).toBeGreaterThan(200)
      // The walk reaches a closed card's unread earlier update (an older summary under a newer answer).
      expect([...kinds]).toContain('update+history+closed')
      expect(loose).toEqual([])
    })

    it(`a card drawn without boxes: every unread word drawn has a key, its row's or the card's${hold ? ', threads_holding_ack in force' : ''}`, () => {
      setHoldingAckRead(() => (hold ? MOMENT : undefined)); setAckEveryCard(() => true)
      const loose: string[] = []
      let n = 0
      for (const { name, t } of all) {
        const { g, drawn, ackEach, cardAck, every } = unboxed(t)
        const unread = unreadDrawn(drawn, g.needs)
        if (!unread.length) continue
        n++
        const rowsKeyed = drawn.entries.every((e) => (g.needs && e.described) || entryAckDrawn(t, e, { ackEach, decision: g.needs })) && drawn.holding.every((h) => !unreadReplyOf(h) || holdAckDrawn(t, h, ackEach))
        // The card's key row is not drawn on a card waiting on his decision (its ask row answers it).
        if (!rowsKeyed && !cardAck && !(every && !g.needs)) loose.push(`${name}: unread words with no Acknowledge`)
        if (every) expect(every).toEqual(unread)
      }
      expect(n).toBeGreaterThan(200)
      expect(loose).toEqual([])
    })
  }

  // Only the keys this switch adds: a box's own Acknowledge that was there before keeps the server's rules
  // (a hand-off's read leaves its thread Waiting for the result: thread-answer-ack.ts ackOwedState).
  it('the keys it adds read words only: a thread not answered keeps its state and stays open; a closed one stays closed', () => {
    setHoldingAckRead(() => MOMENT); setAckEveryCard(() => true)
    let n = 0
    for (const { name, t } of all) {
      if (t.state === 'answered') continue
      const before = boxesOf(t).open
      const added = everyBoxAck(boxesOf(t)).open.filter((b, i) => b.ack && !before[i]!.ack)
      const seen = [...added.map((b) => b.ack!), ...(unboxed(t).every ?? [])]
      for (const s of seen) {
        const after = answersReadOn(t as unknown as OrgThread, [s], T2)
        if (!after) continue
        n++
        // One move is the server's own rule, not this key's: a read that leaves only a hand-off owed files the
        // thread Waiting for the task's result (as a box's own Acknowledge of its summary does) (thread-answer-ack.ts ackOwedState). Nothing else changes a state, and nothing closes.
        const handOff = t.messages.some((m) => !!m.answer?.handedTo?.length)
        if (!(handOff && t.state === 'working' && after.state === 'pending')) expect(after.state, name).toBe(t.state)
        expect(!!after.closed, name).toBe(!!t.closed)
      }
    }
    expect(n).toBeGreaterThan(20)
  })

  it('off: the boxes, the rows and the card read as before', () => {
    setHoldingAckRead(() => undefined); setAckEveryCard(() => false)
    for (const { t } of all) {
      const boxes = boxesOf(t)
      expect(everyBoxAck(boxes)).toBe(boxes)
      expect(unboxed(t).every).toBeNull()
      if (t.closed) expect(entryAcks(t, { entries: 1, holding: 0, needs: false })).toBe(false)
    }
  })
})

describe('threads_ack_every_card: every box kind is placed', () => {
  it('the guard names every box kind', () => {
    expect(Object.keys(UNREAD_OF).sort()).toEqual([...BOX_KINDS].sort())
  })
})

describe('threads_ack_every_card: the unit rules', () => {
  const working = { closed: undefined }
  const closed = { closed: { how: 'acked' } }
  it('a closed card\'s rows take their own Acknowledge only with the switch on', () => {
    setAckEveryCard(() => false)
    expect(entryAckDrawn(closed, { ackId: 'tm-q1' }, { ackEach: true, decision: false })).toBe(false)
    setAckEveryCard(() => true)
    expect(entryAckDrawn(closed, { ackId: 'tm-q1' }, { ackEach: true, decision: false })).toBe(true)
    expect(entryAcks({ ...closed, state: 'answered' }, { entries: 1, holding: 0, needs: false })).toBe(true)
  })
  it('beside a decision, an unread answer keeps its Acknowledge though the summary is that answer; the card\'s own words for the question have none', () => {
    const e = (text: string) => ({ key: 'tm-q1', kind: 'exchange', ackId: 'tm-q1', text, at: T1, described: true, exchange: { messages: [{ id: 'tm-q1' }], answer: { text: 'The bed is dug.', at: T1 } } }) as never
    const open = { state: 'needs' } as never, gates = { ackEach: true, decision: true }
    expect([entryAckDrawn(open, e('The bed is dug.'), gates), entryAckDrawn(open, e('Which bed?'), gates)]).toEqual([true, false])
    expect([e('The bed is dug.'), e('Which bed?')].map((x) => unreadDrawn({ entries: [x], holding: [] }, true).length)).toEqual([1, 0])
  })
  it('the card\'s key reads a node entry with no message to name, never a decision\'s question', () => {
    setAckEveryCard(() => true)
    const desc = { key: 'description', kind: 'description', text: 'The beds are planned for spring.', at: T1 } as never
    const decision = { key: 'description', kind: 'description', text: 'Which bed?', at: T1, described: true } as never
    expect(everyCardAckSeen(working, { entries: [desc], holding: [] }, { ackEach: true, decision: false, cardAck: false })).toEqual([{ id: 'description', at: T1 }])
    expect(everyCardAckSeen(working, { entries: [decision], holding: [] }, { ackEach: true, decision: true, cardAck: false })).toBeNull()
    expect(everyCardAckSeen(working, { entries: [desc], holding: [] }, { ackEach: true, decision: false, cardAck: true })).toBeNull()
    setAckEveryCard(() => false)
    expect(everyCardAckSeen(working, { entries: [desc], holding: [] }, { ackEach: true, decision: false, cardAck: false })).toBeNull()
  })
  // A sub-thread's card (PoppedThreadCard.tsx) draws its rows through ThreadReplyBody with ackEach =
  // unreadReplyAbove: the switch reaches its row keys through entryAckDrawn, as on the Threads card.
  it('a sub-thread card\'s row key: its unread follow-up reply has one, switch on or off; a closed one only where its rows say so', () => {
    setHoldingAckRead(() => undefined)
    const sub = (closed: boolean) => ({
      id: 'th-000000a11002', title: 'The herb spiral', state: 'working', createdAt: T0, updatedAt: T2,
      messages: [{ id: 'tm-h1', at: T0, text: 'is the thyme in?', via: 'follow-up', answer: { text: 'The thyme is in the top ring.', at: T1, part: true } }],
      ...(closed ? { closed: { how: 'acked', at: T2, by: 'node' } } : {}),
    }) as unknown as T
    const rowKeys = (t: T) => {
      const ackEach = unreadReplyAbove(t, NOW)
      return (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => entryAckDrawn(t, e, { ackEach, decision: false }))
    }
    for (const on of [false, true]) {
      setAckEveryCard(() => on)
      expect(rowKeys(sub(false)), `open, switch ${on}`).toEqual([true])
      // Closed: unreadReplyAbove counts no reply on a closed thread, so its rows draw no key of their own either way.
      expect(rowKeys(sub(true)).every((k) => !k), `closed, switch ${on}`).toBe(true)
    }
    // The switch is what lets a closed card's row draw its key once its rows say each reads alone.
    const closedEntry = { ackId: 'tm-h1' }
    setAckEveryCard(() => false)
    expect(entryAckDrawn(sub(true), closedEntry, { ackEach: true, decision: false })).toBe(false)
    setAckEveryCard(() => true)
    expect(entryAckDrawn(sub(true), closedEntry, { ackEach: true, decision: false })).toBe(true)
  })
  it('a card in For your information starts open with the switch on; a Working card out of it still starts folded', () => {
    setHoldingAckRead(() => undefined)
    const fyi = { group: 'read', stands: 'working', label: 'WIP' } as never
    const work = { group: 'working', label: 'WIP' } as never
    setAckEveryCard(() => false)
    expect(cardStartsFolded(fyi)).toBe(true)
    setAckEveryCard(() => true)
    expect(cardStartsFolded(fyi)).toBe(false)
    expect(cardStartsFolded(work)).toBe(true)
  })
})

describe('every Acknowledge key presses through the one stay path', () => {
  // A key that wrote around leave.patch (useLeaveCard.ts, the list's useAckStay update under it) would
  // read his words without the card greying in place with its Undo (2026-12-16: the stay is the promise
  // of every Acknowledge). `onClick={onAck}` is a key whose caller hands in the press (CardBoxFootAck,
  // OrgThreads.tsx: `onAck={() => void leave.patch(ackPatch)}`): its caller is checked the same way. `ackEachBox(leave, p)`
  // (CardAckAll.tsx) is one leave.patch, as a press on boxes.
  const dir = 'web/src/components/org'
  const KEY = /data-testid="org-thread(?:-entry)?-ack(?:-every)?"[^>]*?onClick=\{([^}]*)\}/g
  it('each key\'s press is leave.patch, or an onAck its caller builds from leave.patch', () => {
    const loose: string[] = []
    let n = 0
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.tsx'))) {
      const src = fs.readFileSync(`${dir}/${f}`, 'utf8')
      for (const m of src.matchAll(KEY)) {
        n++
        if (!/leave\.patch\(/.test(m[1]!) && m[1]!.trim() !== 'onAck') loose.push(`${f}: ${m[0].slice(0, 120)}`)
      }
      // The Acknowledge of a decision answers it, as his words do: it goes where an answer goes (decision-ack-every-kind-guard.test.ts).
      for (const m of src.replace(/<DecisionAckKey .*/g, '').matchAll(/onAck=\{([^}]*\})?[^}]*\}/g)) if (!/leave\.patch\(|\backEachBox\(leave,/.test(m[0])) loose.push(`${f}: onAck not through leave.patch: ${m[0].slice(0, 120)}`)
    }
    expect(fs.readFileSync(`${dir}/CardAckAll.tsx`, 'utf8')).toMatch(/function ackEachBox\(leave: [^)]*\): void \{\s*void leave\.patch\(p, /)
    expect(n).toBeGreaterThanOrEqual(6)
    expect(loose).toEqual([])
  })
})
