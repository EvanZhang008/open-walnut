/**
 * A press on his words in a thread card goes to that message in the chat wherever the chat is
 * (web/src/components/org/thread-chat-jump.ts showInChat): on screen it moves at once; under the
 * Threads or put away, the page's own switch brings it. The one question is whether the chat is on
 * screen, never how wide the window is. The chat itself waits until it is drawn (jump-landing.test.ts)
 * and says whether it can go there: it alone knows what it has not loaded.
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { showInChat } from '../../web/src/components/org/thread-chat-jump'
import type { RowAsk, RowMissing } from '../../web/src/utils/chat-row-jump'
import type { SessionHistoryMessage } from '../../web/src/types/session'

const SID = 'sid-garden'
const AT = '2026-12-26T10:00:00.000Z'
const HIS = { text: 'Which bed do the beans go in?', at: AT }
const row = (text: string, role = 'user') => ({ role, text, timestamp: AT }) as SessionHistoryMessage

let shown = false
/** What the chat answers: null, it takes the jump. */
let answer: RowMissing | null = null
let asked: Extract<RowAsk, { find: unknown }>[] = []
const missing = vi.fn(), bring = vi.fn()
let card: Element, chat: Element

beforeEach(() => {
  shown = false; answer = null; asked = []; missing.mockClear(); bring.mockClear()
  const { document, window } = parseHTML(`<!DOCTYPE html><html><body>
    <div class="session-panel" data-session-id="${SID}"><ul><li id="card"></li></ul><div class="session-history"></div></div>
  </body></html>`)
  vi.stubGlobal('document', document)
  vi.stubGlobal('CustomEvent', window.CustomEvent)
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  card = document.querySelector('#card')!
  chat = document.querySelector('.session-history')!
  ;(chat as unknown as { getClientRects: () => unknown[] }).getClientRects = () => (shown ? [{}] : [])
  chat.addEventListener('expand-to-message', (e) => {
    const ask = (e as CustomEvent<RowAsk>).detail
    if (!('find' in ask)) throw new Error('asked for a row by its place')
    asked.push(ask)
    if (answer) ask.missing(answer)
    else e.preventDefault()
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('from his words in a card to the chat', () => {
  it('a chat on screen is asked, and nothing is switched', () => {
    shown = true
    showInChat(SID, HIS, card, bring, missing)
    expect(asked).toHaveLength(1)
    expect(bring).not.toHaveBeenCalled()
    expect(missing).not.toHaveBeenCalled()
  })

  it('a chat not on screen is asked, and brought', () => {
    showInChat(SID, HIS, card, bring, missing)
    expect(asked).toHaveLength(1)
    expect(bring).toHaveBeenCalledTimes(1)
  })

  it('it looks for his message among whatever rows the chat holds then', () => {
    showInChat(SID, HIS, card, bring, missing)
    const { find } = asked[0]!
    expect(find([])).toBeNull()
    expect(find([row('Good morning'), row(HIS.text)])).toBe(1)
    expect(find([row('An older one'), row('Good morning'), row(HIS.text), row('The south bed.', 'assistant')])).toBe(2)
  })

  it('told later that it is not there: the card is told', () => {
    showInChat(SID, HIS, card, bring, missing)
    asked[0]!.missing('unread')
    expect(missing.mock.calls).toEqual([['unread']])
  })

  it.each(['gone', 'unread'] as const)('a chat that says at once it cannot (%s): he stays on the card, told once', (why) => {
    answer = why
    showInChat(SID, HIS, card, bring, missing)
    expect(bring).not.toHaveBeenCalled()
    expect(missing.mock.calls).toEqual([[why]])
  })

  it('no way to a chat that is not on screen, or no chat of that session: it says so, and nothing is asked', () => {
    showInChat(SID, HIS, card, null, missing)
    showInChat('sid-other', HIS, card, bring, missing)
    showInChat(null, HIS, card, bring, missing)
    expect(missing.mock.calls).toEqual([['gone'], ['gone'], ['gone']])
    expect(asked).toEqual([])
    expect(bring).not.toHaveBeenCalled()
  })

  it('a chat that does not hear the ask: said, never silent', () => {
    const deaf = chat.cloneNode(true) as Element
    ;(deaf as unknown as { getClientRects: () => unknown[] }).getClientRects = () => []
    chat.replaceWith(deaf)
    showInChat(SID, HIS, card, bring, missing)
    expect(missing.mock.calls).toEqual([['gone']])
    expect(bring).not.toHaveBeenCalled()
  })
})
