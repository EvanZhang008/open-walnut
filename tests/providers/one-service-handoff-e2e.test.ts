/**
 * The old leader's one Walnut service after a leader switch's hand-off, across real launcher restarts
 * (src/binary/service-entry.ts, the calls main.ts makes: fixtures/one-service-runner.ts). The test is
 * the launcher (it starts the same file again after a planned exit) and the new leader's door; every
 * other piece is the real one in its own process:
 *   1. the switch's stop: this machine's leading service boots as the standby of its handed-over home,
 *      holding the session runtime with `leads` (the Walnut it led), and the switch configures the new
 *      leader's follower there (host-follow.ts configureOldMachineHostService's spec, dialLeaderDoor on):
 *      kept, not started (`held: 'leads'`), and kept so across the standby's next boot;
 *   2. the hand-off (source-job.ts): the marker says handed-over and the service role turns replica,
 *      following the new leader's home. The standby ends by itself, the planned way (the launcher's
 *      leaving mark), since its mode no longer names it (2026-11-29 review: nothing restarted it, so the
 *      kept follower stayed off and the machine never dialed in until its next restart);
 *   3. the launcher's next start runs the service in serve, from that kept spec: the follower server
 *      answers, and its session side dials the new leader's door with the credential the switch left
 *      (host-follow.ts prepareOldMachineAsHost), let in under the switch's host key.
 * A session started on the standby's runtime lives through both restarts, the same process, and the
 * serving service's runtime takes it back. Not one byte of the old home changes from the hand-off on
 * (the standby's exit and the leaving mark are the state dir's; the follower has its own data dir).
 * MACHINE SAFETY: one temp root (HOME, data, daemon, state); the only processes signalled are the
 * runners this test spawned, by the pid it holds.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('one-service-handoff-e2e'))

import { guardedPath } from '../setup/exec-guard.js'
import { alive, doorPort, fakeStreamCli, leaderOnDoor, openDoor, until } from '../helpers/service-holder.js'
import { setServiceRole } from '../../src/binary/service-mode.js'
import { writeMarker } from '../../src/core/leader/switch/records.js'
import { oldMachineHostServiceSpec, prepareOldMachineAsHost } from '../../src/core/leader/switch/host-follow.js'
import { setMachineIdHomeForTest } from '../../src/core/machine-id.js'
import { handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../src/core/session-channel/host-door.js'

const RUNNER = path.resolve(__dirname, 'fixtures/one-service-runner.ts')
const BUN = process.versions.bun ? process.execPath : null
const WALNUT = 'feedbeef'.repeat(4)
/** The new leader's data dir: the home the old machine's service follows after the switch. */
const NEW_LEADER_HOME = '/new-leader-of-test/walnut-home'
const SWITCH = 's-handoff'
const roots: string[] = []
const spawned: ChildProcess[] = []
const strays: number[] = []
let stopDoor: (() => void) | null = null
let doorServer: http.Server | null = null
afterAll(async () => {
  for (const c of spawned) if (c.exitCode === null && c.signalCode === null && c.pid && c.pid > 1) { try { process.kill(c.pid, 'SIGKILL') } catch { /* gone */ } }
  for (const pid of strays) if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  stopDoor?.()
  doorServer?.closeAllConnections?.()
  await new Promise<void>((r) => (doorServer ? doorServer.close(() => r()) : r()))
  setMachineIdHomeForTest(null)
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
  })
}

interface Run { child: ChildProcess; out: () => string; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }

function start(env: NodeJS.ProcessEnv): Run {
  const child = spawn(BUN!, [RUNNER, '--service'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  spawned.push(child)
  let out = ''
  child.stdout!.on('data', (c) => { out += c })
  child.stderr!.on('data', (c) => { out += c })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })))
  return { child, out: () => out, exited }
}

const readOr = (file: string) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
/** Every entry under `dir`: its path, and for a file its size, mtime and content hash. */
function snapshot(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const at = path.join(d, e.name)
      const rel = path.relative(dir, at)
      if (e.isDirectory()) { out.push(`${rel}/`); walk(at); continue }
      const st = fs.lstatSync(at)
      out.push(`${rel} ${st.size} ${st.mtimeMs} ${e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex') : 'not a file'}`)
    }
  }
  walk(dir)
  return out
}
const tail = (run: Run) => run.out().split('\n').slice(-60).join('\n')

