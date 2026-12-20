/**
 * A session's task_watch and brief_write while the Mac is away, answered by the cloud companion
 * that leads its host (src/core/leader/companion-field-calls.ts, src/core/offline-merge/companion-task-fields.ts),
 * end to end on a real cloud-mode server.
 *
 * Real: the server (cloud mode), its backup leader (it takes the lead from the stand-in host's own
 * witness report and claim), the bridge door, the gateway, the op registry, the watch and Brief
 * routes, the task store, the cloud task queue and the companion's journal.
 * Stand-ins: the host's Walnut server (a bridge socket that sends `gateway-request` frames, as
 * providers/follower-gateway-core.ts relays a call), what the Mac said it drains (drains.json), and
 * the companion's copy of the Mac's settings (readConfigCopy). No session runs; the Mac is absent.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-watch-brief', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

/** The companion's copy of the Mac's settings (kinds/config.ts), as the test sets it: null is no copy. */
const macSettings = vi.hoisted(() => ({ copy: null as Record<string, unknown> | null }))
vi.mock('../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => macSettings.copy,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { COMPANION_FIELDS_KIND } from '../../src/core/offline-merge/companion-task-fields.js'
import { fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const WALNUT = 'walnut-watch-brief'
const HOST = 'build-box'
const SID = '11111111-2222-4333-8444-555555555601'
const LETTER = '## Needs you\nNone\n## Working\nThe setup guide is being written.\n## Next\nNone'

let server: Server
let port = 0
let lead = ''
let worker = ''
let kept = ''
let host: FakeLedHost
const sockets = new Set<WebSocket>()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The companion's journal record of `field` on `taskId`, once the cloud task queue wrote it. */
async function journaled(taskId: string, field: string): Promise<Record<string, any> | undefined> {
  for (let i = 0; i < 50; i++) {
    const r = companionJournalRecords().find((x) => x.kind === 'task-fields' && x.taskId === taskId && field in ((x as { fields?: object }).fields ?? {}))
    if (r) return r as Record<string, any>
    await sleep(100)
  }
  return undefined
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  lead = (await addTask({ title: 'Docs lead', project: 'Acme' })).task.id
  await updateTaskRaw(lead, { org_role: 'lead' } as never)
  worker = (await addTask({ title: 'Write the setup guide', project: 'Acme', parent_task_id: lead } as never)).task.id
  kept = (await addTask({ title: 'Kept on the Mac', project: 'Acme' })).task.id
  await updateTaskRaw(kept, { sync_hold: { reason: 'made_local', at: new Date().toISOString() } } as never)
  // This box's copy of the sessions, as the Mac last pushed it: the lead's session runs on the host.
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(),
    sessions: [{ id: SID, host: HOST, task_id: lead, task_title: 'Docs lead', process_status: 'running', started_at: new Date().toISOString(), last_active_at: new Date().toISOString(), message_count: 3, cwd: '/home/user/docs' }],
  }))
  host = await fakeLedHost({ port, walnutId: WALNUT, sockets, callerOf: () => ({ sid: SID, taskId: lead, title: 'Docs lead' }) }, HOST, ['send-dedupe-v1'])
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && !leader.leadFor(HOST); i++) {
    await sleep(200)
    await leader.tick()
  }
  expect(leader.leadFor(HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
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

describe('with an older Mac (it never said it merges a watch or a Brief)', () => {
  it('the companion takes neither: the host holds both for the Mac, and nothing is written here', async () => {
    await macDrains(['task-fields', 'task-create'])
    const watch = await host.call('task_watch', { id: worker, every: '3h' })
    expect(watch).toMatchObject({ ok: false, code: 'hub_unreachable' })
    const brief = await host.call('brief_write', { content: LETTER })
    expect(brief).toMatchObject({ ok: false, code: 'hub_unreachable' })
    expect((await getTask(worker)).watch ?? null).toBeNull()
    expect((await getTask(lead)).brief).toBeUndefined()
    expect(companionJournalRecords()).toEqual([])
  }, 60_000)
})

describe('with a Mac that merges them', () => {
  beforeAll(async () => { await macDrains(['task-fields', 'task-create', COMPANION_FIELDS_KIND]) })

  it('a watch is set on the copy for the caller\'s own task, says its clock waits for the Mac, and is journaled by field', async () => {
    const r = await host.call('task_watch', { id: worker, every: '3h' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.result!.viaLeader).toBe(true)
    expect(JSON.stringify(r.result)).toContain('its clock starts only once the Walnut server is back')
    const w = (await getTask(worker)).watch
    expect(w).toMatchObject({ by: lead, by_name: 'Docs lead', every_ms: 3 * 3_600_000 })
    const rec = await journaled(worker, 'watch')
    expect(rec, 'a task-fields record with the watch').toBeTruthy()
    expect(rec!.fields.watch.value).toEqual(w)
  }, 60_000)

  it('a call naming a task kept off the hosts takes nothing', async () => {
    const r = await host.call('task_watch', { id: kept, every: '3h' })
    expect(r).toMatchObject({ ok: false, code: 'hub_unreachable' })
    expect((await getTask(kept)).watch ?? null).toBeNull()
  }, 60_000)

  it('the route\'s own refusals stand as on the Mac: a task cannot watch itself', async () => {
    const r = await host.call('task_watch', { id: lead, every: '3h' })
    expect(r.ok).toBe(false)
    expect(r.api).toMatchObject({ status: 400, code: 'bad_request' })
  }, 60_000)

  it('a Brief with no copy of the Mac\'s settings takes nothing (its route\'s needs_leader, which the host holds)', async () => {
    macSettings.copy = null
    const r = await host.call('brief_write', { content: LETTER })
    expect(r.ok).toBe(false)
    expect(r.api).toMatchObject({ status: 503, code: 'needs_leader' })
    expect((await getTask(lead)).brief).toBeUndefined()
  }, 60_000)

  it('a Brief the Mac\'s settings turn off is answered off, and nothing is written', async () => {
    macSettings.copy = { experimental: { threads: true, brief_off: true } }
    const r = await host.call('brief_write', { content: LETTER })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(r.result)).toContain('nothing was written')
    expect((await getTask(lead)).brief).toBeUndefined()
  }, 60_000)

  it('a Brief is written on the copy as the caller\'s own task\'s, and journaled by field', async () => {
    macSettings.copy = { experimental: {} }
    const r = await host.call('brief_write', { content: LETTER })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.result!.viaLeader).toBe(true)
    const b = (await getTask(lead)).brief
    expect(b?.text).toContain('The setup guide is being written.')
    // Its words are the calling session's task's, as the Mac's route names its writer.
    expect(b?.text_sources?.some((s) => s.by === `task:${lead}` && s.sessionId === SID)).toBe(true)
    const rec = await journaled(lead, 'brief')
    expect(rec, 'a task-fields record with the Brief').toBeTruthy()
    expect(rec!.fields.brief.value.text).toBe(b!.text)
  }, 60_000)
})
