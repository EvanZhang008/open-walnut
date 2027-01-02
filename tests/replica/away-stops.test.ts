/** Which stop a host's own server makes itself while the primary is away, and which it leaves to it (replica/away-stops.ts). Real stops: tests/e2e/away-own-sessions-e2e.test.ts. */
import { describe, expect, it } from 'vitest'
import type { Request } from 'express'
import { awayStops, FOLLOWER_CONTROL_CAP } from '../../src/replica/away-stops.js'
import type { ReplicaWrite, ReplicaWriteResult } from '../../src/replica/dispatch.js'

const SID = '22222222-2222-4222-8222-222222222222'
const req = { headers: {}, socket: {}, get: () => undefined } as unknown as Request

function world(o: { here?: boolean; caps?: string[] | null; reply?: ReplicaWriteResult } = {}) {
  const calls: Array<Record<string, unknown>> = []
  const stops = awayStops({ capabilities: () => (o.caps === undefined ? [FOLLOWER_CONTROL_CAP] : o.caps), sessionHere: async () => o.here !== false, judgedHere: async () => false, hostName: 'devbox', lookAgain: async () => { calls.push({ looked: true }) }, log: () => {} })
  const w = { opId: 'op-1', call: async (cmd: string, params: Record<string, unknown>) => { calls.push({ cmd, ...params }); return o.reply ?? { kind: 'applied', reply: { stopped: true } } } } as unknown as ReplicaWrite
  return { stops, w, calls }
}

describe('a stop while the primary is away', () => {
  it('a session here is ended by this host\'s process manager, and the same call asked again is the same stop', async () => {
    const t = world()
    const a = await t.stops.terminate(req, t.w, SID, false)
    expect(a).toMatchObject({ status: 200, body: { status: 'terminated', sessionId: SID, offline: true, stopRequest: { state: 'confirmed' } } })
    await t.stops.terminate(req, t.w, SID, true)
    // The sessions here are read once more before the answer: a list asked right after it says stopped.
    expect(t.calls).toMatchObject([{ cmd: 'follower.control', action: 'stop', sid: SID }, { looked: true }, { action: 'stop', force: true }, { looked: true }])
    expect(t.calls[0]!.stopRequestId).toBe(t.calls[2]!.stopRequestId)
  })

  it('a session on another machine, and a process manager from before it, leave it to the primary: nothing is asked', async () => {
    for (const t of [world({ here: false }), world({ caps: [] }), world({ caps: null })]) {
      for (const a of [await t.stops.terminate(req, t.w, SID, false), await t.stops.interrupt(req, t.w, SID)]) expect(a).toMatchObject({ status: 503, body: { error: { code: 'needs_leader' } } })
      expect(t.calls).toEqual([])
    }
  })

  it('a refusal keeps its code, and a stop not confirmed is never told as done', async () => {
    const answer = (reply: ReplicaWriteResult) => { const t = world({ reply }); return t.stops.terminate(req, t.w, SID, false) }
    const of = (code: string, message: string) => answer({ kind: 'refused', code, message })
    expect(await of('cron_owner', 'it owns scheduled jobs')).toMatchObject({ status: 409, body: { error: { code: 'cron_owner' } } })
    expect(await of('refused', 'stop: the process did not end')).toMatchObject({ status: 503, body: { error: { code: 'stop_pending' } } })
    expect(await answer({ kind: 'applied', reply: { stopped: false, reason: 'not_owned' } })).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
  })
})
