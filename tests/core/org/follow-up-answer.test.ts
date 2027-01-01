/**
 * The one judgment every arrival of a person's Follow up makes (src/core/org/follow-up-answer.ts),
 * with the stores mocked: only a person's words answer; a card answer that names no thread finds its
 * letter; the letter is judged before the Board choice, and a card answer never answers a choice;
 * words already on their way into the session settle the decision with the delivery they had and
 * deliver nothing; the companion's voice block is not his words; after the fact, a decision asked
 * again, opened after them, closed or ended, or answered by newer words of his is not answered by
 * older ones, and the node's own writes after his words (its reply, a status line) do not count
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
  getLetter: vi.fn(),
  send: vi.fn(),
}))

vi.mock('../../../src/core/org/threads-store.js', () => ({ threadHolder: async (_task: string, id: string) => (h.threads.get(id) ? { node: 'lead-1', thread: h.threads.get(id) } : null) }))
vi.mock('../../../src/core/org/one-card.js', () => ({ oneCardOn: async () => true, oneCardNow: () => true }))
vi.mock('../../../src/core/org/brief-off.js', () => ({ briefOffOn: async () => true, briefOffNow: () => true }))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => h.follower, isCompanion: () => false }))
vi.mock('../../../src/core/human-inbox/letter-ops.js', () => ({ humanReplyAndDeliver: h.reply, wordsAnswerLine: () => 'RULE-FROM-THE-BUTTONS' }))
vi.mock('../../../src/core/human-inbox/store.js', async (orig) => ({ ...(await orig<object>()), getLetter: h.getLetter }))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ performSessionSend: h.send }))
vi.mock('../../../src/core/boards/board-choice-answer.js', () => ({ answerBoardChoice: h.choose }))
vi.mock('../../../src/core/boards/board-store.js', () => ({ getBoard: async () => h.board }))
vi.mock('../../../src/core/org/card-answer-thread.js', () => ({ cardAnswerLetter: async () => h.card }))

import { answerFollowUp, LETTER_UNREAD_LINE, picturesLeftDecision, settledInSessionNote, tellSettledInSession } from '../../../src/core/org/follow-up-answer.js'
import { withImagePaths } from '../../../src/core/sessions/cloud-images.js'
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
  it.each([['letter', LETTER_TH], ['choice', CHOICE_TH]])('words begun before a %s came do not answer it; begun with it before him they do', async (kind, threadId) => {
    expect(await answerFollowUp({ ...base, threadId, text: 'Green', drewTo: at(-5) })).toBeNull()
    // The letter is only asked whether this very send is on record.
    expect([h.reply.mock.calls.filter(([, turn]) => !turn.repeatOnly).length, h.choose.mock.calls.length]).toEqual([0, 0])
    expect(await answerFollowUp({ ...base, threadId, text: 'Green', drewTo: at(0) })).toMatchObject({ kind, threadId })
  })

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
    // Live (the leader's own route): the Board delivers it, with the words he typed.
    await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue' })
    expect(h.choose).toHaveBeenCalledWith('lead-1', 'gate-color', { option: 'blue' }, { kind: 'human' }, { said: 'Blue' })
  })

  it('after the fact: his words of minute 5 answer a decision waiting since minute 0 with nothing newer', async () => {
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession(T0 + 5 * 60_000) })).toMatchObject({ kind: 'letter' })
    expect(h.reply).toHaveBeenCalledWith('lt-beans', expect.objectContaining({ whileWaiting: true, flagsAt: T0 + 5 * 60_000 }), expect.anything())
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(T0 + 5 * 60_000) })).toMatchObject({ kind: 'choice' })
  })

  it('after the fact, never when something made his words stale: asked again, opened after them, closed, ended, or newer words of his', async () => {
    const sentAt = T0 + 5 * 60_000
    // Asked again: put in needs after them, or its card written again while it still waits on him.
    for (const newer of [{ needsAt: at(7) }, { replyAt: at(7), reply: 'Straw or bark: which one?' }, { createdAt: at(7) }, { closed: { how: 'acked', at: at(7), by: 'human' } },
      { letter: { id: 'lt-beans', task: 'lead-1', options: [], done: true }, choice: { ...choiceThread().choice, done: true, off: true } },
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
  })

  it('after the fact, the node\'s own writes after his words that move the card on do not make them late: its reply, a status line, another write', async () => {
    const sentAt = T0 + 5 * 60_000
    for (const own of [{ state: 'working', replyAt: at(7), reply: 'Ordering ten now' }, { state: 'working', lineState: at(7) }, { updatedAt: at(7), by: 'task:lead-1' },
      { state: 'answered', lineState: at(7), replyAt: at(7), updatedAt: at(7), reply: 'Ordered ten' }]) {
      h.threads.set(LETTER_TH, letterThread(own))
      h.threads.set(CHOICE_TH, choiceThread(own))
      h.reply.mockClear()
      h.choose.mockClear()
      expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession(sentAt) }), JSON.stringify(own)).toMatchObject({ kind: 'letter' })
      // A new turn, checked again under the letter's lock (an answer recorded meanwhile wins there).
      expect(h.reply).toHaveBeenCalledWith('lt-beans', expect.objectContaining({ whileWaiting: true }), expect.anything())
      expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession(sentAt) }), JSON.stringify(own)).toMatchObject({ kind: 'choice' })
      expect(h.choose).toHaveBeenCalledWith('lead-1', 'gate-color', { option: 'blue' }, { kind: 'human' }, { inSession: true })
    }
    // Live (no sentAt), a thread the node moved out of needs is not waiting on him: a follow-up, as on the leader's route.
    h.threads.set(LETTER_TH, letterThread({ state: 'working', lineState: at(7) }))
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession() })).toBeNull()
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

  it('the drained answer\'s note reads as the leader\'s reply frame: the reading rule, never an instruction against asking', async () => {
    // A letter with no recommended option and unclear words: the note carries the reading rule its caller
    // hands in (letter-ops.ts wordsAnswerLine for the letter's buttons, the frame's own sentence; the drain
    // test reads the real one), and adds no instruction against asking.
    const rule = 'A bare yes ("ok", "K") names none of your options: ask them which one.'
    const letter = settledInSessionNote('K', { kind: 'letter', letterId: 'lt-beans', threadId: LETTER_TH, delivery: { status: 'queued' } }, rule)
    expect(letter).toContain(rule)
    expect(letter).toContain('lt-beans')
    expect(letter).toContain('"K"')
    expect(letter.replace(rule, '')).not.toMatch(/\bask\b/i)
    // The Board half names what the Board recorded and says nothing about asking.
    for (const option of ['blue', undefined]) {
      const board = settledInSessionNote('Blue', { kind: 'choice', board: 'lead-1', choiceId: 'gate-color', threadId: CHOICE_TH, ...(option ? { option } : {}) })
      expect(board).toContain('gate-color')
      expect(board).not.toMatch(/\bask\b/i)
    }
  })

  it('a letter that cannot be read: the note still carries a reading rule, within the longest rule\'s bytes', async () => {
    const answer = { kind: 'letter' as const, letterId: 'lt-beans', threadId: LETTER_TH, delivery: { status: 'queued' as const } }
    const noteOf = async () => (h.send.mock.calls.at(-1)![0] as { text: string; wake: boolean }).text
    h.send.mockReset().mockResolvedValue({ ok: true })
    h.getLetter.mockReset().mockRejectedValue(new Error('EIO: letter store unreadable'))
    await tellSettledInSession('sid-lead', 'qm-mobile-garden01', 'K', answer)
    expect(await noteOf()).toContain(LETTER_UNREAD_LINE)
    const { WORDS_ANSWER_ASK_LINE } = await vi.importActual<typeof import('../../../src/core/human-inbox/letter-ops.js')>('../../../src/core/human-inbox/letter-ops.js')
    expect(Buffer.byteLength(LETTER_UNREAD_LINE)).toBeLessThanOrEqual(Buffer.byteLength(WORDS_ANSWER_ASK_LINE))
    // Not on record at all: the same rule. A letter read gets the rule its buttons give.
    h.getLetter.mockResolvedValue(null)
    await tellSettledInSession('sid-lead', 'qm-mobile-garden01', 'K', answer)
    expect(await noteOf()).toContain(LETTER_UNREAD_LINE)
    h.getLetter.mockResolvedValue({ id: 'lt-beans', actions: [{ id: 'a', label: 'Beans', recommended: true }] })
    await tellSettledInSession('sid-lead', 'qm-mobile-garden01', 'K', answer)
    expect(await noteOf()).toContain('RULE-FROM-THE-BUTTONS')
    expect(h.send.mock.calls.every(([c]) => (c as { wake: boolean }).wake === false)).toBe(true)
  })

  it('a picture send that stayed a follow-up names the open decision it left, and nothing else does', async () => {
    const pictured = withImagePaths('Like this one', ['/home/dev/.walnut/uploads/bed.png'])
    expect(await picturesLeftDecision('lead-1', LETTER_TH, pictured)).toBe('your letter lt-beans')
    expect(await picturesLeftDecision('lead-1', CHOICE_TH, pictured)).toBe('your Board choice gate-color')
    // The host route's record counts its pictures; its text names none.
    expect(await picturesLeftDecision('lead-1', LETTER_TH, 'Like this one', 2)).toBe('your letter lt-beans')
    // No pictures, a thread with no decision, a closed thread or an ended decision: nothing to say.
    expect(await picturesLeftDecision('lead-1', LETTER_TH, 'Like this one')).toBeNull()
    expect(await picturesLeftDecision('lead-1', 'th-000000000000', pictured)).toBeNull()
    h.threads.set(LETTER_TH, letterThread({ closed: { how: 'acked', at: at(7), by: 'human' } }))
    expect(await picturesLeftDecision('lead-1', LETTER_TH, pictured)).toBeNull()
    h.threads.set(CHOICE_TH, choiceThread({ choice: { ...choiceThread().choice, done: true } }))
    expect(await picturesLeftDecision('lead-1', CHOICE_TH, pictured)).toBeNull()
  })

  it('a store refusal (answered a moment ago) leaves a follow-up', async () => {
    h.reply.mockReset().mockRejectedValue(Object.assign(new Error('answered a moment ago'), { code: 'already_answered' }))
    h.choose.mockRejectedValue(Object.assign(new Error('This choice was answered a moment ago'), { code: 'choice_answered' }))
    expect(await answerFollowUp({ ...base, threadId: LETTER_TH, text: 'Release it', ...inSession() })).toBeNull()
    expect(await answerFollowUp({ ...base, threadId: CHOICE_TH, text: 'Blue', ...inSession() })).toBeNull()
  })
})
