/**
 * The follower's own rules for a message from this host (replica/away-sends.ts, away-replies.ts),
 * beside the daemon parity (away-sends-parity.test.ts): a daemon without `follower.peer` hands the
 * call back; the message id comes from the call id, as the daemon's and the Mac's do; a note that
 * asks nothing opens no request; an ambiguous prefix is refused; one answer to several askers
 * holds nothing once the first is sent; a plugin job's plain note keeps its path (it moved here
 * from away-starts.ts unchanged).
 */
import { describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { awaySends, type AwaySendsDeps } from '../../src/replica/away-sends.js'
import { sendMessageId } from '../../src/replica/write-port.js'
import { callIdOfOpId } from '../../src/lib/op-call-id.js'
import { PEER_RESUME_CAP } from '../../src/replica/away-resume.js'
import { PEER_RELAY_CAP } from '../../src/replica/away-replies.js'
import type { ReplicaWrite, ReplicaWriteResult } from '../../src/replica/dispatch.js'
import type { PortAnswer, WriteActor, WritePort } from '../../src/replica/write-port.js'
import { writeOpId } from '../../src/lib/op-call-id.js'
import { frameAsCaller } from '../../src/replica/away-starts.js'
import { replicaStartCaller } from '../../src/replica/start-ceiling.js'
import { holdRelayJob, _clearRelayJobsForTesting } from '../../src/core/plugin-jobs/job-caller.js'
import { getSelfCallToken, setSelfApiRoot } from '../../src/lib/self-api-root.js'
import { hostOrigin } from '../../src/lib/caller-origin.js'
import { parseWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'

const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const C = 'cccccccc-3333-4333-8333-333333333333'
const JOB: WriteActor = { kind: 'plugin-job', plugin: 'acme', job: 'sync' }
const OP = writeOpId('oc-feedfacefeedface', 'POST', '/messages', 0)

function harness(over: Partial<AwaySendsDeps> = {}, o: { actor?: WriteActor; peer?: (p: Record<string, unknown>) => ReplicaWriteResult; pending?: unknown[]; opened?: unknown[] } = {}) {
  const calls: Array<Record<string, unknown>> = []
  const sends: Array<{ sid: string; text: string }> = []
  const logs: Array<{ msg: string; data?: Record<string, unknown> }> = []
  const tasks: Record<string, Record<string, unknown>> = {
    ta: { id: 'ta', title: 'Lead' }, tb: { id: 'tb', title: 'Worker', parent_task_id: 'ta' }, tc: { id: 'tc', title: 'Other worker', parent_task_id: 'ta' },
    t3: { id: 't3', title: 'Has a session here' },
  }
  const deps: AwaySendsDeps = {
    port: { send: async (_w: ReplicaWrite, sid: string, text: string): Promise<PortAnswer> => { sends.push({ sid, text }); return { answered: false, status: 202, body: { delivered: true, messageId: 'qm-1', offline: true } } } } as unknown as WritePort,
    actorOf: () => o.actor ?? { kind: 'session', sid: B },
    task: async (id) => (tasks[id] ? { ...tasks[id], id } as never : null),
    findTask: async (ref) => (tasks[ref] ? { task: { ...tasks[ref], id: ref } as never } : ref === 'tamb' ? { ambiguous: true } : {}),
    session: async () => null,
    requestCopy: async () => null,
    goesUp: async (from, to) => tasks[from ?? '']?.parent_task_id === to,
    retiredLead: async () => null,
    hostKey: 'devbox',
    capabilities: () => ['journal-v2', 'follower-peer-v1', 'follower-peer-handoff-v1'],
    request: async (cmd) => (cmd === 'follower.pending'
      ? { records: o.pending ?? [], ...(o.opened ? { opened: o.opened } : {}) }
      : { host: 'devbox', sessions: [{ sid: A, taskId: 'ta', taskTitle: 'Lead', state: 'idle' }, { sid: B, taskId: 'tb', taskTitle: 'Worker', state: 'working' }, { sid: C, taskId: 'tc', taskTitle: 'Other worker', state: 'idle' }] }),
    leaderAnswers: () => false,
    frame: async (text) => `[framed] ${text}`,
    sessionsOfTask: async (id) => (id === 't3' ? [{ sid: 'sid-3', host: 'devbox', startedAt: '2026-11-18T00:00:00Z' }] : []),
    log: (_level, msg, data) => { logs.push({ msg, data }) },
    ...over,
  }
  const handler = awaySends(deps)
  async function post(body: Record<string, unknown>, opId = OP, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const w: ReplicaWrite = {
      opId, away: 'host-write', raw: Buffer.from(''), submit: vi.fn(),
      call: async (cmd, params) => {
        calls.push({ cmd, ...params })
        return o.peer ? o.peer(params) : { kind: 'applied', reply: { delivered: true, messageId: params.messageId, targetSessionId: params.toSessionId, ...(params.ask ? { requestId: (params.ask as { id: string }).id } : {}) } }
      },
    }
    return new Promise((resolve, reject) => {
      const req = { method: 'POST', path: '/v1/messages', body, replicaWrite: w, headers, socket: { remoteAddress: '10.0.0.9' } } as unknown as Request
      let status = 0
      const res = {
        headersSent: false, setHeader: () => {},
        status(s: number) { status = s; return this },
        json(b: unknown) { resolve({ status, body: b }); return this },
      } as unknown as Response
      handler(req, res, () => reject(new Error('passed on')))
    })
  }
  return { post, calls, sends, logs, deps }
}

describe('a message from this host, the follower\'s own rules', () => {
  it('the message id is the call\'s, as the daemon and the Mac pick it; the caller\'s own wins', () => {
    expect(callIdOfOpId(OP)).toBe('oc-feedfacefeedface')
    expect(callIdOfOpId('oc-feedfacefeedface-0a1b2c3d-0')).toBeNull()
    expect(sendMessageId(undefined, OP)).toBe('qm-host-feedfacefeedface')
    expect(sendMessageId('qm-mine-1', OP)).toBe('qm-mine-1')
    expect(sendMessageId(undefined, 'op-minted-1')).toBe('qm-op-minted-1')
  })

  it('an implicit ask across the team opens a request; a note that asks nothing (wake false) or reports up opens none', async () => {
    const h = harness()
    expect((await h.post({ to: 'tc', text: 'take this' })).body).toMatchObject({ delivery: 'queued', requestId: expect.stringMatching(/^rq-[a-f0-9]{12}$/), messageId: 'qm-host-feedfacefeedface' })
    await h.post({ to: 'tc', text: 'fyi', wake: false })
    await h.post({ to: 'ta', text: 'done here' })
    expect(h.calls.map((c) => [c.toSessionId, !!c.ask])).toEqual([[C, true], [C, false], [A, false]])
    expect(h.calls[0]).toMatchObject({ cmd: 'follower.peer', kind: 'send', online: false, fromSessionId: B, toTaskId: 'tc', ask: { secs: 6 * 3600, preview: 'take this' } })
    expect(String(h.calls[0]!.text)).toContain('request="')
    expect((await h.post({ to: 'tc', text: 'x', wake: false, expect_reply: true })).body.error).toMatchObject({ code: 'bad_request' })
  })

  it('the deadline is the Mac\'s, by kind: a lead or Main gets 12 h by default and 2 h when asked (session-requests.ts)', async () => {
    const rows: Record<string, Record<string, unknown>> = { tb: { id: 'tb', title: 'Worker', parent_task_id: 'ta' }, tc: { id: 'tc', title: 'Other lead', org_role: 'lead' } }
    const h = harness({ task: async (id) => (rows[id] ? { ...rows[id] } as never : null) })
    await h.post({ to: 'tc', text: 'take this' })
    await h.post({ to: 'tc', text: 'take this', expect_reply: true })
    await h.post({ to: 'tc', text: 'take this', expect_reply: true, reply_timeout: 90 })
    expect(h.calls.map((c) => (c.ask as { secs: number }).secs)).toEqual([12 * 3600, 2 * 3600, 90])
    // A worker's deadline stays the send kind's.
    const w = harness()
    await w.post({ to: 'tc', text: 'take this', expect_reply: true })
    expect((w.calls[0]!.ask as { secs: number }).secs).toBe(3600)
  })

  it('while the Mac answers, a quiet note (wake false) is the Mac\'s to hold; forced, it goes as a send', async () => {
    const h = harness({ leaderAnswers: () => true })
    expect((await h.post({ to: 'tc', text: 'fyi', wake: false })).body.error).toMatchObject({ code: 'needs_leader', why: 'server_delivers' })
    expect(h.calls).toEqual([])
    expect((await h.post({ to: 'tc', text: 'fyi', wake: false, force: true })).status).toBe(202)
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'send', online: true, toSessionId: C, ask: expect.objectContaining({ secs: 6 * 3600 }) })])
  })

  it('an ambiguous prefix is refused; an answer for the user is held whole for the Mac, as the daemon holds it', async () => {
    const h = harness()
    expect((await h.post({ to: 'tamb', text: 'x' })).body.error).toMatchObject({ code: 'ambiguous_peer' })
    expect((await h.post({ to: 'tc', text: 'x', withdraw_ask: true })).body.error).toMatchObject({ code: 'bad_request' })
    expect(h.calls).toEqual([])
    const r = await h.post({ to: 'tc', text: 'x', answers_ask: true })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ delivery: 'queued', targetSessionId: null })
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'hold', fromSessionId: B, callId: 'oc-feedfacefeedface', args: { to: 'tc', text: 'x', answers_ask: true, messageId: 'qm-host-feedfacefeedface' } })])
    // While the Mac answers, it is the Mac's (the daemon relays it there).
    const online = harness({ leaderAnswers: () => true })
    expect((await online.post({ to: 'tc', text: 'x', answers_ask: true })).body.error).toMatchObject({ code: 'needs_leader', why: 'server_delivers' })
    expect(online.calls).toEqual([])
  })

  it('a daemon without follower.peer: the call goes back, the daemon answers it itself as before', async () => {
    const h = harness({ capabilities: () => ['journal-v2', 'follower-gateway-v1'] })
    expect((await h.post({ to: 'tc', text: 'x' })).body.error).toMatchObject({ code: 'needs_leader', why: 'daemon_needs_upgrade' })
    expect(h.calls).toEqual([])
  })

  it('the daemon\'s refusal is the route\'s (a full journal, the brake)', async () => {
    const h = harness({}, { peer: () => ({ kind: 'refused', code: 'queue_full', message: 'full', retryAfterMs: 60_000 }) })
    const r = await h.post({ to: 'tc', text: 'x' })
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'queue_full', retryAfter: 60 })
  })

  it('one answer to two askers: the second asker not running here is told as not settled, never held once the first went', async () => {
    const row = (id: string, from: string) => ({ kind: 'row', seq: 1, row: { id, fromSessionId: from, toSessionId: B, toTaskId: 'tb', preview: 'p', status: 'pending' } })
    const h = harness({}, { pending: [row('rq-aaaaaa000001', A), row('rq-aaaaaa000002', 'ffffffff-0000-4000-8000-000000000000')] })
    const r = await h.post({ in_reply_to: ['rq-aaaaaa000001', 'rq-aaaaaa000002'], text: 'both done' })
    expect(r.status).toBe(202)
    expect(r.body).toMatchObject({ repliedTo: 'rq-aaaaaa000001', answered: ['rq-aaaaaa000001'], notAnswered: ['rq-aaaaaa000002'] })
    expect(h.calls.map((c) => c.kind)).toEqual(['reply'])
    expect(h.calls[0]).toMatchObject({ toSessionId: A, requestId: 'rq-aaaaaa000001', messageId: 'qm-host-feedfacefeedface-aaaaaaaa1111' })
  })

  it('one answer to two askers, the first not running here: the whole call is held, and nothing of it is sent here too', async () => {
    const row = (id: string, from: string) => ({ kind: 'row', seq: 1, row: { id, fromSessionId: from, toSessionId: B, toTaskId: 'tb', preview: 'p', status: 'pending' } })
    const h = harness({}, {
      pending: [row('rq-aaaaaa000002', 'ffffffff-0000-4000-8000-000000000000'), row('rq-aaaaaa000001', A)],
      peer: (p) => ({ kind: 'applied', reply: p.kind === 'hold' ? { queued: true, held: true, seq: 9 } : { delivered: true } }),
    })
    const r = await h.post({ in_reply_to: ['rq-aaaaaa000002', 'rq-aaaaaa000001'], text: 'both done' })
    expect(r.body).toMatchObject({ held: true, targetSessionId: null })
    expect(h.calls.map((c) => c.kind)).toEqual(['hold'])
  })

  it('of a list, a request this host answered already is left out and the open one is answered', async () => {
    const row = (seq: number, id: string, status: string) => ({ kind: 'row', seq, row: { id, fromSessionId: A, toSessionId: B, toTaskId: 'tb', preview: 'p', status } })
    const settled = { kind: 'settle', seq: 3, requestId: 'rq-aaaaaa000003', status: 'replied' }
    const pending = [row(1, 'rq-aaaaaa000001', 'replied'), row(2, 'rq-aaaaaa000002', 'pending'), settled]
    const h = harness({}, { pending })
    const r = await h.post({ in_reply_to: ['rq-aaaaaa000001', 'rq-aaaaaa000003', 'rq-aaaaaa000002'], text: 'all done' })
    expect(r.body).toMatchObject({ answered: ['rq-aaaaaa000002'] })
    expect([...r.body.alreadyAnswered].sort()).toEqual(['rq-aaaaaa000001', 'rq-aaaaaa000003'])
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'reply', requestId: 'rq-aaaaaa000002', messageId: 'qm-host-feedfacefeedface-aaaaaaaa1111' })])
    expect(h.calls[0]).not.toHaveProperty('alsoSettle')
    // Asked again, the answer that went leads, so the daemon knows it for the same one.
    const again = harness({}, { pending: [...pending, { kind: 'settle', seq: 4, requestId: 'rq-aaaaaa000002', status: 'replied' }, { kind: 'delivery', seq: 5, reply: true, requestId: 'rq-aaaaaa000002', messageId: 'qm-host-feedfacefeedface-aaaaaaaa1111' }] })
    await again.post({ in_reply_to: ['rq-aaaaaa000001', 'rq-aaaaaa000003', 'rq-aaaaaa000002'], text: 'all done' })
    expect(again.calls[0]).toMatchObject({ kind: 'reply', requestId: 'rq-aaaaaa000002' })
  })

  it('a hold answered from an earlier answer\'s record is never logged as held', async () => {
    const h = harness({}, { peer: () => ({ kind: 'applied', reply: { duplicate: true, targetSessionId: A, seq: 4 } }) })
    const r = await h.post({ in_reply_to: 'rq-abcdef000000', text: 'again' })
    expect(r.body).toMatchObject({ duplicate: true, targetSessionId: A })
    expect(h.logs.map((l) => l.msg).join('\n')).toMatch(/nothing was sent or held/)
    expect(h.logs.map((l) => l.msg).join('\n')).not.toMatch(/is held for the Mac/)
  })

  it('an answer to a request this host does not hold is held for the Mac, the whole call', async () => {
    const h = harness()
    await h.post({ in_reply_to: 'rq-abcdef000000', text: 'late answer' })
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'hold', fromSessionId: B, callId: 'oc-feedfacefeedface', args: { in_reply_to: 'rq-abcdef000000', text: 'late answer', messageId: 'qm-host-feedfacefeedface' } })])
  })
})

