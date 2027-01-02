/** A stop or an interrupt no primary sends, one way for the companion and the host's own server (session-control-core.ts). */
import { describe, expect, it } from 'vitest'
import { createSessionControl } from '../../src/providers/session-control-core.js'

const HOME = '/garden/home', SID = 'sid-bed', ID = '11111111-1111-4111-8111-111111111111'
const ASK = { stopRequestId: ID, requestedAt: '2026-12-20T12:00:00.000Z', by: 'agent' }

function world(o: { cron?: boolean; refused?: boolean; engine?: boolean } = {}) {
  const did: string[] = []
  const notes: Array<Record<string, unknown>> = []
  const control = createSessionControl({
    engineOf: () => (o.engine ? { sid: SID, home: HOME, runtimeId: 'rt-1' } : null),
    stopEngine: async (_row, id) => { did.push(`engine ${id}`); return { ok: true, fields: { stopped: true } } },
    holdsLiveProcess: () => true, cronActive: () => o.cron === true,
    ownerRefusal: () => (o.refused ? { reason: 'not_owned', detail: 'other_walnut' } : null),
    pendingStopOf: () => notes.at(-1)?.id as string | undefined, noteStop: (_home, _sid, stop) => { did.push('note'); notes.push(stop) },
    stop: async (cmd) => { did.push(`stop ${String(cmd.stopRequestId)}`); return { ok: true, result: { stopped: true } } },
    interrupt: async (_home, _sid, _cmd, lost) => (lost?.() ? { ok: false, errorKind: 'leader_answers', error: 'back' } : { ok: true, fields: { interrupted: true } }),
    spoke: () => {}, log: () => {},
  })
  return { control, did, notes }
}

describe('a stop asked of this host', () => {
  it('is noted for the primary before it is made, under its own id, and noted once when asked again', async () => {
    const w = world()
    for (let i = 0; i < 2; i++) expect(await w.control.stop(HOME, SID, ASK, 'follower.control')).toEqual({ ok: true, result: { stopped: true } })
    expect(w.did).toEqual(['note', `stop ${ID}`, `stop ${ID}`])
    expect(w.notes).toEqual([{ id: ID, requestedAt: ASK.requestedAt, by: 'agent', idle: false }])
  })

  it('a worker of another engine is ended by the same rule', async () => {
    const w = world({ engine: true })
    expect(await w.control.stop(HOME, SID, ASK, 'leader.control')).toMatchObject({ ok: true })
    expect(w.did).toEqual(['note', `engine ${ID}`])
  })

  it('no id, scheduled jobs with no word on them, and another Walnut\'s session: nothing is noted and nothing stopped', async () => {
    const jobs = world({ cron: true })
    expect(await jobs.control.stop(HOME, SID, ASK, 'follower.control')).toMatchObject({ ok: false, extra: { errorKind: 'cron_owner' } })
    expect(await world().control.stop(HOME, SID, { ...ASK, stopRequestId: 'bed' }, 'follower.control')).toMatchObject({ ok: false, extra: { errorKind: 'bad_request' } })
    const other = world({ refused: true })
    expect(await other.control.stop(HOME, SID, ASK, 'follower.control')).toEqual({ ok: true, result: { stopped: false, reason: 'not_owned', detail: 'other_walnut' } })
    expect([jobs.did, other.did]).toEqual([[], []])
    expect(await jobs.control.stop(HOME, SID, { ...ASK, force: true }, 'follower.control')).toMatchObject({ ok: true })
  })

  it('an interrupt whose asker lost its right meanwhile is not made', async () => {
    const w = world()
    expect(await w.control.interrupt(HOME, SID, {}, 'follower.control', () => null)).toEqual({ ok: true, result: { interrupted: true } })
    expect(await w.control.interrupt(HOME, SID, {}, 'follower.control', () => ({ errorKind: 'leader_answers', error: 'back' }))).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
  })
})
