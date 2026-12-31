/**
 * The cloud companion starts a task's session on its own machine while it leads
 * (src/core/leader/start-here.ts, the experiment `companion_starts_sessions`), and what it must not do:
 *
 *   - one start of a task: asked again under the same call or another, one process; a start kept for the
 *     primary is never joined by one here, and one that may have started is never kept;
 *   - kept with why, for the primary, where nothing was started: full, an older process manager, an older
 *     primary; as before with the switch off, and for a session of another machine;
 *   - "not known" is no "nothing started": while this machine's process manager is not reached, whoever asks
 *     is told to ask again, and nothing is written; it ends: a machine that hosts nothing is a plain "none", and
 *     one not reached for longer than the bound leaves the start to the primary;
 *   - never looser than the session that asks, and `default` when its mode is not known;
 *   - the session is in the phone's list at once, and a stop and a message reach it.
 *
 * Real: the server (cloud mode), its backup leader, the bridge, the gateway, the op registry, the routes,
 * its journal and the copies' stores. The machine's process manager is a stand-in that keeps the rules of
 * providers/leader-start-core.ts (the real one: tests/integration/leader-start-twins.test.ts, and both
 * together with a real primary: tests/e2e/companion-starts-handover-e2e.test.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('companion-starts', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, setProjectMetadata, updateTaskRaw } from '../../src/core/task-manager.js'
import { createDevice } from '../../src/core/device-auth.js'
import { bridgeForHost, closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { OWN_MACHINE_EXPERIMENT } from '../../src/core/leader/companion-own-server.js'
import { STARTS_SESSIONS_EXPERIMENT } from '../../src/core/leader/own-started.js'
import { _resetOwnStartedForTesting } from '../../src/core/leader/own-started.js'
import { CONFIG_KIND, configFollower } from '../../src/core/replication/kinds/config.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { LEADER_START_CAPABILITY } from '../../src/providers/leader-core.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { PROGRAM_CLIENT } from '../../src/lib/tool-answer-size.js'
import { waitFor } from '../helpers/poll-wait.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const BOX = '__cloudbox__'
const BOX_SID = '11111111-2222-4333-8444-555555555801'
const FAR_SID = '11111111-2222-4333-8444-555555555802'
const now = new Date(Date.now() - 60_000).toISOString()
let port = 0, phone = '', lead = '', far = ''
let box: FakeLedHost, devbox: FakeLedHost
const sockets = new Set<WebSocket>()
const tokens = new Map<string, string>()

/** The stand-in process manager: what it started, what it was asked, and how it answers a start. */
const pm = {
  asked: [] as Array<Record<string, any>>,
  commands: [] as Array<Record<string, any>>,
  runs: new Map<string, Record<string, any>>(),
  /** Starts under way there, by task. */
  starting: new Map<string, string>(),
  modes: { [BOX_SID]: 'accept' } as Record<string, string>,
  /** `lost`: it starts, and its link ends before it answers. `broke`: its start broke off. `failed`: the same, and nothing of it is there. `slow`: under way, no answer yet. */
  start: 'ok' as 'ok' | 'full' | 'old_primary' | 'lost' | 'broke' | 'failed' | 'slow',
}
function answer(cmd: Record<string, any>, alias: string): Record<string, unknown> | 'silent' | null | undefined {
  if (alias !== BOX) return undefined
  pm.commands.push(cmd)
  if (cmd.cmd === 'leader.sessions') return { sessions: [...pm.runs.values()], starting: [...pm.starting].map(([taskId, sid]) => ({ sid, taskId })), modes: pm.modes }
  if (cmd.cmd !== 'leader.start') return undefined
  pm.asked.push(cmd)
  const no = (errorKind: string, error: string, extra: Record<string, unknown> = {}) => ({ ok: false, errorKind, error, ...extra })
  if (pm.start === 'full') return no('needs_leader', 'this machine runs its live session limit (2); it starts once your Mac is back', { detail: { why: 'machine_full' }, nothingStarted: true })
  if (pm.start === 'old_primary') return no('needs_leader', 'your Mac runs an older Walnut that cannot take over a session started on the cloud companion\'s machine', { nothingStarted: true })
  const other = [...pm.runs.values()].find((r) => r.taskId === cmd.taskId && r.sid !== cmd.sid)
  if (other) return no('session_exists', 'this task has a session on this machine already', { existing: other.sid })
  if (pm.start === 'failed') return no('internal', 'spawn failed')
  if (pm.start === 'slow') { pm.starting.set(cmd.taskId, cmd.sid); return 'silent' }
  const again = pm.runs.has(cmd.sid)
  pm.runs.set(cmd.sid, { sid: cmd.sid, taskId: cmd.taskId, title: cmd.title, cwd: cmd.cwd, mode: cmd.mode, startedAt: Date.now(), state: 'working' })
  if (pm.start === 'lost') return null
  if (pm.start === 'broke') return no('internal', 'spawn failed')
  return { sid: cmd.sid, taskId: cmd.taskId, mode: cmd.mode, cwd: cmd.cwd, ...(again ? { duplicate: true } : {}) }
}

