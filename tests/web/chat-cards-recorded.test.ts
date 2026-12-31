/**
 * A settled reply in the chat is drawn as the server filed it (web/src/components/sessions/chat-cards-recorded.ts): only where the
 * row's own record of what its turn wrote names a thread the chat drew no card of, and the server's cut adds a card of it. The
 * record decides; with none, the words stay. Made-up garden replies.
 */
import { describe, expect, it } from 'vitest'
import { chatCards } from '../../src/lib/card-chat-pieces'
import { recordedPieces } from '../../web/src/components/sessions/chat-cards-recorded'

const A = 'th-a1b2c3d4e5f6', B = 'th-b1b2c3d4e5f6'
const odd = (id: string) => `<walnut-card thread="${id}" state="answered" colour="green"/>`
const line = (id: string) => `<walnut-card thread="${id}" state="answered"/>`

describe('a settled reply drawn as the server filed it', () => {
  const alone = ['Weed the onions.', odd(A)].join('\n')

  // While the server and the chat read a line alike, the server's cut is the chat's: the record changes nothing.
  it('a cut the same as the chat\'s stays the chat\'s, whatever the record names', () => {
    const two = ['Weed the onions.', odd(A), '', 'Stake the peas.', line(B)].join('\n')
    const chat = chatCards(two)
    expect(recordedPieces(two, chat, [B])).toBe(chat)
    expect(recordedPieces(two, chat, [A, B])).toBe(chat)
  })

  it('a record that names no thread of the line, or none: the words stay as the chat read them', () => {
    expect(recordedPieces(alone, null, [B])).toBeNull()
    expect(recordedPieces(alone, null, [])).toBeNull()
  })

  it('a line nothing can be read of stays words, whatever the record names', () => {
    const broken = ['Weed the onions.', `<walnut-card thread="${A}" state="done" summary="a "big" bed"/>`].join('\n')
    expect(recordedPieces(broken, chatCards(broken), [A])).toBeNull()
  })
})
