/**
 * The paragraph a keeper of Threads reads about parents (thread-rules.ts THREADS_BRANCH_RULE, and
 * THREADS_BRANCH_TAG_RULE for a session that writes card lines): only while threads_layers is on, and
 * only that many bytes. It names the third word beside merge and apart (thread-under.ts) and which
 * asks a join stands for now. Measured 2026-12-02: 128 bytes with its paragraph break before, 311 (op
 * form) and 299 (tag form) now. Off, every keeper's prompt is byte for byte what it was.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_BRANCH_LINE, THREADS_BRANCH_TAG_LINE } from '../../../src/core/sessions/session-context.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { keeperPrompts } from './thread-rule-places.js'

afterEach(() => { threadsLayersFlag.forget(); setReplyTag(false); setThreadsKept(false) })

const either = (text: string) => text.includes(THREADS_BRANCH_RULE) || text.includes(THREADS_BRANCH_TAG_RULE)

describe('the parent rule in a keeper\'s prompt', () => {
  for (const tag of [false, true]) {
    it(`is carried by every keeper only with the switch on (${tag ? 'card lines' : 'ops'})`, () => {
      setReplyTag(tag)
      setThreadsKept(tag)
      const off = keeperPrompts().filter((k) => k.keeps)
      for (const k of off) expect(either(k.text), k.name).toBe(false)
      threadsLayersFlag.set(true)
      const on = keeperPrompts().filter((k) => k.keeps)
      const line = tag ? THREADS_BRANCH_TAG_LINE : THREADS_BRANCH_LINE
      for (const k of on) {
        expect(k.text, k.name).toContain(tag ? THREADS_BRANCH_TAG_RULE : THREADS_BRANCH_RULE)
        const before = off.find((x) => x.name === k.name)!.text
        expect(Buffer.byteLength(k.text) - Buffer.byteLength(before), k.name).toBe(Buffer.byteLength(line))
      }
    })
  }

  it('names all three words in few bytes, and the branch both ways', () => {
    expect(Buffer.byteLength(THREADS_BRANCH_LINE)).toBeLessThanOrEqual(315)
    expect(Buffer.byteLength(THREADS_BRANCH_TAG_LINE)).toBeLessThanOrEqual(305)
    expect(THREADS_BRANCH_RULE).toMatch(/merge_into[\s\S]*branch_of/)
    expect(THREADS_BRANCH_TAG_RULE).toMatch(/under="th-\.\.\."/)
    // A thread waiting on his decision may be a parent (a merge into it is refused).
    for (const r of [THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE]) expect(r).toContain('waiting on his decision')
  })
})
