/**
 * Every jump to a chat row goes through the chat (utils/chat-row-jump.ts showChatRow): a row already
 * drawn was scrolled to from outside, and a chat following its end took the scroll back at once, so
 * only the row's mark was seen (2026-12-24).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { showChatRow } from '../../web/src/utils/chat-row-jump'

const src = (f: string) => readFileSync(join(__dirname, '../../web/src', f), 'utf8')

describe('a jump to a row of the chat', () => {
  it('is the chat\'s own, drawn or not: it is asked, and nothing outside scrolls it', () => {
    const scrolled = vi.fn(), asked: number[] = []
    const chat = {
      querySelector: () => ({ scrollIntoView: scrolled, classList: { add: vi.fn(), remove: vi.fn() } }),
      dispatchEvent: (e: CustomEvent<{ messageIndex: number }>) => { asked.push(e.detail.messageIndex); return true },
    }
    showChatRow(chat as unknown as Element, 7)
    expect(asked).toEqual([7])
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('leaves the live end first, by the jump every other place in the chat uses', () => {
    const chat = src('components/sessions/SessionChatHistory.tsx')
    const jump = chat.slice(chat.indexOf('const jumpToRow = '), chat.indexOf("addEventListener('expand-to-message'"))
    expect(jump).toMatch(/jumpToPlace\(id, undefined, 'row', /)
    expect(jump.indexOf('takeBoxForJump(el)')).toBeGreaterThan(-1)
    expect(jump.lastIndexOf('takeBoxForJump(el)')).toBeLessThan(jump.indexOf('jump.go('))
    expect(chat, 'only the jump scrolls the chat to a row (jump-landing.ts)').not.toMatch(/target\??\.scrollIntoView\(/)
  })
})
