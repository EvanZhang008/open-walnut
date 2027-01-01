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
import { _resetOwnStartedForTesting } from '../../src/core/leader/own-started.js'
import { owedStarts } from '../../src/core/leader/starts-owed.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { LEADER_START_CAPABILITY } from '../../src/providers/leader-core.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { PROGRAM_CLIENT } from '../../src/lib/tool-answer-size.js'
import { waitFor } from '../helpers/poll-wait.js'
import { BOX, createStandInPm, emptyBook, fillCopy, startsSwitch } from '../helpers/own-machine-pm.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const BOX_SID = '11111111-2222-4333-8444-555555555801'
const FAR_SID = '11111111-2222-4333-8444-555555555802'
const now = new Date(Date.now() - 60_000).toISOString()
let port = 0, phone = '', lead = '', far = ''
let box: FakeLedHost, devbox: FakeLedHost
const sockets = new Set<WebSocket>()
const tokens = new Map<string, string>()

/** The stand-in process manager of this machine (helpers/own-machine-pm.ts). */
const { pm, answer } = createStandInPm(() => ({ [BOX_SID]: 'accept' }))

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
  await fillCopy(SESSIONS_KIND as never, sessionsFollower() as never, [row(BOX_SID, lead, BOX), row(FAR_SID, far, 'devbox')])
  await startsSwitch(true)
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

beforeEach(() => { pm.reset() })

// What one test leaves owed is not paid in the next.
beforeEach(async () => { await emptyBook() })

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
      expect(r.body.error.message).toContain('this may have started. Do not press Start again')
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

  it('one that failed half way is owed to its asker: made once by the companion, and no start of anyone else of it is made or kept', async () => {
    pm.start = 'failed'
    const [again, elsewhere] = [await record(), await record()]
    for (const id of [again, elsewhere]) expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(504)
    pm.start = 'ok'
    await start(again)
    await ask(devbox, 'task_start', { id: elsewhere })
    const runs = (id: string) => [...pm.runs.values()].filter((x) => x.taskId === id).length
    await waitFor(() => runs(again) > 0 && runs(elsewhere) > 0, 20_000, 'both starts to be made')
    expect([runs(again), runs(elsewhere), kept(again), kept(elsewhere)]).toEqual([1, 1, 0, 0])
  })

  it('a start under way there while the companion restarts: it may have started, the switch on or off, until it is there or is not', async () => {
    const id = await record()
    pm.start = 'slow'
    const first = user('POST', `/api/v1/tasks/${id}/start`, {})
    await waitFor(() => pm.starting.has(id), 10_000, 'the start to go out')
    try {
      for (const on of [true, false]) {
        await startsSwitch(on)
        _resetOwnStartedForTesting()
        expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
      }
    } finally { await startsSwitch(true) }
    expect(kept(id)).toBe(0)
    pm.starting.clear()
    // No longer under way there, and owed to the person still: another machine's session keeps none beside it.
    expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
    expect(kept(id)).toBe(0)
    pm.start = 'ok'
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
    // The person's own second press is the one owed, made now; anyone else's is not even asked for. Nor is a session
    // named that is not there, also while the payment of the first is out (2027-01-01: 409 with the id it would get).
    expect(await start(id)).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
    const second = await user('POST', `/api/v1/tasks/${id}/start`, {})
    expect(pm.asked.length).toBeGreaterThanOrEqual(2)
    expect(second, JSON.stringify(second)).toMatchObject({ status: 504, body: { error: { code: 'start_unconfirmed' } } })
    expect(kept(id)).toBe(0)
  }, 90_000)
})

