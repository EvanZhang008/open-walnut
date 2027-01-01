/**
 * A session's task_watch or brief_write from a host the cloud companion leads, at the companion's
 * gateway (src/core/leader/backup-gateway.ts, src/core/leader/companion-field-calls.ts): run on its
 * copy only while the Mac said it merges the field; the task the call falls back on is the caller's
 * own, named from what the host said; a session whose task it cannot tell, or a call naming a task
 * kept off the hosts, takes nothing (`hub_unreachable`, which the host holds for the Mac).
 */
import { describe, expect, it } from 'vitest'
import { createBackupGateway, gatewayTakes, LEADER_OPS, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { COMPANION_FIELD_OPS } from '../../src/core/offline-merge/companion-task-fields.js'
import { hostPrivacyOf, privacyOnHost } from '../../src/core/replication/host-private.js'

const W = 'wprimary0001'
const CALLER = 'aaaaaaaa-1111-4111-8111-111111111111'
const OWN = 'mtaskaaa-0001'
const WORKER = 'mtaskbbb-0002'
const KEPT = 'mtaskkpt-0009'

function harness(over: Partial<BackupGatewayDeps> = {}) {
  const leader = { leadFor: () => ({ walnutId: W, epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader
  const sent: Array<{ cmd: string; params: Record<string, any> }> = []
  const ran: Array<{ name: string; args: Record<string, unknown> }> = []
  const gw = createBackupGateway({
    leader,
    request: async (_host, cmd, params) => { sent.push({ cmd, params }); return { ok: true } },
    sessions: async () => [{ id: CALLER, host: 'devbox', task_id: OWN, title: 'Lead', process_status: 'running' }],
    findTask: async (ref) => {
      const tasks = [{ id: OWN, title: 'Lead' }, { id: WORKER, title: 'Fix the build' }, { id: KEPT, title: 'Private' }]
      const hits = tasks.filter((t) => t.id === ref || t.id.startsWith(ref))
      return hits.length === 1 ? hits[0]! : hits.length > 1 ? { ambiguous: hits.length } : null
    },
    executeOp: async (name, args) => { ran.push({ name, args }); return { ok: true, result: { name } } },
    macMergesFields: async () => true,
    keptFromHosts: async (ids) => ids.includes(KEPT),
    ...over,
  })
  const frame = (name: string, args: Record<string, unknown>, extra: Partial<GatewayRequestFrame> = {}): GatewayRequestFrame => ({
    relayId: 7, capability: 'tools.call', callerSid: CALLER, payload: { name, args }, walnutId: W, epoch: 2,
    caller: { taskId: OWN, title: 'Lead', host: 'devbox' }, ...extra,
  })
  const answer = async (f: GatewayRequestFrame) => { await gw.handle('devbox', f); return sent.filter((s) => s.cmd === 'gateway-result').at(-1)!.params }
  return { answer, frame, ran }
}

describe('the companion takes a session\'s watch and Brief writes while it leads the host', () => {
  it('both ops are taken by the gateway and listed in what it answers', () => {
    for (const op of Object.keys(COMPANION_FIELD_OPS)) {
      expect(gatewayTakes(op), op).toBe(true)
      expect(LEADER_OPS as readonly string[], op).toContain(op)
    }
  })

  it('a watch with no watcher named watches for the caller\'s own task, as the Mac\'s route reads the caller', async () => {
    const h = harness()
    const out = await h.answer(h.frame('task_watch', { id: WORKER, every: '3h' }))
    expect(out.result).toMatchObject({ name: 'task_watch', viaLeader: true })
    expect(h.ran).toEqual([{ name: 'task_watch', args: { id: WORKER, every: '3h', for: OWN } }])
  })

  it('a Brief with no task named is the caller\'s own; one naming a task keeps it', async () => {
    const h = harness()
    await h.answer(h.frame('brief_write', { content: 'x' }))
    await h.answer(h.frame('brief_write', { content: 'y', task: WORKER }))
    expect(h.ran.map((r) => r.args)).toEqual([{ content: 'x', task: OWN }, { content: 'y', task: WORKER }])
  })

  it('the caller\'s own task is read from the sessions copy when the host named none', async () => {
    const h = harness()
    await h.answer(h.frame('task_watch', { id: WORKER, every: '1h' }, { caller: { title: 'Lead', host: 'devbox' } }))
    expect(h.ran[0]!.args.for).toBe(OWN)
  })

  it('an ended watch names no watcher; a caller outside any session falls back on the route\'s own rule', async () => {
    const h = harness()
    await h.answer(h.frame('task_watch', { id: WORKER, off: true }))
    await h.answer(h.frame('task_watch', { id: WORKER, every: '1d' }, { callerSid: 'external', caller: {} }))
    expect(h.ran.map((r) => r.args)).toEqual([{ id: WORKER, off: true }, { id: WORKER, every: '1d' }])
  })

  it('an older Mac (no word that it merges the field), or a box with no such reading, takes nothing: the host holds the call', async () => {
    for (const over of [{ macMergesFields: async () => false }, { macMergesFields: undefined }] as Array<Partial<BackupGatewayDeps>>) {
      for (const name of ['task_watch', 'brief_write']) {
        const h = harness(over)
        const out = await h.answer(h.frame(name, name === 'task_watch' ? { id: WORKER, every: '1h' } : { content: 'x' }))
        expect(out, name).toMatchObject({ errorCode: 'hub_unreachable' })
        expect(String(out.error)).toContain(`"${name}" needs the Walnut server`)
        expect(h.ran, name).toEqual([])
      }
    }
  })

  it('a session whose own task this box cannot tell takes nothing, never a guess at its watcher', async () => {
    const h = harness({ sessions: async () => [] })
    const out = await h.answer(h.frame('task_watch', { id: WORKER, every: '1h' }, { caller: { title: 'Lead', host: 'devbox' } }))
    expect(out).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(String(out.error)).toContain('whose own task this box cannot tell')
    expect(h.ran).toEqual([])
  })

  it('by the real rule: a held task is taken from the shared host it runs on, and from no other shared one', async () => {
    const hold = { target: 'acme', state: 'chosen', at: '2026-11-21T00:00:00.000Z' }
    const p = hostPrivacyOf([{ id: KEPT, sync_hold: hold }] as never, [{ claudeSessionId: 's-kept', taskId: KEPT, host: 'devbox' }] as never)
    const asked: string[] = []
    for (const [runsOn, taken] of [['devbox', true], ['otherbox', false]] as const) {
      const h = harness({ keptFromHosts: async (ids, host) => { asked.push(host); const here = await privacyOnHost(p, [host === 'devbox' ? runsOn : host]); return ids.some((id) => here.tasks.has(id)) } })
      await h.answer(h.frame('brief_write', { content: 'x' }, { caller: { taskId: KEPT, title: 'Private', host: 'devbox' } }))
      await h.answer(h.frame('task_watch', { id: KEPT, every: '1h' }))
      expect(h.ran.map((r) => r.name), runsOn).toEqual(taken ? ['brief_write', 'task_watch'] : [])
    }
    expect(new Set(asked), 'asked for the host that called').toEqual(new Set(['devbox']))
  })

  it('a call naming a task kept off the hosts takes nothing, by its whole id, a prefix, or as the caller\'s own', async () => {
    const calls: Array<[string, Record<string, unknown>, Partial<GatewayRequestFrame>]> = [
      ['task_watch', { id: KEPT, every: '1h' }, {}],
      ['task_watch', { id: WORKER, every: '1h', for: 'mtaskkpt' }, {}],
      ['brief_write', { content: 'x', task: KEPT }, {}],
      ['brief_write', { content: 'x' }, { caller: { taskId: KEPT, title: 'Private', host: 'devbox' } }],
    ]
    for (const [name, args, extra] of calls) {
      const h = harness()
      const out = await h.answer(h.frame(name, args, extra))
      expect(out, JSON.stringify(args)).toMatchObject({ errorCode: 'hub_unreachable' })
      expect(h.ran).toEqual([])
    }
    // With no way to tell what is kept, nothing is taken either.
    const blind = harness({ keptFromHosts: undefined })
    expect(await blind.answer(blind.frame('task_watch', { id: WORKER, every: '1h' }))).toMatchObject({ errorCode: 'hub_unreachable' })
  })
})