async function fill(kind: { key(r: never): string; hash(r: never): string }, f: { sync(x: never): Promise<unknown>; put(x: never): Promise<unknown> }, rows: unknown[]): Promise<void> {
  await f.sync({ entries: rows.map((r) => ({ k: kind.key(r as never), h: kind.hash(r as never) })), asOf: Date.now() } as never)
  expect(await f.put({ rows, last: true } as never)).toMatchObject({ ok: true })
}
const turn = (on: boolean) => fill(CONFIG_KIND as never, configFollower() as never, [{ key: 'experimental', value: { [OWN_MACHINE_EXPERIMENT]: true, [STARTS_SESSIONS_EXPERIMENT]: on } }])

const ask = (host: FakeLedHost, name: string, args: Record<string, unknown>, o: { callId?: string; sid?: string } = {}) => host.call(name, args, {
  ...(o.sid ? { sid: o.sid } : {}), frame: { threadWrites: [], payload: { name, args, callId: o.callId ?? newCallId(), client: PROGRAM_CLIENT } },
})
let made = 0
/** A task the session on the companion's machine makes and starts there. */
const create = (more: Record<string, unknown> = {}, o: { callId?: string } = {}) => ask(box, 'task_create', { title: `Count the ropes ${++made}`, project: 'Dock', description: 'Count them', ...more }, o)
const record = async (): Promise<string> => String((await create({ record_only: true })).result!.id)
const start = (id: string, more: Record<string, unknown> = {}, o: { callId?: string; sid?: string } = {}) => ask(box, 'task_start', { id, ...more }, o)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const kept = (id: string) => companionJournalRecords().filter((r) => r.kind === 'start-asked' && r.taskId === id).length
const user = (method: string, p: string, body?: unknown) => deviceCall(port, phone, method, p, body)
/** This machine's process manager goes away, and the companion remembers nothing of it, as right after its own restart. */
async function unlink(o: { restarted?: boolean; notReachedMs?: number } = {}): Promise<void> {
  for (const ws of sockets) ws.terminate()
  sockets.clear()
  await waitFor(() => !bridgeForHost(BOX).connected && !bridgeForHost('devbox').connected, 10_000, 'the links to end')
  devbox = undefined as never
  if (o.restarted) _resetOwnStartedForTesting({ notReachedMs: o.notReachedMs })
}
/** Another machine's link alone is back. */
async function linkFar(): Promise<void> {
  devbox = await fakeLedHost(world(), 'devbox', ['leader-v1'])
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && leader.leadFor('devbox')?.epoch !== devbox.book.epoch; i++) { await sleep(200); await leader.tick() }
}
const execution = (r: { result?: Record<string, any> }) => r.result?.execution as Record<string, unknown> | undefined

