/**
 * Voice mode's answer reader (web/src/voice/voice-answer.ts): the session's stream in,
 * pieces and the turn's end out, in order. The server's cleaning (/api/v1/voice/spoken)
 * is faked; non-ASCII test data is written with \u escapes (repo language rule).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface SpokenCall { text: string; opts: { piece?: boolean } }
const calls: SpokenCall[] = []
/** When set, the next calls wait for `release()`: a slow server. */
let gate: Promise<void> | null = null

/** Thrown by the next requests, in order. */
const fails: Error[] = []
let lost = 0
vi.mock('../../../web/src/api/voice', () => ({
  spokenReply: async (text: string, opts: { piece?: boolean } = {}) => {
    calls.push({ text, opts })
    if (gate) await gate
    if (fails.length) throw fails.shift()
    // The server's rules, simplified: the part before a rule, its language from the words; a page has words only for a whole reply.
    if (text.startsWith('<div>')) return opts.piece ? null : { text: 'In the page.', language: 'en-US', truncated: false, chunks: ['In the page.'] }
    const head = text.split('\n---')[0]!.replace(/\n/g, ' ').trim()
    if (!head) return null
    const language = (/[\u4e00-\u9fff]{2}/.test(head) ? 'zh-CN' : 'en-US')
    return { text: head, language, truncated: text.includes('\n---'), chunks: [head] }
  },
  speakPiece: async () => new ArrayBuffer(0),
  SpeakError: class extends Error {},
}))

/** The script a streaming reply is held to: none unless a test sets it (the gate off). */
let holdScript: 'han' | null = null
vi.mock('../../../web/src/api/reply-language', () => ({ replyHoldScript: () => holdScript }))

import { clearLanguage, VoiceAnswer, type VoiceAnswerHost } from '../../../web/src/voice/voice-answer'
import { openVoice, reduceVoice, type VoiceEvent, type VoiceState } from '../../../web/src/voice/conversation-machine'

const SID = 'session-1'
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }

function setup(state: Partial<VoiceState> = {}, host: Partial<VoiceAnswerHost> = {}) {
  const events: VoiceEvent[] = []
  let current: VoiceState = { phase: 'waiting', heard: false, lastHeard: null, lastSpoken: null, error: null, take: 1, turn: true, ...state }
  const answer = new VoiceAnswer({ sessionId: () => SID, state: () => current, gen: () => 1, dispatch: (e) => { events.push(e) }, lost: () => { lost++ }, waits: { awayMs: 60, everyMs: 5 }, ...host })
  const delta = (text: string, msgId = 'm1') => answer.onDelta({ sessionId: SID, delta: text, msgId })
  const result = (text: string, extra: Record<string, unknown> = {}) => answer.onResult({ sessionId: SID, result: text, ...extra })
  return { answer, events, delta, result, set: (s: Partial<VoiceState>) => { current = { ...current, ...s } } }
}

beforeEach(() => { fails.length = 0; lost = 0; calls.length = 0; gate = null; holdScript = null })

