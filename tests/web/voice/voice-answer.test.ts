/**
 * Voice mode's answer reader (web/src/voice/voice-answer.ts): the session's stream in,
 * pieces and the turn's end out, in order. The server's cleaning (/api/v1/voice/spoken)
 * is faked; non-ASCII test data is written with \u escapes (repo language rule).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface SpokenCall { text: string; opts: { piece?: boolean; language?: string } }
const calls: SpokenCall[] = []
/** When set, the next calls wait for `release()`: a slow server. */
let gate: Promise<void> | null = null

/** Thrown by the next requests, in order. */
const fails: Error[] = []
let lost = 0
vi.mock('../../../web/src/api/voice', () => ({
  spokenReply: async (text: string, opts: { piece?: boolean; language?: string } = {}) => {
    calls.push({ text, opts })
    if (gate) await gate
    if (fails.length) throw fails.shift()
    // The server's rules, simplified: the part before a rule, its language from the words.
    const head = text.split('\n---')[0]!.replace(/\n/g, ' ').trim()
    if (!head) return null
    const language = opts.language ?? (/[\u4e00-\u9fff]{2}/.test(head) ? 'zh-CN' : 'en-US')
    if (opts.piece || !text.includes('\n---')) return { text: head, language, truncated: false, chunks: [head] }
    const rest = language.startsWith('zh') ? 'ZH-REST' : 'The rest is on screen.'
    return { text: `${head} ${rest}`, language, truncated: true, chunks: [head, rest], rest }
  },
  speakPiece: async () => new ArrayBuffer(0),
  SpeakError: class extends Error {},
}))

/** The script a streaming reply is held to: none unless a test sets it (the gate off). */
let holdScript: 'han' | null = null
vi.mock('../../../web/src/api/reply-language', () => ({ replyHoldScript: () => holdScript }))

import { clearLanguage, VoiceAnswer } from '../../../web/src/voice/voice-answer'
import type { VoiceEvent, VoiceState } from '../../../web/src/voice/conversation-machine'

const SID = 'session-1'
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }

function setup(state: Partial<VoiceState> = {}) {
  const events: VoiceEvent[] = []
  let current: VoiceState = { phase: 'waiting', heard: false, lastHeard: null, lastSpoken: null, error: null, take: 1, turn: true, ...state }
  const answer = new VoiceAnswer({ sessionId: () => SID, state: () => current, gen: () => 1, dispatch: (e) => { events.push(e) }, lost: () => { lost++ }, waits: { awayMs: 60, everyMs: 5 } })
  const delta = (text: string, msgId = 'm1') => answer.onDelta({ sessionId: SID, delta: text, msgId })
  const result = (text: string, extra: Record<string, unknown> = {}) => answer.onResult({ sessionId: SID, result: text, ...extra })
  return { answer, events, delta, result, set: (s: Partial<VoiceState>) => { current = { ...current, ...s } } }
}

beforeEach(() => { fails.length = 0; lost = 0; calls.length = 0; gate = null; holdScript = null })

describe('the server is away while an answer streams', () => {
  const down = () => new TypeError('Failed to fetch')

  it('a part asked during a restart is asked again: nothing is left out, in order', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    fails.push(down(), down(), Object.assign(new Error('starting'), { status: 503 }))
    delta('First part is here. ')
    delta('Second part. ')
    await vi.waitFor(() => expect(events).toEqual([{ type: 'piece', spoken: 'First part is here.' }, { type: 'piece', spoken: 'Second part.' }]))
    expect(lost).toBe(0)
  })

  it('it stays away: the reading ends there and says so once; nothing after the gap is read', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    fails.push(...Array.from({ length: 100 }, down))
    delta('First part is here. ')
    delta('Second part. ')
    await vi.waitFor(() => expect(lost).toBe(1))
    fails.length = 0
    delta('Third part. ')
    await settle()
    expect(events).toEqual([])
    expect(lost).toBe(1)
  })

  it('a part the server refuses is dropped alone, and a muted answer is not asked for again', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    fails.push(Object.assign(new Error('bad'), { status: 400 }))
    delta('First part is here. ')
    delta('The second part is here. ')
    await vi.waitFor(() => expect(events).toEqual([{ type: 'piece', spoken: 'The second part is here.' }]))
    expect(lost).toBe(0)
    fails.push(...Array.from({ length: 100 }, down))
    const before = calls.length
    delta('Third part. ')
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(before))
    answer.mute()
    fails.length = 0
    delta('Fourth part. ')
    await settle()
    expect(events).toHaveLength(1)
    expect(lost).toBe(0)
  })
})