const world = () => ({ port, walnutId: 'walnut-starts', sockets, tokens, answer, callerOf: (a: string) => (a === BOX ? { sid: BOX_SID, taskId: lead, title: 'Dock lead' } : { sid: FAR_SID, taskId: far, title: 'Sail lead' }) })
async function link(caps: string[]): Promise<void> {
  box = await fakeLedHost(world(), BOX, ['leader-v1', 'send-dedupe-v1', ...caps])
  devbox ??= await fakeLedHost(world(), 'devbox', ['leader-v1'])
  const leader = (await getBackupLeader())!
  const led = () => leader.leadFor(BOX)?.epoch === box.book.epoch && leader.leadFor('devbox')?.epoch === devbox.book.epoch
  for (let i = 0; i < 40 && !led(); i++) { await sleep(200); await leader.tick() }
  expect(led()).toBe(true)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('starts-phone')).token
  lead = (await addTask({ title: 'Dock lead', project: 'Dock' })).task.id
  far = (await addTask({ title: 'Sail lead', project: 'Dock' })).task.id
  await updateTaskRaw(lead, { session_id: BOX_SID } as never)
  await setProjectMetadata('Dock', { default_host: BOX, default_cwd: '/home/user/dock' })
  await setProjectMetadata('Sails', { default_host: 'devbox', default_cwd: '/home/user/sails' })
  const row = (sid: string, taskId: string, host: string) => ({ claudeSessionId: sid, taskId, project: 'Dock', host, process_status: 'running', startedAt: now, lastActiveAt: now, messageCount: 3, mode: 'plan', cwd: '/home/user/dock' })
  await fill(SESSIONS_KIND as never, sessionsFollower() as never, [row(BOX_SID, lead, BOX), row(FAR_SID, far, 'devbox')])
  await turn(true)
  await link([LEADER_START_CAPABILITY])
  await macDrains(['task-fields', 'task-create', 'task-move', 'start-asked', 'start-dropped'])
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

beforeEach(() => { pm.asked = []; pm.commands = []; pm.start = 'ok'; pm.starting.clear(); pm.modes = { [BOX_SID]: 'accept' } })

