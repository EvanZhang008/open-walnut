/**
 * His Acknowledge of a question in words (review r1 of stage 2, finding 2; his design: "Need you to read
 * (Acknowledge or a reply-to it makes it Acknowledged)"): with the switch's reading on (his own press,
 * threads_conversation_status), an ask with no choices is read like any reply for him (thread-requests-ack.ts
 * namedRepliesRead, thread-requests-write.ts actOnNamed) and reads Acknowledged; an ask WITH choices is
 * still refused (`no_answer`) and never marked; without the reading, both as before. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { namedRepliesRead } from '../../../src/core/org/thread-requests-ack.js'
import { FIRST_MARKS, withRequests, type NamedReply } from '../../../src/core/org/thread-requests-write.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const NODE = 'node-garden'
const at = (min: number) => new Date(Date.parse('2026-12-21T08:00:00.000Z') + min * 60_000).toISOString()
const ID = 'th-askwords0001'
const RID = 'rp-askwords0001'
function thread(options?: string[]): OrgThread {
  const ask: ThreadReply = { name: 'A1', id: RID, n: 2, at: at(5), filedAt: at(5), kind: 'ask', text: 'Which day suits the hedge cutting?', from: 'ask', ask: 'Which day suits the hedge cutting?', ...(options ? { options, askId: 'ask-hedge' } : {}) }
  const m = { id: 'tm-askwords0001', at: at(1), text: 'Can the hedge be cut this week?', via: 'chat', n: 1, req: 1, round: 'A', replies: [ask] } as ThreadMessage
  return { id: ID, title: 'Hedge', state: 'needs', messages: [m], createdAt: at(0), updatedAt: at(5), tno: 1, nextN: 3, ...(options ? { askId: 'ask-hedge' } : {}) } as OrgThread
}
const file = (t: OrgThread): ThreadsFile => ({ version: 1, taskId: NODE, threads: [t] })
const named: NamedReply[] = [{ req: 1, name: 'A1' }]
const acked = (t: OrgThread, replies: NamedReply[]) => withRequests(file(t), file(t), { node: NODE, marks: { req: 2, thread: 2 }, at: at(9), acts: { thread: ID, seen: [], replies } }).file.threads[0]!
const NOW = Date.parse(at(10))

describe('his Acknowledge of a question in words', () => {
  it('is read like any reply for him with the reading on; refused as a decision without it', () => {
    expect(namedRepliesRead(thread(), named)[0]).toMatchObject({ code: 'no_answer' })
    const read = namedRepliesRead(thread(), named, undefined, { asksInWords: true })[0]!
    expect(read.code).toBeUndefined()
    expect(read.ask).toBe(true)
    expect(read.reply?.id).toBe(RID)
  })

  it('a decision with choices is still refused, whatever the reading', () => {
    expect(namedRepliesRead(thread(['Monday', 'Friday']), named, undefined, { asksInWords: true })[0]).toMatchObject({ code: 'no_answer' })
  })

  it('one acted on already is told already_read', () => {
    const t = thread()
    const done = { ...t, messages: [{ ...t.messages[0]!, replies: [{ ...t.messages[0]!.replies![0]!, acted: { at: at(6), how: 'ack' as const } }] }] } as OrgThread
    expect(namedRepliesRead(done, named, undefined, { asksInWords: true })[0]).toMatchObject({ code: 'already_read' })
  })

  it('the write marks it acted (ack) only when named as a question in words; it then reads Acknowledged', () => {
    expect(status5Of(thread(), NOW).messages[RID]).toBe('decide')
    const marked = acked(thread(), [{ ...named[0]!, ask: true }])
    expect(marked.messages[0]!.replies![0]!.acted).toEqual({ at: at(9), how: 'ack' })
    expect(status5Of(marked, NOW).messages[RID]).toBe('acknowledged')
    expect(acked(thread(), named).messages[0]!.replies![0]!.acted, 'named as before: never marked').toBeUndefined()
  })

  it('a decision with choices named as a question is never marked by an Acknowledge', () => {
    const t = acked(thread(['Monday', 'Friday']), [{ ...named[0]!, ask: true }])
    expect(t.messages[0]!.replies![0]!.acted?.how ?? null).not.toBe('ack')
  })
})