describe('every word written for the ear is said, and none of Walnut\'s own', () => {
  const LINES = Array.from({ length: 300 }, (_, i) => `Line ${i} of the tale is here.`)

  it.each([['a voice message', true], ['no message of theirs', false]])('a text of many minutes, for %s: to its last sentence, then nothing', async (_name, asked) => {
    const { answer, events, delta, result } = setup(asked ? {} : { phase: 'listening', turn: false })
    if (asked) answer.sent()
    for (const line of LINES) delta(`${line} `)
    delta('\n\n---\n\nThe source.')
    result(`${LINES.join(' ')} \n\n---\n\nThe source.`)
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'reply', spoken: null, streamed: true }))
    expect(events.slice(0, -1).map((e) => (e as { spoken: string }).spoken)).toEqual(LINES)
    // Pieces kept under a take are found again as that run, not as the whole answer from its top.
    const kept = LINES.slice(40).join(' ')
    expect(answer.wordsFor(kept)?.text).toBe(kept)
  })

  it('a card line below the rule, which nobody sees, adds nothing', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    const text = 'All tests passed.\n---\n<walnut-card thread="th-0123456789ab" state="done" latest="Passed."/>'
    delta(text)
    result(text)
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'All tests passed.' }, { type: 'reply', spoken: null, streamed: true }])
  })

  it('an answer that is only a page: the words in it', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta('<div>\n<b>In the page</b>\n</div>')
    result('<div>\n<b>In the page</b>\n</div>')
    await settle()
    expect(events).toEqual([{ type: 'reply', spoken: 'In the page.' }])
  })

  it('a page after a first sentence and a tool call: its words too, once', async () => {
    const { answer, events, delta, result } = setup()
    const page = '<div>\n<b>In the page</b>\n</div>'
    answer.sent()
    delta('I will look at the build log. ', 'a')
    delta(page, 'b')
    result(page)
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'I will look at the build log.' }, { type: 'piece', spoken: 'In the page.' }, { type: 'reply', spoken: null, streamed: true }])
    expect(answer.last()?.text).toBe('I will look at the build log. In the page.')
  })
})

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