describe('an answer to a request the copy does not name as pending', () => {
  const T0 = Date.parse('2026-12-26T18:37:28Z')
  const RQ = 'rq-0a0a0a0a0a0a'
  const opened = [{ id: RQ, fromSessionId: C, toSessionId: B, toTaskId: 'tb', preview: 'count the trays', openedAt: T0 }]
  const copyOf = (status: string) => ({ requestCopy: async () => ({ id: RQ, fromSessionId: C, toSessionId: B, toTaskId: 'tb', preview: 'p', status }) })
  const answer = (h: ReturnType<typeof harness>) => h.post({ in_reply_to: RQ, text: 'forty trays' })
  const why = (h: ReturnType<typeof harness>) => h.logs.filter((l) => typeof l.data?.why === 'string').map((l) => l.data!.why)

  it('one a session here opened at the Mac is delivered to its asker here', async () => {
    const h = harness({}, { opened })
    expect((await answer(h)).body).toMatchObject({ repliedTo: RQ, targetSessionId: C })
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'reply', requestId: RQ, toSessionId: C, online: false })])
    expect(String(h.calls[0]!.text)).toContain('count the trays')
    // The copy's newest round was made before it was opened, or none is known.
    const older = harness({ requestsAsOf: () => T0 - 1 }, { opened })
    await answer(older)
    expect(older.calls.map((c) => c.kind)).toEqual(['reply'])
  })

  it('its own row is read first, then the copy, then this', async () => {
    const row = { kind: 'row', seq: 1, row: { id: RQ, fromSessionId: A, toSessionId: B, toTaskId: 'tb', preview: 'own', status: 'pending' } }
    const own = harness(copyOf('pending'), { opened, pending: [row] })
    await answer(own)
    expect(own.calls[0]).toMatchObject({ kind: 'reply', toSessionId: A })
    const copy = harness({ requestCopy: async () => ({ id: RQ, fromSessionId: A, toSessionId: B, preview: 'copy', status: 'pending' }) }, { opened })
    await answer(copy)
    expect(copy.calls[0]).toMatchObject({ kind: 'reply', toSessionId: A })
  })

  it('a copy made after it was opened that does not name it: the Mac has it no more', async () => {
    const h = harness({ requestsAsOf: () => T0 + 1 }, { opened })
    await answer(h)
    expect(h.calls.map((c) => c.kind)).toEqual(['hold'])
    expect(why(h)).toEqual(['request_not_held'])
  })

  it.each(['replied', 'withdrawn'])('one the copy holds as %s stays the Mac\'s, whatever this host remembers of it', async (status) => {
    const h = harness(copyOf(status), { opened })
    await answer(h)
    expect(h.calls.map((c) => c.kind)).toEqual(['hold'])
    expect(why(h)).toEqual(['request_settled'])
  })

  it.each(['notified', 'expired'])('one the Mac settled without an answer (%s) still takes one, as it does there', async (status) => {
    const h = harness(copyOf(status))
    expect((await answer(h)).body).toMatchObject({ repliedTo: RQ, targetSessionId: C })
    expect(h.calls.map((c) => c.kind)).toEqual(['reply'])
  })

  it('while the Mac answers, both are the Mac\'s', async () => {
    for (const h of [harness({ leaderAnswers: () => true }, { opened }), harness({ leaderAnswers: () => true, ...copyOf('notified') })]) {
      expect((await answer(h)).body.error).toMatchObject({ code: 'needs_leader', why: 'server_delivers' })
      expect(h.calls).toEqual([])
    }
  })
})

