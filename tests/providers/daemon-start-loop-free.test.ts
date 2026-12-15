/**
 * What the process manager does on the event loop of the Walnut server it runs inside
 * (in_process_daemon: its thread is the web server's), from the Mac's stall recorder on
 * 2026-12-15. Each case runs one path as a server runs it and as a process manager of its own
 * runs it: inside a server the thread is not held and the outcome is the same; a process manager
 * of its own does it as it always did.
 *
 *   - The login shell's PATH. Five starts had 85 to 126 ms in spawnSync under
 *     captureLoginShellPathSync (the shell asked while the runtime is created), back to back with
 *     the rest of the start: at four of them one stall of the loop of 258 to 296 ms. The server
 *     asks it now, off its thread, while it loads the runtime's module.
 *   - A plugin job run's `supervised` file. One profile had 248 ms in writeFileSync and
 *     renameSync under the supervisor's beat while the loop's CPU was 160 ms.
 *   - The start's steps and the trigger state files nobody owns. Behind the shell came the
 *     start's reads of its hooks and trigger files and 50 to 100 ms in statSync under
 *     pruneTriggerStateFiles (the age of every state file of a trigger long gone), all in that
 *     one turn; another profile had the same statSync run at a triggers.configure. The ages are
 *     read off the thread now, the start's pass once the start has ended, and the runtime's stop
 *     ends a pass.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHostRuntime, defaultDaemonExtraPaths, type HostRuntimeDeps } from '../../src/providers/host-runtime-core.js'
import { ELF, HOME, fakeHost } from '../helpers/fake-host-runtime.js'
import { createDaemonTriggerStore } from '../../src/providers/daemon-trigger-store.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import * as triggerCheck from '../../src/providers/trigger-check-core.js'
import * as triggerClock from '../../src/providers/trigger-clock-core.js'
import { createPluginJobSupervisor, type PluginJobDeps, type PluginJobSpec } from '../../src/providers/plugin-jobs-core.js'
import { createStateFileWriter } from '../../src/providers/state-file-writer-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const STANDALONE = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
const IN_PROCESS = fs.readFileSync(path.join(REPO, 'src/providers/in-process-daemon.ts'), 'utf8')

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-start-loop-free-')) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

/** A promise and the function that settles it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((r) => { open = r })
  return { wait, open }
}

// The whole start, in a bun process of its own (fixtures/in-process-start-turns.ts says what each field is).
const FIXTURE = path.resolve(import.meta.dirname, 'fixtures/in-process-start-turns.ts')
const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
const running: ChildProcess[] = []
afterAll(() => {
  for (const c of running) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

type StartMode = 'server' | 'server-stop' | 'program'
interface StartSeen {
  started?: string; error?: string; stop?: number
  loginShell?: string; shellUmask?: string; runtimePath?: string; shellRanWhileLoading?: boolean; syncChildren?: string[]
  stateAgesReadHere?: number; turns?: { hooks?: number; triggers?: number; ownerOnly?: number }
  agesAskedWhenStarted?: number; staleWhenStarted?: number; pruneFinished?: boolean
  agesHeldAtStop?: number; agesAsked?: number; agesBack?: number
  stateFiles?: { young: number; stale: number }
}

const starts = new Map<StartMode, Promise<StartSeen>>()
/** The runtime created, started and stopped in a bun process of its own, once per mode: the cases of a mode read the same run. */
function startSeen(mode: StartMode): Promise<StartSeen> {
  let seen = starts.get(mode)
  if (!seen) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-start-turns-'))
    roots.push(root)
    // Its own home, Walnut home and daemon dir: nothing it starts reads this account's.
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: path.join(root, 'home'), WALNUT_HOME_OVERRIDE: path.join(root, 'home'), OPEN_WALNUT_HOME: path.join(root, 'walnut-home'),
      WALNUT_DAEMON_DIR: path.join(root, 'd'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy'),
    }
    for (const k of ['WALNUT_STREAMS_DIR', 'WALNUT_DAEMON_KEEP_SESSIONS', 'WALNUT_DAEMON_STATE_DIR', 'WALNUT_DAEMON_PARENT_PID']) delete env[k]
    seen = new Promise<string>((resolve) => {
      const child = spawn(BUN!, [FIXTURE, root, mode], { stdio: ['ignore', 'pipe', 'ignore'], env })
      running.push(child)
      let out = ''
      child.stdout!.on('data', (chunk) => { out += String(chunk) })
      child.on('close', () => resolve(out))
    }).then((stdout) => JSON.parse(stdout.trim().split('\n').pop() || '{}') as StartSeen)
    starts.set(mode, seen)
  }
  return seen
}

