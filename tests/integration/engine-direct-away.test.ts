/**
 * Sessions of two engines, neither of them Claude Code, on their own machine while its server is away
 * (engine-direct.ts): a real process manager, the real worker and a scripted engine; the companion is this
 * process at the other end of the bridge, sending what direct-host-send.ts and host-session-control.ts send.
 *
 *   steers  takes words into its running turn (as Codex does)
 *   plain   does not, and an interrupt ends its worker
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { acpWorkerBundle } from '../helpers/acp-worker-bundle.js'
import { startCompanionBridge, type CompanionBridge } from '../helpers/companion-bridge-rig.js'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const MOCK_ENGINE = path.join(ROOT, 'tests/providers/mock-acp-agent.mjs')
const HOME = '/fixture/walnut-home'
const WALNUT = 'wprimarytest01'
const BUN = testBun()

interface Engine { rid: string; sid: string; taskId: string; prompts: string; loads: string }
let base = ''; let dir = ''; let proc: ChildProcess | null = null; let mac: WebSocket; let bridge: CompanionBridge
let steers: Engine; let plain: Engine; let stuck: Engine | null = null; let port = 0
let macId = 1
/** Start the process manager, and link its server to it. */
let boot: () => Promise<void>
const macCall = (body: Record<string, unknown>): Promise<any> => new Promise((resolve, reject) => {
  const id = macId++
  const t = setTimeout(() => reject(new Error(`${body.cmd} timed out`)), 30_000)
  const on = (d: WebSocket.Data) => { const m = JSON.parse(String(d)); if (m.id === id) { clearTimeout(t); mac.off('message', on); resolve(m) } }
  mac.on('message', on)
  mac.send(JSON.stringify({ id, ...body }))
})
async function macComes(): Promise<void> {
  mac = new WebSocket(`ws://127.0.0.1:${port}`)
  await new Promise<void>((r, j) => { mac.once('open', () => r()); mac.once('error', j) })
}
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 50)) }
}
const lines = (file: string): any[] => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
const journal = (e: Engine) => lines(path.join(dir, 'streams', `${e.rid}.acp.jsonl`)).filter((r) => r.kind === 'meta').map((r) => r.event)
/** How often the engine itself was handed the words. */
const given = (e: Engine, words: string) => lines(e.prompts).filter((p) => String(p.text).includes(words)).length
const ended = (e: Engine) => journal(e).filter((ev) => ev.type === 'turn-ended' || ev.type === 'turn-interrupted').length
/** A companion with the switch on names what it means with each request (companion-own-server.ts engineDirectOn). */
const ENGINE = { engineDirect: true }
let epoch = 2
/** The last stop the phone knows of: what it sends names it. */
const lastStop = new Map<string, string>()
const status = (e: Engine) => bridge.request('status', { sid: e.sid, ...ENGINE })
const send = (e: Engine, messageId: string, message: string) => bridge.request('send', { sid: e.sid, message, stopFence: lastStop.get(e.sid) ?? null, person: true, markers: [{ message, messageId }], dedupe: true, ...ENGINE })
const resume = (e: Engine, messageId: string, message: string, stopFence: string | null = lastStop.get(e.sid) ?? null) => bridge.request('bridgeResume', { sid: e.sid, message, messageId, stopFence, person: true, ...ENGINE })
const control = (e: Engine, action: string, more: Record<string, unknown>) => bridge.request('leader.control', { walnutId: WALNUT, epoch, sid: e.sid, action, ...more })
const stop = async (e: Engine): Promise<string> => {
  const stopRequestId = randomUUID()
  expect(await control(e, 'stop', { stopRequestId, requestedAt: new Date().toISOString(), by: 'session:s-1' })).toMatchObject({ ok: true })
  lastStop.set(e.sid, stopRequestId)
  return stopRequestId
}
const deliver = (delivery: Record<string, unknown>) => bridge.request('leader.deliver', { walnutId: WALNUT, epoch, delivery })
const lead = () => until(async () => { try { return (await bridge.request('leader.claim', { walnutId: WALNUT, epoch, ...ENGINE })).ok === true } catch { return false } }, 'the companion to lead')
const interrupt = (e: Engine) => control(e, 'interrupt', { actId: randomUUID(), requestedAt: new Date().toISOString(), person: true })
const idle = (e: Engine) => until(async () => (await macLessState(e)) === 'idle', `${e.taskId} idle`)
/** From its journal: every turn it began ended. */
async function macLessState(e: Engine): Promise<'idle' | 'running'> { return journal(e).filter((ev) => ev.type === 'turn-started').length <= ended(e) ? 'idle' : 'running' }

