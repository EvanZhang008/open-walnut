/**
 * A turn that ended on the engine's own error is judged by its error mark, never by its text
 * (src/core/session-hooks/derive/session.ts `endedOnError`, src/core/org/reply-card.ts
 * turnEndWords). Review 2026-12-02: judged by text, a 645-character safeguards refusal was missed
 * (over the text reader's 300-character cap) and a short real reply that began "API Error: 529 was
 * transient" lost its card lines.
 */
import { describe, it, expect, vi } from 'vitest'
import { EventNames } from '../../../src/core/event-bus.js'
import { deriveSessionHookPoints } from '../../../src/core/session-hooks/derive/session.js'
import { turnEndWords } from '../../../src/core/org/reply-card.js'

const SID = '5e55104a-0000-4000-8000-0000000e4405'
const REFUSAL = `API Error: Lumen 3's safeguards flagged this session (https://example.com/policy). ${'Claude Code cannot respond to your last message with Lumen 3. '.repeat(10)}`
const REAL = 'API Error: 529 was transient; the retry went through and the 7:10 ferry runs.\n\n<walnut-card thread="th-000000000001" state="answered"/>'

function turnEnd(events: Array<{ name: string; data: Record<string, unknown> }>) {
  const states = new Map()
  let last: ReturnType<typeof deriveSessionHookPoints> = []
  for (const e of events) last = deriveSessionHookPoints({ ...e, data: { sessionId: SID, ...e.data } } as never, states, vi.fn())
  return last.find((p) => p.hookPoint === 'onTurnComplete')?.extraPayload as { endedOnError?: true; result: string } | undefined
}
const errorLine = { name: EventNames.SESSION_SYSTEM_EVENT, data: { variant: 'error', message: `Claude Code: ${REFUSAL}`, cliError: true } }
const words = (delta: string) => ({ name: EventNames.SESSION_TEXT_DELTA, data: { delta, msgId: 'msg-1' } })
const result = (text: string, extra: Record<string, unknown> = {}) => ({ name: EventNames.SESSION_RESULT, data: { result: text, isError: false, turnGen: 1, ...extra } })

describe('the turn end carries its own error mark', () => {
  it('a turn whose last line is the CLI\'s marked error reply ends on an error, however long its words', () => {
    expect(REFUSAL.length).toBeGreaterThan(600)
    expect(turnEnd([words('Let me look.'), errorLine, result(REFUSAL)])?.endedOnError).toBe(true)
  })

  it('a refusal the engine stamped (safeguardStop) ends on an error', () => {
    expect(turnEnd([result(REFUSAL, { safeguardStop: { category: 'cyber' } })])?.endedOnError).toBe(true)
  })

  it('a real reply that begins "API Error:" carries no mark; nor does a turn that went on after an error line', () => {
    expect(turnEnd([words(REAL), result(REAL)])?.endedOnError).toBeUndefined()
    expect(turnEnd([errorLine, words(REAL), result(REAL)])?.endedOnError).toBeUndefined()
  })

  it('the mark is the turn\'s own: the next turn starts without it', () => {
    const states = new Map()
    const run = (e: { name: string; data: Record<string, unknown> }) => deriveSessionHookPoints({ ...e, data: { sessionId: SID, ...e.data } } as never, states, vi.fn())
    run(errorLine)
    run(result(REFUSAL))
    run(words(REAL))
    const next = run(result(REAL)).find((p) => p.hookPoint === 'onTurnComplete')?.extraPayload as { endedOnError?: true }
    expect(next.endedOnError).toBeUndefined()
  })
})

describe('the card reader reads a marked turn as one with no words, and only a marked one', () => {
  it('marked: no reply, a wordless end, whatever its length', () => {
    expect(turnEndWords({ reply: REFUSAL, endedOnError: true })).toMatchObject({ reply: undefined, settledOnly: true })
  })

  it('unmarked: the words stand, an "API Error: 529" reply with its card lines included', () => {
    expect(turnEndWords({ reply: REAL })).toEqual({ reply: REAL })
    expect(turnEndWords({ reply: REFUSAL })).toEqual({ reply: REFUSAL })
  })
})
