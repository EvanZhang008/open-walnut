/**
 * A turn end is read with its words whichever event announced it, and once
 * (src/core/session-hooks/derive/session.ts, src/core/org/reply-card.ts turnEndWords,
 * src/core/sessions/turn-end-announcers.ts). 2026-12-03: the end of a turn the CLI started itself
 * (a background task's notification woke it) reached the hooks only as a settle, which carried no
 * words: its card lines were never read. Invented garden data.
 */
import { describe, it, expect, vi } from 'vitest'
import { EventNames } from '../../../src/core/event-bus.js'
import { deriveSessionHookPoints } from '../../../src/core/session-hooks/derive/session.js'
import { turnEndWords } from '../../../src/core/org/reply-card.js'
import { beginQuietTurn, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js'
import type { OnTurnCompletePayload } from '../../../src/core/session-hooks/types.js'

const SID = '5e55104a-0000-4000-8000-00000000e001'
const LINE = '<walnut-card thread="th-0000000000e1" state="answered"/>'
const REPLY = `The north bed is dug and the compost is in.\n\n${LINE}`

function session() {
  const states = new Map()
  const run = (name: string, data: Record<string, unknown> = {}) => deriveSessionHookPoints({ name, data: { sessionId: SID, ...data } } as never, states, vi.fn())
  const end = (name: string, data: Record<string, unknown> = {}) => run(name, data).find((p) => p.hookPoint === 'onTurnComplete')?.extraPayload as Partial<OnTurnCompletePayload> | undefined
  return {
    words: (delta: string, msgId = 'm1') => run(EventNames.SESSION_TEXT_DELTA, { delta, msgId }),
    // An end names the runner's turn (turnGen 1 unless the case says otherwise; a settle's undefined, a result's null: none).
    settle: (data: Record<string, unknown> = {}) => end(EventNames.SESSION_TURN_SETTLED, { source: 'daemon-push', turnGen: 1, ...data }),
    result: (text: string, turnGen: number | null = 1) => end(EventNames.SESSION_RESULT, { result: text, isError: false, ...(turnGen !== null ? { turnGen } : {}) }),
    run,
  }
}
/** What the card reader reads off a hook payload, as session-hooks/builtins.ts hands it. */
const read = (p: Partial<OnTurnCompletePayload> | undefined, event: string) => turnEndWords({
  reply: p?.result, replies: p?.replies, ...(event !== EventNames.SESSION_RESULT ? { settledBy: p?.settledBy ?? 'settle' } : {}),
  ...(p?.wordsHeard ? { wordsHeard: true } : {}), ...(p?.endedOnError ? { endedOnError: true } : {}),
})

describe('a settle carries the turn\'s words', () => {
  it('a snapshot\'s settle: the messages the turn streamed, read off its last one', () => {
    const s = session()
    s.words('Digging now.', 'm1')
    s.words(REPLY, 'm2')
    const p = s.settle()
    expect(p).toMatchObject({ result: '', replies: ['Digging now.', REPLY], settledBy: 'daemon-push' })
    expect(read(p, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: REPLY })
    expect(read(p, EventNames.SESSION_TURN_SETTLED).settledOnly).toBeUndefined()
  })

  it('a follow-up turn\'s settle: its own result text, also when none of its messages streamed here', () => {
    const p = session().settle({ source: 'followup-result', result: REPLY })
    expect(p).toMatchObject({ result: REPLY, replies: [], settledBy: 'followup-result' })
    expect(read(p, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: REPLY })
  })

  it('a settle with no words at all (the sweep after a restart) is wordless', () => {
    const p = session().settle({ source: 'restart' })
    expect(read(p, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('a settle of a turn that ended on the engine\'s error line carries its mark, and reads no words', () => {
    const s = session()
    s.words('Let me look.')
    s.run(EventNames.SESSION_SYSTEM_EVENT, { variant: 'error', cliError: true })
    const p = s.settle()
    expect(p?.endedOnError).toBe(true)
    expect(read(p, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: undefined, settledOnly: true })
  })
})

describe('a turn\'s words are read once', () => {
  it('a result heard after the settle that handed its words reads none', () => {
    const s = session()
    s.words(REPLY)
    expect(read(s.settle(), EventNames.SESSION_TURN_SETTLED).reply).toBe(REPLY)
    const again = s.result(REPLY)
    expect(again?.wordsHeard).toBe(true)
    expect(read(again, EventNames.SESSION_RESULT)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('a settle heard after the result read them carries none', () => {
    const s = session()
    s.words(REPLY)
    expect(read(s.result(REPLY), EventNames.SESSION_RESULT).reply).toBe(REPLY)
    expect(read(s.settle(), EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('a settle heard after the result and the server\'s per-turn end signal (session:ended) carries none (review 2026-12-05, M2 round 1)', () => {
    const s = session()
    expect(read(s.result(REPLY), EventNames.SESSION_RESULT).reply).toBe(REPLY)
    // server.ts says it after every result's work, before a settle of that same turn may come.
    s.run(EventNames.SESSION_ENDED)
    const again = s.settle({ source: 'followup-result', result: REPLY })
    expect(again?.wordsHeard).toBe(true)
    expect(read(again, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: undefined, settledOnly: true })
    // A next turn after that settle, ending on the same words with nothing streamed here, is its own.
    s.run(EventNames.SESSION_SEND, { message: 'And again?' })
    expect(s.result(REPLY, 2)?.wordsHeard).toBeUndefined()
    // The next turn that streams words of its own reads them.
    s.words('The south bed is next.')
    expect(read(s.result('The south bed is next.', 2), EventNames.SESSION_RESULT).reply).toBe('The south bed is next.')
  })

  it('a result after session:ended is a new turn, also with the same words and nothing streamed here (review M2 round 2, R2-2, H1)', () => {
    const s = session()
    s.words(REPLY)
    expect(read(s.result(REPLY, 1), EventNames.SESSION_RESULT).reply).toBe(REPLY)
    s.run(EventNames.SESSION_ENDED)
    // A host-run session's text deltas are flow events, lost across a reconnect: the next turn streamed nothing here.
    s.run(EventNames.SESSION_SEND, { message: 'And again?' })
    const p = s.result(REPLY, 2)
    expect(p?.wordsHeard).toBeUndefined()
    expect(read(p, EventNames.SESSION_RESULT).reply).toBe(REPLY)
    // Its own settle after its own session:ended is still that end heard again.
    s.run(EventNames.SESSION_ENDED)
    expect(s.settle({ source: 'followup-result', result: REPLY, turnGen: 2 })?.wordsHeard).toBe(true)
  })

  it('a result, session:ended, then a result with the same words and no turn number: a new turn, its lines read', () => {
    const s = session()
    expect(read(s.result(REPLY, null), EventNames.SESSION_RESULT).reply).toBe(REPLY)
    s.run(EventNames.SESSION_ENDED)
    expect(read(s.result(REPLY, null), EventNames.SESSION_RESULT).reply).toBe(REPLY)
  })

  it('the next turn\'s result is its own: a message sent, a word streamed or a tool called since the settle', () => {
    for (const between of [
      (s: ReturnType<typeof session>) => s.run(EventNames.SESSION_SEND, { message: 'And the south bed?' }),
      (s: ReturnType<typeof session>) => s.words('The south bed next.', 'm9'),
      (s: ReturnType<typeof session>) => s.run(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 'tu-1' }),
    ]) {
      const s = session()
      s.words(REPLY)
      s.settle()
      between(s)
      const next = s.result('The south bed is dug too.')
      expect(next?.wordsHeard).toBeUndefined()
      expect(read(next, EventNames.SESSION_RESULT).reply).toBe('The south bed is dug too.')
    }
  })

  it('a quiet settle leaves no words for the next turn', () => {
    const s = session()
    s.words('A quiet compaction summary.')
    beginQuietTurn(SID, 'idle-compact', 'test')
    try { expect(s.settle()).toBeUndefined() } finally { resetQuietTurnsForTest() }
    expect(s.result('')?.replies).toEqual([])
  })
})

describe('a result reads its own text, else the last message it streamed', () => {
  it('a result with no text of its own reads the turn\'s last message', () => {
    expect(turnEndWords({ reply: '', replies: ['Digging.', REPLY] })).toMatchObject({ reply: REPLY })
    expect(turnEndWords({ reply: '', replies: [] })).toEqual({ reply: '', replies: [] })
  })
})

describe('once means these words once (review round 1, S2)', () => {
  const FULLER = `The north bed is dug, the compost is in, and the edging boards are cut to length.\n\n${LINE}`

  it('a settle read an older message of the turn: the result\'s fuller text is read after it, in its place', () => {
    const s = session()
    s.words(REPLY, 'm1')
    expect(read(s.settle(), EventNames.SESSION_TURN_SETTLED).reply).toBe(REPLY)
    const after = s.result(FULLER)
    expect(after?.wordsHeard).toBeUndefined()
    expect(after?.reread).toBe(true)
    expect(read(after, EventNames.SESSION_RESULT).reply).toBe(FULLER)
  })

  it('the same words heard again in the same turn of the runner, after it went on (a tool call), still read none', () => {
    const s = session()
    s.settle({ source: 'followup-result', result: REPLY })
    // A later follow-up with only a tool call completes the withheld turn: its result carries the earlier text.
    s.run(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 'tu-2' })
    const done = s.result(REPLY)
    expect(done?.wordsHeard).toBe(true)
    expect(read(done, EventNames.SESSION_RESULT)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('the same follow-up end said twice: the second reads none', () => {
    const s = session()
    expect(read(s.settle({ source: 'followup-result', result: REPLY }), EventNames.SESSION_TURN_SETTLED).reply).toBe(REPLY)
    const twice = s.settle({ source: 'followup-result', result: REPLY })
    expect(twice?.wordsHeard).toBe(true)
    expect(read(twice, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('a new turn that streams the same words reads them', () => {
    const s = session()
    s.settle({ source: 'followup-result', result: REPLY })
    s.run(EventNames.SESSION_SEND, { message: 'Again, please.' })
    s.words(REPLY, 'm2')
    expect(read(s.result(REPLY, 2), EventNames.SESSION_RESULT).reply).toBe(REPLY)
  })

  it('a send between does not make carried-over words new: the last end\'s words with nothing streamed are heard (review round 3, M1)', () => {
    const s = session()
    s.settle({ source: 'followup-result', result: REPLY, turnGen: 2, withheld: true })
    // His message 2 is read by the CLI mid-turn; then a tools-only follow-up completes the turn.
    s.run(EventNames.SESSION_SEND, { message: 'And the propagator lid?' })
    s.run(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 'tu-3' })
    expect(s.result(REPLY, 3)?.wordsHeard).toBe(true)
  })
})

describe('the same end is one turn of the runner (review round 2, MF1)', () => {
  const OTHER = `The south bed is dug as well, and the hose is coiled by the shed.\n\n${LINE}`

  it('Q1: a later turn no send started here streams and ends with the same words: they are read, not skipped', () => {
    const s = session()
    s.words(REPLY)
    expect(read(s.result(REPLY, 1), EventNames.SESSION_RESULT).reply).toBe(REPLY)
    s.words(REPLY, 'm2')
    const next = s.result(REPLY, 2)
    expect(next?.wordsHeard).toBeUndefined()
    expect(read(next, EventNames.SESSION_RESULT).reply).toBe(REPLY)
  })

  it('Q2: a later turn\'s other words after a snapshot settle are that turn\'s own, never a re-read in the place of the first', () => {
    const s = session()
    s.words(REPLY)
    expect(read(s.settle({ turnGen: 1 }), EventNames.SESSION_TURN_SETTLED).reply).toBe(REPLY)
    s.words(OTHER, 'm2')
    const next = s.result(OTHER, 2)
    expect(next?.reread).toBeUndefined()
    expect(next?.wordsHeard).toBeUndefined()
    expect(read(next, EventNames.SESSION_RESULT).reply).toBe(OTHER)
  })

  it('an end that names no turn (an older host or server) is a new end: its same words are read, its other words never re-read', () => {
    for (const [first, second] of [[undefined, null], [1, null], [undefined, 1]] as const) {
      const s = session()
      s.words(REPLY)
      s.settle({ turnGen: first })
      s.words(REPLY, 'm2')
      const same = s.result(REPLY, second)
      expect(same?.wordsHeard).toBeUndefined()
      expect(read(same, EventNames.SESSION_RESULT).reply).toBe(REPLY)
      const t = session()
      t.words(REPLY)
      t.settle({ turnGen: first })
      expect(t.result(OTHER, second)?.reread).toBeUndefined()
    }
  })

  it('a follow-up end said again names its own turn: the same turn reads none, the next turn that streamed it reads it', () => {
    const s = session()
    s.settle({ source: 'followup-result', result: REPLY, turnGen: 4 })
    expect(s.settle({ source: 'followup-result', result: REPLY, turnGen: 4 })?.wordsHeard).toBe(true)
    s.words(REPLY, 'm5')
    expect(s.settle({ source: 'followup-result', result: REPLY, turnGen: 5 })?.wordsHeard).toBeUndefined()
  })

  it('Q4 (review round 3, M1): a later turn that streamed nothing ends with the last end\'s words (a tools-only follow-up completing the withheld turn): heard, read none', () => {
    const s = session()
    // Follow-up 1 ends with its words, said as a withheld settle.
    s.words(REPLY, 'm1')
    expect(read(s.settle({ source: 'followup-result', result: REPLY, turnGen: 2, withheld: true }), EventNames.SESSION_TURN_SETTLED).reply).toBe(REPLY)
    // Follow-up 2 only calls a tool; the turn's completion carries follow-up 1's text, in a later turn.
    s.run(EventNames.SESSION_TOOL_USE, { toolName: 'Bash', toolUseId: 'tu-9' })
    const done = s.result(REPLY, 3)
    expect(done?.replies).toEqual([])
    expect(done?.wordsHeard).toBe(true)
    expect(read(done, EventNames.SESSION_RESULT)).toMatchObject({ reply: undefined, settledOnly: true })
  })
})

describe('a follow-up end while work is still held open (review round 1, S1)', () => {
  it('its settle\'s mark goes on the payload, so only the hooks that read its card lines run', () => {
    const p = session().settle({ source: 'followup-result', result: REPLY, withheld: true })
    expect(p).toMatchObject({ result: REPLY, withheld: true })
    expect(session().settle({ source: 'followup-result', result: REPLY })?.withheld).toBeUndefined()
  })
})

describe('a withheld result\'s own end, then the drain\'s result (2026-12-04)', () => {
  const LAST = `Both beds are dug and planted.\n\n${LINE}`

  it('the drain by idle carries the same words in the same turn: read none', () => {
    const s = session()
    s.words(REPLY, 'm1')
    const first = s.settle({ source: 'withheld-result', result: REPLY, withheld: true })
    expect(read(first, EventNames.SESSION_TURN_SETTLED)).toMatchObject({ reply: REPLY })
    expect(first?.withheld).toBe(true)
    const drain = s.result(REPLY)
    expect(read(drain, EventNames.SESSION_RESULT)).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('the drain by a follow-up carries the last reply\'s words: a new end, never a re-read in the first one\'s place', () => {
    const s = session()
    s.words(REPLY, 'm1')
    s.settle({ source: 'withheld-result', result: REPLY, withheld: true })
    s.words(LAST, 'm2')
    const drain = s.result(LAST)
    expect(drain).toMatchObject({ result: LAST, replies: [LAST] })
    expect(drain?.reread).toBeUndefined()
    expect(drain?.wordsHeard).toBeUndefined()
    expect(read(drain, EventNames.SESSION_RESULT)).toMatchObject({ reply: LAST })
  })
})
