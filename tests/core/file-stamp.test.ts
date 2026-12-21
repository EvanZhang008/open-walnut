/**
 * When content read under a file's stamp may be kept (src/core/file-stamp.ts stampSettled).
 *
 * A read's time is Date.now(), a whole number of milliseconds; a file's times carry a fraction of
 * one. Compared as they come, a file last changed in the read's own millisecond read as changed
 * AFTER the read began (1000 - 1000.6 is under 0), so with a settle window of 0 its content was not
 * kept. A test that writes its file and reads it at once then found the file opened a second time,
 * once in a long while (tests/core/config-memory.test.ts on main's CI, 2026-12-21: "expected 1 to
 * be +0"). Both sides are whole milliseconds now.
 */
import { describe, expect, it } from 'vitest'
import { stampSettled, STAMP_SETTLED_MS, type FileStamp } from '../../src/core/file-stamp.js'

const stamp = (mtimeMs: number, ctimeMs = mtimeMs): FileStamp => ({ dev: 1, ino: 1, size: 1, mtimeMs, ctimeMs })

describe('stampSettled', () => {
  it('with no settle window, a file last changed in the read\'s own millisecond is settled', () => {
    expect(stampSettled(stamp(1000.6), 1000, 0)).toBe(true)
    expect(stampSettled(stamp(1000.999), 1000, 0)).toBe(true)
    expect(stampSettled(stamp(1000), 1000, 0)).toBe(true)
  })

  it('with no settle window, a file changed in a later millisecond than the read began is not', () => {
    expect(stampSettled(stamp(1001), 1000, 0)).toBe(false)
    expect(stampSettled(stamp(1001.2), 1000, 0)).toBe(false)
  })

  it('the later of the two times decides', () => {
    expect(stampSettled(stamp(990.5, 1001.2), 1000, 0)).toBe(false)
    expect(stampSettled(stamp(1001.2, 990.5), 1000, 0)).toBe(false)
    expect(stampSettled(stamp(990.5, 1000.7), 1000, 0)).toBe(true)
  })

  it('the settle window counts whole milliseconds: a fraction of the last one moves nothing', () => {
    const readAt = 10_000
    expect(stampSettled(stamp(readAt - STAMP_SETTLED_MS + 0.9), readAt)).toBe(true)
    expect(stampSettled(stamp(readAt - STAMP_SETTLED_MS), readAt)).toBe(true)
    expect(stampSettled(stamp(readAt - STAMP_SETTLED_MS + 1), readAt)).toBe(false)
    expect(stampSettled(stamp(readAt - 1), readAt)).toBe(false)
  })

  it('a missing file is settled, an unreadable one never', () => {
    expect(stampSettled(null, 1000, 0)).toBe(true)
    expect(stampSettled('unreadable', 1000, 0)).toBe(false)
  })
})