describe('a task to run on the companion\'s own machine, the primary away', () => {
  it('a session makes one: it starts there at once, no looser than that session, and nothing is kept', async () => {
    const r = await create({ message: 'Count the ropes on the north dock' })
    expect(execution(r), JSON.stringify(r)).toMatchObject({ state: 'running' })
    const id = String(r.result!.id)
    expect(pm.asked).toHaveLength(1)
    // Its own mode as the process manager runs it now, not the copy's older one.
    expect(pm.asked[0]).toMatchObject({ taskId: id, cwd: '/home/user/dock', mode: 'accept', actor: { kind: 'session', sid: BOX_SID } })
    expect(pm.asked[0]!.firstMessage).toContain('Count the ropes on the north dock')
    expect(pm.asked[0]!.person).toBeUndefined()
    expect(kept(id)).toBe(0)

    // In the phone's list at once; a stop and a message reach it.
    const sid = String(pm.asked[0]!.sid)
    const row = (await user('GET', '/api/v1/sessions')).body.sessions.find((s: { id: string }) => s.id === sid)
    expect(row).toMatchObject({ id: sid, task_id: id, host: BOX, process_status: 'running' })
    await user('POST', `/api/v1/sessions/${sid}/messages`, { messageId: 'qm-mobile-starts-1', text: 'And the south dock' })
    expect(pm.commands.some((c) => c.cmd !== 'leader.control' && JSON.stringify(c).includes('And the south dock'))).toBe(true)
    await user('POST', `/api/v1/sessions/${sid}/terminate`, {})
    expect(pm.commands.find((c) => c.cmd === 'leader.control')).toMatchObject({ action: 'stop', sid })
    // A companion that restarted lists it again, from the process manager.
    _resetOwnStartedForTesting()
    expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { id: string }) => s.id === sid)).toBe(true)
  }, 60_000)

  it('the person starts one from the phone: as the person, whatever the machine holds', async () => {
    const id = await record()
    const r = await user('POST', `/api/v1/tasks/${id}/start`, { message: 'Start with the long ones', mode: 'plan' })
    // With the title: the phone app reads a start's answer by it.
    expect(r).toMatchObject({ status: 200, body: { taskId: id, started: true, title: expect.stringContaining('Count the ropes') } })
    expect(pm.asked[0]).toMatchObject({ taskId: id, person: true, mode: 'plan' })
    expect(pm.asked[0]!.actor).toBeUndefined()
    // Start pressed again with no words, its session running: that session is the answer.
    const again = await user('POST', `/api/v1/tasks/${id}/start`, {})
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'session_exists' }, existing_session_id: pm.asked[0]!.sid } })
    expect(pm.asked).toHaveLength(1)
  })

  it('asked again under the same call, or another: one start', async () => {
    const id = await record()
    const callId = newCallId()
    const one = await start(id, { message: 'Go' }, { callId })
    expect(execution(one), JSON.stringify(one)).toMatchObject({ state: 'running' })
    const same = await start(id, { message: 'Go' }, { callId })
    expect(same.ok, JSON.stringify(same)).toBe(true)
    // Another call finds its session: words go on in it, none is an answer that says so.
    const words = await start(id, { message: 'And the short ones' })
    expect(words, JSON.stringify(words)).toMatchObject({ ok: true })
    expect(box.delivered.at(-1)!.delivery).toMatchObject({ kind: 'peer', to: pm.asked[0]!.sid, text: 'And the short ones', start: true, from: { sid: BOX_SID, host: BOX } })
    expect(new Set(pm.asked.map((a) => a.sid)).size).toBe(1)
    expect([...pm.runs.values()].filter((x) => x.taskId === id)).toHaveLength(1)
    expect(kept(id)).toBe(0)
    // A session of another machine hears that it has one, and keeps no start beside it.
    const other = await ask(devbox, 'task_start', { id })
    expect(other).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' } })
    expect(kept(id)).toBe(0)
  })

  it('its mode: a looser one asked for is refused, and a session whose mode nobody knows starts at default', async () => {
    const id = await record()
    const looser = await start(id, { mode: 'bypass' })
    expect(looser, JSON.stringify(looser)).toMatchObject({ ok: false })
    expect(looser.message).toMatch(/bypass/)
    expect(pm.asked).toHaveLength(0)
    pm.modes = {}
    await start(id)
    expect(pm.asked[0]).toMatchObject({ mode: 'default' })
  })
})

describe('where nothing was started, the start is kept for the primary, with why', () => {
  const expectKept = (r: Awaited<ReturnType<typeof start>>, id: string, why: string) => {
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true })
    expect(execution(r)).toMatchObject({ state: 'not_started', kept_for_mac: true })
    expect(String(r.result!.outcome)).toContain(why)
    expect(String(r.result!.outcome)).toContain('Your Mac starts it when it is back')
    expect(kept(id)).toBe(1)
  }

  it('the machine is full, and an older primary', async () => {
    for (const [how, why] of [['full', 'this machine runs its live session limit (2)'], ['old_primary', 'your Mac runs an older Walnut']] as const) {
      pm.start = how
      const id = await record()
      expectKept(await start(id), id, why)
      // Kept first: with room again, asked once more, it is the kept one and nothing starts here.
      pm.start = 'ok'; pm.asked = []
      const again = await start(id)
      expect(execution(again), JSON.stringify(again)).toMatchObject({ kept_for_mac: true })
      expect(pm.asked).toHaveLength(0)
      expect(kept(id)).toBe(1)
    }
  })

  it('the task\'s project runs on another machine', async () => {
    // Made on the phone, while the companion leads.
    const sails = async (title: string) => String((await user('POST', '/api/v1/tasks', { title, project: 'Sails' })).body.task?.id)
    const id = await sails('Mend the sail')
    expectKept(await start(id), id, 'project runs its sessions on another machine')
    expect(pm.asked).toHaveLength(0)
    // The start names this machine and a folder on it: it runs here.
    const named = await sails('Dry the sail')
    await start(named, { host: BOX, cwd: '/home/user/loft' })
    expect(pm.asked).toMatchObject([{ taskId: named, cwd: '/home/user/loft' }])
  })

  it('a session of another machine asks: kept as before, whatever machine it names, and told what the companion does start', async () => {
    const id = await record()
    const r = await ask(devbox, 'task_start', { id, host: BOX })
    expect(execution(r)).toMatchObject({ kept_for_mac: true })
    expect(String(r.result!.outcome)).toContain('starts sessions on its own machine only, for a session there or when you press Start on a task yourself')
    expect(String(r.result!.outcome)).not.toContain('runs no sessions')
    expect(pm.asked).toHaveLength(0)
    expect(kept(id)).toBe(1)
  })
})

