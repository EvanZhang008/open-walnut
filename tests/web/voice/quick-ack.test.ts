/**
 * The quick acknowledgement (web/src/voice/quick-ack.ts): said only once the session has the
 * message, never in front of an answer that comes at once, and not at all when it is late.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asked: { text: string; busy?: boolean; said?: string[]; before?: string }[] = []
let reply: () => Promise<unknown>
vi.mock('../../../web/src/api/voice', () => ({ voiceAck: (ask: never) => { asked.push(ask); return reply() } }))
vi.mock('../../../web/src/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { ACK_LATE_MS, ANSWER_BY_MS, ANSWER_GRACE_MS, CUE_HOLD_MS, LONGEST_SILENCE_MS, QuickAck, sameWords, type AckedSend } from '../../../web/src/voice/quick-ack'
import { LISTEN_OPTIONS } from '../../../web/src/voice/voice-activity'

const SID = 's-1'
const say = (text: string) => ({ text, language: 'en-US', truncated: false, chunks: [text] })
const answers = (kind: string, text: string | null) => { reply = async () => ({ kind, say: text === null ? null : say(text) }) }
const delivered = (id: string, sessionId = SID) => ({ sessionId, messageIds: [id] })
const tick = () => vi.advanceTimersByTimeAsync(0)

describe('QuickAck', () => {
  let spoken: string[]
  let settled: number
  let open: boolean
  let ack: QuickAck
  let sent: AckedSend | null
  const begin = (words: string, before: string | null = null, busy = false) => { sent = ack.begin(words, before, busy) }
  const make = (able = true) => new QuickAck({ sessionId: () => SID, say: (r) => { if (open) spoken.push(r.text); return open }, mark: () => {}, settled: () => { settled++ } }, able)

  beforeEach(() => { vi.useFakeTimers(); asked.length = 0; spoken = []; settled = 0; open = true; ack = make(); answers('work', 'Looking at the build.') })
  afterEach(() => { vi.useRealTimers() })

  it('waits for the session to have the message, whichever of the two answers comes first', async () => {
    begin('is the build green')
    await tick()
    expect(spoken).toEqual([])
    sent!.accepted('qm-1')
    expect(spoken).toEqual([])
    ack.onDelivered(delivered('qm-other'))
    ack.onDelivered(delivered('qm-1', 's-2'))
    expect(spoken).toEqual([])
    ack.onDelivered(delivered('qm-1'))
    expect(spoken).toEqual(['Looking at the build.'])
    ack.onDelivered(delivered('qm-1'))
    expect(spoken).toHaveLength(1)
  })

  // 2026-12-23: the waiting cue's one note sounded, was broken off by an acknowledgement that came late, and sounded again after it.
  it('is pending from the send until it is said, given up, or slow, and says so each time', async () => {
    expect(ack.pending).toBe(false)
    begin('is the build green')
    expect(ack.pending).toBe(true)
    await tick()
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    expect(spoken).toHaveLength(1)
    expect([ack.pending, settled]).toEqual([false, 1])

    begin('and the tests')
    await vi.advanceTimersByTimeAsync(CUE_HOLD_MS - 10)
    expect([ack.pending, settled]).toEqual([true, 1])
    // Slow: the cue need not wait for it any longer, and it is still said when the session has the message.
    await vi.advanceTimersByTimeAsync(20)
    expect([ack.pending, settled]).toEqual([false, 2])
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    expect(spoken).toHaveLength(2)
    expect([ack.pending, settled]).toEqual([false, 3])

    answers('none', null)
    begin('thanks')
    expect(ack.pending).toBe(true)
    await tick()
    expect([ack.pending, settled]).toEqual([false, 4])
    await vi.advanceTimersByTimeAsync(ACK_LATE_MS)
    expect(settled).toBe(4)
  })

  it('a delivery reported before the send was answered counts', async () => {
    begin('is the build green')
    ack.onDelivered(delivered('qm-1'))
    sent!.accepted('qm-1')
    await tick()
    expect(spoken).toHaveLength(1)
  })

  it('a message that never reaches the session is never acknowledged', async () => {
    begin('is the build green')
    sent!.accepted('qm-1')
    await vi.advanceTimersByTimeAsync(ACK_LATE_MS + 10)
    ack.onDelivered(delivered('qm-1'))
    expect(spoken).toEqual([])
  })

  // The words took 8.5 s to be transcribed: 8 s after they went out would be 18 s after they were said.
  it('says nothing more than ten seconds after their last word, however long the words took to be heard', async () => {
    const lastWord = performance.now()
    const stoppedAt = lastWord + LISTEN_OPTIONS.endSilenceMs
    await vi.advanceTimersByTimeAsync(LISTEN_OPTIONS.endSilenceMs + 8_500)
    const send = (words: string) => { sent = ack.begin(words, null, false, stoppedAt); sent?.accepted('qm-1') }
    send('is the build green')
    await vi.advanceTimersByTimeAsync(LONGEST_SILENCE_MS - 9_700 - 10)
    ack.onDelivered(delivered('qm-1'))
    expect(spoken).toHaveLength(1)

    send('and the tests')
    await vi.advanceTimersByTimeAsync(20)
    ack.onDelivered(delivered('qm-1'))
    expect(spoken).toHaveLength(1)
    expect(ack.pending).toBe(false)

    // A page that hung past it runs the delivery before the timer that is overdue.
    const now = vi.spyOn(performance, 'now').mockReturnValue(stoppedAt)
    send('is it live')
    await tick()
    now.mockReturnValue(lastWord + LONGEST_SILENCE_MS)
    ack.onDelivered(delivered('qm-1'))
    now.mockRestore()
    expect(spoken).toHaveLength(1)

    // Already past it when they go out: no sentence is asked for, and the cue holds back for none.
    const before = asked.length
    send('anything else')
    expect([sent, asked.length, ack.pending]).toEqual([null, before, false])
  })

  it('a question that needs no work gives the answer its time, and gives way to it', async () => {
    answers('answer', 'Thinking about which one.')
    begin('which do you like')
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await vi.advanceTimersByTimeAsync(ANSWER_GRACE_MS - 50)
    expect(spoken).toEqual([])
    ack.textBegan()
    await vi.advanceTimersByTimeAsync(ANSWER_GRACE_MS)
    expect(spoken).toEqual([])

    begin('which do you like')
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    await vi.advanceTimersByTimeAsync(ANSWER_GRACE_MS + 50)
    expect(spoken).toEqual(['Thinking about which one.'])
  })

  it('counts that time from their pause too: a slow transcription is not waited out twice', async () => {
    answers('answer', 'Thinking about which one.')
    const stoppedAt = performance.now()
    await vi.advanceTimersByTimeAsync(ANSWER_BY_MS - 100)
    sent = ack.begin('which do you like', null, false, stoppedAt)
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await tick()
    expect(spoken).toEqual([])
    await vi.advanceTimersByTimeAsync(110)
    expect(spoken).toEqual(['Thinking about which one.'])
  })

  it('says nothing for thanks, and nothing once the conversation moved on', async () => {
    answers('none', null)
    begin('thanks')
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await tick()
    answers('work', 'Looking.')
    open = false
    begin('check it')
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    await tick()
    expect(spoken).toEqual([])
  })

  it('a newer message drops the older one\'s sentence, even when it comes late', async () => {
    let first!: (v: unknown) => void
    reply = () => new Promise((r) => { first = r })
    begin('one')
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    answers('work', 'On the second.')
    begin('two')
    first({ kind: 'work', say: say('On the first.') })
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    await tick()
    expect(spoken).toEqual(['On the second.'])
  })

  it('an older send answered late does not speak for the newer message', async () => {
    begin('one')
    const first = sent!
    begin('two')
    first.accepted('qm-1')
    ack.onDelivered(delivered('qm-1'))
    first.failed()
    await tick()
    expect(spoken).toEqual([])
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    expect(spoken).toHaveLength(1)
  })

  it('a busy session\'s text is its older turn\'s: a question asked meanwhile is acknowledged at once', async () => {
    answers('answer', 'That comes next.')
    begin('which do you like', null, true)
    ack.textBegan()
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await tick()
    expect(spoken).toEqual(['That comes next.'])
  })

  it('uses the sentence asked for from the live words when they were the words sent, and asks again when not', async () => {
    ack.prepare('Is the build green', null, false)
    ack.prepare('Is the build green', null, false)
    expect(asked).toHaveLength(1)
    begin('is the build green?')
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await tick()
    expect(asked).toHaveLength(1)
    expect(spoken).toHaveLength(1)

    ack.prepare('is the build', null, false)
    begin('is the build green, and did the tests pass')
    sent!.accepted('qm-2'); ack.onDelivered(delivered('qm-2'))
    await tick()
    expect(asked.at(-1)!.text).toBe('is the build green, and did the tests pass')
    expect(spoken).toHaveLength(2)
    expect(sameWords('', 'x')).toBe(false)
    expect(sameWords('do not delete it', 'delete it')).toBe(false)
  })

  it('counts a miss once a round, and asks again for one the live words did not get', async () => {
    reply = async () => { throw new Error('down') }
    ack.prepare('is the', null, false); await tick()
    ack.prepare('is the build', null, false); await tick()
    expect(ack.on).toBe(true)
    answers('work', 'Looking at the build.')
    begin('is the build')
    sent!.accepted('qm-1'); ack.onDelivered(delivered('qm-1'))
    await tick()
    expect(spoken).toHaveLength(1)
  })

  it('passes what it said lately, and gives the first sentence back to the session after two misses', async () => {
    for (const id of ['qm-1', 'qm-2']) {
      begin('go', 'the last answer', id === 'qm-2')
      sent!.accepted(id); ack.onDelivered(delivered(id))
      await tick()
    }
    expect(asked[1]).toMatchObject({ busy: true, said: ['Looking at the build.'], before: 'the last answer' })
    expect(ack.on).toBe(true)
    reply = async () => { throw new Error('down') }
    begin('go'); await tick()
    expect(ack.on).toBe(true)
    reply = async () => ({ kind: 'none', say: null, failed: true })
    begin('go'); await tick()
    expect(ack.on).toBe(false)
    const before = asked.length
    begin('go')
    expect(asked).toHaveLength(before)
    expect(make(false).on).toBe(false)
  })
})