describe('what is not delivered here says why, as a code (not-delivered-why.ts)', () => {
  const GONE = 'ffffffff-0000-4000-8000-000000000000'
  const row = (from: string) => ({ kind: 'row', seq: 1, row: { id: 'rq-aaaaaa000001', fromSessionId: from, toSessionId: B, toTaskId: 'tb', preview: 'p', status: 'pending' } })
  const refuses = { peer: () => ({ kind: 'refused', code: 'needs_leader', message: 'the cloud companion leads' }) as ReplicaWriteResult }
  it.each([
    ['a request this host holds nowhere', { in_reply_to: 'rq-abcdef000000', text: 'tray words' }, {}, 'request_not_held'],
    ['an asker of another host', { in_reply_to: 'rq-aaaaaa000001', text: 'tray words' }, { pending: [row(GONE)] }, 'asker_elsewhere'],
    ['a target with nothing here', { to: 't3', text: 'tray words' }, {}, 'target_elsewhere'],
    ['an answer for the user', { to: 'tc', text: 'tray words', answers_ask: true }, {}, 'answer_for_user'],
  ])('%s, held or refused the hold', async (_what, body, o, code) => {
    for (const peer of [{}, refuses]) {
      const h = harness({}, { ...o, ...peer })
      await h.post(body)
      const said = h.logs.filter((l) => l.data?.why !== undefined)
      expect(said).toHaveLength(1)
      expect(said[0]!.data).toMatchObject({ sessionId: B, why: code, opId: OP, ...('peer' in peer ? { refused: 'needs_leader' } : {}) })
      expect(JSON.stringify(said)).not.toContain('tray words')
    }
  })

  it('the asker stopped here, and a kept-local target', async () => {
    const stopped = harness({ request: async (cmd) => (cmd === 'follower.pending' ? { records: [row(C)] } : { host: 'devbox', sessions: [{ sid: B, taskId: 'tb', state: 'working' }, { sid: C, taskId: 'tc', state: 'stopped' }] }) })
    await stopped.post({ in_reply_to: 'rq-aaaaaa000001', text: 'x' })
    expect(stopped.logs.map((l) => l.data?.why).filter(Boolean)).toEqual(['asker_not_running'])
    const kept = harness({ keptLocal: async () => true })
    await kept.post({ to: 'tc', text: 'x' })
    expect(kept.logs.map((l) => l.data?.why).filter(Boolean)).toEqual(['target_kept_local'])
  })
})

