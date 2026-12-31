/** A turn that failed while its host was out of contact, in a process that lived: the wait its event would have opened. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('unheard-failed-turn'))
const took = vi.hoisted(() => ({ endpoint: [] as string[], retry: [] as Array<string | null> }))
vi.mock('../../../src/core/sessions/endpoint-wait.js', async (orig) => ({
  ...await orig<object>(), getEndpointWaiter: () => ({ takeUnheard: async (_s: string, end: { result: string }) => { const mine = endpointWaitTakes(end as never); if (mine) took.endpoint.push(end.result); return mine } }),
}))
vi.mock('../../../src/core/session-auto-continue.js', async (orig) => ({
  ...await orig<object>(), getSessionAutoContinue: () => ({ takeUnheard: (_s: string, _t: string, t: string | null) => { took.retry.push(t) } }),
}))

import { continueUnheardFailure } from '../../../src/core/sessions/unheard-failed-turn.js'
import { endpointWaitTakes } from '../../../src/core/sessions/endpoint-wait-takes.js'
import { SessionAutoContinue } from '../../../src/core/session-auto-continue.js'
import type { SessionRecord } from '../../../src/core/types.js'
import type { SessionSnapshot } from '../../../src/providers/daemon-fold.js'

const REFUSED = 'API Error: Connection refused (ECONNREFUSED)'
const row = (o: object = {}) => ({ claudeSessionId: 's1', taskId: 't1', host: 'devbox', process_status: 'running', ...o }) as SessionRecord
const fold = (o: object = {}) => ({ cliState: 'idle', turnActive: false, gatingBgCount: 0, teamActive: false, lastResult: { isError: true, endOffset: 90 }, ...o }) as SessionSnapshot
const run = (text: string | null | Error, r = row(), f = fold(), still = true) =>
  continueUnheardFailure(r, f, () => still, async () => { if (text instanceof Error) throw text; return text })

beforeEach(() => { took.endpoint = []; took.retry = [] })

describe('a turn that failed unheard, its process alive', () => {
  it('goes to the wait that takes its error; one that cannot be read is tried once', async () => {
    expect(await run(REFUSED)).toBe(REFUSED)
    expect(took).toEqual({ endpoint: [REFUSED], retry: [] })
    await run('Request timed out'); await run(new Error('no answer'))
    expect(took).toEqual({ endpoint: [REFUSED], retry: ['Request timed out', null] })
  })
  it('is left alone when a person stopped it, a new turn began, or it did not fail', async () => {
    await run(REFUSED, row({ personStop: { id: 'p', at: new Date().toISOString(), by: 'person', how: 'turn' } }))
    await run(REFUSED, row({ stopRequest: { state: 'pending' } }))
    await run(REFUSED, row({ archived: true }))
    await run(REFUSED, row(), fold(), false)
    await run(REFUSED, row(), fold({ lastResult: { isError: false, endOffset: 90 } }))
    await run(REFUSED, row(), fold({ turnActive: true }))
    await run(null)
    expect(took).toEqual({ endpoint: [], retry: [] })
  })
  it('is left alone when that error was heard before: a message was just sent, or its pod went back', async () => {
    await run(REFUSED, row({ consumedOffset: 90 })); await run('Request timed out', row({ consumedOffset: 95 }))
    await run(REFUSED, row({ consumedOffset: 0, streamEpoch: 'rewound:s1:1' }))
    expect(took).toEqual({ endpoint: [], retry: [] })
    await run(REFUSED, row({ consumedOffset: 89 }))
    expect(took.endpoint).toEqual([REFUSED])
  })
  it('is not retried on a clock while its background work goes on, as when heard', async () => {
    await run('Request timed out', row(), fold({ gatingBgCount: 1 })); await run(new Error('no answer'), row(), fold({ teamActive: true }))
    expect(took).toEqual({ endpoint: [], retry: [] })
  })
  it('the retry on a clock keeps its own rule: an error only the user can clear is not tried', () => {
    const sac = new SessionAutoContinue({ enabled: true, delayMs: 60_000, maxPerHour: 1, windowMs: 3_600_000 })
    sac.takeUnheard('login', 't1', 'API Error: 401 unauthorized'); sac.takeUnheard('slow', 't1', 'Request timed out'); sac.takeUnheard('unread', 't1', null)
    expect(['login', 'slow', 'unread'].map((s) => sac.hasPending(s))).toEqual([false, true, true])
    sac.stop()
  })
})
