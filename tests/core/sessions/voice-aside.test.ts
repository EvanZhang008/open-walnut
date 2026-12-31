/**
 * A voice message the session cannot read yet, because a step of it runs, is answered beside that step
 * (src/core/sessions/voice-aside.ts): what the session says that way it also knows, and nothing is said
 * once it reads the message itself, after a Stop, or with nobody there to hear it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { answerBeside, asideForCompanion, neverSaid, saidAloudNote, sideQuestionFor, startVoiceAsideWatch, turnBegan, type AsideDeps } from '../../../src/core/sessions/voice-aside.js'
import { pendingVoiceCut } from '../../../src/core/sessions/voice-cut.js'
import { rowRides } from '../../../src/core/sessions/wake-policy.js'
import { transcriptSentBy } from '../../../src/core/sessions/transcript-sent-by.js'
import { parseSessionEnvelopes, saidAloudOnly } from '../../../src/lib/history-session-envelope.js'
import { isHistorySentRow, isHistoryUserTurn, isSaidAloudRow } from '../../../src/lib/history-turn-window.js'

let sid = ''
let n = 0
let stopWatch = () => {}
beforeEach(() => { stopWatch = startVoiceAsideWatch(); sid = `aside-${++n}`; flag(true) })
afterEach(() => { vi.useRealTimers(); stopWatch() })
const flag = (on: boolean) => setExperimentConfigReader(async () => ({ experimental: { voice_answer_beside: on } }))
const here = new AbortController().signal
/** The facts a session's sends and reads leave: from this server's own queue, or relayed from the host that runs it. */
const fact = (name: string, data: Record<string, unknown>, source = 'session-runner') => bus.emit(name, { sessionId: sid, ...data }, ['main-ai'], { source })
const uid = (name: string) => `${sid}-${name}`
const row = (name: string) => `qm-${uid(name)}`
const store = (uuid: string, at: number) => fact(EventNames.SESSION_MESSAGE_QUEUED, { messageId: row(uuid), userUuid: uid(uuid), enqueuedAt: new Date(at).toISOString() })

/** A session whose turn began at 100, with these messages sent to it since and not read. */
function session(answers: Array<string | Error | (() => Promise<string>)>, sent: Record<string, number>, since: number | null = 100) {
  for (const [uuid, at] of Object.entries(sent)) store(uuid, at)
  const notes: string[] = []
  const asked: string[] = []
  const state: { since: number | null; told?: () => void } = { since }
  const read = (uuid: string) => { fact(EventNames.SESSION_USER_LINE, { uuid: uid(uuid) }) }
  const deps: AsideDeps = {
    turnSince: async () => state.since,
    ask: async (_sid, question) => { asked.push(question); const a = answers.shift()!; if (a instanceof Error) throw a; return typeof a === 'function' ? a() : a },
    tell: async (_sid, note, wanted) => { if (!wanted()) return false; notes.push(note); state.told?.(); return true },
  }
  const say = (uuid: string, words: string, gone = here, readMs = 1) => answerBeside(sid, { id: uid(uuid), words }, gone, deps, readMs)
  return { say, read, notes, asked, state, deps, answers }
}