describe('a message to a task the Mac keeps local (kept-local-calls.ts)', () => {
  const keptLocal = async (to: string) => to === 'tc' || to === C || to === 'kept-task-0001'
  it('is held for the Mac by id, the whole call, even when its session runs here or the copy lacks it', async () => {
    for (const to of ['kept-task-0001', 'tc', C]) {
      const h = harness({ keptLocal })
      const r = await h.post({ to, text: 'the seed list', expect_reply: false })
      expect(r.status, JSON.stringify(r.body)).toBe(202)
      expect(r.body).toMatchObject({ delivery: 'queued', targetSessionId: null })
      expect(h.calls).toEqual([expect.objectContaining({ kind: 'hold', fromSessionId: B, callId: 'oc-feedfacefeedface', args: { to, text: 'the seed list', expect_reply: false, messageId: 'qm-host-feedfacefeedface' } })])
    }
  })

  it('another target is delivered here as before; while the Mac answers nothing is held here', async () => {
    const h = harness({ keptLocal })
    await h.post({ to: 'ta', text: 'hi', expect_reply: false })
    expect(h.calls.map((c) => c.kind)).toEqual(['send'])
    const online = harness({ keptLocal, leaderAnswers: () => true })
    await online.post({ to: 'tc', text: 'hi', expect_reply: false })
    expect(online.calls.map((c) => c.kind)).not.toContain('hold')
  })
})

