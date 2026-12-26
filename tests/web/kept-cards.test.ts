/**
 * Only his Acknowledge folds a chat card (web/src/components/sessions/kept-cards.ts): a turn's "Worked for" fold
 * never takes its newest card of a thread. 2026-12-23, QA: a card that asked him while its turn went on left the
 * chat a second after he chose on it, folded as short words on the way. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { cardRowsOf, liveCardKeys, turnCards, type CardReply } from '../../web/src/components/sessions/kept-cards'
import { olderNeedingHim, partTurnOf } from '../../web/src/components/sessions/card-rows'
import { joinsQuiet, type PlaceRead } from '../../web/src/components/sessions/fold-rows'
import { cardOpenLine, CARD_STATES } from '../../src/lib/card-tag'
import { status5Of } from '../../src/core/org/thread-status5'

const BULBS = 'th-00000000cf01', HOSE = 'th-00000000cf02'
const reply = (id: string, state: string, words: string): CardReply => ({ words, lines: `${cardOpenLine(id)}\n<walnut-card thread="${id}" state="${state}" latest="Garden news"/>` })
const kept = (...replies: CardReply[]) => [...turnCards(replies.map((r, i) => [i, r] as const)).newest].sort()

describe('the turn\'s fold leaves its cards', () => {
  it.each(CARD_STATES.filter((s) => s !== 'working' && s !== 'waiting'))('a card in state %s, words after it or not', (state) => {
    expect(kept(reply(BULBS, state, 'Plant them on Saturday.'), { words: 'All done.', lines: '' })).toEqual([0])
  })
  it('bare holding words fold as before; words that say more stay', () => {
    expect(kept(reply(BULBS, 'working', 'On it.'))).toEqual([])
    expect(kept(reply(BULBS, 'working', '**The bed is dug.** The soil is dry a hand deep, so I water it before the bulbs go in.'))).toEqual([0])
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
    const part = (id: string, words: string) => `${cardOpenLine(id)}\n${words}\n<walnut-card thread="${id}" state="working" latest="Garden news"/>`
    const lines = [BULBS, HOSE].map((id) => `${cardOpenLine(id)}\n<walnut-card thread="${id}" state="working" latest="Garden news"/>`).join('\n')
    const words = 'On it.\n\nOn it too.'
    expect(kept({ words, lines })).toEqual([])
    expect(kept({ words, lines, written: `${part(BULBS, 'On it.')}\n\n${part(HOSE, 'On it too.')}` })).toEqual([])
  })
  it('a reply with no card line is no card', () => { expect(kept({ words: 'The hose is mended.', lines: '' })).toEqual([]) })
  it('no kind of turn folds a card row', () => {
    for (const turn of ['hidden', 'answered', 'open'] as const) for (const narration of [true, false]) for (const beforeAnswer of [true, false]) {
      const row: PlaceRead = { role: 'reads', turn, personStart: false, labelled: false, beforeAnswer, afterPerson: false, narration, beforeEnd: true }
      expect(joinsQuiet({ ...row, card: true })).toBe(false)
    }
  })
})

/** 2026-12-26: three answers of one stretch, none read, and the two older ones went into "Worked for": nothing said which one the newest card's "Needs you" was about. */
describe('an older card of a thread, by what the server says of its reply', () => {
  const NEWS = ['The first bed is dug.', 'The second bed is too wet to dig.', 'The third bed waits for dry weather.']
  const at = (min: number) => new Date(Date.parse('2026-12-26T08:00:00.000Z') + min * 60_000).toISOString()
  type Row = { words: string; at: string; turnAt?: string }
  type Stored = { text: string; at: string; acted?: boolean; ask?: boolean; note?: boolean }
  const threadOf = (stored: readonly Stored[]) => {
    const replies = stored.map((r, i) => ({ id: `rp-00000000cf0${i}`, name: `A${i + 1}`, kind: r.ask ? 'ask' : r.note ? 'update' : 'answer', text: r.text, at: r.at, filedAt: r.at, placed: true, from: r.ask ? 'ask' : r.note ? 'summary' : 'answer', ...(r.ask ? { options: ['Dig', 'Wait'] } : {}), ...(r.acted ? { acted: { at: at(90), how: 'ack' } } : {}) }))
    const t = { id: BULBS, title: 'Beds', titled: true, state: stored.some((r) => r.ask) ? 'needs' : 'answered', tno: 1, by: 'agent', createdAt: at(0), updatedAt: at(60), messages: [{ id: 'tm-00000000cf01', at: at(0), text: 'How are the beds?', via: 'chat', by: 'human', readsNothing: true, req: 1, round: 'A', replies }] }
    return { ...t, status5: status5Of(t as never, Date.parse(at(100))) }
  }
  const outOfFold = (rows: readonly Row[], stored: readonly Stored[] | null) => {
    const messages = rows.map((r, i) => ({ role: 'assistant', msgId: `m${i}`, text: r.words, timestamp: r.at, hidden: reply(BULBS, 'answered', r.words).lines, thread: { id: BULBS, ...(r.turnAt ? { turnAt: r.turnAt } : {}) } })) as never as Parameters<typeof olderNeedingHim>[1]
    const cards = cardRowsOf([rows.map((_, i) => i)], new Set(rows.keys()), (g) => ({ words: rows[g]!.words, lines: messages[g]!.hidden!, turnOf: partTurnOf(messages[g]!) }))
    return [...cards.newest, ...olderNeedingHim(cards.older, messages, stored && [threadOf(stored)] as never)].sort()
  }
  const turns = NEWS.map((words, i) => ({ words, at: at(10 * i + 10) }))
  const answers = NEWS.map((text, i) => ({ text, at: at(10 * i + 10) }))

  it('unread stays, whichever one he read of three turns', () => {
    for (let read = 0; read < 8; read++) {
      const acted = answers.map((r, i) => ({ ...r, acted: !!(read & (1 << i)) }))
      expect(outOfFold(turns, acted), `read: ${read.toString(2)}`).toEqual([0, 1, 2].filter((i) => i === 2 || !acted[i]!.acted))
    }
  })
  it('several cards of one turn, which the store keeps as one reply: all stay until he read it', () => {
    const rows = NEWS.map((words, i) => ({ words, at: at(i), turnAt: at(2) })), text = NEWS.join('\n\n')
    expect(outOfFold(rows, [{ text, at: at(2) }])).toEqual([0, 1, 2])
    expect(outOfFold(rows, [{ text, at: at(2), acted: true }])).toEqual([2])
  })
  it('a question that still waits on him stays', () => {
    expect(outOfFold(turns.slice(0, 2), [{ ...answers[0]!, ask: true }, { ...answers[1]!, note: true, acted: true }])).toEqual([0, 1])
  })
  it('the same words again: one turn wrote them twice, and one card stays; two turns did, and both are his to read', () => {
    const same = (turnAt?: string) => [{ words: NEWS[0]!, at: at(10), ...(turnAt ? { turnAt } : {}) }, { words: NEWS[0]!, at: at(20) }]
    expect(outOfFold(same(at(20)), [{ text: NEWS[0]!, at: at(20) }])).toEqual([1])
    expect(outOfFold(same(), [{ text: NEWS[0]!, at: at(10) }, { text: NEWS[0]!, at: at(20) }])).toEqual([0, 1])
  })
  it('threads not read yet, or no such reply on them: the newest alone', () => {
    expect(outOfFold(turns, null)).toEqual([2])
    expect(outOfFold(turns, [answers[2]!])).toEqual([2])
  })
  it('live, every card stays that is no copy of a later one of its own turn', () => {
    const live = (...said: Array<[words: string, turn: number]>) => [...liveCardKeys(said.map(([words, turn], i) => [i, { ...reply(BULBS, 'answered', words), turnOf: () => String(turn) }] as const))].sort()
    expect(live([NEWS[0]!, 0], [NEWS[1]!, 0], [NEWS[2]!, 1])).toEqual([0, 1, 2])
    expect(live([NEWS[0]!, 0], [`${NEWS[0]} It is warm.`, 0])).toEqual([1])
    expect(live([NEWS[0]!, 0], [NEWS[0]!, 1])).toEqual([0, 1])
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
