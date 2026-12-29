/**
 * A size put on the page only to be read leaves the chat beside it where it stood (web/src/utils/size-try.ts): a text box set to
 * auto for its text's height gives its room away for that read, and the browser brings up a chat that stands at its end.
 * In a browser: chat-still-while-reading.spec.ts and threads-still-while-reading.spec.ts, "he stands at the end".
 */
import path from 'node:path'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { tryingSizes } from '../../web/src/utils/size-try'
import { sourceFiles } from '../helpers/source-sites'

/** A scroll box as a browser keeps it: never further down than its rows go. */
function box(full: number, tall: number, top: number) {
  const b = { full, tall, at: top, writes: 0, parentElement: null as unknown }
  return Object.defineProperty(b, 'scrollTop', {
    get: () => (b.at = Math.min(b.at, Math.max(0, b.full - b.tall))),
    set: (v: number) => { b.writes++; b.at = Math.min(v, Math.max(0, b.full - b.tall)) },
  }) as typeof b & { scrollTop: number }
}
const fieldBy = (chat: ReturnType<typeof box>, within: unknown = null) => ({ parentElement: within, closest: () => ({ querySelectorAll: () => [chat] }) }) as unknown as Element

describe('a size tried to be read', () => {
  it('leaves a chat at its end where it stood, though the read made it taller', () => {
    const chat = box(9446, 1363, 8083)
    tryingSizes([fieldBy(chat)], () => { chat.tall = 1438; void chat.scrollTop; chat.tall = 1363 })
    expect(chat.scrollTop).toBe(8083)
  })
  it('writes nothing where nothing moved, and goes no further than a size that did change', () => {
    const chat = box(9446, 1363, 4000)
    tryingSizes([fieldBy(chat)], () => { chat.tall = 1438; void chat.scrollTop; chat.tall = 1363 })
    expect(chat.writes).toBe(0)
    const end = box(9446, 1363, 8083)
    tryingSizes([fieldBy(end)], () => { end.tall = 1438; void end.scrollTop; end.tall = 1400 })
    expect(end.scrollTop).toBe(9446 - 1400)
  })
  it('holds the box the field is in too, once', () => {
    const chat = box(9446, 1363, 8083)
    tryingSizes([fieldBy(chat, chat)], () => { chat.tall = 1438; void chat.scrollTop; chat.tall = 1363 })
    expect([chat.scrollTop, chat.writes]).toEqual([8083, 1])
  })
})

// ChatInput.tsx empties the composer after a send and leaves it at auto: that is its new height, nothing is read.
const STAYS = ['web/src/components/chat/ChatInput.tsx']
it('every text box set to auto for a read is measured in tryingSizes', () => {
  const bare = sourceFiles(path.join(process.cwd(), 'web/src')).map((f) => path.relative(process.cwd(), f)).filter((f) => {
    const text = fs.readFileSync(f, 'utf8')
    return /style\.height = 'auto'/.test(text) && !/tryingSizes\(/.test(text)
  })
  expect(bare, 'a height set to auto to read the text: do it in tryingSizes (web/src/utils/size-try.ts)').toEqual(STAYS)
})