describe('the socket drops while the answer is written', () => {
  const A = 'The first sentence is here. '
  const B = 'The second sentence was missed. '
  const C = 'The third sentence came after it. '
  const D = 'The last sentence ends the answer.'
  const said = (events: VoiceEvent[]) => events.flatMap((e) => (e.type === 'piece' ? [e.spoken] : [])).join(' ')
  const held = (texts: { msgId?: string; text: string }[], over = false) => async () => ({ texts, over })
  const none = held([])

  it.each([
    ['the server restarted: the words after it name no message, then the whole message comes again', async (s: ReturnType<typeof setup>) => {
      await s.answer.reconnected(none)
      s.answer.onDelta({ sessionId: SID, delta: C })
      s.answer.onDelta({ sessionId: SID, delta: D })
      s.delta(A + B + C + D)
      s.result(A + B + C + D)
    }],
    ['the turn ended while the server was away: only its result comes', async (s: ReturnType<typeof setup>) => {
      await s.answer.reconnected(none)
      s.result(A + B + C + D)
    }],
    ['only the socket dropped: the server still holds the message, and it goes on', async (s: ReturnType<typeof setup>) => {
      const back = s.answer.reconnected(held([{ msgId: 'm1', text: A + B }]))
      await back
      s.delta(C)
      s.delta(D)
      s.result(A + B + C + D)
    }],
    ['only the socket dropped, and the turn ended meanwhile: its end is taken from what the server holds', async (s: ReturnType<typeof setup>) => {
      await s.answer.reconnected(held([{ msgId: 'm0', text: 'An older answer. ' }, { msgId: 'm1', text: A + B + C + D }], true))
    }],
    ['the message is two blocks, and each comes again on its own', async (s: ReturnType<typeof setup>) => {
      s.delta((B + C).slice(6, 40))
      await s.answer.reconnected(none)
      s.delta(A)
      s.delta(B + C + D)
      s.result(B + C + D)
    }],
    ['the same, with only the result', async (s: ReturnType<typeof setup>) => {
      s.delta((B + C).slice(6, 40))
      await s.answer.reconnected(none)
      s.result(B + C + D)
    }],
    ['twice in one answer', async (s: ReturnType<typeof setup>) => {
      await s.answer.reconnected(held([{ msgId: 'm1', text: A + B }]))
      s.delta(C)
      await s.answer.reconnected(none)
      s.result(A + B + C + D)
    }],
    ['words came right before the answer to what it missed', async (s: ReturnType<typeof setup>) => {
      const back = s.answer.reconnected(held([{ msgId: 'm1', text: A + B + C }]))
      s.delta(C)
      await back
      s.delta(D)
      s.result(A + B + C + D)
    }],
  ] as const)('%s: every sentence is read once, in order', async (_name, go) => {
    const s = setup()
    s.answer.sent()
    // The drop comes in the middle of a sentence.
    s.delta(A + B.slice(0, 6))
    await settle()
    await go(s)
    await vi.waitFor(() => expect(s.events.at(-1)?.type).toBe('reply'))
    expect(said(s.events)).toBe((A + B + C + D).trim())
  })

  it('the final message was written while it was away: it is read, and nothing before it again', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(A)
    answer.onToolUse({ sessionId: SID })
    await answer.reconnected(none)
    result(C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + C + D).trim())
  })

  it('what the person talked over stays unread', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(A)
    await settle()
    answer.mute()
    await answer.reconnected(none)
    result(A + B + C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe(A.trim())
  })

  it('a message begun while the socket was down is read from its start, whatever overtakes what it missed', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(A)
    answer.onToolUse({ sessionId: SID })
    let open!: (now: { texts: { msgId?: string; text: string }[]; over: boolean }) => void
    const back = answer.reconnected(() => new Promise((r) => { open = r }))
    delta(C, 'm2')
    open({ texts: [{ msgId: 'm1', text: A }, { msgId: 'm2', text: B + C }], over: false })
    await back
    delta(D, 'm2')
    result(B + C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + B + C + D).trim())
  })

  it('a tool call among what overtook it does not end the message it has', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(A)
    let open!: (now: { texts: { msgId?: string; text: string }[]; over: boolean }) => void
    const back = answer.reconnected(() => new Promise((r) => { open = r }))
    answer.onToolUse({ sessionId: SID })
    delta(B.slice(0, 6), 'm2')
    open({ texts: [{ msgId: 'm1', text: A }, { msgId: 'm2', text: B.slice(0, 6) }], over: false })
    await back
    delta(B.slice(6) + C + D, 'm2')
    result(B + C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + B + C + D).trim())
  })

  it('an answer picked up part way through, then a drop: what was read is not read again', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta(B)
    await answer.reconnected(none)
    result(A + B + C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((B + C + D).trim())
  })

  it('the turn began and ended while the server was away: the transcript is read, and the session going idle ends it', async () => {
    const { answer, events } = setup()
    answer.sent()
    const now = async () => ({ texts: [{ msgId: 'm1', text: A + B }, { msgId: 'm2', text: C + D }], over: false, ours: true })
    await answer.reconnected(now)
    await vi.waitFor(() => expect(said(events)).toContain(C.trim()))
    await answer.idle(now)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + B + C + D).trim())
  })

  it('half read, then ended while the server was away: the rest comes from the transcript, and its text sent once more is not read again', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta(A)
    const now = async () => ({ texts: [{ msgId: 'm1', text: A + B + C + D }], over: false, ours: true })
    await answer.reconnected(now)
    delta(A + B + C + D)
    await answer.idle(now)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + B + C + D).trim())
  })

  it('a session that goes idle with nothing missed changes nothing', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta(A)
    let asked = 0
    await answer.idle(async () => { asked++; return { texts: [], over: false } })
    await settle()
    expect(asked).toBe(0)
    expect(events.map((e) => e.type)).toEqual(['piece'])
  })

  it('voice opened on a busy session: lines from before it are not read, nor half of one that goes on', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    await answer.reconnected(held([{ msgId: 'old1', text: A }, { msgId: 'old2', text: B }]))
    delta(C, 'old2')
    delta(D, 'm3')
    result(D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe(D)
  })

  it('an engine that names no message goes on after only the socket dropped', async () => {
    const { answer, events, result } = setup()
    const delta = (text: string) => answer.onDelta({ sessionId: SID, delta: text })
    answer.sent()
    delta(A + B.slice(0, 6))
    await answer.reconnected(held([{ text: A + B }]))
    delta(C)
    await vi.waitFor(() => expect(said(events)).toBe((A + B + C).trim()))
    delta(D)
    result(A + B + C + D)
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('reply'))
    expect(said(events)).toBe((A + B + C + D).trim())
  })

  it('words held for their language at the drop are read once: with their whole text, or when the next message begins', async () => {
    holdScript = 'han'
    const short = '\u6211\u53bb\u67e5\u3002'
    const more = '\u8fd9\u6b21\u66f4\u65b0\u4e4b\u540e\uff0c\u5217\u8868\u9875\u4f1a\u5feb\u5f88\u591a\u3002'
    const next = setup()
    next.answer.sent()
    next.delta(short)
    await next.answer.reconnected(none)
    next.answer.onToolUse({ sessionId: SID })
    next.delta(more, 'm2')
    next.result(more)
    await vi.waitFor(() => expect(next.events.at(-1)?.type).toBe('reply'))
    expect(said(next.events).replace(/\s/g, '')).toBe(short + more)
    const ended = setup()
    ended.answer.sent()
    ended.delta(short)
    await ended.answer.reconnected(none)
    ended.result(short + more)
    await vi.waitFor(() => expect(ended.events.at(-1)?.type).toBe('reply'))
    expect(said(ended.events).replace(/\s/g, '')).toBe(short + more)
    const again = setup()
    again.answer.sent()
    again.delta(short)
    await again.answer.reconnected(none)
    again.delta(short + more)
    again.result(short + more)
    await vi.waitFor(() => expect(again.events.at(-1)?.type).toBe('reply'))
    expect(said(again.events).replace(/\s/g, '')).toBe(short + more)
  })

  it('a message begun after the gap streams as ever', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta(A)
    await answer.reconnected(none)
    delta(C, 'm2')
    await vi.waitFor(() => expect(said(events)).toBe((A + C).trim()))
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

  it('a line said twice does not lose the run: a long text goes on from where a noise held it, not from its top', async () => {
    const { answer, delta } = setup()
    answer.sent()
    for (const line of ['Once there was a mill.', 'The wheel turned.', 'It rained all day.', 'The wheel turned.', 'The wheel turned.', 'Then it stopped.']) delta(`${line} `)
    await settle()
    const kept = 'The wheel turned. It rained all day. The wheel turned. The wheel turned. Then it stopped.'
    expect(answer.wordsFor(kept)?.text).toBe(kept)
    expect(answer.wordsFor('The wheel turned. The wheel turned.')?.chunks).toHaveLength(2)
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

  it('a streamed result is not read again, and what stands below the rule is not mentioned', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    const zh = '\u597d\u3002'
    const zhMore = '\u6d4b\u8bd5\u901a\u8fc7\u4e86\u3002'
    delta(zh)
    delta(`${zhMore}\n\n---\n\nEnglish detail text that is long.`)
    result(`${zh}${zhMore}\n\n---\n\nEnglish detail text that is long.`)
    await settle()
    expect(events.map((e) => e.type)).toEqual(['piece', 'piece', 'reply'])
    expect(events[2]).toEqual({ type: 'reply', spoken: null, streamed: true })
    // One character was enough for a Chinese voice.
    expect(answer.wordsFor(zh)?.language).toBe('zh-CN')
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

  it('cut by a tap: the message being read ends there, and the one that begins after it is read', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta('I will look at the log first. ', 'm1')
    await settle()
    answer.mute(true)
    delta('Then the build. ', 'm1')
    delta('It is the lock. ', 'm2')
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'I will look at the log first.' }, { type: 'piece', spoken: 'It is the lock.' }])
  })

  it('names each message it reads aloud, once its words are handed on; never one that is muted', async () => {
    const read: string[] = []
    const { answer, delta } = setup({}, { readAloud: (id) => { read.push(id) } })
    answer.sent()
    // Too few to tell a language: they wait for the next words, and are said with them.
    delta('OK. ', 'm1')
    await settle()
    expect(read).toEqual([])
    delta('I will look at the log first. ', 'm2')
    await settle()
    expect(read).toEqual(['m1', 'm2'])
    answer.mute()
    delta('Nothing of this is heard. ', 'm3')
    await settle()
    expect(read).toEqual(['m1', 'm2'])
  })

  it('a barge-in while the turn is finishing drops its last pieces', async () => {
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
  })

  it('a result that matches no streamed message is never read whole after its pieces', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    delta('Checking now. ', 'm1')
    // The final message's increments were missed.
    result('The build passed and here is more.')
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'Checking now.' }, { type: 'reply', spoken: null, streamed: true }])
    // Nothing of Walnut's is said about it either.
    const b = setup()
    b.answer.sent()
    b.delta('Checking now. ', 'm1')
    b.result('Missed words.\n---\ndetail')
    await settle()
    expect(b.events.at(-1)).toEqual({ type: 'reply', spoken: null, streamed: true })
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

