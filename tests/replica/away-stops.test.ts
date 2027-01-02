/** Which stop a host's own server makes itself while the primary is away, and which it leaves to it (replica/away-stops.ts). Real stops: tests/e2e/away-own-sessions-e2e.test.ts. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request } from 'express'
import { awayStops, FOLLOWER_CONTROL_CAP } from '../../src/replica/away-stops.js'
import { resetSendOnce } from '../../src/core/sessions/send-once.js'
import type { ReplicaWrite, ReplicaWriteResult } from '../../src/replica/dispatch.js'

/** This server's own stop and interrupt of a session it judges. */
const own = vi.hoisted(() => ({ terminateSession: vi.fn(), interruptSession: vi.fn() }))
vi.mock('../../src/core/sessions/session-lifecycle.js', () => own)

const SID = '22222222-2222-4222-8222-222222222222'
const req = { headers: {}, socket: {}, get: () => undefined } as unknown as Request

function world(o: { here?: boolean; caps?: string[] | null; reply?: ReplicaWriteResult; judged?: boolean } = {}) {
  const row: { stop?: { id: string; requestedAt: string; state: string } } = {}
  const calls: Array<Record<string, unknown>> = []
  const stops = awayStops({ capabilities: () => (o.caps === undefined ? [FOLLOWER_CONTROL_CAP] : o.caps), sessionHere: async () => o.here !== false, judgedHere: async () => o.judged === true, lastStop: async () => row.stop, hostName: 'devbox', lookAgain: async () => { calls.push({ looked: true }) }, log: () => {} })
  const w = { opId: 'op-1', call: async (cmd: string, params: Record<string, unknown>) => { calls.push({ cmd, ...params }); return o.reply ?? { kind: 'applied', reply: { stopped: true } } } } as unknown as ReplicaWrite
  return { stops, w, calls, row, as: (opId: string) => ({ ...w, opId }) as unknown as ReplicaWrite }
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

  describe('of a session this host judges', () => {
    beforeEach(() => {
      resetSendOnce()
      let n = 0
      own.terminateSession.mockReset().mockImplementation(async (sid: string, o: { pressId?: string }) => ({ status: 'terminated', sessionId: sid, tookMs: ++n, stopRequest: { id: o.pressId, requestedAt: '2026-12-20T12:00:00.000Z', state: 'confirmed' } }))
      own.interruptSession.mockReset().mockImplementation(async (sid: string) => ({ status: 'interrupted', sessionId: sid, wasRunning: true, n: ++n }))
    })

    it('the same call again, the session started again since, gets the first answer and stops nothing', async () => {
      const t = world({ judged: true })
      for (const act of ['terminate', 'interrupt'] as const) {
        const ask = (opId: string) => (act === 'terminate' ? t.stops.terminate(req, t.as(opId), SID, false) : t.stops.interrupt(req, t.as(opId), SID))
        const runs = act === 'terminate' ? own.terminateSession : own.interruptSession
        const first = await ask('op-1')
        expect(first).toMatchObject({ status: 200, body: { offline: true } })
        expect(await ask('op-1')).toEqual(first)
        expect(runs).toHaveBeenCalledTimes(1)
        // Two at once are one, and another call is another stop.
        const [a, b] = await Promise.all([ask('op-2'), ask('op-2')])
        expect(a).toEqual(b)
        expect(runs).toHaveBeenCalledTimes(2)
      }
      // It is known by the id the process manager would know it by (actIdOf).
      expect(own.terminateSession.mock.calls.map((c) => c[1].pressId)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/)])
      expect(own.terminateSession.mock.calls[0]![1].pressId).not.toBe(own.terminateSession.mock.calls[1]![1].pressId)
      // This server started again since: the session's own row names the stop.
      const id = own.terminateSession.mock.calls[0]![1].pressId as string
      resetSendOnce()
      t.row.stop = { id, requestedAt: '2026-12-20T12:00:00.000Z', state: 'confirmed' }
      expect(await t.stops.terminate(req, t.as('op-1'), SID, false)).toMatchObject({ status: 200, body: { status: 'terminated', offline: true, stopRequest: { id, state: 'confirmed' } } })
      expect(own.terminateSession).toHaveBeenCalledTimes(2)
    })

    it('one that did not stop it is no answer to keep: the same call tries again', async () => {
      const t = world({ judged: true })
      own.terminateSession.mockResolvedValueOnce({ status: 'pending', sessionId: SID, tookMs: 1, stopRequest: { id: 's-1', state: 'pending' } })
      expect(await t.stops.terminate(req, t.w, SID, false)).toMatchObject({ status: 503, body: { error: { code: 'stop_pending' } } })
      expect(await t.stops.terminate(req, t.w, SID, false)).toMatchObject({ status: 200, body: { status: 'terminated' } })
    })
  })
})