describe('voice answer', () => {
  it('cleans each part as a piece and hands the pieces on in order, a slow first one included', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    let open!: () => void
    gate = new Promise((r) => { open = r })
    delta('First part is here. ')
    delta('Second part. ')
    await settle()
    expect(events).toEqual([])
    gate = null
    open()
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'First part is here.' }, { type: 'piece', spoken: 'Second part.' }])
    expect(calls.every((c) => c.opts.piece)).toBe(true)
  })

  it('pieces kept while the person had the floor are said as one run, and nothing said before them is said again', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta('First part is here. ')
    delta('Second part. ')
    delta('Third part. ')
    await settle()
    expect(events).toHaveLength(3)
    // The machine kept the last two and now speaks them as one text.
    const run = answer.wordsFor('Second part. Third part.')
    expect(run?.text).toBe('Second part. Third part.')
    expect(run?.chunks).toEqual(['Second part.', 'Third part.'])
    expect(answer.wordsFor('Third part.')?.chunks).toEqual(['Third part.'])
  })

  // "OK." asked for alone got the English voice, and the Chinese answer after it was pinned to that voice.
  it('first words too few to tell their language wait for the next ones: the turn\'s first piece is in its language', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta('OK. ')
    await settle()
    expect(events).toEqual([])
    const zh = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    delta(zh)
    await settle()
    expect(events).toHaveLength(1)
    const piece = events[0] as { type: 'piece'; spoken: string }
    expect(piece.spoken).toContain('OK.')
    expect(piece.spoken).toContain(zh)
    expect(answer.wordsFor(piece.spoken)?.language).toBe('zh-CN')
  })

  it('they wait no longer than their message: a tool call or the turn\'s end says them as they are', async () => {
    const step = setup()
    step.answer.sent()
    step.delta('OK. ')
    step.answer.onToolUse({ sessionId: SID })
    await settle()
    expect(step.events).toEqual([{ type: 'piece', spoken: 'OK.' }])
    // Said alone, they name no turn, so the voice they got pins nothing; the answer after them does.
    expect(step.answer.wordsFor('OK.')?.turn).toBeUndefined()
    const zh = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    step.delta(zh, 'm2')
    await settle()
    expect(step.answer.wordsFor(zh)).toMatchObject({ language: 'zh-CN', turn: expect.any(Number) })
    expect(step.answer.last()).toMatchObject({ language: 'zh-CN', turn: step.answer.wordsFor(zh)!.turn })
    const end = setup()
    end.answer.sent()
    end.delta('Done.')
    end.result('Done.')
    await settle()
    expect(end.events[0]).toEqual({ type: 'piece', spoken: 'Done.' })
  })

  it('held first words go with the answer they began: after a barge-in they are not said in front of the next one', async () => {
    const zh = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    const cut = setup()
    cut.answer.sent()
    cut.delta('OK. Sure. ')
    await settle()
    cut.answer.mute()
    cut.answer.sent()
    cut.delta(zh, 'm2')
    await settle()
    expect(cut.events).toEqual([{ type: 'piece', spoken: zh }])
  })

  it('a streamed result is not read again; a cut adds the rest line in the language that was said', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    const zh = '\u597d\u3002'
    const zhMore = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    delta(zh)
    delta(`${zhMore}\n\n---\n\nEnglish detail text that is long.`)
    result(`${zh}${zhMore}\n\n---\n\nEnglish detail text that is long.`)
    await settle()
    expect(events.map((e) => e.type)).toEqual(['piece', 'piece', 'reply'])
    expect(events[2]).toEqual({ type: 'reply', spoken: 'ZH-REST', streamed: true })
    // One character was enough for a Chinese voice, and the rest line was asked in it.
    expect(answer.wordsFor(zh)?.language).toBe('zh-CN')
    expect(calls.at(-1)!.opts.language).toBe('zh-CN')
  })

  it('the same words twice: a new turn is read, a true repeat with no turn running is not', async () => {
    const { answer, events, delta, result, set } = setup()
    answer.sent()
    result('All tests passed.')
    await settle()
    set({ turn: false, phase: 'listening' })
    // The next turn streams the same words: its answer, read.
    answer.sent()
    set({ turn: true, phase: 'waiting' })
    delta('All tests passed.', 'm2')
    result('All tests passed.')
    await settle()
    expect(events.filter((e) => e.type === 'reply')).toHaveLength(2)
    // Announced again with nothing running: ignored, so nothing else changes.
    set({ turn: false, phase: 'listening' })
    result('All tests passed.')
    await settle()
    expect(events.filter((e) => e.type === 'reply')).toHaveLength(2)
  })

  it('a new turn with the same words and no streamed text is read when it comes later', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const { answer, events, result } = setup()
      answer.sent()
      result('All tests passed.')
      await settle()
      answer.sent()
      now.mockReturnValue(1_020_000)
      result('All tests passed.')
      await settle()
      expect(events).toEqual([{ type: 'reply', spoken: 'All tests passed.' }, { type: 'reply', spoken: 'All tests passed.' }])
    } finally { now.mockRestore() }
  })

  it('a repeat that arrives after the next send keeps that send\'s reader', async () => {
    const { answer, events, delta, result, set } = setup()
    answer.sent()
    result('Done.')
    await settle()
    answer.sent()
    set({ turn: true })
    result('Done.')
    delta('The next answer. ', 'm2')
    await settle()
    expect(events.at(-1)).toEqual({ type: 'piece', spoken: 'The next answer.' })
  })

  it('a barge-in while the turn is finishing drops its last pieces and its rest line', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta('It was said already. Last words')
    await settle()
    let open!: () => void
    gate = new Promise((r) => { open = r })
    // The end releases the unfinished tail; the person talks over it while it is cleaned.
    result('It was said already. Last words')
    answer.mute()
    gate = null
    open()
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'It was said already.' }, { type: 'reply', spoken: null, streamed: true }])
    // The same for a rest line still on its way.
    const b = setup()
    b.answer.sent()
    b.delta('It was said already. ')
    await settle()
    gate = new Promise((r) => { open = r })
    b.result('Missed.\n---\ndetail')
    await settle()
    b.answer.mute()
    gate = null
    open()
    await settle()
    expect(b.events.at(-1)).toEqual({ type: 'reply', spoken: null, streamed: true })
  })

  it('a result that matches no streamed message is never read whole after its pieces', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta('Checking now. ', 'm1')
    // The final message's increments were missed.
    result('The build passed and here is more.')
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'Checking now.' }, { type: 'reply', spoken: null, streamed: true }])
    // With a cut in it, only its rest line.
    const b = setup()
    b.answer.sent()
    b.delta('Checking now. ', 'm1')
    b.result('Missed words.\n---\ndetail')
    await settle()
    expect(b.events.at(-1)).toEqual({ type: 'reply', spoken: 'The rest is on screen.', streamed: true })
  })

  it('nothing streamed: the whole answer, as before', async () => {
    const { answer, events, result } = setup()
    answer.sent()
    result('Two meetings.')
    await settle()
    expect(events).toEqual([{ type: 'reply', spoken: 'Two meetings.' }])
    expect(answer.last()?.text).toBe('Two meetings.')
  })

  it('a muted turn whose message was answered before a new send ends only that turn', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta('Old answer goes on. ', 'm1')
    await settle()
    answer.mute()
    answer.sent()
    result('Old answer goes on. ')
    await settle()
    expect(events.at(-1)).toEqual({ type: 'reply', spoken: null, streamed: true, continues: true })
    // The newer turn is read.
    delta('The new answer. ', 'm2')
    await settle()
    expect(events.at(-1)).toEqual({ type: 'piece', spoken: 'The new answer.' })
  })

  it('the bar Stop: its interrupted result reads nothing', async () => {
    const { answer, events, result } = setup()
    answer.sent()
    answer.runStopped()
    result('Half.', { interrupted: true })
    await settle()
    expect(events).toEqual([{ type: 'reply', spoken: null }])
  })

  it('Replay gets everything said in the last turn', async () => {
    const { answer, delta, result } = setup()
    answer.sent()
    delta('One is done now. ')
    delta('Two. ')
    result('One is done now. Two. ')
    await settle()
    expect(answer.last()).toMatchObject({ text: 'One is done now. Two.', chunks: ['One is done now.', 'Two.'] })
  })

  it('tells a language only when the words show it', () => {
    expect(clearLanguage('OK.')).toBeNull()
    expect(clearLanguage('\u597d\u3002')).toBe('zh-CN')
    expect(clearLanguage('The build passed with two warnings.')).toBe('en-US')
    expect(clearLanguage('\u3067\u3059\u3002')).toBe('ja-JP')
  })
})

