/**
 * What the cloud companion answers for a host while it leads
 * (src/core/leader/backup-gateway.ts): the edges of one frame. The full story
 * across two hosts is tests/core/leader-cluster-sim.test.ts.
 */
import { describe, it, expect, vi } from 'vitest'

const given = vi.hoisted(() => [] as string[][])
vi.mock('../../src/core/leader/start-given.js', async (orig) => ({ ...(await orig<object>()), giveStart: async (host: string, taskId: string) => { given.push([host, taskId]); return { given: true } } }))

import { createBackupGateway, bridgeAliasOf, LEADER_OPS, SEND_FIELDS_FOR_PRIMARY, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { assertFrameFits, DAEMON_FRAME_MAX_BYTES } from '../../src/providers/daemon-frame-cap.js'

const W = 'wprimary0001'
const CALLER = 'aaaaaaaa-1111-4111-8111-111111111111'

function harness(over: Partial<BackupGatewayDeps> = {}, leads: Record<string, number> = { devbox: 2, oldbox: 2 }) {
  const lost: string[] = []
  const leader = {
    leadFor: (h: string) => (leads[h] ? { walnutId: W, epoch: leads[h] } : null),
    lostHost: (h: string) => { lost.push(h); delete leads[h] },
  } as unknown as BackupLeader
  const sent: Array<{ host: string; cmd: string; params: Record<string, any> }> = []
  const delivers: Array<Record<string, any>> = []
  let deliverAnswer: Record<string, unknown> = { ok: true, result: { requestId: 'rq-0123456789ab', targetSessionId: 'x' } }
  const gw = createBackupGateway({
    leader,
    request: async (host, cmd, params) => {
      sent.push({ host, cmd, params })
      if (cmd === 'leader.deliver') { delivers.push({ host, ...params }); return deliverAnswer }
      return { ok: true }
    },
    sessions: async () => [
      { id: 'bbbbbbbb-0000-4000-8000-000000000001', host: 'oldbox', task_id: 'mtaskbbb-0002', title: 'Older', process_status: 'idle', last_active_at: '2026-10-05T08:00:00Z' },
      { id: 'bbbbbbbb-0000-4000-8000-000000000002', host: 'oldbox', task_id: 'mtaskbbb-0002', title: 'Newer', process_status: 'idle', last_active_at: '2026-10-05T11:00:00Z' },
      { id: 'bbbbbbbb-0000-4000-8000-000000000003', host: 'oldbox', task_id: 'mtaskbbb-0002', title: 'Newest but stopped', process_status: 'stopped', last_active_at: '2026-10-05T11:30:00Z' },
      { id: CALLER, host: 'devbox', task_id: 'mtaskaaa-0001', title: 'Me', process_status: 'running' },
      { id: 'cccccccc-0000-4000-8000-000000000001', host: 'local', task_id: 'mtaskmac-0003', title: 'On the Mac', process_status: 'idle' },
    ],
    findTask: async (ref) => {
      const tasks = [{ id: 'mtaskaaa-0001', title: 'Me' }, { id: 'mtaskbbb-0002', title: 'Fix the build' }, { id: 'mtaskmac-0003', title: 'Mac work' }, { id: 'mtaskdup-0004', title: 'Dup 1' }, { id: 'mtaskdup-0005', title: 'Dup 2' }]
      const hits = tasks.filter((t) => t.id === ref || t.id.startsWith(ref))
      return hits.length === 1 ? hits[0] : hits.length > 1 ? { ambiguous: hits.length } : null
    },
    executeOp: async (name, args) => ({ ok: true, result: { name, args } }),
    ...over,
  })
  const frame = (payload: Record<string, unknown>, extra: Partial<GatewayRequestFrame> = {}): GatewayRequestFrame => ({
    relayId: 7, capability: 'tools.call', callerSid: CALLER, payload, walnutId: W, epoch: 2,
    caller: { taskId: 'mtaskaaa-0001', title: 'Me', host: 'devbox' }, ...extra,
  })
  const answer = () => sent.filter((s) => s.cmd === 'gateway-result').at(-1)?.params
  return { gw, sent, delivers, lost, frame, answer, setDeliverAnswer: (a: Record<string, unknown>) => { deliverAnswer = a } }
}

describe('backup gateway', () => {
  it('an answer over the daemon frame cap goes back as an error naming its size, never whole', async () => {
    const written: Array<Record<string, any>> = []
    const h = harness({
      // As bridge-registry's dispatch: a frame over the cap is refused before it is written.
      request: async (_host, cmd, params) => {
        assertFrameFits(JSON.stringify({ id: 1, cmd, ...params }), `the ${cmd} command`, 'devbox')
        written.push(params)
        return { ok: true }
      },
      executeOp: async () => ({ ok: true, result: { body: 'x'.repeat(DAEMON_FRAME_MAX_BYTES) } }),
    })
    await h.gw.handle('devbox', h.frame({ name: LEADER_OPS[0], args: {} }))
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ relayId: 7, errorCode: 'bad_request', detail: { tooLarge: true } })
    expect(written[0]!.error).toMatch(/^The answer is 16\.0 MB/)
  })

  it('a start of a task it made itself while it leads is refused with the task named and when it can start; every other start takes nothing here', async () => {
    // 2026-12-02: a task this box made while it led answered "no such task" to a start from its host.
    const asked: string[] = []
    const h = harness({
      executeOp: async (name) => { asked.push(name); return { ok: true, result: {} } },
      madeWhileAway: async (id) => id === 'mtaskbbb-0002',
    })
    await h.gw.handle('devbox', h.frame({ name: 'task_start', args: { id: 'mtaskbbb' } }))
    const held = h.answer()!
    expect(held).toMatchObject({ relayId: 7, errorCode: 'internal', api: { status: 503, code: 'start_waits_for_mac' }, detail: { taskId: 'mtaskbbb-0002', execution: { state: 'not_started' } } })
    expect(held.error).toContain('Task "Fix the build" (mtaskbbb-0002) exists but did not start')
    expect(held.error).toContain(`task_start '{"id":"mtaskbbb-0002"}'`)
    // A task a host holds and refused for a reason of its own (its fields, its project's host), an id
    // nobody here made, an ambiguous one: this box takes nothing, so the host's own refusal stands
    // (follower-gateway-core.ts notTaken), an older daemon's too.
    for (const id of ['mtaskaaa-0001', 'mnothere-0009', 'mtaskdup']) {
      await h.gw.handle('devbox', h.frame({ name: 'task_start', args: { id } }))
      expect(h.answer(), id).toMatchObject({ errorCode: 'hub_unreachable' })
    }
    // With no record of what it made (an older wiring), no start is this box's.
    const old = harness()
    await old.gw.handle('devbox', old.frame({ name: 'task_start', args: { id: 'mtaskbbb' } }))
    expect(old.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    // Nothing ran on the replica for any of them.
    expect(asked).toEqual([])
  })

  it('a session\'s start of a task it made, kept for the Mac: answered as accepted, never to start again (2026-12-03)', async () => {
    const kept: Array<Record<string, unknown>> = []
    const h = harness({
      madeWhileAway: async (id) => id === 'mtaskbbb-0002',
      keepStart: async (input) => { kept.push(input); return true },
    })
    await h.gw.handle('devbox', h.frame({ name: 'task_start', args: { id: 'mtaskbbb', message: 'go on', host: 'oldbox' }, callId: 'oc-0123456789abcdef' }))
    const a = h.answer()!
    expect(a.error).toBeUndefined()
    expect(a.result).toMatchObject({ taskId: 'mtaskbbb-0002', kept_for_mac: true, execution: { state: 'not_started', kept_for_mac: true }, viaLeader: true })
    expect(a.result.outcome).toMatch(/^Task mtaskbbb-0002 did not start yet: your Mac is away.*Your Mac starts it when it is back/)
    expect(a.result.next).toContain('Do not start it again')
    expect(a.result.next).not.toContain('task_start')
    // With the asking host and whether its daemon proved the session (the Mac starts it under the same ceiling).
    expect(kept).toEqual([{ taskId: 'mtaskbbb-0002', args: { id: 'mtaskbbb', message: 'go on', host: 'oldbox' }, callerSid: CALLER, callerHost: 'devbox', unproven: false, callId: 'oc-0123456789abcdef' }])
    await h.gw.handle('devbox', h.frame({ name: 'task_start', args: { id: 'mtaskbbb' }, callerUnproven: true }))
    expect(kept[1]).toMatchObject({ taskId: 'mtaskbbb-0002', callerHost: 'devbox', unproven: true })
    // Not kept (a Mac that takes no kept starts): refused with when it can start, as before.
    const old = harness({ madeWhileAway: async () => true, keepStart: async () => false })
    await old.gw.handle('devbox', old.frame({ name: 'task_start', args: { id: 'mtaskbbb' } }))
    expect(old.answer()).toMatchObject({ errorCode: 'internal', api: { status: 503, code: 'start_waits_for_mac' } })
    // A call no session made is never kept.
    const outside: unknown[] = []
    const ext = harness({ madeWhileAway: async () => true, keepStart: async (i) => { outside.push(i); return true } })
    await ext.gw.handle('devbox', ext.frame({ name: 'task_start', args: { id: 'mtaskbbb' } }, { callerSid: 'external' }))
    expect(outside).toEqual([])
  })

  it('routes a send to the newest live session of the task, naming the sender and its host', async () => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'status?', expect_reply: true, reply_timeout: 600 } }))
    expect(h.delivers).toHaveLength(1)
    expect(h.delivers[0]).toMatchObject({
      host: 'oldbox', walnutId: W, epoch: 2,
      delivery: { kind: 'peer', to: 'bbbbbbbb-0000-4000-8000-000000000002', text: 'status?', expect_reply: true, reply_timeout: 600, from: { sid: CALLER, taskId: 'mtaskaaa-0001', title: 'Me', host: 'devbox' } },
    })
    expect(h.answer()).toMatchObject({ relayId: 7, result: { viaLeader: true, requestId: 'rq-0123456789ab' } })
    expect(h.answer()!.result.outcome).toContain('"Fix the build" on oldbox')
  })

  it('a send from outside any session (a terminal) asks no reply, as on the server', async () => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'from a terminal' } }, { callerSid: 'external', caller: { title: '', host: 'devbox' } }))
    expect(h.delivers[0]).toMatchObject({ delivery: { kind: 'peer', text: 'from a terminal', expect_reply: false, from: { sid: 'external' } } })
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'answer me', expect_reply: true } }, { callerSid: 'external' }))
    expect(h.delivers).toHaveLength(1)
    expect(h.answer()).toMatchObject({ relayId: 7, errorCode: 'bad_request' })
    expect(JSON.stringify(h.answer())).toContain('expect_reply needs a session caller')
  })

  it('carries a force and its reason to the target host, which decides on a COMPLETE task', async () => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'again', force: true, reason: 'its fix regressed' } }))
    expect(h.delivers[0].delivery).toMatchObject({ kind: 'peer', text: 'again', force: true, reason: 'its fix regressed' })
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'plain' } }))
    expect(h.delivers[1].delivery).not.toHaveProperty('force')
    expect(h.delivers[1].delivery).not.toHaveProperty('reason')
  })

  it('a task\'s current session gets the message over a newer one, as on the server, unless it is stopped', async () => {
    const withSlot = (sessionId: string) => harness({
      findTask: async (ref) => (ref === 'mtaskbbb-0002' ? { id: 'mtaskbbb-0002', title: 'Fix the build', sessionId } : null),
    })
    const h = withSlot('bbbbbbbb-0000-4000-8000-000000000001')
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'status?' } }))
    expect(h.delivers[0].delivery.to).toBe('bbbbbbbb-0000-4000-8000-000000000001')
    // A current session that is stopped: the newest live one.
    const stopped = withSlot('bbbbbbbb-0000-4000-8000-000000000003')
    await stopped.gw.handle('devbox', stopped.frame({ name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'status?' } }))
    expect(stopped.delivers[0].delivery.to).toBe('bbbbbbbb-0000-4000-8000-000000000002')
  })

  it('answers every refusal back to the host with gateway-result, never silence', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ name: 'task_send', args: { to: 'mtaskdup', text: 'x' } }, 'ambiguous_peer'],
      [{ name: 'task_send', args: { to: 'mnothing-0000', text: 'x' } }, 'unknown_peer'],
      [{ name: 'task_send', args: { to: 'mtaskaaa-0001', text: 'x' } }, 'self_send'],
      [{ name: 'task_send', args: { text: 'x' } }, 'bad_request'],
      [{ name: 'task_send', args: { to: 'mtaskbbb-0002', text: '  ' } }, 'bad_request'],
      [{ name: 'task_send', args: { in_reply_to: 'rq-0123456789ab', text: 'x' } }, 'hub_unreachable'],
      [{ name: 'session_start', args: {} }, 'hub_unreachable'],
      [{ name: 'task_get', argsFile: '/tmp/x' }, 'hub_unreachable'],
    ]
    for (const [payload, code] of cases) {
      const h = harness()
      await h.gw.handle('devbox', h.frame(payload))
      expect(h.answer(), JSON.stringify(payload)).toMatchObject({ relayId: 7, errorCode: code })
      expect(h.delivers).toHaveLength(0)
    }
  })

  it('a task whose sessions are all stopped, or that runs on the Mac, needs the Mac', async () => {
    const h = harness({
      sessions: async () => [{ id: 'bbbbbbbb-0000-4000-8000-000000000003', host: 'oldbox', task_id: 'mtaskbbb-0002', process_status: 'stopped' }],
    })
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'x' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    const mac = harness()
    await mac.gw.handle('devbox', mac.frame({ name: 'task_send', args: { to: 'mtaskmac-0003', text: 'x' } }))
    expect(mac.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(mac.answer()!.error).toContain('Walnut server')
  })

  it('refuses a frame from a host it does not lead, or at another epoch or Walnut', async () => {
    for (const extra of [{ epoch: 1 }, { epoch: 3 }, { walnutId: 'wsomeoneelse' }]) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ name: 'task_get', args: { id: 'x' } }, extra))
      expect(h.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    }
    const notLed = harness({}, { oldbox: 2 })
    await notLed.gw.handle('devbox', notLed.frame({ name: 'task_get', args: { id: 'x' } }))
    expect(notLed.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
  })

  it('a target host that answers stale or not-leader is let go, and the sender hears the server is needed', async () => {
    for (const kind of ['stale_epoch', 'not_leader']) {
      const h = harness()
      h.setDeliverAnswer({ ok: false, error: 'not the leader', errorKind: kind })
      await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'x' } }))
      expect(h.lost).toEqual(['oldbox'])
      expect(h.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    }
    // Any other refusal is the target host's own answer, passed through.
    const h = harness()
    h.setDeliverAnswer({ ok: false, error: 'parent is complete', errorKind: 'target_complete', detail: { taskId: 'p' } })
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'x' } }))
    expect(h.lost).toEqual([])
    expect(h.answer()).toMatchObject({ errorCode: 'target_complete', error: 'parent is complete', detail: { taskId: 'p' } })
  })

  it('leader.deliverText goes to the asker\'s host as text', async () => {
    const h = harness()
    await h.gw.handle('oldbox', h.frame({ toHost: 'devbox', toSid: CALLER, text: 'the answer', messageId: 'qm-1', requestId: 'rq-1', reply: true, fromSessionId: 'b' }, { capability: 'leader.deliverText' }))
    expect(h.delivers[0]).toMatchObject({ host: 'devbox', delivery: { kind: 'text', toSid: CALLER, text: 'the answer', messageId: 'qm-1', requestId: 'rq-1', reply: true, fromSessionId: 'b' } })
    const bad = harness()
    await bad.gw.handle('oldbox', bad.frame({ toSid: CALLER, text: 'x' }, { capability: 'leader.deliverText' }))
    expect(bad.answer()).toMatchObject({ errorCode: 'bad_request' })
  })

  it('runs the replica ops (and only those) with the caller and its host', async () => {
    const calls: Array<[string, Record<string, unknown>, { callerSid: string; callerHost: string }]> = []
    const h = harness({ executeOp: async (name, args, ctx) => { calls.push([name, args, ctx]); return name === 'task_complete' ? { ok: false, message: 'refused: no such task' } : { ok: true, result: [1, 2] } } })
    await h.gw.handle('devbox', h.frame({ name: 'note_read', args: { path: 'x.md' } }))
    // A session's call is held to its client's surface (ops/answer.ts); naming none, to the CLI's smaller cap.
    expect(calls).toEqual([['note_read', { path: 'x.md' }, { callerSid: CALLER, callerHost: 'devbox', forAgent: 'cli', callerName: 'cli' }]])
    expect(h.answer()).toMatchObject({ result: { value: [1, 2], viaLeader: true } })
    await h.gw.handle('devbox', h.frame({ name: 'task_complete', args: { id: 'x' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'internal', error: 'refused: no such task' })
    expect(LEADER_OPS).not.toContain('session_start')
  })

  it('answers host_list and host_get on its replica, its own view of the fleet; host_load and host_exec it does not take', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    const h = harness({ executeOp: async (name, args) => { calls.push([name, args]); return { ok: true, result: { hosts: [{ host: 'devbox', seenBy: 'companion' }] } } } })
    await h.gw.handle('devbox', h.frame({ name: 'host_list', args: {} }))
    expect(h.answer()).toMatchObject({ result: { hosts: [{ host: 'devbox', seenBy: 'companion' }], viaLeader: true } })
    await h.gw.handle('devbox', h.frame({ name: 'host_get', args: { host: 'oldbox' } }))
    expect(calls).toEqual([['host_list', {}], ['host_get', { host: 'oldbox' }]])
    for (const name of ['host_load', 'host_exec']) {
      await h.gw.handle('devbox', h.frame({ name, args: {} }))
      expect(h.answer(), name).toMatchObject({ errorCode: 'hub_unreachable' })
      expect(String(h.answer()!.error), name).toContain('host_list, host_get')
    }
    expect(calls).toHaveLength(2)
  })

  it('a call its daemon could not prove runs unproven (task_create\'s start meets the same ceiling as through the Mac)', async () => {
    const calls: Array<Record<string, unknown>> = []
    const h = harness({ executeOp: async (_name, _args, ctx) => { calls.push(ctx as Record<string, unknown>); return { ok: true, result: {} } } })
    await h.gw.handle('devbox', h.frame({ name: 'task_create', args: { title: 'x' }, callerUnproven: true }))
    await h.gw.handle('devbox', h.frame({ name: 'task_create', args: { title: 'y' } }))
    expect(calls[0]).toMatchObject({ callerSid: CALLER, callerUnproven: true })
    expect(calls[1]!.callerUnproven).toBeUndefined()
  })

  it('a session\'s MCP server is held to the MCP surface, its CLI and an older client to the CLI\'s, a program and a call no session made to none', async () => {
    const seen: Array<unknown> = []
    const h = harness({ executeOp: async (_name, _args, ctx) => { seen.push((ctx as { forAgent?: unknown }).forAgent); return { ok: true, result: {} } } })
    await h.gw.handle('devbox', h.frame({ name: 'skill_read', args: { dirName: 'walnut' }, client: 'mcp' }))
    await h.gw.handle('devbox', h.frame({ name: 'skill_read', args: { dirName: 'walnut' }, client: 'cli' }))
    await h.gw.handle('devbox', h.frame({ name: 'skill_read', args: { dirName: 'walnut' } }))
    await h.gw.handle('devbox', h.frame({ name: 'skill_read', args: { dirName: 'walnut' } }, { callerSid: 'external' }))
    // A program (wn-cli's approve, pass, browser and wait loops) reads the answer whole, as on the Mac.
    await h.gw.handle('devbox', h.frame({ name: 'skill_read', args: { dirName: 'walnut' }, client: 'program' }))
    expect(seen).toEqual(['mcp', 'cli', 'cli', undefined, undefined])
  })

  it('an op the API refused says how it answered (api), unless the answer was lost: a check run reads it for machine faults', async () => {
    const h = harness({ executeOp: async (name) => name === 'note_read'
      ? { ok: false, message: 'Walnut API error (507): Data disk is critically full', status: 507, code: 'disk_full' }
      : { ok: false, message: 'no answer', lost: true, status: 504 } })
    await h.gw.handle('devbox', h.frame({ name: 'note_read', args: { path: 'x.md' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'internal', api: { status: 507, code: 'disk_full' } })
    await h.gw.handle('devbox', h.frame({ name: 'task_get', args: { id: 'x' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'hub_timeout' })
    expect(h.answer()!.api).toBeUndefined()
  })

  it('a frame without a relay id is dropped (nothing to answer), and a throwing dependency still answers', async () => {
    const h = harness({ sessions: async () => { throw new Error('projection unreadable') } })
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'x', text: 'y' } }, { relayId: undefined }))
    expect(h.sent).toHaveLength(0)
    await h.gw.handle('devbox', h.frame({ name: 'task_send', args: { to: 'mtaskbbb', text: 'y' } }))
    expect(h.answer()).toMatchObject({ errorCode: 'internal', error: 'projection unreadable' })
  })

  it('names the primary\'s own host by its bridge alias', () => {
    expect(bridgeAliasOf('local')).toBe('__local__')
    expect(bridgeAliasOf('')).toBe('__local__')
    expect(bridgeAliasOf('devbox')).toBe('devbox')
  })
})

