/**
 * The cloud companion as its own machine's Walnut server (src/core/leader/companion-own-server.ts):
 * what the switch must not change, and what a call it newly takes must never do.
 *
 *   - every op its gateway takes from any host (takenFromEveryHost) ends the same with the switch on as
 *     with it off: the approval ops, a watch and a Brief go through routes no other host's server serves;
 *   - a refused write is told as "nothing taken" only where that is known (each refusal: tests/core/backup-gateway-own-machine.test.ts);
 *   - a field the primary never takes from here refuses the whole write, through `api` too;
 *   - a task's sessions are all of them or none, and an old one (archived, or stopped long ago) is read by
 *     its id, a local task's too.
 *
 * Real: the server (cloud mode), its backup leader, the bridge, the gateway, the op registry, the
 * routes and the copies' stores. The machine's process manager is a stand-in (helpers/led-asks-host.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-own-parity', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { createDevice } from '../../src/core/device-auth.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { LEADER_OPS, ROUTED_OPS, takenFromEveryHost } from '../../src/core/leader/backup-gateway.js'
import { LED_ASK_OPS } from '../../src/core/leader/led-asks-gateway.js'
import { LED_ASK_JOURNAL_KIND } from '../../src/core/approvals/led-asks.js'
import { COMPANION_FIELDS_KIND } from '../../src/core/offline-merge/companion-task-fields.js'
import { OWN_MACHINE_EXPERIMENT } from '../../src/core/leader/companion-own-server.js'
import { CONFIG_KIND, configFollower } from '../../src/core/replication/kinds/config.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { companionHostReplicaCommand } from '../../src/core/companion-host-replica.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { sha12 } from '../../src/core/replication/kind.js'
import { CALLER_PROOF_CAPABILITY } from '../../src/providers/gateway-core.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost, type LedReply } from '../helpers/led-asks-host.js'

const SID = (n: number) => `11111111-2222-4333-8444-5555555558${String(n).padStart(2, '0')}`
const BOX_SID = SID(1), FAR_SID = SID(2), OLD_SID = SID(3), QUIET_OLD = SID(4), QUIET_LONG_AGO = SID(5)
const now = new Date(Date.now() - 60_000).toISOString()
const LONG_AGO = '2026-08-01T08:00:00.000Z'
const OLD_WORDS = 'The quiet beds come last'
let port = 0, phone = ''
let mine = '', far = '', quiet = ''
let box: FakeLedHost
const sockets = new Set<WebSocket>()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function fill(kind: { key(r: never): string; hash(r: never): string }, f: { sync(x: never): Promise<unknown>; put(x: never): Promise<unknown> }, rows: unknown[]): Promise<void> {
  await f.sync({ entries: rows.map((r) => ({ k: kind.key(r as never), h: kind.hash(r as never) })), asOf: Date.now() } as never)
  expect(await f.put({ rows, last: true } as never)).toMatchObject({ ok: true })
}
const turn = (on: boolean, more: Record<string, boolean> = {}) => fill(CONFIG_KIND as never, configFollower() as never, [{ key: 'experimental', value: { threads: true, task_threads: true, companion_owns_asks: true, [OWN_MACHINE_EXPERIMENT]: on, ...more } }])
const session = (sid: string, taskId: string, host: string, more: Record<string, unknown> = {}) => ({ claudeSessionId: sid, taskId, project: 'Acme', host, process_status: 'running', startedAt: now, lastActiveAt: now, messageCount: 3, cwd: '/home/user/work', ...more })
const putSessions = () => fill(SESSIONS_KIND as never, sessionsFollower() as never, [
  session(BOX_SID, mine, '__cloudbox__'), session(FAR_SID, far, 'build-box'),
  session(OLD_SID, mine, '__cloudbox__', { process_status: 'stopped', archived: true, startedAt: LONG_AGO, lastActiveAt: LONG_AGO }),
  session(QUIET_OLD, quiet, 'desk', { process_status: 'stopped', archived: true }),
  session(QUIET_LONG_AGO, quiet, 'desk', { process_status: 'stopped', startedAt: LONG_AGO, lastActiveAt: LONG_AGO }),
])
const task = async (title: string) => (await addTask({ title, project: 'Acme' })).task.id
const ask = (op: string, args: Record<string, unknown>, frame: Record<string, unknown> = {}) => box.call(op, args, { frame: { threadWrites: [], ...frame } })
const api = (method: string, p: string, body?: unknown) => ask('api', { method, path: p, ...(body ? { body } : {}) })

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions', 'transcripts'), { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('parity-phone')).token
  mine = await task('Garden lead')
  far = await task('Docs lead')
  quiet = await task('Quiet plan')
  await updateTaskRaw(mine, { org_role: 'lead', session_id: BOX_SID } as never)
  await updateTaskRaw(far, { session_id: FAR_SID } as never)
  await updateTaskRaw(quiet, { sync_hold: { state: 'chosen', by: 'user', at: now } } as never)
  await updateConfig({ experimental: { companion_owns_asks: true } } as never)
  // The rows the primary last pushed: what a list can show, as it always was.
  const row = (id: string, host: string, taskId: string) => ({ id, host, task_id: taskId, process_status: 'running', started_at: now, last_active_at: now, message_count: 3, cwd: '/home/user/work' })
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({ version: 1, exportedAt: now, sessions: [row(BOX_SID, '__cloudbox__', mine), row(FAR_SID, 'build-box', far)] }))
  for (const sid of [QUIET_OLD, QUIET_LONG_AGO]) {
    await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'transcripts', `${sid}.json`), JSON.stringify({ version: 1, sessionId: sid, exportedAt: now, truncated: false, messages: [{ role: 'assistant', text: OLD_WORDS, timestamp: now }] }))
  }
  await turn(true)
  const world = {
    port, walnutId: 'walnut-own-parity', sockets,
    callerOf: () => ({ sid: BOX_SID, taskId: mine, title: 'Garden lead' }),
  }
  box = await fakeLedHost(world, '__cloudbox__', ['leader-v1', 'send-dedupe-v1', CALLER_PROOF_CAPABILITY])
  await fakeLedHost(world, 'build-box', ['leader-v1'])
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && !(leader.leadFor('__cloudbox__') && leader.leadFor('build-box')); i++) {
    await sleep(200)
    await leader.tick()
  }
  expect(leader.leadFor('__cloudbox__')).toBeTruthy()
  await macDrains(['task-fields', 'task-create', 'task-move', 'note', 'start-asked', COMPANION_FIELDS_KIND, LED_ASK_JOURNAL_KIND])
}, 180_000)

afterAll(async () => {
  closeAllBridges()
  for (const ws of sockets) ws.terminate()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)

/** What came of a call, without what differs between two calls of one kind (ids, times, words). */
const outcomeOf = (r: LedReply) => (r.ok
  ? { ok: true, keys: Object.keys(r.result ?? {}).sort() }
  : { ok: false, code: r.code, api: r.api ?? null, why: (r.detail as { why?: unknown } | undefined)?.why ?? null })