// A reply the turn-end check may send back for its language is never said while it streams
// (src/lib/reply-language-live.ts): words said cannot be taken back.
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
    // A progress line in another language is never said: the language setting covers progress lines too.
    delta('Let me read the deploy log first, then I will tell you. ', 'm0')
    await settle()
    expect(calls).toEqual([])
    answer.onToolUse({ sessionId: SID, toolName: 'Bash', toolUseId: 't1' })
    await settle()
    expect(calls.map((c) => c.text).join(' ')).not.toContain('deploy log')
    // In the set language it is said once the tool starts.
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

describe('words said beside a step that still runs', () => {
  it('are read at once, and the turn\'s own answer is read whole after them', async () => {
    const { answer, events, delta, result } = setup()
    answer.sent()
    expect(answer.sayBeside('Still on the second part.', 'u1')).toBe(true)
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'Still on the second part.' }])
    delta('All three parts passed.')
    result('All three parts passed.')
    await settle()
    expect(events.map((e) => ('spoken' in e ? e.spoken : null))).toEqual(['Still on the second part.', 'All three parts passed.', null])
  })

  it('leave an answer whose stream was missed to be read whole', async () => {
    const { answer, events, result } = setup()
    answer.sent()
    answer.sayBeside('Still on the second part.', 'u1')
    await settle()
    result('All three parts passed.')
    await settle()
    expect(events.at(-1)).toMatchObject({ type: 'reply', spoken: 'All three parts passed.' })
  })

  it('are refused once nobody waits for them: no turn, a stopped one, a paused conversation', async () => {
    const { answer, events, set } = setup()
    expect(answer.sayBeside('Nobody asked.', 'u1')).toBe(false)
    answer.sent()
    set({ phase: 'paused' })
    expect(answer.sayBeside('Paused.', 'u1')).toBe(false)
    set({ phase: 'waiting' })
    answer.runStopped()
    expect(answer.sayBeside('Stopped.', 'u1')).toBe(false)
    await settle()
    expect(events).toEqual([])
  })

  // A noise can have the floor as the words come: dropping them then would leave the person with no answer.
  it('come while a sound has the floor: handed on to be held, and unsaid only when the person said more before they began', async () => {
    const { answer, events, set } = setup()
    answer.sent()
    set({ phase: 'listening', heard: true })
    expect(answer.sayBeside('Still on the second part.', 'u1')).toBe(true)
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'Still on the second part.' }])
    // Held for after the take, and the take was words.
    expect(answer.unsaidBeside()).toBe('u1')
    expect(answer.unsaidBeside()).toBeNull()
    // Handed to the speaker is not begun: they load, or stand behind other words.
    set({ phase: 'speaking', heard: false })
    answer.sayBeside('Nearly done.', 'u2')
    await settle()
    answer.reads('The turn\'s own words.')
    expect(answer.unsaidBeside()).toBe('u2')
    // Begun: said, or cut in the middle, which the cut itself tells.
    answer.sayBeside('Two more to go.', 'u3')
    await settle()
    answer.reads('Two more to go.')
    expect(answer.unsaidBeside()).toBeNull()
  })

  it('that were not even cleaned yet when the person said more are never said', async () => {
    const { answer, events } = setup()
    answer.sent()
    let open = () => {}
    gate = new Promise<void>((r) => { open = r })
    answer.sayBeside('Too late.', 'u1')
    expect(answer.unsaidBeside()).toBe('u1')
    open()
    await settle()
    expect(events).toEqual([])
  })

  it('stop with the turn when the person cuts in', async () => {
    const { answer, events } = setup()
    answer.sent()
    let open = () => {}
    gate = new Promise<void>((r) => { open = r })
    answer.sayBeside('Still on the second part.', 'u1')
    answer.mute()
    open()
    await settle()
    expect(events).toEqual([])
  })
})

