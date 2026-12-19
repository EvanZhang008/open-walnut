/**
 * With threads_settle_seen_own on, a short new request he types on an answered card is no reaction to it: a done
 * line with a seen claim for it never closes the card over the result he asked for (review r31 r3, Md1: a fallback read
 * any words of 40 characters with no question mark as a plain ok). Test data is invented.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-settle-seen-short-request'))

import { emptyThreads, fileMessage, updateThread } from '../../../src/core/org/threads-model.js'
import { setSettleSeenOwn, reactedOnItsCard } from '../../../src/core/org/thread-settle.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'

const TASK = 'orchard-lead', SID = 'sess-x', T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (m: number) => new Date(T0 + m * 60_000).toISOString()
// Two English and two Chinese short requests (the Chinese ones: count the north row too; and run the tests as well).
const REQUESTS = ['Now redo the north row too.', 'also do the same for staging', '\u518d\u628a\u5317\u8fb9\u90a3\u6392\u4e5f\u7b97\u4e00\u4e0b', '\u90a3\u987a\u4fbf\u628a\u6d4b\u8bd5\u8dd1\u4e86']

function filed(his: string) {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the plums be thinned?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-0101a0b1' })
  const t = { ...one.thread, state: 'answered' as const, reply: 'In early June.', messages: [{ ...one.thread.messages[0], answer: { text: 'In early June, to a hand apart.', at: at(1), sid: SID } }] }
  return fileMessage({ ...one.file, threads: [t] } as never, { text: his, via: 'follow-up', sid: SID, at: at(10), threadId: 'th-0101a0b1' })
}

const RESULT = 'Redone: the north row is 14, not 12 as I said.'

function run(his: string, seen: boolean) {
  const r = filed(his)
  const f = r.file
  const line = { id: 'th-0101a0b1', title: 'Plums', state: 'done', progress: RESULT, ...(seen ? { seen: true } : {}) }
  const plan = planThreadWrites(f, [line] as never, [], {}, false, undefined, T0 + 20 * 60_000)
  let closed: unknown = null
  try { closed = updateThread(f, 'th-0101a0b1', plan.writes[0].patch, 'node', at(20), undefined, { line: true }).thread.closed ?? null } catch { closed = null }
  return { reacted: reactedOnItsCard(f.threads.find((x) => x.id === 'th-0101a0b1')!), closed }
}

describe('a short new request on the card is no reaction to it (threads_settle_seen_own)', () => {
  afterEach(() => setSettleSeenOwn(false))
  for (const on of [true, false]) for (const his of REQUESTS) for (const seen of [true, false]) {
    it(`switch ${on ? 'on' : 'off'}, seen claim ${seen}: ${JSON.stringify(his)} keeps the card open`, () => {
      setSettleSeenOwn(on)
      const r = run(his, seen)
      expect(r.reacted).toBe(false)
      expect(r.closed).toBeNull()
    })
  }
})
