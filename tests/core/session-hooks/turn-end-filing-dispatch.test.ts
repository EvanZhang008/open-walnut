/**
 * Behavioural twin of tests/core/org/turn-end-filing-guard.test.ts (review round 1 of Part A, S7):
 * the real hook dispatcher, initialised with the built-in hooks (their handlers replaced by spies,
 * everything else as shipped: points, marks, filters), hears every way a turn end arrives, live and
 * late, and the hook that files a turn's reply (turn-complete-triage) runs for each one, with the
 * marks the event carries. A hook not marked firesLate never runs for a late end.
 *
 * 2026-12-08, production: a host-run session's turn end heard late reached only hooks marked
 * firesLate, and the filing hook was not one, so the reply was filed nowhere. A source scan alone
 * cannot see a dispatcher that skips late facts or a filter that drops them: this runs it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-end-filing-dispatch'))

import { builtinHooks, turnCompleteTriageHook } from '../../../src/core/session-hooks/builtins.js'
import { SessionHookDispatcher } from '../../../src/core/session-hooks/dispatcher.js'
import type { SessionHookDefinition } from '../../../src/core/session-hooks/types.js'
import { TURN_END_ANNOUNCERS } from '../../../src/core/sessions/turn-end-announcers.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'

type Call = { id: string; sessionId: string; late: boolean; withheld: boolean }
const calls: Call[] = []
const dispatcher = new SessionHookDispatcher()

/** The built-in hooks as shipped, each handler a spy that only records what it was handed. */
const spied: SessionHookDefinition[] = builtinHooks.map((h) => {
  const { agentId: _agent, ...rest } = h
  return { ...rest, handler: async (p: unknown) => {
    const x = p as { sessionId: string; late?: boolean; withheld?: boolean }
    calls.push({ id: h.id, sessionId: x.sessionId, late: x.late === true, withheld: x.withheld === true })
  } }
})

beforeAll(() => { dispatcher.init(spied) })
afterAll(() => { dispatcher.destroy(); bus.unsubscribe('session-hooks') })

let n = 0
/** One turn end of a session of its own, as `how` says it, and the hooks that ran for it. */
async function ends(how: { event: string; source?: string; late?: boolean; withheld?: boolean }): Promise<Call[]> {
  n += 1
  const sessionId = `5e55104a-0000-4000-8000-00000000d${String(n).padStart(3, '0')}`
  const data = { sessionId, taskId: 'garden-task', turnGen: 1, result: `The beds take loam, end ${n}.`, isError: false, ...(how.source ? { source: how.source } : {}), ...(how.withheld ? { withheld: true } : {}) }
  bus.emit(how.event, data, ['*'], { source: how.late ? 'host-channel' : 'session-runner', ...(how.late ? { late: true as const, timestamp: Date.now() - 12 * 60_000 } : {}) })
  await vi.waitFor(() => { expect(calls.some((c) => c.sessionId === sessionId && c.id === turnCompleteTriageHook.id)).toBe(true) }, { timeout: 5000, interval: 20 })
  // Let every other hook of this end run too.
  await new Promise((r) => setTimeout(r, 30))
  return calls.filter((c) => c.sessionId === sessionId)
}

/** Every way an end arrives: each announcer's event and source, live and late, and a withheld one. */
const WAYS = Object.entries(TURN_END_ANNOUNCERS).flatMap(([key, a]) => {
  const source = a.event === 'session:result' ? undefined : key
  const withheld = key === 'withheld-result' || key === 'earlier-result'
  return [false, true].map((late) => ({ name: `${key}${late ? ', late' : ''}${withheld ? ', withheld' : ''}`, event: a.event, ...(source ? { source } : {}), late, withheld }))
})

describe('the real dispatcher runs the filing hook for every turn end, however it arrives', () => {
  it('the ways cover a result and a settle, each live and late', () => {
    expect(WAYS.map((w) => w.event)).toContain(EventNames.SESSION_RESULT)
    expect(WAYS.map((w) => w.event)).toContain(EventNames.SESSION_TURN_SETTLED)
    expect(WAYS.some((w) => w.late && w.event === EventNames.SESSION_RESULT)).toBe(true)
    expect(WAYS.some((w) => w.late && w.withheld)).toBe(true)
  })

  it.each(WAYS)('$name: the filing hook runs once, with the end\'s marks', async (way) => {
    const ran = await ends(way)
    const filing = ran.filter((c) => c.id === turnCompleteTriageHook.id)
    expect(filing).toEqual([{ id: turnCompleteTriageHook.id, sessionId: filing[0]!.sessionId, late: way.late, withheld: way.withheld }])
    // A late end runs only the hooks marked for it; a withheld one only the hooks that read its lines.
    for (const c of ran) {
      const def = builtinHooks.find((h) => h.id === c.id)!
      if (way.late) expect(def.firesLate, `${c.id} ran for a late end`).toBe(true)
      if (way.withheld) expect(def.firesWithheld, `${c.id} ran for a withheld end`).toBe(true)
    }
  })

  it('a hook on the same point not marked firesLate runs for a live end and never for a late one', async () => {
    const others = builtinHooks.filter((h) => h.hooks.includes('onTurnComplete') && h.firesLate !== true && !h.filter)
    expect(others.length, 'a built-in onTurnComplete hook with no late mark and no filter').toBeGreaterThan(0)
    const live = await ends({ event: EventNames.SESSION_RESULT })
    const late = await ends({ event: EventNames.SESSION_RESULT, late: true })
    for (const h of others) {
      expect(live.map((c) => c.id), h.id).toContain(h.id)
      expect(late.map((c) => c.id), h.id).not.toContain(h.id)
    }
  })
})
