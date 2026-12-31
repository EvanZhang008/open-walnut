/**
 * A settled reply in the chat is drawn as the server filed it (web/src/components/sessions/chat-cards-recorded.ts): only where the
 * row's own record of what its turn wrote names a thread the chat drew no card of, and the server's cut adds a card of it. The
 * record decides; with none, the words stay. Made-up garden replies.
 */
import { describe, expect, it } from 'vitest'
import { chatCards } from '../../src/lib/card-chat-pieces'
import { recordedPieces } from '../../web/src/components/sessions/chat-cards-recorded'

const A = 'th-a1b2c3d4e5f6', B = 'th-b1b2c3d4e5f6', C = 'th-c1b2c3d4e5f6'
const odd = (id: string) => `<walnut-card thread="${id}" state="answered" colour="green"/>`
const line = (id: string) => `<walnut-card thread="${id}" state="answered"/>`
const kinds = (x: ReturnType<typeof recordedPieces>) => x?.pieces.map((p) => (p.kind === 'card' ? `card ${p.thread}: ${p.text}` : `words: ${p.text}`))

describe('a settled reply drawn as the server filed it', () => {
  const alone = ['Weed the onions.', odd(A)].join('\n')

  it('a record that names only threads the chat drew a card of keeps the chat\'s cut', () => {
    const two = ['Weed the onions.', odd(A), '', 'Stake the peas.', line(B)].join('\n')
    const chat = chatCards(two)
    expect(recordedPieces(two, chat, [B])).toBe(chat)
  })

  it('a record that names no thread of the line, or none: the words stay as the chat read them', () => {
    expect(recordedPieces(alone, null, [B])).toBeNull()
    expect(recordedPieces(alone, null, [])).toBeNull()
  })

  // Once the server reads a line with a wrong part without that part, while the chat refuses it whole as the live card does.
  it('a line with a wrong part is its thread\'s card once the record names that thread', () => {
    expect(chatCards(alone)).toBeNull()
    expect(kinds(recordedPieces(alone, chatCards(alone), [A]))).toEqual([`card ${A}: Weed the onions.`])
  })

  it('beside a card the chat drew: the refused part becomes its card, the drawn one stays', () => {
    const two = ['Weed the onions.', odd(A), '', 'Stake the peas.', line(B)].join('\n')
    const chat = chatCards(two)
    expect(kinds(chat)).toEqual(['words: Weed the onions.', `card ${B}: Stake the peas.`])
    expect(kinds(recordedPieces(two, chat, [A, B]))).toEqual([`card ${A}: Weed the onions.`, `card ${B}: Stake the peas.`])
  })

  it('a cut that would add a card of a thread the record does not name is not taken: the words stay', () => {
    const two = ['Weed the onions.', odd(A), '', 'Water the leeks.', odd(C)].join('\n')
    expect(recordedPieces(two, chatCards(two), [A])).toBeNull()
    expect(kinds(recordedPieces(two, chatCards(two), [A, C]))).toEqual([`card ${A}: Weed the onions.`, `card ${C}: Water the leeks.`])
  })

  it('a line nothing can be read of stays words, whatever the record names', () => {
    const broken = ['Weed the onions.', `<walnut-card thread="${A}" state="done" summary="a "big" bed"/>`].join('\n')
    expect(recordedPieces(broken, chatCards(broken), [A])).toBeNull()
  })
})