describe('backup gateway: a message to another host', () => {
  const SEND = { name: 'task_send', args: { to: 'mtaskbbb-0002', text: 'status?' } }

  it('a message with a field the plain note would drop is refused whole, so the host holds it for the primary', async () => {
    const values: Record<(typeof SEND_FIELDS_FOR_PRIMARY)[number], unknown> = {
      answers_ask: true, ask_id: 'ask-k3x9p2', withdraw_ask: true, hands_on: 'rq-0123456789ab', result: 'done', evidence: ['a log'], not_done: ['b'], score: { function: 9 }, thread: 'th-1', user_words: 'his words',
      wake: false,
    }
    for (const field of SEND_FIELDS_FOR_PRIMARY) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ ...SEND, args: { ...SEND.args, [field]: values[field] } }))
      expect(h.answer(), field).toMatchObject({ errorCode: 'hub_unreachable' })
      expect(String(h.answer()!.error), field).toContain(field)
      expect(h.delivers, field).toHaveLength(0)
    }
  })

  it('a field whose value changes nothing is delivered as a plain note, never refused for the primary', async () => {
    // 2026-12 review: answers_ask:false, withdraw_ask:false, thread:null, score:null made the companion
    // refuse a plain peer message, held for the Mac for no reason.
    const nothing: Array<Record<string, unknown>> = [
      { answers_ask: false }, { withdraw_ask: false }, { thread: null }, { score: null }, { result: '  ' }, { evidence: [] }, { not_done: [''] },
      { user_words: '' }, { hands_on: null }, { score: {} }, { wake: true }, { wake: false, force: true, reason: 'it must start now' },
    ]
    for (const extra of nothing) {
      const h = harness()
      await h.gw.handle('devbox', h.frame({ ...SEND, args: { ...SEND.args, ...extra } }))
      expect(h.answer(), JSON.stringify(extra)).toMatchObject({ result: { viaLeader: true } })
      expect(h.delivers, JSON.stringify(extra)).toHaveLength(1)
    }
  })

  it('a quiet note (wake false, not forced) is refused for the primary: the host it would reach has no quiet hold and reads no wake', async () => {
    // Delivered here it would start a turn at once and open a request nobody asked for
    // (offline-host-core.ts deliverLeaderOnce reads expect_reply only); the Mac holds it for its target's next message.
    const h = harness()
    await h.gw.handle('devbox', h.frame({ ...SEND, args: { ...SEND.args, wake: false } }))
    expect(h.answer()).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(String(h.answer()!.error)).toContain('A message with wake')
    expect(h.delivers).toHaveLength(0)
  })

  it('its bridge never sends a delivery again once the link closed under it, so a written one always answers hub_timeout, never hub_unreachable', async () => {
    // 2026-12 review premise: resendThroughSwap retrying a written leader.deliver whose final error is
    // "no link" (read as nothing sent). It resends after a lost link only a repeatable command.
    const { resendsAfter, resendThroughSwap } = await import('../../src/providers/daemon-drain-resend.js')
    expect(resendsAfter('leader.deliver', 'lost')).toBe(false)
    const { BridgeLostError, BridgeOfflineError } = await import('../../src/web/ws/bridge-registry.js')
    let tries = 0
    const link = {
      once: async () => { tries++; throw tries === 1 ? new BridgeLostError() : new BridgeOfflineError('oldbox') },
      failure: (err: unknown) => (err instanceof BridgeOfflineError ? 'no-link' as const : err instanceof BridgeLostError ? 'lost' as const : null),
      swapUnderway: () => true, noteRefusal: () => {}, waitLink: async () => {},
    }
    await expect(resendThroughSwap('leader.deliver', link, 10_000)).rejects.toBeInstanceOf(BridgeLostError)
    expect(tries).toBe(1)
  })

  it('a delivery sent with no answer back is hub_timeout (it may have run, never held); a link down before it went is hub_unreachable', async () => {
    const { BridgeTimeoutError, BridgeLostError, BridgeOfflineError } = await import('../../src/web/ws/bridge-registry.js')
    const answerOf = async (err: Error) => {
      const sent: Array<Record<string, any>> = []
      const h = harness({
        request: async (host, cmd, params) => {
          if (cmd === 'leader.deliver') throw err
          sent.push({ host, cmd, ...params })
          return { ok: true }
        },
      })
      await h.gw.handle('devbox', h.frame(SEND))
      return sent.find((s) => s.cmd === 'gateway-result')
    }
    for (const err of [new BridgeTimeoutError('bridge request timed out: leader.deliver -> oldbox'), new BridgeLostError()]) {
      const a = await answerOf(err)
      expect(a, err.message).toMatchObject({ errorCode: 'hub_timeout' })
      expect(String(a!.error)).toContain('Do NOT resend')
    }
    expect(await answerOf(new BridgeOfflineError('oldbox'))).toMatchObject({ errorCode: 'hub_unreachable' })
    expect(await answerOf(new Error('frame refused'))).toMatchObject({ errorCode: 'hub_unreachable' })
  })
})

