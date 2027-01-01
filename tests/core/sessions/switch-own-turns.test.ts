/** The number of turns on the line that stands for a stretch of a task on one engine (ownTurns). */
import { describe, expect, it } from 'vitest'
import { ownTurns } from '../../../src/core/sessions/engine-switch-resume.js'
import { sessionHistoryRow } from '../../../src/web/routes/engine-switch-v1.js'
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
  it('an engine that names its own sessions records no idle start: a row that counts no prompt never got one', () => {
    const acp = (extra: Partial<SessionRecord>) => record({ engine: 'opencode', acpRuntimeId: 'acp-1', ...extra })
    expect(ownTurns(acp({ messageCount: 0 }), context(), false)).toBe(0)
    expect(ownTurns(acp({ messageCount: 1 }), context(), false)).toBeUndefined()
    expect(ownTurns(record({ messageCount: 0 }), context(), false)).toBeUndefined()
    // What the chat is told of it: nothing was said there, and the model by the name its engine lists.
    const told = acp({ messageCount: 0, acpModel: 'demo/gpt-9-tern', acpModelName: 'Demo/GPT-9 Tern' })
    expect(sessionHistoryRow(told, undefined)).toMatchObject({ no_turns: true, model: 'demo/gpt-9-tern', model_name: 'Demo/GPT-9 Tern' })
    expect(sessionHistoryRow({ ...told, messageCount: 2 }, undefined)).not.toHaveProperty('no_turns')
  })
  it('is not known for a session that got messages and whose transcript was not found, so its part stays in the chat', () => {
    expect(ownTurns(record(), context(), false)).toBeUndefined()
    expect(ownTurns(record({ startedIdle: true, firstTurnAt: '2027-01-01T00:00:00Z' }), context(), false)).toBeUndefined()
  })
})
