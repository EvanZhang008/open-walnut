/**
 * The cloud companion never takes a session's close of its own task from a host whose daemon holds
 * such closes for the Mac (src/core/leader/backup-gateway.ts ownCloseRefusal, the frame's
 * `holdsOwnCloses`). 2026-12-08: it took one and completed the task at once, on data with no ships
 * and no watches; nothing checked it when the Mac came back. Its refusal takes nothing (a
 * `hub_unreachable`), so the daemon offers it to its hold; it reaches here only when the host did not
 * hold it, so its words say the truth: not completed, nothing saved, close it again once the Walnut
 * server answers (round 1 review: it said "held by its host" for a call no journal held).
 *
 *   refused   task_complete / task_update to COMPLETE / a bulk call that holds a row of it, of the
 *             caller's own task (by the daemon's caller taskId, or this box's session copy), under
 *             any name the op executor reads (ops/close-call.ts: `task_id`, `Phase`, a unique start)
 *   taken     a close of another task (a lead's of its worker, with force and a reason too), any
 *             other write, and every close from a daemon that does not say it holds them (an older
 *             daemon, or a Mac that does not take held closes): as before
 */
import { describe, expect, it } from 'vitest'
import { createBackupGateway, LEADER_OPS, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import { CLOSE_OPS } from '../../src/ops/close-call.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'

const W = 'wprimary0001'
const CALLER = 'aaaaaaaa-1111-4111-8111-111111111111'
const OWN = 'mtaskaaa-0001'
const WORKER = 'mtaskbbb-0002'

function harness() {
  const leader = { leadFor: () => ({ walnutId: W, epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader
  const sent: Array<{ cmd: string; params: Record<string, any> }> = []
  const ran: Array<{ name: string; args: Record<string, unknown> }> = []
  const deps: BackupGatewayDeps = {
    leader,
    request: async (_host, cmd, params) => { sent.push({ cmd, params }); return { ok: true } },
    sessions: async () => [{ id: CALLER, host: 'devbox', task_id: OWN, title: 'Me', process_status: 'running' }],
    findTask: async (ref) => {
      const hits = [{ id: OWN, title: 'Me' }, { id: WORKER, title: 'Worker' }].filter((t) => t.id === ref || t.id.startsWith(ref))
      return hits.length === 1 ? hits[0]! : hits.length > 1 ? { ambiguous: hits.length } : null
    },
    executeOp: async (name, args) => { ran.push({ name, args }); return { ok: true, result: { name } } },
  }
  const gw = createBackupGateway(deps)
  const frame = (payload: Record<string, unknown>, extra: Partial<GatewayRequestFrame> = {}): GatewayRequestFrame => ({
    relayId: 9, capability: 'tools.call', callerSid: CALLER, payload, walnutId: W, epoch: 2,
    caller: { taskId: OWN, title: 'Me', host: 'devbox' }, holdsOwnCloses: true, ...extra,
  })
  const answer = () => sent.filter((s) => s.cmd === 'gateway-result').at(-1)!.params
  return { gw, frame, answer, ran }
}

const OWN_CLOSES: Array<[string, Record<string, unknown>]> = [
  ['task_complete', { id: OWN, result: 'Shipped the page', evidence: ['docs/page.md'] }],
  ['task_complete', { id: OWN.slice(0, 8) }],
  ['task_update', { id: OWN, phase: 'COMPLETE' }],
  ['task_complete', { task_id: OWN, result: 'Shipped the page' }],
  ['task_complete', { taskId: OWN }],
  ['task_update', { task_id: OWN, Phase: 'COMPLETE' }],
  ['task_update_bulk', { Updates: [{ id: OWN, phase: 'COMPLETE' }] }],
  ['task_complete_bulk', { ids: [WORKER, OWN] }],
  ['task_update_bulk', { updates: [{ id: WORKER, title: 'x' }, { id: OWN, phase: 'COMPLETE' }] }],
]

describe('backup gateway: a session\'s close of its own task is left to its host', () => {
  it('each form of an own close from a daemon that holds them is refused, taking nothing, and never run here', async () => {
    for (const [name, args] of OWN_CLOSES) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ name, args }))
      expect(h.answer(), `${name} ${JSON.stringify(args)}`).toMatchObject({ relayId: 9, errorCode: 'hub_unreachable' })
      const words = String(h.answer().error)
      expect(words).toContain(`Not completed: ${name} closes this session's own task ${OWN}`)
      expect(words).toContain('nothing was saved')
      expect(words).toContain('Complete the task again once the Walnut server answers')
      // Never a hold it did not see, never "do not retry".
      expect(words).not.toMatch(/held by its host|is held|do not (?:retry|resend|complete it again)/i)
      expect(h.ran, name).toEqual([])
    }
  })

  it('its own task read from this box\'s session copy when the daemon named none', async () => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ name: 'task_complete', args: { id: OWN } }, { caller: { title: 'Me', host: 'devbox' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(h.ran).toEqual([])
  })

  it('S8: a lead\'s close of its worker is taken, bare or with force and a reason; so is any other write of its own task', async () => {
    for (const [name, args] of [
      ['task_complete', { id: WORKER }],
      ['task_complete', { id: WORKER, force: true, reason: 'the user asked to close the worker now' }],
      ['task_update', { id: WORKER, phase: 'COMPLETE' }],
      ['task_update', { id: OWN, title: 'Renamed' }],
      ['task_update', { task_id: WORKER, Phase: 'COMPLETE' }],
      ['task_update_bulk', { updates: [{ id: OWN, title: 'x' }, { id: WORKER, phase: 'COMPLETE' }] }],
    ] as Array<[string, Record<string, unknown>]>) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ name, args }))
      expect(h.answer(), `${name} ${JSON.stringify(args)}`).toMatchObject({ result: { name, viaLeader: true } })
      expect(h.ran.map((r) => r.name)).toEqual([name])
    }
  })

  it('S10: an older daemon (or one whose Mac takes no held close) says nothing, and its own close is taken as before', async () => {
    for (const [name, args] of OWN_CLOSES) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ name, args }, { holdsOwnCloses: undefined }))
      expect(h.answer(), name).toMatchObject({ result: { name, viaLeader: true } })
      expect(h.ran.map((r) => r.name)).toEqual([name])
    }
  })

  it('every close op the companion runs is read by the shared rule (ops/close-call.ts)', () => {
    const closeOps = LEADER_OPS.filter((op) => op === 'task_complete' || op === 'task_update' || op.endsWith('_bulk') && op.startsWith('task_') && op !== 'task_get_bulk')
    expect(closeOps.filter((op) => !(CLOSE_OPS as readonly string[]).includes(op))).toEqual([])
  })

  it('a call the executor refuses for a key (task_update `status`) is no close here: it is run, and the executor refuses it', async () => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ name: 'task_update', args: { id: OWN, status: 'done' } }))
    expect(h.ran.map((r) => r.name)).toEqual(['task_update'])
  })
})