describe('a call of this box\'s own machine before it leads there (unled)', () => {
  const AS_OF = Date.parse('2026-12-31T10:00:00Z')
  const rig = (own = true, over: Partial<BackupGatewayDeps> = {}) => {
    const ran: string[] = []
    const h = harness({
      ownServerOf: async () => own, copyAsOf: async () => AS_OF, keptOffOwnMachine: async () => ({ sessions: new Set(), tasks: new Set(), projects: new Set() }) as never,
      executeOp: async (name) => { ran.push(name); return { ok: true, result: { ran: name } } }, ...over,
    }, {})
    const ask = async (name: string, args: Record<string, unknown> = {}, extra: Partial<GatewayRequestFrame> = { unled: true }) => {
      await h.gw.handle('devbox', h.frame({ name, args }, extra))
      return h.answer()!
    }
    return { ran, ask }
  }

  it('a read is answered from the copy and says how old it is, a write is this box\'s journal\'s as it is', async () => {
    await import('../../src/ops/index.js') // which ops read is what the registry says of each
    const { ran, ask } = rig()
    expect(await ask('task_get', { id: 'mtaskbbb' })).toMatchObject({ result: { ran: 'task_get', offline: true, as_of: '2026-12-31T10:00:00.000Z' } })
    const wrote = await ask('task_update', { id: 'mtaskbbb', title: 'x' })
    expect(wrote.result).toMatchObject({ ran: 'task_update' })
    expect(wrote.result).not.toHaveProperty('as_of')
    expect(ran).toEqual(['task_get', 'task_update'])
  })

  it('what acts on a host, and an ask for the user\'s yes, wait for the lead; so does every call of another machine and of an older process manager', async () => {
    const own = rig()
    for (const op of ['task_send', 'task_start', 'task_stop', 'approval_request']) expect(await own.ask(op, { to: 'x', id: 'x' }), op).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'not_leading' } })
    expect(await own.ask('task_get', { id: 'x' }, {})).toMatchObject({ detail: { why: 'not_leading' } })
    const other = rig(false)
    expect(await other.ask('task_get', { id: 'x' })).toMatchObject({ detail: { why: 'not_leading' } })
    expect([...own.ran, ...other.ran]).toEqual([])
  })

  it('a create that starts its task waits for the lead whole, so none is left made and not started; a record of one is written', async () => {
    const { ran, ask } = rig()
    for (const args of [{ title: 'Tie the knots', message: 'Tie them' }, { title: 'Tie the knots' }, { title: 'Tie the knots', start_session: true }]) {
      expect(await ask('task_create', args)).toMatchObject({ errorCode: 'hub_unreachable', detail: { why: 'not_leading' } })
    }
    expect(ran).toEqual([])
    expect(await ask('task_create', { title: 'Tie the knots', record_only: true })).toMatchObject({ result: { ran: 'task_create' } })
  })

  it('a call that comes while a restarted box may take its lead up again waits for that round first', async () => {
    let rounds = 0
    const lead = { leadFor: () => (rounds ? { walnutId: W, epoch: 2 } : null), lostHost: () => {}, mayResume: async () => rounds === 0, tick: async () => { rounds++ } } as unknown as BackupLeader
    const { ask } = rig(true, { leader: lead })
    expect(await ask('task_get', { id: 'x' }, {})).toMatchObject({ result: { ran: 'task_get' } })
    expect(rounds).toBe(1)
  })
})

describe('a start asked for by a host\'s process manager (start.give)', () => {
  const ask = async (callerSid: string) => {
    const h = harness()
    await h.gw.handle('devbox', h.frame({ taskId: 'mgarden1' }, { capability: 'start.give', callerSid }))
    return h.sent.find((x) => x.cmd === 'gateway-result')!.params
  }
  it('is its own question: a session or a program there takes no start with it, and nothing is given', async () => {
    for (const sid of [CALLER, 'acp-garden-1', 'external', 'external-terminal']) expect(await ask(sid), sid).toMatchObject({ errorCode: 'bad_request', error: expect.stringContaining('task_start') })
    expect(given).toEqual([])
    expect(await ask('')).toMatchObject({ result: { given: true } })
    expect(given).toEqual([['devbox', 'mgarden1']])
  })
})