describe('answerBeside', () => {
  it('answers beside the step, and the session is told its words before they are said', async () => {
    const s = session([' The second part\n is running. '], { u1: 200 })
    expect(await s.say('u1', 'Where are you?')).toEqual({ words: 'The second part is running.' })
    expect(s.notes).toEqual([saidAloudNote('The second part is running.', 'Where are you?', row('u1'))])
    expect(s.asked).toEqual([sideQuestionFor('Where are you?')])
  })

  it('asks nothing while the experiment is off, with no step to wait for, or when the session reads the message by itself', async () => {
    flag(false)
    // Each case is a session of its own.
    const fresh = (...a: Parameters<typeof session>) => { sid = `aside-${++n}`; return session(...a) }
    const off = fresh([], { u1: 200 })
    expect(await off.say('u1', 'Hi')).toEqual({ why: 'off' })
    flag(true)
    // A turn the message itself started, no turn at all, a message already read (or taken back by a Stop).
    expect(await fresh([], { u1: 200 }, 300).say('u1', 'Hi')).toEqual({ why: 'read' })
    expect(await fresh([], { u1: 200 }, null).say('u1', 'Hi')).toEqual({ why: 'read' })
    expect(await fresh([], {}).say('u1', 'Hi')).toEqual({ why: 'read' })
    const soon = fresh([], { u1: 200 })
    vi.useFakeTimers()
    const end = soon.say('u1', 'Hi', here, 5_000)
    await vi.advanceTimersByTimeAsync(4_999)
    soon.read('u1')
    expect(await end).toEqual({ why: 'read' })
  })

  it('drops an answer that comes after the session read the message, after a Stop, after the turn, or with the page gone', async () => {
    const late = async (what: (s: ReturnType<typeof session>, page: AbortController) => void) => {
      sid = `aside-${++n}`
      const page = new AbortController()
      const s: ReturnType<typeof session> = session([async () => { what(s, page); return 'Too late.' }], { u1: 200 })
      const end = await s.say('u1', 'Hi', page.signal)
      expect(s.notes).toEqual([])
      return end
    }
    expect(await late((s) => s.read('u1'))).toEqual({ why: 'read' })
    expect(await late(() => { fact(EventNames.SESSION_QUEUED_CANCELLED, { messageIds: [row('u1')], messages: ['Hi'] }) })).toEqual({ why: 'read' })
    expect(await late((s) => { s.state.since = null })).toEqual({ why: 'read' })
    expect(await late((_s, page) => { page.abort() })).toEqual({ why: 'gone' })
  })

  it('knows what waits in a host\'s queue: its rows left this server\'s, and only the host\'s own facts say they were read', async () => {
    const queue = await import('../../../src/core/session-message-queue.js')
    expect(await queue.getQueue(sid)).toEqual([])
    const s = session(['Part two.', 'x', 'x', 'x'], { u1: 200, u2: 300, u3: 400, u4: 500 })
    // The host names a row it queued itself, once more under the same uuid.
    fact(EventNames.SESSION_MESSAGE_QUEUED, { messageId: row('u1'), userUuid: uid('u1'), enqueuedAt: new Date(900).toISOString() }, 'host-channel')
    expect(await s.say('u1', 'Where are you?')).toEqual({ words: 'Part two.' })
    // Read as part of another line, taken back by a Stop, or removed.
    fact(EventNames.SESSION_USER_LINE, { uuid: 'another-line', rowIds: [row('u2')] }, 'host-channel')
    fact(EventNames.SESSION_QUEUE_LEFT, { messageIds: [row('u3')], exits: { [row('u3')]: { step: 'parked', why: 'stopped' } } }, 'host-channel')
    fact(EventNames.SESSION_QUEUE_LEFT, { messageIds: [row('u4')], exits: { [row('u4')]: { step: 'removed' } } }, 'host-channel')
    for (const uuid of ['u2', 'u3', 'u4']) expect(await s.say(uuid, 'Hi'), uuid).toEqual({ why: 'read' })
    expect(s.asked).toHaveLength(1)
  })

  it('a page that goes holds nothing up: the question it asked is let go, and words nobody heard are said to be unheard', async () => {
    const s = session([() => new Promise(() => {}), 'Second.'], { u1: 200, u2: 300 })
    const page = new AbortController()
    const first = s.say('u1', 'One', page.signal)
    await vi.waitFor(() => expect(s.asked).toHaveLength(1))
    const second = s.say('u2', 'Two')
    page.abort()
    expect(await first).toEqual({ why: 'gone' })
    expect(await second).toEqual({ words: 'Second.' })
    // It goes while the note is stored: the session reads that note, and with it that nobody heard it.
    sid = `aside-${++n}`
    const late = new AbortController()
    const t = session(['Hello.'], { u1: 200 })
    t.state.told = () => late.abort()
    expect(await t.say('u1', 'Hi', late.signal)).toEqual({ why: 'gone' })
    expect(t.notes).toHaveLength(1)
    expect(pendingVoiceCut(sid)).toMatchObject({ heard: '' })
    // It went because they said more: that message is on its way already, and a cut would ride the one after it.
    sid = `aside-${++n}`
    const more = new AbortController()
    const v = session(['Hello.'], { u1: 200 })
    v.state.told = () => { store('u2', 300); more.abort() }
    expect(await v.say('u1', 'Hi', more.signal)).toEqual({ why: 'gone' })
    expect(pendingVoiceCut(sid)).toBeNull()
  })

  it('words the page never got to say answer nothing: the next question asks for that message too', async () => {
    const s = session(['Part two.', 'Both.', 'Third.', 'All.'], { u1: 200, u2: 300, u3: 400, u4: 500 })
    await s.say('u1', 'Where are you?')
    neverSaid(sid, uid('u1'))
    neverSaid(sid, 'some-other-message')
    expect(await s.say('u2', 'How long still?')).toEqual({ words: 'Both.' })
    expect(s.asked[1]).toBe(sideQuestionFor('How long still?', [{ id: 'u1', asked: 'Where are you?' }]))
    expect(s.asked[1]).not.toContain('Part two.')
    expect(s.asked[1]).toContain('answer it too')
    // That answer was for both: the first is not asked for once more...
    await s.say('u3', 'And then?')
    expect(s.asked[2]).toContain('Where are you?')
    expect(s.asked[2]).not.toContain('answer it too')
    // ...unless that one was not said either.
    neverSaid(sid, uid('u2')); neverSaid(sid, uid('u3'))
    await s.say('u4', 'Hello?')
    expect(s.asked[3]!.match(/answer it too/g)).toHaveLength(3)
    // The answer for both stands for the words before it, in the chat too; one after words that were said does not.
    const record = (note: string) => { const [s] = parseSessionEnvelopes(note)!; return s!.kind === 'envelope' && [s!.envelope.saidFor, s!.envelope.saidInstead] }
    expect(s.notes.map(record)).toEqual([[row('u1'), undefined], [row('u2'), row('u1')], [row('u3'), undefined], [row('u4'), row('u3')]])
    expect(s.notes[1]).toContain('never read aloud')
    expect(s.notes[2]).not.toContain('never read aloud')
  })

  it('a question nobody waits for any more is taken back: the session read the message, or the page is gone', async () => {
    const open = () => new Promise<string>(() => {})
    const s = session([open, open, 'Said.'], { u1: 200, u2: 300, u3: 400 })
    const over: AbortSignal[] = []
    const ask = s.deps.ask
    s.deps.ask = (a, b, c, signal) => { over.push(signal); return ask(a, b, c, signal) }
    const first = s.say('u1', 'Hi')
    await vi.waitFor(() => expect(over).toHaveLength(1))
    expect(over[0]!.aborted).toBe(false)
    s.read('u1')
    expect(await first).toEqual({ why: 'read' })
    expect(over[0]!.aborted).toBe(true)
    const page = new AbortController()
    const second = s.say('u2', 'Hello?', page.signal)
    await vi.waitFor(() => expect(over).toHaveLength(2))
    page.abort()
    expect(await second).toEqual({ why: 'gone' })
    expect(over[1]!.aborted).toBe(true)
  })

  // A host's server can be replaced in the middle of a long turn. The new server began no message of that turn, yet voice
  // messages sent during the rest of it must still be answered beside it.
  it('a turn no message of this server began is a running turn: one that ran before it, and one the CLI began itself', () => {
    const runner = (live: { turnStartedAt?: number } | undefined, delivered: boolean, inTurn: boolean | null) =>
      ({ findByClaudeId: () => live, isTurnRunning: () => delivered, isInTurn: () => inTurn })
    expect(turnBegan(runner({ turnStartedAt: 100 }, true, true), sid)).toBe(100)
    expect(turnBegan(runner({ turnStartedAt: 100 }, false, true), sid)).toBe(100)
    expect(turnBegan(runner({}, false, true), sid)).toBe(0)
    // Between turns, and with no process at all.
    expect(turnBegan(runner({ turnStartedAt: 100 }, false, false), sid)).toBeNull()
    expect(turnBegan(runner(undefined, false, null), sid)).toBeNull()
  })

  it('a later message of the same step is asked with what was said before it and what was answered', async () => {
    const s = session(['Part two.', 'About a minute.'], { u1: 200, u2: 300 })
    await s.say('u1', 'Where are you?')
    expect(await s.say('u2', 'How long still?')).toEqual({ words: 'About a minute.' })
    expect(s.asked[1]).toBe(sideQuestionFor('How long still?', [{ id: 'u1', asked: 'Where are you?', said: 'Part two.' }]))
    expect(s.asked[1]).toContain('Part two.')
    // Once the step is over they are in the conversation: the next question starts clean.
    s.read('u1'); s.read('u2')
    const next = session(['Done.'], { u3: 400 })
    await next.say('u3', 'And now?')
    expect(next.asked).toEqual([sideQuestionFor('And now?')])
  })

  it('messages that come while one is asked wait for it; only the newest is asked, for all of them', async () => {
    let open = (_: string) => {}
    const s = session([() => new Promise((r) => { open = r }), 'All three.'], { u1: 200, u2: 210, u3: 220 })
    vi.useFakeTimers()
    const first = s.say('u1', 'One')
    await vi.advanceTimersByTimeAsync(10)
    expect(s.asked).toHaveLength(1)
    const second = s.say('u2', 'Two')
    await vi.advanceTimersByTimeAsync(10)
    const third = s.say('u3', 'Three')
    await vi.advanceTimersByTimeAsync(10)
    open('First.')
    expect(await first).toEqual({ words: 'First.' })
    expect(await second).toEqual({ why: 'newer' })
    expect(await third).toEqual({ words: 'All three.' })
    expect(s.asked[1]).toBe(sideQuestionFor('Three', [{ id: 'u1', asked: 'One', said: 'First.' }, { id: 'u2', asked: 'Two' }]))
  })

  // The phone's send names no line uuid, only its row (2026-12-28).
  it('a message is found by its row id too, a person\'s without a line uuid included; another sender\'s is not', async () => {
    const s = session(['Here.', 'There.'], { u1: 200 })
    fact(EventNames.SESSION_MESSAGE_QUEUED, { messageId: 'qm-phone', sentBy: 'person', enqueuedAt: new Date(210).toISOString() })
    fact(EventNames.SESSION_MESSAGE_QUEUED, { messageId: 'qm-peer', sentBy: 'agent', enqueuedAt: new Date(220).toISOString() })
    const by = (id: string) => answerBeside(sid, { id, words: 'Hi' }, here, s.deps, 1)
    expect(await by(row('u1'))).toEqual({ words: 'Here.' })
    expect(await by('qm-phone')).toEqual({ words: 'There.' })
    expect(await by('qm-peer')).toEqual({ why: 'read' })
    // Held until the turn ends: its answer would reach the session long before the message.
    fact(EventNames.SESSION_MESSAGE_QUEUED, { messageId: 'qm-held', sentBy: 'person', afterTurn: true, enqueuedAt: new Date(230).toISOString() })
    expect(await by('qm-held')).toEqual({ why: 'read' })
    // Somebody's line without a name of its own is not this one's; the row that left is.
    fact(EventNames.SESSION_USER_LINE, {})
    // Asked again after its answer was lost on the way: the same words, and no second question.
    expect(await by('qm-phone')).toEqual({ words: 'There.' })
    expect([s.asked.length, s.notes.length]).toEqual([2, 2])
    fact(EventNames.SESSION_QUEUE_LEFT, { messageIds: ['qm-phone'], exits: { 'qm-phone': { step: 'removed' } } })
    expect(await by('qm-phone')).toEqual({ why: 'read' })
  })

  // A companion takes the Mac for gone when a call it carried has no answer in 25 s.
  it('the whole call ends within 20 s, a wait for the question before it included', async () => {
    const never = () => new Promise<string>(() => {})
    const s = session([never, 'Two.'], { u1: 200, u2: 210 })
    vi.useFakeTimers()
    void s.say('u1', 'One').catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    let end: unknown
    void s.say('u2', 'Two').then((e) => { end = e })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(end).toEqual({ why: 'nothing' })
    expect(s.asked).toHaveLength(1)
  })

  it('says nothing that is no answer, and a failed question does not hold up the next one', async () => {
    sid = `aside-${++n}`
    expect(await session(['  '], { u1: 200 }).say('u1', 'Hi')).toEqual({ why: 'nothing' })
    // How long it is, is the session's to judge: a long one is said whole.
    sid = `aside-${++n}`
    const long = 'A long answer. '.repeat(100).trim()
    expect(await session([long], { u1: 200 }).say('u1', 'Hi')).toEqual({ words: long })
    // What it put below the line is not for the ear.
    sid = `aside-${++n}`
    expect(await session(['On it.\n\n---\n\nNotes.'], { u1: 200 }).say('u1', 'Hi')).toEqual({ words: 'On it.' })
    sid = `aside-${++n}`
    const s = session([new Error('timed out'), 'Here.'], { u1: 200, u2: 300 })
    await expect(s.say('u1', 'Hi')).rejects.toThrow('timed out')
    expect(await s.say('u2', 'Hello?')).toEqual({ words: 'Here.' })
  })
})

