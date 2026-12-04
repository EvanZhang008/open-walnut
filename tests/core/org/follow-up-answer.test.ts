/**
 * The one judgment every arrival of a person's Follow up makes (src/core/org/follow-up-answer.ts),
 * with the stores mocked: only a person's words answer; a card answer that names no thread finds its
 * letter; the letter is judged before the Board choice, and a card answer never answers a choice;
 * words already on their way into the session settle the decision with the delivery they had and
 * deliver nothing; the companion's voice block is not his words; after the fact, a decision asked
 * again, written on by the node, or answered by newer words of his is not answered by older ones
 * (thread-late.ts answersAfterTheFact); a redrain finds its own Board answer and writes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const T0 = Date.parse('2026-12-04T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

const h = vi.hoisted(() => ({
  threads: new Map<string, Record<string, unknown>>(),
  follower: false,
  reply: vi.fn(),
  choose: vi.fn(),
  board: null as null | Record<string, unknown>,
  card: null as null | { threadId: string; words: string },
}))

vi.mock('../../../src/core/org/threads-store.js', () => ({ threadHolder: async (_task: string, id: string) => (h.threads.get(id) ? { node: 'lead-1', thread: h.threads.get(id) } : null) }))
vi.mock('../../../src/core/org/one-card.js', () => ({ oneCardOn: async () => true, oneCardNow: () => true }))
vi.mock('../../../src/core/org/brief-off.js', () => ({ briefOffOn: async () => true, briefOffNow: () => true }))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => h.follower }))
vi.mock('../../../src/core/human-inbox/letter-ops.js', () => ({ humanReplyAndDeliver: h.reply }))
vi.mock('../../../src/core/boards/board-choice-answer.js', () => ({ answerBoardChoice: h.choose }))
vi.mock('../../../src/core/boards/board-store.js', () => ({ getBoard: async () => h.board }))
vi.mock('../../../src/core/org/card-answer-thread.js', () => ({ cardAnswerLetter: async () => h.card }))

import { answerFollowUp } from '../../../src/core/org/follow-up-answer.js'
import { voiceReplyBlock } from '../../../src/core/sessions/voice-reply.js'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'

const LETTER_TH = 'th-1e771e771e77'
const CHOICE_TH = 'th-c401cec401ce'
/** A letter's thread waiting on him since minute 0. */
const letterThread = (over: Record<string, unknown> = {}) => ({
  id: LETTER_TH, state: 'needs', createdAt: at(0), updatedAt: at(0), by: 'task:lead-1', needsAt: at(0),
  letter: { id: 'lt-beans', task: 'lead-1', options: [] }, messages: [], ...over,
})
/** A Board choice's thread waiting on him since minute 0. */
const choiceThread = (over: Record<string, unknown> = {}) => ({
  id: CHOICE_TH, state: 'needs', createdAt: at(0), updatedAt: at(0), by: 'task:lead-1', needsAt: at(0),
  choice: { board: 'lead-1', id: 'gate-color', options: [{ value: 'green', label: 'Green' }, { value: 'blue', label: 'Blue' }] }, messages: [], ...over,
})
const base = { taskId: 'lead-1', person: true, clientId: 'qm-mobile-garden01' }
const inSession = (sentAt?: number) => ({ inSession: { sessionId: 'sid-lead', messageId: 'qm-mobile-garden01', ...(sentAt !== undefined ? { sentAt } : {}) } })

beforeEach(() => {
  h.threads = new Map([[LETTER_TH, letterThread()], [CHOICE_TH, choiceThread()]])
  h.follower = false
  h.board = null
  h.card = null
  // As the store does: a repeat finds only a turn already on record under its id (none here).
  h.reply.mockReset().mockImplementation(async (_id: string, turn: { repeatOnly?: boolean }) => {
    if (turn.repeatOnly) throw Object.assign(new Error('No reply with this clientId is on record.'), { code: 'not_found' })
    return { delivery: { status: 'queued' } }
  })
  h.choose.mockReset().mockResolvedValue({ choice: {}, delivery: { state: 'skipped', reason: 'in_session' } })
})