// ── The login shell's PATH ───────────────────────────────────────────────────

describe('the PATH of a runtime inside a server (computeDaemonPathAsync)', () => {
  type Call = { file: string; args: string[]; opts: Record<string, unknown> }
  const FILES = { '/bin/zsh': { content: ELF, exec: true }, '/bin/bash': { content: ELF, exec: true }, [`${HOME}/.zshrc`]: { content: '' } }
  /** In front of a shell whose stdin and stderr nobody reads (host-runtime-core.ts UNREAD_STDIO). */
  const UNREAD = 'exec "$0" "$@" </dev/null 2>/dev/null'
  /** The shell a call runs and its arguments, past that wrapper when it has one. */
  const shellOf = (c: { file: string; args: string[] }) => (c.file === '/bin/sh' && c.args[0] === '-c' && c.args[1] === UNREAD
    ? { file: c.args[2]!, args: c.args.slice(3), unread: true }
    : { file: c.file, args: c.args, unread: false })

  /** A host whose shells answer `answer` to the synchronous ask and to the one that frees the thread, each counted. */
  function host(env: Record<string, string | undefined>, answer: (file: string, args: string[]) => string | Error) {
    const sync: Call[] = []
    const off: Call[] = []
    let stdinEnded = 0
    const { deps } = fakeHost(FILES, () => ({ code: 0 }), env)
    deps.execFileSync = (file, args, opts) => {
      sync.push({ file, args, opts })
      const r = answer(file, args)
      if (r instanceof Error) throw r
      return r
    }
    deps.execFile = ((file, args, opts, cb) => {
      off.push({ file, args, opts })
      const shell = shellOf({ file, args })
      const r = answer(shell.file, shell.args)
      queueMicrotask(() => (r instanceof Error ? cb(Object.assign(r, { code: 1 }), '', '') : cb(null, r, '')))
      return { stdin: { end: () => { stdinEnded++ } } }
    }) as HostRuntimeDeps['execFile']
    return { rt: createHostRuntime(deps), sync, off, stdinEnded: () => stdinEnded }
  }

  const login = () => 'motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22/bin:/usr/bin:/bin\n'
  const cases: Array<[string, Record<string, string | undefined>, (file: string, args: string[]) => string | Error]> = [
    ['the login shell answers', { HOME, USER: 'dev', SHELL: '/bin/zsh', PATH: '/opt/node18/bin:/usr/bin', NODE_OPTIONS: '--inspect' }, login],
    ['no $SHELL: the rc file is sourced', { HOME, PATH: '/usr/bin' }, () => '/from/rc/bin:/usr/local/bin:/usr/bin:/bin\n'],
    ['the login shell gives no PATH: the rc file is sourced', { HOME, SHELL: '/bin/zsh', PATH: '/usr/bin' }, (_f, args) => (args[0] === '-lc' ? 'no mark here\n' : '/from/rc/bin:/usr/local/bin:/usr/bin:/bin\n')],
    ['every shell fails', { HOME, SHELL: '/bin/zsh', PATH: '/inherited' }, () => new Error('timed out')],
    ['a shell this never asks (fish) and no rc answer', { HOME, SHELL: '/usr/bin/fish', PATH: '/inherited' }, () => ''],
    ['a daemon a test started (the exec guard on its PATH)', { HOME, SHELL: '/bin/zsh', PATH: '/test/fakes:/repo/guard:/usr/bin', WALNUT_TEST_EXEC_GUARD: '/repo/guard' }, login],
    ['a test that pinned its PATH without the guard', { HOME, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin', WALNUT_TEST_EXEC_GUARD: '/repo/guard' }, login],
  ]

  it.each(cases)('%s: the answer a process manager of its own gets, with no synchronous child', async (_name, env, answer) => {
    const own = host(env, answer)
    const expected = own.rt.computeDaemonPath()
    const inServer = host(env, answer)
    expect(await inServer.rt.computeDaemonPathAsync()).toEqual(expected)
    expect(inServer.sync, 'synchronous children').toEqual([])
    // The same shells, asked the same way, in the same order: file, arguments, env and time limit.
    const asked = (calls: Call[]) => calls.map((c) => ({ file: shellOf(c).file, args: shellOf(c).args, env: c.opts.env, timeout: c.opts.timeout }))
    expect(asked(inServer.off)).toEqual(asked(own.sync))
    // Where the synchronous ask reads neither stdin nor stderr (the login shell: stdio ignore, pipe,
    // ignore), this one does not either; an rc shell's are read both ways.
    expect(inServer.off.map((c) => shellOf(c).unread)).toEqual(own.sync.map((c) => Array.isArray(c.opts.stdio)))
    // A start file that reads its input sees the end at once, as with the synchronous ask's ignored stdin.
    expect(inServer.stdinEnded()).toBe(inServer.off.length)
  })

  it('the answers are the ones the cases name (the rule itself, so both ways are not wrong alike)', async () => {
    const answers = await Promise.all(cases.map(([, env, answer]) => host(env, answer).rt.computeDaemonPathAsync()))
    expect(answers.map((a) => a?.source)).toEqual(['login-shell', 'rc', 'rc', 'none', 'none', 'login-shell', 'login-shell'])
    expect(answers[0]!.path.split(':')[0]).toBe('/u/nvm22/bin')
    expect(answers[1]!.path.split(':')[0]).toBe('/from/rc/bin')
    expect(answers[3]!.path).toBe([...defaultDaemonExtraPaths(HOME), '/inherited'].join(':'))
  })

  it('start files that print more than 1 MB to stderr answer the same PATH both ways (real shells)', async () => {
    // A stand-in login shell: 3 MB to stderr, its stdin read to the end, then its PATH.
    const shell = path.join(dir, 'bin', 'sh')
    fs.mkdirSync(path.dirname(shell), { recursive: true })
    fs.writeFileSync(shell, ['#!/bin/sh', 'head -c 3145728 /dev/zero >&2', 'cat >/dev/null', 'printf "\\n__WALNUT_LOGIN_PATH__=%s\\n" "/from-login-shell/bin:/usr/bin:/bin"', ''].join('\n'), { mode: 0o755 })
    const rt = createHostRuntime({
      fs, env: { HOME: dir, SHELL: shell, PATH: '/usr/bin:/bin' }, platform: process.platform, arch: process.arch,
      execFile: execFile as unknown as HostRuntimeDeps['execFile'], execFileSync: execFileSync as unknown as HostRuntimeDeps['execFileSync'],
    })
    const own = rt.computeDaemonPath()
    expect(own.source).toBe('login-shell')
    expect(own.path.split(':')[0]).toBe('/from-login-shell/bin')
    expect(await rt.computeDaemonPathAsync()).toEqual(own)
  }, 60_000)

  it.each([
    ['the login shell', { HOME, SHELL: '/bin/zsh', PATH: '/usr/bin' }],
    ['an rc shell', { HOME, PATH: '/usr/bin' }],
  ])('%s whose output stays held open is given up on a moment past its 5 s: no answer, and no synchronous child of its own', async (_name, env) => {
    vi.useFakeTimers()
    const { deps } = fakeHost(FILES, () => ({ code: 0 }), env)
    let sync = 0
    deps.execFileSync = () => { sync++; return login() }
    // The callback never comes: a process the shell's start files left behind holds its output open.
    deps.execFile = (() => ({ stdin: { end: () => {} } })) as HostRuntimeDeps['execFile']
    const rt = createHostRuntime(deps)
    let answer: unknown = 'waiting'
    void rt.computeDaemonPathAsync().then((a) => { answer = a })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(answer, 'still waiting inside the shell\'s own time limit').toBe('waiting')
    await vi.advanceTimersByTimeAsync(300)
    // The runtime then asks the old way (below): the answer never hangs on such a shell.
    expect(answer).toBeNull()
    expect(sync).toBe(0)
  })

  it('the server asks before it loads the runtime\'s module, under the umask of the runtime\'s children; the runtime takes that answer, else asks at once', () => {
    const start = IN_PROCESS.slice(IN_PROCESS.indexOf('export function startInProcessDaemon('))
    expect(start).toContain('const bootPath = askBootPath(opts.env)')
    expect(start.indexOf('const bootPath = askBootPath(opts.env)')).toBeLessThan(start.indexOf('await loadRuntimeModule()'))
    expect(start).toMatch(/listen: false,\n\s+bootPath,\n/)
    expect(IN_PROCESS).toContain('[\'-c\', \'umask 077 && exec "$0" "$@"\', file, ...args]')
    expect(STANDALONE).toMatch(/const askedPath = options\.bootPath \? await options\.bootPath\.catch\(\(\) => null\) : null/)
    expect(STANDALONE).toMatch(/const bootPath = askedPath \?\? hostRuntime\.computeDaemonPath\(\)/)
    expect(STANDALONE.match(/computeDaemonPath\(\)/g), 'the one synchronous ask of the runtime').toHaveLength(1)
    expect(STANDALONE, 'the runtime asks no shell this way itself').not.toContain('computeDaemonPathAsync')
  })
})

describe.skipIf(!BUN)('the login shell at a start (real runtime, a process of its own)', () => {
  it('inside a server: asked while the runtime\'s module loads, it runs while the loop turns, and the runtime starts no synchronous child', async () => {
    const seen = await startSeen('server')
    expect(seen.error).toBeUndefined()
    expect(seen.started).toBe('started')
    expect(seen.shellRanWhileLoading, 'the login shell had begun before the runtime\'s module was loaded').toBe(true)
    expect(seen.loginShell, 'what the login shell saw of the server\'s loop while it ran').toBe('turned')
    expect(seen.syncChildren, 'children started synchronously during the start').toEqual([])
  }, 120_000)

  it('a process manager of its own asks it at once, as always; both run with the same PATH and ask under the same umask', async () => {
    const [own, inServer] = await Promise.all([startSeen('program'), startSeen('server')])
    expect(own.error).toBeUndefined()
    expect(own.started).toBe('started')
    // Nothing of that process runs meanwhile: it serves nothing yet.
    expect(own.loginShell).toBe('blocked')
    expect(own.syncChildren).toEqual(['sh -lc'])
    expect(own.shellUmask).toBe('0077')
    expect(own.runtimePath!.split(':')).toContain('/from-login-shell/bin')
    expect({ path: inServer.runtimePath, umask: inServer.shellUmask }).toEqual({ path: own.runtimePath, umask: own.shellUmask })
  }, 120_000)
})

// ── A plugin job run's `supervised` file ─────────────────────────────────────

describe('a plugin job run\'s supervised file', () => {
  class FakeChild extends EventEmitter {
    constructor(public pid: number | undefined) { super() }
    unref(): void { /* nothing */ }
  }
  let now = 1_000_000
  let timers: Array<{ at: number; fn: () => void; id: number }> = []
  beforeEach(() => { now = 1_000_000; timers = [] })

  function advance(ms: number): void {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      now = next.at
      next.fn()
    }
    now = end
  }

  /** `real` with every fs.*Sync call recorded in `calls` (name and first argument). */
  function countingFs(): { fs: typeof fs; calls: Array<{ call: string; arg: string }> } {
    const calls: Array<{ call: string; arg: string }> = []
    const wrapped = new Proxy(fs, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof prop !== 'string' || !/Sync$/.test(prop) || typeof value !== 'function') return value
        return (...args: unknown[]) => { calls.push({ call: prop, arg: String(args[0]) }); return (value as (...a: unknown[]) => unknown).apply(target, args) }
      },
    })
    return { fs: wrapped, calls }
  }

  function deps(over: Partial<PluginJobDeps>): PluginJobDeps {
    let pid = 1000
    let timer = 1
    const procs = new Map<number, string>()
    return {
      fs, path,
      spawn: () => { const child = new FakeChild(pid++); procs.set(child.pid!, `st-${child.pid}`); return child },
      dir,
      keyOf: (home) => Buffer.from(home).toString('hex').slice(0, 16),
      now: () => now,
      setTimer: (fn, ms) => { const id = timer++; timers.push({ at: now + ms, fn, id }); return id },
      clearTimer: (t) => { timers = timers.filter((x) => x.id !== t) },
      log: () => {},
      startTimeOf: (p) => procs.get(p) ?? null,
      alive: (p) => procs.has(p),
      randomToken: () => crypto.randomBytes(32).toString('hex'),
      killGroup: () => {},
      program: () => ({ command: '/opt/walnut-core', args: ['walnut', 'plugin-job'] }),
      baseEnv: () => ({ HOME: '/home/u', LANG: 'C' }),
      gatewaySocket: () => '/tmp/d/agent-gateway.sock',
      sha256File: (file) => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } catch { return null } },
      ...over,
    }
  }

  function workerJob(): PluginJobSpec {
    const text = 'export const jobs = {}\n'
    const sha256 = crypto.createHash('sha256').update(text).digest('hex')
    const file = path.join(dir, 'bundles', `${sha256}.mjs`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return { plugin: 'acme-jobs', version: '1.0.0', job: 'worker', kind: 'long-running', bundle: { sha256, file }, config: {}, host: '__local__' }
  }
  const supervisedOf = (calls: Array<{ call: string; arg: string }>) => calls.filter((c) => path.basename(c.arg).startsWith('supervised'))

  it('inside a server is handed to the runtime\'s writer: nothing of it is written on the thread, and the newest time lands', async () => {
    const c = countingFs()
    const writer = createStateFileWriter({ fs, dirname: path.dirname, armDeadline: armFilePoolDeadline, log: () => {} })
    const asked: Array<{ file: string; text: string }> = []
    const sup = createPluginJobSupervisor(deps({
      fs: c.fs,
      writeBeat: (file, text) => { asked.push({ file, text }); void writer.write(file, { text, mkdir: true, failMsg: 'not written', meta: {} }) },
    }))
    const st = sup.configure('/h', { v: 1, home: '/h', walnutId: 'w1', jobs: [workerJob()] })
    expect(st.jobs[0]).toMatchObject({ state: 'running' })
    // The run's start, then the supervisor's clock a minute and more on.
    const startedAt = now
    advance(61_000)
    advance(61_000)
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked[0]!.text).toBe(String(startedAt))
    const file = asked[0]!.file
    expect(path.basename(file)).toBe('supervised')
    expect(new Set(asked.map((a) => a.file))).toEqual(new Set([file]))
    expect(supervisedOf(c.calls), 'sync calls on the supervised file').toEqual([])
    expect(await writer.landed()).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe(asked[asked.length - 1]!.text)
    // A temp renamed over it: nothing else is left beside it.
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith('supervised'))).toEqual(['supervised'])
  })

  it('in a process manager of its own is written at once, as always', () => {
    const c = countingFs()
    const sup = createPluginJobSupervisor(deps({ fs: c.fs }))
    sup.configure('/h', { v: 1, home: '/h', walnutId: 'w1', jobs: [workerJob()] })
    const written = supervisedOf(c.calls).filter((x) => x.call === 'renameSync')
    expect(written).toHaveLength(1)
    const file = path.join(path.dirname(written[0]!.arg), 'supervised')
    expect(fs.readFileSync(file, 'utf8')).toBe(String(now))
  })

  it('only a runtime inside a server hands its writer over: the one of its other files written off the loop', () => {
    expect(STANDALONE).toMatch(/const offLoopFiles = LISTEN \? null : createStateFileWriter\(\{/)
    expect(STANDALONE).toMatch(/\.\.\.\(offLoopFiles \? \{ writeBeat: \(file: string, text: string\) => \{ void offLoopFiles\.write\(file, \{ text, mkdir: true, /)
  })
})

// ── The trigger state files nobody owns ──────────────────────────────────────

describe('the prune of the trigger state files nobody owns', () => {
  const judge = { ...triggerCheck, ...triggerClock } as never
  const walnutScope = createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) })
  const TTL = triggerCheck.TRIGGER_STATE_TTL_MS

  function store(agesOffThread: boolean, pruneAfter?: Promise<unknown>) {
    const logged: string[] = []
    const s = createDaemonTriggerStore({
      judge, daemonEnv: {}, DAEMON_DIR: dir, HOME_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: undefined, IS_PROD_DAEMON_DIR: false,
      walnutScope, gatewayClientHomes: new WeakMap(), wsClients: new Set(), isServerClient: () => false, sendEvent: () => {},
      logMsg: (_level: string, msg: string, data?: Record<string, unknown>) => { if (msg.startsWith('trigger state pruned')) logged.push(String(data?.file)) },
      ...(agesOffThread ? { agesOffThread: true } : {}),
      ...(pruneAfter ? { pruneAfter } : {}),
    } as never)
    return { s, logged }
  }

  /** The state dir of a daemon long in use: files of triggers gone, most inside the TTL, some past it; one a trigger holds. */
  function seed(): { stateDir: string; now: number } {
    const stateDir = path.join(dir, 'trigger-state')
    fs.mkdirSync(stateDir, { recursive: true })
    const now = Date.now()
    const old = new Date(now - TTL - 86_400_000)
    const put = (name: string, stale: boolean) => {
      fs.writeFileSync(path.join(stateDir, name), '{}')
      if (stale) fs.utimesSync(path.join(stateDir, name), old, old)
    }
    for (let i = 0; i < 40; i++) put(`young-${i}.json`, false)
    for (let i = 0; i < 3; i++) put(`stale-${i}.json`, true)
    put('crashed-write.json.123.tmp', true)
    put('held.json', true)
    put('notes.txt', true)
    return { stateDir, now }
  }
  const hold = (s: ReturnType<typeof store>['s'], id: string) => s.armedTriggers.set(id, { home: '', def: { id }, state: {} } as never)
  const left = (stateDir: string) => fs.readdirSync(stateDir).filter((n) => !n.startsWith('young-')).sort()
  /** The removals the prune queued have ended (they go through the store's file writer). */
  const removed = (s: ReturnType<typeof store>['s']) => s.triggerWritesLanded()

  it('inside a server reads no file\'s age on the thread, and removes what a process manager of its own removes', async () => {
    const { stateDir, now } = seed()
    const own = store(false)
    hold(own.s, 'held')
    const ownStats = vi.spyOn(fs, 'statSync')
    await own.s.pruneTriggerStateFiles(now)
    // At once, as always: every unowned file's age was read before the call returned.
    expect(ownStats.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir)).toHaveLength(44)
    await removed(own.s)
    const ownLeft = left(stateDir)
    expect(ownLeft).toEqual(['held.json', 'notes.txt'])
    expect(fs.readdirSync(stateDir).filter((n) => n.startsWith('young-'))).toHaveLength(40)
    // Each removal is logged once it is done.
    await vi.waitFor(() => expect([...own.logged].sort()).toEqual(['stale-0.json', 'stale-1.json', 'stale-2.json']))
    ownStats.mockRestore()

    fs.rmSync(stateDir, { recursive: true, force: true })
    const again = seed()
    const inServer = store(true)
    hold(inServer.s, 'held')
    const stats = vi.spyOn(fs, 'statSync')
    const listed = vi.spyOn(fs, 'readdirSync')
    await inServer.s.pruneTriggerStateFiles(again.now)
    expect(stats.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir), 'statSync of a state file').toEqual([])
    expect(listed.mock.calls.filter(([p]) => String(p) === stateDir), 'readdirSync of the state dir').toEqual([])
    stats.mockRestore(); listed.mockRestore()
    await removed(inServer.s)
    expect(left(stateDir)).toEqual(ownLeft)
    expect(fs.readdirSync(stateDir).filter((n) => n.startsWith('young-'))).toHaveLength(40)
    await vi.waitFor(() => expect([...inServer.logged].sort()).toEqual([...own.logged].sort()))
  })

  it('a trigger armed while the ages are read keeps its state file', async () => {
    const { stateDir, now } = seed()
    const { s } = store(true)
    hold(s, 'held')
    const g = gate()
    const realStat = fs.promises.stat.bind(fs.promises)
    vi.spyOn(fs.promises, 'stat').mockImplementation((async (...a: Parameters<typeof fs.promises.stat>) => { await g.wait; return realStat(...a) }) as never)
    const pruned = s.pruneTriggerStateFiles(now)
    // Its trigger comes back (a configure, an offline resume) before its age is known.
    hold(s, 'stale-1')
    g.open()
    await pruned
    await removed(s)
    expect(left(stateDir)).toEqual(['held.json', 'notes.txt', 'stale-1.json'])
  })

  it('a prune asked while one runs joins it: each file is looked at once', async () => {
    const { stateDir, now } = seed()
    const { s, logged } = store(true)
    const stat = vi.spyOn(fs.promises, 'stat')
    await Promise.all([s.pruneTriggerStateFiles(now), s.pruneTriggerStateFiles(now), s.pruneTriggerStateFiles(now)])
    expect(stat.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir)).toHaveLength(45)
    await removed(s)
    await vi.waitFor(() => expect([...logged].sort()).toEqual(['held.json', 'stale-0.json', 'stale-1.json', 'stale-2.json']))
  })

  it('a pass asked for at the start begins once the start has ended: nothing of the dir is read before, and all of it after', async () => {
    const { stateDir, now } = seed()
    const started = gate()
    const { s } = store(true, started.wait)
    const listed = vi.spyOn(fs.promises, 'readdir')
    const stat = vi.spyOn(fs.promises, 'stat')
    const read = () => listed.mock.calls.filter(([p]) => String(p) === stateDir).length + stat.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir).length
    let ended = false
    const pass = s.pruneTriggerStateFiles(now).then(() => { ended = true })
    // The start goes on: its turns of the loop pass, and the pass has not begun.
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    expect({ read: read(), ended }).toEqual({ read: 0, ended: false })
    started.open()
    await pass
    expect(stat.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir)).toHaveLength(45)
    await removed(s)
    expect(left(stateDir)).toEqual(['notes.txt'])
  })

  it('the runtime\'s stop ends a pass still reading ages: it asks for no further age, removes nothing after, and none starts later', async () => {
    // Only stale files, more than one batch of them: a pass left alone removes every one.
    const stateDir = path.join(dir, 'trigger-state')
    fs.mkdirSync(stateDir, { recursive: true })
    const now = Date.now()
    const old = new Date(now - TTL - 86_400_000)
    for (let i = 0; i < 30; i++) {
      fs.writeFileSync(path.join(stateDir, `stale-${i}.json`), '{}')
      fs.utimesSync(path.join(stateDir, `stale-${i}.json`), old, old)
    }
    const { s, logged } = store(true)
    const g = gate()
    const realStat = fs.promises.stat.bind(fs.promises)
    const stat = vi.spyOn(fs.promises, 'stat').mockImplementation((async (...a: Parameters<typeof fs.promises.stat>) => { await g.wait; return realStat(...a) }) as never)
    const asked = () => stat.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir).length
    let ended = false
    const pass = s.pruneTriggerStateFiles(now).then(() => { ended = true })
    await vi.waitFor(() => expect(asked()).toBeGreaterThan(0))
    const askedAtStop = asked()
    expect(askedAtStop).toBeLessThan(30)
    const stopped = s.stopTriggerStatePrune()
    expect(ended, 'the pass is still out: its ages have not come back').toBe(false)
    // They come back to a stopped runtime, each past the TTL.
    g.open()
    await stopped
    await pass
    expect(ended).toBe(true)
    expect(asked(), 'ages asked for after the stop').toBe(askedAtStop)
    await removed(s)
    expect(fs.readdirSync(stateDir)).toHaveLength(30)
    expect(logged).toEqual([])
    // A stopped runtime's dir may be its successor's: a prune asked later looks at nothing.
    await s.pruneTriggerStateFiles(now)
    expect(asked()).toBe(askedAtStop)
    expect(fs.readdirSync(stateDir)).toHaveLength(30)
  })

  it('only a runtime inside a server reads them off the thread; no start or configure waits for the pass, and the stop ends it without waiting', () => {
    expect(STANDALONE).toMatch(/createDaemonTriggerStore\(\{[^\n]*agesOffThread: !LISTEN, pruneAfter: startEnded \}\)/)
    // Settled when start() ends, either way.
    expect(STANDALONE).toMatch(/startRun = run\.finally\(\(\) => \{ if \(starting === run\) starting = null; startHasEnded\(\) \}\)/)
    const set = fs.readFileSync(path.join(REPO, 'src/providers/daemon-trigger-set.ts'), 'utf8')
    expect(set.match(/pruneTriggerStateFiles\(now\)/g), 'the start\'s and a configure\'s').toHaveLength(2)
    expect(set.match(/void pruneTriggerStateFiles\(now\)/g)).toHaveLength(2)
    expect(STANDALONE).toMatch(/try \{ void stopTriggerStatePrune\(\) \} catch \{\}/)
    expect(STANDALONE).not.toMatch(/await stopTriggerStatePrune\(\)/)
  })
})