describe('the person\'s start that needs the primary', () => {
  it('says what to do next, and names the machine', async () => {
    const id = String((await user('POST', '/api/v1/tasks', { title: 'Wax the thread', project: 'Sails' })).body.task?.id)
    const elsewhere = await user('POST', `/api/v1/tasks/${id}/start`, {})
    expect(elsewhere).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'task_runs_elsewhere' } } })
    expect(elsewhere.body.error.message).toMatch(/Nothing was started\. Press Start again once your Mac is back\.$/)
    const noFolder = await user('POST', `/api/v1/tasks/${id}/start`, { host: BOX })
    expect(noFolder.body.error.message).toContain('no folder on the cloud companion\'s machine')
    pm.start = 'old_primary'
    const old = await user('POST', `/api/v1/tasks/${await record()}/start`, {})
    expect(old.body.error.message).toBe('Your Mac runs an older Walnut that cannot take over a session started on the cloud companion\'s machine. Nothing was started. Press Start again once your Mac is back.')
    expect(kept(id)).toBe(0)
  })

  it('one that is kept already says so', async () => {
    pm.start = 'full'
    const id = await record()
    await start(id)
    pm.start = 'ok'; pm.asked = []
    expect(await user('POST', `/api/v1/tasks/${id}/start`, {})).toMatchObject({ status: 202, body: { kept_for_mac: true, kept_why: 'its start was kept for your Mac already' } })
    expect(pm.asked).toHaveLength(0)
  })
})

describe('a script or a terminal on this machine starts nothing here', () => {
  it('is refused as with the switch off, whatever the task names', async () => {
    const id = await record()
    const r = await start(id, {}, { sid: 'external' })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: false, api: { status: 503, code: 'start_waits_for_mac' } })
    expect(pm.asked).toHaveLength(0)
    expect(kept(id)).toBe(0)
  })
})