describe('a plugin job\'s message keeps its path (moved from away-starts.ts)', () => {
  it('a message to a task whose session runs here is delivered, framed as its sender\'s', async () => {
    const h = harness({}, { actor: JOB })
    const r = await h.post({ to: 't3', text: 'tags changed' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ delivered: true, targetTaskId: 't3', targetSessionId: 'sid-3' })
    expect(h.sends).toEqual([{ sid: 'sid-3', text: '[framed] tags changed' }])
  })

  it('a message to a task with no session here, or one that asks for a reply, needs the Mac', async () => {
    const h = harness({}, { actor: JOB })
    expect((await h.post({ to: 'ta', text: 'hi' })).body.error).toMatchObject({ code: 'needs_leader', why: 'session_on_mac' })
    expect((await h.post({ to: 't3', text: 'hi', expect_reply: true })).body.error).toMatchObject({ why: 'reply_needs_mac' })
    expect((await h.post({ to: 't3', text: 'hi', in_reply_to: 'rq-abcdef' })).body.error).toMatchObject({ why: 'message_needs_mac' })
    expect(h.sends).toEqual([])
  })

  it('a finished task takes a message only forced with a reason, which leads it, as online', async () => {
    const writes: unknown[] = []
    const h = harness({ task: async (id) => ({ id, title: 'Water bed 1', phase: 'COMPLETE' }) as never }, { actor: JOB })
    ;(h.deps.port as unknown as Record<string, unknown>).taskUpdate = async (_w: unknown, _a: unknown, id: string, patch: unknown) => { writes.push([id, patch]); return { answered: false, status: 200, body: {} } }
    const no = await h.post({ to: 't3', text: 'dry again' })
    expect(no.status).toBe(409)
    expect(no.body.error).toMatchObject({ code: 'target_complete' })
    expect((await h.post({ to: 't3', text: 'dry again', force: true })).status).toBeGreaterThanOrEqual(400)
    expect(h.sends).toEqual([])
    expect((await h.post({ to: 't3', text: 'dry again', force: true, reason: 'the item came back' })).status).toBe(200)
    expect(h.sends[0]!.text).toContain('the item came back')
    expect(h.sends[0]!.text).toContain('dry again')
    expect(writes).toEqual([['t3', { phase: 'IN_PROGRESS' }]])
  })

  // 2026-11-23: a vouched job's message reads as its App's job on the Mac; here it was an automation.
  it('a job its host\'s daemon vouched for (this replica\'s own self-call with the relay\'s token) is named as its App\'s job, as on the Mac', async () => {
    setSelfApiRoot('http://127.0.0.1:45997', { credential: true })
    try {
      const token = holdRelayJob({ plugin: 'acme', job: 'sync' }, 'devbox')!
      const headers = (over: Record<string, string> = {}) => ({
        authorization: `Bearer ${getSelfCallToken()}`, 'x-walnut-caller-sid': 'external', 'x-walnut-origin': hostOrigin('devbox'),
        'x-walnut-plugin-id': 'acme', 'x-walnut-plugin-job': 'sync', 'x-walnut-caller-job': token, ...over,
      })
      const h = harness({
        frame: (text, actor, job) => frameAsCaller(text, actor, async () => null, job),
        vouchedJob: (req) => replicaStartCaller.vouchedJob(req),
      }, { actor: JOB })
      const sent = (i: number) => parseWalnutMessage(h.sends[i]!.text)!
      expect((await h.post({ to: 't3', text: 'post the report now' }, OP, headers())).status).toBe(200)
      expect(sent(0).attrs).toMatchObject({ kind: 'peer-note', from: 'acme job sync (App)', host: 'devbox', app: 'true' })
      expect(sent(0).attrs.anonymous).toBeUndefined()
      expect(sent(0).attrs.note).toContain('a background job of an App your user installed in Walnut, vouched for by its host')
      expect(sent(0).body).toBe('post the report now')
      // A token nobody held, the unproven mark, or no token at all: an automation, as before.
      for (const [i, over] of [{ 'x-walnut-caller-job': 'made-up' }, { 'x-walnut-caller-unproven': '1' }, { 'x-walnut-caller-job': '' }].entries()) {
        expect((await h.post({ to: 't3', text: `note ${i}` }, writeOpId('oc-feedfacefeedface', 'POST', '/messages', i + 1), headers(over))).status).toBe(200)
        expect(sent(i + 1).attrs, JSON.stringify(over)).toMatchObject({ from: 'automation: plugin job acme/sync', anonymous: 'true' })
        expect(sent(i + 1).attrs.app).toBeUndefined()
      }
      // A token held for another job of the plugin names none for this actor.
      const other = harness({ frame: (text, actor, job) => frameAsCaller(text, actor, async () => null, job), vouchedJob: (req) => replicaStartCaller.vouchedJob(req) }, { actor: { kind: 'plugin-job', plugin: 'acme', job: 'other' } })
      await other.post({ to: 't3', text: 'x' }, OP, headers({ 'x-walnut-plugin-job': 'other' }))
      expect(parseWalnutMessage(other.sends[0]!.text)!.attrs.from).toBe('automation: plugin job acme/other')
    } finally {
      setSelfApiRoot(null)
      _clearRelayJobsForTesting()
    }
  })

  it('a device never sends here', async () => {
    const h = harness({}, { actor: { kind: 'device', deviceId: 'd1' } })
    expect((await h.post({ to: 't3', text: 'x' })).body.error).toMatchObject({ code: 'needs_leader' })
    expect(h.sends).toEqual([])
  })
})

