/**
 * A session's controls on the cloud companion while it leads the session's host
 * (core/leader/host-session-control.ts, docs/plan/walnut-control-plane.md
 * "Session controls while the Mac is away"): the real routes, the real
 * projection copy on disk, the real stop fence; the bridge and the backup
 * leader are stand-ins.
 *
 *   - leading the host: a permission answer, a mode and a stop go to that host
 *     (`leader.control` at the lead's epoch), the host's refusals read as the
 *     Mac's own errors, and the session detail shows the prompt the host keeps;
 *   - not leading, a session on the Mac itself, or another agent's session:
 *     relayed to the Mac as before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-hostctl-away', { CLOUD_MODE: true }))

const bridgeRequestMock = vi.fn()
const hostCaps = new Set<string>()
const macLink = vi.hoisted(() => ({ up: false }))
class BridgeOfflineError extends Error {
  constructor(hostAlias: string) { super(`No live bridge for host: ${hostAlias}`) }
}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock,
  BridgeOfflineError,
  bridgeForHost: (host: string) => ({ connected: host !== '__local__' || macLink.up }),
  bridgeLastInbound: () => (macLink.up ? Date.now() : null),
  bridgeHeardAt: () => (macLink.up ? Date.now() : 1),
  bridgeHosts: () => [{ hostAlias: '__local__', since: 0 }],
  lastBridgeLossAt: () => null,
  bridgeHasCapability: (_host: string, name: string) => hostCaps.has(name),
  bridgeAttachSession: async () => {},
  bridgeDetachSession: () => {},
  attachBridge: () => {},
  closeAllBridges: () => {},
  setMobileEventHandler: () => {},
}))

const direct = vi.hoisted(() => ({ on: false }))
/** The companion answers as its machine's own server (the experiment `companion_own_machine`). */
const ownMachine = vi.hoisted(() => ({ on: false }))
vi.mock('../../../src/core/leader/companion-own-server.js', async (orig) => ({ ...await orig<object>(), ownMachineSwitchOn: async () => ownMachine.on }))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/replica-takeover.js')>()
  return { ...real, leaderExperimentOn: async (id: Parameters<typeof real.leaderExperimentOn>[0]) => (id === 'engine_direct' ? direct.on : real.leaderExperimentOn(id)) }
})

const leader = vi.hoisted(() => ({
  lastSeenAt: 0,
  leads: new Map<string, { walnutId: string; epoch: number }>(),
}))
vi.mock('../../../src/core/leader/backup-leader.js', () => ({
  getBackupLeader: async () => ({
    status: () => ({
      leading: [...leader.leads].map(([host, l]) => ({ host, epoch: l.epoch, since: 0 })),
      primaryLastSeenAt: leader.lastSeenAt, primaryHeard: true, backupAllowed: true,
      restartingUntil: null, lastDecision: null, takeoverMs: 60_000,
    }),
    leadFor: (host: string) => leader.leads.get(host) ?? null,
    lostHost: (host: string) => { leader.leads.delete(host) },
  }),
}))

/** The session started with the Mac away, and the Mac has not heard of it. */
const started = vi.hoisted(() => ({ away: false }))
vi.mock('../../../src/core/companion-sessions.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/companion-sessions.js')>()
  return { ...real, primaryNeverHeardOf: async (sid: string) => started.away || real.primaryNeverHeardOf(sid) }
})
/** What this companion holds for the session. */
const banked = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('../../../src/core/send-queue.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/send-queue.js')>()
  return { ...real, listBankedSends: async () => (banked.rows.length ? banked.rows : real.listBankedSends()) as Awaited<ReturnType<typeof real.listBankedSends>> }
})

