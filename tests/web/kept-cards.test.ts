/**
 * Only an Acknowledge folds a chat card (web/src/components/sessions/kept-cards.ts): a turn's "Worked for" fold
 * never takes its newest card of a thread. A card that asks a question while its turn still runs must stay in the
 * chat after an answer is chosen on it, and must not be folded as short words on the way.
 */
import { describe, expect, it } from 'vitest'
import { cardRowsOf, liveCardKeys, turnCards, type CardReply } from '../../web/src/components/sessions/kept-cards'
import { cardsOut, olderFolded, rowTimes, type CardView } from '../../web/src/components/sessions/card-rows'
import { saidKeysOf } from '../../web/src/components/sessions/chat-card-stored-reply'
import { cardThreadsOf, filedOn, partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { turnReplyRows } from '../../src/core/org/turn-wrote'
import { joinTurnWords } from '../../src/lib/card-turn-join'
import { joinsQuiet, type PlaceRead } from '../../web/src/components/sessions/fold-rows'
import { cardOpenLine, CARD_STATES } from '../../src/lib/card-tag'
import { status5Of } from '../../src/core/org/thread-status5'

const BULBS = 'th-00000000cf01', HOSE = 'th-00000000cf02'
const reply = (id: string, state: string, words: string, more = ''): CardReply => ({ words, lines: `${cardOpenLine(id)}\n<walnut-card thread="${id}" state="${state}"${more} latest="Garden news"/>` })
/** What a line says that asks nothing of him. */
const QUIET = ' needs="nothing"'
const kept = (...replies: CardReply[]) => [...turnCards(replies.map((r, i) => [i, r] as const)).newest].sort()

describe('the turn\'s fold leaves its cards', () => {
  it.each(CARD_STATES.filter((s) => s !== 'working' && s !== 'waiting'))('a card in state %s, words after it or not', (state) => {
    expect(kept(reply(BULBS, state, 'Plant them on Saturday.'), { words: 'All done.', lines: '' })).toEqual([0])
  })
  it('bare holding words whose line says they ask nothing fold; without that, or with words that say more, they stay', () => {
    expect(kept(reply(BULBS, 'working', 'On it.', QUIET))).toEqual([])
    expect(kept(reply(BULBS, 'working', 'On it.'))).toEqual([0])
    expect(kept(reply(BULBS, 'working', '**The bed is dug.** The soil is dry a hand deep, so I water it before the bulbs go in.', QUIET))).toEqual([0])
  })
  it('a card the turn writes again below: the newest one, each thread its own', () => {
    expect(kept(reply(BULBS, 'answered', 'Plant them Saturday.'), reply(HOSE, 'answered', 'The hose is mended.'), reply(BULBS, 'answered', 'Plant them on Saturday morning.'))).toEqual([1, 2])
  })
  it('a later line with no words of its own is no card: the card above it stays', () => {
    const done = `<walnut-card thread="${BULBS}" state="done" latest="Planted"/>`
    const card = reply(BULBS, 'answered', 'Plant them on Saturday.'), hose = reply(HOSE, 'answered', 'The hose is mended.')
    const lines = `${hose.lines}\n${done}`
    expect(kept(card, { words: hose.words, lines })).toEqual([0, 1])
    expect(kept(card, { words: hose.words, lines, written: `${cardOpenLine(HOSE)}\n${hose.words}\n<walnut-card thread="${HOSE}" state="answered" latest="Garden news"/>\n${done}` })).toEqual([0, 1])
  })
  it('two bare parts in one reply fold as one does, read as written or by its lines', () => {
    const part = (id: string, words: string) => `${cardOpenLine(id)}\n${words}\n<walnut-card thread="${id}" state="working"${QUIET} latest="Garden news"/>`
    const lines = [BULBS, HOSE].map((id) => `${cardOpenLine(id)}\n<walnut-card thread="${id}" state="working"${QUIET} latest="Garden news"/>`).join('\n')
    const words = 'On it.\n\nOn it too.'
    expect(kept({ words, lines })).toEqual([])
    expect(kept({ words, lines, written: `${part(BULBS, 'On it.')}\n\n${part(HOSE, 'On it too.')}` })).toEqual([])
  })
  it('a reply with no card line is no card', () => { expect(kept({ words: 'The hose is mended.', lines: '' })).toEqual([]) })
  it('no kind of turn folds a card row', () => {
    for (const turn of ['hidden', 'answered', 'open'] as const) for (const words of ['onTheWay', 'stands'] as const) for (const beforeAnswer of [true, false]) {
      const row: PlaceRead = { role: 'reads', turn, personStart: false, labelled: false, beforeAnswer, afterPerson: false, words, beforeEnd: true }
      expect(joinsQuiet({ ...row, card: true })).toBe(false)
    }
  })
})

/** 2026-12-26: three answers of one stretch, none read, and the two older ones went into "Worked for": nothing said which one the newest card's "Needs you" was about. */
describe('an older card of a thread, by what the server says of its reply', () => {
  const NEWS = ['The first bed is dug.', 'The second bed is too wet to dig.', 'The third bed waits for dry weather.']
  const T0 = Date.parse('2026-12-26T08:00:00.000Z'), at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
  type Filed = { id: string; turnAt?: string; replies?: string[] }
  type Row = { role: 'user' | 'assistant'; msgId: string; text: string; timestamp: string; hidden?: string; thread?: Filed; within?: Filed[] }
  type Stored = { id: string; text: string; at: string; acted?: boolean; ask?: boolean; note?: boolean }
  type Part = readonly [sec: number, words: string]
  /** The turns' rows as the server gives them, its own function placing each turn's end on the turn's last reply (the ones above it have what it filed in `within`), and what the store keeps of each turn: one reply, its parts joined. */
  const served = (...turns: Array<readonly Part[]>) => {
    const rows: Row[] = [], stored: Stored[] = [], shapes: number[][] = []
    for (const [n, parts] of turns.entries()) {
      const from = rows.push({ role: 'user', msgId: `u${n}`, text: 'How are the beds?', timestamp: at(parts[0]![0] - 5) }) - 1
      for (const [sec, words] of parts) rows.push({ role: 'assistant', msgId: `m${sec}`, text: words, timestamp: at(sec), hidden: reply(BULBS, 'answered', words).lines, thread: { id: BULBS } })
      const end = parts.at(-1)![0] + 1
      const id = `rp-00000000cf0${n}`, filed: Filed = { id: BULBS, turnAt: at(end), replies: [id] }
      for (const i of turnReplyRows(rows, [{ atMs: T0 + end * 1000, value: 0, row: rows.at(-1)!.msgId }], { fromStart: true }).keys()) rows[i] = { ...rows[i]!, thread: filed }
      for (let i = from + 1; i < rows.length - 1; i++) rows[i] = { ...rows[i]!, within: [filed] }
      stored.push({ id, text: joinTurnWords(parts.map((p) => p[1])).words, at: at(end) })
      shapes.push(rows.slice(from).map((_, k) => from + k))
    }
    return { rows, stored, shapes }
  }
  const threadOf = (stored: readonly Stored[]) => {
    const replies = stored.map((r, i) => ({ id: r.id, name: `A${i + 1}`, kind: r.ask ? 'ask' : r.note ? 'update' : 'answer', text: r.text, at: r.at, filedAt: r.at, placed: true, from: r.ask ? 'ask' : r.note ? 'summary' : 'answer', ...(r.ask ? { options: ['Dig', 'Wait'] } : {}), ...(r.acted ? { acted: { at: at(9_000), how: 'ack' } } : {}) }))
    const t = { id: BULBS, title: 'Beds', titled: true, state: stored.some((r) => r.ask) ? 'needs' : 'answered', tno: 1, by: 'agent', createdAt: at(-60), updatedAt: at(8_000), messages: [{ id: 'tm-00000000cf01', at: at(-60), text: 'How are the beds?', via: 'chat', by: 'human', readsNothing: true, req: 1, round: 'A', replies }] }
    return { ...t, status5: status5Of(t as never, T0 + 10_000_000) }
  }
  /** One chat opened, its turns read as one stretch (nothing of his between them): each call draws it with the threads as given, and gives the words of the cards no fold takes. */
  const opened = ({ rows, shapes }: Pick<ReturnType<typeof served>, 'rows' | 'shapes'>, view: Partial<CardView> = {}) => {
    const messages = rows as never as Parameters<typeof olderFolded>[1]
    const cards = cardRowsOf([shapes.flat()], new Set(rows.keys()), (g) => (rows[g]!.hidden ? { words: rows[g]!.text, lines: rows[g]!.hidden!, ...rowTimes(messages[g]!) } : null))
    const v: CardView = { idOf: (g) => rows[g]?.msgId, stay: new Set(), out: new Set(), inView: () => false, running: () => false, gone: () => undefined, ...view }
    return (threads: readonly object[] | null, now: Partial<CardView> = {}) => [...cardsOut(cards, olderFolded(cards.older, messages, threads as never), { ...v, ...now })].sort((x, y) => x - y).map((g) => rows[g]!.text)
  }
  const outOfFold = (chat: Pick<ReturnType<typeof served>, 'rows' | 'shapes'>, stored: readonly Stored[] | null) => opened(chat)(stored && [threadOf(stored)])
  const turns = served(...NEWS.map((w, i) => [[600 * i, w]] as const))

  it('what he has not read stays, whichever ones he read of three turns', () => {
    for (let read = 0; read < 8; read++) {
      const stored = turns.stored.map((r, i) => ({ ...r, acted: !!(read & (1 << i)) }))
      expect(outOfFold(turns, stored), `read: ${read.toString(2)}`).toEqual(NEWS.filter((_, i) => i === 2 || !stored[i]!.acted))
    }
  })
  it.each([5, 50, 65, 600])('several cards of one turn, %i s apart, which the store keeps as one reply: all stay until he read it', (gap) => {
    const one = served(NEWS.map((w, i) => [gap * i, w] as const))
    expect(one.rows.map((r) => !!r.thread?.turnAt), 'the server says the turn\'s end on its last reply alone').toEqual([false, false, false, true])
    expect(outOfFold(one, one.stored)).toEqual(NEWS)
    expect(outOfFold(one, one.stored.map((r) => ({ ...r, acted: true })))).toEqual([NEWS[2]])
  })
  // After a reload the threads can be read before the rows are drawn. A card with a reply on it must still stay out of the "Sent 1 message" fold, or the reply's words are hidden with it.
  describe('one that holds what he said stays: only his Acknowledge folds a card', () => {
    const read = turns.stored.map((r) => ({ ...r, acted: true }))
    const said = (m: object) => { const t = threadOf(read); return { ...t, messages: [...t.messages, { id: 'tm-00000000cf02', at: at(3_000), text: 'And the roses?', via: 'follow-up', by: 'human', ...m }] } }
    const FIRST = [NEWS[0], NEWS[2]]
    it.each([
      ['his Reply, naming the reply', { replyTo: { thread: BULBS, id: 'rp-00000000cf00' } }, FIRST],
      ['his Reply, naming the card', { fromCard: at(0) }, FIRST],
      ['words he typed in the chat itself', { via: 'chat', replyTo: { thread: BULBS, id: 'rp-00000000cf00' } }, [NEWS[2]]],
      ['a Reply on the newest', { replyTo: { thread: BULBS, id: 'rp-00000000cf02' } }, [NEWS[2]]],
    ] as const)('%s', (_n, m, out) => { expect(opened(turns)([said(m)])).toEqual(out) })
    it('his Reply that opened a thread after this one closed', () => {
      const next = { id: 'th-00000000cf09', title: 'Roses', follows: BULBS, messages: [{ id: 'tm-00000000cf03', at: at(3_000), text: 'And the roses?', via: 'follow-up', replyTo: { thread: BULBS, id: 'rp-00000000cf00' } }] }
      expect(opened(turns)([threadOf(read), next])).toEqual(FIRST)
    })
    it('his pick on a question', () => {
      const t = threadOf([{ ...read[0]!, ask: true }, ...read.slice(1)]), m = t.messages[0]!
      const by = (how: string) => ({ ...t, status5: { ...t.status5, messages: { ...t.status5.messages, 'rp-00000000cf00': 'acknowledged' } }, messages: [{ ...m, replies: m.replies.map((r, i) => (i ? r : { ...r, acted: { at: at(9_000), how } })) }] })
      expect(opened(turns)([by('choice')])).toEqual(FIRST)
      expect(opened(turns)([by('ack')])).toEqual([NEWS[2]])
    })
  })
  it('a question that still waits on him stays', () => {
    expect(outOfFold(served([[0, NEWS[0]!]], [[600, NEWS[1]!]]), [{ ...turns.stored[0]!, ask: true }, { ...turns.stored[1]!, note: true, acted: true }])).toEqual(NEWS.slice(0, 2))
  })
  describe('the same words again', () => {
    const AGAIN = { 'the very words': NEWS[0]!, 'a paragraph more': `${NEWS[0]}\n\nIt is warm.`, 'a sentence more': `${NEWS[0]} It is warm.` }
    it.each(Object.entries(AGAIN).flatMap(([name, words]) => [10, 90].map((gap) => [name, gap, words] as const)))('%s, by one turn %i s later: one card, at every moment', (_n, gap, words) => {
      const one = served([[0, NEWS[0]!], [gap, words]])
      expect(outOfFold(one, one.stored), 'filed').toEqual([words])
      expect(outOfFold(one, null), 'the threads not read yet').toEqual([words])
      const filing = { ...one, rows: one.rows.map(({ within: _w, ...r }) => (r.thread ? { ...r, thread: { id: BULBS } } : r)) }
      expect(outOfFold(filing, []), 'its end not filed yet').toEqual([words])
    })
    it('by two turns: two replies, both his to read, so both stay', () => {
      for (const gap of [20, 600]) { const two = served([[0, NEWS[0]!]], [[gap, NEWS[0]!]]); expect(outOfFold(two, two.stored)).toEqual([NEWS[0], NEWS[0]]) }
    })
  })
  it('what is not known stays: the threads not read yet, a thread the chat does not hold, words no reply keeps', () => {
    expect(outOfFold(turns, null)).toEqual(NEWS)
    expect(outOfFold(turns, [])).toEqual(NEWS)
    expect(outOfFold(turns, [{ ...turns.stored[2]!, acted: true }])).toEqual(NEWS)
  })
  it('rows from before the ids: a turn\'s last card is found by the very time it was filed, one above it by nothing, so it stays', () => {
    const before = (chat: ReturnType<typeof served>) => ({ ...chat, rows: chat.rows.map(({ within: _w, ...r }) => (r.thread ? { ...r, thread: { id: r.thread.id, ...(r.thread.turnAt ? { turnAt: r.thread.turnAt } : {}) } } : r)) })
    const over = (stored: readonly Stored[]) => stored.map((r) => ({ ...r, acted: true }))
    expect(outOfFold(before(turns), over(turns.stored))).toEqual([NEWS[2]])
    const one = served(NEWS.map((w, i) => [5 * i, w] as const))
    expect(outOfFold(before(one), over(one.stored))).toEqual(NEWS)
  })
  describe('with no word of the reply itself', () => {
    const gone = () => true, elsewhere = () => false
    it('a thread no task holds any more is over: closed ones go after a week, and its cards never come back out for good', () => {
      expect(opened(turns)([], { gone })).toEqual([NEWS[2]])
      expect(opened(turns)(null, { gone }), 'not before the threads are read').toEqual(NEWS)
    })
    it('one in another task, one that moved there, and one the server has said nothing of yet stay', () => {
      expect(opened(turns)([], { gone: elsewhere })).toEqual(NEWS)
      expect(opened(turns)([])).toEqual(NEWS)
      expect(opened(turns)([{ id: BULBS, title: 'Beds', movedTo: { task: 'node-other' }, messages: [] }], { gone })).toEqual(NEWS)
    })
    it('a thread its turn opens is filed when that turn ends: not found before, it is not gone, then or after', () => {
      const draw = opened(turns)
      expect(draw([], { gone, running: () => true })).toEqual(NEWS)
      expect(draw([], { gone })).toEqual(NEWS)
    })
    it('a server that says no statuses: the newest card alone, as before there were any; two of one turn that say the same stay one', () => {
      const { status5: _s, ...bare } = threadOf(turns.stored)
      expect(opened(turns)([bare])).toEqual([NEWS[2]])
      const two = served([[0, NEWS[0]!], [10, NEWS[0]!]]), { status5: _t, ...one } = threadOf(two.stored)
      expect(opened(two)([one])).toEqual([NEWS[0]])
    })
  })
  describe('the threads are read after the chat is drawn', () => {
    const THROUGH = [threadOf(turns.stored.map((r) => ({ ...r, acted: true })))]
    /** He sees the row of the second card. */
    const inView = (g: number) => turns.rows[g]!.text === NEWS[1]
    it.each([['handled', THROUGH, {}], ['gone', [], { gone: () => true }]] as const)('%s: a card he sees stays, one out of his sight folds', (_n, threads, now) => {
      const draw = opened(turns, { inView })
      expect(draw(null)).toEqual(NEWS)
      expect(draw(threads, now)).toEqual(NEWS.slice(1))
      expect(draw(threads, { ...now, inView: () => false }), 'and stays once he has scrolled on').toEqual(NEWS.slice(1))
      expect(opened(turns, { inView })(threads, now), 'opened again, it is in the fold from the first draw').toEqual([NEWS[2]])
    })
    it('where a thread lives is answered later still: the same then', () => {
      const draw = opened(turns, { inView })
      draw(null)
      expect(draw([])).toEqual(NEWS)
      expect(draw([], { gone: () => true, inView: () => false }), 'the cards above it grew meanwhile and took it out of his sight').toEqual(NEWS.slice(1))
    })
    it('one he reads while the chat is open stays, in his sight or not', () => {
      const draw = opened(turns)
      expect(draw([threadOf(turns.stored)])).toEqual(NEWS)
      expect(draw(THROUGH)).toEqual(NEWS)
    })
    it('a card he sees that a later one says again is still one card', () => {
      const one = served([[0, NEWS[0]!], [10, `${NEWS[0]} It is warm.`]])
      const draw = opened(one, { inView: () => true, out: new Set(['m0']) })
      expect(draw([threadOf(one.stored)])).toEqual([`${NEWS[0]} It is warm.`])
    })
  })
  it('live, every card stays that is no copy of a later one of its own turn', () => {
    const live = (...said: Array<[words: string, turn: number]>) => [...liveCardKeys(said.map(([words, turn], i) => [i, { ...reply(BULBS, 'answered', words), turn }] as const))].sort()
    expect(live([NEWS[0]!, 0], [NEWS[1]!, 0], [NEWS[2]!, 1])).toEqual([0, 1, 2])
    expect(live([NEWS[0]!, 0], [`${NEWS[0]} It is warm.`, 0])).toEqual([1])
    expect(live([NEWS[0]!, 0], [NEWS[0]!, 1])).toEqual([0, 1])
  })
  it('a Reply names a reply of several parts on the last card of its turn alone, by the rows, not by the order the words are kept in', () => {
    const repliesOf = (s: ReturnType<typeof partStandingOf>) => (s.answer?.replies ?? s.replies)?.map((x) => x.id)
    const longer = `${NEWS[0]} Its frame is rotten and must go.`
    const one = served([[0, NEWS[0]!], [15, NEWS[1]!], [300, longer]]), t = threadOf(one.stored)
    expect(one.stored[0]!.text, 'the longer one stands first').toBe(`${longer}\n\n${NEWS[1]}`)
    const cards = one.rows.filter((r) => r.hidden)
    const rowOf = (r: Row) => ({ at: r.timestamp, streaming: false, ...filedOn(cardThreadsOf(r), BULBS) })
    const named = cards.map((r, i) => repliesOf(partStandingOf(t as never, new Set(), T0 + 10_000_000, { ...rowOf(r), below: cards.slice(i + 1).flatMap((x) => saidKeysOf(t as never, rowOf(x))) }, { closed: true }, true)))
    expect(named).toEqual([undefined, undefined, ['rp-00000000cf00']])
  })
})

/** Which rows of a chat hold a card, for a chat that draws a part of its rows: the same as when every row it holds is read. */
describe('the rows drawn that hold a card', () => {
  /** A small generator, so a failing chat can be made again from its seed. */
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const STATES = ['answered', 'working', 'done']
  /** Turns of made-up replies: some write a card of the same thread again, some hold none, some are read as written already. */
  const chatOf = (seed: number, count: number) => {
    const next = random(seed), pick = <T>(of: readonly T[]) => of[Math.floor(next() * of.length)]!
    const rows: Array<CardReply | null> = [], turns: number[][] = []
    for (let t = 0; t < count; t++) {
      const turn = [rows.push(null) - 1]
      for (let k = Math.floor(next() * 6); k >= 0; k--) {
        const id = pick([BULBS, HOSE]), state = pick(STATES), words = pick(['On it.', `The bed ${t} is dug. **It is dry**, so it gets water ${k} times.`])
        const open = cardOpenLine(id), line = `<walnut-card thread="${id}" state="${state}" latest="Bed ${t}"/>`
        turn.push(rows.push(next() < 0.2 ? null : { words, lines: `${open}\n${line}`, ...(next() < 0.5 ? { written: `${open}\n${words}\n\n${line}` } : {}) }) - 1)
      }
      turns.push(turn)
    }
    return { rows, turns }
  }
  /** Every row read, as the chat did before: what each window is held against. */
  const everyRow = ({ rows, turns }: ReturnType<typeof chatOf>) => new Set(turns.flatMap((turn) => [...turnCards(turn.flatMap((g) => (rows[g] ? [[g, rows[g]!] as const] : []))).newest]))
  const span = (from: number, to: number) => new Set(Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i).filter((g) => g >= 0))
  const same = (chat: ReturnType<typeof chatOf>, drawn: ReadonlySet<number>) => {
    const asked: number[] = []
    const { newest: got, older } = cardRowsOf(chat.turns, drawn, (g) => { asked.push(g); return chat.rows[g]! })
    expect(older.filter((c) => !drawn.has(c.key) || got.has(c.key)), 'an older card is a drawn row, and no newest one').toEqual([])
    expect([...got].sort((a, b) => a - b)).toEqual([...everyRow(chat)].filter((g) => drawn.has(g)).sort((a, b) => a - b))
    return asked
  }
  const chats = Array.from({ length: 40 }, (_, seed) => chatOf(seed + 1, 12))

  it('a window at the end, grown step by step to every row', () => {
    for (const chat of chats) for (let from = chat.rows.length; from >= 0; from--) same(chat, span(from, chat.rows.length))
  })
  it('a window that leaves rows out below it, in the middle of a turn too', () => {
    for (const chat of chats) for (let to = 1; to <= chat.rows.length; to += 3) same(chat, span(Math.max(0, to - 9), to))
  })
  it('rows left out in the middle of the window', () => {
    for (const chat of chats) { const drawn = span(0, chat.rows.length); for (let g = 5; g < chat.rows.length; g += 4) drawn.delete(g); same(chat, drawn) }
  })
  it('after an older page came in above: every row further down by its rows', () => {
    for (const chat of chats) {
      const older = chatOf(99, 4), by = older.rows.length
      const both = { rows: [...older.rows, ...chat.rows], turns: [...older.turns, ...chat.turns.map((t) => t.map((g) => g + by))] }
      same(both, span(by, both.rows.length)); same(both, span(by - 3, both.rows.length))
    }
  })
  it('a turn still running, its rows saved one at a time', () => {
    for (const chat of chats) for (let n = 1; n <= chat.rows.length; n++) {
      const now = { rows: chat.rows.slice(0, n), turns: chat.turns.map((t) => t.filter((g) => g < n)).filter((t) => t.length > 0) }
      same(now, span(n - 7, n))
    }
  })
  it('turns of two questions whose rows lie between one another', () => {
    for (const chat of chats) { const [a, b] = [chat.turns.filter((_, i) => i % 2 === 0).flat(), chat.turns.filter((_, i) => i % 2 === 1).flat()]; for (let from = 0; from < chat.rows.length; from += 5) same({ rows: chat.rows, turns: [a, b] }, span(from, chat.rows.length)) }
  })
  it('a turn with no row drawn is not read, nor a row above the first one drawn', () => {
    for (const chat of chats) { const from = Math.floor(chat.rows.length / 2); expect(same(chat, span(from, chat.rows.length)).filter((g) => g < from)).toEqual([]) }
  })
})