describe('where it may have started, nothing is kept and the caller hears so', () => {
  it('no answer came, or the start broke off', async () => {
    for (const how of ['broke', 'lost'] as const) {
      const id = await record()
      pm.start = how
      // The phone asks: its own answer does not ride the link that ends.
      const r = await user('POST', `/api/v1/tasks/${id}/start`, {})
      expect(r).toMatchObject({ status: 504, body: { error: { code: 'start_unconfirmed' } } })
      expect(r.body.error.message).toContain('It may have started. Do not start it again')
      expect(kept(id)).toBe(0)
      // Nor by another machine's session meanwhile.
      pm.start = 'ok'
      if (how === 'lost') { await waitFor(() => !bridgeForHost(BOX).connected, 10_000, 'the link to end'); await link([LEADER_START_CAPABILITY]) }
      await ask(devbox, 'task_start', { id })
      expect(kept(id)).toBe(0)
      const again = await start(id, { message: 'Go on' })
      expect(again.ok, JSON.stringify(again)).toBe(true)
      expect([...pm.runs.values()].filter((x) => x.taskId === id)).toHaveLength(1)
    }
  }, 90_000)

  it('it ends once the process manager lists no such start: one that failed half way is asked for again as any other', async () => {
    pm.start = 'failed'
    const [again, elsewhere] = [await record(), await record()]
    for (const id of [again, elsewhere]) expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(504)
    pm.start = 'ok'
    expect(execution(await start(again))).toMatchObject({ state: 'running' })
    expect(execution(await ask(devbox, 'task_start', { id: elsewhere }))).toMatchObject({ kept_for_mac: true })
    expect([kept(again), kept(elsewhere)]).toEqual([0, 1])
  })

  it('a start under way there while the companion restarts: it may have started, the switch on or off, until it is there or is not', async () => {
    const id = await record()
    pm.start = 'slow'
    const first = user('POST', `/api/v1/tasks/${id}/start`, {})
    await waitFor(() => pm.starting.has(id), 10_000, 'the start to go out')
    try {
      for (const on of [true, false]) {
        await turn(on)
        _resetOwnStartedForTesting()
        expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
      }
    } finally { await turn(true) }
    expect(kept(id)).toBe(0)
    pm.starting.clear()
    expect(execution(await ask(devbox, 'task_start', { id }))).toMatchObject({ kept_for_mac: true })
    await unlink()
    expect((await first).status).toBe(504)
    await link([LEADER_START_CAPABILITY])
  }, 90_000)

  it('the first has no answer and is under way, a second finds the machine full: its own mark goes, the first one\'s stays, and nothing is kept', async () => {
    const id = await record()
    pm.start = 'slow'
    const first = user('POST', `/api/v1/tasks/${id}/start`, {})
    await waitFor(() => pm.starting.has(id), 10_000, 'the start to go out')
    await unlink()
    expect((await first).status).toBe(504)
    await link([LEADER_START_CAPABILITY])
    pm.start = 'full'
    const second = await start(id)
    expect(pm.asked).toHaveLength(2)
    expect(second, JSON.stringify(second)).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
    expect(kept(id)).toBe(0)
  }, 90_000)
})

describe('while this machine\'s process manager is not reached', () => {
  it('right after a restart it is not known whether a task runs here: another machine\'s session and the person ask again, and nothing is kept', async () => {
    const id = await record()
    await start(id, { host: BOX })
    expect(pm.asked).toHaveLength(1)
    await unlink({ restarted: true })
    await linkFar()
    const far = await ask(devbox, 'task_start', { id })
    expect(far, JSON.stringify(far)).toMatchObject({ ok: false, api: { status: 503, code: 'start_not_known' } })
    expect(far.message).toContain('Nothing was started or kept: ask again in a moment')
    const pressed = await user('POST', `/api/v1/tasks/${id}/start`, {})
    expect(pressed).toMatchObject({ status: 503, body: { error: { code: 'start_not_known' } } })
    expect(pressed.body.error.message).toContain('press Start again in a moment')
    expect(kept(id)).toBe(0)

    await link([LEADER_START_CAPABILITY])
    expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' }, detail: { sessionId: pm.asked[0]!.sid } })
    expect([kept(id), pm.asked.length]).toEqual([0, 1])
  }, 90_000)

  it('a second press with the link down takes back only its own mark: the first may still have started', async () => {
    const id = await record()
    pm.start = 'lost'
    expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(504)
    pm.start = 'ok'
    await unlink()
    await linkFar()
    const second = await user('POST', `/api/v1/tasks/${id}/start`, {})
    expect(second.status, JSON.stringify(second)).toBe(503)
    const far = await ask(devbox, 'task_start', { id })
    expect(far, JSON.stringify(far)).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
    expect(far.message).toContain('It may have started. Do not start it again')
    expect(kept(id)).toBe(0)
    await link([LEADER_START_CAPABILITY])
    expect([...pm.runs.values()].filter((x) => x.taskId === id)).toHaveLength(1)
  }, 90_000)

  /** A task made on the phone: this machine's link is down. */
  const madeOnPhone = async () => String((await user('POST', '/api/v1/tasks', { title: `Coil the ropes ${++made}`, project: 'Dock' })).body.task?.id)

  it('not reached for longer than the bound: a start is kept as with the switch off, and the person hears why', async () => {
    await start(await record())
    await unlink({ restarted: true, notReachedMs: 1_500 })
    await linkFar()
    const id = await madeOnPhone()
    expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 503, code: 'start_not_known' } })
    await sleep(1_600)
    expect(execution(await ask(devbox, 'task_start', { id }))).toMatchObject({ kept_for_mac: true })
    expect(kept(id)).toBe(1)
    const pressed = await user('POST', `/api/v1/tasks/${await madeOnPhone()}/start`, {})
    expect(pressed, JSON.stringify(pressed)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'machine_not_reached' } } })
    expect(pressed.body.error.message).toMatch(/does not answer\. Nothing was started\. Press Start again once your Mac is back\.$/)
    await link([LEADER_START_CAPABILITY])
  }, 90_000)

  it('a companion that hosts no session, with none started there: a start is kept at once', async () => {
    // Asked once with nothing there: what was ever started is over.
    pm.runs.clear()
    await ask(devbox, 'task_start', { id: await record() })
    await unlink({ restarted: true })
    await linkFar()
    const id = await madeOnPhone()
    expect(execution(await ask(devbox, 'task_start', { id }))).toMatchObject({ kept_for_mac: true })
    expect((await user('POST', `/api/v1/tasks/${await madeOnPhone()}/start`, {})).body.error).toMatchObject({ code: 'needs_leader', why: 'machine_not_reached' })
    await link([LEADER_START_CAPABILITY])
  }, 90_000)
})

