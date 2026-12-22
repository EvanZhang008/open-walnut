/**
 * A message of his filed late never takes the card back (src/core/org/thread-late.ts, used by
 * threads-model.ts fileMessage). The order the review of the companion's direct sends found: his
 * Follow up at minute 5 reached the session without the leader, the node's answer at minute 7
 * reached the leader first (the card answered and shown to him), and the drain at minute 10 files
 * the minute-5 words. The card stays answered, `updatedAt` never moves back, the message sits in its
 * place by time; a thread waiting on his decision keeps its ask and options; a thread closed since
 * stays closed. A message with nothing newer than it from the node is filed as a live one is.
 *
 * Late is the caller's word (`filedLate`, only the drain's filing says it): a live message is filed
 * as on main whatever the times say. The order the second review found: a host whose clock runs two
 * minutes ahead stamps the node's answer (a transcript row) after his live answer to it, which must
 * still move the card to working and clear its options.
 */
import { describe, it, expect } from 'vitest'
import { emptyThreads, fileMessage, SAME_CONVERSATION_MS, setAnswers, updateThread, type FileMessageInput, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { isLateFor, placedByTime } from '../../../src/core/org/thread-late.js'

const T0 = Date.parse('2026-12-04T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'task:lead-1' as const
/** A filing after the fact (the drain's), with the node session's last turn end when given. */
const LATE = (nodeTurnEnd?: string): Pick<FileMessageInput, 'filedLate'> => ({ filedLate: nodeTurnEnd ? { nodeTurnEnd } : {} })

/** A thread his first question opened, answered by the node at minute 1. */
function answeredAtOne(): { file: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'Which bed gets the tomatoes?', via: 'chat', at: at(0), joinRecent: SAME_CONVERSATION_MS }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'The east bed: it has the most sun.', at: at(1) }]])).file
  f = updateThread(f, id, { state: 'answered', reply: 'The east bed gets the tomatoes: it has the most sun.' }, NODE, at(1)).file
  return { file: f, id }
}