import express from 'express'
import request from 'supertest'
import { sessionLifecycleV1Router } from '../../../src/web/routes/session-lifecycle-v1.js'
import { sessionExtrasV1Router } from '../../../src/web/routes/session-extras-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { writeProjectionCache } from '../../../src/core/projection-cache.js'
import { _resetV1ForwardForTesting } from '../../../src/web/v1-forward/proxy.js'
import { _resetHostSessionControlForTesting } from '../../../src/core/leader/host-session-control.js'
import { latestKnownStop, stopAskUnconfirmed } from '../../../src/core/sessions/cloud-stop-fence.js'

const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const M = 'cccccccc-3333-4333-8333-333333333333'
const X = 'eeeeeeee-5555-4555-8555-555555555555'
/** A session of the Mac's that asks for things here. */
const CALLER = 'dddddddd-6666-4666-8666-666666666666'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', sessionLifecycleV1Router)
  app.use('/api/v1', sessionExtrasV1Router)
  app.use(errorHandler)
  return app
}

async function writeCopy(exportedAt = new Date(Date.now() - 60_000).toISOString()) {
  await writeProjectionCache('sessions', {
    version: 1, exportedAt,
    sessions: [
      { id: B, host: 'devbox', title: 'Fix the build', process_status: 'running', started_at: '', last_active_at: '', message_count: 2, mode: 'default' },
      { id: M, host: '', process_status: 'idle', started_at: '', last_active_at: '', message_count: 1 },
      { id: CALLER, task_id: 't-caller', host: 'devbox', process_status: 'idle', started_at: '', last_active_at: '', message_count: 1 },
      { id: X, host: 'devbox', process_status: 'idle', started_at: '', last_active_at: '', message_count: 1, engine: 'codex' },
    ],
  })
}

