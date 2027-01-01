// demo.quiesce: only a Demo's own daemon fences, the fence never reopens, and the reply comes after accepted work settled.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDemoDaemonQuiesce, type DemoQuiesceDeps } from '../../src/providers/demo-daemon-quiesce-core.js'
import { createDaemonCommandDrain } from '../../src/providers/daemon-command-drain.js'
import { EventEmitter } from 'node:events'
import { createOneShotCore, type OneShotChild } from '../../src/providers/oneshot-core.js'
import os from 'node:os'
import { execFile, spawn } from 'node:child_process'
import ts from 'typescript'
import { createHostJournal } from '../../src/providers/host-journal-core.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'
import { forEachBounded } from '../../src/providers/fs-find-core.js'
import { LIST_READ_WINDOW } from '../../src/providers/daemon-session-state.js'
import { compileExtracted, offPath } from '../helpers/extracted-free-names.js'
import { propertiesOf } from '../helpers/source-calls.js'
import { LEFTOVER_STOP_BUDGET_MS, createDaemonLeftoverGroup, hostBootTimeSec, leftoverOf, psGroupMembers, readPgidFile } from '../../src/providers/daemon-leftover-group.js'

const ROOT = '/fixture/share/open-walnut-demo'
const GEN = 'gen-1'
const DATA = path.join(ROOT, 'data', GEN)
const demoEnv = { WALNUT_DEMO_ROOT: ROOT, WALNUT_DEMO_GENERATION: GEN, HOME: path.join(ROOT, 'homes', GEN) }

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((yes) => { resolve = yes })
  return { promise, resolve }
}

function make(over: Partial<DemoQuiesceDeps> = {}) {
  const drain = createDaemonCommandDrain()
  const workers: Array<{ sid: string; state: string; pid: number | null; stopping: boolean }> = []
  let ended = 0
  const q = createDemoDaemonQuiesce({
    env: demoEnv, daemonDir: path.join(ROOT, 'd', GEN), isProdDaemonDir: false, serviceMode: false, keepSessions: false,
    resolve: (...parts) => path.resolve(...parts), basename: (p) => path.basename(p),
    settle: () => drain.settle(),
    endWarmPool: () => { ended++ },
    oneShot: () => ({ runs: 0, pool: 0, children: 0 }),
    acpRuntimes: () => workers.slice(),
    deadlineMs: 200, pollMs: 5,
    ...over,
  })
  return { q, drain, workers, ended: () => ended }
}

describe('demo.quiesce', () => {
  it('answers only after a delayed native and ACP start accepted before it, and lists the ACP runtime', async () => {
    const { q, drain, workers } = make()
    const nativeStart = deferred()
    const acpStart = deferred()
    drain.admit(() => nativeStart.promise)
    drain.admit(() => acpStart.promise.then(() => { workers.push({ sid: 'rt-1', state: 'running', pid: 77, stopping: false }) }))
    let reply: unknown
    const pending = q.quiesce(undefined, { home: DATA }).then((r) => { reply = r })
    await new Promise((r) => setTimeout(r, 20))
    expect(q.fenced).toBe(true)
    expect(reply).toBeUndefined()
    nativeStart.resolve()
    acpStart.resolve()
    await pending
    expect(reply).toEqual({ ok: true, quiet: true, acpRuntimes: [{ sid: 'rt-1', state: 'running', pid: 77, stopping: false }] })
  })

  it('once fenced refuses every start, input, write and unknown command, and still takes reads and stops', async () => {
    const { q } = make()
    expect(q.allows('start')).toBe(true)
    await q.quiesce(undefined, { home: DATA })
    for (const cmd of ['start', 'acpStart', 'acpNewSession', 'send', 'sendRaw', 'oneshot.run', 'oneshot.prewarm', 'exec.run',
      'agent.start', 'agent.send', 'agent.newSession', 'attach', 'bridgeResume', 'fs.write', 'workspace.create', 'net.configure',
      'triggers.test', 'triggers.configure', 'hooks.configure', 'mcp.call', 'some.future.command', '__proto__', 'constructor', undefined]) {
      expect(q.allows(cmd), String(cmd)).toBe(false)
    }
    for (const cmd of ['stop', 'acpStop', 'agent.stop', 'list', 'acpState', 'agent.state', 'exec.list', 'exec.read', 'exec.kill',
      'oneshot.cancel', 'ping', 'hello', 'gateway-result', 'demo.quiesce']) {
      expect(q.allows(cmd), cmd).toBe(true)
    }
  })

  it('a production, service, kept or foreign daemon, a wrong home or any socket role is refused and nothing closes', async () => {
    const cases: Array<[Partial<DemoQuiesceDeps>, unknown, Record<string, unknown>]> = [
      [{ isProdDaemonDir: true }, undefined, { home: DATA }],
      [{ serviceMode: true }, undefined, { home: DATA }],
      [{ keepSessions: true }, undefined, { home: DATA }],
      [{ daemonDir: '/tmp/open-walnut' }, undefined, { home: DATA }],
      // The daemon dir is this generation's own: the shared root/d and another generation's are refused.
      [{ daemonDir: path.join(ROOT, 'd') }, undefined, { home: DATA }],
      [{ daemonDir: path.join(ROOT, 'd', 'gen-2') }, undefined, { home: DATA }],
      [{ env: {} }, undefined, { home: DATA }],
      [{ env: { ...demoEnv, WALNUT_DEMO_ROOT: '/fixture/share/other' } }, undefined, { home: DATA }],
      [{ env: { ...demoEnv, WALNUT_DEMO_ROOT: ROOT + '/' } }, undefined, { home: DATA }],
      [{ env: { ...demoEnv, WALNUT_DEMO_GENERATION: '../x' } }, undefined, { home: DATA }],
      [{ env: { ...demoEnv, HOME: '/Users/someone' } }, undefined, { home: DATA }],
      [{}, undefined, { home: path.join(ROOT, 'data', 'other') }],
      [{}, undefined, {}],
      [{}, 'bridge', { home: DATA }],
      [{}, 'follower', { home: DATA }],
      [{}, 'lane', { home: DATA }],
      [{}, 'probe', { home: DATA }],
    ]
    for (const [over, origin, params] of cases) {
      const { q, ended } = make(over)
      const reply = await q.quiesce(origin, params)
      expect(reply).toMatchObject({ ok: false, errorKind: 'demo_quiesce_refused' })
      expect(q.fenced).toBe(false)
      expect(q.allows('start')).toBe(true)
      expect(ended()).toBe(0)
    }
  })

  it('a deadline failure keeps the fence, and a retry answers once the work settled', async () => {
    const { q, drain } = make()
    const stuck = deferred()
    drain.admit(() => stuck.promise)
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: false, errorKind: 'demo_not_quiet' })
    expect(q.fenced).toBe(true)
    expect(q.allows('start')).toBe(false)
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: false, errorKind: 'demo_not_quiet' })
    stuck.resolve()
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: true, quiet: true })
    expect(q.fenced).toBe(true)
  })

  it('ends the warm pool and refuses while a one-shot child has not exited, then answers once it has', async () => {
    let live = { runs: 1, pool: 0, children: 1 }
    const { q, ended } = make({ oneShot: () => live })
    const first = await q.quiesce(undefined, { home: DATA })
    expect(ended()).toBe(1)
    expect(first).toMatchObject({ ok: false, errorKind: 'demo_not_quiet', oneShot: { runs: 1, children: 1 } })
    live = { runs: 0, pool: 0, children: 0 }
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: true })
  })

  it('with the real one-shot core: a run child that errored but lives keeps it refused until it exits', async () => {
    class Child extends EventEmitter {
      pid = 99; exitCode: number | null = null; killed = false; signals: string[] = []
      stdin = { write: () => true, end: () => { setTimeout(() => this.exit(), 5) }, on: () => {} }
      stdout = new EventEmitter(); stderr = new EventEmitter()
      kill(sig?: string) { this.signals.push(sig ?? 'SIGTERM'); return true }
      exit() { this.exitCode = 0; this.emit('exit', 0, null); this.emit('close', 0, null) }
    }
    const spawned: Child[] = []
    const oneShot = createOneShotCore<null>({ spawn: () => { const c = new Child(); spawned.push(c); return c as unknown as OneShotChild }, send: () => {} })
    oneShot.prewarm({ command: 'claude', args: [], warmKey: 'k' })
    oneShot.run(null, { command: 'claude', args: [], runId: 'r1' })
    const runChild = spawned[1]!
    runChild.emit('error', new Error('write EPIPE'))
    const { q } = make({ endWarmPool: () => { oneShot.endWarmPool() }, oneShot: () => oneShot.liveChildren() })
    const first = await q.quiesce(undefined, { home: DATA })
    expect(first).toMatchObject({ ok: false, errorKind: 'demo_not_quiet', oneShot: { runs: 0, pool: 0, children: 1 } })
    expect(spawned[0]!.exitCode).toBe(0) // the warm child ended by its stdin
    expect(spawned.flatMap((c) => c.signals)).toEqual([])
    runChild.exit()
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: true, quiet: true })
  })
})