describe('as before', () => {
  it('with the switch off and the companion restarted, what it started there is in the list, a stop reaches it, and no start is kept beside it', async () => {
    const id = await record()
    await start(id)
    const sid = String(pm.asked[0]!.sid)
    await turn(false)
    _resetOwnStartedForTesting()
    try {
      expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { id: string }) => s.id === sid)).toBe(true)
      await user('POST', `/api/v1/sessions/${sid}/terminate`, {})
      expect(pm.commands.find((c) => c.cmd === 'leader.control')).toMatchObject({ action: 'stop', sid })
      expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' } })
      expect(kept(id)).toBe(0)
    } finally { await turn(true) }
  })

  it('with the switch off, and nothing of it left there, the process manager is never asked for them', async () => {
    pm.runs.clear()
    await ask(devbox, 'task_start', { id: await record() })
    pm.commands = []
    _resetOwnStartedForTesting()
    await turn(false)
    try {
      const id = await record()
      await user('GET', '/api/v1/sessions')
      expect(execution(await start(id))).toMatchObject({ kept_for_mac: true })
      await ask(devbox, 'task_start', { id: await record() })
      expect(pm.commands.filter((c) => c.cmd === 'leader.sessions')).toEqual([])
    } finally { await turn(true) }
  })

  it('with the switch off a start is kept; what runs goes on, and gets no kept start beside it', async () => {
    const running = await record()
    await start(running)
    const id = await record()
    pm.asked = []
    await turn(false)
    try {
      const r = await start(id)
      expect(execution(r)).toMatchObject({ kept_for_mac: true })
      expect(String(r.result!.outcome)).toContain('the cloud companion that leads meanwhile runs no sessions')
      expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(501)
      const more = await start(running, { message: 'One more' })
      expect(more.ok, JSON.stringify(more)).toBe(true)
      expect(pm.asked).toHaveLength(0)
      expect(kept(running)).toBe(0)
      expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { task_id?: string }) => s.task_id === running)).toBe(true)
    } finally { await turn(true) }
  })

  it('an older process manager on this machine: kept, with why', async () => {
    // Nothing was started there by a newer one before it: that one said so.
    pm.runs.clear()
    await ask(devbox, 'task_start', { id: await record() })
    for (const ws of sockets) ws.terminate()
    sockets.clear()
    await waitFor(() => !bridgeForHost(BOX).connected, 10_000, 'the link to end')
    devbox = undefined as never
    await link([])
    const id = await record()
    const r = await start(id)
    expect(execution(r), JSON.stringify(r)).toMatchObject({ kept_for_mac: true })
    expect(String(r.result!.outcome)).toContain('older Walnut that cannot start one')
    expect(pm.asked).toHaveLength(0)
    expect(kept(id)).toBe(1)
  }, 60_000)
})
