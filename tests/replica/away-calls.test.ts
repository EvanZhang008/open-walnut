/**
 * This host's own agent_memory_write, human_inbox_send and trigger calls while the Mac is away
 * (replica/away-calls.ts, away-triggers.ts; task B): decided here with the copies and the Mac's
 * rules, sent to the daemon as one `follower.op` (whose records offline-follower-calls.test.ts
 * holds equal to the daemon's own), the daemon's answer passed on for the op to print. A phone
 * or a browser keeps its needs_leader answer (route-table.ts: these rows have `localAway` only).
 */
import { describe, expect, it } from 'vitest'
import type { Request, Response } from 'express'
import { awayCalls, callIdOfWrite, type AwayCallsDeps } from '../../src/replica/away-calls.js'
import { awayTriggers, keptHereTriggerIds, mergeHereTriggers, type AwayTriggersDeps, type HereTrigger } from '../../src/replica/away-triggers.js'
import type { ReplicaWrite, ReplicaWriteResult } from '../../src/replica/dispatch.js'
import { OFFLINE_HEADER } from '../../src/replica/dispatch.js'
import type { WriteActor } from '../../src/replica/write-port.js'
import { classify } from '../../src/replica/route-table.js'
import { writeOpId } from '../../src/lib/op-call-id.js'
import { createLetterCheck } from '../../src/core/human-inbox/letter-check.js'
import { awayAnswer } from '../../src/ops/outcome.js'

const SESSION: WriteActor = { kind: 'session', sid: 'aaaaaaaa-1111-4111-8111-111111111111' }
const JOB: WriteActor = { kind: 'plugin-job', plugin: 'acme', job: 'sync' }
const TASKS: Record<string, Record<string, unknown>> = {
  'mtask-lead-0001': { id: 'mtask-lead-0001', title: 'Lead', phase: 'IN_PROGRESS', project: 'Acme' },
  'mtask-done-0002': { id: 'mtask-done-0002', title: 'Done work', phase: 'COMPLETE', project: 'Acme' },
}
const findTask = async (ref: string) => {
  if (ref === 'mtask') throw new Error('Ambiguous ID prefix "mtask"')
  const hit = Object.values(TASKS).find((t) => t.id === ref || String(t.id).startsWith(ref))
  return hit ? { ...hit, id: String(hit.id) } : null
}

interface Sent { op: string; args: Record<string, unknown>; base?: unknown; actor?: WriteActor }

function run(handler: (req: Request, res: Response, next: () => void) => void, req: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ status: number; body: any } | 'next'> {
  return new Promise((resolve) => {
    const out: Record<string, string> = { ...headers }
    let status = 0
    const res = {
      headersSent: false,
      getHeader: (k: string) => out[k],
      setHeader: (k: string, v: string) => { out[k] = v },
      status(s: number) { status = s; return this },
      json(b: unknown) { resolve({ status, body: b }); return this },
    } as unknown as Response
    handler({ headers: {}, query: {}, ...req } as unknown as Request, res, () => resolve('next'))
  })
}

function write(opId: string, sent: Sent[], reply: ReplicaWriteResult = { kind: 'applied', reply: { queued: true, offline: true, outcome: 'Saved on this host.', next: 'Nothing else is required.', appendMs: 1, appendCpuMs: 1, appendProcessCpuMs: 1, appendIo: { blocks: 2, flushes: 1, sleeps: 0 } } }, raw = ''): ReplicaWrite {
  return {
    opId, away: 'host-write', raw: Buffer.from(raw),
    submit: async (op, args, base, actor) => { sent.push({ op, args, base, actor }); return reply },
    call: async () => ({ kind: 'refused', code: 'internal', message: 'not used' }),
  }
}

function calls(actor: WriteActor | null = SESSION, over: Partial<AwayCallsDeps> = {}) {
  const check = createLetterCheck()
  return awayCalls({ actorOf: () => actor, findTask, letters: { opArgs: (a) => check.opArgs(a), shape: (a) => check.shape(a) }, log: () => {}, ...over })
}

describe('route table: these calls are this host\'s own, a device keeps needs_leader', () => {
  it.each([
    ['PUT', '/api/v1/tasks/mtask-lead-0001/agent-memory'], ['PUT', '/api/v1/tasks/mtask-lead-0001/memory-files/notes.md'],
    ['POST', '/api/v1/human-inbox'], ['POST', '/api/v1/routines/trigger'], ['POST', '/api/v1/routines/check-test'],
    ['PATCH', '/api/v1/routines/mabc-0001'], ['DELETE', '/api/v1/routines/mabc-0001'],
  ])('%s %s', (method, p) => {
    const d = classify(method, p)
    expect(d.row?.localAway).toBe('host-write')
    expect(d.away).toBe('needs-leader')
    expect(d.row?.pattern.includes('*')).toBe(false)
  })

  it('the console\'s routine routes keep their answer: no local rule', () => {
    expect(classify('PATCH', '/api/routines/mabc-0001').row?.localAway).toBeUndefined()
    expect(classify('DELETE', '/api/cron/mabc-0001').row?.localAway).toBeUndefined()
  })
})