describe('demo.quiesce daemon wiring', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8')
  const standalone = daemonRuntimeText()

  it('the daemon answers it before the drain, refuses what the fence refuses, and fences every start', () => {
    const src = standalone
    // A command passes the gates (passCommandGates) first: there the fence refuses every name it
    // does not allow, demo.quiesce aside; then handleCommandFrame answers demo.quiesce outside the
    // drain, and only after it admits the rest (admitCommand: daemonCommands.admit).
    const frame = body(src, 'function handleCommandFrame(')
    const gates = frame.indexOf('passCommandGates(')
    const at = frame.indexOf("if (cmd.cmd === 'demo.quiesce') {")
    const admitted = frame.indexOf('admitCommand(')
    expect(gates).toBeGreaterThan(0)
    expect(at).toBeGreaterThan(gates)
    expect(admitted).toBeGreaterThan(at)
    expect(frame.slice(at, admitted)).not.toContain('daemonCommands.admit')
    expect(body(src, 'function passCommandGates(')).toContain("if (cmd.cmd !== 'demo.quiesce' && !demoQuiesce.allows(cmd.cmd)) {")
    expect(body(src, 'function admitCommand<')).toContain('daemonCommands.admit(work, ')
    expect(src).toContain("if (demoQuiesce.fenced) throw new Error('start: Demo is stopping; no new session starts')")
    expect(src).toContain("if (demoQuiesce.fenced) throw new Error('acpStart: Demo is stopping; no new worker starts')")
    expect(src).toMatch(/settle: [^\n]*daemonCommands\.settle\(\)/)
    expect(src).toMatch(/endWarmPool: [^\n]*oneShot\.endWarmPool\(\)/)
    expect(standalone).toContain('demoQuiesce.quiesce(ws.data?.origin, cmd)')
  })

  /** The text of `name`'s body: from its declaration to the first line that closes it at column 0 (or 2 inside a factory). */
  const body = (src: string, decl: string, close = '\n}\n') => {
    const at = src.indexOf(decl)
    expect(at, decl).toBeGreaterThan(0)
    return src.slice(at, src.indexOf(close, at))
  }

  const CLI_LAUNCH = /\b(?:spawn|spawnBehindRegistry|spawnDetached)\(/g

  it('every process spawn a fenced Demo could still reach reads the fence synchronously before it', () => {
    // The bun binary's in-process launch goes through the pool: the class guard below must see it.
    expect(body(standalone, 'async function startSessionProcess(')).toMatch(/spawnPool\.spawnDetached\(/)
    const sites: Array<[string, string, RegExp, string]> = [
      // A CLI starts through spawn, the registry barrier, or (inside another program) the spawn pool's
      // thread, which spawnDetached asks at once: each is a launch, each after the final fence read.
      ['standalone startSessionProcess', body(standalone, 'async function startSessionProcess('), CLI_LAUNCH, 'demoQuiesce.fenced'],
      // The ACP daemon spawns through its runtime's own spawn when it has one: `(use.spawn ?? spawn)(`.
      ['ACP worker spawn', body(read('src/providers/acp-daemon.ts'), 'async function acpStart(', '\n  }\n'), /\bspawn\)?\(/g, 'deps.maySpawn'],
      ['one-shot prewarm', body(read('src/providers/oneshot-core.ts'), 'function prewarm(', '\n  }\n'), /\bspawnChild\(/g, 'poolClosed'],
      ['one-shot run', body(read('src/providers/oneshot-core.ts'), 'function run(', '\n  }\n'), /\bspawnChild\(/g, 'poolClosed'],
    ]
    for (const [name, text, spawnCall, guard] of sites) {
      const calls = [...text.matchAll(spawnCall)].map((m) => m.index!)
      expect(calls.length, name).toBeGreaterThan(0)
      for (const at of calls) {
        const checked = text.lastIndexOf(guard, at)
        expect(checked, name + ': a guard before the spawn').toBeGreaterThan(0)
        expect(text.slice(checked, at), name + ': no await between the guard and the spawn').not.toMatch(/\bawait\b/)
      }
    }
    // The ACP fence is wired into the daemon's ACP daemon.
    expect(standalone).toContain('maySpawn: () => !demoQuiesce.fenced')
  })

  it('adds no signal of its own', () => {
    const core = read('src/providers/demo-daemon-quiesce-core.ts')
    expect(core).not.toMatch(/SIGKILL|SIGTERM|\.kill\(|process\./)
  })
})

// A CLI whose leader exited while a child of its group lives on: the window before the
// existing reap ends that group. Driven through the daemon's own cmdList and stopSessionProcess,
// with a real exited leader and a real child in its group; nothing here signals either.
describe('fenced list counts a live group whose CLI leader exited', () => {
  const LEADER = `
const { spawn } = require('child_process')
const fs = require('fs')
const c = spawn(process.execPath, [process.argv[2], process.argv[3]], { stdio: 'ignore' })
fs.writeFileSync(process.argv[4], String(c.pid))
c.unref()
setTimeout(() => process.exit(0), 100)
`
  const CHILD = `
const fs = require('fs')
setInterval(() => { if (fs.existsSync(process.argv[2])) process.exit(0) }, 20)
setTimeout(() => process.exit(0), 60000)
`
  function extract(source: string, name: string): string {
    const parsed = ts.createSourceFile('daemon.ts', source, ts.ScriptTarget.ES2022, true)
    let found: ts.Node | undefined
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
      if (!found) ts.forEachChild(node, visit)
    }
    visit(parsed)
    if (!found) throw new Error('Missing ' + name)
    return found.getText(parsed)
  }
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  async function until(check: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms
    while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
    return check()
  }
  // The whole runtime: daemon-standalone.ts and its area modules (isProcessGroupAlive is daemon-process-groups.ts).
  const daemonText = daemonRuntimeText()

  it('alive while fenced, unchanged unfenced, stop leaves the unproven group unsignalled, quiet once the child exits', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wq-group-')))
    const release = path.join(dir, 'release')
    let childPid = 0
    try {
      fs.writeFileSync(path.join(dir, 'leader.cjs'), LEADER)
      fs.writeFileSync(path.join(dir, 'child.cjs'), CHILD)
      const childPidFile = path.join(dir, 'child.pid')
      const leader = spawn(process.execPath, [path.join(dir, 'leader.cjs'), path.join(dir, 'child.cjs'), release, childPidFile], { detached: true, stdio: 'ignore' })
      await new Promise<void>((r) => leader.once('exit', () => r()))
      const leaderPid = leader.pid!
      childPid = Number(fs.readFileSync(childPidFile, 'utf8'))
      expect(alive(leaderPid)).toBe(false)
      expect(alive(childPid)).toBe(true)

      const streams = path.join(dir, 'streams')
      fs.mkdirSync(streams)
      fs.writeFileSync(path.join(streams, 'pgid-row.pgid'), String(leaderPid))
      const fenced = { fenced: false }
      const sessions = new Map<string, Record<string, unknown>>([['memory-row', { state: 'dead', pid: leaderPid, exitCode: 0 }]])
      const replies: Array<{ id: number; ok: boolean; data: Record<string, unknown> }> = []
      const off = offPath(['cancelTurnRetry', 'clearTurnRetryStreak', 'killProcessGroup', 'leaderGoneWithGroup', 'pidNowRunsAnotherProgram', 'readStartTimeAsync', 'wsId'])
      // The leftover group's proof, real but for its signal: the row has no pgid file, so nothing proves the group ours.
      const groupAnswers = (pgid: number) => { try { process.kill(-pgid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' } }
      const leftoverGroup = createDaemonLeftoverGroup({
        isProcessGroupAlive: groupAnswers, killProcessGroup: off.env.killProcessGroup as (pid: number, signal: NodeJS.Signals) => unknown,
        lookAtGroup: async () => null,
        groupMembers: (pgid, ms) => psGroupMembers(pgid, execFile, process.env, ms), bootTimeSec: () => hostBootTimeSec(),
        readPgidFile: (file) => readPgidFile(String(file)), cliIn: async () => null, setTimeout, logMsg: () => {},
        readStartTimeAsync: off.env.readStartTimeAsync as (pid: number) => Promise<string | null>,
      })
      const env: Record<string, unknown> = {
        fs, path, forEachBounded, LIST_READ_WINDOW, STREAMS_DIR: streams, sessions, demoQuiesce: fenced,
        followerReads: { ownRows: (_h: unknown, rows: unknown) => rows }, followerHomeOf: () => '',
        sendOk: (_ws: unknown, id: number, data: Record<string, unknown>) => replies.push({ id, ok: true, data }),
        sendError: (_ws: unknown, id: number, error: string) => replies.push({ id, ok: false, data: { error } }),
        cronRuntime: null, daemonBootId: undefined, SERVICE_MODE: false, logMsg: () => {},
        reapSession: () => {}, persistRegistry: () => {}, persistRegistryDurable: async () => {}, recordMissingStartTime: () => {},
        leftoverGroup, leftoverOf, LEFTOVER_STOP_BUDGET_MS,
        // What isProcessGroupAlive asks with (daemon-process-groups.ts): nothing of the person's is in this group.
        send: (target: number, signal: NodeJS.Signals | 0) => process.kill(target, signal), onlyKeptLeft: () => false,
        // A stop that goes ahead (killing the group, its retry state, its start time) is not this run's.
        ...off.env,
      }
      const text = ['isProcessGroupAlive', 'cmdList', 'stopSessionProcess'].map((n) => extract(daemonText, n)).join('\n')
      const daemon = compileExtracted<{
        cmdList: (ws: unknown, id: number) => Promise<void>
        stopSessionProcess: (ws: unknown, id: number, sid: string) => Promise<void>
      }>(text + '\nreturn { cmdList, stopSessionProcess };', env)
      const list = async (id: number) => {
        await daemon.cmdList({}, id)
        const rows = replies.find((r) => r.id === id)!.data.sessions as Array<{ sid: string; alive: boolean }>
        return Object.fromEntries(rows.map((r) => [r.sid, r.alive]))
      }

      // Production list is unchanged: the leader is gone, so neither row reads alive.
      expect(await list(1)).toEqual({ 'pgid-row': false, 'memory-row': false })
      fenced.fenced = true
      expect(await list(2)).toEqual({ 'pgid-row': true, 'memory-row': true })
      await daemon.stopSessionProcess({}, 3, 'memory-row')
      // Answered (a restart goes ahead), the child named and left running: the group is not proven the session's own.
      expect(replies.find((r) => r.id === 3)).toMatchObject({ ok: true, data: { stopped: true, noop: true, reason: 'leftover_group_not_proven', detail: 'pgid_file_mismatch', leftoverPids: [childPid] } })
      expect(alive(childPid)).toBe(true)

      fs.writeFileSync(release, '')
      expect(await until(() => !alive(childPid), 10_000)).toBe(true)
      expect(await list(4)).toEqual({ 'pgid-row': false, 'memory-row': false })
      expect(off.reached).toEqual([])
    } finally {
      fs.writeFileSync(release, '')
      if (childPid) await until(() => !alive(childPid), 10_000)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

// The daemon's own automatic work must stop in the fence's tick and count to 0 before quiet. Stubs only.
describe('demo.quiesce stops the daemon\'s own background work', () => {
  it('stops it synchronously with the fence, before the first await, and again once the drain settled', async () => {
    const calls: Array<{ home: string; fenced: boolean; settled: boolean }> = []
    let settled = false
    const gate = deferred()
    const box: { q?: ReturnType<typeof createDemoDaemonQuiesce> } = {}
    const { q } = make({
      settle: () => gate.promise.then(() => { settled = true }),
      stopInternalWork: (home) => { calls.push({ home, fenced: box.q!.fenced, settled }) },
    })
    box.q = q
    const pending = q.quiesce(undefined, { home: DATA })
    // Same tick as the call: no microtask has run yet.
    expect(calls).toEqual([{ home: DATA, fenced: true, settled: false }])
    gate.resolve()
    expect(await pending).toMatchObject({ ok: true, quiet: true })
    expect(calls).toEqual([{ home: DATA, fenced: true, settled: false }, { home: DATA, fenced: true, settled: true }])
  })

  it('answers not quiet with the counts and keeps the fence while any count is above 0, then quiet once all are 0', async () => {
    let counts: Record<string, number> = { triggerChecks: 1, triggerRuns: 0, pluginJobsDraining: 1 }
    const { q } = make({ background: () => counts })
    const first = await q.quiesce(undefined, { home: DATA })
    expect(first).toMatchObject({ ok: false, errorKind: 'demo_not_quiet', background: { triggerChecks: 1, pluginJobsDraining: 1 } })
    expect(first).not.toHaveProperty('oneShot')
    expect(q.fenced).toBe(true)
    counts = { triggerChecks: 0, triggerRuns: 0, pluginJobsDraining: 1 }
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: false, background: { pluginJobsDraining: 1 } })
    counts = { triggerChecks: 0, triggerRuns: 0, pluginJobsDraining: 0 }
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: true, quiet: true })
  })

  it('names both one-shot and background counts when both are left', async () => {
    const { q } = make({ oneShot: () => ({ runs: 1, pool: 0, children: 1 }), background: () => ({ pluginJobRuns: 2 }) })
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({
      ok: false, errorKind: 'demo_not_quiet', oneShot: { runs: 1 }, background: { pluginJobRuns: 2 },
    })
  })

  it('a stop that throws keeps the fence and the Demo data (not quiet)', async () => {
    const { q } = make({ stopInternalWork: () => { throw new Error('boom') } })
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: false, errorKind: 'demo_not_quiet', error: expect.stringContaining('boom') })
    expect(q.fenced).toBe(true)
  })

  it('a daemon that is not this Demo\'s own never stops or counts anything', async () => {
    let stops = 0
    let reads = 0
    for (const over of [{ isProdDaemonDir: true }, { serviceMode: true }, { env: {} }] as Array<Partial<DemoQuiesceDeps>>) {
      const { q } = make({ ...over, stopInternalWork: () => { stops++ }, background: () => { reads++; return {} } })
      expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ errorKind: 'demo_quiesce_refused' })
      expect(q.isDemo).toBe(false)
      expect(q.allows('triggers.run')).toBe(true)
    }
    expect(stops).toBe(0)
    expect(reads).toBe(0)
  })

  it('isDemo reads the Demo checks without fencing anything', () => {
    const { q } = make()
    expect(q.isDemo).toBe(true)
    expect(q.fenced).toBe(false)
    expect(q.allows('start')).toBe(true)
  })

  it('once fenced, only the listed names pass: no prototype name and no unlisted read op', async () => {
    const { q } = make()
    await q.quiesce(undefined, { home: DATA })
    for (const cmd of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__defineGetter__',
      'jobs.status', 'jobs.logs', 'triggers.list', 'triggers.run', 'triggers.claim', 'jobs.configure', 'fs.read', 'git.diff']) {
      expect(q.allows(cmd), cmd).toBe(false)
    }
  })

  it('builds with the background deps', async () => {
    let stops = 0
    let counts: Record<string, number> = { triggerChecks: 1 }
    const { q } = make({ stopInternalWork: () => { stops++ }, background: () => counts })
    expect(q.isDemo).toBe(true)
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: false, background: { triggerChecks: 1 } })
    counts = { triggerChecks: 0 }
    expect(await q.quiesce(undefined, { home: DATA })).toMatchObject({ ok: true })
    expect(stops).toBe(4)
    expect(q.allows('constructor')).toBe(false)
  })
})