describe('a send that hands work on carries its hand-off to the daemon (thread-handoff-run.ts handOffOfHostDelivery)', () => {
  it('the thread named, or the handed words of a reply asked, goes with follower.peer, online and away', async () => {
    const online = harness({ leaderAnswers: () => true })
    expect((await online.post({ to: 'tc', text: 'weed the onions', thread: 'th-0a1b2c3d4e5f' })).body).toMatchObject({ delivery: 'queued', via: 'host' })
    await online.post({ to: 'tc', text: 'stake the peas' })
    await online.post({ to: 'ta', text: 'done here' })
    expect(online.calls.map((c) => c.handOff)).toEqual([{ thread: 'th-0a1b2c3d4e5f', asks: true }, { asks: true }, undefined])
    const away = harness()
    await away.post({ to: 'tc', text: 'net the berries', thread: 'th-0a1b2c3d4e5f', hands_on: 'rq-0a0a0a0a0a0a' })
    expect(away.calls[0]).toMatchObject({ online: false })
    expect(away.calls[0]!.handOff).toEqual({ thread: 'th-0a1b2c3d4e5f', handsOn: true, asks: true })
  })

  it('a daemon that cannot journal it: online the Mac delivers it, so the thread still goes; away it is delivered here', async () => {
    const OLD_CAPS = ['journal-v2', 'follower-peer-v1']
    const online = harness({ leaderAnswers: () => true, capabilities: () => OLD_CAPS })
    expect((await online.post({ to: 'tc', text: 'weed the onions', thread: 'th-0a1b2c3d4e5f' })).body.error).toMatchObject({ code: 'needs_leader', why: 'server_delivers' })
    // A note up that asks nothing hands nothing on: still delivered here.
    expect((await online.post({ to: 'ta', text: 'done here' })).body).toMatchObject({ delivery: 'queued' })
    expect(online.calls).toHaveLength(1)
    const away = harness({ capabilities: () => OLD_CAPS })
    expect((await away.post({ to: 'tc', text: 'weed the onions', thread: 'th-0a1b2c3d4e5f' })).body).toMatchObject({ delivery: 'queued', offline: true })
  })
})

describe('an answer to an asker on another host goes through the cloud companion (follower-peer-relay-v1)', () => {
  const FAR = 'eeeeeeee-3333-4333-8333-333333333333'
  const pending = [{ kind: 'row', seq: 1, row: { id: 'rq-f0f0f0000001', fromSessionId: FAR, toSessionId: B, toTaskId: 'tb', preview: 'p', status: 'pending' } }]
  const caps = () => ['journal-v2', 'follower-peer-v1', 'follower-peer-handoff-v1', PEER_RELAY_CAP]
  const relayed = { kind: 'applied' as const, reply: { delivered: true, viaLeader: true, host: 'farbox', targetSessionId: FAR, messageId: 'qm-host-feedfacefeedface', repliedTo: 'rq-f0f0f0000001' } }

  it('is handed to the daemon to relay under the call\'s message id, and answered as delivered there', async () => {
    const h = harness({ capabilities: caps, session: async (sid) => (sid === FAR ? { title: 'Far work', taskId: 'tfar' } : null) }, { pending, peer: () => relayed })
    const r = await h.post({ in_reply_to: 'rq-f0f0f0000001', text: 'done', score: { function: 9 } })
    expect(r.status).toBe(202)
    expect(r.body).toMatchObject({ delivery: 'queued', via: 'companion', viaLeader: true, host: 'farbox', targetSessionId: FAR, targetTaskId: 'tfar', repliedTo: 'rq-f0f0f0000001', messageId: 'qm-host-feedfacefeedface' })
    expect(h.calls).toEqual([expect.objectContaining({ cmd: 'follower.peer', kind: 'reply', relay: true, online: false, fromSessionId: B, toSessionId: FAR, requestId: 'rq-f0f0f0000001', messageId: 'qm-host-feedfacefeedface', replierTaskId: 'tb', score: { function: 9 } })])
    expect(String(h.calls[0]!.text)).toContain('rq-f0f0f0000001')
  })

  it('what the daemon cannot carry is held for the Mac as before; a relay that may have run is told so, never held', async () => {
    const notRelayed = harness({ capabilities: caps }, { pending, peer: (p) => (p.kind === 'reply' ? { kind: 'refused', code: 'needs_leader', message: 'nobody leads', detail: { why: 'not_relayed' } } : { kind: 'applied', reply: { queued: true, held: true } }) })
    expect((await notRelayed.post({ in_reply_to: 'rq-f0f0f0000001', text: 'done' })).body).toMatchObject({ delivery: 'queued', targetSessionId: null })
    expect(notRelayed.calls.map((c) => c.kind)).toEqual(['reply', 'hold'])
    const late = harness({ capabilities: caps }, { pending, peer: () => ({ kind: 'refused', code: 'hub_timeout', message: 'it may have been delivered. Do NOT send it again' }) })
    const r = await late.post({ in_reply_to: 'rq-f0f0f0000001', text: 'done' })
    expect(r.body.error).toMatchObject({ code: 'hub_timeout' })
    expect(late.calls.map((c) => c.kind)).toEqual(['reply'])
  })

  it('in a list of askers, a relay with no answer in time is never in notAnswered (whose words say to send it again)', async () => {
    // 2026-12 review: in_reply_to [rqA, rqB], rqB's relay timed out and the caller was told to send it again.
    const FAR2 = 'ffffffff-4444-4444-8444-444444444444'
    const two = [...pending, { kind: 'row', seq: 2, row: { id: 'rq-b0b0b0000002', fromSessionId: FAR2, toSessionId: B, toTaskId: 'tb', preview: 'q', status: 'pending' } }]
    const timesOut = (to: string) => (p: Record<string, unknown>): ReplicaWriteResult => (p.toSessionId === to
      ? { kind: 'refused', code: 'hub_timeout', message: 'it may have been delivered. Do NOT send it again' }
      : { kind: 'applied', reply: { delivered: true, viaLeader: true, host: 'farbox', targetSessionId: p.toSessionId, messageId: p.messageId, repliedTo: p.requestId } })
    const later = harness({ capabilities: caps }, { pending: two, peer: timesOut(FAR2) })
    const r = await later.post({ in_reply_to: ['rq-f0f0f0000001', 'rq-b0b0b0000002'], text: 'done' })
    expect(r.status).toBe(202)
    expect(r.body).toMatchObject({ answered: ['rq-f0f0f0000001'], mayHaveGone: ['rq-b0b0b0000002'] })
    expect(r.body.notAnswered).toBeUndefined()
    // The first asker's timed out: the second still gets it, and the call is never handed on whole to be held.
    const first = harness({ capabilities: caps }, { pending: two, peer: timesOut(FAR) })
    const f = await first.post({ in_reply_to: ['rq-f0f0f0000001', 'rq-b0b0b0000002'], text: 'done' })
    expect(f.body).toMatchObject({ answered: ['rq-b0b0b0000002'], mayHaveGone: ['rq-f0f0f0000001'] })
    expect(first.calls.map((c) => c.kind)).toEqual(['reply', 'reply'])
    // Nothing went for sure: hub_timeout, never a refusal the daemon would hold.
    const none = harness({ capabilities: caps }, { pending: two, peer: () => ({ kind: 'refused', code: 'hub_timeout', message: 'it may have been delivered. Do NOT send it again' }) })
    const n = await none.post({ in_reply_to: ['rq-f0f0f0000001', 'rq-b0b0b0000002'], text: 'done' })
    expect(n.body.error).toMatchObject({ code: 'hub_timeout' })
    expect(String((n.body.error as { message: string }).message)).toContain('rq-f0f0f0000001, rq-b0b0b0000002')
    expect(none.calls.map((c) => c.kind)).toEqual(['reply', 'reply'])
  })

  it('in a list of askers, one another call answered or is answering is never told to be sent again', async () => {
    // 2026-12 review: a later group refused already_answered or already_answering went to notAnswered,
    // and the words said "send the answer again", against the refusal's own "Do NOT send it again".
    const FAR2 = 'ffffffff-4444-4444-8444-444444444444'
    const two = [...pending, { kind: 'row', seq: 2, row: { id: 'rq-b0b0b0000002', fromSessionId: FAR2, toSessionId: B, toTaskId: 'tb', preview: 'q', status: 'pending' } }]
    for (const code of ['already_answered', 'already_answering']) {
      const h = harness({ capabilities: caps }, { pending: two, peer: (p) => (p.toSessionId === FAR2
        ? { kind: 'refused', code, message: 'this second answer was not sent. Do NOT send it again' }
        : { kind: 'applied', reply: { delivered: true, viaLeader: true, host: 'farbox', targetSessionId: p.toSessionId, messageId: p.messageId, repliedTo: p.requestId } }) })
      const r = await h.post({ in_reply_to: ['rq-f0f0f0000001', 'rq-b0b0b0000002'], text: 'done' })
      expect(r.status, code).toBe(202)
      expect(r.body).toMatchObject({ answered: ['rq-f0f0f0000001'], alreadyAnswered: ['rq-b0b0b0000002'] })
      expect(r.body.notAnswered, code).toBeUndefined()
    }
  })

  it('a daemon without the relay keeps holding it for the Mac', async () => {
    const h = harness({}, { pending, peer: () => ({ kind: 'applied', reply: { queued: true, held: true } }) })
    await h.post({ in_reply_to: 'rq-f0f0f0000001', text: 'done' })
    expect(h.calls.map((c) => c.kind)).toEqual(['hold'])
  })
})

