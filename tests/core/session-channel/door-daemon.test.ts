/**
 * The host's half of daemon commands over its door (src/core/session-channel/door-daemon.ts): the one
 * allowlist, and the answer of a call frame on `/host-api/daemon/*`.
 *
 *   - the allowlist names every command the door features send and nothing else (a class guard over
 *     the feature files: a new command they send fails here until it is listed, or named below as one
 *     the door does not carry);
 *   - the experiment off answers exactly as a prefix nobody allowed did (403 not_callable);
 *   - a command off the list, the credential and doors routes, and a path with a dot segment are never
 *     answered, whatever is registered;
 *   - only the write permission's current holder is answered: the machine handing over, a stale
 *     standing, and a call with none are refused before the daemon hears anything;
 *   - a working folder inside a handed-over data home (either state, `~/` included) is refused 409
 *     HOME_HANDED_OVER before the daemon hears anything;
 *   - every call has a deadline (504), and no daemon link answers 503.
 *
 * MACHINE SAFETY: the daemon is a stand-in object; the only files are this test's own temp folders.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DOOR_DAEMON_COMMANDS, DOOR_DAEMON_PREFIX, answerDoorDaemonCall, doorDaemonPath, isDoorDaemonCommand, serveDoorDaemonCalls, standingRefusal,
  type DoorDaemonDeps,
} from '../../../src/core/session-channel/door-daemon.js'
import { _resetDoorCallPrefixesForTesting, answerDoorCall } from '../../../src/core/session-channel/door-calls.js'
import { HOST_CREDENTIAL_PATH, HOST_DOORS_PATH } from '../../../src/core/session-channel/door-wire.js'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental.js'
import { HOME_HANDED_OVER_CODE } from '../../../src/lib/leader-home-gate.js'

const ROOT = path.resolve(__dirname, '../../..')
const from = { walnutId: 'feedface'.repeat(4), machineId: 'c7'.repeat(16), permit: { permitNumber: 3, epoch: 1 } }
const holder = { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 1 }

let sent: Array<{ cmd: string; params: Record<string, unknown>; timeoutMs?: number }> = []
let reply: (cmd: string) => Promise<unknown> = async () => ({ ok: true })
let tmp = ''
const daemon = {
  send: async (cmd: string, params: Record<string, unknown>, timeoutMs?: number) => { sent.push({ cmd, params, timeoutMs }); return reply(cmd) },
  capabilityList: () => ['host-exec-v1', 'host-exec-v2', 'host-http-v1', 'host-mcp-v1', 'host-facts-v1'],
}
const deps = (over: Partial<DoorDaemonDeps> = {}): DoorDaemonDeps => ({
  enabled: async () => true,
  seenPermit: () => ({ permitNumber: 2, epoch: 0 }),
  daemon: async () => daemon,
  homeDir: () => path.join(tmp, 'home'),
  ...over,
})
const call = (cmd: string, body: unknown, over: Partial<DoorDaemonDeps> = {}, method = 'POST') => answerDoorDaemonCall(method, doorDaemonPath(cmd), body, from, deps(over))

/** A Walnut data home under `tmp` whose switch marker says `state`. */
function markedHome(name: string, state: 'switching' | 'handed-over'): string {
  const home = path.join(tmp, name)
  fs.mkdirSync(path.join(home, 'local', 'leader-switch'), { recursive: true })
  fs.mkdirSync(path.join(home, 'plugins', 'x'), { recursive: true })
  fs.writeFileSync(path.join(home, 'local', 'leader-switch', 'handed-over.json'), JSON.stringify({ switchId: 's1', to: 'mach-b', state }))
  return home
}

beforeEach(() => {
  sent = []
  reply = async () => ({ ok: true })
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'door-daemon-'))
  fs.mkdirSync(path.join(tmp, 'home', 'work'), { recursive: true })
  _resetDoorCallPrefixesForTesting()
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  _resetDoorCallPrefixesForTesting()
})