describe('agent_memory_write here', () => {
  const CALL = 'oc-MemoryCall_0001'

  it('the call id rides out of the self-call\'s op id only when it is that call\'s first write to that route', () => {
    const p = '/tasks/mtask-lead-0001/agent-memory'
    expect(callIdOfWrite(writeOpId(CALL, 'PUT', p, 0), 'PUT', p)).toBe(CALL)
    expect(callIdOfWrite(writeOpId(CALL, 'PUT', p, 1), 'PUT', p)).toBe('')
    expect(callIdOfWrite(writeOpId(CALL, 'PUT', '/tasks/other/agent-memory', 0), 'PUT', p)).toBe('')
    expect(callIdOfWrite('op-minted-1234', 'PUT', p)).toBe('')
  })

  it('an append goes to the daemon with the task named, and its answer is the op\'s', async () => {
    const sent: Sent[] = []
    const opId = writeOpId(CALL, 'PUT', '/tasks/mtask-lead-0001/agent-memory', 0)
    const r = await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/agent-memory', body: { content: 'note', mode: 'append' }, replicaWrite: write(opId, sent) })
    expect(r).toEqual({ status: 200, body: { queued: true, offline: true, outcome: 'Saved on this host.', next: 'Nothing else is required.' } })
    expect(sent).toEqual([{ op: 'agent_memory_write', args: { task: 'mtask-lead-0001', content: 'note', callId: CALL }, base: undefined, actor: SESSION }])
    // The op prints it as it came.
    expect(awayAnswer(r !== 'next' ? r.body : null)).not.toBeNull()
  })

  it('a prefix names the task; an id this copy lacks is taken as it is; any other name is held for the Mac', async () => {
    const sent: Sent[] = []
    await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-lead/agent-memory', body: { content: 'a' }, replicaWrite: write('op-a1', sent) })
    await run(calls(), { method: 'PUT', path: '/v1/tasks/mowner-zz-0099/agent-memory', body: { content: 'b' }, replicaWrite: write('op-a2', sent) })
    await run(calls(), { method: 'PUT', path: '/v1/tasks/the%20lead/agent-memory', body: { content: 'c' }, replicaWrite: write('op-a3', sent) })
    expect(sent.map((s) => s.args)).toEqual([
      { task: 'mtask-lead-0001', content: 'a' }, { task: 'mowner-zz-0099', content: 'b' }, { task: 'the lead', content: 'c', held: true },
    ])
  })

  it('a memory folder note goes as a note of its task (held for its op), from a session only', async () => {
    const sent: Sent[] = []
    const opId = writeOpId(CALL, 'PUT', '/tasks/mtask-lead-0001/memory-files/release-steps.md', 0)
    await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/memory-files/release-steps.md', body: { content: '# Steps' }, replicaWrite: write(opId, sent) })
    expect(sent[0]!.args).toEqual({ task: 'mtask-lead-0001', content: '# Steps', file: 'release-steps.md', callId: CALL })
    const job = await run(calls(JOB), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/memory-files/x.md', body: { content: 'x' }, replicaWrite: write('op-j', []) })
    expect(job).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'memory_file_changes_need_mac' } } })
  })

  it.each([
    ['a note name that is not one', '/v1/tasks/mtask-lead-0001/memory-files/notes.txt', { content: 'x' }, 400, 'bad_request'],
    ['one of Walnut\'s own files', '/v1/tasks/mtask-lead-0001/memory-files/fleet.md', { content: 'x' }, 409, 'walnut_file'],
    ['a note too long', '/v1/tasks/mtask-lead-0001/memory-files/long.md', { content: 'x'.repeat(20_001) }, 413, 'note_too_long'],
    ['a note to the shared folder', '/v1/tasks/_shared/memory-files/team.md', { content: 'x' }, 400, 'bad_request'],
  ])('a memory folder note the Mac would refuse (memory-folder.ts checkOwnNote) is refused here: %s', async (_label, p, body, status, code) => {
    const sent: Sent[] = []
    const r = await run(calls(), { method: 'PUT', path: p, body, replicaWrite: write('op-n', sent) })
    expect(r).toMatchObject({ status, body: { error: { code } } })
    expect(sent).toEqual([])
  })

  it('a memory folder note to a complete task is held, as the Mac writes it (only MEMORY.md is kept as it was)', async () => {
    const sent: Sent[] = []
    await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-done-0002/memory-files/wrap-up.md', body: { content: '# Done' }, replicaWrite: write('op-c', sent) })
    expect(sent.map((x) => x.args)).toEqual([{ task: 'mtask-done-0002', content: '# Done', file: 'wrap-up.md' }])
  })

  it.each([
    ['a replace (this host does not hold the file)', '/v1/tasks/mtask-lead-0001/agent-memory', { content: 'all', mode: 'replace' }, 503, 'needs_leader'],
    ['a completed task', '/v1/tasks/mtask-done-0002/agent-memory', { content: 'late' }, 409, 'task_complete'],
    ['an ambiguous prefix', '/v1/tasks/mtask/agent-memory', { content: 'x' }, 400, 'bad_request'],
    ['no content', '/v1/tasks/mtask-lead-0001/agent-memory', {}, 400, 'bad_request'],
  ])('refuses %s and sends nothing', async (_label, p, body, status, code) => {
    const sent: Sent[] = []
    const r = await run(calls(), { method: 'PUT', path: p, body, replicaWrite: write('op-r', sent) })
    expect(r).toMatchObject({ status, body: { error: { code } } })
    expect(sent).toEqual([])
  })

  it('the daemon\'s refusal is the route\'s; a device, or a request not routed away, is never handled here', async () => {
    const refused = await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/agent-memory', body: { content: 'x' }, replicaWrite: write('op-x', [], { kind: 'refused', code: 'needs_leader', message: 'older Mac', detail: { why: 'mac_too_old' } }) })
    expect(refused).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'mac_too_old' } } })
    const device = await run(calls({ kind: 'device', deviceId: 'dev-1' }), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/agent-memory', body: { content: 'x' }, replicaWrite: write('op-d', []) })
    expect(device).toMatchObject({ status: 503, body: { error: { code: 'needs_leader' } } })
    expect(await run(calls(), { method: 'PUT', path: '/v1/tasks/mtask-lead-0001/agent-memory', body: { content: 'x' } })).toBe('next')
  })
})