describe('a message to a kept-local task while the cloud companion leads', () => {
  it('names task_kept_local when the daemon will not hold it, so it is never relayed to the companion', async () => {
    const h = harness({ keptLocal: async (to) => to === 'tc' }, { peer: () => ({ kind: 'refused', code: 'needs_leader', message: 'the cloud companion leads', detail: { why: 'companion_leads' } }) })
    const r = await h.post({ to: 'tc', text: 'the seed list' })
    expect(r.body.error).toMatchObject({ code: 'task_kept_local', why: 'task_kept_local' })
    // Any other target the daemon will not hold goes on as before (the companion routes it).
    const other = harness({}, { peer: () => ({ kind: 'refused', code: 'needs_leader', message: 'the cloud companion leads', detail: { why: 'companion_leads' } }) })
    expect((await other.post({ to: 'mtaskzzz-0009', text: 'hi' })).body.error).toMatchObject({ code: 'needs_leader', why: 'companion_leads' })
  })
})

describe('a target stopped on this host is started with the message (follower-peer-resume-v1)', () => {
  const CAPS = ['journal-v2', 'follower-peer-v1', 'follower-peer-handoff-v1', PEER_RELAY_CAP, PEER_RESUME_CAP]
  const rows = (id: string) => [{ kind: 'row', seq: 1, row: { id, fromSessionId: C, fromTaskId: 'tc', toSessionId: B, toTaskId: 'tb', preview: 'q', status: 'pending', createdAt: '2026-12-23T00:00:00Z' } }]
  const stoppedHere = (over: Partial<AwaySendsDeps> = {}, o: Parameters<typeof harness>[1] = {}, more: Record<string, unknown> = {}) => harness({
    capabilities: () => CAPS,
    request: async (cmd) => (cmd === 'follower.pending' ? { records: o.pending ?? [] } : {
      host: 'devbox', sessions: [{ sid: A, taskId: 'ta', taskTitle: 'Lead', state: 'idle' }, { sid: B, taskId: 'tb', taskTitle: 'Worker', state: 'working' }, { sid: C, taskId: 'tc', taskTitle: 'Other worker', state: 'stopped', ...more }],
    }),
    ...over,
  }, o)
  const starts = (p: Record<string, unknown>): ReplicaWriteResult => (p.kind === 'hold'
    ? { kind: 'applied', reply: { delivery: 'queued', held: true, seq: 1 } }
    : { kind: 'applied', reply: { delivered: true, resumed: true, messageId: p.messageId, targetSessionId: C, ...(p.ask ? { requestId: (p.ask as { id: string }).id } : {}) } })
  const startsNone = (p: Record<string, unknown>): ReplicaWriteResult => (p.kind === 'hold'
    ? { kind: 'applied', reply: { delivery: 'queued', held: true, seq: 1 } }
    : { kind: 'refused', code: 'needs_leader', message: 'no', detail: { why: 'not_started' } })

  it('the daemon is asked to start it, by the task alone (it picks the session), and the answer says so', async () => {
    const h = stoppedHere({}, { peer: starts })
    const r = await h.post({ to: 'tc', text: 'take this' })
    expect(r.status).toBe(202)
    expect(r.body).toMatchObject({ delivery: 'queued', via: 'host', offline: true, resumed: true, targetSessionId: C, targetTaskId: 'tc', requestId: expect.stringMatching(/^rq-[a-f0-9]{12}$/), messageId: 'qm-host-feedfacefeedface' })
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]).toMatchObject({ kind: 'send', resume: true, online: false, toTaskId: 'tc' })
    expect(h.calls[0]).not.toHaveProperty('toSessionId')
    // Asked again, it names the same request: the one the session was started with.
    expect((await h.post({ to: 'tc', text: 'take this' })).body.requestId).toBe(r.body.requestId)
  })

  it('a session named by its id is named to the daemon', async () => {
    const h = stoppedHere({}, { peer: starts })
    expect((await h.post({ to: C, text: 'take this' })).body).toMatchObject({ resumed: true, targetSessionId: C })
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'send', resume: true, toSessionId: C })])
  })

  it('one it does not start is held as before, once, the whole call', async () => {
    const h = stoppedHere({}, { peer: startsNone })
    const r = await h.post({ to: 'tc', text: 'take this' })
    expect(r).toMatchObject({ status: 202, body: { delivery: 'queued', targetSessionId: null } })
    expect(h.calls.map((c) => c.kind)).toEqual(['send', 'hold'])
    expect(h.calls[1]).toMatchObject({ args: { to: 'tc', text: 'take this', messageId: 'qm-host-feedfacefeedface' } })
  })

  it('a start that may have run is told so, never held too', async () => {
    const h = stoppedHere({}, { peer: () => ({ kind: 'refused', code: 'hub_timeout', message: 'it may have run' }) })
    expect((await h.post({ to: 'tc', text: 'take this' })).body.error).toMatchObject({ code: 'hub_timeout' })
    expect(h.calls.map((c) => c.kind)).toEqual(['send'])
  })

  it('nothing is started for a quiet note, an answer for the user, a complete target, or by an older daemon: held', async () => {
    for (const [body, over] of [
      [{ to: 'tc', text: 'fyi', wake: false }, {}],
      [{ to: 'tc', text: 'yes', answers_ask: true }, {}],
      [{ to: 'tc', text: 'again', force: true, reason: 'one more part' }, { task: async (id: string) => ({ id, title: 'T', phase: id === 'tc' ? 'COMPLETE' : 'IN_PROGRESS' }) as never }],
      [{ to: 'tc', text: 'take this' }, { capabilities: () => CAPS.filter((c) => c !== PEER_RESUME_CAP) }],
    ] as Array<[Record<string, unknown>, Partial<AwaySendsDeps>]>) {
      const h = stoppedHere(over, { peer: starts })
      expect((await h.post(body)).status, JSON.stringify(body)).toBe(202)
      expect(h.calls.map((c) => c.kind), JSON.stringify(body)).toEqual(['hold'])
    }
    // Forced, a quiet note wakes: started.
    const forced = stoppedHere({}, { peer: starts })
    await forced.post({ to: 'tc', text: 'fyi', wake: false, force: true })
    expect(forced.calls).toEqual([expect.objectContaining({ kind: 'send', resume: true })])
  })

  it('what the Mac would refuse is refused before anything starts', async () => {
    const complete = stoppedHere({ task: async (id: string) => ({ id, title: 'T', phase: id === 'tc' ? 'COMPLETE' : 'IN_PROGRESS' }) as never }, { peer: starts })
    expect((await complete.post({ to: 'tc', text: 'again' })).body.error).toMatchObject({ code: 'target_complete' })
    const retired = stoppedHere({ retiredLead: async (_from, to) => (to === 'tc' ? { successor: 'td', title: 'New lead' } as never : null) }, { peer: starts })
    expect((await retired.post({ to: 'tc', text: 'take this' })).body.error).toBeTruthy()
    expect([...complete.calls, ...retired.calls]).toEqual([])
  })

  it('while the Mac answers nothing changes: the send is its own', async () => {
    const h = stoppedHere({ leaderAnswers: () => true }, { peer: starts })
    expect((await h.post({ to: 'tc', text: 'take this' })).body.error).toMatchObject({ code: 'needs_leader', why: 'server_delivers' })
    expect(h.calls).toEqual([])
  })

  it('an answer whose asker is stopped here starts it, with no relay; the one it does not start is held', async () => {
    const h = stoppedHere({}, { peer: starts, pending: rows('rq-0a0a0a0a0a0a') })
    expect((await h.post({ in_reply_to: 'rq-0a0a0a0a0a0a', text: 'the answer' })).body).toMatchObject({ delivery: 'queued', resumed: true, repliedTo: 'rq-0a0a0a0a0a0a', targetSessionId: C })
    expect(h.calls).toEqual([expect.objectContaining({ kind: 'reply', resume: true, toSessionId: C })])
    const none = stoppedHere({}, { peer: startsNone, pending: rows('rq-0b0b0b0b0b0b') })
    expect((await none.post({ in_reply_to: 'rq-0b0b0b0b0b0b', text: 'the answer' })).status).toBe(202)
    expect(none.calls.map((c) => [c.kind, c.relay ?? false])).toEqual([['reply', false], ['hold', false]])
  })
})