describe('the allowlist', () => {
  /** Commands the door features name that the door does not carry, and why a door link never sends them. */
  const NOT_THROUGH_DOOR: Record<string, string> = {
    'fs.readRange': 'keep reads its pointer file only with a task directory root, which a door link names none of (host-exec-keep.ts keptState)',
    'taskdir.ensure': 'only for a daemon without host-exec-v2, and its failure is ignored (host-exec-legacy.ts)',
  }
  const FEATURE_FILES = [
    'src/core/hosts/host-exec.ts', 'src/core/hosts/host-exec-jobs.ts', 'src/core/hosts/host-exec-wait.ts', 'src/core/hosts/host-exec-legacy.ts',
    'src/core/hosts/host-exec-keep.ts', 'src/core/hosts/host-http.ts', 'src/core/hosts/host-mcp.ts',
  ]
  const named = (text: string) => [...text.matchAll(/'((?:exec|mcp|http|host|fs|taskdir)\.[A-Za-z]+)'/g)].map((m) => m[1]!)

  it('names every command the door features send, and each it names is sent by one of them', () => {
    const used = new Set(FEATURE_FILES.flatMap((f) => named(fs.readFileSync(path.join(ROOT, f), 'utf8'))))
    // The facts probe is one command of the transfer client.
    const transfer = fs.readFileSync(path.join(ROOT, 'src/core/transfer/daemon-transfer-client.ts'), 'utf8')
    expect(transfer).toMatch(/export function probeHostFacts[\s\S]{0,200}'host\.facts'/)
    used.add('host.facts')
    const unlisted = [...used].filter((c) => !isDoorDaemonCommand(c) && !Object.hasOwn(NOT_THROUGH_DOOR, c))
    expect(unlisted, 'a door feature sends a command the door does not carry: add it to DOOR_DAEMON_COMMANDS (with its path parameters) or to NOT_THROUGH_DOOR with why').toEqual([])
    expect(Object.keys(DOOR_DAEMON_COMMANDS).filter((c) => !used.has(c)), 'an allowlisted command no door feature sends').toEqual([])
  })

  it('never names a command that changes the host itself, starts a session or reaches its files', () => {
    for (const c of ['exec.script', 'fs.write', 'fs.writePart', 'fs.readRange', 'start', 'send', 'server.configure', 'triggers.configure', 'offline.drain', 'daemon.update', 'capabilities', 'constructor', '__proto__']) {
      expect(isDoorDaemonCommand(c), c).toBe(false)
    }
    expect(Object.isFrozen(DOOR_DAEMON_COMMANDS)).toBe(true)
  })

  it('the experiment is registered, off by default, with a short help line', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === 'door_daemon_calls')
    expect(f).toBeDefined()
    expect(f!.default).toBe(false)
    expect(experimentalEnabled({}, 'door_daemon_calls')).toBe(false)
    expect(experimentalEnabled({ door_daemon_calls: true }, 'door_daemon_calls')).toBe(true)
  })
})

describe('who is answered', () => {
  it('with the experiment off, the answer a prefix nobody allowed gets, and the daemon hears nothing', async () => {
    const before = await answerDoorCall('POST', doorDaemonPath('exec.run'), { params: {}, standing: holder }, null, from)
    const undo = serveDoorDaemonCalls(deps({ enabled: async () => false }))
    const after = await answerDoorCall('POST', doorDaemonPath('exec.run'), { params: {}, standing: holder }, null, from)
    undo()
    expect(before).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
    expect(after).toEqual(before)
    // A config that cannot be read counts as off.
    expect(await call('exec.run', { params: {}, standing: holder }, { enabled: async () => { throw new Error('torn') } })).toEqual(before)
    expect(sent).toEqual([])
  })

  it('a command off the list, a GET, a bad body: refused, the daemon hears nothing', async () => {
    for (const c of ['exec.script', 'fs.write', 'start', 'server.configure', 'nope']) {
      expect(await call(c, { params: {}, standing: holder }), c).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
    }
    expect(await call('exec.run', { params: {}, standing: holder }, {}, 'GET')).toMatchObject({ status: 404 })
    for (const bad of [null, 'x', [], { params: 'x', standing: holder }, { params: [], standing: holder }]) {
      expect((await call('exec.run', bad)).status).not.toBe(200)
    }
    expect(sent).toEqual([])
  })

  it('the credential and doors routes and a dot segment are never answered through the door, the prefix registered or not', async () => {
    const undo = serveDoorDaemonCalls(deps())
    for (const p of [HOST_CREDENTIAL_PATH, HOST_DOORS_PATH, `${HOST_CREDENTIAL_PATH}/x`, `${DOOR_DAEMON_PREFIX}../credential`, `${DOOR_DAEMON_PREFIX}./exec.run`, `${DOOR_DAEMON_PREFIX}exec.run?x=1`, `/host-api//daemon/exec.run`]) {
      expect(await answerDoorCall('POST', p, { params: {}, standing: holder }, null, from), p).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
    }
    undo()
    expect(sent).toEqual([])
  })

  it('the machine handing over is refused: its record names the new holder (the handover window)', async () => {
    const handingOver = { machine: 'mach-a', holder: 'mach-b', permitNumber: 3, epoch: 1 }
    const r = await call('exec.run', { params: { command: 'touch x' }, timeoutMs: 5_000, standing: handingOver })
    expect(r).toMatchObject({ status: 403, body: { ok: false, error: 'not_permit_holder' } })
    expect((r.body as { why: string }).why).toContain('mach-a does not hold the write permission')
    // The capabilities call too: nothing about the host's daemon goes to it.
    expect((await call('capabilities', { standing: handingOver })).status).toBe(403)
    expect(sent).toEqual([])
  })

  it('a standing below what this host has seen, or below the welcome its socket proved, or none, is refused', async () => {
    const stale = await call('exec.run', { params: {}, standing: { ...holder, permitNumber: 2, epoch: 9 } }, { seenPermit: () => ({ permitNumber: 3, epoch: 0 }) })
    expect(stale).toMatchObject({ status: 403, body: { error: 'not_permit_holder' } })
    // The welcome proved (3, 1): a later call naming (3, 0) is below it.
    expect((await call('exec.run', { params: {}, standing: { ...holder, epoch: 0 } })).status).toBe(403)
    for (const none of [undefined, null, {}, { machine: 'mach-b', holder: 'mach-b' }, { ...holder, machine: '' }, { ...holder, holder: 'a b' }, { ...holder, permitNumber: -1 }]) {
      expect((await call('exec.run', { params: {}, standing: none })).status, JSON.stringify(none)).toBe(403)
    }
    expect(standingRefusal(holder, [{ permitNumber: 3, epoch: 1 }])).toBeNull()
    expect(standingRefusal({ ...holder, permitNumber: 4, epoch: 0 }, [{ permitNumber: 3, epoch: 1 }])).toBeNull()
    expect(sent).toEqual([])
  })

  it('the holder is answered with the daemon\'s reply as it came, its params and deadline passed on', async () => {
    reply = async () => ({ ok: true, jobId: 'hx-1', running: false, exitCode: 0, output: 'hi\n' })
    const r = await call('exec.run', { params: { jobId: 'hx-1', command: 'echo hi', cwd: path.join(tmp, 'home', 'work') }, timeoutMs: 7_000, standing: holder })
    expect(r).toEqual({ status: 200, body: { ok: true, jobId: 'hx-1', running: false, exitCode: 0, output: 'hi\n' } })
    expect(sent).toEqual([{ cmd: 'exec.run', params: { jobId: 'hx-1', command: 'echo hi', cwd: path.join(tmp, 'home', 'work') }, timeoutMs: 7_000 }])
    // A refusal of the daemon's own is its reply too (200: the door carried it).
    reply = async () => ({ ok: false, error: 'exec.read failed: no such job', code: 'unknown_job' })
    expect(await call('exec.read', { params: { jobId: 'hx-9' }, standing: holder })).toEqual({ status: 200, body: { ok: false, error: 'exec.read failed: no such job', code: 'unknown_job' } })
    // The capabilities the host's daemon named.
    expect(await call('capabilities', { standing: holder })).toEqual({ status: 200, body: { ok: true, capabilities: daemon.capabilityList() } })
  })
})

