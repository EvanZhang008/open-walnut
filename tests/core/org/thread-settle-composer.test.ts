/**
 * The settled rule with threads_reply_is_card in force (src/core/org/thread-settle.ts typedInChat):
 * only words typed in the chat's own composer (`via: 'chat'`) count as typed in that chat, for the
 * question's row and for his later message alike. A card's Follow up proves he saw that card, not
 * the chat, so the settled rule never closes a card on it (2026-12-03: the next Follow up to the same
 * session closed the card with all three marked known). On its own card a Follow up is his receipt
 * for the answers above it (2026-12-04). With the switch off the rule is today's. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { settleFile, settleVerdict } from '../../../src/core/org/thread-settle.js'
import { cardView } from '../../../src/core/org/thread-view.js'

// The marks are read only with the switch in force (reads-nothing.ts, review round 3, S3).
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))
const TASK = 'garden-lead'
const T0 = Date.parse('2026-12-03T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const SID = 'sess-garden-1'
const ASKS: Array<[string, string]> = [['Which gates need a latch?', 'The two south gates.'], ['Does the shop have the latches?', 'Yes, at 18 a pair.'], ['When can they go on?', 'On Monday morning.']]

/**
 * q1, q2, q3 sent as `via` into one thread, each answered a minute later with its own part; then
 * another message of his, sent the same way to the same session, opens another thread. `on`: filed
 * with the switch in force (each later message reads nothing, threads-model.ts readsNothingNow).
 */
function threeAsked(via: 'chat' | 'follow-up', on: boolean): { file: ThreadsFile; id: string; next: string } {
  inForce(on)
  const one = fileMessage(emptyThreads(TASK), { text: ASKS[0][0], via: 'chat', sid: SID, at: at(0), newThreadId: 'th-gate01' })
  const messages: ThreadMessage[] = ASKS.map(([q, a], i) => ({
    id: `tm-00000000a00${i + 1}`, at: at(i * 3), text: q, via, sid: SID,
    ...(on && i > 0 ? { readsNothing: true as const } : {}),
    answer: { text: a, at: at(i * 3 + 1), sid: SID, ...(on ? { part: true as const } : {}) },
  }))
  const t: OrgThread = { ...one.thread, state: 'answered', messages }
  const next = fileMessage({ ...one.file, threads: [t] }, { text: 'Is the fence paint dry yet?', via, sid: SID, at: at(20), newThreadId: 'th-paint02' })
  const file = on ? { ...next.file, threads: next.file.threads.map((x) => (x.id === next.thread.id ? { ...x, messages: x.messages.map((m) => ({ ...m, readsNothing: true as const })) } : x)) } : next.file
  return { file, id: t.id, next: next.thread.id }
}
const verdictOf = (f: { file: ThreadsFile; id: string }, replyIsCard: boolean) => settleVerdict(f.file.threads.find((t) => t.id === f.id)!, f.file, { now: NOW, replyIsCard })

describe('the settled rule reads only the chat composer as his chat while the reply is the card', () => {
  it('q1, q2, q3 as card Follow ups, each answered, then another Follow up: the thread stays answered, no settle closes it', () => {
    const f = threeAsked('follow-up', true)
    expect(verdictOf(f, true)).toEqual({ closes: false, why: 'not_chat' })
    const r = settleFile(f.file, { now: NOW, replyIsCard: true, except: new Set([f.next]) })
    expect(r.closed).toEqual([])
    const t = r.file.threads.find((x) => x.id === f.id)!
    expect(t.state).toBe('answered')
    // Each Follow up came two minutes after the answer above it on its card: his receipt for it
    // (reads-nothing.ts readsNothingOnItsThread, 2026-12-04); the last answer waits for him.
    expect(cardView(t, undefined, { reply: true }).entries?.map((e) => e.text)).toEqual([ASKS[2][1]])
  })

  it('the same typed in the chat composer: it settles as today', () => {
    const f = threeAsked('chat', true)
    expect(verdictOf(f, true)).toEqual({ closes: true, seenAt: at(20) })
  })

  it('switch off: both settle as today', () => {
    expect(verdictOf(threeAsked('follow-up', false), false)).toEqual({ closes: true, seenAt: at(20) })
    expect(verdictOf(threeAsked('chat', false), false)).toEqual({ closes: true, seenAt: at(20) })
    // The option unset is the switch off.
    const f = threeAsked('follow-up', false)
    expect(settleVerdict(f.file.threads.find((t) => t.id === f.id)!, f.file, { now: NOW })).toEqual({ closes: true, seenAt: at(20) })
  })
})