// 2026-12-02, Walnut's lead agent for the user: a reply the turn-end check may send back for its language is never
// said while it streams (src/lib/reply-language-live.ts): words said cannot be taken back.
describe('voice answer: a reply held for its language', () => {
  const HELD = 'The deploy went out and every check passed on production today. '
  // "Deployed, every check passed." in the user's script.
  const ZH = '\u5df2\u7ecf\u4e0a\u7ebf\uff0c\u6bcf\u9879\u68c0\u67e5\u90fd\u901a\u8fc7\u4e86\u3002'

  it('a reply sent back is never said; its rewrite is', async () => {
    holdScript = 'han'
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(HELD, 'm1')
    await settle()
    expect(calls).toEqual([])
    answer.onSentBack({ sessionId: SID, msgIds: ['m1'] })
    delta('Late words of it. ', 'm1')
    delta(ZH, 'm2')
    result(ZH)
    await settle()
    expect(calls.map((c) => c.text).join(' ')).not.toContain('deploy went out')
    expect(calls.map((c) => c.text).join(' ')).not.toContain('Late words')
    expect(events.filter((e) => e.type === 'piece').map((e) => (e as { spoken: string }).spoken).join('')).toContain(ZH)
  })

  it('words before a tool are said when the tool starts, never in another language; a reply that stays is said at the turn end', async () => {
    holdScript = 'han'
    const { answer, events, delta, result } = setup()
    answer.sent()
    // 2026-12-02: a progress line in another language is never said (his setting names progress lines too).
    delta('Let me read the deploy log first, then I will tell you. ', 'm0')
    await settle()
    expect(calls).toEqual([])
    answer.onToolUse({ sessionId: SID, toolName: 'Bash', toolUseId: 't1' })
    await settle()
    expect(calls.map((c) => c.text).join(' ')).not.toContain('deploy log')
    // In his language it is said once the tool starts.
    delta(ZH, 'm0b')
    await settle()
    answer.onToolUse({ sessionId: SID, toolName: 'Bash', toolUseId: 't2' })
    await settle()
    expect(calls.map((c) => c.text).join('')).toContain(ZH.slice(0, 6))
    delta(HELD, 'm1')
    await settle()
    expect(calls.map((c) => c.text).join(' ')).not.toContain('deploy went out')
    result(HELD.trim())
    await settle()
    expect(calls.map((c) => c.text).join(' ')).toContain('deploy went out')
    expect(events.at(-1)).toMatchObject({ type: 'reply' })
  })
})