async function startEngine(name: string, taskId: string, env: Record<string, string>): Promise<Engine> {
  const rid = `acp-${name}`; const prompts = path.join(base, `${name}.prompts`); const loads = path.join(base, `${name}.loads`)
  const r = await macCall({
    cmd: 'acpStart', sid: rid, cwd: base, home: HOME, ownerHome: HOME, workerCmd: [process.execPath, acpWorkerBundle()], adapterCmd: [process.execPath, MOCK_ENGINE], survive: true,
    env: { MOCK_ACP_PROMPT_LOG: prompts, MOCK_ACP_SESSION_LOG: loads, ...env },
  })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return { rid, sid: r.session.sessionId, taskId, prompts, loads }
}
const all = (): Engine[] => [steers, plain, ...(stuck ? [stuck] : [])]
const slice = () => ({
  v: 1, home: HOME, hash: 'h1', asOf: Date.now(), host: 'devbox',
  sessions: [
    { sid: 'aaaaaaaa-1111-4111-8111-111111111111', taskId: 'mlead-0001', title: 'Lead' },
    ...all().map((e) => ({ sid: e.sid, taskId: e.taskId, title: e.taskId, acp: true, noResume: true, runtimeId: e.rid })),
  ],
  tasks: [
    { id: 'mlead-0001', title: 'Lead: paint the shed', phase: 'IN_PROGRESS', project: 'Acme' },
    ...all().map((e) => ({ id: e.taskId, title: `Helper ${e.taskId}`, phase: 'IN_PROGRESS', project: 'Acme', session_id: e.sid, parent_task_id: 'mlead-0001' })),
  ],
  requests: [], boards: [], boardOf: {},
})

