/** The number of turns on the line that stands for a stretch of a task on one engine (ownTurns). */
import { describe, expect, it } from 'vitest'
import { ownTurns } from '../../../src/core/sessions/engine-switch-resume.js'
import type { ActiveContext } from '../../../src/core/sessions/engine-switch-context.js'
import type { SessionRecord } from '../../../src/core/types.js'

const record = (extra: Partial<SessionRecord> = {}) => ({ claudeSessionId: 's-1', ...extra }) as SessionRecord
const context = (...said: string[]): ActiveContext => ({
  source: 'cli-chain', compacted: false,
  messages: said.flatMap((text) => [{ role: 'user', text }, { role: 'assistant', text: 'ok' }]) as ActiveContext['messages'],
})

describe('how many turns a stretch on an engine had', () => {
  it('counts what was said in it', () => {
    expect(ownTurns(record(), context('one', 'two'), false)).toBe(2)
  })
  it('is none only for a session that never got a message', () => {
    expect(ownTurns(record({ startedIdle: true }), context(), false)).toBe(0)
    expect(ownTurns(record(), context('one'), true)).toBe(0)
  })
  it('is not known for a session that got messages and whose transcript was not found, so its part stays in the chat', () => {
    expect(ownTurns(record(), context(), false)).toBeUndefined()
    expect(ownTurns(record({ startedIdle: true, firstTurnAt: '2027-01-01T00:00:00Z' }), context(), false)).toBeUndefined()
  })
})
