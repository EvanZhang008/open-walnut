/**
 * The live card's pure half (web/src/components/org/card-stream-model.ts, experiment
 * threads_card_stream): the words of each thread a turn's messages hold so far, by the server's own
 * pair rule; when the stored card takes their place (the stored thread holds a write made since the
 * turn began, or the turn's cards_read moved; never by comparing words); when a turn ends (a result, an error, or the session's status leaving running); which
 * threads being written a list lifts into sight, through its hold, and when they go back. Each
 * timing is proven by its path (the clock is a number passed in), never by a measured wait.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { cardStreamIn, END_WAIT_MS, LIFT_READ_MS, liveCardsOf, NEW_WATCH, nextLift, nextLiftAt, NO_LIFT, storedTookOver, turnTexts, watchStep, wroteSince } from '../../web/src/components/org/card-stream-model'
import { cardsReadOf, hearCardsRead, noteCardsRead, resetCardsReadForTest } from '../../web/src/components/org/cards-read'
import { liveAnswers, liveRowsThread } from '../../web/src/components/org/card-live-thread'
import { partAnswers } from '../../src/core/org/reply-part-answers'
import { listedNow } from '../../web/src/components/org/useThreadLists'
import { LiveStore } from '../../web/src/components/org/card-stream'
import { neverReadBlocks } from '../../web/src/stream/render-filter'
import { heldReplies } from '../../web/src/stream/sent-back'
import type { StreamingBlock } from '../../web/src/stream/stream-reducer'
import { CHECK_WAIT_MS, TURN_CARDS_WRITTEN_MS } from '../../src/core/org/reply-card-wait'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag'

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 9, min)).toISOString()
const thread = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: 'Garden bed', state: 'working', createdAt: at(0), updatedAt: at(1),
  messages: [{ id: `tm-${id}`, at: at(1), text: 'How deep should the bed be?', via: 'chat' as const }],
  ...extra,
}) as Parameters<typeof wroteSince>[0] & { id: string; closed?: string; queued?: Record<string, string[]> }

describe('the words of each thread so far', () => {
  it('a closed pair is not being written, an open one is; the turn read as one', () => {
    const first = [cardOpenLine(A), 'Forty centimetres.', cardTagLine(A)].join('\n')
    const second = ['Also:', cardOpenLine(B), 'A 15 m hose'].join('\n')
    expect([...liveCardsOf([first, second], false).values()]).toEqual([
      // Its end line came: no longer being written. Of what the line says the live side reads only that it ends the
      // matter (answered) over words that read on their own: `ends` (review r1, M3).
      { thread: A, words: 'Forty centimetres.', writing: false, ends: true },
      { thread: B, words: 'A 15 m hose', writing: true },
    ])
    // The turn ended: nothing is still being written.
    expect([...liveCardsOf([first, second], true).values()].map((c) => c.writing)).toEqual([false, false])
  })

  it('a pair split by a tool call is one thread\'s words, still being written until its line', () => {
    const before = [cardOpenLine(A), 'Let me measure.'].join('\n')
    expect(liveCardsOf([before, 'Forty centimetres.'], false).get(A)).toEqual({ thread: A, words: 'Let me measure.\n\nForty centimetres.', writing: true })
  })

  it('ends: only an answered or done line over words of its own, the turn\'s end rule for a full answer (review r1, M3)', () => {
    const words = (state?: string) => [cardOpenLine(A), 'Forty centimetres, edged with oak.', state ? cardTagLine(A, state as never) : ''].join('\n')
    expect(liveCardsOf([words('answered')], false).get(A)?.ends).toBe(true)
    expect(liveCardsOf([words('done')], false).get(A)?.ends).toBe(true)
    // A working or waiting line, or no line yet: today's set, whatever the words.
    for (const s of ['working', 'waiting', undefined]) expect(liveCardsOf([words(s)], false).get(A)?.ends, String(s)).toBeUndefined()
    // The thread's newest line decides, as the turn's end keeps the newest message's line for a thread two messages speak
    // for (reply-card.ts) and files that one (review r2, M-a): working then answered ends it, answered then working does not.
    expect(liveCardsOf([words('working'), cardTagLine(A)], true).get(A)?.ends).toBe(true)
    expect(liveCardsOf([words('answered'), cardTagLine(A, 'working')], true).get(A)?.ends).toBeUndefined()
    // Words and a working line in one message, the reply's answered line in the next, the turn still streaming: ends.
    expect(liveCardsOf([words('working'), `Checked the bed.\n${cardTagLine(A)}`], false).get(A)?.ends).toBe(true)
  })

  it('a reply with no opening line streams no card, and an opening with no words yet shows none', () => {
    expect(liveCardsOf(['Forty centimetres.\n' + cardTagLine(A)], false).size).toBe(0)
    expect(liveCardsOf([`Hi.\n${cardOpenLine(A)}\n`], false).size).toBe(0)
  })

  it('reads the main lane of the live turn only: a subagent\'s text and a finished turn are not its words', () => {
    const blocks = [
      { type: 'text', content: `${cardOpenLine(A)}\nOld turn words.\n${cardTagLine(A)}` },
      { type: 'text', content: `${cardOpenLine(B)}\nHelper words`, parentToolUseId: 'toolu_1' },
      { type: 'tool_call', toolUseId: 'toolu_2', name: 'Bash' },
      { type: 'text', content: `${cardOpenLine(A)}\nNew words` },
    ] as unknown as Parameters<typeof turnTexts>[0]['blocks']
    expect(turnTexts({ blocks }, 1)).toEqual([`${cardOpenLine(A)}\nNew words`])
  })
})

describe('the stored card takes their place once it holds the turn\'s write (2026-12-10 review, M4)', () => {
  // The turn began at TURN (LiveStore.turnAt, the server's clock); what the thread held before is older.
  const TURN = at(5)
  const answered = (min: number) => thread(A, { messages: [{ id: `tm-${A}`, at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty cm', at: at(min), part: true } }] })

  it('an answer written since the turn began, once the end line came; never while still written', () => {
    expect(storedTookOver({ writing: false }, answered(6), TURN)).toBe(true)
    expect(storedTookOver({ writing: true }, answered(6), TURN)).toBe(false)
    // The answer it held before the turn is no write of this turn.
    expect(storedTookOver({ writing: false }, answered(2), TURN)).toBe(false)
  })

  it('whatever the card looked like when first drawn: a new thread that came with its answer, a page that read the stream late', () => {
    // A card first drawn after the write (it came in the same refresh as its answer, or the tab read the
    // stream only after the end line) holds the write already: the words are never drawn.
    expect(storedTookOver({ writing: false }, answered(6), TURN)).toBe(true)
  })

  it('a description, or a line alone, written since the turn began', () => {
    expect(wroteSince(thread(A, { replyAt: at(6) }), TURN)).toBe(true)
    expect(wroteSince(thread(A, { latest: 'Bed dug', latest_at: at(6) }), TURN)).toBe(true)
    expect(wroteSince(thread(A, { replyAt: at(4), latest_at: at(3) }), TURN)).toBe(false)
  })

  it('a reply that repeats the words the thread holds is still its write (its own time)', () => {
    const same = thread(A, { messages: [{ id: `tm-${A}`, at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty cm', at: at(6), part: true } }] })
    expect(storedTookOver({ writing: false }, same, TURN)).toBe(true)
  })

  it('his message arriving mid-write is no write of the turn, nor the latest line it takes off (2026-12-10: the words went before the write)', () => {
    const atWork = thread(A, { state: 'working', messages: [...thread(A).messages, { id: 'tm-2', at: at(7), text: 'And the width?', via: 'chat' }] })
    expect(storedTookOver({ writing: false }, atWork, TURN)).toBe(false)
  })

  it('while his message the words answer has no answer, a TLDR or a description written in the turn is not their write (2026-12-23: the words were on no card for 0.7 s)', () => {
    // thread_create for his chat, called in the turn: the thread takes his message and the call's own TLDR.
    const opened = thread(A, { latest: 'Bed soil: not answered yet.', latest_at: at(6) })
    expect(wroteSince(opened, TURN)).toBe(true)
    expect(storedTookOver({ writing: false }, opened, TURN)).toBe(false)
    // So with the turn's own line stored before its answer.
    expect(storedTookOver({ writing: false }, thread(A, { state: 'answered', latest: 'Forty cm', latest_at: at(6) }), TURN)).toBe(false)
    // The answer, or the server's word that the turn's lines are written, ends the wait.
    const stored = { ...answered(7), latest: 'Forty cm', latest_at: at(6) } as typeof opened
    expect(storedTookOver({ writing: false }, stored, TURN)).toBe(true)
    expect(storedTookOver({ writing: false }, opened, TURN, 4, 5)).toBe(true)
    // A second message of his that waits behind the answered one never holds the words back.
    const next = { ...stored, messages: [...stored.messages, { id: 'tm-2', at: at(8), text: 'And the width?', via: 'chat' as const }] } as typeof opened
    expect(storedTookOver({ writing: false }, next, TURN)).toBe(true)
  })

  it('with no message of his, what the thread was opened with in the turn is not the words\' write; a later description is', () => {
    const own = (extra: Record<string, unknown>) => thread(A, { messages: [], createdAt: at(6), ...extra })
    expect(storedTookOver({ writing: false }, own({ latest: 'Pea net: going up.', latest_at: at(6) }), TURN)).toBe(false)
    expect(storedTookOver({ writing: false }, own({ latest: 'Pea net: going up.', latest_at: at(6), replyAt: at(7) }), TURN)).toBe(true)
  })

  it('no turn start known: nothing is its write', () => {
    expect(wroteSince(answered(6), '')).toBe(false)
  })
})

describe('the words wait for the server\'s write by the server\'s own bound (review round 2, L2)', () => {
  // The turn's end holds its lines for the Stop check (0.8 s), and up to 16 s more while a decision
  // line is written (reply-card-held.ts); the swap is the write itself, never a timer.
  const TURN = at(5)
  const before = thread(A)
  const written = thread(A, { messages: [{ id: `tm-${A}`, at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty cm', at: at(6), part: true } }] })

  it('the bound is the server\'s worst case, read from its constants', () => {
    expect(END_WAIT_MS).toBe(TURN_CARDS_WRITTEN_MS)
    expect(END_WAIT_MS).toBeGreaterThan(CHECK_WAIT_MS)
  })

  for (const ms of [CHECK_WAIT_MS, 5_000, 8_000]) {
    it(`a write ${ms} ms after the turn ended: the words stay until it, and the stored card is the same render`, () => {
      // Before the write: the end line came and nothing changed, so the words stay (the bound,
      // above, is past every one of these writes).
      expect(storedTookOver({ writing: false }, before, TURN, 4, 4)).toBe(false)
      // The write: its answer is in the data the same render reads.
      expect(storedTookOver({ writing: false }, written, TURN, 4, 4)).toBe(true)
      expect(storedTookOver({ writing: false }, written, TURN, 4, 5)).toBe(true)
    })
  }

  it('nothing for this thread: the server says the turn\'s lines are written, and the stored card stands', () => {
    expect(storedTookOver({ writing: false }, before, TURN, 4, 5)).toBe(true)
    // Never while the words are still being written.
    expect(storedTookOver({ writing: true }, before, TURN, 4, 5)).toBe(false)
  })

  it('the count is the session\'s own, by node; none for another session, and none on a card of a task below', () => {
    resetCardsReadForTest()
    const lists: never[][] = [[], []]
    noteCardsRead(lists[0]!, { 'sid-garden': 3, 'sid-other': 9 })
    noteCardsRead(lists[1]!, { 'sid-pond': 2 })
    expect(cardsReadOf({}, 'sid-garden'), 'a list read and not taken says nothing').toBe(0)
    hearCardsRead('task-garden', lists[0]!)
    hearCardsRead('task-pond', lists[1]!)
    expect(cardsReadOf({}, 'sid-garden')).toBe(3)
    expect(cardsReadOf({}, 'sid-pond')).toBe(2)
    expect(cardsReadOf({}, 'sid-new')).toBe(0)
    expect(cardsReadOf({}, undefined)).toBe(0)
    expect(cardsReadOf({ owner: { task_id: 'task-bed', title: 'Bed' } }, 'sid-garden')).toBe(0)
  })
})

describe('a turn\'s end: its result, its error, or its session no longer running', () => {
  const streaming = (texts: string[], completedLen = 0) => ({ isStreaming: true, completedLen, blocks: texts.map((content) => ({ type: 'text', content })) }) as unknown as Parameters<typeof watchStep>[1]
  const words = [cardOpenLine(A), 'Forty centimetres'].join('\n')

  it('streaming: the words, being written; the result: the same words, nothing written any more, and the wait starts', () => {
    const s1 = watchStep(NEW_WATCH, streaming([words]), 'running', 1)
    expect(s1.newTurn).toBe(true)
    expect(s1.cards!.get(A)).toMatchObject({ writing: true })
    const s2 = watchStep(s1.w, { ...streaming([words]), isStreaming: false }, 'idle', 2)
    expect(s2.ended).toBe(true)
    expect(s2.cards!.get(A)).toMatchObject({ words: 'Forty centimetres', writing: false })
    // Read again: nothing changes, nothing ends twice.
    expect(watchStep(s2.w, { ...streaming([words]), isStreaming: false }, 'idle', 3)).toMatchObject({ cards: null, ended: false })
  })

  it('a stop with no result: the status leaves running while the stream never ended, and no "Writing" is left', () => {
    const s1 = watchStep(NEW_WATCH, streaming([words]), 'running', 1)
    const s2 = watchStep(s1.w, streaming([words]), 'stopped', 2)
    expect(s2.ended).toBe(true)
    expect([...s2.cards!.values()].every((c) => !c.writing)).toBe(true)
    // The cache still says streaming: it stays ended until the session runs again.
    expect(watchStep(s2.w, streaming([words]), 'stopped', 3)).toMatchObject({ cards: null, ended: false })
    expect(watchStep(s2.w, streaming([words, 'next']), 'running', 4).newTurn).toBe(true)
  })

  it('a turn this page never saw stream shows nothing at its end (a mount after it)', () => {
    expect(watchStep(NEW_WATCH, { ...streaming([words]), isStreaming: false }, 'idle', 1).cards!.size).toBe(0)
  })
})

describe('a thread being written is lifted into sight, through the list\'s hold', () => {
  const away = false
  const reading = true
  const hidden = () => false

  it('away from the list it comes to the top; done, it stays its reading time, then goes back', () => {
    const s1 = nextLift(NO_LIFT, [A], away, hidden, 0)
    expect(s1.ids).toEqual([A])
    const s2 = nextLift(s1, [], away, hidden, 1000)
    expect(s2.ids).toEqual([A])
    expect(nextLiftAt(s2)).toBe(1000 + LIFT_READ_MS)
    expect(nextLift(s2, [], away, hidden, 1000 + LIFT_READ_MS).ids).toEqual([])
  })

  it('while he reads, nothing comes to the top and nothing lifted goes, however long', () => {
    expect(nextLift(NO_LIFT, [A], reading, hidden, 0).ids).toEqual([])
    const lifted = nextLift(NO_LIFT, [A], away, hidden, 0)
    const done = nextLift(lifted, [], reading, hidden, 1)
    expect(nextLift(done, [], reading, hidden, 1 + 10 * LIFT_READ_MS).ids).toEqual([A])
    // He leaves the list: its reading time counts from when its words were done.
    expect(nextLift(done, [], away, hidden, 1 + LIFT_READ_MS).ids).toEqual([])
  })

  it('one the list now draws in its place (he opened its fold) leaves the top at once: never drawn twice', () => {
    const lifted = nextLift(NO_LIFT, [A, B], away, hidden, 0)
    expect(nextLift(lifted, [A, B], reading, (id) => id === B, 1).ids).toEqual([A])
  })

  it('an unchanged step keeps its object, so the list does not draw again', () => {
    const s = nextLift(NO_LIFT, [A], away, hidden, 0)
    expect(nextLift(s, [A], away, hidden, 5)).toBe(s)
  })
})

describe('his message the words answer: the store\'s own rule, called (reply-part.ts partMessageIds; 2026-12-10 reviews, M2 and F2)', () => {
  const ids = (t: Parameters<typeof liveAnswers>[0], sid?: string) => liveAnswers(t, sid).map((m) => m.id)
  it('the newest of his with no answer or only holding words; none when the newest is answered', () => {
    const t = thread(A, { messages: [
      { id: 'tm-1', at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty.', at: at(2) } },
      { id: 'tm-2', at: at(3), text: 'And the width?', via: 'chat', answer: { text: 'On it.', at: at(4), interim: true } },
    ] })
    expect(ids(t)).toEqual(['tm-2'])
    expect(ids(thread(A, { messages: [{ id: 'tm-1', at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty.', at: at(2) } }] }))).toEqual([])
  })

  // 2026-12-06: his second question on the thread still waits in the queue while the turn answers
  // the first. The server says which of his messages still wait (`queued`, core/org/turn-queued.ts).
  const SID = 'sess-live-1'
  const ask = (id: string, min: number, answered = false) => ({ id, at: at(min), text: `Question ${id}`, via: 'chat' as const, ...(answered ? { answer: { text: 'Done.', at: at(min + 1) } } : {}) })

  it('two unanswered, the first taken: the words answer the first, never the one still waiting', () => {
    const t = thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 3)], queued: { [SID]: ['tm-2'] } })
    expect(ids(t, SID)).toEqual(['tm-1'])
    // Another session's queue says nothing of this one's turn.
    expect(ids(t, 'sess-other')).toEqual(['tm-2'])
  })

  it('three, the second taken: the second, whether the first was answered or not', () => {
    expect(ids(thread(A, { messages: [ask('tm-1', 1, true), ask('tm-2', 3), ask('tm-3', 5)], queued: { [SID]: ['tm-3'] } }), SID)).toEqual(['tm-2'])
    expect(ids(thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 3), ask('tm-3', 5)], queued: { [SID]: ['tm-3'] } }), SID)).toEqual(['tm-2'])
  })

  it('an older message an errored turn left unanswered is not grouped with the new one (the store files under its newest only)', () => {
    expect(ids(thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 3)] }), SID)).toEqual(['tm-2'])
  })

  it('none taken yet: no message of his is the one (the words are the node\'s own update: card-live-thread.ts)', () => {
    expect(ids(thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 3)], queued: { [SID]: ['tm-1', 'tm-2'] } }), SID)).toEqual([])
    // The earlier one answered, the newer still waiting: not the newer's box either.
    expect(ids(thread(A, { messages: [ask('tm-1', 1, true), ask('tm-2', 3)], queued: { [SID]: ['tm-2'] } }), SID)).toEqual([])
  })

  it('one the description answered since is not the one (it came before the thread\'s last write)', () => {
    expect(ids(thread(A, { messages: [ask('tm-1', 1)], replyAt: at(2) }), SID)).toEqual([])
  })

  // 2026-12-10 review 2, F2: the store's filing and the live grouping are one rule (reply-part.ts
  // partMessageIds), so each case runs on both sides and they give the same message ids. The store's
  // turn starts after what the last ended turn read (`after`); the page knows only the thread.
  const stored = (t: ReturnType<typeof thread>, after: string) => {
    const file = { version: 1, threads: [t] } as unknown as Parameters<typeof partAnswers>[0]
    const parts = partAnswers(file, [{ thread: A, part: 'Forty centimetres, edged with oak.', state: 'answered' }], () => true, { after, upTo: at(30) }, at(30))
    return parts.flatMap((p) => p.messages)
  }
  it('(a) the hand-off flow: his first question held ("on it"), his second answered; the result goes under the first on both sides', () => {
    const t = thread(A, { messages: [
      { id: 'tm-1', at: at(1), text: 'Order the oak edging?', via: 'chat', answer: { text: 'On it, handed to the yard task.', at: at(2), interim: true, part: true } },
      { id: 'tm-2', at: at(3), text: 'And the gravel?', via: 'chat', answer: { text: 'Two bags of gravel.', at: at(4), part: true } },
    ] })
    expect(stored(t, at(3))).toEqual(['tm-1'])
    expect(ids(t, SID)).toEqual(stored(t, at(3)))
  })
  it('(b) his first question held, a second one waiting: the turn answers the second only and the first keeps its holding words, on both sides', () => {
    const t = thread(A, { messages: [
      { id: 'tm-0', at: at(0), text: 'Is the bed dug?', via: 'chat', answer: { text: 'Dug and raked.', at: at(0), part: true } },
      { id: 'tm-1', at: at(1), text: 'Order the oak edging?', via: 'chat', answer: { text: 'On it.', at: at(2), interim: true, part: true } },
      { id: 'tm-2', at: at(9), text: 'How deep is the bed?', via: 'chat' },
    ] })
    expect(stored(t, at(1))).toEqual(['tm-2'])
    expect(ids(t, SID)).toEqual(stored(t, at(1)))
  })
  // 2026-12-11 (thread-card-live-box.spec.ts case 1): his second question came while the words of the
  // first were written, and the page held it one read before its queue row. With no answer on the
  // thread the rule takes his newest message, so for one frame the words sat in the second's box. A
  // message filed after the live words began, with no answer, is still waiting for the page (the
  // reply never saw it), whatever the queue read has said so far: the same ids as the store's.
  it('(c) his second question held before its queue row: the words stay under the first, on both sides', () => {
    const t = thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 6)] })
    // The store at the turn's end: the reply saw his first only (the second waited in the queue).
    const file = { version: 1, threads: [t] } as unknown as Parameters<typeof partAnswers>[0]
    const store = partAnswers(file, [{ thread: A, part: 'Forty centimetres, edged with oak.', state: 'answered' }], (_t, m) => m.id === 'tm-1', { upTo: at(30) }, at(30)).flatMap((p) => p.messages)
    expect(store).toEqual(['tm-1'])
    const page = (x: ReturnType<typeof thread>) => liveAnswers(x, SID, at(4)).map((m) => m.id)
    // Held, its queue row not read yet.
    expect(page(t)).toEqual(store)
    // Its queue row read: the same.
    expect(page({ ...t, queued: { [SID]: ['tm-2'] } })).toEqual(store)
    // Filed before the words began (the message the turn was started for): it is the one.
    expect(liveAnswers(thread(A, { messages: [ask('tm-1', 1), ask('tm-2', 3)] }), SID, at(4)).map((m) => m.id)).toEqual(['tm-2'])
    // His only open message, filed after the words began (a chat send is filed as its turn runs): the turn's.
    expect(liveAnswers(thread(A, { messages: [ask('tm-0', 0, true), ask('tm-1', 6)] }), SID, at(4)).map((m) => m.id)).toEqual(['tm-1'])
  })
  // 2026-12-12 (thread-answer-earlier.ts): a full answer also goes under each earlier message of his with no
  // answer at all that came after the thread's last full reply (one an earlier turn read, one a merge brought
  // in), and the live card draws it there too, so the card while the words stream is the stored one.
  it('(d) an earlier message with no answer, newer than the last full reply: the words go under it on both sides', () => {
    const msgs = [
      { id: 'tm-1', at: at(1), text: 'How deep is the bed?', via: 'chat', answer: { text: 'Forty centimetres.', at: at(2), part: true } },
      { id: 'tm-2', at: at(3), text: 'Which edging?', via: 'chat' },
      { id: 'tm-3', at: at(5), text: 'Order the oak?', via: 'chat', answer: { text: 'On it.', at: at(6), interim: true, part: true } },
    ]
    // `ends`: the reply holds the thread's answered line (card-stream-model.ts LiveCard.ends), as the store's part is.
    const full = (x: Parameters<typeof liveAnswers>[0]) => liveAnswers(x, SID, undefined, true).map((m) => m.id)
    const t = thread(A, { messages: msgs })
    expect(stored(t, at(5))).toEqual(['tm-2', 'tm-3'])
    expect(full(t)).toEqual(stored(t, at(5)))
    // Answered by the description since (M2 repro C): not owed, on both sides.
    const described = thread(A, { messages: msgs, reply: 'Oak edging, forty centimetres deep.', replyAt: at(4), reply_by: 'task:garden' })
    expect(stored(described, at(5))).toEqual(['tm-3'])
    expect(full(described)).toEqual(stored(described, at(5)))
    // Brought in by a merge after that description: owed again, on both sides.
    const merged = thread(A, { messages: msgs.map((m) => (m.id === 'tm-2' ? { ...m, arrivedAt: at(7) } : m)), reply: 'Oak edging, forty centimetres deep.', replyAt: at(4), reply_by: 'task:garden' })
    expect(stored(merged, at(5))).toEqual(['tm-2', 'tm-3'])
    expect(full(merged)).toEqual(stored(merged, at(5)))
  })
  // Review r1, M3: before the answered line (a working turn, or one whose line has not come), the words go where every working
  // turn's go: never under the owed message, so their top edge does not move; once the answered line is in the reply, the set is
  // the store's, so the live card equals the stored one at the turn's end. The one move is at that line.
  it('(e) before the answered line the owed message takes no words; from it on, the store\'s set', () => {
    const t = thread(A, { messages: [
      { id: 'tm-1', at: at(1), text: 'How deep is the bed?', via: 'chat', answer: { text: 'Forty centimetres.', at: at(2), part: true } },
      { id: 'tm-2', at: at(3), text: 'Which edging?', via: 'chat' },
      { id: 'tm-3', at: at(5), text: 'Order the oak?', via: 'chat', answer: { text: 'On it.', at: at(6), interim: true, part: true } },
    ] })
    const file = { version: 1, threads: [t] } as unknown as Parameters<typeof partAnswers>[0]
    const storedAs = (state: 'working' | 'answered') => partAnswers(file, [{ thread: A, part: 'Oak edging, forty centimetres deep, ordered from the yard.', state }], () => true, { after: at(5), upTo: at(30) }, at(30)).flatMap((p) => p.messages)
    const drawn = (ends: boolean) => liveRowsThread(t as never, { at: at(10), ends }, SID).t.messages.filter((m) => m.answer?.at === at(10)).map((m) => m.id)
    // A working line (or none yet): the turn's end files the words under the held one only, and so does the live card.
    expect(storedAs('working')).toEqual(['tm-3'])
    expect(drawn(false)).toEqual(storedAs('working'))
    // The answered line: also under the owed one, on both sides.
    expect(storedAs('answered')).toEqual(['tm-2', 'tm-3'])
    expect(drawn(true)).toEqual(storedAs('answered'))
  })
})

describe('the switch', () => {
  const on = { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true }
  it('in force only with the reply as the card in force too', () => {
    expect(cardStreamIn({ ...on, threads_card_stream: true })).toBe(true)
    // Threads on (inferred from its parts) turns on every part in its set: each switch is held off here by name.
    expect(cardStreamIn({ ...on, threads_card_stream: false })).toBe(false)
    // The reply as the card comes with Threads: an old off of it is not read.
    expect(cardStreamIn({ threads: true, threads_card_stream: true, threads_reply_is_card: false })).toBe(true)
    expect(cardStreamIn({ threads: false, threads_card_stream: true })).toBe(false)
  })
})

describe('a card never shows words he never reads in the chat (a reply sent back or held for its language, a retried response)', () => {
  const block = (content: string, msgId: string): StreamingBlock => ({ type: 'text', content, msgId })
  const first = block([cardOpenLine(A), 'The bed is forty centimetres deep.'].join('\n'), 'm1')
  const rewrite = block([cardOpenLine(A), '\u82b1\u575b\u6df1\u56db\u5341\u5398\u7c73\u3002'].join('\n'), 'm2')
  const words = (blocks: StreamingBlock[], sentBack: ReadonlySet<string>, script: 'han' | null, isStreaming = true) => {
    const s = { blocks, completedLen: 0, isStreaming }
    // As the card reads them (card-stream.ts): the chat's own rule.
    const unshown = neverReadBlocks(blocks, { sentBackMsgIds: sentBack, held: heldReplies(blocks, isStreaming, script) })
    return [...watchStep(NEW_WATCH, s, 'running', 0, unshown).cards!.values()].map((c) => c.words)
  }

  // 2026-12-05, real use: an interim message before the tool calls, then the final reply, each opening A.
  it('a later message of the turn that opens A again adds to A: the old words stay, the final reply\'s grow below them', () => {
    const interim = block([cardOpenLine(A), 'Measuring the bed now.', cardTagLine(A, 'working')].join('\n'), 'm1')
    expect(words([interim, block(cardOpenLine(A), 'm2')], new Set(), null)).toEqual(['Measuring the bed now.'])
    expect(words([interim, block([cardOpenLine(A), 'The bed is forty'].join('\n'), 'm2')], new Set(), null)).toEqual(['Measuring the bed now.\n\nThe bed is forty'])
    expect(words([interim, block([cardOpenLine(A), 'The bed is forty centimetres deep.', cardTagLine(A)].join('\n'), 'm2')], new Set(), null)).toEqual(['Measuring the bed now.\n\nThe bed is forty centimetres deep.'])
  })

  it('a later message with words and A\'s line but no opening: the words above the line are A\'s (review r5, F1)', () => {
    const interim = block([cardOpenLine(A), 'Measuring the bed now.', cardTagLine(A, 'working')].join('\n'), 'm1')
    expect(words([interim, block('The bed is forty', 'm2')], new Set(), null)).toEqual(['Measuring the bed now.'])
    expect(words([interim, block(['The bed is forty centimetres deep.', cardTagLine(A)].join('\n'), 'm2')], new Set(), null)).toEqual(['Measuring the bed now.\n\nThe bed is forty centimetres deep.'])
  })

  it('a reply the turn-end check sent back leaves the card, and its rewrite streams there', () => {
    expect(words([first], new Set(), null)).toEqual(['The bed is forty centimetres deep.'])
    expect(words([first], new Set(['m1']), null)).toEqual([])
    // Test data: the rewrite in his language ("The bed is forty centimetres deep.").
    expect(words([first, rewrite], new Set(['m1']), null)).toEqual(['\u82b1\u575b\u6df1\u56db\u5341\u5398\u7c73\u3002'])
  })

  it('a response cut off and retried: its half stays on the card until the retry writes, then the retry\'s words are the card\'s', () => {
    const failed: StreamingBlock = { ...block([cardOpenLine(A), 'The bed is forty'].join('\n'), 'm1'), stays: true } as StreamingBlock
    const notice: StreamingBlock = { type: 'system', variant: 'error', message: 'The response stopped; retrying.', uuid: 'n1' }
    const wordsOf = (retry: StreamingBlock) => {
      const s = { blocks: [failed, notice, retry], completedLen: 0, isStreaming: true }
      return [...watchStep(NEW_WATCH, s, 'running', 0, neverReadBlocks(s.blocks)).cards!.values()].map((c) => c.words)
    }
    expect(wordsOf(block(cardOpenLine(A), 'm2'))).toContain('The bed is forty')
    expect(wordsOf(block([cardOpenLine(A), 'The bed is forty centimetres deep.', cardTagLine(A)].join('\n'), 'm2'))).toEqual(['The bed is forty centimetres deep.'])
  })

  it('a streaming reply not yet read in his language is held off the card as the chat holds it', () => {
    expect(words([first], new Set(), 'han')).toEqual([])
    // Test data: "The bed is forty centimetres deep; water it every morning, and add compost in spring."
    const zh = '\u82b1\u575b\u6df1\u56db\u5341\u5398\u7c73\uff0c\u6bcf\u5929\u65e9\u4e0a\u6d47\u6c34\uff0c\u6625\u5929\u518d\u52a0\u4e00\u5c42\u5806\u80a5\u3002'
    // Long enough for the check to read it as his language (reply-language-live.ts SHOW_MIN_WORDS).
    expect(words([block([cardOpenLine(A), zh + zh].join('\n'), 'm3')], new Set(), 'han')).toEqual([zh + zh])
  })
})

describe('a card being written stays in the list it is in (2026-12-10 brief, A2 item 5)', () => {
  // His follow-up on a read card: the stored thread is the node's move now (working, his message
  // waiting), which alone takes it out of his list until the stored reply lands (thread-view.ts shownToHim).
  const NOW = Date.parse(at(12))
  const followed = thread(A, { state: 'working', updatedAt: at(10), messages: [
    { id: 'tm-1', at: at(1), text: 'How deep should the bed be?', via: 'chat', answer: { text: 'Forty centimetres.', at: at(2), part: true }, readAt: at(3) },
    { id: 'tm-2', at: at(10), text: 'And the width?', via: 'chat' },
  ] })
  const other = thread(B, { state: 'needs', updatedAt: at(11) })
  const list = [other, followed] as unknown as Parameters<typeof listedNow>[0]
  const ids = (writing: string[], l = list) => listedNow(l, NOW, new Set(writing)).map((t) => t.id)
  it('its stored state alone hides it; from its first words until the hand-over it is listed, in the place the list holds it', () => {
    expect(ids([])).toEqual([B])
    expect(ids([A])).toEqual([B, A])
    expect(ids([A], [...list].reverse())).toEqual([A, B])
  })
  it('the list keeps it after its end line too, until the stored card takes the words (the store\'s held cards, not only the ones being written)', () => {
    const store = new LiveStore()
    store.begin(NOW)
    store.put(new Map([[A, { thread: A, words: 'Forty centimetres.', writing: true }]]))
    expect([store.idsKey(), store.heldKey()]).toEqual([A, A])
    store.put(new Map([[A, { thread: A, words: 'Forty centimetres.', writing: false }]]))
    expect([store.idsKey(), store.heldKey()]).toEqual(['', A])
    expect(ids(store.heldKey().split(' '))).toEqual([B, A])
  })
  it('a closed or snoozed card is not brought back by its words', () => {
    expect(ids([A], [other, { ...followed, closed: { at: at(11), by: 'human' } }] as never)).toEqual([B])
    expect(ids([A], [other, { ...followed, snoozed: { until: at(60) } }] as never)).toEqual([B])
  })
})
