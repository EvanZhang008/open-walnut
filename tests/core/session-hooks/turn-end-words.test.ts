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
    settle: (data: Record<string, unknown> = {}) => end(EventNames.SESSION_TURN_SETTLED, { source: 'daemon-push', ...data }),
    result: (text: string) => end(EventNames.SESSION_RESULT, { result: text, isError: false, turnGen: 1 }),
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