describe.skipIf(!BUN || process.platform !== 'linux')('the old leader\'s one Walnut service after the hand-off', () => {
  it('its standby ends once the role turns replica, and the next start serves the new leader and dials its door', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'one-service-handoff-')))
    roots.push(root)
    const p = (n: string) => path.join(root, n)
    const home = p('home'), data = p('data'), state = p('s'), daemonDir = p('d'), launcher = path.join(state, 'launcher'), streams = p('streams')
    for (const d of [home, data, path.join(state, 'host-server'), launcher, streams]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(launcher, 'state'), `current=${BUN}\ngood=${BUN}\nphase=committed\nsince=1\n`)
    // This machine's id, as its service reads it (core/machine-id.ts), and the account the switch's credential goes to.
    const machine = crypto.randomBytes(16).toString('hex')
    fs.mkdirSync(path.join(home, '.local', 'state', 'open-walnut'), { recursive: true })
    fs.writeFileSync(path.join(home, '.local', 'state', 'open-walnut', 'machine-id'), `${machine}\n`)
    setMachineIdHomeForTest(home)

    // The new leader's real door, letting in the switch's host key.
    const adopted: string[] = []
    stopDoor = await startHostDoor({
      walnutId: async () => WALNUT,
      standing: () => ({ pair: { permitNumber: 5, epoch: 0 }, holder: 'new-leader' }),
      configured: (k) => k === 'mac',
      adopt: (hostKey) => { adopted.push(hostKey); return true },
      log: () => {},
    })
    doorServer = http.createServer()
    doorServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x')
      void handleHostDoorUpgrade(req, socket, head, { verify: async () => verifyHostDoorUpgrade(url, req) })
    })
    await new Promise<void>((r) => doorServer!.listen(0, '127.0.0.1', () => r()))
    const doorUrl = `ws://127.0.0.1:${(doorServer.address() as net.AddressInfo).port}/host-door`
    // The old leader before its stop: the old machine's credential for that door.
    const prepared = await prepareOldMachineAsHost({ walnutId: WALNUT, machineId: machine, hostKey: 'mac', doors: [doorUrl], standing: { permitNumber: 4, epoch: 0 }, thisMachine: async () => machine })
    expect(prepared.ok, prepared.ok ? '' : prepared.why).toBe(true)

    // This machine leads as its one service; the switch's stop leaves the marker, so the service's boot is the standby.
    expect(setServiceRole(state, { role: 'leader', home: data, walnutId: WALNUT }).changed).toBe(true)
    writeMarker(data, { switchId: SWITCH, to: 'new-leader', state: 'switching', at: new Date().toISOString() })
    const leadPort = await freePort()
    const followerPort = await freePort()
    const fakeBin = p('bin')
    fs.mkdirSync(fakeBin)
    fs.writeFileSync(path.join(fakeBin, 'claude'), '#!/bin/sh\n[ "$1" = "--version" ] && { echo "2.1.0 (Claude Code)"; exit 0; }\nexit 1\n', { mode: 0o755 })
    const env: NodeJS.ProcessEnv = {
      HOME: home, WALNUT_HOME_OVERRIDE: home, PATH: guardedPath([fakeBin], '/usr/bin:/bin'), SHELL: '/bin/sh', LANG: 'C',
      WALNUT_DAEMON_DIR: daemonDir, WALNUT_DAEMON_STATE_DIR: state, WALNUT_DAEMON_SUPERVISOR: 'launcher', WALNUT_LAUNCHER_DIR: launcher,
      WALNUT_STREAMS_DIR: streams, WALNUT_LEGACY_STREAMS_DIR: p('no-legacy'), WALNUT_SPAWN_JOURNAL: p('spawn-journal.jsonl'),
      WALNUT_JOURNAL_DIR: p('j'), WALNUT_TASK_DIR_ROOT: p('t'), TMPDIR: os.tmpdir(), WALNUT_NET_NO_DOWNLOAD: '1',
      XDG_STATE_HOME: path.join(home, '.local', 'state'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
      WALNUT_SERVICE_LEAD_PORT: String(leadPort),
    }
    const readyFile = path.join(launcher, 'ready')
    const readyOf = (run: Run) => until(`the ready mark of ${run.child.pid}`, () => {
      if (run.child.exitCode !== null) throw new Error(`the service exited ${run.child.exitCode} before it was ready\n${tail(run)}`)
      const text = readOr(readyFile)
      return text.split('\n').includes(`pid=${run.child.pid}`) ? text : null
    }, 120_000).catch((err) => { throw new Error(`${(err as Error).message}\n${tail(run)}`) })
    const daemonLog = () => fs.readdirSync(daemonDir).filter((n) => /^daemon-.*\.log$/.test(n)).map((n) => readOr(path.join(daemonDir, n))).join('\n')

    // 1. The standby holds the runtime; the switch configures the new leader's follower there: kept, not started.
    const first = start(env)
    await readyOf(first)
    expect(await (await fetch(`http://127.0.0.1:${leadPort}/api/config`)).json()).toMatchObject({ standby: true })
    const spec = await oldMachineHostServiceSpec({
      home: data, leaderHome: NEW_LEADER_HOME, walnutId: WALNUT, hostKey: 'mac', port: followerPort, label: 'old machine',
      dirs: { dataDir: p('svc-data'), logFile: p('svc.log'), runDir: p('svc-run') }, program: { command: BUN!, prefix: [] }, dialLeaderDoor: true,
    })
    for (const d of [p('svc-data'), p('svc-run')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    const own = await leaderOnDoor(doorPort(daemonDir), data, WALNUT)
    const configured = await own.call({ cmd: 'server.configure', home: NEW_LEADER_HOME, spec }, 15_000)
    expect(configured, JSON.stringify(configured)).toMatchObject({ ok: true, status: { state: 'off', held: 'leads' } })
    // A session of this machine, on the standby's runtime: a mock CLI that answers once and stays.
    const cli = fakeStreamCli(root)
    const work = p('work')
    fs.mkdirSync(work)
    const SID = 'cccccccc-0000-4000-8000-0000000000d1'
    const args = [cli, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--session-id', SID]
    const started = await own.call({ cmd: 'start', sid: SID, cwd: work, message: 'hello', mode: 'default', args })
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true })
    const cliPid = Number(started.pid)
    strays.push(cliPid)
    await until('the session\'s answer', () => readOr(path.join(streams, `${SID}.jsonl`)).includes('"type":"result"'), 30_000)
    own.close()
    // The switch's stop restarts it (the launcher): the next standby keeps that follower, still not started.
    first.child.kill('SIGTERM')
    expect(await first.exited, tail(first)).toEqual({ code: 0, signal: null })
    fs.rmSync(path.join(launcher, 'leaving'), { force: true })
    const standby = start(env)
    await readyOf(standby)
    await until('the standby\'s supervisor to keep the follower off', () => daemonLog().includes('this machine leads this Walnut; its follower is not started'), 20_000)
    await new Promise((r) => setTimeout(r, 1_500))
    await expect(fetch(`http://127.0.0.1:${followerPort}/api/v1/instance`)).rejects.toThrow()

    // 2. The hand-off: the marker, then the service role (source-job.ts 'hand-off'). The standby ends by itself, planned.
    writeMarker(data, { switchId: SWITCH, to: 'new-leader', state: 'handed-over', leaderDoors: [doorUrl], at: new Date().toISOString() })
    const homeAtHandOff = snapshot(data)
    expect(setServiceRole(state, { role: 'replica', home: NEW_LEADER_HOME, walnutId: WALNUT }).changed).toBe(true)
    const ended = await Promise.race([standby.exited, new Promise<null>((r) => setTimeout(() => r(null), 30_000))])
    expect(ended, `the standby did not end after its role turned replica\n${tail(standby)}`).toEqual({ code: 0, signal: null })
    expect(standby.out()).toMatch(/its launcher starts it in that role/)
    expect(readOr(path.join(launcher, 'leaving'))).toContain(`pid=${standby.child.pid}`)
    // Its exit stopped the runtime as a deploy restart does: the session's CLI lives on.
    expect(alive(cliPid)).toBe(true)

    // 3. The launcher starts it again at once: the service serves the new leader from the kept spec, and dials its door.
    fs.rmSync(path.join(launcher, 'leaving'), { force: true })
    const serving = start(env)
    await readyOf(serving)
    const instance = await until('the follower server', async () => {
      const r = await fetch(`http://127.0.0.1:${followerPort}/api/v1/instance`).catch(() => null)
      return r?.status === 200 ? r : null
    }, 60_000).catch((err) => { throw new Error(`${(err as Error).message}\n${tail(serving)}`) })
    expect(instance.status).toBe(200)
    await until('the old machine to dial the new leader\'s door', () => adopted.includes('mac'), 60_000)
      .catch((err) => { throw new Error(`${(err as Error).message}\n${tail(serving)}\n--- service log ---\n${readOr(p('svc.log')).split('\n').slice(-40).join('\n')}`) })
    expect(adopted[0]).toBe('mac')
    // The serving service's runtime took the session back: the same process, alive.
    expect(Number(readOr(path.join(daemonDir, 'daemon.pid')))).toBe(serving.child.pid)
    const door = await openDoor(doorPort(daemonDir))
    expect(await door.call({ cmd: 'status', sid: SID })).toMatchObject({ ok: true, exists: true, alive: true, pid: cliPid })
    door.close()
    serving.child.kill('SIGTERM')
    expect((await serving.exited).code).toBe(0)
    expect(alive(cliPid)).toBe(true)
    // Not one byte of the old home changed from the hand-off on: the standby's exit, the serving start, its stop.
    expect(snapshot(data)).toEqual(homeAtHandOff)
  }, 600_000)
})
