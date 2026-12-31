/**
 * A message the companion routes while it leads may start a session stopped on its host
 * (backup-gateway.ts routeSend, companion-own-server.ts startsStoppedSessions): any host whose process
 * manager says it can, with the switch on. Otherwise only a running session takes one, as before.
 */
import { describe, expect, it, vi } from 'vitest'
import { createBackupGateway, type BackupGatewayDeps } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'

const on = vi.hoisted(() => ({ experiment: true }))
vi.mock('../../src/core/replica-takeover.js', () => ({ leaderExperimentOn: async () => on.experiment }))
/** The sessions their own host runs and judges, as the primary last said (session-channel/host-judged-direct.ts). */
const judged = vi.hoisted(() => ({ sessions: [] as Array<{ id: string; host: string; judge: 'host' }> }))
vi.mock('../../src/core/session-channel/companion-listener.js', () => ({ claimedBy: async () => null }))
vi.mock('../../src/core/session-projection.js', () => ({ readSessionProjection: async () => ({ sessions: judged.sessions }) }))
import { startsStoppedSessions } from '../../src/core/leader/companion-own-server.js'

const CALLER = 'aaaaaaaa-1111-4111-8111-111111111111'
const LIVE = 'bbbbbbbb-0000-4000-8000-000000000001'
const OLD = 'bbbbbbbb-0000-4000-8000-000000000002'
const CURRENT = 'bbbbbbbb-0000-4000-8000-000000000003'

async function ask(args: Record<string, unknown>, o: { starts?: BackupGatewayDeps['startsStoppedOn']; answer?: Record<string, unknown>; payload?: Record<string, unknown>; capability?: string; answerInMs?: number } = {}) {
  const delivers: Array<Record<string, any>> = []
  const answers: Array<Record<string, any>> = []
  const gw = createBackupGateway({
    leader: { leadFor: () => ({ walnutId: 'w1', epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader,
    request: async (host, cmd, params, timeoutMs) => {
      if (cmd === 'gateway-result') { answers.push(params); return { ok: true } }
      delivers.push({ host, timeoutMs, ...(params.delivery as Record<string, unknown>) })
      return o.answer ?? { ok: true, result: { resumed: true } }
    },
    sessions: async () => [
      { id: LIVE, host: 'oldbox', task_id: 'mtasklive-0002', process_status: 'idle' },
      { id: OLD, host: 'devbox', task_id: 'mtaskstop-0003', process_status: 'stopped', last_active_at: '2026-12-20T11:00:00Z' },
      { id: CURRENT, host: 'oldbox', task_id: 'mtaskstop-0003', process_status: 'stopped', last_active_at: '2026-12-20T10:00:00Z' },
    ],
    findTask: async (ref) => (ref === 'mtaskstop-0003' ? { id: ref, title: 'Label the trays', sessionId: CURRENT } : ref === 'mtasklive-0002' ? { id: ref, title: 'Count the trays' } : null),
    executeOp: async () => ({ ok: true, result: {} }),
    ...(o.starts ? { startsStoppedOn: o.starts } : {}),
  })
  await gw.handle('devbox', { relayId: 1, capability: o.capability ?? 'tools.call', callerSid: CALLER, payload: o.payload ?? { name: 'task_send', args: { text: 'Go on', ...args } }, walnutId: 'w1', epoch: 2, ...(o.answerInMs ? { answerInMs: o.answerInMs } : {}) })
  return { delivers, answer: answers[0]! }
}
const yes = async () => true

describe('a message to a stopped session elsewhere', () => {
  it('goes to the host of the task\'s current session, named by its task, and may start it', async () => {
    const asked: string[] = []
    const r = await ask({ to: 'mtaskstop-0003' }, { starts: async (h) => { asked.push(h); return true } })
    expect(asked).toEqual(['oldbox'])
    expect(r.delivers).toEqual([expect.objectContaining({ host: 'oldbox', to: 'mtaskstop-0003', start: true })])
    expect(r.answer.result.outcome).toContain('was started again')
  })

  it('named by its session id: that very session', async () => {
    expect((await ask({ to: OLD }, { starts: yes })).delivers).toEqual([expect.objectContaining({ host: 'devbox', to: OLD, start: true })])
  })

  it('a host that cannot, or a companion with the switch off: held for the primary as before', async () => {
    for (const starts of [undefined, async () => false]) {
      const r = await ask({ to: 'mtaskstop-0003' }, starts ? { starts } : {})
      expect(r.delivers).toEqual([])
      expect(r.answer).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'no_running_session' } })
    }
  })

  it('its host did not start it (full): nothing was taken, so the sender\'s host keeps it', async () => {
    const r = await ask({ to: 'mtaskstop-0003' }, { starts: yes, answer: { ok: false, error: 'this machine runs its live session limit (2)', errorKind: 'needs_leader', detail: { why: 'not_started' } } })
    expect(r.answer).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'target_not_started' } })
  })

  it('a session this box shows running keeps its own id, with the word to start it if it stopped since', async () => {
    expect((await ask({ to: 'mtasklive-0002' }, { starts: yes })).delivers).toEqual([expect.objectContaining({ to: LIVE, start: true })])
    expect((await ask({ to: 'mtasklive-0002' })).delivers[0]).not.toHaveProperty('start')
  })

  it('a session its own host judges is never started behind it, named by its task or by its id', async () => {
    judged.sessions = [{ id: CURRENT, host: 'oldbox', judge: 'host' }]
    try {
      for (const to of ['mtaskstop-0003', CURRENT]) {
        const r = await ask({ to }, { starts: yes })
        expect(r.delivers).toEqual([])
        expect(r.answer).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'target_host_judged' } })
      }
    } finally { judged.sessions = [] }
  })

  it('a delivery that may start its session is waited for as long as its caller waits', async () => {
    expect((await ask({ to: 'mtaskstop-0003' }, { starts: yes, answerInMs: 40_000 })).delivers[0]!.timeoutMs).toBe(39_500)
    expect((await ask({ to: 'mtasklive-0002' }, { answerInMs: 40_000 })).delivers[0]!.timeoutMs).toBe(15_000)
  })

  it('a relayed answer may start its asker, a relayed notice may not', async () => {
    const payload = { toHost: 'oldbox', toSid: CURRENT, text: 'x', messageId: 'qm-1' }
    expect((await ask({}, { starts: yes, capability: 'leader.deliverText', payload: { ...payload, reply: true } })).delivers[0]).toMatchObject({ start: true, reply: true })
    expect((await ask({}, { starts: yes, capability: 'leader.deliverText', payload })).delivers[0]).not.toHaveProperty('start')
  })
})

it('which host may: by its capability alone, whichever it is, and never with the switch off', async () => {
  const linkHas = (host: string, cap: string) => host !== 'olderbox' && cap === 'leader-deliver-start-v1'
  on.experiment = true
  expect(await startsStoppedSessions('harbourbox', linkHas)).toBe(true)
  expect(await startsStoppedSessions('__cloudbox__', linkHas)).toBe(true)
  expect(await startsStoppedSessions('olderbox', linkHas)).toBe(false)
  on.experiment = false
  expect(await startsStoppedSessions('harbourbox', linkHas)).toBe(false)
})
