/**
 * The companion, leading, starts the session of a task on its own machine ('leader-start-v1',
 * src/providers/leader-start-core.ts), on a REAL process manager:
 *
 *   test as the primary ==trusted WS==> process manager: leader.configure, host.slice, the session template
 *   test as the companion ==bridge==> leader.claim (its own machine), leader.start, leader.sessions
 *
 * What's real: the process, its journal and pending starts on disk, the argv filled from the template
 * and the CLI it starts (a mock that logs its argv and stays up). Pinned:
 *   - one CLI for a start asked twice, asked under another session id, asked at one moment, and asked
 *     again after the process died between the CLI and its record;
 *   - nothing starts on another host, for a primary that cannot take it over, past the claim's limit,
 *     or for a companion that lost the lead; each says nothing was started;
 *   - a session whose record waits for its task is answered by the machine's own server (its real local calls,
 *     by its own view of the leader) while the primary is back, and every other session by the primary; where
 *     that machine has none (the companion's own), its messages and memory are held and the rest says so;
 *   - another machine's own server starts a task of the primary's over its socket once the companion gave it
 *     ('start-given-v1', start-given-core.ts): asked with the task's id alone, and one that is still coming up is
 *     said in every drain, beside other records too;
 *   - the start is a `run: 'task'` record the primary drains, and leader.sessions lists it until then, and under
 *     `starting` before that.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import { BUN, cleanupFollowerTwins, cmd, connectWs, gatewayCall, lines, linkFollower, nextFrameId, spawnFollowerTwin, startMockSession, waitFor, type Daemon } from '../helpers/follower-twin-rig.js'
import { startCompanionBridge, type CompanionBridge } from '../helpers/companion-bridge-rig.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { buildRoutineSpawnTemplate } from '../../src/providers/spawn-template.js'
import { compactHookArgs } from '../../src/providers/hook-files.js'
import { createLocalCalls } from '../../src/replica/local-calls.js'
import { presenceOf } from '../../src/replica/presence.js'
import { setSelfApiRoot } from '../../src/lib/self-api-root.js'
import type { FollowerView } from '../../src/host-server/daemon-link.js'

const HOME = '/fixture/marina-home'
const WALNUT = 'w-marina'
const TASK_OLD = 'mtaskold-0001'
const SID_OLD = '11111111-1111-4111-8111-111111111111'
const T = 1_500

/** The CLI a template names: logs its argv, answers each message, stays up. */
const mockCli = (log: string) => `#!${process.execPath}
const fs = require('fs')
const argv = process.argv.slice(2)
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined }
const sid = at('--session-id') || at('--resume') || 'none'
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, sid, argv, cwd: process.cwd() }) + '\\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c.toString('utf8')
  let nl
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (!m || m.type !== 'user') continue
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  }
})
setInterval(() => {}, 1 << 30)
`

let base = ''
let n = 0
const started: number[] = []
const bridges: CompanionBridge[] = []

interface Rig { d: Daemon; companion: CompanionBridge; cwd: string; log: string; name: string; restart: () => Promise<void>; claim: (over?: Record<string, unknown>) => Promise<Record<string, unknown>>
  mac: () => Promise<WebSocket>; start: (over?: Record<string, unknown>) => Promise<Record<string, any>>; list: () => Promise<Record<string, any>>; clis: () => string[] }