const macCalls = () => bridgeRequestMock.mock.calls.filter((c) => c[0] === '__local__')
const hostCalls = (host: string) => bridgeRequestMock.mock.calls.filter((c) => c[0] === host)
/** Answer the host per command; the Mac is offline. */
function hostAnswers(answers: Record<string, (params: Record<string, unknown>) => Record<string, unknown>>) {
  bridgeRequestMock.mockImplementation(async (host: string, cmd: string, params: Record<string, unknown>) => {
    if (host === '__local__') throw new BridgeOfflineError('__local__')
    const answer = answers[cmd === 'leader.control' ? `control:${String(params.action)}` : cmd]
    if (!answer) throw new Error(`unexpected ${cmd} to ${host}`)
    return answer(params)
  })
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
  macLink.up = false
  hostCaps.clear()
  hostCaps.add('leader-control-v2')
  started.away = false
  banked.rows = []
  leader.lastSeenAt = Date.now() - 120_000
  leader.leads.clear()
  leader.leads.set('devbox', { walnutId: 'wtest', epoch: 3 })
  _resetV1ForwardForTesting()
  _resetHostSessionControlForTesting()
  await writeCopy()
})

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a permission prompt while the companion leads the session\'s host', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

  it('an answer\'s pictures are saved on that host and named in the answer itself', async () => {
    hostAnswers({
      'image.save': () => ({ ok: true, path: '/home/dev/.walnut/images/a1.png' }),
      'control:permission': (p) => ({ ok: true, status: 'resolved', requestId: p.requestId, allow: p.allow }),
    })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/permission`)
      .send({ requestId: 'perm-1', allow: true, answers: { 'Which one?': 'Like this' }, images: [{ data: PNG, mediaType: 'image/png' }] })
    expect(res.status).toBe(200)
    expect(res.body.pictures).toBe(1)
    expect(hostCalls('devbox').map((c) => c[1])).toEqual(['image.save', 'leader.control'])
    const sent = hostCalls('devbox').find((c) => c[1] === 'leader.control')![2] as { answers: Record<string, string>; images?: unknown }
    expect(sent.answers['Which one?']).toBe('[Images attached \u2014 use the Read tool to view them]\n- /home/dev/.walnut/images/a1.png\n\nLike this')
    expect(sent.images).toBeUndefined()
  })

  it('a picture the host cannot take fails the answer with the reason, and nothing is answered', async () => {
    hostAnswers({
      'image.save': () => ({ ok: false, error: 'unknown command: image.save' }),
      'control:permission': () => { throw new Error('must not answer without the pictures') },
    })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/permission`)
      .send({ requestId: 'perm-1', allow: true, answers: { q: 'a' }, images: [{ data: PNG, mediaType: 'image/png' }] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('images_need_daemon_upgrade')
    expect(hostCalls('devbox').map((c) => c[1])).toEqual(['image.save'])
  })

  it('the detail shows the prompt the host keeps, and the answer goes to that host at the lead\'s epoch', async () => {
    hostAnswers({
      status: () => ({ ok: true, exists: true, alive: true, pendingCtrl: { reqId: 'perm-1', toolName: 'Bash', receivedAt: 1, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls docs/' }, decision_reason: 'not allowed yet' } } }),
      'control:permission': (p) => ({ ok: true, status: 'resolved', requestId: p.requestId, allow: p.allow }),
    })
    const app = createApp()
    const detail = await request(app).get(`/api/v1/sessions/${B}`)
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({ degraded: true, session: { claudeSessionId: B, process_status: 'running', mode: 'default' } })
    expect(detail.body.pendingPermissions).toEqual([{ requestId: 'perm-1', toolName: 'Bash', input: { command: 'ls docs/' }, reason: 'not allowed yet' }])

    const res = await request(app).post(`/api/v1/sessions/${B}/permission`).send({ requestId: 'perm-1', allow: true, answers: { q: 'a' } })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'resolved', requestId: 'perm-1', allow: true, viaCompanion: true })
    expect(hostCalls('devbox').filter((c) => c[1] === 'leader.control')).toEqual([[
      'devbox', 'leader.control', { walnutId: 'wtest', epoch: 3, sid: B, action: 'permission', requestId: 'perm-1', allow: true, answers: { q: 'a' } }, 20_000,
    ]])
  })

  it('a prompt that is gone reads as the Mac\'s 404; a stale lead is let go and reads as offline', async () => {
    hostAnswers({ 'control:permission': () => ({ ok: false, error: 'leader.control: Permission request not found or already resolved', errorKind: 'not_found' }) })
    const gone = await request(createApp()).post(`/api/v1/sessions/${B}/permission`).send({ requestId: 'perm-9', allow: true })
    expect(gone.status).toBe(404)
    expect(gone.body.error.code).toBe('not_found')
    hostAnswers({ 'control:permission': () => ({ ok: false, error: 'stale epoch', errorKind: 'stale_epoch' }) })
    const stale = await request(createApp()).post(`/api/v1/sessions/${B}/permission`).send({ requestId: 'perm-1', allow: true })
    expect(stale.status).toBe(503)
    expect(stale.body.error.code).toBe('bridge_offline')
    expect(leader.leads.has('devbox')).toBe(false)
  })

  it('an older daemon that refuses the command says it upgrades', async () => {
    hostAnswers({ 'control:permission': () => ({ ok: false, error: 'command not permitted over bridge: leader.control' }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/permission`).send({ requestId: 'perm-1', allow: true })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('session_control_needs_upgrade')
  })

  it('a dead prompt is not shown: the host says the process is gone', async () => {
    hostAnswers({ status: () => ({ ok: true, exists: true, alive: false, pendingCtrl: { reqId: 'perm-1', request: { subtype: 'can_use_tool' } } }) })
    const detail = await request(createApp()).get(`/api/v1/sessions/${B}`)
    expect(detail.body.pendingPermissions).toEqual([])
    expect(detail.body.session.process_status).toBe('stopped')
  })
})

describe('the mode while the companion leads the session\'s host', () => {
  it('the controls show the mode it knows, a change goes to the host, and both shapes show the new mode', async () => {
    hostAnswers({ 'control:mode': (p) => ({ ok: true, mode: p.mode, appliedLive: true }) })
    const app = createApp()
    const before = await request(app).get(`/api/v1/sessions/${B}/controls`)
    expect(before.body).toMatchObject({ engine: 'claude', controls: [{ id: 'mode', currentValue: 'default' }] })
    const set = await request(app).post(`/api/v1/sessions/${B}/controls`).send({ id: 'mode', value: 'accept' })
    expect(set.status).toBe(200)
    expect(set.body.controls[0].currentValue).toBe('accept')
    expect((await request(app).get(`/api/v1/sessions/${B}/controls`)).body.controls[0].currentValue).toBe('accept')
    const patch = await request(app).patch(`/api/v1/sessions/${B}`).send({ mode: 'plan' })
    expect(patch.status).toBe(200)
    expect(patch.body).toEqual({ session: { claudeSessionId: B, process_status: 'running', title: 'Fix the build', mode: 'plan' }, viaCompanion: true })
    expect(hostCalls('devbox').map((c) => c[2].mode)).toEqual(['accept', 'plan'])
    expect(macCalls()).toHaveLength(0)
  })

  it('the rest of a patch with a mode goes the metadata way, queued for the Mac', async () => {
    hostAnswers({ 'control:mode': (p) => ({ ok: true, mode: p.mode, appliedLive: false, reason: 'dead' }) })
    const res = await request(createApp()).patch(`/api/v1/sessions/${B}`).send({ mode: 'plan', title: 'Renamed' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ session: { mode: 'plan', title: 'Renamed' }, queued: true, viaCompanion: true })
  })

  it('a mode the host refuses changes nothing here', async () => {
    hostAnswers({ 'control:mode': () => ({ ok: false, error: 'leader.control: mode must be one of plan/default', errorKind: 'refused' }) })
    const app = createApp()
    const res = await request(app).post(`/api/v1/sessions/${B}/controls`).send({ id: 'mode', value: 'yolo' })
    expect(res.status).toBe(409)
    expect((await request(app).get(`/api/v1/sessions/${B}/controls`)).body.controls[0].currentValue).toBe('default')
  })

  it('a control that is not the mode is refused like the Mac refuses it', async () => {
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/controls`).send({ id: 'model', value: 'opus' })
    expect(res.status).toBe(400)
    expect(bridgeRequestMock).not.toHaveBeenCalled()
  })
})

describe('a stop while the companion leads the session\'s host', () => {
  it('goes to the host with a fresh stop id, and the fence keeps that stop', async () => {
    hostAnswers({ 'control:stop': () => ({ ok: true, stopped: true }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/terminate`).send({})
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'terminated', sessionId: B, viaCompanion: true, stopRequest: { state: 'confirmed' } })
    const [call] = hostCalls('devbox')
    expect(call[1]).toBe('leader.control')
    expect(call[2]).toMatchObject({ walnutId: 'wtest', epoch: 3, sid: B, action: 'stop' })
    expect(call[2].stopRequestId).toMatch(UUID_RE)
    expect(call[2].stopRequestId).toBe(res.body.stopRequest.id)
    expect(call[2].force).toBeUndefined()
    // The next message is fenced by this stop, and is not held for an unanswered ask.
    expect((await latestKnownStop(B, null))?.id).toBe(res.body.stopRequest.id)
    expect(await stopAskUnconfirmed(B)).toBe(false)
  })

  it('a session with scheduled jobs needs force; the refusal closes the ask', async () => {
    hostAnswers({ 'control:stop': (p) => (p.force ? { ok: true, stopped: true } : { ok: false, error: 'leader.control: this session owns scheduled jobs; confirm the stop', errorKind: 'cron_owner' }) })
    const refused = await request(createApp()).post(`/api/v1/sessions/${B}/terminate`).send({})
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('cron_owner')
    expect(await stopAskUnconfirmed(B)).toBe(false)
    const forced = await request(createApp()).post(`/api/v1/sessions/${B}/terminate`).send({ force: true })
    expect(forced.status).toBe(200)
    expect(hostCalls('devbox').at(-1)?.[2].force).toBe(true)
  })

  it('tells the host who asked: a person, a session by its task, a script', async () => {
    hostAnswers({ 'control:stop': () => ({ ok: true, stopped: true }) })
    const press = (headers: Record<string, string>) => request(createApp()).post(`/api/v1/sessions/${B}/terminate`).set(headers).send({})
    await press({})
    await press({ 'x-walnut-caller-sid': CALLER })
    await press({ 'x-walnut-caller-sid': 'not-a-session-it-knows' })
    await press({ 'x-walnut-caller-kind': 'automation' })
    expect(hostCalls('devbox').map((c) => c[2].by)).toEqual(['human', 'task:t-caller', 'session:not-a-session-it-knows', 'agent'])
  })

  it('a stop the host has not confirmed is the Mac\'s stop_pending, and the ask stays open', async () => {
    hostAnswers({ 'control:stop': () => ({ ok: false, error: 'stop: process did not exit after SIGTERM; automatic recovery remains disabled' }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/terminate`).send({})
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('stop_pending')
    expect(await stopAskUnconfirmed(B)).toBe(true)
  })
})

describe('an interrupt while the companion leads the session\'s host', () => {
  it('goes to that host for the session named, as his own act, and reads as the Mac\'s answer', async () => {
    hostAnswers({ 'control:interrupt': () => ({ ok: true, interrupted: true, wasRunning: true }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/interrupt`).send({})
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'interrupted', sessionId: B, wasRunning: true, viaCompanion: true })
    expect(hostCalls('devbox')).toEqual([[
      'devbox', 'leader.control', { walnutId: 'wtest', epoch: 3, sid: B, action: 'interrupt', actId: expect.stringMatching(UUID_RE), requestedAt: expect.any(String), person: true }, 20_000,
    ]])
    expect(macCalls()).toHaveLength(0)
  })

  it('two presses while one is on its way are one interrupt', async () => {
    hostAnswers({ 'control:interrupt': () => ({ ok: true, interrupted: true, wasRunning: true }) })
    const answered = bridgeRequestMock.getMockImplementation()!
    let release = () => {}
    const gate = new Promise<void>((done) => { release = done })
    bridgeRequestMock.mockImplementation(async (...args: unknown[]) => { await gate; return answered(...args) })
    const app = createApp()
    const both = Promise.all([0, 1].map(() => request(app).post(`/api/v1/sessions/${B}/interrupt`).send({}).then((r) => r)))
    await vi.waitFor(() => expect(hostCalls('devbox')).toHaveLength(1))
    release()
    expect((await both).map((r) => r.status)).toEqual([200, 200])
    expect(hostCalls('devbox')).toHaveLength(1)
  })

  it('one the host has no end of is never said as done', async () => {
    hostAnswers({ 'control:interrupt': () => ({ ok: false, error: 'not yet', errorKind: 'not_confirmed' }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/interrupt`).send({})
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('stop_pending')
  })

  it('a host too old for it is not asked: the Mac is, as before', async () => {
    hostCaps.clear()
    hostAnswers({})
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/interrupt`).send({})
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('bridge_offline')
    expect(hostCalls('devbox')).toHaveLength(0)
  })
})

describe('the messages that wait in a session, while the companion leads its host', () => {
  const list = () => request(createApp()).get(`/api/v1/sessions/${B}/queue`)
  beforeEach(() => { ownMachine.on = true })
  afterEach(() => { ownMachine.on = false })

  it('are read from the machine that runs it; the list says the Mac may have more', async () => {
    hostCaps.add('leader-waiting-v1')
    hostAnswers({ 'control:waiting': () => ({
      ok: true,
      lines: [{ id: 'qm-1', text: 'Count the beds', at: '2026-12-01T00:00:00.000Z' }],
      reworded: [{ id: 'qm-2', text: 'Water bed two', at: '2026-12-01T00:01:00.000Z' }, { id: 'qm-1', text: 'Count them', at: '' }],
    }) })
    const r = await list()
    expect(r.status).toBe(200)
    expect(r.body.messages.map((m: Record<string, unknown>) => [m.id, m.words, m.stage, m.status])).toEqual([
      ['qm-1', 'Count the beds', 'written', 'processing'], ['qm-2', 'Water bed two', 'waiting', 'pending'],
    ])
    expect(r.body).toMatchObject({ partial: true, note: expect.stringContaining('it has not sent to this session yet') })
    hostAnswers({ 'control:waiting': () => ({ ok: true, lines: [], reworded: [] }) })
    expect((await list()).body).toMatchObject({ messages: [], partial: true })
  })

  it('a machine that does not read them, or did not answer: the plain word that they cannot be read, and never an empty list', async () => {
    hostCaps.add('leader-control-v2')
    for (const say of [null, () => ({ ok: false, error: 'not of this engine', errorKind: 'not_supported' })]) {
      if (say) { hostCaps.add('leader-waiting-v1'); hostAnswers({ 'control:waiting': say }) }
      const r = await list()
      expect([r.status, r.body.error?.code]).toEqual([503, 'bridge_offline'])
    }
    // With the switch off the machine is not asked.
    ownMachine.on = false
    hostAnswers({})
    await list()
    expect(hostCalls('devbox')).toHaveLength(1)
  })
})

describe('the messages that wait in a session the Mac has not heard of', () => {
  const list = () => request(createApp()).get(`/api/v1/sessions/${B}/queue`)
  const held = { messageId: 'qm-held', sessionId: B, message: 'Stake the peas', at: '2026-12-01T00:00:00.000Z' }
  beforeEach(() => { ownMachine.on = true; started.away = true; hostCaps.add('leader-waiting-v1') })
  afterEach(() => { ownMachine.on = false })

  it('its machine does not answer in time: what is held here is said to be a part, and with nothing held the list is not called empty', async () => {
    hostAnswers({ 'control:waiting': () => { throw new Error('timed out after 8000 ms') } })
    banked.rows = [held]
    const part = await list()
    expect([part.status, part.body.messages.map((m: Record<string, unknown>) => m.id)]).toEqual([200, ['qm-held']])
    expect(part.body).toMatchObject({ partial: true, note: expect.stringContaining('did not answer') })
    expect(part.body.note).not.toContain('your Mac')
    banked.rows = []
    const none = await list()
    expect([none.status, none.body.error?.code, none.body.error?.message]).toEqual([503, 'bridge_offline', part.body.note])
  })

  it('its machine answered, or does not read them at all: the list is whole', async () => {
    banked.rows = [held]
    hostAnswers({ 'control:waiting': () => ({ ok: true, lines: [], reworded: [] }) })
    expect((await list()).body.partial).toBeUndefined()
    hostCaps.delete('leader-waiting-v1')
    const older = await list()
    expect([older.status, older.body.messages.length, older.body.partial]).toEqual([200, 1, undefined])
  })
})

describe('a queued message the Mac holds, while the companion leads the session\'s host', () => {
  it('is removed and reworded through that host', async () => {
    hostAnswers({ 'control:queue': () => ({ ok: true }) })
    const app = createApp()
    const gone = await request(app).delete(`/api/v1/sessions/${B}/queue/qm-1`)
    expect([gone.status, gone.body]).toEqual([200, { ok: true, viaCompanion: true }])
    const reworded = await request(app).patch(`/api/v1/sessions/${B}/queue/qm-2`).send({ text: 'New words' })
    expect([reworded.status, reworded.body]).toEqual([200, { ok: true, viaCompanion: true }])
    expect(hostCalls('devbox').map((c) => c[2])).toEqual([
      { walnutId: 'wtest', epoch: 3, sid: B, action: 'queue', actId: expect.stringMatching(UUID_RE), requestedAt: expect.any(String), messageId: 'qm-1', by: 'human', change: 'remove' },
      { walnutId: 'wtest', epoch: 3, sid: B, action: 'queue', actId: expect.stringMatching(UUID_RE), requestedAt: expect.any(String), messageId: 'qm-2', by: 'human', change: 'edit', text: 'New words' },
    ])
  })

  it('one already in the session is the Mac\'s conflict; one the host cannot judge yet is said so', async () => {
    hostAnswers({ 'control:queue': () => ({ ok: false, error: 'it went in', errorKind: 'refused' }) })
    const gone = await request(createApp()).delete(`/api/v1/sessions/${B}/queue/qm-1`)
    expect([gone.status, gone.body.error.code]).toEqual([409, 'conflict'])
    hostAnswers({ 'control:queue': () => ({ ok: false, error: 'no whole search', errorKind: 'not_confirmed' }) })
    const unsure = await request(createApp()).delete(`/api/v1/sessions/${B}/queue/qm-1`)
    expect([unsure.status, unsure.body.error.code]).toEqual([503, 'bridge_offline'])
  })
})

describe('a session of another engine, its host\'s process manager saying it controls one', () => {
  beforeEach(() => { hostCaps.add('engine-direct-v1'); direct.on = true })
  afterEach(() => { direct.on = false })

  it('the switch off: nothing of it is asked of the host, its controls are the Mac\'s', async () => {
    direct.on = false
    hostAnswers({ status: () => ({ ok: true, exists: false }) })
    const app = createApp()
    for (const act of ['interrupt', 'terminate']) {
      const r = await request(app).post(`/api/v1/sessions/${X}/${act}`).send({})
      expect(r, act).toMatchObject({ status: 503, body: { notSent: true, error: { code: 'bridge_offline', message: expect.stringMatching(/^This session can't be reached right now, and your Mac isn't connected\. Nothing was sent/) } } })
    }
    // Nobody was asked, and no stop is noted that a later message would be held for.
    expect(bridgeRequestMock).not.toHaveBeenCalled()
    expect(await stopAskUnconfirmed(X)).toBe(false)
    expect((await request(app).post(`/api/v1/sessions/${X}/permission`).send({ requestId: 'perm-1', allow: true })).status).toBe(503)
    expect((await request(app).get(`/api/v1/sessions/${X}`)).body).toMatchObject({ session: { process_status: 'idle' }, pendingPermissions: [] })
    expect(hostCalls('devbox').map((c) => [c[1], (c[2] as { engineDirect?: unknown }).engineDirect])).toEqual([['status', undefined]])
  })

  it('the switch off and the Mac answering: both reach it, while this box still leads that host', async () => {
    direct.on = false
    macLink.up = true
    bridgeRequestMock.mockImplementation(async (_h: string, _c: string, p: { action: string; sessionId: string }) => ({
      ok: true, result: p.action === 'terminate' ? { status: 'terminated', sessionId: p.sessionId } : { ok: true },
    }))
    for (const act of ['interrupt', 'terminate']) expect((await request(createApp()).post(`/api/v1/sessions/${X}/${act}`).send({})).status, act).toBe(200)
    expect(macCalls().map((c) => (c[2] as { action: string }).action)).toEqual(['interrupt', 'terminate'])
  })

  it('takes a permission answer, a stop, an interrupt and a queue change, each at the lead\'s epoch', async () => {
    hostAnswers({
      'control:permission': (p) => ({ ok: true, status: 'resolved', requestId: p.requestId, allow: p.allow }),
      'control:interrupt': () => ({ ok: true, wasRunning: true }),
      'control:queue': () => ({ ok: true }),
      'control:stop': () => ({ ok: true, stopped: true }),
    })
    const app = createApp()
    expect((await request(app).post(`/api/v1/sessions/${X}/permission`).send({ requestId: 'perm-1', allow: true, optionId: 'allow-once' })).status).toBe(200)
    expect((await request(app).post(`/api/v1/sessions/${X}/interrupt`).send({})).body).toMatchObject({ status: 'interrupted', wasRunning: true })
    expect((await request(app).delete(`/api/v1/sessions/${X}/queue/qm-1`)).status).toBe(200)
    expect((await request(app).post(`/api/v1/sessions/${X}/terminate`).send({})).body).toMatchObject({ status: 'terminated' })
    const asked = hostCalls('devbox').filter((c) => c[1] === 'leader.control').map((c) => c[2] as Record<string, unknown>)
    expect(asked.map((a) => [a.action, a.sid, a.epoch])).toEqual([['permission', X, 3], ['interrupt', X, 3], ['queue', X, 3], ['stop', X, 3]])
    expect(asked[0].optionId).toBe('allow-once')
    expect(macCalls()).toHaveLength(0)
  })

  it('the detail shows what it asks, with the options an answer can name', async () => {
    const acpOptions = [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' }]
    hostAnswers({ status: () => ({ ok: true, exists: true, alive: true, pendingCtrl: { reqId: 'perm-1', toolName: 'list files', receivedAt: 1, request: { subtype: 'can_use_tool', tool_name: 'list files', input: { command: 'ls docs/' }, acpOptions } } }) })
    const detail = await request(createApp()).get(`/api/v1/sessions/${X}`)
    expect(detail.body.pendingPermissions).toEqual([{ requestId: 'perm-1', toolName: 'list files', input: { command: 'ls docs/' }, acpOptions }])
  })

  it('what only its server can do is said with the host\'s sentence', async () => {
    hostAnswers({ 'control:mode': () => ({ ok: false, errorKind: 'needs_server', error: 'its mode waits for its own Walnut' }) })
    const res = await request(createApp()).post(`/api/v1/sessions/${X}/controls`).send({ id: 'mode', value: 'plan' })
    expect([res.status, res.body.error]).toMatchObject([503, { code: 'needs_leader', message: 'its mode waits for its own Walnut' }])
  })
})

describe('what stays the Mac\'s', () => {
  it('an interrupt and a queue change with nothing leading, or of a session this door does not take', async () => {
    hostAnswers({})
    const press = async (sid: string) => {
      expect((await request(createApp()).post(`/api/v1/sessions/${sid}/interrupt`).send({})).status).toBe(503)
      expect((await request(createApp()).delete(`/api/v1/sessions/${sid}/queue/qm-1`)).status).toBe(503)
    }
    await press(M)
    await press(X)
    leader.leads.clear()
    await press(B)
    expect(hostCalls('devbox')).toHaveLength(0)
  })

  it('nothing leads the host: relayed to the Mac as before', async () => {
    leader.leads.clear()
    bridgeRequestMock.mockResolvedValue({ ok: true, result: { status: 'resolved', requestId: 'perm-1', allow: true } })
    const res = await request(createApp()).post(`/api/v1/sessions/${B}/permission`).send({ requestId: 'perm-1', allow: true })
    expect(res.body).toEqual({ status: 'resolved', requestId: 'perm-1', allow: true })
    expect(macCalls()).toHaveLength(1)
    expect(hostCalls('devbox')).toHaveLength(0)
  })

  it('a session on the Mac itself, or another agent\'s session on the led host: relayed to the Mac', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('__local__'))
    for (const sid of [M, X]) {
      const res = await request(createApp()).post(`/api/v1/sessions/${sid}/permission`).send({ requestId: 'perm-1', allow: true })
      expect(res.status).toBe(503)
      const stop = await request(createApp()).post(`/api/v1/sessions/${sid}/terminate`).send({})
      expect(stop.status).toBe(503)
    }
    expect(hostCalls('devbox')).toHaveLength(0)
  })
})
