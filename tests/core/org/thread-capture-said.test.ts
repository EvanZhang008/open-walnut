/**
 * The note on his message with the line's word on its reply in force (experiment threads_reply_said,
 * slice 3d; thread-capture.ts threadHintText, thread-capture-said.ts): his message's number right
 * after where it went (" as #58") and update among the states, in about 15 bytes a message; with it
 * off, today's words to the byte; and the number is the one the store's own step gives. Invented
 * garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-capture-said'))
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { saidNoteOf } from '../../../src/core/org/thread-capture-said.js'
import { emptyThreads, fileMessage } from '../../../src/core/org/threads-model.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { withRequests, FIRST_MARKS } from '../../../src/core/org/thread-requests-write.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const base: ThreadHintState = { threadId: 'th-aaaaaa02', title: 'Bulb depth', created: false, followUp: false, duplicate: false, open: [], closed: [], card: true }

afterEach(() => { setReplySaid(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setThreadsRequests(false); _forgetNumberMarks() })

describe('the note says his number and update only with the contract in force', () => {
  const shapes: Array<[string, ThreadHintState]> = [
    ['filed under', base],
    ['a follow-up', { ...base, followUp: true }],
    ['a follow-up he reopened', { ...base, followUp: true, joined: 'reopened' }],
    ['right after his last', { ...base, joined: 'recent' }],
    ['already filed', { ...base, duplicate: true }],
    ['a new thread', { ...base, created: true }],
    ['a new thread he branched out', { ...base, created: true, branchedOut: { id: 'th-aaaaaa01', title: 'Bulbs' } }],
  ]

  it.each(shapes)('%s: today\'s words with no said; the number right after where it went, and update, with it', (_name, s) => {
    const today = threadHintText(s)
    expect(threadHintText({ ...s, said: undefined })).toBe(today)
    const on = threadHintText({ ...s, said: { req: 58 } })
    expect(on).toContain(' as #58')
    expect(on.replace(' as #58', '').replace('working, update, waiting', 'working, waiting')).toBe(today)
    // " as #58" and ", update": the per-message cost of the contract.
    expect(bytes(on) - bytes(today)).toBeLessThanOrEqual(15)
  })

  it('a message that is no request (a reaction, a choice): no number, update still among the states', () => {
    const on = threadHintText({ ...base, joined: 'reaction', said: {} })
    expect(on).not.toMatch(/#\d/)
    expect(on).toContain('state: working, update, waiting, answered, done')
  })

  it('the place of the number reads as the note reads: right after where it went', () => {
    expect(threadHintText({ ...base, said: { req: 3 } })).toMatch(/^filed under thread th-aaaaaa02 "Bulb depth" as #3\. End your reply with: /)
    expect(threadHintText({ ...base, followUp: true, said: { req: 4 } })).toMatch(/^a follow-up in thread th-aaaaaa02 "Bulb depth", filed there as #4\. /)
  })
})

describe('the number is the one the store\'s own step gives', () => {
  const at = '2026-12-10T09:00:00.000Z'
  const empty = emptyThreads('t-garden')
  const inForce = () => { setOneMatter(true); setReplyTag(true); setReplyIsCard(true); setThreadsRequests(true); setReplySaid(true) }

  it('not in force: no note part', async () => {
    const plan = fileMessage(empty, { text: 'How deep do bulbs go?', via: 'chat', at, newThreadId: 'th-aaaaaa02', messageId: 'tm-1' })
    expect(await saidNoteOf('t-garden', empty, plan.file, plan.message.id, at)).toBeUndefined()
    setReplySaid(true)
    expect(await saidNoteOf('t-garden', empty, plan.file, plan.message.id, at)).toBeUndefined()
  })

  it('in force: his first message is #1, and his next one on that thread takes the number withRequests gives it', async () => {
    inForce()
    const one = fileMessage(empty, { text: 'How deep do bulbs go?', via: 'chat', at, newThreadId: 'th-aaaaaa02', messageId: 'tm-1' })
    expect(await saidNoteOf('t-garden', empty, one.file, one.message.id, at)).toEqual({ req: 1 })
    const stored = withRequests(empty, one.file, { node: 't-garden', marks: FIRST_MARKS, at }).file
    const two = fileMessage(stored, { text: 'And compost first?', via: 'follow-up', threadId: 'th-aaaaaa02', at: '2026-12-10T09:05:00.000Z', newThreadId: 'th-aaaaaa03', messageId: 'tm-2' })
    const note = await saidNoteOf('t-garden', stored, two.file, two.message.id, '2026-12-10T09:05:00.000Z')
    const filed = withRequests(stored, two.file, { node: 't-garden', marks: { req: 2, thread: 2 }, at: '2026-12-10T09:05:00.000Z' }).file
    const req = filed.threads.flatMap((t) => t.messages).find((m) => m.id === two.message.id)?.req
    expect(req).toBeGreaterThanOrEqual(1)
    expect(note).toEqual({ req })
  })
})