describe('human_inbox_send here', () => {
  const LETTER = { subject: 'CR 2 is ready', type: 'review', markdown: 'Please look', text: 'CR 2' }

  it('a letter the checks take goes whole to the daemon, answered 201 with the daemon\'s words', async () => {
    const sent: Sent[] = []
    const r = await run(calls(), { method: 'POST', path: '/v1/human-inbox', body: LETTER, replicaWrite: write('op-l1', sent, { kind: 'applied', reply: { letterId: 'lt-abc-123456', queued: true, offline: true, kind: 'letter', seq: 3, outcome: 'Saved.', next: 'Do not send it again.' } }) })
    expect(r).toMatchObject({ status: 201, body: { letterId: 'lt-abc-123456', queued: true } })
    expect(sent).toEqual([{ op: 'human_inbox_send', args: LETTER, base: undefined, actor: SESSION }])
  })

  it('a letter the store would refuse is refused here, and one over 1 MB needs the Mac; nothing sent', async () => {
    const sent: Sent[] = []
    const bad = await run(calls(), { method: 'POST', path: '/v1/human-inbox', body: { subject: 'Pick', type: 'action_required', markdown: 'x' }, replicaWrite: write('op-l2', sent) })
    expect(bad).toMatchObject({ status: 400, body: { error: { code: 'bad_request' } } })
    const big = await run(calls(), { method: 'POST', path: '/v1/human-inbox', body: LETTER, replicaWrite: write('op-l3', sent, undefined, 'x'.repeat(1024 * 1024 + 1)) })
    expect(big).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'needs_mac' } } })
    expect(sent).toEqual([])
  })

  it('an info letter the user did not ask for needs the Mac (it files or refuses it), nothing kept; one he asked for is kept', async () => {
    // 2026-11-21 real host run: it was saved here and refused unheard by the drain (info-letter-rule.ts).
    const INFO = { subject: 'Progress', type: 'info', markdown: 'Step 2 done', text: 'Step 2 done' }
    const sent: Sent[] = []
    const bySession = await run(calls(), { method: 'POST', path: '/v1/human-inbox', body: INFO, replicaWrite: write('op-i1', sent) })
    expect(bySession).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'needs_mac' } } })
    const byJob = await run(calls({ kind: 'plugin-job', plugin: 'acme', job: 'sync' }), { method: 'POST', path: '/v1/human-inbox', body: INFO, replicaWrite: write('op-i2', sent) })
    expect(byJob).toMatchObject({ status: 503, body: { error: { code: 'needs_leader' } } })
    expect(sent).toEqual([])
    const asked = await run(calls(), { method: 'POST', path: '/v1/human-inbox', body: { ...INFO, user_asked: true }, replicaWrite: write('op-i3', sent) })
    expect(asked).toMatchObject({ status: 201 })
    expect(sent.map((x) => x.op)).toEqual(['human_inbox_send'])
  })
})

