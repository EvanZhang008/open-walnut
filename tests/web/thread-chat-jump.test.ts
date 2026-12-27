/**
 * A press on his words in a thread card goes to that message in the chat wherever the chat is
 * (web/src/components/org/thread-chat-jump.ts showInChat): on screen it moves at once; under the
 * Threads or put away, the page's own switch brings it first and it moves once it is drawn. The one
 * question is whether the chat is on screen, never how wide the window is.
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { role: string; text: string; timestamp: string }
const held: { rows: Row[] | undefined } = { rows: undefined }
vi.mock('../../web/src/cache/session-cache', () => ({ getHistoryCache: () => (held.rows ? { messages: held.rows } : undefined) }))

const { showInChat } = await import('../../web/src/components/org/thread-chat-jump')

const SID = 'sid-garden'
const AT = '2026-12-26T10:00:00.000Z'
const HIS = { text: 'Which bed do the beans go in?', at: AT }
const row = (text: string, role = 'user'): Row => ({ role, text, timestamp: AT })

let shown = false
let frames: Array<() => void> = []
let jumps: number[] = []
type Asked = { messageIndex: number } | { find: (rows: Row[]) => number | null; missing: () => void }
let asked: Asked[] = []
const missing = vi.fn()
let card: Element
const frame = () => { const now = frames; frames = []; for (const f of now) f() }

beforeEach(() => {
  shown = false; frames = []; jumps = []; asked = []; missing.mockClear()
  held.rows = [row('Good morning'), row(HIS.text), row('The south bed.', 'assistant')]
  const { document, window } = parseHTML(`<!DOCTYPE html><html><body>
    <div class="session-panel" data-session-id="${SID}"><ul><li id="card"></li></ul><div class="session-history"></div></div>
  </body></html>`)
  vi.stubGlobal('document', document)
  vi.stubGlobal('CustomEvent', window.CustomEvent)
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.push(f); return frames.length })
  card = document.querySelector('#card')!
  const chat = document.querySelector('.session-history')!
  ;(chat as unknown as { getClientRects: () => unknown[] }).getClientRects = () => (shown ? [{}] : [])
  chat.addEventListener('expand-to-message', (e) => { const ask = (e as CustomEvent<Asked>).detail; asked.push(ask); if ('messageIndex' in ask) jumps.push(ask.messageIndex) })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('from his words in a card to the chat', () => {
  it('a chat on screen moves at once, and nothing is switched', () => {
    shown = true
    const bring = vi.fn()
    expect(showInChat(SID, HIS, card, bring, missing)).toBe(true)
    expect(jumps).toEqual([1])
    expect(bring).not.toHaveBeenCalled()
  })

  it('a chat not on screen is brought first, and moves only once it is drawn', () => {
    const bring = vi.fn()
    expect(showInChat(SID, HIS, card, bring, missing)).toBe(true)
    expect(bring).toHaveBeenCalledTimes(1)
    frame(); frame()
    expect(jumps, 'a box that is not drawn cannot be scrolled').toEqual([])
    shown = true
    frame()
    expect(jumps).toEqual([1])
    frame()
    expect(jumps, 'once').toEqual([1])
  })

  it('goes to where the message is when the chat comes, not where it was at the press', () => {
    showInChat(SID, HIS, card, () => { held.rows = [row('An older one'), ...held.rows!] }, missing)
    shown = true
    frame()
    expect(jumps).toEqual([2])
  })

  it('a message the chat does not hold: he stays on the card', () => {
    const bring = vi.fn()
    expect(showInChat(SID, { ...HIS, text: 'Another question' }, card, bring, missing)).toBe(false)
    expect(bring).not.toHaveBeenCalled()
    expect(asked).toEqual([])
  })

  it('a chat with no rows yet: it is shown, and asked to go to the message once they land', () => {
    held.rows = undefined
    const bring = vi.fn(() => { shown = true })
    expect(showInChat(SID, HIS, card, bring, missing), 'not said to be missing').toBe(true)
    frame()
    expect(bring).toHaveBeenCalledTimes(1)
    const [ask] = asked
    if (!ask || !('find' in ask)) throw new Error('the chat was not asked to look for it')
    expect(ask.find([])).toBeNull()
    expect(ask.find([row('Good morning'), row(HIS.text)])).toBe(1)
    expect(missing).not.toHaveBeenCalled()
    ask.missing()
    expect(missing).toHaveBeenCalledTimes(1)
  })

  it('no way to a chat that is not on screen: it says so, and nothing moves later', () => {
    expect(showInChat(SID, HIS, card, null, missing)).toBe(false)
    expect(frames).toEqual([])
  })

  it('a chat that never comes is let go', () => {
    expect(showInChat(SID, HIS, card, () => {}, missing)).toBe(true)
    for (let i = 0; i < 500 && frames.length; i += 1) frame()
    expect(frames, 'no frame asked for any more').toEqual([])
    expect(jumps).toEqual([])
  })
})