describe('with the switch on', () => {
  /** One call of each op the gateway takes from any host; `n` keeps the two runs of it apart. */
  const CALLS: Record<string, (n: string) => Promise<LedReply> | LedReply> = {
    task_get: () => ask('task_get', { id: far }),
    task_get_bulk: () => ask('task_get_bulk', { ids: [mine, far] }),
    task_list: () => ask('task_list', {}),
    search: () => ask('search', { q: 'garden' }),
    project_list: () => ask('project_list', {}),
    task_create: (n) => ask('task_create', { title: `Herb bed ${n}`, project: 'Acme', description: 'Which herbs go where', record_only: true }),
    task_update: (n) => ask('task_update', { id: far, title: `Docs lead ${n}` }),
    task_update_bulk: (n) => ask('task_update_bulk', { updates: [{ id: far, title: `Docs lead, ${n}` }] }),
    task_complete: async (n) => ask('task_complete', { id: await task(`Rake ${n}`), result: 'Raked' }),
    task_complete_bulk: async (n) => ask('task_complete_bulk', { ids: [await task(`Hoe ${n}`)] }),
    note_read: () => ask('note_read', { path: 'garden/beds.md' }),
    note_search: () => ask('note_search', { q: 'beds' }),
    memory_read: () => ask('memory_read', {}),
    skill_read: () => ask('skill_read', { dirName: 'garden-plan' }),
    note_write: (n) => ask('note_write', { path: `garden/${n}.md`, content: '# New\n' }),
    note_edit: (n) => ask('note_edit', { path: 'garden/beds.md', old_str: 'North', new_str: `South ${n}` }),
    host_list: () => ask('host_list', {}),
    host_get: () => ask('host_get', { host: 'build-box' }),
    task_watch: () => ask('task_watch', { id: far, every: '3h' }),
    brief_write: (n) => ask('brief_write', { content: `## Now\n\nSowing ${n}.\n\n## Needs you\n\nNothing.\n\n## Next\n\nWater.\n` }),
    task_send: (n) => ask('task_send', { to: far, text: `Ready ${n}` }),
    session_send: (n) => ask('session_send', { to: far, text: `Ready too ${n}` }),
    task_start: () => ask('task_start', { id: far }),
    approval_request: (n) => ask('approval_request', { what: `Push the seeds ${n}`, why: 'The beds are ready' }),
    approval_wait: async (n) => {
      const r = await ask('approval_request', { what: `Water the beds ${n}`, why: 'It is dry' })
      return ask('approval_wait', { id: r.result?.approval.id, token: r.result?.waitToken, wait_ms: 0 })
    },
    approval_consume: async (n) => {
      const r = await ask('approval_request', { what: `Cut the hedge ${n}`, why: 'It is tall', single_use: true })
      return ask('approval_consume', { id: r.result?.approval.id })
    },
    approval_cancel: async (n) => {
      const r = await ask('approval_request', { what: `Burn the leaves ${n}`, why: 'There are many' })
      return ask('approval_cancel', { id: r.result?.approval.id, token: r.result?.waitToken })
    },
  }

  it('every op the gateway takes from any host ends as with it off', async () => {
    const taken = [...LEADER_OPS, ...ROUTED_OPS, ...LED_ASK_OPS]
    expect(taken.every(takenFromEveryHost)).toBe(true)
    expect(Object.keys(CALLS).sort()).toEqual([...taken].sort())
    const run = async (n: string) => {
      const out: Record<string, unknown> = {}
      for (const op of taken) {
        // Records of one task are joined, so a write shows as a new record or a changed one.
        const before = new Set(companionJournalRecords().map((x) => JSON.stringify(x)))
        const r = await CALLS[op]!(n)
        await sleep(300)
        out[op] = { ...outcomeOf(r), journaled: [...new Set(companionJournalRecords().filter((x) => !before.has(JSON.stringify(x))).map((x) => x.kind))] }
      }
      return out
    }
    await turn(false)
    const off = await run('one')
    // What this test is about does run with the switch off.
    for (const op of ['task_watch', 'brief_write', 'approval_request', 'approval_wait', 'approval_cancel']) expect({ op, r: off[op] }).toMatchObject({ op, r: { ok: true } })
    await turn(true)
    expect(await run('two')).toEqual(off)
    const list = await deviceCall(port, phone, 'GET', '/api/v1/approvals')
    expect(list.body.approvals.map((a: { what: string }) => a.what)).toContain('Push the seeds two')
  }, 300_000)

  it('a watch on a local task, and the Brief of one, are written here as any other\'s', async () => {
    const was = (await getTask(mine)).sync_hold ?? null
    const local = { target: 'local', state: 'chosen', by: 'user', asked: 'private', reason: 'Kept local', at: new Date().toISOString() }
    try {
      await updateTaskRaw(mine, { sync_hold: local } as never, { source: 'test' })
      expect((await getTask(quiet)).sync_hold).toBeTruthy()
      // With Threads on the Brief is off, and its write says so and writes nothing.
      await turn(true, { threads: false })
      const watch = await ask('task_watch', { id: quiet, every: '3h' })
      expect(watch, JSON.stringify(watch)).toMatchObject({ ok: true })
      expect((await getTask(quiet)).watch).toMatchObject({ by: mine })
      const brief = await ask('brief_write', { content: '## Now\n\nThinning the ferns.\n\n## Needs you\n\nNothing.\n\n## Next\n\nMulch.\n' })
      expect(brief, JSON.stringify(brief)).toMatchObject({ ok: true })
      expect((await getTask(mine)).brief?.text).toContain('Thinning the ferns.')
    } finally { await turn(true); await updateTaskRaw(mine, { sync_hold: was } as never, { source: 'test' }) }
  }, 60_000)

  it('an approval whose words name a local task gives its command the token it waits with', async () => {
    const r = await ask('approval_request', { what: 'Publish the plan', detail: `It follows /tasks/${quiet}`, why: 'It is done' })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, result: { waitToken: expect.any(String) } })
  }, 60_000)

  it('a refused write under no call id may have written: it is not told as nothing taken', async () => {
    const args = { method: 'PUT', path: `/api/v1/tasks/${mine}/agent-memory`, body: { content: 'x' } }
    expect(await ask('api', args)).toMatchObject({ ok: false, code: 'hub_unreachable' })
    expect(await ask('api', args, { payload: { name: 'api', args, client: 'program' } })).toMatchObject({ ok: false, code: 'internal' })
  }, 60_000)

  it('a field the primary never takes from here refuses the whole write through the passthrough', async () => {
    const before = JSON.stringify(companionJournalRecords())
    for (const p of [`/api/v1/tasks/${far}`, `/api/tasks/${far}`]) for (const field of [{ threads_on: true }, { director: 'yes' }]) {
      const r = await api('PATCH', p, { title: 'Docs lead, again', ...field })
      expect({ p, field, r }).toMatchObject({ r: { ok: false, code: 'hub_unreachable' } })
    }
    await sleep(200)
    expect(JSON.stringify(companionJournalRecords())).toBe(before)
  }, 60_000)

  it('this companion\'s own routines, sessions and settings are neither read nor written', async () => {
    for (const [method, p] of [['GET', '/api/routines'], ['GET', '/api/cron'], ['GET', '/api/sessions'], ['GET', `/api/sessions/${BOX_SID}`], ['GET', '/api/hosts/status'], ['GET', '/api/v1/sessions/recent']]) {
      expect({ p, r: await api(method!, p!) }).toMatchObject({ p, r: { ok: false, code: 'needs_leader' } })
    }
    const job = { name: 'Seed watch', schedule: { kind: 'every', everyMs: 600_000 }, payload: { kind: 'agentTurn', message: 'Look' } }
    for (const p of ['/api/routines', '/api/cron', '/api/Devices/parity-phone', '/api/DEVICES/parity-phone']) {
      expect({ p, r: await api(p.includes('phone') ? 'DELETE' : 'POST', p, p.includes('phone') ? undefined : job) }).toMatchObject({ p, r: { ok: false, code: 'hub_unreachable' } })
    }
    expect((await deviceCall(port, phone, 'GET', '/api/v1/approvals')).status).toBe(200)
  }, 60_000)

  it('without the copy of the sessions, what reads one of them or all of a task\'s needs the primary', async () => {
    for (const [op, args] of [['task_sessions', { id: mine }], ['task_history', { id: mine }], ['session_transcript', { id: QUIET_OLD }]] as const) {
      const r = await ask(op, args)
      expect({ op, r }).toMatchObject({ op, r: { ok: false, code: 'needs_leader' } })
      expect(JSON.stringify(r)).not.toContain(OLD_WORDS)
    }
  }, 60_000)

  it('with it, a task\'s sessions are all of them, and an old session of a local task is read by its id', async () => {
    await putSessions()
    const own = await ask('task_sessions', { id: mine })
    expect(own.ok, JSON.stringify(own)).toBe(true)
    expect(JSON.stringify(own.result)).toContain(OLD_SID)
    for (const sid of [QUIET_OLD, QUIET_LONG_AGO]) for (const r of [await ask('session_transcript', { id: sid }), await api('GET', `/api/v1/sessions/${sid}/transcript`)]) {
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(JSON.stringify(r.result)).toContain(OLD_WORDS)
    }
  }, 60_000)
})
