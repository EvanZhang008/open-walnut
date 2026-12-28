/**
 * Which question a decision line asks (src/lib/card-question.ts), one rule for the two readers that hold its words:
 * the turn's end (readCardTags) and the web's chat card (chatCardPieces). It is what the line's ask= says; no words above
 * it are read for one: "**Why oak?** It lasts." asks nothing. Invented garden words.
 */
import { describe, expect, it } from 'vitest'
import { readCardTags } from '../../src/lib/card-tag.js'
import { REPLY_READ, chatCardPieces } from '../../src/lib/card-chat-pieces.js'

const ID = 'th-0a1b2c3d4e'
const line = (more = '') => `<walnut-card thread="${ID}" needs="you" options="Green; Blue" kind="user_own" why="Only he knows the colour." latest="Pick the paint"${more}/>`
const CASES: Array<[string, string, string, string]> = [
  ['its own ask=', 'Both dry by Friday. **Which tin is open?**', ' ask="Which paint goes on the door?"', 'Which paint goes on the door?'],
  ['none given: its latest, whatever its words ask in bold', '**Which paint goes on the door?** Both dry by Friday.', '', 'Pick the paint'],
  ['none given: its latest, whatever its words ask in plain', 'The door is sanded. Which paint goes on it?', '', 'Pick the paint'],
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