// 2026-12-28: a message refused while an older turn ran left that turn's end saying "another one runs", so voice mode
// waited for an answer nobody was writing. The reader and the machine together, as the hook wires them.
describe('a message that is refused', () => {
  function together() {
    let state: VoiceState = { ...openVoice().state, phase: 'waiting', turn: true }
    const told = (e: VoiceEvent) => { state = reduceVoice(state, e).state }
    const answer = new VoiceAnswer({ sessionId: () => SID, state: () => state, gen: () => 1, dispatch: told })
    const say = (words: string) => {
      told({ type: 'tap' }); told({ type: 'speech-start' }); told({ type: 'end-of-speech' })
      told({ type: 'transcribed', take: state.take, text: words })
      const takeBack = answer.sent()
      return () => told({ type: 'send-failed', error: 'It did not go out.', turn: takeBack() })
    }
    const delta = async (text: string, msgId = 'm1') => { answer.onDelta({ sessionId: SID, delta: text, msgId }); await settle() }
    const result = async (text: string) => { answer.onResult({ sessionId: SID, result: text }); await settle() }
    return { answer, told, say, delta, result, state: () => state }
  }

  it('between two pieces of a running turn: that turn is the last, before its end or after it', async () => {
    for (const refusedFirst of [true, false]) {
      const t = together()
      t.answer.sent()
      await t.delta('The build is green. ')
      t.told({ type: 'speech-done' })
      expect(t.state().phase).toBe('waiting')
      const refused = t.say('And the tests?')
      if (refusedFirst) {
        refused()
        expect(t.state()).toMatchObject({ phase: 'listening', turn: true, error: 'It did not go out.' })
        t.told({ type: 'take-quiet' })
      }
      await t.delta('The tests pass too. ')
      expect(t.state().phase).toBe('speaking')
      await t.result('The build is green. The tests pass too.')
      if (!refusedFirst) { expect(t.state().turn).toBe(true); refused() }
      expect(t.state(), `${refusedFirst}`).toMatchObject({ phase: 'speaking', turn: false })
      t.told({ type: 'speech-done' })
      expect(t.state().phase, `${refusedFirst}`).toBe('listening')
    }
  })

  it('while the end of the older turn is still being put into words: it is told as the last one', async () => {
    const t = together()
    t.answer.sent()
    await t.delta('The build is green. ')
    const refused = t.say('And the tests?')
    await t.delta('More.\n\n---\n\nThe long part.')
    let open!: () => void
    gate = new Promise((r) => { open = r })
    await t.result('The build is green. More.\n\n---\n\nThe long part.')
    refused()
    open()
    await settle()
    expect(t.state().turn).toBe(false)
  })

  it('with no other turn: none is waited for, and the next one the session starts is read', async () => {
    const { answer, events, delta, set } = setup()
    expect(answer.sent()()).toBe(false)
    set({ turn: false, phase: 'listening' })
    delta('Something of its own. ')
    await settle()
    expect(events).toEqual([{ type: 'piece', spoken: 'Something of its own.' }])
  })

  it('one of two sent: the other is still waited for, and what was cut to say them stays cut once both are refused', async () => {
    const { answer, events, delta } = setup()
    answer.sent()
    delta('One. This is the first part. ')
    await settle()
    answer.mute()
    const first = answer.sent()
    const second = answer.sent()
    expect(first()).toBe(true)
    // Asked twice (a send that both answers and breaks), it is taken back once.
    expect(first()).toBe(true)
    expect(second()).toBe(true)
    events.length = 0
    delta('The rest of what they cut. ', 'm2')
    await settle()
    expect(events).toEqual([])
  })
})