// ── The whole start, in a process of its own ─────────────────────────────────

describe.skipIf(!BUN)('the runtime\'s start, over a daemon dir long in use', () => {
  it('inside a server: each step in a later turn, no state file\'s age read on the thread, and the ages are asked for behind the start', async () => {
    const seen = await startSeen('server')
    expect(seen.error).toBeUndefined()
    expect(seen.started).toBe('started')
    expect(seen.stateAgesReadHere, 'trigger state files whose age was read with statSync').toBe(0)
    // In order, each done before the next begins, and the loop turned between them.
    const { hooks, triggers, ownerOnly } = seen.turns!
    expect([typeof hooks, typeof triggers, typeof ownerOnly]).toEqual(['number', 'number', 'number'])
    expect(triggers!, 'the trigger set is read in a later turn than the hooks').toBeGreaterThan(hooks!)
    expect(ownerOnly!, 'the dir\'s owner-only check runs in a later turn than the trigger set').toBeGreaterThan(triggers!)
    // The start answered before any age was asked for: nothing was removed yet.
    expect({ agesAsked: seen.agesAskedWhenStarted, stale: seen.staleWhenStarted }).toEqual({ agesAsked: 0, stale: 5 })
    // The pass still ran to its end behind the start: the stale files went, the rest stayed.
    expect(seen.pruneFinished).toBe(true)
    expect(seen.stop).toBe(0)
    expect(seen.stateFiles).toEqual({ young: 300, stale: 0 })
  }, 120_000)

  it('inside a server, stopped while the ages are out: the stop answers without them, and what comes back is dropped', async () => {
    const seen = await startSeen('server-stop')
    expect(seen.error).toBeUndefined()
    expect(seen.started).toBe('started')
    expect(seen.agesHeldAtStop!, 'a pass was out when the runtime stopped').toBeGreaterThan(0)
    expect(seen.agesHeldAtStop!).toBeLessThan(305)
    expect(seen.stop).toBe(0)
    // Every age asked for came back after the stop; none was asked for after it, and no file went.
    expect({ asked: seen.agesAsked, back: seen.agesBack }).toEqual({ asked: seen.agesHeldAtStop, back: seen.agesHeldAtStop })
    expect(seen.stateFiles).toEqual({ young: 300, stale: 5 })
  }, 120_000)

  it('a process manager of its own: the same start, back to back, as it always was', async () => {
    const seen = await startSeen('program')
    expect(seen.error).toBeUndefined()
    expect(seen.started).toBe('started')
    expect(seen.stateAgesReadHere).toBe(305)
    const { hooks, triggers, ownerOnly } = seen.turns!
    expect([triggers, ownerOnly]).toEqual([hooks, hooks])
    expect(seen.stop).toBe(0)
    expect(seen.stateFiles).toEqual({ young: 300, stale: 0 })
  }, 120_000)
})
