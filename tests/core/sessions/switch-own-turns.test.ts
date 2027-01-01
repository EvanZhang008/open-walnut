/** The number of turns on the line that stands for a stretch of a task on one engine (ownTurns). */
import { describe, expect, it } from 'vitest'
import { contextFingerprint, ownTurns } from '../../../src/core/sessions/engine-switch-resume.js'
import { sessionHistoryRow } from '../../../src/web/routes/engine-switch-v1.js'
import type { ActiveContext } from '../../../src/core/sessions/engine-switch-context.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import type { SessionRecord } from '../../../src/core/types.js'

const record = (extra: Partial<SessionRecord> = {}) => ({ claudeSessionId: 's-1', ...extra }) as SessionRecord
const context = (...said: string[]): ActiveContext => ({
  source: 'cli-chain', compacted: false,
  messages: said.flatMap((text) => [{ role: 'user', text }, { role: 'assistant', text: 'ok' }]) as ActiveContext['messages'],
})

describe('how many turns a stretch on an engine had', () => {
  it('counts what was said in it', async () => {
    expect(await ownTurns(record(), context('one', 'two'), false)).toBe(2)
  })
  it('is none only for a session that never got a message', async () => {
    expect(await ownTurns(record({ startedIdle: true }), context(), false)).toBe(0)
    expect(await ownTurns(record(), context('one'), true)).toBe(0)
  })
  it('an engine that names its own sessions records no idle start: a row that counts no prompt never got one', async () => {
    const acp = (extra: Partial<SessionRecord>) => record({ engine: 'opencode', acpRuntimeId: 'acp-1', ...extra })
    expect(await ownTurns(acp({ messageCount: 0 }), context(), false)).toBe(0)
    expect(await ownTurns(acp({ messageCount: 1 }), context(), false)).toBeUndefined()
    expect(await ownTurns(record({ messageCount: 0 }), context(), false)).toBeUndefined()
    // What the chat is told of it: nothing was said there, and the model by the name its engine lists.
    const told = acp({ messageCount: 0, acpModel: 'demo/gpt-9-tern', acpModelName: 'Demo/GPT-9 Tern' })
    expect(sessionHistoryRow(told, undefined)).toMatchObject({ no_turns: true, model: 'demo/gpt-9-tern', model_name: 'Demo/GPT-9 Tern' })
    expect(sessionHistoryRow({ ...told, messageCount: 2 }, undefined)).not.toHaveProperty('no_turns')
  })
  it('counts what a person or another task sent, not the lines the CLI and Walnut wrote', async () => {
    const note = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'completed' }, body: 'The shed is painted.' })
    const peer = buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Garden plan' }, body: 'Which paint?' })
    expect(await ownTurns(record(), context('one', '[Request interrupted by user]', note, 'two', peer), false)).toBe(3)
    // Where only a note of Walnut's began a turn, the part holds an answer: it is not a part with no count.
    expect(await ownTurns(record(), context(note), false)).toBe(1)
  })
  it('a session taken up again and left before any message came holds nothing, not its stretch before', async () => {
    const at = (m: number) => new Date(Date.UTC(2027, 0, 1, 10, m)).toISOString()
    const said = (text: string, m: number, hint = false) => [
      { role: 'user', text, timestamp: at(m), ...(hint ? { hints: [{ kind: 'engine-switch', text: 'missed turns' }] } : {}) },
      { role: 'assistant', text: 'ok', timestamp: at(m) },
    ]
    const held = (...rows: unknown[][]) => ({ source: 'cli-chain', compacted: false, messages: rows.flat() }) as unknown as ActiveContext
    const back = async (now: number, left: ActiveContext, leftAt: number) => record({
      messageCount: 3, resumedBySwitch: { fromSessionId: 's-2', at: at(now), carriedTurns: 1 },
      leftContext: { ...await contextFingerprint(left.messages), at: at(leftAt) },
    })
    const first = said('first', 1)
    const returned = said('after the first return', 10, true)
    expect(await ownTurns(await back(10, held(first), 5), held(first, returned), false)).toBe(1)
    // Back once more, and nothing said: the message of the return before is not this stretch's.
    expect(await ownTurns(await back(30, held(first, returned), 20), held(first, returned), false)).toBe(0)
    expect(await ownTurns(await back(30, held(first, returned), 20), held(first, returned, said('no context came with it', 31)), false)).toBe(1)
    // A record of a later leaving says nothing of this stretch: its resume message does.
    expect(await ownTurns(await back(10, held(first, returned), 20), held(first, returned), false)).toBe(1)
  })
  it('is not known for a session that got messages and whose transcript was not found, so its part stays in the chat', async () => {
    expect(await ownTurns(record(), context(), false)).toBeUndefined()
    expect(await ownTurns(record({ startedIdle: true, firstTurnAt: '2027-01-01T00:00:00Z' }), context(), false)).toBeUndefined()
  })
})
