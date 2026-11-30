/**
 * src/lib/internal-lines.ts streamingTailMayHold reads only a streaming reply's end (it runs on every
 * delta), and answers exactly what the whole-text check answered.
 */
import { describe, expect, it } from 'vitest'
import { streamingTailMayHold } from '../../src/lib/internal-lines'

const TRAILING_SPACE = /\s+$/u
const STREAMING_TAIL = /[Ft<]\S*$/u
// The whole-text check as it was, for the tails these cases end with (no thread, heading or list line).
const wholeTextTail = (text: string) => STREAMING_TAIL.test(text)

describe('streamingTailMayHold reads the end of a long reply only', () => {
  const body = Array.from({ length: 400 }, (_, i) => `Line ${i} of a long reply, with words.`).join('\n')
  it('answers the same as the whole text for ordinary tails', () => {
    for (const tail of ['\nDone.', '\nFOR_USER_', '\n<walnut-card', '\nplain end ', '\nt', '\n- item']) {
      const text = body + tail
      if (tail !== '\n- item') expect(streamingTailMayHold(text)).toBe(wholeTextTail(text))
      else expect(streamingTailMayHold(text)).toBe(true)
    }
  })
  it('reads all of a last line longer than the window', () => {
    const longLine = 'x'.repeat(9000)
    expect(streamingTailMayHold(`${body}\n- ${longLine}`)).toBe(true)
    expect(streamingTailMayHold(`${body}\n${longLine}`)).toBe(false)
  })
  it('reads the whole text when its end has no ASCII word character (a heading may sit before it)', () => {
    const cjk = '\u4e2d\u6587'.repeat(3000) // CJK text, which holds no ASCII word character
    expect(streamingTailMayHold(`${body}\n## Threads ${cjk}`)).toBe(true)
  })
})
