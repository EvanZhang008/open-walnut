import { describe, expect, it } from 'vitest'
import { movedIn, takesHim, writersOf } from '../../web/src/utils/still-watch'

describe('what the still watch says of a move', () => {
  it('says how far the line went, for how many frames, and where it ended', () => {
    expect(movedIn(300, [300, 3517, 3517, 115], false)).toEqual({ max: 3217, end: -185, frames: 3, gone: 0, redrawn: false })
  })
  it('says nothing of a line that stood, a pixel of rounding or a frame it was not drawn in', () => {
    expect(movedIn(300, [300, 301, null, 299.5], true)).toBeNull()
  })
  it('names the asset, line and column that wrote, never the host', () => {
    const said = writersOf('Error\n    at set (http://127.0.0.1:3456/assets/still-1a.js:1:9)\n    at put (http://127.0.0.1:3456/assets/SessionPanel-2b.js:12:345)\n    at http://127.0.0.1:3456/assets/react-3c.js?v=1:7:8')
    expect(said).toBe('put (SessionPanel-2b.js:12:345) < react-3c.js:7:8')
  })
  it('a write that brings his line back stands, one that takes it away does not', () => {
    // A card above grew 300 px and the hold puts his line back; a late write then goes 700 px up.
    expect(takesHim(300, 0)).toBe(false)
    expect(takesHim(0, 700)).toBe(true)
    expect(takesHim(300, -20)).toBe(false)
    expect(takesHim(0, 1.5)).toBe(false)
  })
})