describe.skipIf(!BUN)('a session of another engine while its server is away (a real process manager)', () => {
  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wed-')); dir = path.join(base, 'd'); fs.mkdirSync(dir)
    bridge = await startCompanionBridge()
    const env: NodeJS.ProcessEnv = {
      ...process.env, WALNUT_DAEMON_DIR: dir, WALNUT_STREAMS_DIR: path.join(dir, 'streams'), WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
      WALNUT_LEADER_TAKEOVER_MS: '1500',
    }
    for (const k of ['VITEST', 'VITEST_MODE', 'VITEST_WORKER_ID', 'VITEST_POOL_ID']) delete env[k]
    boot = async () => {
      proc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
      await until(() => fs.existsSync(path.join(dir, 'daemon.port')) && fs.existsSync(path.join(dir, 'daemon.pid')), 'the process manager', 60_000)
      port = parseInt(fs.readFileSync(path.join(dir, 'daemon.port'), 'utf8'), 10)
      await macComes()
    }
    await boot()
    steers = await startEngine('steers', 'msteer-0002', {})
    plain = await startEngine('plain', 'mplain-0003', { MOCK_ACP_NO_STEERING: '1' })
    expect((await macCall({ cmd: 'acpSetConfigOption', sid: plain.rid, commandId: 'cfg-1', configId: 'mode', value: 'read-only' })).ok).toBe(true)
    expect((await macCall({ cmd: 'host.slice', slice: slice() })).ok).toBe(true)
    expect((await macCall({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: ['session-act'] })).ok).toBe(true)
    expect((await macCall({ cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${bridge.port}/bridge`, token: 't', hostAlias: 'devbox' })).ok).toBe(true)
    await until(() => bridge.linked(), 'the bridge')
    mac.close()
    await lead()
  }, 180_000)
  afterAll(async () => {
    mac?.terminate()
    try { process.kill(parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8'), 10), 'SIGTERM') } catch { /* gone */ }
    proc?.kill('SIGTERM')
    await bridge?.close()
    await new Promise((r) => setTimeout(r, 500))
    fs.rmSync(base, { recursive: true, force: true })
  }, 60_000)

  it('says it can, and shows each session by the id the companion knows', async () => {
    expect(bridge.capabilities()).toContain('engine-direct-v1')
    for (const e of [steers, plain]) expect(await status(e)).toMatchObject({ ok: true, exists: true, alive: true, sendMarkers: true, pendingCtrl: null })
  })

  it('a message to an idle session starts its turn; the same one again, or after its answer was lost, does not', async () => {
    for (const e of [steers, plain]) {
      const id = `qm-idle-${e.rid}`
      const [a, b] = await Promise.all([send(e, id, 'count the chairs'), send(e, id, 'count the chairs')])
      expect(a).toMatchObject({ ok: true }); expect(b).toMatchObject({ ok: true })
      await idle(e)
      expect(await send(e, id, 'count the chairs')).toMatchObject({ ok: true, duplicate: true })
      expect(await resume(e, id, 'count the chairs')).toMatchObject({ ok: true, duplicate: true })
      expect(given(e, 'count the chairs')).toBe(1)
      expect(await bridge.request('markers.find', { sid: e.sid, ids: [id, 'qm-never'] })).toMatchObject({ found: [id], complete: true, ordered: true })
    }
  }, 60_000)

  it('a message while a turn runs goes into it, or is given back when the engine takes none', async () => {
    const gate = path.join(base, 'gate-1')
    for (const e of [steers, plain]) expect(await send(e, `qm-run-${e.rid}`, `status-slow-tool status-gate ${gate}`)).toMatchObject({ ok: true })
    expect(await send(steers, 'qm-mid-1', 'and the tables')).toMatchObject({ ok: true })
    expect(await send(steers, 'qm-mid-1', 'and the tables')).toMatchObject({ ok: true, duplicate: true })
    const back = await send(plain, 'qm-mid-2', 'and the tables')
    expect(back).toMatchObject({ ok: false, reason: 'turn_active' })
    expect(back.written).toBeUndefined()
    fs.writeFileSync(gate, '')
    await idle(steers); await idle(plain)
    expect(journal(steers).filter((ev) => ev.type === 'steer-accepted')).toHaveLength(1)
    expect(await send(plain, 'qm-mid-2', 'and the tables')).toMatchObject({ ok: true })
    await idle(plain)
    expect(given(plain, 'and the tables')).toBe(1)
  }, 60_000)

  it('the answer to its permission request is given once, by the option named or its own allow', async () => {
    for (const [e, more, chosen] of [[steers, {}, 'allow-once'], [plain, { optionId: 'allow-always' }, 'allow-always']] as const) {
      await send(e, `qm-perm-${e.rid}`, 'exec-permission-test {"title":"list files","kind":"execute"}')
      let requestId = ''
      await until(async () => { requestId = ((await status(e)).pendingCtrl as { reqId?: string } | null)?.reqId ?? ''; return !!requestId }, 'its request')
      expect((await status(e)).pendingCtrl).toMatchObject({ toolName: 'list files', request: { subtype: 'can_use_tool', tool_name: 'list files', acpOptions: expect.arrayContaining([expect.objectContaining({ optionId: chosen })]) } })
      expect(await control(e, 'permission', { requestId: 'perm-other', allow: true })).toMatchObject({ ok: false, errorKind: 'not_found' })
      expect(await control(e, 'permission', { requestId, allow: true, ...more })).toMatchObject({ ok: true, status: 'resolved', allow: true })
      expect(await control(e, 'permission', { requestId, allow: true, ...more })).toMatchObject({ ok: true, allow: true })
      await idle(e)
      expect(journal(e).filter((ev) => ev.type === 'permission-answered' && ev.providerRequestId === requestId)).toMatchObject([{ optionId: chosen }])
    }
  }, 60_000)

  it('an interrupt ends the turn; the next message goes on in the same conversation, with the mode it had', async () => {
    for (const e of [steers, plain]) {
      await send(e, `qm-long-${e.rid}`, 'engine-goes-quiet')
      await until(async () => await macLessState(e) === 'running', 'its turn')
      const before = ended(e)
      expect(await interrupt(e)).toMatchObject({ ok: true, interrupted: true, wasRunning: true })
      expect(ended(e)).toBe(before + 1)
      expect(await interrupt(e)).toMatchObject({ ok: true, wasRunning: false })
      const alive = (await status(e)).alive === true
      expect(await (alive ? send : resume)(e, `qm-next-${e.rid}`, 'carry on please')).toMatchObject({ ok: true })
      await idle(e)
      expect(given(e, 'carry on please')).toBe(1)
      if (!alive) expect(lines(e.loads).at(-1)).toMatchObject({ method: 'session/load', sessionId: e.sid })
    }
    expect(journal(plain).filter((ev) => ev.type === 'config-option-set').at(-1)).toMatchObject({ configId: 'mode', value: 'read-only' })
  }, 90_000)

  it('a queued message is changed for the server that has it, never one the engine was given', async () => {
    const change = (messageId: string) => control(steers, 'queue', { actId: randomUUID(), requestedAt: new Date().toISOString(), messageId, change: 'remove' })
    expect(await change('qm-idle-acp-steers')).toMatchObject({ ok: false, errorKind: 'refused' })
    expect(await change('qm-waits-1')).toMatchObject({ ok: true, changed: true })
  })

  it('a mode is not changed here, and says why', async () => {
    expect(await control(steers, 'mode', { mode: 'plan' })).toMatchObject({ ok: false, errorKind: 'needs_server', error: expect.stringContaining('once your Mac is back') })
  })

  it('a stop ends it; a message of another session starts it again, once', async () => {
    const peer = { kind: 'peer', from: { sid: 'dddddddd-1111-4111-8111-111111111111', host: 'newdev', taskId: 'mlead-0001', title: 'Lead' }, expect_reply: false, start: true }
    for (const e of [steers, plain]) {
      await stop(e)
      expect(await status(e)).toMatchObject({ exists: true, alive: false })
      expect(await send(e, `qm-dead-${e.rid}`, 'are you there')).toMatchObject({ ok: false, reason: 'session_dead', notWritten: true })
      const delivery = { ...peer, to: e.taskId, text: 'the paint is dry', messageId: `qm-peer-${e.rid}` }
      const first = await deliver(delivery)
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { targetSessionId: e.sid, resumed: true } })
      expect(await deliver(delivery)).toMatchObject({ ok: true, result: { duplicate: true } })
      await idle(e)
      expect(await deliver({ ...delivery, text: 'and the brushes are clean', messageId: `qm-peer2-${e.rid}` })).toMatchObject({ ok: true })
      await idle(e)
      expect(given(e, 'the paint is dry')).toBe(1)
      expect(given(e, 'the brushes are clean')).toBe(1)
    }
  }, 120_000)

  it('a turn that takes no words: what another session, an answer or the leader has for it is written nowhere, and goes in once after the turn', async () => {
    const gate = path.join(base, 'gate-doors')
    expect(await send(plain, 'qm-doors-run', `status-slow-tool status-gate ${gate}`)).toMatchObject({ ok: true })
    const from = { sid: 'dddddddd-1111-4111-8111-111111111111', host: 'newdev', taskId: 'mlead-0001', title: 'Lead' }
    const peer = { kind: 'peer', from, expect_reply: false, start: true, to: plain.taskId, text: 'the paint pot is empty', messageId: 'qm-doors-peer' }
    const reply = { kind: 'text', toSid: plain.sid, fromSessionId: from.sid, text: 'the answer is seven', messageId: 'qm-doors-reply', reply: true, requestId: 'rq-abcdef123456', start: true }
    // An approval's telling, as core/leader/led-asks-tell.ts sends it.
    const told = { kind: 'text', toSid: plain.sid, text: 'your ask was answered', messageId: 'qm-doors-told' }
    expect(await deliver(peer)).toMatchObject({ ok: false, errorKind: 'needs_leader', detail: { why: 'not_started', code: 'turn_active' } })
    for (const d of [reply, told]) expect(await deliver(d)).toMatchObject({ ok: false, errorKind: 'not_running' })
    fs.writeFileSync(gate, '')
    await idle(plain)
    for (const d of [peer, reply, told]) {
      expect(given(plain, d.text)).toBe(0)
      expect(await deliver(d)).toMatchObject({ ok: true }); await idle(plain)
      expect(given(plain, d.text)).toBe(1)
    }
  }, 60_000)

  it('a stopped session: one it has from before is a duplicate, one sent before the stop does not start it, one sent after does', async () => {
    const first = await stop(steers)
    expect(await resume(steers, 'qm-stop-1', 'count the shelves', null)).toMatchObject({ ok: false, reason: 'session_stopped' })
    expect(await resume(steers, 'qm-stop-1', 'count the shelves', first)).toMatchObject({ ok: true, pid: expect.any(Number) })
    await idle(steers)
    await stop(steers)
    expect(await resume(steers, 'qm-stop-1', 'count the shelves', first)).toMatchObject({ ok: true, duplicate: true, pid: null })
    expect(await resume(steers, 'qm-stop-2', 'count the hooks', first)).toMatchObject({ ok: false, reason: 'session_stopped' })
    expect(await resume(steers, 'qm-stop-3', 'count the pegs')).toMatchObject({ ok: true }); await idle(steers)
    expect(['count the shelves', 'count the hooks', 'count the pegs'].map((w) => given(steers, w))).toEqual([1, 0, 1])
  }, 60_000)

  it('the switch off: such a session is the server\'s alone, as before, and what it was given is still found', async () => {
    const say = (on: boolean) => bridge.request('leader.witness', { walnutId: WALNUT, epoch, engineDirect: on })
    const peer = { kind: 'peer', from: { sid: 'dddddddd-1111-4111-8111-111111111111', host: 'newdev', taskId: 'mlead-0001', title: 'Lead' }, expect_reply: false, start: true, to: plain.taskId, text: 'the brush is dry', messageId: 'qm-off-peer' }
    const told = { kind: 'text', toSid: plain.sid, text: 'your ask was answered twice', messageId: 'qm-off-told' }
    await say(false)
    expect(await deliver(peer)).toMatchObject({ ok: false, errorKind: 'hub_unreachable' })
    expect(await deliver(told)).toMatchObject({ ok: false, errorKind: 'not_running' })
    expect(await bridge.request('status', { sid: plain.sid })).toMatchObject({ exists: false })
    expect(await bridge.request('bridgeResume', { sid: plain.sid, message: 'the brush is dry', messageId: 'qm-off-1', stopFence: null })).toMatchObject({ ok: false })
    expect(await bridge.request('markers.find', { sid: plain.sid, ids: ['qm-doors-peer', 'qm-off-1'] })).toMatchObject({ found: ['qm-doors-peer'], complete: true })
    expect(given(plain, 'the brush is dry')).toBe(0)
    await say(true)
    expect(await deliver(peer)).toMatchObject({ ok: true }); await idle(plain)
    expect(given(plain, 'the brush is dry')).toBe(1)
  }, 60_000)

  it('the server back: it hears of each act, and a message it still holds is not given twice', async () => {
    await macComes()
    const drained = await macCall({ cmd: 'offline.drain', home: HOME, kinds: ['session-act'] })
    const kinds = (drained.records as any[]).map((r) => r.act ?? r.kind)
    expect(kinds.filter((k) => k === 'stop')).toHaveLength(4)
    // Each with who asked for it, as the companion said.
    expect((drained.records as any[]).filter((r) => r.kind === 'stop').map((r) => r.by)).toEqual(Array(4).fill('session:s-1'))
    // Every one of them ended a worker that ran.
    expect((drained.records as any[]).filter((r) => r.kind === 'stop' && r.idle)).toEqual([])
    expect(kinds.filter((k) => k === 'interrupt')).toHaveLength(4)
    expect(kinds).toContain('queue-remove')
    // Until it took them, its words for that session wait here.
    const words = { cmd: 'acpSend', sid: steers.rid, budgetSid: steers.sid, text: 'waits for you', walnutMessageId: 'qm-waits-1', commandId: 'acp-prompt:qm-waits-1' }
    await macCall({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: ['session-act'] })
    await macCall({ cmd: 'leader.claim', home: HOME })
    expect(await macCall(words)).toMatchObject({ ok: false, errorKind: 'budget_checking' })
    await macCall({ cmd: 'offline.ack', home: HOME, seqs: (drained.records as any[]).map((r) => r.seq) })
    // It sends what the companion gave the session meanwhile, as a prompt or into a turn: taken before.
    const again = (id: string) => macCall({ ...words, text: 'count the chairs', walnutMessageId: id, commandId: `acp-prompt:${id}` })
    expect((await again('qm-idle-acp-steers')).result).toMatchObject({ repeated: true })
    expect((await again('qm-mid-1')).result).toMatchObject({ repeated: true, steered: true })
    expect(given(steers, 'count the chairs')).toBe(1)
  }, 60_000)

  /** The mode the live worker says it runs in: asked after everything asked of it before. */
  const mode = async (e: Engine) => ((await macCall({ cmd: 'acpState', sid: e.rid })).result.configOptions as Array<{ id: string; currentValue: string }>).find((c) => c.id === 'mode')!.currentValue
  /** The server back, and what was done meanwhile taken by it. */
  const macTakes = async () => {
    await macCall({ cmd: 'host.slice', slice: slice() })
    await macCall({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: ['session-act'] })
    await macCall({ cmd: 'leader.claim', home: HOME })
    const drained = await macCall({ cmd: 'offline.drain', home: HOME, kinds: ['session-act'] })
    await macCall({ cmd: 'offline.ack', home: HOME, seqs: (drained.records as any[]).map((r) => r.seq) })
  }
  const macLeaves = async () => { mac.close(); epoch += 10; await lead() }

  it('the process manager started again under a live session: stopped and started once more here, it runs in the mode the person chose', async () => {
    expect(await mode(plain)).toBe('read-only')
    const old = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8'), 10)
    process.kill(old, 'SIGTERM')
    await until(() => { try { process.kill(old, 0); return false } catch { return true } }, 'the old one to end', 40_000)
    for (const f of ['daemon.port', 'daemon.pid']) fs.rmSync(path.join(dir, f), { force: true })
    await boot()
    await macCall({ cmd: 'host.slice', slice: slice() })
    await macCall({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: ['session-act'] })
    await macCall({ cmd: 'leader.claim', home: HOME })
    // The server takes the live worker back, and sets nothing again: its settings are in place.
    let taken: any
    await until(async () => { taken = await macCall({ cmd: 'acpStart', sid: plain.rid, cwd: base, home: HOME, ownerHome: HOME, workerCmd: [process.execPath, acpWorkerBundle()], adapterCmd: [process.execPath, MOCK_ENGINE], providerSessionId: plain.sid, survive: true, env: { MOCK_ACP_PROMPT_LOG: plain.prompts, MOCK_ACP_SESSION_LOG: plain.loads, MOCK_ACP_NO_STEERING: '1' } }); return taken.ok }, 'the server to take it back')
    expect(taken.alive).toBe(true)
    await macCall({ cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${bridge.port}/bridge`, token: 't', hostAlias: 'devbox' })
    mac.close()
    epoch = 9
    await lead()
    await stop(plain)
    expect(await resume(plain, 'qm-mode-1', 'carry on with the shed')).toMatchObject({ ok: true, pid: expect.any(Number) })
    await idle(plain)
    await macComes()
    expect(await mode(plain)).toBe('read-only')
    expect(given(plain, 'carry on with the shed')).toBe(1)
  }, 200_000)

  it('the server back sends the stop it took once more, by its id: the worker started since works on, and a new stop ends it', async () => {
    await macLeaves()
    const away = await stop(plain)
    const up = await resume(plain, 'qm-once-1', 'carry on with the fence')
    expect(up).toMatchObject({ ok: true, pid: expect.any(Number) })
    await idle(plain)
    await macComes()
    await macTakes()
    const byServer = (stopRequestId: string) => macCall({ cmd: 'stop', sid: plain.sid, reason: 'user', stopRequestId, home: HOME, initiator: 'human' })
    const works = () => { try { process.kill(up.pid, 0); return true } catch { return false } }
    expect(await byServer(away)).toMatchObject({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true })
    expect(works()).toBe(true)
    expect((await macCall({ cmd: 'acpState', sid: plain.rid })).ok).toBe(true)
    const kept = JSON.parse(fs.readFileSync(path.join(dir, 'resume-records', `${plain.sid}.stop.json`), 'utf8'))
    expect(kept).toMatchObject({ id: away, found: { pid: expect.any(Number) } })
    expect(kept.found.pid).not.toBe(up.pid)
    expect(await byServer(randomUUID())).toMatchObject({ ok: true, stopped: true })
    expect(works()).toBe(false)
    // Left as the next case finds it: at work, its server here.
    await macLeaves()
    expect(await resume(plain, 'qm-once-2', 'and the gate', null)).toMatchObject({ ok: true })
    await idle(plain)
    await macComes()
  }, 200_000)

  it.each([['its control', 'by-control', 'agent-full-access'], ['a mode of its own', 'by-mode', 'agent'], ['the narrower one again', 'by-mode', 'read-only']])('an engine that moved to another mode itself (%s) is started again in that one', async (_how, by, to) => {
    await macCall({ cmd: 'acpState', sid: plain.rid })
    expect(await send(plain, `qm-moves-${to}-${by}`, `engine-moves-mode ${by} ${to}`)).toMatchObject({ ok: true })
    await idle(plain)
    expect(await mode(plain)).toBe(to)
    await stop(plain)
    expect(await resume(plain, `qm-moved-${to}-${by}`, `carry on in ${to}`)).toMatchObject({ ok: true, pid: expect.any(Number) })
    await idle(plain)
    expect(await mode(plain)).toBe(to)
  }, 60_000)

  it('a mode the server changed where this machine could not hear it: nothing is started in the older one, until the server did', async () => {
    const asked = (engineModes: Record<string, string>, messageId: string) => bridge.request('bridgeResume', { sid: plain.sid, message: 'carry on narrower', messageId, stopFence: lastStop.get(plain.sid), engineModes, ...ENGINE })
    await stop(plain)
    expect(await asked({ [plain.sid]: 'plan' }, 'qm-narrow-1')).toMatchObject({ ok: false, reason: 'mode_changed', notWritten: true, waits: 'primary' })
    expect(await status(plain)).toMatchObject({ alive: false })
    // Another session's message on this machine meets the same rule.
    const peer = { kind: 'peer', from: { sid: 'dddddddd-1111-4111-8111-111111111111', host: 'newdev', taskId: 'mlead-0001', title: 'Lead' }, expect_reply: false, start: true, to: plain.taskId, text: 'carry on narrower', messageId: 'qm-narrow-2' }
    expect(await deliver(peer)).toMatchObject({ ok: false, errorKind: 'needs_leader', detail: { why: 'not_started', code: 'mode_changed' } })
    expect(given(plain, 'carry on narrower')).toBe(0)
    // The server starts it in its mode and says which one that is with its message.
    await macTakes()
    expect((await macCall({ cmd: 'acpStart', sid: plain.rid, cwd: base, home: HOME, ownerHome: HOME, workerCmd: [process.execPath, acpWorkerBundle()], adapterCmd: [process.execPath, MOCK_ENGINE], providerSessionId: plain.sid, survive: true, env: { MOCK_ACP_PROMPT_LOG: plain.prompts, MOCK_ACP_SESSION_LOG: plain.loads, MOCK_ACP_NO_STEERING: '1' } })).ok).toBe(true)
    expect(await macCall({ cmd: 'acpSetConfigOption', sid: plain.rid, commandId: 'cfg-2', configId: 'collaboration_mode', value: 'plan' })).toMatchObject({ ok: true })
    expect(await macCall({ cmd: 'acpSend', sid: plain.rid, budgetSid: plain.sid, text: 'plan it first', walnutMessageId: 'qm-narrow-3', commandId: 'acp-prompt:qm-narrow-3', walnutMode: 'plan' })).toMatchObject({ ok: true })
    await idle(plain); await mode(plain)
    await macLeaves()
    await stop(plain)
    expect(await asked({ [plain.sid]: 'plan' }, 'qm-narrow-4')).toMatchObject({ ok: true })
    await idle(plain)
    expect(given(plain, 'carry on narrower')).toBe(1)
  }, 90_000)

  it('its conversation does not load: no worker is left without one, and the server\'s own way, a new conversation, goes through', async () => {
    await macComes()
    stuck = await startEngine('stuck', 'mstuck-0004', { MOCK_ACP_FAIL_LOAD: '1' })
    await macTakes()
    expect(await macCall({ cmd: 'acpSend', sid: stuck.rid, budgetSid: stuck.sid, text: 'hello there', walnutMessageId: 'qm-stuck-0', commandId: 'acp-prompt:qm-stuck-0', walnutMode: 'default' })).toMatchObject({ ok: true })
    await idle(stuck); await mode(stuck)
    await macLeaves()
    await stop(stuck)
    for (const id of ['qm-stuck-1', 'qm-stuck-1', 'qm-stuck-2']) {
      expect(await resume(stuck, id, 'count the lamps')).toMatchObject({ ok: false, reason: 'load_failed', notWritten: true, waits: 'primary' })
      expect(await status(stuck)).toMatchObject({ alive: false, pid: null })
    }
    expect(given(stuck, 'count the lamps')).toBe(0)
    await macComes()
    await macTakes()
    const up = await macCall({ cmd: 'acpStart', sid: stuck.rid, cwd: base, home: HOME, ownerHome: HOME, workerCmd: [process.execPath, acpWorkerBundle()], adapterCmd: [process.execPath, MOCK_ENGINE], providerSessionId: stuck.sid, survive: true, env: { MOCK_ACP_PROMPT_LOG: stuck.prompts, MOCK_ACP_SESSION_LOG: stuck.loads, MOCK_ACP_FAIL_LOAD: '1' } })
    expect(up).toMatchObject({ ok: false, errorKind: 'load_failed' })
    expect(await macCall({ cmd: 'acpNewSession', sid: stuck.rid, cwd: base, mcpServers: [] })).toMatchObject({ ok: true })
    expect(await macCall({ cmd: 'acpSend', sid: stuck.rid, text: 'count the lamps', walnutMessageId: 'qm-stuck-1', commandId: 'acp-prompt:qm-stuck-1' })).toMatchObject({ ok: true })
    await idle(stuck)
    expect(given(stuck, 'count the lamps')).toBe(1)
  }, 120_000)

  it('this host\'s own server reads what each one does now, and when its turns began and ended, from its worker', async () => {
    // The process manager starts that server and hands it a token: the one socket it answers as that server's.
    const out = path.join(base, 'server.jsonl'), entry = path.join(base, 'server.cjs')
    fs.writeFileSync(entry, `require('fs').appendFileSync(process.env.FAKE_OUT, JSON.stringify({ token: process.env.WALNUT_FOLLOWER_TOKEN }) + '\\n')\nprocess.on('SIGTERM', () => process.exit(0))\nsetInterval(() => {}, 1 << 30)\n`)
    await macTakes()
    expect(await macCall({ cmd: 'server.configure', home: HOME, spec: { v: 1, home: HOME, walnutId: WALNUT, command: process.execPath, args: [entry], cwd: base, env: { FAKE_OUT: out }, log: path.join(base, 'server.log'), port: 41_237, settings: { expose: { enabled: false } } } })).toMatchObject({ ok: true })
    await until(() => lines(out).length > 0, 'the host\'s server')
    await macLeaves()
    await macComes() // This socket speaks for no primary: it is that server's.
    await until(async () => (await macCall({ cmd: 'follower.hello', walnutId: WALNUT, home: HOME, token: lines(out).at(-1).token })).ok === true, 'its link')
    const told = async (sid: string) => ((await macCall({ cmd: 'follower.sessions' })).sessions as any[]).find((s) => s.sid === sid)
    for (const e of [steers, plain]) {
      if (!(await status(e)).alive) { await resume(e, `qm-up-${e.rid}`, 'here again'); await idle(e) }
      const from = new Date().toISOString(), gate = path.join(base, `gate-live-${e.rid}`)
      expect(await send(e, `qm-live-${e.rid}`, `status-slow-tool status-gate ${gate}`)).toMatchObject({ ok: true })
      await until(async () => (await told(e.sid)).state === 'working', 'it to read at work')
      const atWork = await told(e.sid)
      expect(atWork.worker).toBe(true)
      expect(atWork.moves[0]).toMatchObject({ state: 'working' })
      fs.writeFileSync(gate, '')
      await until(async () => (await told(e.sid)).state === 'idle', 'it to read at rest')
      const rest = await told(e.sid)
      expect(rest).toMatchObject({ worker: true, lastTurn: 'completed', moves: expect.any(Array) })
      expect(rest.moves.slice(0, 2)).toMatchObject([{ state: 'idle', end: 'completed' }, { state: 'working' }])
      expect(rest.moves[1].at >= from && rest.moves[0].at >= rest.moves[1].at && rest.lastActiveAt >= from).toBe(true)
      // What it waits for a person for, and no more once it is answered.
      await send(e, `qm-ask-${e.rid}`, 'exec-permission-test {"title":"list files","kind":"execute"}')
      await until(async () => !!(await told(e.sid)).prompt, 'its request')
      const { requestId } = (await told(e.sid)).prompt
      expect(await control(e, 'permission', { requestId, allow: true })).toMatchObject({ ok: true })
      await until(async () => (await told(e.sid)).state === 'idle', 'its turn to end')
      expect((await told(e.sid)).prompt).toBeUndefined()
      // A turn its engine failed.
      await send(e, `qm-fails-${e.rid}`, 'an error please')
      await until(async () => (await told(e.sid)).lastTurn === 'failed', 'a failed turn')
      expect((await told(e.sid)).moves.slice(0, 2)).toMatchObject([{ state: 'idle', end: 'failed' }, { state: 'working' }])
      await stop(e)
      expect(await told(e.sid)).toMatchObject({ state: 'stopped', worker: true, moves: expect.arrayContaining([expect.objectContaining({ state: 'stopped' })]) })
    }
    // A Claude Code session that never ran here: nothing is known of it.
    expect((await told('aaaaaaaa-1111-4111-8111-111111111111')).state).toBeUndefined()
  }, 120_000)
})