describe('while this machine\'s process manager is not reached', () => {
  it('right after a restart: a task it started is known from its own disk, and of any other it is not known yet: another machine\'s session asks again, and nothing of its is kept; the person\'s own Start is', async () => {
    const id = await record(), other = await record()
    await start(id, { host: BOX })
    expect(pm.asked).toHaveLength(1)
    const sid = String(pm.asked[0]!.sid)
    await unlink({ restarted: true })
    await linkFar()
    const there = { ok: false, api: { status: 409, code: 'session_exists' }, detail: { sessionId: sid } }
    expect(await ask(devbox, 'task_start', { id })).toMatchObject(there)
    expect((await user('GET', '/api/v1/sessions')).body.sessions.find((s: { id: string }) => s.id === sid)).toMatchObject({ task_id: id, host: BOX })
    const far = await ask(devbox, 'task_start', { id: other })
    expect(far, JSON.stringify(far)).toMatchObject({ ok: false, api: { status: 503, code: 'start_not_known' } })
    expect(far.message).toContain('Nothing was started or kept: ask again in a moment')
    const pressed = await user('POST', `/api/v1/tasks/${other}/start`, {})
    expect(pressed).toMatchObject({ status: 503, body: { error: { code: 'start_not_known' } } })
    expect(pressed.body.error.message, 'a Start with no words is kept like one with words').toContain('is kept')
    expect([kept(id), kept(other)], 'in its own book, not for the primary').toEqual([0, 0])

    await link([LEADER_START_CAPABILITY])
    expect(await ask(devbox, 'task_start', { id })).toMatchObject(there)
    await vi.waitFor(() => expect(pm.asked.some((a) => a.sid !== sid), 'made once that machine answers').toBe(true), { timeout: 20_000, interval: 200 })
    expect([kept(id), pm.asked.filter((a) => a.sid === sid).length]).toEqual([0, 1])
  }, 90_000)

  it('a second press with the link down takes back only its own mark: the first may still have started', async () => {
    const id = await record()
    pm.start = 'lost'
    expect((await user('POST', `/api/v1/tasks/${id}/start`, {})).status).toBe(504)
    pm.start = 'ok'
    await unlink()
    await linkFar()
    const second = await user('POST', `/api/v1/tasks/${id}/start`, {})
    const far = await ask(devbox, 'task_start', { id })
    // The payment of the first one may have asked that machine just before its link went: then the session is known, and named.
    const { sid } = [...pm.runs.values()].find((x) => x.taskId === id)!
    if (second.status === 503) {
      expect(far, JSON.stringify(far)).toMatchObject({ ok: false, api: { status: 504, code: 'start_unconfirmed' } })
      expect(far.message).toContain('It may have started. Do not start it again')
    } else {
      expect(second.body.sessionId ?? second.body.existing_session_id, JSON.stringify(second)).toBe(sid)
      expect(far, JSON.stringify(far)).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' }, detail: { sessionId: sid } })
    }
    expect(kept(id)).toBe(0)
    await link([LEADER_START_CAPABILITY])
    expect([...pm.runs.values()].filter((x) => x.taskId === id)).toHaveLength(1)
  }, 90_000)

  /** A task made on the phone: this machine's link is down. */
  const madeOnPhone = async () => String((await user('POST', '/api/v1/tasks', { title: `Coil the ropes ${++made}`, project: 'Dock' })).body.task?.id)

  it('not reached for longer than the bound: a start is kept as with the switch off, and the person\'s own in the companion\'s book, which their answer says', async () => {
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
    expect(pressed.body.error.message).toMatch(/does not answer\. Nothing was started yet\. Your start is kept, and Walnut makes it by itself as soon as it can\./)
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
    await startsSwitch(false)
    _resetOwnStartedForTesting()
    try {
      expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { id: string }) => s.id === sid)).toBe(true)
      await user('POST', `/api/v1/sessions/${sid}/terminate`, {})
      expect(pm.commands.find((c) => c.cmd === 'leader.control')).toMatchObject({ action: 'stop', sid })
      expect(await ask(devbox, 'task_start', { id })).toMatchObject({ ok: false, api: { status: 409, code: 'session_exists' } })
      expect(kept(id)).toBe(0)
    } finally { await startsSwitch(true) }
  })

  it('with the switch off, and nothing of it left there, the process manager is never asked for them', async () => {
    pm.runs.clear()
    await ask(devbox, 'task_start', { id: await record() })
    pm.commands = []
    _resetOwnStartedForTesting()
    await startsSwitch(false)
    try {
      const id = await record()
      await user('GET', '/api/v1/sessions')
      expect(execution(await start(id))).toMatchObject({ kept_for_mac: true })
      await ask(devbox, 'task_start', { id: await record() })
      expect(pm.commands.filter((c) => c.cmd === 'leader.sessions')).toEqual([])
    } finally { await startsSwitch(true) }
  })

  it('with the switch off a start is kept; what runs goes on, and gets no kept start beside it', async () => {
    const running = await record()
    await start(running)
    const id = await record()
    pm.asked = []
    await startsSwitch(false)
    try {
      const r = await start(id)
      expect(execution(r)).toMatchObject({ kept_for_mac: true })
      expect(String(r.result!.outcome)).toContain('the cloud companion that leads meanwhile runs no sessions')
      expect(await user('POST', `/api/v1/tasks/${id}/start`, {})).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'start_needs_mac', message: expect.stringContaining('waits for your Mac') } } })
      const more = await start(running, { message: 'One more' })
      expect(more.ok, JSON.stringify(more)).toBe(true)
      expect(pm.asked).toHaveLength(0)
      expect(kept(running)).toBe(0)
      expect((await user('GET', '/api/v1/sessions')).body.sessions.some((s: { task_id?: string }) => s.task_id === running)).toBe(true)
    } finally { await startsSwitch(true) }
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
