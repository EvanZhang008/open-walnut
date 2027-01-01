/**
 * What the companion's gateway tells its own machine's process manager of a call it could not finish
 * (src/core/leader/backup-gateway.ts, companion-own-server.ts). `hub_unreachable` means "nothing was
 * taken": the process manager holds the call or sends it again, a message under a new id. So it is
 * said only where nothing went out.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('backup-gateway-own-machine'))

import { createBackupGateway, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { runOnce } from '../../src/ops/op-calls.js'
import { newCallId } from '../../src/lib/op-call-id.js'

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
type Refusal = { code: string; message: string; status?: number; notSent?: true }

/** One call from the companion's own machine whose op ends in `refusal`, after `writes` writes were sent. */
async function refused(refusal: Refusal, call: { name?: string; args?: Record<string, unknown>; writes?: number; noCallId?: true; ownServer?: boolean } = {}): Promise<Record<string, any>> {
  const name = call.name ?? 'api'
  const args = call.args ?? { method: 'POST', path: '/api/v1/sessions/s-1/messages', body: { text: 'Sow the seeds' } }
  const callId = newCallId()
  const sent: Array<Record<string, any>> = []
  const answer = { ok: false as const, status: 503, ...refusal }
  const deps: BackupGatewayDeps = {
    leader: { leadFor: () => ({ walnutId: 'wprimary0001', epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader,
    request: async (_host, cmd, params) => { if (cmd === 'gateway-result') sent.push(params); return { ok: true } },
    sessions: async () => [],
    findTask: async (id) => ({ id, title: 'Garden' }),
    ownServerOf: async () => call.ownServer !== false,
    // As the executor keeps a call that named its id: the writes it sent are on its record.
    executeOp: async (op, given, ctx) => (ctx.callId
      ? runOnce(ctx.callId, op, given, ctx.callerSid, async () => ({ ...answer, retry: true }), Date.now, () => Array.from({ length: call.writes ?? 1 }, (_, i) => `${ctx.callId}-${i}`))
      : answer),
  }
  await createBackupGateway(deps).handle('__cloudbox__', {
    relayId: 1, capability: 'tools.call', callerSid: SID, payload: { name, args, ...(call.noCallId ? {} : { callId }) }, walnutId: 'wprimary0001', epoch: 2,
  } as GatewayRequestFrame)
  return sent.at(-1)!
}

describe('a call of the companion\'s own machine that its route refused', () => {
  it('a write whose link failed may have gone out: never "nothing taken", with words that say not to run it again', async () => {
    const r = await refused({ code: 'bridge_offline', message: 'Walnut API error (503): The other machine did not answer in time.' })
    expect(r).toMatchObject({ errorCode: 'internal', error: expect.stringMatching(/may have run.*Do NOT run it again.*The other machine did not answer in time/s) })
    expect(r.api).toBeUndefined()
    // The route's own word that nothing left: held here, or waits, as any call nobody took.
    expect(await refused({ code: 'bridge_offline', message: 'No live bridge.', notSent: true })).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'own_machine' } })
  })

  it.each(['needs_leader', 'not_supported_cloud', 'leader_only'])('a first write refused with %s took nothing; one after another write, or under no call id, may have run', async (code) => {
    const refusal = { code, message: 'Your Mac does this.' }
    expect(await refused(refusal)).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'own_machine' } })
    expect(await refused(refusal, { writes: 2 })).toMatchObject({ errorCode: 'internal', error: expect.stringContaining('Do NOT run it again') })
    expect(await refused(refusal, { noCallId: true })).toMatchObject({ errorCode: 'internal', error: expect.stringContaining('Do NOT run it again') })
  })

  it('a read did nothing, whatever refused it, and is told so for good', async () => {
    for (const code of ['bridge_offline', 'needs_leader']) {
      expect(await refused({ code, message: 'x' }, { args: { method: 'GET', path: '/api/v1/sessions/s-1' } })).toMatchObject({ errorCode: 'needs_leader', detail: { final: true } })
    }
  })

  it('a stop of a session is given to its route, for this machine alone; one the route leaves to the primary stopped nothing', async () => {
    const stop = { name: 'task_stop', args: { id: 'mgarden1' } }
    expect(await refused({ code: 'conflict', message: 'That session owns scheduled jobs', status: 409 }, stop)).toMatchObject({ errorCode: 'internal', api: { status: 409, code: 'conflict' } })
    expect(await refused({ code: 'needs_leader', message: 'x' }, stop)).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'own_machine' } })
    expect(await refused({ code: 'conflict', message: 'x', status: 409 }, { ...stop, ownServer: false })).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'op' } })
  })

  it('any other refusal is the route\'s own answer', async () => {
    expect(await refused({ code: 'not_found', message: 'No such session', status: 404 })).toMatchObject({ errorCode: 'internal', api: { status: 404, code: 'not_found' } })
  })

  it('an op taken from every host answers as for every host', async () => {
    for (const refusal of [{ code: 'bridge_offline', message: 'x' }, { code: 'needs_leader', message: 'x' }]) {
      const op = { name: 'note_write', args: { path: 'garden/new.md', content: '# New' } }
      expect(await refused(refusal, op)).toEqual(await refused(refusal, { ...op, ownServer: false }))
    }
  })
})