/** A machine the primary configured, then left; the companion holds the lead at epoch 2. */
async function rig(o: { host?: string; onCall?: NonNullable<Parameters<typeof startCompanionBridge>[0]>['onCall']; drains?: string[]; env?: Record<string, string>; ownServer?: boolean; liveLimit?: number } = {}): Promise<Rig> {
  const name = `ls${++n}`
  const companion = await startCompanionBridge({ onCall: o.onCall })
  bridges.push(companion)
  const cwd = path.join(base, `${name}-work`)
  fs.mkdirSync(cwd)
  const log = path.join(base, `${name}-cli.jsonl`)
  const mock = path.join(base, `${name}-cli.cjs`)
  fs.writeFileSync(mock, mockCli(log), { mode: 0o755 })
  const spawnIt = (env?: Record<string, string>) => spawnFollowerTwin({ base, name, takeoverMs: T, quietMs: T, beatMs: 120_000, started, env })
  const claimBody = { walnutId: WALNUT, epoch: 2, ownServer: o.ownServer ?? true, liveLimit: o.liveLimit ?? 4 }
  const mac = async () => {
    const ws = await connectWs(r.d.port)
    expect((await cmd(ws, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: o.drains ?? [...MAC_DRAINS] })).ok).toBe(true)
    return ws
  }
  const r: Rig = {
    d: await spawnIt(o.env), companion, cwd, log, name, mac,
    claim: async (over = {}) => {
      const end = Date.now() + 30_000
      for (;;) {
        const c = await companion.request('leader.claim', { ...claimBody, ...over })
        if (c.ok === true || Date.now() > end) return c
        await new Promise((done) => setTimeout(done, 200))
      }
    },
    restart: async () => {
      await waitFor(() => !companion.linked(), 20_000, 'the old link to close')
      for (const f of ['daemon.port', 'daemon.pid']) fs.rmSync(path.join(r.d.dir, f), { force: true })
      r.d = await spawnIt()
      const ws = await connectWs(r.d.port)
      await cmd(ws, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'newdev' })
      ws.close()
      await waitFor(() => companion.linked(), 20_000, 'the bridge')
      // The lead is on disk: the companion goes on at its epoch, no new claim.
    },
    start: (over = {}) => companion.request('leader.start', {
      walnutId: WALNUT, epoch: 2, sid: randomUUID(), taskId: 'mtasknew-0002', title: 'Count the ropes', cwd, mode: 'default', firstMessage: 'Count the ropes', context: '', ...over,
    }) as Promise<Record<string, any>>,
    list: () => companion.request('leader.sessions', { walnutId: WALNUT, epoch: 2 }) as Promise<Record<string, any>>,
    clis: () => lines(log).map((l) => String(l.sid)),
  }
  const setup = await mac()
  expect((await cmd(setup, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'newdev' })).ok).toBe(true)
  await waitFor(() => companion.linked(), 20_000, 'the bridge')
  expect((await cmd(setup, { cmd: 'host.slice', slice: {
    v: 1, home: HOME, hash: `h-${name}`, asOf: Date.now(), host: o.host ?? '__cloudbox__',
    sessions: [{ sid: SID_OLD, taskId: TASK_OLD, title: 'Paint the hull' }],
    tasks: [{ id: TASK_OLD, title: 'Paint the hull', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {},
  } })).ok).toBe(true)
  const built = buildRoutineSpawnTemplate({ home: HOME, hostKey: o.host ?? '__cloudbox__', cliCommand: mock, env: {} })
  const template = { ...built, argv: compactHookArgs(built.argv) }
  expect((await cmd(setup, { cmd: 'leader.spawnTemplate', home: HOME, template, use: 'routine' })).ok).toBe(true)
  setup.close()
  expect(await r.claim()).toMatchObject({ ok: true })
  return r
}

const journalOf = (r: Rig) => fs.readFileSync(path.join(r.d.dir, 'spawn-journal.jsonl'), 'utf8')

describe.skipIf(!BUN)('the companion starts a task\'s session on its own machine (real process manager)', () => {
  beforeAll(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'wls-')) })
  afterAll(async () => {
    for (const b of bridges) await b.close()
    await cleanupFollowerTwins(base, started)
  }, 60_000)

  it('starts it once: asked again it is that start, under another id it is refused, and the primary drains one run of the task', async () => {
    const r = await rig()
    const sid = randomUUID()
    const one = await r.start({ sid, messageId: 'qm-start-ropes' })
    expect(one, JSON.stringify(one)).toMatchObject({ ok: true, sid, taskId: 'mtasknew-0002', mode: 'default', cwd: r.cwd })
    // The line that opens its turn went into the stream with the words (`ordered`): written after the start, it came
    // behind the answer of a quick turn, and that turn read as never ended.
    const opens = lines(path.join(r.d.dir, 'streams', `${sid}.jsonl`)).filter((l) => l.subtype === 'walnut-injected')
    expect(opens).toEqual([expect.objectContaining({ walnutMessageId: 'qm-start-ropes', walnutDelivery: 'ordered', message: { role: 'user', content: expect.stringContaining('Count the ropes') } })])
    expect(await r.start({ sid })).toMatchObject({ ok: true, sid, duplicate: true })
    // The task has its session: another start of it is no kept start either (`nothingStarted` is not said).
    const other = await r.start()
    expect(other).toMatchObject({ ok: false, errorKind: 'session_exists', existing: sid })
    expect(other.nothingStarted).toBeUndefined()
    // A task with a session the primary's copy names.
    expect(await r.start({ taskId: TASK_OLD })).toMatchObject({ ok: false, errorKind: 'session_exists', existing: SID_OLD })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    expect(r.clis()).toEqual([sid])

    const listed = await r.list()
    expect(listed.sessions).toEqual([expect.objectContaining({ sid, taskId: 'mtasknew-0002', title: 'Count the ropes', cwd: r.cwd, mode: 'default', state: expect.stringMatching(/working|idle/) })])
    expect(listed.modes).toMatchObject({ [sid]: 'default' })
    // On the companion's bridge alone: the same question, lead and epoch on a link of this machine is refused.
    const near = await connectWs(r.d.port)
    const refused = await cmd(near, { cmd: 'leader.sessions', walnutId: WALNUT, epoch: 2 })
    near.close()
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('the cloud bridge only') })
    expect(refused).not.toHaveProperty('sessions')

    const mac = await r.mac()
    const drained = await cmd(mac, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })
    mac.close()
    expect(drained.records.filter((x: { kind: string }) => x.kind === 'session')).toEqual([expect.objectContaining({ sid, taskId: 'mtasknew-0002', host: '__cloudbox__', run: 'task' })])
  }, 90_000)

  it('two starts of one task at one moment: one CLI', async () => {
    const r = await rig()
    const [a, b] = await Promise.all([r.start(), r.start()])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect([a, b].find((x) => !x.ok)).toMatchObject({ errorKind: 'session_exists' })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    expect(r.clis()).toHaveLength(1)
  }, 60_000)

  it('the process dies between the CLI and its record: the start asked again is the same one, and one record is kept', async () => {
    const r = await rig({ env: { WALNUT_TEST_DIE_AFTER_ASK_SPAWN: '1' } })
    const sid = randomUUID()
    const lost = r.start({ sid }).catch((e: Error) => e.message)
    await r.restart()
    expect(await r.start({ sid })).toMatchObject({ ok: true, sid, duplicate: true })
    expect(await r.start()).toMatchObject({ ok: false, errorKind: 'session_exists', existing: sid })
    expect(r.clis()).toEqual([sid])
    expect((await r.list()).sessions).toHaveLength(1)
    await lost
  }, 90_000)

  it('the process dies with the start written down and no CLI yet: nothing ran, and the start asked again starts it', async () => {
    const r = await rig({ env: { WALNUT_TEST_DIE_AFTER_ASK_SPAWN: '1' } })
    const first = randomUUID(), sid = randomUUID(), taskId = 'mtasknew-0004'
    const pending = path.join(base, `${r.name}-j`, 'offline-host', 'pending-starts')
    const lost = r.start({ sid: first }).catch((e: Error) => e.message)
    await waitFor(() => !r.companion.linked(), 20_000, 'the process to die')
    // What it leaves on disk for a start, as it would be for one whose CLI it had no time to run.
    const left = path.join(pending, fs.readdirSync(pending).find((f) => f.endsWith(`-${first}.json`))!)
    const entry = JSON.parse(fs.readFileSync(left, 'utf8'))
    fs.writeFileSync(left.replace(first, sid), JSON.stringify({ ...entry, sid, opId: 'start-second-session', record: { ...entry.record, sid, taskId } }))
    await r.restart()
    expect((await r.list()).sessions.map((s: { sid: string }) => s.sid)).toEqual([first])
    expect(fs.readdirSync(pending)).toEqual([])
    const again = await r.start({ sid, taskId })
    expect(again).toMatchObject({ ok: true, sid })
    expect(again.duplicate).toBeUndefined()
    await waitFor(() => r.clis().length === 2, 20_000, 'the CLI')
    expect(r.clis()).toEqual([first, sid])
    await lost
  }, 90_000)

  it('the process dies with the record kept: the start asked again starts nothing', async () => {
    const r = await rig()
    const sid = randomUUID()
    expect(await r.start({ sid })).toMatchObject({ ok: true })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    process.kill(r.d.pid, 'SIGKILL')
    await r.restart()
    expect(await r.start({ sid })).toMatchObject({ ok: true, sid, duplicate: true })
    expect(await r.start()).toMatchObject({ ok: false, errorKind: 'session_exists', existing: sid })
    expect(r.clis()).toEqual([sid])
  }, 90_000)

  it('starts nothing, and says so: past the limit, for an older primary, on another host, for a claim that is not this machine\'s, without the lead', async () => {
    const no = { ok: false, nothingStarted: true }
    const full = await rig({ liveLimit: 0 })
    expect(await full.start()).toMatchObject({ ...no, errorKind: 'needs_leader', detail: { why: 'machine_full' } })
    expect(await full.start({ epoch: 1 })).toMatchObject({ ...no, errorKind: 'stale_epoch' })
    // A person's start passes a full machine, as their message does.
    expect(await full.start({ person: true })).toMatchObject({ ok: true })
    expect(full.clis().length).toBeLessThanOrEqual(1)

    const older = await rig({ drains: MAC_DRAINS.filter((k) => k !== 'task-start-companion') })
    expect(await older.start()).toMatchObject({ ...no, errorKind: 'needs_leader', detail: { why: 'mac_too_old' } })
    // A task that runs here: that is the answer, never "nothing was started".
    const runs = await older.start({ taskId: TASK_OLD })
    expect(runs).toMatchObject({ ok: false, errorKind: 'session_exists', existing: SID_OLD })
    expect(runs.nothingStarted).toBeUndefined()

    // The companion says "my own machine" to a host the primary knows as another.
    const other = await rig({ host: 'newdev' })
    expect(await other.start()).toMatchObject({ ...no, errorKind: 'not_own_machine' })
    // Its list is told to the companion that leads it, of what was started there by itself: nothing here
    // (tests/core/leader/host-started.test.ts), and to no other epoch.
    expect(await other.list()).toMatchObject({ ok: true, sessions: [], starting: [], modes: {} })
    expect(await other.companion.request('leader.sessions', { walnutId: WALNUT, epoch: 1 })).toMatchObject({ ok: false, errorKind: 'stale_epoch' })
    const unclaimed = await rig({ ownServer: false })
    expect(await unclaimed.start()).toMatchObject({ ...no, errorKind: 'not_own_machine' })
    expect([...older.clis(), ...other.clis(), ...unclaimed.clis()]).toEqual([])
  }, 150_000)

  it('the companion restarted with its own-machine switch off: what it started here is still listed and stopped, and nothing new starts', async () => {
    const r = await rig()
    const sid = randomUUID()
    expect(await r.start({ sid })).toMatchObject({ ok: true })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    expect(await r.claim({ epoch: 3, ownServer: undefined, liveLimit: undefined })).toMatchObject({ ok: true })
    const lead = { walnutId: WALNUT, epoch: 3 }
    const sids = async () => (await r.companion.request('leader.sessions', lead)).sessions?.map((x: { sid: string }) => x.sid)
    expect(await sids()).toEqual([sid])
    expect(await r.companion.request('leader.start', { ...lead, sid: randomUUID(), taskId: 'mtasknew-0002', title: 'x', cwd: r.cwd, mode: 'default', firstMessage: 'x', context: '' }))
      .toMatchObject({ ok: false, errorKind: 'not_own_machine' })
    expect(await r.companion.request('leader.control', { ...lead, action: 'stop', sid, stopRequestId: randomUUID(), requestedAt: new Date().toISOString() }))
      .toMatchObject({ ok: true })
    expect(await sids()).toEqual([sid])
  }, 60_000)

  it('a start is listed as under way until its record is, and asked again for a primary that is an older one by then it is that same start', async () => {
    const r = await rig()
    const sid = randomUUID()
    const going = r.start({ sid })
    const listed = await r.list()
    expect([...listed.starting, ...listed.sessions]).toEqual([expect.objectContaining({ sid, taskId: 'mtasknew-0002' })])
    expect(await going).toMatchObject({ ok: true, sid })
    const then = await r.list()
    expect([then.starting, then.sessions.map((s: { sid: string }) => s.sid)]).toEqual([[], [sid]])

    const older = await connectWs(r.d.port)
    expect((await cmd(older, { cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: MAC_DRAINS.filter((k) => k !== 'task-start-companion') })).ok).toBe(true)
    older.close()
    expect(await r.start({ taskId: 'mtasknew-0003' })).toMatchObject({ ok: false, nothingStarted: true, detail: { why: 'mac_too_old' } })
    expect(await r.start({ sid })).toMatchObject({ ok: true, sid, duplicate: true })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    expect(r.clis()).toEqual([sid])
  }, 60_000)

  it('only checked: every refusal of a start, and nothing is started or kept; a task of the primary\'s own needs its word, and the record says whose it is', async () => {
    const r = await rig()
    const sid = randomUUID()
    expect(await r.start({ sid, check: true })).toMatchObject({ ok: true, checked: true })
    expect(await r.start({ check: true, cwd: '/no/such/folder' })).toMatchObject({ ok: false, nothingStarted: true, detail: { why: 'cwd_missing' } })
    expect(await r.start({ check: true, mode: 'made-up' })).toMatchObject({ ok: false, nothingStarted: true })
    expect(await r.list()).toMatchObject({ sessions: [], starting: [] })
    // The same start, for real, after its check.
    expect(await r.start({ sid, primaryTask: true })).toMatchObject({ ok: true, sid })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    expect(r.clis()).toEqual([sid])
    const mac = await r.mac()
    const records = (await cmd(mac, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })).records as Array<Record<string, any>>
    expect(records.find((x) => x.kind === 'session' && x.sid === sid)).toMatchObject({ run: 'task', primaryTask: true })
    mac.close()

    const full = await rig({ liveLimit: 0 })
    expect(await full.start({ check: true })).toMatchObject({ ok: false, nothingStarted: true, detail: { why: 'machine_full' } })
    const older = await rig({ drains: MAC_DRAINS.filter((k) => k !== 'task-start-primary') })
    expect(await older.start({ primaryTask: true })).toMatchObject({ ok: false, nothingStarted: true, detail: { why: 'mac_too_old' } })
    expect(await older.start({ check: true })).toMatchObject({ ok: true, checked: true })
    expect([...full.clis(), ...older.clis()]).toEqual([])
  }, 120_000)

  it('one place left and two starts of one moment: one starts, the other is left to the primary', async () => {
    const r = await rig({ liveLimit: 1 })
    const [a, b] = await Promise.all([r.start(), r.start({ taskId: 'mtasknew-0003' })])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect([a, b].find((x) => !x.ok)).toMatchObject({ errorKind: 'needs_leader', detail: { why: 'machine_full' }, nothingStarted: true })
  }, 60_000)

  it('the primary is back and takes the start over, with no server of its own on this machine: that session\'s messages and memory are held behind it, the rest hears what is so', async () => {
    const r = await rig()
    const sid = randomUUID()
    expect(await r.start({ sid })).toMatchObject({ ok: true })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')
    const mac = await r.mac()
    const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, T / 4)
    const macAsked: string[] = []
    mac.on('message', (data) => {
      const m = JSON.parse(String(data))
      if (m.ev !== 'gateway-request') return
      macAsked.push(String(m.callerSid))
      mac.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, result: { who: 'primary' } }))
    })
    try {
      expect(await cmd(mac, { cmd: 'leader.claim', home: HOME, walnutId: WALNUT })).toMatchObject({ ok: true, holder: 'primary' })
      expect((await startMockSession({ base, name: r.name, d: r.d, mac, sid: SID_OLD, home: HOME, task: TASK_OLD })).ok).toBe(true)
      const drain = async () => (await cmd(mac, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })).records as Array<Record<string, any>>
      const asks = (name: string, args: Record<string, unknown>) => gatewayCall(r.d, sid, name, args).then((c) => c.reply as Record<string, any>)
      /** What its calls hear, whether the primary read the journal once already or not yet. */
      const during = async (n: number) => {
        const edit = await asks('task_update', { id: 'mtasknew-0002', description: 'Half counted' })
        expect(edit, JSON.stringify(edit)).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
        expect(edit.error.message).toBe('Your Mac is back and is still taking over what was done here while it was away, this session and its task included. Nothing of this call was done: ask again in a minute.')
        for (const [op, args, does] of [
          ['task_send', { to: 'mtaskfar-0009', text: `The long ones are counted ${n}` }, 'delivers this message'],
          ['agent_memory_write', { file: 'ropes.md', content: `Forty ropes ${n}` }, 'makes this write'],
        ] as const) {
          const held = await asks(op, args)
          expect(held, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true, op } })
          expect(held.result.outcome).toContain(`your Mac is back and is still taking over what was done here. Once it has this session it ${does}, once`)
        }
      }
      await during(1)
      const first = await drain()
      const run = first.find((x) => x.kind === 'session' && x.sid === sid)!
      expect(first.filter((x) => x.held === true).map((x) => [x.op, x.callerSid, x.seq > run.seq])).toEqual([['task_send', sid, true], ['agent_memory_write', sid, true]])
      expect(await cmd(mac, { cmd: 'offline.ack', home: HOME, seqs: [], waits: first.map((x) => x.seq), now: Date.now() })).toMatchObject({ ok: true })
      await during(2)
      // What it had held keeps no other session of the machine away from the primary.
      expect((await gatewayCall(r.d, SID_OLD, 'task_update', { id: TASK_OLD, description: 'Painted' })).reply).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect(macAsked).toEqual([SID_OLD])

      // Its task came: all of it is taken, in order, and its next call is the primary's.
      const all = await drain()
      expect(all.map((x) => x.op ?? x.kind)).toEqual(['session', 'task_send', 'agent_memory_write', 'task_send', 'agent_memory_write'])
      expect(await cmd(mac, { cmd: 'offline.ack', home: HOME, seqs: all.map((x) => x.seq), now: Date.now() })).toMatchObject({ ok: true, remaining: 0 })
      expect(await asks('task_update', { id: 'mtasknew-0002', description: 'All counted' })).toMatchObject({ ok: true, result: { who: 'primary' } })
    } finally {
      clearInterval(beat)
      mac.close()
    }
  }, 120_000)

  it('the primary is back and leaves the start waiting for its task: that session is answered here, by this machine\'s own server, and another by the primary', async () => {
    const r = await rig()
    const sid = randomUUID()
    expect(await r.start({ sid })).toMatchObject({ ok: true })
    await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')

    const mac = await r.mac()
    const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, T / 4)
    expect(await cmd(mac, { cmd: 'leader.claim', home: HOME, walnutId: WALNUT })).toMatchObject({ ok: true, holder: 'primary' })
    const macAsked: string[] = []
    mac.on('message', (data) => {
      const m = JSON.parse(String(data))
      if (m.ev !== 'gateway-request') return
      macAsked.push(String(m.payload?.args?.id))
      mac.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, result: { who: 'primary' } }))
    })
    // The routes of this machine's own server, as far as this call reads them.
    const patched: string[] = []
    const routes = http.createServer((req, res) => {
      if (req.method === 'PATCH') patched.push(String(req.url))
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ task: { id: 'mtasknew-0002', title: 'Count the ropes', phase: 'IN_PROGRESS' } }))
    })
    await new Promise<void>((done) => routes.listen(0, '127.0.0.1', done))
    setSelfApiRoot(`http://127.0.0.1:${(routes.address() as net.AddressInfo).port}`, { credential: true })
    let follower: WebSocket | null = null
    try {
      expect((await startMockSession({ base, name: r.name, d: r.d, mac, sid: SID_OLD, home: HOME, task: TASK_OLD })).ok).toBe(true)
      follower = (await linkFollower({ base, name: r.name, d: r.d, mac, home: HOME, walnutId: WALNUT, serverPort: 41_241 })).follower
      let view = {} as FollowerView
      const look = async () => (view = await cmd(follower!, { cmd: 'follower.status' }) as unknown as FollowerView)
      const presence = () => presenceOf({ view: { view, at: Date.now() }, now: Date.now(), suspect: {} })
      const handle = createLocalCalls({
        request: (c, params) => cmd(follower!, { cmd: c, ...params }), hostKey: 'newdev', capabilities: () => ['caller-proof-v1'],
        leaderAnswers: () => presence().answers, localTasks: async () => ({ tasks: new Set<string>(), sessions: new Set<string>() }),
      })
      const handed: string[] = []
      follower.on('message', (data) => { const m = JSON.parse(String(data)); if (m.ev === 'gateway-request') { handed.push(String(m.payload?.args?.id)); void handle(m) } })

      const drained = await cmd(mac, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })
      const run = (drained.records as Array<Record<string, unknown>>).find((x) => x.kind === 'session' && x.sid === sid)!
      expect(run).toMatchObject({ run: 'task', taskId: 'mtasknew-0002' })
      expect(await cmd(mac, { cmd: 'offline.ack', home: HOME, seqs: [], waits: [run.seq], now: Date.now() })).toMatchObject({ ok: true, remaining: 1 })

      await vi.waitFor(async () => { await look(); expect(presence(), JSON.stringify(view)).toMatchObject({ answers: false, why: 'draining' }) }, { timeout: 15_000, interval: 100 })
      const own = await gatewayCall(r.d, sid, 'task_update', { id: 'mtasknew-0002', description: 'Half counted' })
      expect(own.reply, JSON.stringify(own.reply)).toMatchObject({ ok: true, result: { id: 'mtasknew-0002' } })
      expect(patched).toHaveLength(1)
      const other = await gatewayCall(r.d, SID_OLD, 'task_update', { id: TASK_OLD, description: 'Painted' })
      expect(other.reply, JSON.stringify(other.reply)).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect([handed, macAsked]).toEqual([['mtasknew-0002'], [TASK_OLD]])

      // Its task came: the record is taken, and its next call is the primary's.
      expect(await cmd(mac, { cmd: 'offline.ack', home: HOME, seqs: [run.seq], now: Date.now() })).toMatchObject({ ok: true, remaining: 0 })
      await vi.waitFor(async () => { await look(); expect(presence().answers).toBe(true) }, { timeout: 15_000, interval: 100 })
      expect((await gatewayCall(r.d, sid, 'task_update', { id: 'mtasknew-0002', description: 'All counted' })).reply).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect(handed).toHaveLength(1)
    } finally {
      clearInterval(beat)
      setSelfApiRoot(null)
      routes.close()
      follower?.close()
      mac.close()
    }
  }, 120_000)

  it('a start of its own that failed stands in nobody\'s way: the next one runs', async () => {
    const r = await rig()
    const mock = path.join(base, `${r.name}-cli.cjs`)
    const works = fs.readFileSync(mock, 'utf8')
    fs.writeFileSync(mock, '#!/bin/false\n', { mode: 0o755 })
    // Its program may take the message into its pipe before it ends, which reads as started: one that did not.
    let taskId = ''
    for (let i = 0; i < 20 && !taskId; i++) {
      const id = `mtasknew-01${String(i).padStart(2, '0')}`
      const a = await r.start({ taskId: id })
      if (a.ok !== true) { expect(a).toMatchObject({ errorKind: 'internal' }); taskId = id }
    }
    // It was in the spawn journal before its process failed to come up.
    expect(journalOf(r)).toContain(`"task":"${taskId}"`)
    fs.writeFileSync(mock, works, { mode: 0o755 })
    expect(await r.start({ taskId })).toMatchObject({ ok: true })
  }, 90_000)

  it('the primary\'s start stands in the way of a new one, unless it failed', async () => {
    const r = await rig()
    const mac = await connectWs(r.d.port)
    const mock = path.join(base, `${r.name}-cli.cjs`)
    const ends = path.join(base, `${r.name}-ends.cjs`)
    fs.writeFileSync(ends, `#!${process.execPath}\nprocess.exit(1)\n`, { mode: 0o755 })
    const ofPrimary = (taskId: string, program = mock) => { const sid = randomUUID(); return cmd(mac, { cmd: 'start', sid, args: [program, '--session-id', sid], cwd: r.cwd, message: 'Count the ropes', mode: 'default', origin: { home: HOME, task: taskId } }).then((a) => ({ ...a, sid })) }
    const ran = await ofPrimary('mtasknew-0003')
    expect(ran).toMatchObject({ ok: true })
    // One whose program ends before a word of its own, and one gone before it could be handed its message.
    await ofPrimary('mtasknew-0004', ends)
    const never = path.join(base, `${r.name}-never.cjs`)
    fs.writeFileSync(never, '#!/bin/false\n', { mode: 0o755 })
    await ofPrimary('mtasknew-0005', never)
    await vi.waitFor(() => expect(journalOf(r).match(/"kind":"failed"/g)).toHaveLength(2), { timeout: 30_000, interval: 100 })
    mac.close()
    for (const taskId of ['mtasknew-0004', 'mtasknew-0005']) {
      await vi.waitFor(async () => { expect(await r.start({ taskId })).toMatchObject({ ok: true }) }, { timeout: 30_000, interval: 500 })
    }
    const refused = await r.start({ taskId: 'mtasknew-0003' })
    expect(refused).toMatchObject({ ok: false, errorKind: 'start_unconfirmed' })
    expect(JSON.stringify(refused)).toContain(ran.sid)
  }, 120_000)

  it('another machine: its server\'s start of the primary\'s task runs once the companion gave it, and every drain hears of one still coming up', async () => {
    const asked: Array<Record<string, unknown>> = []
    const hold = path.join(base, 'hold-devbox')
    let yes = false
    const r = await rig({ host: 'devbox', ownServer: false, env: { WALNUT_TEST_HOLD_HOST_START: hold }, onCall: (f) => {
      asked.push({ capability: f.capability, payload: f.payload })
      return { result: yes ? { given: true } : { given: false, why: 'given_to_host', message: 'the cloud companion gave it to newdev' } }
    } })
    const setup = await r.mac()
    const { follower } = await linkFollower({ base, name: r.name, d: r.d, mac: setup, home: HOME, walnutId: WALNUT, serverPort: 41_242 })
    setup.close()
    const start = (taskId: string, sid = randomUUID()) => cmd(follower, {
      cmd: 'follower.start', run: 'task', primaryTask: true, sid, taskId, title: 'Count the ropes', firstMessage: 'Count the ropes', context: '', cwd: r.cwd, mode: 'default', host: 'devbox', actor: { kind: 'device', deviceId: 'phone' },
    })
    try {
      // The fields of a start are good, and the companion gave it to another machine.
      const refused = await start('mtasknew-0002')
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorKind: 'needs_leader', detail: { why: 'given_to_host', nothingStarted: true } })
      expect(r.clis()).toEqual([])
      yes = true
      asked.length = 0
      const answers = await Promise.all([start('mtasknew-0002'), start('mtasknew-0002')])
      expect(answers.filter((a) => a.ok), JSON.stringify(answers)).toHaveLength(1)
      expect(answers.find((a) => !a.ok)).toMatchObject({ errorKind: 'session_exists' })
      expect(asked).toEqual([{ capability: 'start.give', payload: { taskId: 'mtasknew-0002' } }])
      await waitFor(() => r.clis().length > 0, 20_000, 'the CLI')

      fs.writeFileSync(hold, '')
      const coming = start('mtasknew-0003')
      await waitFor(() => asked.length === 2, 20_000, 'the second ask')
      const mac = await r.mac()
      const drain = (after?: number) => cmd(mac, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS], ...(after !== undefined ? { after } : {}) })
      const first = await drain()
      expect(first.records).toEqual([expect.objectContaining({ kind: 'session', taskId: 'mtasknew-0002', host: 'devbox', run: 'task', primaryTask: true, given: true })])
      expect(first.more).toBe(true)
      expect(await drain(first.records[0].seq)).toMatchObject({ records: [], more: true })
      fs.rmSync(hold)
      expect(await coming).toMatchObject({ ok: true })
      const all = await drain()
      mac.close()
      expect(all.records.map((x: { taskId: string }) => x.taskId)).toEqual(['mtasknew-0002', 'mtasknew-0003'])
      expect(all.more).toBe(false)
      expect(r.clis()).toHaveLength(2)
    } finally {
      fs.rmSync(hold, { force: true })
      follower.close()
    }
  }, 120_000)
})