describe('demo.quiesce background wiring in the daemon', () => {
  // The whole runtime: daemon-standalone.ts and its area modules (the triggers are daemon-trigger-*.ts).
  const src = daemonRuntimeText()

  /** One top-level function's text, from its declaration to its closing brace at column 0. */
  function fn(src: string, name: string): string {
    const m = new RegExp(`\\n(?:async )?function ${name}\\(`).exec(src)
    expect(m, name).not.toBeNull()
    const at = m!.index + 1
    return src.slice(at, src.indexOf('\n}\n', at) + 2)
  }

  it('the quiesce deps stop the trigger checks and the plugin jobs of the Demo\'s home, and count what is left', () => {
    const at = src.indexOf('createDemoDaemonQuiesce({')
    expect(at).toBeGreaterThan(0)
    const deps = src.slice(at, src.indexOf('\n})', at))
    expect(deps).toMatch(/stopInternalWork:[\s\S]*demoTriggerChecks\.abort\(\)[\s\S]*pluginJobs\.quiesce\(home\)/)
    for (const count of ['demoTriggerCheckPids.size', 'triggerChecksRunning.size', 'triggerTestsRunning', 'hostDeliveriesInFlight.size', 'jobs.runs', 'jobs.draining', 'jobs.timers']) {
      expect(deps, count).toContain(count)
    }
    expect(deps).toMatch(/pluginJobs\.pending\(home\)/)
  })

  it('the plugin supervisor and the ACP daemon read the fence; strict stops only on a Demo', () => {
    const jobs = src.slice(src.indexOf('pluginJobs = '), src.indexOf('\n})', src.indexOf('pluginJobs = ')))
    expect(jobs).toMatch(/maySpawn: (\(\) => !demoQuiesce\.fenced|function \(\) \{ return !demoQuiesce\.fenced; \})/)
    const acpAt = /createAcpDaemon(?:<[^(]*>)?\(\{/.exec(src)!.index
    const acp = src.slice(acpAt, acpAt + 400)
    expect(acp).toMatch(/strictStop: (\(\) => demoQuiesce\.isDemo|function \(\) \{ return demoQuiesce\.isDemo; \})/)
  })

  it('tick, run, host delivery, routine start and test each read the fence before they start anything', () => {
    expect(fn(src, 'tickTriggers')).toMatch(/^function tickTriggers\(\)[^{]*\{\n(?:\s*\/\/[^\n]*\n)*\s*if \(demoQuiesce\.fenced\) return;?\n/)
    expect(fn(src, 'runTrigger')).toMatch(/^async function runTrigger\([^\n]*\{\n\s*if \(demoQuiesce\.fenced\) return \{ outcome: 'quiet', reason: 'demo_stopping' \};?\n/)
    expect(fn(src, 'deliverUnclaimedFires')).toMatch(/^function deliverUnclaimedFires\([^\n]*\{\n\s*if \(demoQuiesce\.fenced\) return;?\n/)
    expect(fn(src, 'startUnclaimedRun')).toContain('demoQuiesce.fenced) return')
    expect(fn(src, 'runTriggerTest')).toContain("if (demoQuiesce.fenced) throw new Error('triggers.test: Demo is stopping; no check starts')")
    // A run the stop ended (a Demo's stop, or the daemon's own cleanup) writes no state and sends no event.
    const run = fn(src, 'runTrigger')
    const call = run.indexOf('runCheckProcess(')
    const discard = run.indexOf('if (demoQuiesce.fenced || triggerChecksEnded) {', call)
    expect(discard).toBeGreaterThan(call)
    expect(run.indexOf('persistTriggerState', call)).toBeGreaterThan(discard)
    // Its report goes through reportCheck (which keeps one no server took: trigger-unsent-checks.ts).
    const report = [run.indexOf('sendTriggerEvent', call), run.indexOf('reportCheck(', call)].filter((i) => i >= 0)
    expect(report.length).toBeGreaterThan(0)
    expect(Math.min(...report)).toBeGreaterThan(discard)
    // The run is counted (triggerChecksRunning) after the gate and let go in the finally.
    expect(run).toMatch(/triggerChecksRunning\.add\(entry\)/)
    expect(run.slice(run.lastIndexOf('finally'))).toMatch(/triggerChecksRunning\.delete\(entry\)/)
  })

  // Class guard: a new site that starts host work on its own (check, delivery, routine start, journal sweep) fails until it reads the fence first.
  const PRIMITIVES = [/\b(?:triggerCheckCore\.)?runCheckProcess\(/g, /\bofflineHost\.deliverTrigger\(/g, /\bclockHostStart\.start\(/g, /\bofflineHost\.sweep\(/g]
  it('every automatic start site reads the fence first', () => {
    let sites = 0
    for (const re of PRIMITIVES) {
      for (const m of src.matchAll(re)) {
        const at = m.index!
        const head = src.lastIndexOf('\nfunction ', at)
        const headAsync = src.lastIndexOf('\nasync function ', at)
        const start = Math.max(head, headAsync)
        expect(start, `${m[0]} at ${at}: inside a top-level function`).toBeGreaterThan(0)
        const before = src.slice(start, at).replace(/\bawait\s+$/, '')
        const name = /function (\w+)/.exec(src.slice(start, start + 80))![1]
        const gate = before.lastIndexOf('demoQuiesce.fenced')
        expect(gate, `${name}: reads the fence before ${m[0]}`).toBeGreaterThan(0)
        expect(before.slice(gate), `${name}: no await between the fence and ${m[0]}`).not.toMatch(/\bawait\b/)
        if (m[0].includes('runCheckProcess')) {
          expect(src.slice(at, at + 500), `${name}: passes the fence options`).toContain('checkRunFence()')
        }
        sites++
      }
    }
    // runTrigger, runTriggerTest (checks), runSignInProbe (a sign-in's probe, trigger-sign-in-core.ts), hostShellBroken (the control beside a failed check), deliverFireOwn
    // (delivery: deliverUnclaimedFires hands the fire to it, through the follower core), startUnclaimedRun (routine).
    // The journal sweep is the host journal's (host-journal-core.ts sweepTick, checked below): the daemon hands it the fence.
    expect(sites).toBe(6)
    expect(src).toMatch(/fenced: (\(\) => |function \(\) \{ return )demoQuiesce\.fenced/)
  })

  it('the host journal\'s minute sweep reads the fence the daemon hands it first, and is its only sweep', () => {
    const core = fs.readFileSync(path.resolve(__dirname, '../../src/providers/host-journal-core.ts'), 'utf8')
    const sweeps = [...core.matchAll(/\bhost\.sweep\(/g)].map((m) => m.index!)
    expect(sweeps).toHaveLength(1)
    const tick = core.lastIndexOf('function sweepTick(', sweeps[0])
    expect(tick).toBeGreaterThan(0)
    const before = core.slice(tick, sweeps[0])
    expect(before).toMatch(/if \(deps\.fenced\(\)\) return/)
    expect(before.slice(before.indexOf('deps.fenced()'))).not.toMatch(/\bawait\b/)
  })

  it('a check never starts but through runTrigger or runTriggerTest, and only the tick and a refill run them, each behind the fence', () => {
    const callersOf = (re: RegExp) => [...src.matchAll(re)].map((m) => {
      const start = Math.max(src.lastIndexOf('\nfunction ', m.index!), src.lastIndexOf('\nasync function ', m.index!))
      return /function (\w+)/.exec(src.slice(start, start + 80))![1]
    })
    expect(callersOf(/(?<!function )\brunTrigger\(entry\)/g).sort()).toEqual(['cmdTriggersRun', 'startDue'])
    // cmdTriggersRun is a command: the fence refuses it before dispatch (triggers.run is not listed).
    // startDue: the tick's, and a refill's once a check's start on the spawn pool's thread is over
    // (daemon-trigger-runs.ts refillChecks), which reads the fence first.
    expect(callersOf(/(?<!function )\bstartDue\(/g).sort()).toEqual(['refillChecks', 'tickTriggers'])
    expect(fn(src, 'refillChecks')).toMatch(/if \([^)]*demoQuiesce\.fenced\) return/)
    expect([...src.matchAll(/setInterval\(tickTriggers/g)]).toHaveLength(1)
  })

  it('the check fence: an abort controller only demo.quiesce and the daemon\'s own cleanup abort, a pid set, the final gate', () => {
    // demo.quiesce, and cleanup(): a check run never outlives its daemon (2026-11-23, repeat-answers.test.ts).
    expect([...src.matchAll(/demoTriggerChecks\.abort\(\)/g)]).toHaveLength(2)
    // cleanup() aborts them through the trigger runs' stop (daemon-trigger-runs.ts).
    expect(fn(src, 'cleanup')).toMatch(/triggerRuns\.stopTriggers\(\)/)
    expect(fn(src, 'stopTriggers')).toMatch(/demoTriggerChecks\.abort\(\)/)
    const fence = fn(src, 'checkRunFence')
    expect(fence).toContain('!demoQuiesce.fenced')
    expect(fence).toContain('demoTriggerChecks.signal')
    expect(fence).toContain('demoTriggerCheckPids')
  })
})

// The daemon's own trigger functions run against stubs (no process, signal or file); the check stub holds its pid until closed.
describe('a fenced Demo: a tick mid-run, a late spawn and the counts', () => {
  function extract(source: string, names: string[]): string {
    const parsed = ts.createSourceFile('daemon.ts', source, ts.ScriptTarget.ES2022, true)
    const found = new Map<string, string>()
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text) && !found.has(node.name.text)) found.set(node.name.text, node.getText(parsed))
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    for (const n of names) if (!found.has(n)) throw new Error('Missing ' + n)
    return names.map((n) => found.get(n)!).join('\n')
  }
  // The whole runtime: the trigger runs are daemon-trigger-runs.ts.
  const text = daemonRuntimeText()

  it('the daemon\'s trigger functions', async () => {
    const core = await import('../../src/providers/trigger-check-core.js')
    type Opts = { maySpawn: () => boolean; signal?: AbortSignal; children: Set<number> }
    const checks: Array<{ opts: Opts; finish: () => void; aborted: boolean }> = []
    const runCheckProcess = (_spec: unknown, _stdin: string, opts: Opts) => new Promise((resolve) => {
      // The real one's gate, as a stub: nothing starts when it says no.
      if (!opts.maySpawn() || opts.signal?.aborted) { resolve({ exitCode: null, signal: null, stdout: '', stderrTail: '', timedOut: false, stdoutOverflow: false, durationMs: 0, spawnError: 'not started' }); return }
      const pid = 4000 + checks.length
      opts.children.add(pid)
      const rec = { opts, aborted: false, finish: () => resolve({ exitCode: 0, signal: null, stdout: '{"fire":false}', stderrTail: '', timedOut: false, stdoutOverflow: false, durationMs: 1 }) }
      opts.signal?.addEventListener('abort', () => { rec.aborted = true })
      checks.push(rec)
    })
    const runs = await import('../../src/providers/daemon-trigger-runs.js')
    const persisted: string[] = []
    const events: string[] = []
    const delivered: string[] = []
    const fence = { fenced: false }
    let holders: unknown[] = []
    const entry = { home: '/h', def: { id: 't1', name: 'T', everyMs: 60_000, check: { run: 'stub' } }, state: core.emptyHostState(1), nextRunAtMs: 0, running: false, fireSentAt: new Map(), armedAtMs: 0 }
    const armedTriggers = new Map([['/h\nt1', entry]])
    const off = offPath(['applyMachineFault', 'buildScheduledMessage', 'buildTriggerMessage', 'checkIdleOf', 'followerTriggers', 'heldTrigger', 'hostBatch',
      'keepUnsentCheck', 'markFireSaving', 'markHostBatch', 'markHostDelivered', 'readTriggerState', 'reportCheck', 'sendFireOnceSaved',
      // A failed run's machine record and load (machine-record.ts): these checks all succeed.
      'checkStrainOf', 'nextRunAfterError', 'machineRecord', 'hostLoad', 'hostShellBroken', 'HOST_SHELL_CONTROL', 'CHECK_ERROR_BACKOFF_MS'])
    const env: Record<string, unknown> = {
      demoQuiesce: fence, armedTriggers, triggerKey: (h: string, id: string) => `${h}\n${id}`,
      // The bun binary's checkRunFence hands its runtime's child-process use to the check.
      childUse: {},
      demoTriggerChecks: new AbortController(), demoTriggerCheckPids: new Set<number>(), triggerChecksRunning: new Set<unknown>(),
      runCheckProcess, buildCheckStdin: core.buildCheckStdin, parseCheckStdout: core.parseCheckStdout, checkErrorOf: core.checkErrorOf,
      applyCheckError: core.applyCheckError, decideCheck: core.decideCheck, applyCheckOutcome: core.applyCheckOutcome, unreadableOfRun: core.unreadableOfRun,
      triggerCheckCore: { ...core, runCheckProcess },
      // Each run and tick looks at the host's clocks first (machine-record.ts).
      noteMachineClocks: () => {},
      triggerCadenceMs: () => 60_000, runClock: () => 'held', GATEWAY_SHIM_DIR: '/stub-shim',
      // The tick's start budget (module level in daemon-trigger-runs.ts), the real one.
      startDueChecks: runs.startDueChecks, TRIGGER_TICK_START_BUDGET_MS: runs.TRIGGER_TICK_START_BUDGET_MS,
      // The checks still waiting for their start on the pool's thread, and the refill after one (none here: the stub starts at once).
      checkStarts: { n: 0 }, refillChecks: () => {}, onLoopStartMs: 0, triggerChecksEnded: false,
      // This machine has no guards (host-guards-core.ts): each check is asked about, and starts right after.
      guardStop: async () => null, ARMED_GUARDS_MS: runs.ARMED_GUARDS_MS,
      // Checks in a row whose start never came (none here), and the count that tells it.
      overdueChecks: { n: 0, since: 0 }, TRIGGER_CHECK_OVERDUE_TO_REPORT: runs.TRIGGER_CHECK_OVERDUE_TO_REPORT,
      // The tick's step times for its slow-tick warning (module level too).
      newTickTimes: runs.newTickTimes, noteStart: runs.noteStart, slowTickReport: runs.slowTickReport,
      // A service set's daemon puts its own walnut first (own-walnut-first.ts); this one is the default set's.
      walnutFirst: false,
      // A run's gateway token (trigger-caller-v1): the daemon's own way of minting it.
      // A check stopped at its limit beside others (none here).
      limitKillOf: core.limitKillOf, othersOutOfTime: core.othersOutOfTime, LIMIT_KILLS_OTHERS: core.LIMIT_KILLS_OTHERS, HOST_SLOW_MAX_MS: core.HOST_SLOW_MAX_MS,
      checkCallers: core.createCheckCallers(), checkCallerEnv: core.checkCallerEnv, GATEWAY_SOCK_PATH: '/stub-sock',
      checkRunCaller: () => ({ env: {}, release: () => {} }),
      persistTriggerState: (_h: string, id: string) => { persisted.push(id) },
      sendTriggerEvent: (_h: string, kind: string) => { events.push(kind); return true },
      sendTriggerFire: () => true, logMsg: () => {}, settleChecks: () => false,
      replayPendingFires: () => { events.push('replay') },
      fireHolders: () => holders,
      hostDeliveryGraceMs: () => 0, hostDeliveriesInFlight: new Map(), fireBeingSaved: () => false,
      fireDueOnHost: () => true, HOST_DELIVERY_RETRY_MS: 0,
      offlineHost: { deliverTrigger: () => { delivered.push('deliver'); return new Promise(() => {}) } },
      clockHostStart: { start: () => { delivered.push('routine'); return new Promise(() => {}) } },
      // No sign-in is out here (trigger-sign-in-core.ts): the run is read as it printed.
      signedOutOf: async () => undefined, signedOutReason: (name: string) => name, unreadableErrorText: (r: string) => r,
      // What a check's outcome goes on to (a fire's message, a host batch, a follower, a machine fault) is not this run's.
      ...off.env,
    }
    const names = ['checkRunFence', 'runTrigger', 'tickTriggers', 'startDue', 'deliverUnclaimedFires', 'startUnclaimedRun']
    const daemon = compileExtracted<{
      tickTriggers: () => void
      startUnclaimedRun: (e: unknown, f: unknown, now: number) => void
      deliverUnclaimedFires: (now: number) => void
      inFlight: () => number
    }>(extract(text, names) + '\nreturn { checkRunFence, runTrigger, tickTriggers, deliverUnclaimedFires, startUnclaimedRun, inFlight: () => triggerChecksRunning.size };', env)
    const pids = env.demoTriggerCheckPids as Set<number>
    const abort = env.demoTriggerChecks as AbortController
    const background = () => ({ triggerChecks: pids.size, triggerRuns: daemon.inFlight() })

    // Unfenced (production): the tick runs the check with the fence options and replays.
    daemon.tickTriggers()
    await vi.waitFor(() => expect(checks).toHaveLength(1))
    expect(checks[0]!.opts.maySpawn()).toBe(true)
    expect(checks[0]!.opts.children).toBe(pids)
    expect(events).toContain('replay')
    expect(background()).toEqual({ triggerChecks: 1, triggerRuns: 1 })

    // The fence closes while that check runs; the quiesce stop aborts the Demo's checks.
    fence.fenced = true
    abort.abort()
    expect(checks[0]!.aborted).toBe(true)
    // A late check spawn reads the final gate as closed.
    expect(checks[0]!.opts.maySpawn()).toBe(false)
    // The next tick starts nothing, replays nothing, delivers nothing, a due host delivery included.
    holders = [{ ...entry, def: { ...entry.def, deliver: { home: '/h', taskId: 'x', prompt: 'p' } }, state: { ...entry.state, pendingFires: [{ seq: 1, atMs: 0 }] } }]
    // A second trigger, due and not running, so only the fence keeps the tick from it.
    armedTriggers.set('/h\nt2', { ...entry, def: { ...entry.def, id: 't2' }, running: false, nextRunAtMs: 0, fireSentAt: new Map() })
    events.length = 0
    daemon.tickTriggers()
    daemon.deliverUnclaimedFires(Date.now())
    daemon.startUnclaimedRun({ ...entry, def: { ...entry.def, start: { kind: 'stub' } } }, { seq: 1 }, Date.now())
    expect(checks).toHaveLength(1)
    expect(events).toEqual([])
    expect(delivered).toEqual([])

    // The check's promise settles (as the settle timer would) with its process not closed:
    // the run writes nothing, its counter drops, the pid is still counted.
    checks[0]!.finish()
    await new Promise((r) => setTimeout(r, 0))
    expect(persisted).toEqual([])
    expect(events).toEqual([])
    expect(background()).toEqual({ triggerChecks: 1, triggerRuns: 0 })
    // Its real close: all counts 0.
    pids.delete(4000)
    expect(background()).toEqual({ triggerChecks: 0, triggerRuns: 0 })
    expect(off.reached).toEqual([])
  })
})

// The offline host's minute sweep and its delivery into a session bypass the command drain; the daemon's own text, all stubs.
describe('offline host sweep and delivery in a fenced Demo', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8')
  function extract(source: string, names: string[]): string {
    const parsed = ts.createSourceFile('daemon.ts', source, ts.ScriptTarget.ES2022, true)
    const found = new Map<string, string>()
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text) && !found.has(node.name.text)) found.set(node.name.text, node.getText(parsed))
      ts.forEachChild(node, visit)
    }
    visit(parsed)
    for (const n of names) if (!found.has(n)) throw new Error('Missing ' + n)
    return names.map((n) => found.get(n)!).join('\n')
  }
  const daemonText = daemonRuntimeText()
  const offs: Array<{ reached: string[] }> = []
  afterEach(() => { for (const off of offs.splice(0)) expect(off.reached).toEqual([]) })

  function build(text: string, isDemo: boolean) {
    // The daemon reads its fence through this view, so a test can point it at a real quiesce.
    let fenceSource: { fenced: boolean } = { fenced: false }
    const fence = { get fenced() { return fenceSource.fenced }, set fenced(v: boolean) { fenceSource = { fenced: v } }, isDemo }
    const drain = createDaemonCommandDrain()
    const sends: string[] = []
    const sweeps: number[] = []
    const gateOpen = deferred()
    const sendDone = deferred()
    const off = offPath(['fireLineUuid'])
    offs.push(off)
    const send = async (sid: string, msg: string) => { sends.push(`${sid}:${msg}`); await sendDone.promise; return { ok: true } }
    const env: Record<string, unknown> = {
      demoQuiesce: fence, daemonCommands: drain,
      // The real gate queues per session; this one holds every run until the test opens it.
      sessionStartGate: { run: async (_sid: string, work: () => Promise<unknown>) => { await gateOpen.promise; return work() } },
      cancelTurnRetry: () => {},
      core: { handleSendCommand: send }, handleSendCommand: send,
      // Only a resend names its line (fireLineUuid): no delivery here resends.
      ...off.env,
    }
    const delivery = compileExtracted<{
      deliverFromOfflineHost: (sid: string, text: string, messageId: string) => Promise<{ ok: boolean; reason?: string }>
    }>(extract(text, ['deliverFromOfflineHost']) + '\nreturn { deliverFromOfflineHost };', env)
    // The minute sweep is the host journal's (host-journal-core.ts), as the daemon wires it.
    const journal = createHostJournal({
      fenced: () => fence.fenced,
      createJournal: () => ({}),
      createMigration: () => ({ boot: () => {} }),
      createHost: () => ({ sweep: () => { sweeps.push(1); return Promise.resolve(0) }, reloadSlices: () => {} }),
      host: {}, log: () => {},
    } as unknown as Parameters<typeof createHostJournal>[0])
    const daemon = { offlineSweepTick: () => journal.sweepTick(), deliverFromOfflineHost: delivery.deliverFromOfflineHost }
    return {
      daemon, fence, drain, sends, sweeps,
      openGate: () => gateOpen.resolve(), finishSend: () => sendDone.resolve(),
      readFenceFrom: (q: { fenced: boolean }) => { fenceSource = q },
    }
  }
  const tick = () => new Promise((r) => setTimeout(r, 0))

  it('the sweep runs unfenced and not once fenced', () => {
    const t = build(daemonText, true)
    t.daemon.offlineSweepTick()
    expect(t.sweeps).toHaveLength(1)
    t.fence.fenced = true
    t.daemon.offlineSweepTick()
    expect(t.sweeps).toHaveLength(1)
  })

  it('a delivery admitted before the fence is waited for by quiesce settle', async () => {
    const t = build(daemonText, true)
    t.openGate()
    const delivered = t.daemon.deliverFromOfflineHost('s1', 'hi', 'qm-1')
    await tick()
    expect(t.sends).toEqual(['s1:hi'])
    const { q } = make({ settle: () => t.drain.settle(), deadlineMs: 5000 })
    t.readFenceFrom(q)
    let reply: unknown
    const pending = q.quiesce(undefined, { home: DATA }).then((r) => { reply = r })
    expect(t.fence.fenced).toBe(true)
    // A delivery after the fence is refused, and the one in flight keeps quiesce waiting.
    expect(await t.daemon.deliverFromOfflineHost('s1', 'late', 'qm-2')).toEqual({ ok: false, reason: 'demo_stopping', notWritten: true })
    await new Promise((r) => setTimeout(r, 30))
    expect(reply).toBeUndefined()
    t.finishSend()
    expect(await delivered).toEqual({ ok: true })
    await pending
    expect(reply).toMatchObject({ ok: true, quiet: true })
  })

  it('a delivery queued at the gate when the fence closes sends nothing', async () => {
    const t = build(daemonText, true)
    const delivered = t.daemon.deliverFromOfflineHost('s1', 'hi', 'qm-1')
    let settled = false
    void t.drain.settle().then(() => { settled = true })
    await tick()
    expect(settled).toBe(false)
    t.fence.fenced = true
    t.openGate()
    expect(await delivered).toEqual({ ok: false, reason: 'demo_stopping', notWritten: true })
    expect(t.sends).toEqual([])
    await tick()
    expect(settled).toBe(true)
  })

  it('once fenced a delivery is refused before the gate', async () => {
    const t = build(daemonText, true)
    t.fence.fenced = true
    expect(await t.daemon.deliverFromOfflineHost('s1', 'hi', 'qm-1')).toEqual({ ok: false, reason: 'demo_stopping', notWritten: true })
    expect(t.sends).toEqual([])
  })

  it('an ordinary daemon delivers as before and admits nothing into the drain', async () => {
    const t = build(daemonText, false)
    t.openGate()
    const delivered = t.daemon.deliverFromOfflineHost('s1', 'hi', 'qm-1')
    // The drain does not see it: settle answers at once and a pause is not refused.
    let settled = false
    void t.drain.settle().then(() => { settled = true })
    await tick()
    expect(settled).toBe(true)
    expect(() => t.drain.pause().resume()).not.toThrow()
    t.finishSend()
    expect(await delivered).toEqual({ ok: true })
    expect(t.sends).toEqual(['s1:hi'])
  })

  it('the offline host is wired to these two and the gate rechecks the fence before the send', () => {
    const src = daemonText
    expect(src).toMatch(/fenced: (\(\) => |function \(\) \{ return )demoQuiesce\.fenced/)
    // `o`: a resend's options (a trigger fire again: dedupe by the line record, offline-host-core.ts).
    expect(propertiesOf(src, 'deliver').filter((fn) => /\bdeliverFromOfflineHost\(sid, text, messageId, o\)/.test(fn))).toHaveLength(1)
    const body = extract(src, ['deliverFromOfflineHost'])
    const gate = body.indexOf('sessionStartGate.run(')
    const recheck = body.indexOf('if (demoQuiesce.fenced)', gate)
    expect(recheck).toBeGreaterThan(gate)
    expect(body.indexOf('handleSendCommand(', gate)).toBeGreaterThan(recheck)
    expect(body).toMatch(/demoQuiesce\.isDemo && !daemonCommands\.closed \? daemonCommands\.admit\(work\) : work\(\)/)
  })
})
