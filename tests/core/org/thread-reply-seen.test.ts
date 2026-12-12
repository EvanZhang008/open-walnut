/**
 * His reply the owner read whole in thread_get (`delivery.seen`) while it still waited in the queue
 * (2026-12-01 review of the 11-30 fix). The row still goes as his message, so:
 *   - every reader of "he waits on the task" (a close by quiet, Acknowledge's reading, his card's
 *     "Sent, not read yet") counts it read, while the delivery machinery still counts it open;
 *   - a reply sent back to pending keeps its mark;
 *   - the row says it was read, once, in a note of a few hundred bytes.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DELIVERY_STATES, deliveryOpen, replyUnread, type OrgThread, type ThreadMessage } from '../../../src/core/org/threads-model.js'
import { heldWhy } from '../../../src/core/org/thread-ended.js'
import { ackOutcome } from '../../../src/core/org/thread-ack-outcome.js'
import { replyOnItsWay } from '../../../src/core/org/thread-view.js'
import { backToPending } from '../../../src/core/org/thread-reply-rows.js'
import { THREAD_SEEN_HINT, withThreadSeenNote } from '../../../src/core/hints/thread-seen-note.js'
import { hintKindsIn } from '../../../src/core/hints/hint-format.js'

const AT = '2026-12-01T10:00:00.000Z'
const msg = (delivery?: ThreadMessage['delivery']): ThreadMessage => ({ id: 'tm-000000000001', at: AT, text: 'Send the revised email', via: 'follow-up', ...(delivery ? { delivery } : {}) }) as ThreadMessage
const thread = (m: ThreadMessage): OrgThread => ({ id: 'th-000000000001', title: 'The revised email', state: 'pending', createdAt: AT, updatedAt: AT, by: 'task:t1', messages: [m] }) as OrgThread

describe('a reply seen in thread_get reads as read, and still goes', () => {
  const claimed = { state: 'claimed' as const, at: AT, queued: 'qm-reply-1' }
  const seen = { ...claimed, seen: AT }

  it('replyUnread is deliveryOpen without seen', () => {
    expect(deliveryOpen(msg(seen))).toBe(true)
    expect(replyUnread(msg(seen))).toBe(false)
    expect(replyUnread(msg(claimed))).toBe(true)
    expect(replyUnread(msg({ state: 'pending', at: AT }))).toBe(true)
    expect(replyUnread(msg())).toBe(false)
  })

  it('a close by quiet, Acknowledge and his card read a seen reply as read', () => {
    expect(heldWhy(thread(msg(claimed)))).toBe('delivery')
    expect(heldWhy(thread(msg(seen)))).not.toBe('delivery')
    expect(ackOutcome(thread(msg(claimed)), new Map()).waits?.replies).toBe(true)
    expect(ackOutcome(thread(msg(seen)), new Map())).toMatchObject({ outcome: 'closed' })
    expect(replyOnItsWay(thread(msg(claimed)))).toBe(true)
    expect(replyOnItsWay(thread(msg(seen)))).toBe(false)
  })

  it('a reply sent back to pending keeps its seen mark', () => {
    expect(backToPending(seen, AT)).toMatchObject({ state: 'pending', seen: AT, earlierRows: ['qm-reply-1'] })
  })

  it('the readers of "his reply waits" ask replyUnread, the delivery asks deliveryOpen', () => {
    const root = path.resolve(import.meta.dirname, '..', '..', '..')
    const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf-8')
    for (const f of ['src/core/org/thread-ended.ts', 'src/core/org/thread-ack-outcome.ts']) {
      expect(read(f), f).toContain('replyUnread')
      expect(read(f), f).not.toMatch(/messages\.some\(deliveryOpen\)/)
    }
    // The threads of a task below are read by the listing rule's prefilter (thread-view.ts ABOVE_REASONS),
    // whose reason for a reply on its way is replyOnItsWay: replyUnread on every delivery state, seen or not.
    expect(read('src/core/org/thread-popup.ts')).toMatch(/mayListAbove\(/)
    expect(read('src/core/org/thread-popup.ts')).not.toMatch(/messages\.some\(deliveryOpen\)/)
    expect(read('src/core/org/thread-view.ts')).toMatch(/on_its_way: \{ may: \(t: AboveThread\) => replyOnItsWay\(t\)/)
    for (const state of DELIVERY_STATES) for (const seenAt of [undefined, AT]) {
      const m = msg({ state, at: AT, ...(seenAt ? { seen: seenAt } : {}) } as ThreadMessage['delivery'])
      expect(replyOnItsWay(thread(m)), `${state} seen=${!!seenAt}`).toBe(replyUnread(m))
    }
  })
})

describe('the note on a row read early', () => {
  const row = 'Send the revised email\n\n<system-reminder>\nWalnut (threads): already filed under thread th-000000000001.\n</system-reminder>'
  const one = { threadId: 'th-000000000001', messageId: 'tm-000000000001', seenAt: AT }
  const two = { threadId: 'th-000000000002', messageId: 'tm-000000000002', seenAt: AT }

  it('goes after his words as one Walnut hint block per reply, each once, a few hundred bytes each', () => {
    const once = withThreadSeenNote(row, [one])
    expect(once.startsWith(row)).toBe(true)
    expect(hintKindsIn(once)).toEqual(['threads', THREAD_SEEN_HINT])
    expect(once).toContain('Walnut (thread-seen tm-000000000001): You already read his message tm-000000000001 in thread th-000000000001 whole in thread_get at 2026-12-01 10:00 UTC')
    expect(withThreadSeenNote(once, [one])).toBe(once)
    expect(Buffer.byteLength(once) - Buffer.byteLength(row)).toBeLessThan(300)
    expect(withThreadSeenNote(row, [])).toBe(row)
  })

  it('a row carrying replies of several threads notes each one read, the second read too', () => {
    const both = withThreadSeenNote(withThreadSeenNote(row, [one]), [one, two])
    expect(hintKindsIn(both)).toEqual(['threads', THREAD_SEEN_HINT, THREAD_SEEN_HINT])
    expect(both).toContain('(thread-seen tm-000000000002)')
    expect(both.match(/thread-seen tm-000000000001\)/g)).toHaveLength(1)
  })
})