describe('triggers here', () => {
  const HERE: HereTrigger[] = [
    { id: 'mhere-made-01', state: 'armed', created: true, description: 'Made here.', def: { id: 'mhere-made-01', name: 'Made here', everyMs: 300_000, check: { run: 'bash a.sh', timeoutSeconds: 30 }, deliver: { taskId: 'mtask-lead-0001', prompt: 'Go' } }, status: { nextRunAtMs: 1_000 } },
    { id: 'mcopy-paused-1', state: 'paused', def: { id: 'mcopy-paused-1', name: 'Paused here', everyMs: 60_000, check: { run: 'bash b.sh' } } },
    { id: 'mcopy-gone-01', state: 'deleted', def: { id: 'mcopy-gone-01', name: 'Gone', everyMs: 60_000, check: { run: 'bash c.sh' } } },
  ]
  const COPY = [
    { id: 'mcopy-paused-1', name: 'Paused here', description: 'From the Mac.', enabled: true, check: { run: 'bash b.sh' }, state: { lastCheck: { outcome: 'quiet' } } },
    { id: 'mcopy-gone-01', name: 'Gone', enabled: true, check: { run: 'bash c.sh' } },
    { id: 'mcopy-other-1', name: 'Another host\'s', enabled: true, check: { run: 'bash d.sh', host: 'other-box' } },
  ]

  function triggers(over: Partial<AwayTriggersDeps> = {}, actor: WriteActor | null = SESSION) {
    const requests: Array<{ cmd: string; params: Record<string, unknown> }> = []
    const h = awayTriggers({
      // In these cases a session or plugin job actor comes only with the in-process credential (write-actor.ts).
      actorOf: () => actor, ownCall: () => actor !== null && actor.kind !== 'device', hostKey: 'devbox', capabilities: () => ['follower-triggers-v1'],
      request: async (cmd, params) => {
        requests.push({ cmd, params })
        if (cmd === 'follower.triggers') return { ok: true, host: 'devbox', triggers: typeof params.id === 'string' ? HERE.filter((t) => t.id === params.id) : HERE }
        return { ok: true, result: { parsed: { fire: false }, wouldFire: false }, offline: true, outcome: 'The script parsed and would NOT fire right now.', next: 'Arm it.' }
      },
      findTask, session: async () => ({ taskId: 'mtask-lead-0001', cwd: '/work/lead' }),
      copyJobs: async () => COPY, label: (i) => String(i.name ?? i.description).slice(0, 48), now: () => 5_000, log: () => {},
      ...over,
    })
    return { h, requests }
  }

  it('the list is the copy with this host\'s triggers over it: made here added, paused here paused, deleted here gone', () => {
    const jobs = mergeHereTriggers(COPY, HERE, 'devbox', true, 5_000)
    expect(jobs.map((j) => [j.id, j.enabled])).toEqual([['mcopy-paused-1', false], ['mcopy-other-1', true], ['mhere-made-01', true]])
    expect(jobs[0]).toMatchObject({ description: 'From the Mac.', state: { lastCheck: { outcome: 'quiet' }, pausedAtMs: 5_000 } })
    expect(jobs[2]).toMatchObject({
      queued: true, name: 'Made here', description: 'Made here.', schedule: { kind: 'every', everyMs: 300_000 },
      check: { run: 'bash a.sh', host: 'devbox', timeoutSeconds: 30 }, executor: { type: 'session', config: { target: 'mtask-lead-0001', prompt: 'Go' } }, state: { nextRunAtMs: 1_000 },
    })
    expect(mergeHereTriggers(COPY, HERE, 'devbox', false, 5_000).map((j) => j.id)).toEqual(['mcopy-other-1', 'mhere-made-01'])
  })

  it('fires this host delivered that the Mac has not counted yet are counted in the list', () => {
    const fired: HereTrigger = { ...HERE[0]!, status: { nextRunAtMs: 1_000, pendingFires: 1 } }
    const counted = { id: fired.id, name: 'Made here', state: { fireCount: 2 } }
    expect(((mergeHereTriggers([], [fired], 'devbox', true, 5_000)[0]!.state) as { fireCount?: number }).fireCount).toBe(1)
    expect(((mergeHereTriggers([counted], [fired], 'devbox', true, 5_000)[0]!.state) as { fireCount?: number }).fireCount).toBe(3)
  })

  it('GET /v1/routines and /v1/routines/:id answer merged only for this host\'s own call routed away', async () => {
    const { h } = triggers()
    const away = { [OFFLINE_HEADER]: '1' }
    const list = await run(h, { method: 'GET', path: '/v1/routines', query: { includeDisabled: 'true' } }, away)
    expect(list !== 'next' && list.body.jobs.map((j: { id: string }) => j.id)).toEqual(['mcopy-paused-1', 'mcopy-other-1', 'mhere-made-01'])
    expect(await run(h, { method: 'GET', path: '/v1/routines/mhere-made-01' }, away)).toMatchObject({ status: 200, body: { job: { id: 'mhere-made-01', enabled: true } } })
    expect(await run(h, { method: 'GET', path: '/v1/routines/mcopy-gone-01' }, away)).toMatchObject({ status: 404 })
    // Not this host's: the copy's own route answers.
    expect(await run(h, { method: 'GET', path: '/v1/routines/mcopy-other-1' }, away)).toBe('next')
    expect(await run(h, { method: 'GET', path: '/v1/routines/status' }, away)).toBe('next')
    expect(await run(h, { method: 'GET', path: '/v1/routines' })).toBe('next')
    expect(await run(triggers({ capabilities: () => [] }).h, { method: 'GET', path: '/v1/routines' }, away)).toBe('next')
    expect(await run(triggers({}, { kind: 'device', deviceId: 'dev-1' }).h, { method: 'GET', path: '/v1/routines' }, away)).toBe('next')
  })

  // 2026-12-11: a trigger check's `walnut tools call trigger_list` names no session and no plugin
  // job, so it has no actor; its list went to the companion and came back 401 while the Mac was away.
  it('this host\'s own call with no actor (a trigger check, a script) reads the merged list too; a write still needs an actor', async () => {
    const own = triggers({ ownCall: () => true }, null)
    const away = { [OFFLINE_HEADER]: '1' }
    const list = await run(own.h, { method: 'GET', path: '/v1/routines', query: { includeDisabled: 'true' } }, away)
    expect(list !== 'next' && list.body.jobs.map((j: { id: string }) => j.id)).toEqual(['mcopy-paused-1', 'mcopy-other-1', 'mhere-made-01'])
    expect(await run(own.h, { method: 'GET', path: '/v1/routines/mhere-made-01' }, away)).toMatchObject({ status: 200, body: { job: { id: 'mhere-made-01' } } })
    // Not routed away, or not this host's own call: the route as before.
    expect(await run(own.h, { method: 'GET', path: '/v1/routines' })).toBe('next')
    expect(await run(triggers({ ownCall: () => false }, null).h, { method: 'GET', path: '/v1/routines' }, away)).toBe('next')
    expect(await run(triggers({}, null).h, { method: 'GET', path: '/v1/routines' }, away)).toBe('next')
    // A write with no actor is the Mac's, nothing sent.
    const sent: Sent[] = []
    const r = await run(own.h, { method: 'DELETE', path: '/v1/routines/mhere-made-01', replicaWrite: write('op-own-del-1', sent) }, away)
    expect(r).toMatchObject({ status: 503, body: { error: { code: 'needs_leader' } } })
    expect(sent).toEqual([])
    expect(own.requests.filter((q) => q.cmd !== 'follower.triggers')).toEqual([])
  })

  it('a create is decided here (target, folder, label, park) and sent whole', async () => {
    const { h } = triggers()
    const sent: Sent[] = []
    const r = await run(h, { method: 'POST', path: '/v1/routines/trigger', body: { run: ' bash a.sh ', prompt: 'Go', description: 'Checks  it.', every: '5m', wait: true, wait_until: '2h' }, replicaWrite: write('op-c1', sent) })
    expect(r).toMatchObject({ status: 201 })
    expect(sent).toEqual([{
      op: 'trigger_create', actor: SESSION, base: { phase: 'IN_PROGRESS', wait_until: 'unknown' },
      args: {
        run: 'bash a.sh', prompt: 'Go', description: 'Checks it.', name: 'Checks it.', everyMs: 300_000, taskId: 'mtask-lead-0001', cwd: '/work/lead',
        timeoutSeconds: 30, watches: null, own: true, park: { wait_until: new Date(5_000 + 2 * 3_600_000).toISOString() },
      },
    }])
  })

  it.each([
    ['a template', { template: 'slack:channel-message' }, 503, 'needs_leader'],
    ['an id', { id: 'mx-1', run: 'a', prompt: 'p', description: 'd', every: '5m' }, 400, 'bad_request'],
    ['another host', { host: 'other-box', run: 'a', prompt: 'p', description: 'd', every: '5m' }, 503, 'needs_leader'],
    ['a check too often', { run: 'a', prompt: 'p', description: 'd', every: '5s' }, 400, 'bad_request'],
    ['a description too long', { run: 'a', prompt: 'p', description: 'd'.repeat(601), every: '5m' }, 400, 'bad_request'],
    ['a bad watch', { run: 'a', prompt: 'p', description: 'd', every: '5m', watches: 'everything' }, 400, 'bad_request'],
    ['a completed task', { run: 'a', prompt: 'p', description: 'd', every: '5m', session: 'mtask-done-0002' }, 400, 'bad_request'],
    ['a task this copy lacks', { run: 'a', prompt: 'p', description: 'd', every: '5m', session: 'mnope-0000-1' }, 503, 'needs_leader'],
  ])('a create with %s is refused, nothing sent', async (_l, body, status, code) => {
    const { h } = triggers()
    const sent: Sent[] = []
    expect(await run(h, { method: 'POST', path: '/v1/routines/trigger', body, replicaWrite: write('op-c2', sent) })).toMatchObject({ status, body: { error: { code } } })
    expect(sent).toEqual([])
  })

  it('pause and resume are PATCH {enabled} alone (any other change is trigger_update: away-trigger-update.test.ts); delete is DELETE', async () => {
    const { h } = triggers()
    const sent: Sent[] = []
    await run(h, { method: 'PATCH', path: '/v1/routines/mhere-made-01', body: { enabled: false }, replicaWrite: write('op-p', sent) })
    await run(h, { method: 'PATCH', path: '/v1/routines/mhere-made-01', body: { enabled: true }, replicaWrite: write('op-r', sent) })
    await run(h, { method: 'DELETE', path: '/v1/routines/mhere-made-01', body: {}, replicaWrite: write('op-d', sent) })
    expect(sent.map((s) => [s.op, s.args])).toEqual([['trigger_pause', { id: 'mhere-made-01' }], ['trigger_resume', { id: 'mhere-made-01' }], ['trigger_delete', { id: 'mhere-made-01' }]])
    const update = await run(h, { method: 'PATCH', path: '/v1/routines/mhere-made-01', body: { schedule: { kind: 'every', everyMs: 60_000 } }, replicaWrite: write('op-u', sent) })
    expect(update).toMatchObject({ status: 200 })
    expect(sent[3]).toMatchObject({ op: 'trigger_update', args: { id: 'mhere-made-01', args: { id: 'mhere-made-01', every: 60_000 }, on: true } })
    const job = await run(triggers({}, JOB).h, { method: 'DELETE', path: '/v1/routines/mhere-made-01', body: {}, replicaWrite: write('op-j', sent) })
    expect(job).toMatchObject({ status: 503 })
    const jobUpdate = await run(triggers({}, JOB).h, { method: 'PATCH', path: '/v1/routines/mhere-made-01', body: { name: 'x' }, replicaWrite: write('op-ju', sent) })
    expect(jobUpdate).toMatchObject({ status: 503 })
    expect(sent).toHaveLength(4)
  })

  describe('a trigger of a task the Mac keeps local (kept-local-calls.ts)', () => {
    const KEPT = { tasks: new Set(['mkept-task-01']), sessions: new Set(['mkept-sess-0001']) }
    const OWN: HereTrigger[] = [
      ...HERE,
      // Delivers to the kept task (one of its sessions runs here), and one the routines copy withheld.
      { id: 'mkept-deliv-1', state: 'armed', def: { id: 'mkept-deliv-1', name: 'Appraisal watch', everyMs: 60_000, check: { run: 'bash k.sh' }, deliver: { taskId: 'mkept-task-01', prompt: 'private words' } } },
      { id: 'mkept-held-01', state: 'armed', def: { id: 'mkept-held-01', name: 'Withheld', everyMs: 60_000, check: { run: 'bash w.sh' } } },
    ]
    const kept = (over: Partial<AwayTriggersDeps> = {}) => {
      const requests: Array<{ cmd: string; params: Record<string, unknown> }> = []
      const h = awayTriggers({
        actorOf: () => SESSION, ownCall: () => true, hostKey: 'devbox', capabilities: () => ['follower-triggers-v1'],
        request: async (cmd, params) => {
          requests.push({ cmd, params })
          if (cmd === 'follower.triggers') return { ok: true, host: 'devbox', triggers: typeof params.triggerId === 'string' ? OWN.filter((t) => t.id === params.triggerId) : OWN }
          return { ok: true, result: { parsed: { fire: false } } }
        },
        findTask, session: async () => ({ taskId: 'mtask-lead-0001', cwd: '/work/lead' }),
        copyJobs: async () => COPY, label: (i) => String(i.name ?? i.description), now: () => 5_000, log: () => {},
        localTasks: async () => KEPT, ...over,
      })
      return { h, requests }
    }
    const away = { [OFFLINE_HEADER]: '1' }

    it('is in no list here: one delivering to it, one the copy withheld; a trigger made here or in the copy still shows', async () => {
      expect([...keptHereTriggerIds(OWN, new Set(COPY.map((j) => j.id)), KEPT)].sort()).toEqual(['mkept-deliv-1', 'mkept-held-01'])
      // No routines copy kept here: only the target says it.
      expect([...keptHereTriggerIds(OWN, null, KEPT)]).toEqual(['mkept-deliv-1'])
      expect(keptHereTriggerIds(OWN, new Set(), { tasks: new Set(), sessions: new Set() }).size).toBe(0)
      for (const includeDisabled of ['true', 'false']) {
        const list = await run(kept().h, { method: 'GET', path: '/v1/routines', query: { includeDisabled } }, away)
        const ids = list !== 'next' ? list.body.jobs.map((j: { id: string }) => j.id) : []
        expect(ids).not.toContain('mkept-deliv-1')
        expect(ids).not.toContain('mkept-held-01')
        expect(ids).toContain('mhere-made-01')
        expect(JSON.stringify(list)).not.toContain('private words')
      }
      expect(await run(kept().h, { method: 'GET', path: '/v1/routines/mkept-deliv-1' }, away)).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local', why: 'task_kept_local' } } })
    })

    it('a pause, resume, delete or test naming it is refused, nothing sent; another trigger goes as before', async () => {
      const sent: Sent[] = []
      const { h, requests } = kept()
      for (const req of [
        { method: 'PATCH', path: '/v1/routines/mkept-deliv-1', body: { enabled: false } },
        { method: 'PATCH', path: '/v1/routines/mkept-held-01', body: { enabled: true } },
        { method: 'DELETE', path: '/v1/routines/mkept-deliv-1', body: {} },
        { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash k.sh' }, id: 'mkept-deliv-1' } },
      ]) {
        const r = await run(h, { ...req, replicaWrite: write('op-k', sent) })
        expect(r, `${req.method} ${req.path}`).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local' } } })
        expect(r !== 'next' && String(r.body.error.message)).toMatch(/Nothing was done or saved; run it again once your Mac is back/)
      }
      expect(sent).toEqual([])
      expect(requests.some((x) => x.cmd === 'follower.trigger.test')).toBe(false)
      await run(h, { method: 'PATCH', path: '/v1/routines/mhere-made-01', body: { enabled: false }, replicaWrite: write('op-p', sent) })
      expect(sent.map((x) => x.op)).toEqual(['trigger_pause'])
    })

    // 2026-12-12: a kept-local task's session could not stop its own trigger while the Mac was away;
    // the trigger went on firing into it until the Mac was back.
    it('its own session reads, pauses, resumes, changes, tests and deletes its own trigger here, as any trigger this host runs', async () => {
      const LIST = { tasks: new Set(['mkept-task-01', 'mkept-task-02']), sessions: new Set(['mkept-sess-0001', 'mkept-sess-0002']), taskOf: new Map([['mkept-sess-0001', 'mkept-task-01'], ['mkept-sess-0002', 'mkept-task-02']]) }
      const mine: WriteActor = { kind: 'session', sid: 'mkept-sess-0001' }
      const capped = OWN.map((t) => (t.id === 'mkept-deliv-1' ? { ...t, def: { ...t.def, limits: { maxFiresPerDay: 12 } } } : t))
      const over: Partial<AwayTriggersDeps> = {
        actorOf: () => mine, localTasks: async () => LIST,
        // This host holds no row of a kept-local task's session.
        session: async () => null,
      }
      const requests: Array<{ cmd: string; params: Record<string, unknown> }> = []
      const { h } = kept({
        ...over,
        request: async (cmd, params) => {
          requests.push({ cmd, params })
          if (cmd === 'follower.triggers') return { ok: true, host: 'devbox', triggers: typeof params.triggerId === 'string' ? capped.filter((t) => t.id === params.triggerId) : capped }
          return { ok: true, result: { parsed: { fire: false }, wouldFire: false }, offline: true }
        },
      })
      const sent: Sent[] = []
      // The read before a pause: the trigger as this host runs it (no copy holds its row).
      const read = await run(h, { method: 'GET', path: '/v1/routines/mkept-deliv-1' }, away)
      expect(read).toMatchObject({ status: 200, body: { job: {
        id: 'mkept-deliv-1', name: 'Appraisal watch', enabled: true, schedule: { kind: 'every', everyMs: 60_000 },
        check: { run: 'bash k.sh', host: 'devbox', maxFiresPerDay: 12 }, executor: { type: 'session', config: { target: 'mkept-task-01' } },
      } } })
      expect(await run(h, { method: 'PATCH', path: '/v1/routines/mkept-deliv-1', body: { enabled: false }, replicaWrite: write('op-kp', sent) })).toMatchObject({ status: 200 })
      expect(await run(h, { method: 'PATCH', path: '/v1/routines/mkept-deliv-1', body: { enabled: true }, replicaWrite: write('op-kr', sent) })).toMatchObject({ status: 200 })
      expect(await run(h, { method: 'PATCH', path: '/v1/routines/mkept-deliv-1', body: { schedule: { kind: 'every', everyMs: 120_000 } }, replicaWrite: write('op-ku', sent) })).toMatchObject({ status: 200 })
      const tested = await run(h, { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash k.sh', cwd: '/work/k' }, id: 'mkept-deliv-1' }, replicaWrite: write('op-kt', sent) })
      expect(tested).toMatchObject({ status: 200, body: { offline: true, result: { wouldFire: false } } })
      expect(await run(h, { method: 'DELETE', path: '/v1/routines/mkept-deliv-1', body: {}, replicaWrite: write('op-kd', sent) })).toMatchObject({ status: 200 })
      // The same records any trigger this host runs gets: the Mac replays them (offline-handover.ts).
      expect(sent.map((x) => [x.op, x.actor])).toEqual([['trigger_pause', mine], ['trigger_resume', mine], ['trigger_update', mine], ['trigger_delete', mine]])
      expect(sent.filter((x) => x.op !== 'trigger_update').map((x) => x.args)).toEqual([{ id: 'mkept-deliv-1' }, { id: 'mkept-deliv-1' }, { id: 'mkept-deliv-1' }])
      // The change: only the interval to replay, and the def it runs meanwhile keeps its target, prompt and fire budget.
      expect(sent[2]!.args).toMatchObject({
        id: 'mkept-deliv-1', args: { id: 'mkept-deliv-1', every: 120_000 }, on: true,
        def: { id: 'mkept-deliv-1', everyMs: 120_000, check: { run: 'bash k.sh' }, limits: { maxFiresPerDay: 12 }, deliver: { taskId: 'mkept-task-01', prompt: 'private words' } },
      })
      expect(Object.keys((sent[2]!.args as { args: object }).args).sort()).toEqual(['every', 'id'])
      // The test writes nothing: no op sent, the check run once on this host against that trigger's seen items.
      expect(requests.filter((x) => x.cmd === 'follower.trigger.test')).toEqual([{ cmd: 'follower.trigger.test', params: { actor: mine, args: { run: 'bash k.sh', cwd: '/work/k', id: 'mkept-deliv-1' } } }])
      // No list shows it, its own session's neither.
      const list = await run(h, { method: 'GET', path: '/v1/routines', query: { includeDisabled: 'true' } }, away)
      expect(list !== 'next' && list.body.jobs.map((j: { id: string }) => j.id)).not.toContain('mkept-deliv-1')
    })

    it('not its own stays refused, nothing sent: another kept task\'s session, a session this host\'s list holds under no task, and the trigger the copy withheld', async () => {
      const LIST = { tasks: new Set(['mkept-task-01', 'mkept-task-02']), sessions: new Set(['mkept-sess-0001', 'mkept-sess-0002']), taskOf: new Map([['mkept-sess-0001', 'mkept-task-01'], ['mkept-sess-0002', 'mkept-task-02']]) }
      const sent: Sent[] = []
      const all = (id: string) => [
        { method: 'PATCH', path: `/v1/routines/${id}`, body: { enabled: false } },
        { method: 'PATCH', path: `/v1/routines/${id}`, body: { enabled: true } },
        { method: 'PATCH', path: `/v1/routines/${id}`, body: { schedule: { kind: 'every', everyMs: 120_000 } } },
        { method: 'DELETE', path: `/v1/routines/${id}`, body: {} },
        { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash k.sh' }, id } },
      ]
      const cases: Array<[string, Partial<AwayTriggersDeps>, string]> = [
        ['another kept task\'s session', { actorOf: () => ({ kind: 'session', sid: 'mkept-sess-0002' }), localTasks: async () => LIST }, 'mkept-deliv-1'],
        ['a session of no kept task', { localTasks: async () => LIST }, 'mkept-deliv-1'],
        ['a list with no rows (which session is whose is unknown)', { actorOf: () => ({ kind: 'session', sid: 'mkept-sess-0001' }) }, 'mkept-deliv-1'],
        ['the trigger the copy withheld, which names no task here', { actorOf: () => ({ kind: 'session', sid: 'mkept-sess-0001' }), localTasks: async () => LIST }, 'mkept-held-01'],
      ]
      for (const [label, over, id] of cases) {
        const { h, requests } = kept(over)
        for (const req of all(id)) {
          const r = await run(h, { ...req, replicaWrite: write('op-kx', sent) })
          expect(r, `${label}: ${req.method} ${req.path}`).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local', why: 'task_kept_local' } } })
          expect(r !== 'next' && String(r.body.error.message), label).toBe('that trigger is not this session\'s own: it belongs to a task kept local on your Mac, so this host does not show or change it. Nothing was done or saved; run it again once your Mac is back.')
        }
        expect(await run(h, { method: 'GET', path: `/v1/routines/${id}` }, away), label).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local' } } })
        expect(requests.some((x) => x.cmd === 'follower.trigger.test'), label).toBe(false)
      }
      expect(sent).toEqual([])
    })

    /** Every call that names one trigger by id: a pause, a resume, a change, a delete and a test. */
    const byId = (id: string) => [
      { method: 'PATCH', path: `/v1/routines/${id}`, body: { enabled: false } },
      { method: 'PATCH', path: `/v1/routines/${id}`, body: { enabled: true } },
      { method: 'PATCH', path: `/v1/routines/${id}`, body: { schedule: { kind: 'every', everyMs: 120_000 } } },
      { method: 'DELETE', path: `/v1/routines/${id}`, body: {} },
      { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash k.sh' }, id } },
    ]
    const OWNED = { tasks: new Set(['mkept-task-01']), sessions: new Set(['mkept-sess-0001']), taskOf: new Map([['mkept-sess-0001', 'mkept-task-01']]) }

    // Review of 2026-12-12: a read that failed read as "no kept-local task's trigger", so under load any
    // session's pause, resume or delete could land on one. Not knowing whose it is is never "nobody's".
    it('whose the trigger is could not be read while a task is kept local: every call naming it is refused to be tried again, nothing written', async () => {
      const failing: Array<[string, Partial<AwayTriggersDeps>]> = [
        ['the list of this host\'s triggers timed out', { request: async (cmd) => { if (cmd === 'follower.triggers') throw new Error('follower.triggers timed out after 3000ms'); return { ok: true } } }],
        ['the list of this host\'s triggers answered a refusal', { request: async (cmd) => (cmd === 'follower.triggers' ? { ok: false, error: 'busy' } : { ok: true }) }],
        ['the list of kept ids could not be read', { localTasks: async () => { throw new Error('EIO: local-tasks.json') } }],
        ['the routines copy could not be read', { copyJobs: async () => { throw new Error('EIO: routines copy') } }],
      ]
      for (const [label, over] of failing) {
        // Whoever calls: a session of no kept task, and the kept task's own session.
        for (const sid of [SESSION.sid, 'mkept-sess-0001']) {
          const sent: Sent[] = []
          const asked: string[] = []
          const inner = over.request
          const { h } = kept({
            localTasks: async () => OWNED, actorOf: () => ({ kind: 'session', sid }), ...over,
            request: async (cmd, params, ms) => { asked.push(cmd); return inner ? inner(cmd, params, ms) : cmd === 'follower.triggers' ? { ok: true, triggers: OWN.filter((t) => t.id === params.triggerId) } : { ok: true } },
          })
          for (const req of byId('mkept-deliv-1')) {
            const r = await run(h, { ...req, replicaWrite: write('op-ur', sent) })
            const at = `${label}, ${sid}: ${req.method} ${req.path}`
            expect(r, at).toMatchObject({ status: 503, body: { error: { code: 'internal', why: 'kept_trigger_unread', retryAfter: 1 } } })
            expect(r !== 'next' && r.body.error.final, at).toBeUndefined()
            expect(r !== 'next' && String(r.body.error.message), at).toMatch(/could not read whose trigger that is.*nothing was done or changed\. Try again/)
          }
          // Nothing written: no op submitted, and the process manager asked only for its list.
          expect(sent, label).toEqual([])
          expect(asked.filter((c) => c !== 'follower.triggers'), label).toEqual([])
          // The read of that one trigger shows nothing either, and is not final.
          const read = await run(h, { method: 'GET', path: '/v1/routines/mkept-deliv-1' }, away)
          expect(read, `${label}, ${sid}: GET`).toMatchObject({ status: 503, body: { error: { code: 'internal' } } })
          if (!over.copyJobs) expect(read, `${label}, ${sid}: GET`).toMatchObject({ body: { error: { why: 'kept_trigger_unread' } } })
        }
      }
    })

    it('nothing kept local: a read that failed is as before (the pause is made, the read falls through)', async () => {
      const sent: Sent[] = []
      const { h } = kept({
        localTasks: async () => ({ tasks: new Set<string>(), sessions: new Set<string>() }),
        request: async (cmd) => { if (cmd === 'follower.triggers') throw new Error('follower.triggers timed out after 3000ms'); return { ok: true } },
      })
      expect(await run(h, { method: 'PATCH', path: '/v1/routines/mabc-0001', body: { enabled: false }, replicaWrite: write('op-e1', sent) })).toMatchObject({ status: 200 })
      expect(await run(h, { method: 'DELETE', path: '/v1/routines/mabc-0001', body: {}, replicaWrite: write('op-e2', sent) })).toMatchObject({ status: 200 })
      expect(sent.map((x) => x.op)).toEqual(['trigger_pause', 'trigger_delete'])
      expect(await run(h, { method: 'GET', path: '/v1/routines/mabc-0001' }, away)).toBe('next')
    })

    // The gateway keeps the session id of a caller whose process it could not read, marked unproven
    // (lib/caller-unproven.ts): such a caller only claims the session, so it is never the task's own.
    it('a caller its host could not prove, naming the kept task\'s own session: refused as anyone else, nothing sent; proven, it runs', async () => {
      const sent: Sent[] = []
      const mine = { actorOf: (): WriteActor => ({ kind: 'session', sid: 'mkept-sess-0001' }), localTasks: async () => OWNED }
      const { h, requests } = kept(mine)
      const unproven = { headers: { 'x-walnut-caller-unproven': '1' } }
      for (const req of byId('mkept-deliv-1')) {
        const r = await run(h, { ...req, ...unproven, replicaWrite: write('op-up', sent) })
        expect(r, `${req.method} ${req.path}`).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local', why: 'task_kept_local' } } })
        expect(r !== 'next' && String(r.body.error.message)).toMatch(/^that trigger is not this session's own/)
      }
      expect(await run(h, { method: 'GET', path: '/v1/routines/mkept-deliv-1', ...unproven }, away)).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local' } } })
      expect(sent).toEqual([])
      expect(requests.some((x) => x.cmd === 'follower.trigger.test')).toBe(false)
      // The same session, proven: its own trigger is paused and read here.
      expect(await run(h, { method: 'PATCH', path: '/v1/routines/mkept-deliv-1', body: { enabled: false }, replicaWrite: write('op-pr', sent) })).toMatchObject({ status: 200 })
      expect(sent.map((x) => x.op)).toEqual(['trigger_pause'])
      expect(await run(h, { method: 'GET', path: '/v1/routines/mkept-deliv-1' }, away)).toMatchObject({ status: 200, body: { job: { id: 'mkept-deliv-1' } } })
    })

    it('a create for it is refused here, nothing sent', async () => {
      const sent: Sent[] = []
      const body = { run: 'a', prompt: 'p', description: 'd', every: '5m', session: 'mkept-task-01' }
      expect(await run(kept().h, { method: 'POST', path: '/v1/routines/trigger', body, replicaWrite: write('op-kc', sent) })).toMatchObject({ status: 409, body: { error: { code: 'task_kept_local' } } })
      const own = kept({ session: async () => ({ taskId: 'mkept-task-01', cwd: '/work/k' }) })
      expect(await run(own.h, { method: 'POST', path: '/v1/routines/trigger', body: { ...body, session: undefined }, replicaWrite: write('op-kc2', sent) })).toMatchObject({ status: 409 })
      expect(sent).toEqual([])
    })
  })

  it('a test runs once through follower.trigger.test in the caller\'s folder; a running test\'s id and an older daemon need the Mac', async () => {
    const { h, requests } = triggers()
    const r = await run(h, { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash a.sh', timeoutSeconds: 20 }, id: 'mhere-made-01' }, replicaWrite: write('op-t', []) })
    expect(r).toMatchObject({ status: 200, body: { offline: true, result: { wouldFire: false } } })
    expect(requests).toEqual([{ cmd: 'follower.trigger.test', params: { actor: SESSION, args: { run: 'bash a.sh', cwd: '/work/lead', timeoutSeconds: 20, id: 'mhere-made-01' } } }])
    expect(await run(h, { method: 'POST', path: '/v1/routines/check-test', body: { testId: 'tt_1' }, replicaWrite: write('op-t2', []) })).toMatchObject({ status: 503 })
    const old = await run(triggers({ capabilities: () => [] }).h, { method: 'POST', path: '/v1/routines/check-test', body: { check: { run: 'bash a.sh' } }, replicaWrite: write('op-t3', []) })
    expect(old).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'daemon_needs_upgrade' } } })
  })
})