describe('a message filed late', () => {
  it('the review\'s order: answered at minute 7, his minute-5 words filed at minute 10 leave the card answered and shown', () => {
    let { file: f, id } = answeredAtOne()
    // The node answered his Follow up at minute 7; the leader took that line first.
    f = updateThread(f, id, { state: 'answered', reply: 'Staked them too: the east bed tomatoes are tied to canes.' }, NODE, at(7)).file
    const before = f.threads[0]
    expect(shownToHim(before, undefined, Date.parse(at(10)))).toBe(true)
    const r = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), key: 'qm-mobile-late0000001', reopenWithin: 10 * 60_000, ...LATE() })
    const t = r.file.threads[0]
    expect(t.state).toBe('answered')
    expect(t.updatedAt).toBe(before.updatedAt)
    expect(t.reply).toBe(before.reply)
    expect(shownToHim(t, undefined, Date.parse(at(10)))).toBe(true)
    expect(t.messages.map((m) => m.text)).toEqual(['Which bed gets the tomatoes?', 'and stake them'])
    expect(r.duplicate).toBe(false)
    // The drain again (the same message id): one message.
    const again = fileMessage(r.file, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), key: 'qm-mobile-late0000001', ...LATE() })
    expect(again.duplicate).toBe(true)
  })

  it('placed by its time among later messages of his', () => {
    let { file: f, id } = answeredAtOne()
    f = fileMessage(f, { text: 'what about the peppers', via: 'follow-up', threadId: id, at: at(8) }).file
    f = updateThread(f, id, { state: 'answered', reply: 'Peppers go in the west bed, next to the wall.' }, NODE, at(9)).file
    const t = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), key: 'qm-mobile-late0000002', ...LATE() }).file.threads[0]
    expect(t.messages.map((m) => m.text)).toEqual(['Which bed gets the tomatoes?', 'and stake them', 'what about the peppers'])
    expect(t.state).toBe('answered')
    expect(placedByTime([], t.messages[0])).toEqual([t.messages[0]])
  })

  it('the node\'s session ended a turn after it: late, even with no thread write after it', () => {
    const { file: f, id } = answeredAtOne()
    expect(isLateFor(f.threads[0], at(5), at(6))).toBe(true)
    const t = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), ...LATE(at(6)) }).file.threads[0]
    expect(t.state).toBe('answered')
  })

  it('not late (nothing newer from the node): filed as a live one is, the node\'s turn again', () => {
    const { file: f, id } = answeredAtOne()
    expect(isLateFor(f.threads[0], at(5), at(4))).toBe(false)
    const t = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), ...LATE(at(4)) }).file.threads[0]
    expect(t.state).toBe('working')
    expect(t.updatedAt).toBe(at(5))
    expect(t.messages.at(-1)!.text).toBe('and stake them')
  })

  it('a thread put to him as a decision after it keeps its ask and options', () => {
    let { file: f, id } = answeredAtOne()
    const needs = {
      state: 'needs' as const, ask: 'Which bed gets the tomatoes this spring?',
      reply: 'The east bed has the most sun; the west bed drains better after rain. I recommend the east bed.',
      options: [{ label: 'East bed', detail: 'Most sun, planted this week', recommended: true }, { label: 'West bed', detail: 'Drains better, planted next week' }],
      user_kind: 'user_own', user_kind_why: 'Only he decides where his garden goes',
    }
    f = updateThread(f, id, needs as never, NODE, at(7)).file
    const before = f.threads[0]
    expect(before.state).toBe('needs')
    const t = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), key: 'qm-mobile-late0000003', ...LATE() }).file.threads[0]
    expect(t.state).toBe('needs')
    expect(t.ask).toBe(before.ask)
    expect(t.options).toEqual(before.options)
    expect(t.updatedAt).toBe(before.updatedAt)
  })

  it('a thread closed after it stays closed, the message kept there; never a new thread', () => {
    let { file: f, id } = answeredAtOne()
    f = updateThread(f, id, { close: 'acked' } as never, 'human', at(7)).file
    expect(f.threads[0].closed).toBeTruthy()
    const r = fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), key: 'qm-mobile-late0000004', reopenWithin: 10 * 60_000, ...LATE() })
    expect(r.created).toBe(false)
    expect(r.file.threads).toHaveLength(1)
    expect(r.file.threads[0].closed).toBeTruthy()
    expect(r.file.threads[0].messages.map((m) => m.text)).toEqual(['Which bed gets the tomatoes?', 'and stake them'])
  })

  it('a live message is never judged late: the review\'s order with a host clock two minutes ahead', () => {
    // The node answered at leader minute 1, its transcript row stamped minute 3 by a host clock ahead.
    let f = fileMessage(emptyThreads('lead-1'), { text: 'Which bed gets the tomatoes?', via: 'chat', at: at(0), joinRecent: SAME_CONVERSATION_MS }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'East or west: your pick.', at: at(3) }]])).file
    const needs = {
      state: 'needs' as const, ask: 'Which bed gets the tomatoes this spring?', reply: 'The east bed has the most sun. I recommend it. Once you pick, I plant the tomatoes there this week.',
      options: [{ label: 'East bed', recommended: true }, { label: 'West bed' }], user_kind: 'user_own', user_kind_why: 'Only he decides where his garden goes',
    }
    f = updateThread(f, id, needs as never, NODE, at(1)).file
    // He answers live at leader minute 2: the card goes to working and its options clear, as on main.
    const live = fileMessage(f, { text: 'go with the east bed, and check the west one too', via: 'follow-up', threadId: id, at: at(2) }).file.threads[0]
    expect(live.state).toBe('working')
    expect(live.options).toBeUndefined()
    expect(live.updatedAt).toBe(at(2))
    expect(live.messages.at(-1)!.text).toBe('go with the east bed, and check the west one too')
    // The same on an answered card: the node's turn again.
    const answered = updateThread(f, id, { state: 'answered', reply: 'East bed it is.' }, NODE, at(1)).file
    expect(fileMessage(answered, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(2) }).file.threads[0].state).toBe('working')
  })

  it('after the fact, an answer stamped by a host clock ahead does not make it late (only this leader\'s times are compared)', () => {
    // The node answered at leader minute 1; its transcript row reads minute 9 on a host clock ahead.
    let f = fileMessage(emptyThreads('lead-1'), { text: 'Which bed gets the tomatoes?', via: 'chat', at: at(0), joinRecent: SAME_CONVERSATION_MS }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'The east bed: it has the most sun.', at: at(9) }]])).file
    f = updateThread(f, id, { state: 'answered', reply: 'The east bed gets the tomatoes: it has the most sun.' }, NODE, at(1)).file
    expect(f.threads[0].messages[0].answer?.at).toBe(at(9))
    expect(isLateFor(f.threads[0], at(5))).toBe(false)
    expect(fileMessage(f, { text: 'and stake them', via: 'follow-up', threadId: id, at: at(5), ...LATE() }).file.threads[0].state).toBe('working')
  })
})
