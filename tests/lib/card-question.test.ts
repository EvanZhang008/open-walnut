/**
 * Which question a decision line asks (src/lib/card-question.ts), one rule for the two readers that hold its words:
 * the turn's end (readCardTags) and the web's chat card (chatCardPieces). 2026-12-26: a card's newest line, "Pick the
 * paint", was stored and drawn as the question. Invented garden words.
 */
import { describe, expect, it } from 'vitest'
import { readCardTags } from '../../src/lib/card-tag.js'
import { REPLY_READ, chatCardPieces } from '../../src/lib/card-chat-pieces.js'

const ID = 'th-0a1b2c3d4e'
const line = (more = '') => `<walnut-card thread="${ID}" needs="you" options="Green; Blue" kind="user_own" why="Only he knows the colour." latest="Pick the paint"${more}/>`
const CASES: Array<[string, string, string, string]> = [
  ['its own ask=', 'Both dry by Friday. **Which tin is open?**', ' ask="Which paint goes on the door?"', 'Which paint goes on the door?'],
  ['the bold question its words open with', '**Which paint goes on the door?** Both dry by Friday.', '', 'Which paint goes on the door?'],
  ['the bold question at the end', 'The door is sanded.\n\n**Which paint goes on the door?**\n\n- Green: dry by Friday\n- Blue: eight euros', '', 'Which paint goes on the door?'],
  ['the last of two', '**Is the door sanded?** Yes.\n\n**Which paint goes on the door?**', '', 'Which paint goes on the door?'],
  ['never his own question said again', '**You asked: does the green one smell?**\n\nNo.', '', 'Pick the paint'],
  ['nor in Chinese', '**\u4f60\u95ee\uff1a\u7eff\u8272\u6709\u5473\u9053\u5417\uff1f**\n\n\u6ca1\u6709\u3002', '', 'Pick the paint'],
  ['no bold question: what is newest', 'The green one has no smell.', '', 'Pick the paint'],
  ['bold words that ask nothing', '**The green one** has no smell.', '', 'Pick the paint'],
]

describe('the question of a decision line', () => {
  it.each(CASES)('%s, at the turn\'s end and in the chat', (_name, words, more, ask) => {
    const reply = `<walnut-card open="${ID}"/>\n\n${words}\n\n${line(more)}`
    const read = readCardTags(reply, REPLY_READ)
    expect(read.cards.map((c) => c.ask)).toEqual([ask])
    expect(read.cards[0]!.latest).toBe('Pick the paint')
    const cards = (chatCardPieces(reply) ?? []).filter((p) => p.kind === 'card')
    expect(cards.map((p) => p.kind === 'card' && p.tag?.ask)).toEqual([ask])
  })
})