describe('the notice', () => {
  it('never reads a line meant for Walnut aloud', async () => {
    const s = session(['It is running.\n\n<walnut-turn status="agent-ack"/>', '<walnut-turn status="agent-ack"/>'], { u1: 200, u2: 300 })
    expect(await s.say('u1', 'Where are you?')).toEqual({ words: 'It is running.' })
    expect(await s.say('u2', 'And now?')).toEqual({ why: 'nothing' })
  })

  it('is the session\'s own words to every reader of the transcript', () => {
    const row = { role: 'user', text: saidAloudNote('Part <two> of "three" & on.', 'Where "are" you?') }
    expect(saidAloudOnly(parseSessionEnvelopes(row.text))).toBe('Part <two> of "three" & on.')
    expect(isSaidAloudRow(row)).toBe(true)
    // It starts no turn and is nobody's message; no other reader takes it for the person's.
    expect([isHistorySentRow(row), isHistoryUserTurn(row), transcriptSentBy(row)]).toEqual([false, false, 'agent'])
    expect(rowRides(row.text)).toBe(false)
    const note = { role: 'user', text: row.text.replace('said-aloud', 'status') }
    expect([isSaidAloudRow(note), isHistorySentRow(note)]).toEqual([false, true])
  })
})

/** The page is on the companion, and this server is the host that runs the session: the message is in this host's queue, and no event said so. */
describe('asideForCompanion', () => {
  const queued = async (words: string) => {
    const { enqueueMessage } = await import('../../../src/core/session-message-queue.js')
    return (await enqueueMessage(sid, words, { id: `qm-mobile-${sid}`, sentBy: 'person' })).id
  }

  it('answers a message only its own queue knows, and nothing for one that is not there', async () => {
    const s = session(['The second part is running.'], {}, 1)
    const id = await queued('Where are you?')
    expect(await asideForCompanion(sid, { id, words: 'Where are you?' }, s.deps)).toEqual({ words: 'The second part is running.' })
    expect(s.notes).toEqual([saidAloudNote('The second part is running.', 'Where are you?', id)])
    expect(await asideForCompanion(sid, { id: 'qm-mobile-never-sent', words: 'Hi' }, s.deps)).toEqual({ why: 'read' })
    flag(false)
    expect(await asideForCompanion(sid, { id, words: 'Where are you?' }, s.deps)).toEqual({ why: 'off' })
  })

  it('the page gone: the question is taken back, and words the session was told it said go back as unheard', async () => {
    const taken = vi.fn()
    const s = session([], {}, 1)
    const id = await queued('Where are you?')
    let asking!: () => void
    const asked = new Promise<void>((r) => { asking = r })
    const waiting = asideForCompanion(sid, { id, words: 'Where are you?' }, { ...s.deps, ask: (_sid, _q, _ms, over) => { over.addEventListener('abort', taken); asking(); return new Promise(() => {}) } })
    await asked
    expect(await asideForCompanion(sid, { id, words: 'Where are you?', over: true }, s.deps)).toEqual({ why: 'gone' })
    expect(await waiting).toEqual({ why: 'gone' })
    expect(taken).toHaveBeenCalledOnce()

    // Gone while the note was stored.
    s.answers.push('It is running.')
    s.state.told = () => { void asideForCompanion(sid, { id, words: 'Where are you?', over: true }, s.deps) }
    expect(await asideForCompanion(sid, { id, words: 'Where are you?' }, s.deps)).toEqual({ why: 'gone', unheard: 'It is running.' })
    // The companion words the next message, so it is the one that tells it.
    expect(pendingVoiceCut(sid)).toBeNull()
  })

  it('the answer lost on its way back: taken back after it ended, the words count as never said', async () => {
    const s = session(['It is running.', 'Two of three are done.'], {}, 1)
    const id = await queued('Where are you?')
    expect(await asideForCompanion(sid, { id, words: 'Where are you?' }, s.deps)).toEqual({ words: 'It is running.' })
    const over = () => asideForCompanion(sid, { id, words: 'Where are you?', over: true }, s.deps)
    expect(await over()).toEqual({ why: 'gone', unheard: 'It is running.' })
    expect(await over()).toEqual({ why: 'gone' })
    // Asked again, it is answered anew: what nobody heard is not given as said.
    expect(await asideForCompanion(sid, { id, words: 'Where are you?' }, s.deps)).toEqual({ words: 'Two of three are done.' })
  })
})