describe('answerFollowUp', () => {
  it('a person\'s words on a letter\'s thread answer the letter; an agent\'s, or a browser under automation, never', async () => {
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it' })).toMatchObject({ kind: 'letter', letterId: 'lt-beans', threadId: LETTER_TH })
    expect(h.reply).toHaveBeenCalledWith('lt-beans', expect.objectContaining({ text: 'Release it', clientId: 'qm-mobile-garden01', whileWaiting: true }), expect.anything())
    expect(h.reply.mock.calls[0][1]).not.toHaveProperty('delivered')
    h.reply.mockClear()
    expect(await answerFollowUp({ ...base, person: false, threadId: LETTER_TH, text: 'Release it' })).toBeNull()
    expect(await withAutomatedClient('webdriver', () => answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it' }))).toBeNull()
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('in session: the letter records the delivery his words had and delivers nothing; on a replica, nothing', async () => {
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession() })).toMatchObject({ kind: 'letter' })
    expect(h.reply).toHaveBeenCalledWith('lt-beans', expect.objectContaining({ delivered: { status: 'queued', sessionId: 'sid-lead', messageId: 'qm-mobile-garden01' } }), expect.anything())
    h.reply.mockClear()
    h.follower = true
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession() })).toBeNull()
    expect(h.reply).not.toHaveBeenCalled()
  })

  it('the companion\'s voice block is not his words', async () => {
    const { applyVoiceReply } = await import('../../../src/core/sessions/voice-reply.js')
    expect(applyVoiceReply('Release it')).toContain(voiceReplyBlock())
    await answerFollowUp({ ...base, threadId: LETTER_TH, text: applyVoiceReply('Release it'), ...inSession() })
    expect(h.reply.mock.calls[0][1].text).toBe('Release it')
  })

  it('a card answer naming no thread answers the letter it fits, in his words; never a Board choice', async () => {
    h.card = { threadId: LETTER_TH, words: 'Release it' }
    expect(await answerFollowUp({ ...base, text: 'Answer to "Release the bean seeds?": Release it' })).toMatchObject({ kind: 'letter' })
    expect(h.reply.mock.calls[0][1].text).toBe('Release it')
    h.card = null
    expect(await answerFollowUp({ ...base, text: 'Blue' })).toBeNull()
    expect(h.choose).not.toHaveBeenCalled()
  })

  it('a Board choice\'s thread: his words pick the option; in session it is recorded and not delivered', async () => {
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession() })).toMatchObject({ kind: 'choice', board: 'lead-1', choiceId: 'gate-color', option: 'blue' })
    expect(h.choose).toHaveBeenCalledWith('lead-1', 'gate-color', { option: 'blue' }, { kind: 'human' }, { inSession: true })
    h.choose.mockClear()
    // Live (the leader's own route): the Board delivers it.
    await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue' })
    expect(h.choose).toHaveBeenCalledWith('lead-1', 'gate-color', { option: 'blue' }, { kind: 'human' }, {})
  })

  it('after the fact: his words of minute 5 answer a decision waiting since minute 0 with nothing newer', async () => {
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession(T0 + 5 * 60_000) })).toMatchObject({ kind: 'letter' })
    expect(h.reply).toHaveBeenCalledWith('lt-beans', expect.objectContaining({ whileWaiting: true, flagsAt: T0 + 5 * 60_000 }), expect.anything())
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(T0 + 5 * 60_000) })).toMatchObject({ kind: 'choice' })
  })

  it('after the fact, never over something newer: asked again, written by the node, or newer words of his', async () => {
    const sentAt = T0 + 5 * 60_000
    for (const newer of [{ needsAt: at(7) }, { replyAt: at(7) }, { lineState: at(7) }, { createdAt: at(7) },
      { messages: [{ id: 'tm-1', at: at(8), text: 'Hold off for now', via: 'follow-up', key: 'qm-mobile-garden02' }] }]) {
      h.threads.set(LETTER_TH, letterThread(newer))
      h.threads.set(CHOICE_TH, choiceThread(newer))
      h.reply.mockClear()
      h.choose.mockClear()
      expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession(sentAt) }), JSON.stringify(newer)).toBeNull()
      // Not a new turn: only the send already on record by its id (none here).
      expect(h.reply.mock.calls.every((c) => c[1].repeatOnly === true), JSON.stringify(newer)).toBe(true)
      expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(sentAt) }), JSON.stringify(newer)).toBeNull()
      expect(h.choose).not.toHaveBeenCalled()
    }
    // His own message under this send's id (filed by another way first) is no newer word of his.
    h.threads.set(LETTER_TH, letterThread({ messages: [{ id: 'tm-2', at: at(9), text: 'Release it', via: 'follow-up', key: 'qm-mobile-garden01' }] }))
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession(sentAt) })).toMatchObject({ kind: 'letter' })
    // The node's turn ending after his words is it reading them: still answered (the session's turn end is not compared here).
  })

  it('after the fact, a redrain: the choice it answered reads as its own and is not written again; another answer leaves a follow-up', async () => {
    h.threads.set(CHOICE_TH, choiceThread({ state: 'answered', closed: { how: 'acked', at: at(10), by: 'human' }, choice: { ...choiceThread().choice, done: true } }))
    h.board = { choices: { 'gate-color': { option: 'blue', at: at(10) } } }
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(T0 + 5 * 60_000) })).toMatchObject({ kind: 'choice', option: 'blue' })
    expect(h.choose).not.toHaveBeenCalled()
    h.board = { choices: { 'gate-color': { option: 'green', at: at(10) } } }
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(T0 + 5 * 60_000) })).toBeNull()
    // An agent's answer of the same option is not his: a follow-up.
    h.board = { choices: { 'gate-color': { option: 'blue', at: at(10), by: 'task:lead-1' } } }
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(T0 + 5 * 60_000) })).toBeNull()
    // Live, an ended choice is never answered.
    h.board = { choices: { 'gate-color': { option: 'blue', at: at(10) } } }
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession() })).toBeNull()
  })

  it('a store refusal (answered a moment ago) leaves a follow-up', async () => {
    h.reply.mockReset().mockRejectedValue(Object.assign(new Error('answered a moment ago'), { code: 'already_answered' }))
    h.choose.mockRejectedValue(Object.assign(new Error('This choice was answered a moment ago'), { code: 'choice_answered' }))
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession() })).toBeNull()
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession() })).toBeNull()
  })
})
