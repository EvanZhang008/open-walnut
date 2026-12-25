/**
 * Only his Acknowledge folds a chat card (web/src/components/sessions/kept-cards.ts): a turn's "Worked for" fold
 * never takes its newest card of a thread. 2026-12-23, QA: a card that asked him while its turn went on left the
 * chat a second after he chose on it, folded as short words on the way. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { keptCardKeys, keptCardRows, type CardReply } from '../../web/src/components/sessions/kept-cards'
import { joinsQuiet, type PlaceRead } from '../../web/src/components/sessions/fold-rows'
import { cardOpenLine, CARD_STATES } from '../../src/lib/card-tag'

const BULBS = 'th-00000000cf01', HOSE = 'th-00000000cf02'
const reply = (id: string, state: string, words: string): CardReply => ({ words, lines: `${cardOpenLine(id)}\n<walnut-card thread="${id}" state="${state}" latest="Garden news"/>` })
const kept = (...replies: CardReply[]) => [...keptCardKeys(replies.map((r, i) => [i, r] as const))].sort()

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
  const everyRow = ({ rows, turns }: ReturnType<typeof chatOf>) => new Set(turns.flatMap((turn) => [...keptCardKeys(turn.flatMap((g) => (rows[g] ? [[g, rows[g]!] as const] : [])))]))
  const span = (from: number, to: number) => new Set(Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i).filter((g) => g >= 0))
  const same = (chat: ReturnType<typeof chatOf>, drawn: ReadonlySet<number>) => {
    const asked: number[] = []
    const got = keptCardRows(chat.turns, drawn, (g) => { asked.push(g); return chat.rows[g]! })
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