describe('a handed-over data home', () => {
  it('refuses exec.run and mcp.* whose working folder is inside one, either state, before the daemon hears anything', async () => {
    const done = markedHome('old-home', 'handed-over')
    const moving = markedHome('moving-home', 'switching')
    for (const [cmd, cwd] of [['exec.run', done], ['exec.run', path.join(done, 'plugins', 'x')], ['mcp.call', path.join(moving, 'plugins')], ['mcp.list', moving], ['mcp.tools', done]] as const) {
      const r = await call(cmd, { params: { cwd, server: 's', tool: 't' }, standing: holder })
      expect(r.status, `${cmd} ${cwd}`).toBe(409)
      expect(r.body, `${cmd} ${cwd}`).toMatchObject({ ok: false, code: HOME_HANDED_OVER_CODE, reason: 'home_handed_over' })
    }
    expect(sent).toEqual([])
  })

  it('reads ~/ and an absent working folder as this host\'s home', async () => {
    const homeIsMarked = { homeDir: () => markedHome('marked-home', 'handed-over') }
    expect((await call('exec.run', { params: { cwd: '~/plugins/x' }, standing: holder }, homeIsMarked)).status).toBe(409)
    expect((await call('exec.run', { params: {}, standing: holder }, homeIsMarked)).status).toBe(409)
    expect(sent).toEqual([])
    // A folder outside any marked home, and a command that takes no folder, go on.
    expect((await call('exec.run', { params: { cwd: '~/work' }, standing: holder })).status).toBe(200)
    expect((await call('exec.read', { params: { jobId: 'hx-1' }, standing: holder }, homeIsMarked)).status).toBe(200)
    expect(sent.map((s) => s.cmd)).toEqual(['exec.run', 'exec.read'])
  })
})

describe('the deadline', () => {
  it('a daemon that never answers is answered 504 by the call\'s deadline and a short grace', async () => {
    reply = () => new Promise(() => {})
    const t0 = Date.now()
    const r = await call('exec.read', { params: { jobId: 'hx-1' }, timeoutMs: 150, standing: holder }, { graceMs: 50 })
    expect(r).toMatchObject({ status: 504, body: { ok: false, code: 'daemon_timeout' } })
    expect(Date.now() - t0).toBeLessThan(2_000)
  })

  it('no daemon link answers 503, a daemon that throws 502, and a deadline over the most is cut to it', async () => {
    expect(await call('exec.run', { params: {}, standing: holder }, { daemon: async () => null })).toMatchObject({ status: 503, body: { error: 'no_daemon_link' } })
    expect(await call('exec.run', { params: {}, standing: holder }, { daemon: async () => { throw new Error('gone') } })).toMatchObject({ status: 503 })
    reply = async () => { throw new Error('the link closed') }
    expect(await call('exec.run', { params: {}, standing: holder })).toMatchObject({ status: 502, body: { error: 'the link closed', code: 'daemon_failed' } })
    reply = async () => ({ ok: true })
    await call('mcp.call', { params: {}, timeoutMs: 10 * 60 * 60_000, standing: holder })
    expect(sent.at(-1)!.timeoutMs).toBe(15 * 60_000)
  })
})
