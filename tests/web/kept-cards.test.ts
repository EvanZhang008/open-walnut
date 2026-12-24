/**
 * Only his Acknowledge folds a chat card (web/src/components/sessions/kept-cards.ts): a turn's "Worked for" fold
 * never takes its newest card of a thread. 2026-12-23, QA: a card that asked him while its turn went on left the
 * chat a second after he chose on it, folded as short words on the way. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { keptCardKeys, type CardReply } from '../../web/src/components/sessions/kept-cards'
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
