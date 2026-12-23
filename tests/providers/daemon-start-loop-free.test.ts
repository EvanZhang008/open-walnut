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
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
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
import { DIR_PASS_CONCURRENCY } from '../../src/providers/daemon-core.js'
import { STOP_WHY } from '../../src/providers/daemon-command-drain.js'
import { compileExtracted, extractNamed, missingNames, offPath } from '../helpers/extracted-free-names.js'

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

type StartMode = 'server' | 'server-stop' | 'server-no-path' | 'program'
interface StartSeen {
  started?: string; error?: string; stop?: number
  loginShell?: string; shellUmask?: string; runtimePath?: string; shellRanWhileLoading?: boolean; syncChildren?: string[]
  stateAgesReadHere?: number; turns?: { created?: number; syncAsk?: number; pidFile?: number; hooks?: number; triggers?: number; ownerOnly?: number }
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
  /** A child deps.spawn hands back: the test tells its start, its output and its end. */
  interface Shell extends EventEmitter { stdout: EventEmitter; stderr: EventEmitter | null; killed: string[]; kill(signal?: string): boolean }
  function shellChild(opts: Record<string, unknown>): Shell {
    const stdio = opts.stdio as string[]
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: stdio[2] === 'pipe' ? new EventEmitter() : null, killed: [] as string[] }) as Shell
    child.kill = (signal = 'SIGTERM') => { child.killed.push(signal); return true }
    return child
  }

  /** A host whose shells answer `answer` to the synchronous ask and to the one that frees the thread, each counted. */
  function host(env: Record<string, string | undefined>, answer: (file: string, args: string[]) => string | Error) {
    const sync: Call[] = []
    const off: Call[] = []
    const { deps } = fakeHost(FILES, () => ({ code: 0 }), env)
    deps.execFileSync = (file, args, opts) => {
      sync.push({ file, args, opts })
      const r = answer(file, args)
      if (r instanceof Error) throw r
      return r
    }
    deps.spawn = (file, args, opts) => {
      off.push({ file, args, opts })
      const child = shellChild(opts)
      const r = answer(file, args)
      queueMicrotask(() => {
        child.emit('spawn')
        if (!(r instanceof Error)) child.stdout.emit('data', Buffer.from(r))
        child.emit('close', r instanceof Error ? 1 : 0, null)
      })
      return child
    }
    return { rt: createHostRuntime(deps), sync, off }
  }

  const login = () => 'motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n'
  const RC_PATH = '\n__WALNUT_LOGIN_PATH__=/from/rc/bin:/usr/local/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n'
  const cases: Array<[string, Record<string, string | undefined>, (file: string, args: string[]) => string | Error]> = [
    ['the login shell answers', { HOME, USER: 'dev', SHELL: '/bin/zsh', PATH: '/opt/node18/bin:/usr/bin', NODE_OPTIONS: '--inspect' }, login],
    ['no $SHELL: the rc file is sourced', { HOME, PATH: '/usr/bin' }, () => RC_PATH],
    ['the login shell gives no PATH: the rc file is sourced', { HOME, SHELL: '/bin/zsh', PATH: '/usr/bin' }, (_f, args) => (args[0] === '-lc' ? 'no mark here\n' : RC_PATH)],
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
    // The same shells, asked the same way, in the same order: file, arguments and env.
    const asked = (calls: Call[]) => calls.map((c) => ({ file: c.file, args: c.args, env: c.opts.env }))
    expect(asked(inServer.off)).toEqual(asked(own.sync))
    // The login shell's stdin and stderr are read by nobody, as under the synchronous ask (stdio
    // ignore, pipe, ignore); an rc shell's stderr is read both ways, and its stdin is at its end.
    expect(own.sync.map((c) => c.opts.stdio)).toEqual(own.sync.map((c) => (c.args[0] === '-lc' ? ['ignore', 'pipe', 'ignore'] : undefined)))
    expect(inServer.off.map((c) => c.opts.stdio)).toEqual(inServer.off.map((c) => (c.args[0] === '-lc' ? ['ignore', 'pipe', 'ignore'] : ['ignore', 'pipe', 'pipe'])))
    // Its time limit is this ask's own, counted from the child's start (the cases below): the starter is given none.
    expect(inServer.off.map((c) => c.opts.timeout)).toEqual(inServer.off.map(() => undefined))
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
    fs.writeFileSync(shell, ['#!/bin/sh', 'head -c 3145728 /dev/zero >&2', 'cat >/dev/null', 'printf "\\n__WALNUT_LOGIN_PATH__=%s__WALNUT_LOGIN_PATH_END__\\n" "/from-login-shell/bin:/usr/bin:/bin"', ''].join('\n'), { mode: 0o755 })
    const rt = createHostRuntime({
      fs, env: { HOME: dir, SHELL: shell, PATH: '/usr/bin:/bin' }, platform: process.platform, arch: process.arch,
      spawn: spawn as unknown as HostRuntimeDeps['spawn'], execFileSync: execFileSync as unknown as HostRuntimeDeps['execFileSync'],
    })
    const own = rt.computeDaemonPath()
    expect(own.source).toBe('login-shell')
    expect(own.path.split(':')[0]).toBe('/from-login-shell/bin')
    expect(await rt.computeDaemonPathAsync()).toEqual(own)
  }, 60_000)

  /**
   * A host whose shells the test drives by hand, under fake timers: `children` are the ones started
   * with the thread free, in order, and the synchronous ask (counted) answers the login PATH.
   * Its execFile answers as a spawn pool answers a call whose time limit went by before its turn:
   * the login shell killed with nothing printed, an rc shell its PATH. The ask this one replaced
   * went through execFile and took that for a login shell with no PATH (the rc file's instead).
   */
  function driven(env: Record<string, string | undefined>) {
    vi.useFakeTimers()
    const { deps } = fakeHost(FILES, () => ({ code: 0 }), env)
    const children: Array<Shell & { file: string; args: string[] }> = []
    let sync = 0
    deps.execFileSync = () => { sync++; return login() }
    deps.spawn = (file, args, opts) => {
      const child = Object.assign(shellChild(opts), { file, args })
      children.push(child)
      return child
    }
    deps.execFile = ((_file, args, _opts, cb) => {
      queueMicrotask(() => (args.includes('-lc')
        ? cb(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM', code: null }), '', '')
        : cb(null, RC_PATH, '')))
      return { stdin: { end: () => {} } }
    }) as HostRuntimeDeps['execFile']
    const rt = createHostRuntime(deps)
    let answer: unknown = 'waiting'
    void rt.computeDaemonPathAsync().then((a) => { answer = a })
    return { children, sync: () => sync, answer: () => answer }
  }
  const LOGIN_ENV = { HOME, SHELL: '/bin/zsh', PATH: '/usr/bin' }

  it('a login shell the pool never starts is not answered: no PATH of an rc file, none of the defaults, and the caller asks the synchronous way', async () => {
    // The pool's thread is busy with other starts (one at a time, 100 to 400 ms each on a loaded
    // Mac): the shell's 5 s go by before its turn. The synchronous ask would have got the login PATH.
    const h = driven(LOGIN_ENV)
    await vi.advanceTimersByTimeAsync(5_100)
    expect(h.answer(), 'the PATH this ask gave for a shell that never ran').toBeNull()
    // Nothing more is asked: no rc shell, and no synchronous child of its own.
    expect(h.children.map((c) => c.args[0])).toEqual(['-lc'])
    expect(h.children[0]!.killed).toEqual(['SIGKILL'])
    expect(h.sync()).toBe(0)
  })

  it.each([
    ['the pool cannot start it (an error before its start)', (c: Shell) => { c.emit('error', new Error('spawn pool closed')) }],
  ])('a login shell %s is not answered either', async (_name, fail) => {
    const h = driven(LOGIN_ENV)
    fail(h.children[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.answer()).toBeNull()
    expect(h.children).toHaveLength(1)
  })

  it('the shell\'s 5 s count from its start, not from the call: one that waited its turn 3 s still has 5 s to answer', async () => {
    const h = driven(LOGIN_ENV)
    await vi.advanceTimersByTimeAsync(3_000)
    h.children[0]!.emit('spawn')
    // 7 s after the call, 4 s after its start.
    await vi.advanceTimersByTimeAsync(4_000)
    expect(h.answer()).toBe('waiting')
    h.children[0]!.stdout.emit('data', Buffer.from(login()))
    h.children[0]!.emit('close', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.answer()).toMatchObject({ source: 'login-shell' })
    expect((h.answer() as { path: string }).path.split(':')[0]).toBe('/u/nvm22/bin')
    expect(h.children[0]!.killed).toEqual([])
  })

  it('a login shell whose output stays held open answers with what it printed, at its 5 s: asked once, with no synchronous child', async () => {
    // A process its start files left behind holds its output open: the shell printed its PATH and
    // ended, and the output's end never comes. The synchronous ask returns that PATH at its time limit.
    const h = driven(LOGIN_ENV)
    h.children[0]!.emit('spawn')
    h.children[0]!.stdout.emit('data', Buffer.from('motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22'))
    h.children[0]!.stdout.emit('data', Buffer.from('/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n'))
    await vi.advanceTimersByTimeAsync(4_900)
    expect(h.answer(), 'still inside the shell\'s own time limit').toBe('waiting')
    await vi.advanceTimersByTimeAsync(200)
    expect(h.answer()).toMatchObject({ source: 'login-shell' })
    expect((h.answer() as { path: string }).path.split(':')[0]).toBe('/u/nvm22/bin')
    expect(h.children).toHaveLength(1)
    expect(h.children[0]!.killed).toEqual(['SIGKILL'])
    expect(h.sync()).toBe(0)
  })

  it.each([
    ['at its 5 s, between two chunks of its marked line', async (shell: Shell) => {
      shell.stdout.emit('data', Buffer.from('motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22'))
      await vi.advanceTimersByTimeAsync(5_100)
    }],
    ['at the 1 MB limit, inside its marked line', async (shell: Shell) => {
      // 30 bytes of the line fit under the limit: its newline, the mark and `/u/nvm2`.
      shell.stdout.emit('data', Buffer.concat([Buffer.alloc(1024 * 1024 - 30, 0x61), Buffer.from('\n__WALNUT_LOGIN_PATH__=/u/nvm22/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n')]))
      await vi.advanceTimersByTimeAsync(0)
    }],
  ])('a login shell cut short %s gave no PATH: the front of its real one is not taken for it, and the rc file is sourced', async (_name, cut) => {
    const h = driven(LOGIN_ENV)
    h.children[0]!.emit('spawn')
    await cut(h.children[0]!)
    expect(h.children[0]!.killed).toEqual(['SIGKILL'])
    expect(h.children.map((c) => c.args[0]), 'the login shell, then the first rc shell').toEqual(['-lc', '-c'])
    h.children[1]!.emit('spawn')
    h.children[1]!.stdout.emit('data', Buffer.from(RC_PATH))
    h.children[1]!.emit('close', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.answer()).toMatchObject({ source: 'rc' })
    expect((h.answer() as { path: string }).path.split(':')[0]).toBe('/from/rc/bin')
  })

  it('the synchronous ask reads a shell that was cut short the same way: a marked line without its end is no PATH', () => {
    const endedWith = (stdout: string) => Object.assign(new Error('spawnSync /bin/zsh ETIMEDOUT'), { stdout })
    const cut = host(LOGIN_ENV, (_file, args) => (args[0] === '-lc' ? endedWith('motd banner\n\n__WALNUT_LOGIN_PATH__=/u/nvm22') : RC_PATH)).rt.computeDaemonPath()
    expect(cut.source).toBe('rc')
    expect(cut.path.split(':')[0]).toBe('/from/rc/bin')
    // One that printed its whole line before it was ended is answered with it, as it always was.
    const whole = host(LOGIN_ENV, (_file, args) => (args[0] === '-lc' ? endedWith(login()) : RC_PATH)).rt.computeDaemonPath()
    expect(whole.source).toBe('login-shell')
    expect(whole.path.split(':')[0]).toBe('/u/nvm22/bin')
  })

  it('a login shell that prints nothing in its 5 s is ended and the rc file is sourced, as the synchronous ask does; an rc shell held open fails and the next is asked', async () => {
    const h = driven(LOGIN_ENV)
    h.children[0]!.emit('spawn')
    await vi.advanceTimersByTimeAsync(5_100)
    expect(h.children[0]!.killed).toEqual(['SIGKILL'])
    expect(h.children.map((c) => `${c.file} ${c.args[0]}`)).toEqual(['/bin/zsh -lc', '/bin/zsh -c'])
    // The first rc shell prints a PATH and never ends: a failed call, whatever it printed.
    h.children[1]!.emit('spawn')
    h.children[1]!.stdout.emit('data', Buffer.from(RC_PATH))
    await vi.advanceTimersByTimeAsync(5_100)
    expect(h.children.map((c) => `${c.file} ${c.args[0]}`)).toEqual(['/bin/zsh -lc', '/bin/zsh -c', '/bin/bash -c'])
    h.children[2]!.emit('spawn')
    h.children[2]!.stdout.emit('data', Buffer.from('\n__WALNUT_LOGIN_PATH__=/second/rc/bin:/usr/local/bin:/usr/bin:/bin__WALNUT_LOGIN_PATH_END__\n'))
    h.children[2]!.emit('close', 0, null)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.answer()).toMatchObject({ source: 'rc' })
    expect((h.answer() as { path: string }).path.split(':')[0]).toBe('/second/rc/bin')
    expect(h.sync()).toBe(0)
  })

  it('an rc shell the pool never starts is not answered either', async () => {
    const h = driven({ HOME, PATH: '/usr/bin' })
    await vi.advanceTimersByTimeAsync(5_100)
    expect(h.answer()).toBeNull()
    expect(h.children).toHaveLength(1)
  })

  it('a shell that prints more than 1 MB is ended there and counts as failed', async () => {
    const h = driven(LOGIN_ENV)
    h.children[0]!.emit('spawn')
    h.children[0]!.stdout.emit('data', Buffer.alloc(1024 * 1024 + 1, 0x61))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.children[0]!.killed).toEqual(['SIGKILL'])
    // No PATH in what it printed: the rc file is sourced next.
    expect(h.children.map((c) => c.args[0])).toEqual(['-lc', '-c'])
  })

  it('the server asks before it loads the runtime\'s module, under the umask of the runtime\'s children', () => {
    const start = IN_PROCESS.slice(IN_PROCESS.indexOf('export function startInProcessDaemon('))
    expect(start.indexOf('const bootPath = askBootPath(opts.env)')).toBeGreaterThan(-1)
    expect(start.indexOf('const bootPath = askBootPath(opts.env)')).toBeLessThan(start.indexOf('await loadRuntimeModule()'))
    expect(IN_PROCESS).toContain('[\'-c\', \'umask 077 && exec "$0" "$@"\', file, ...args]')
    // The check on a Mac's real login shell (tests/e2e/browser/login-shell-path-mac.spec.ts) asks behind the same shell.
    const onAMac = fs.readFileSync(path.join(REPO, 'tests/e2e/browser/login-shell-path-compare.ts'), 'utf8')
    expect(onAMac).toContain('const UMASK_WRAPPER = \'umask 077 && exec "$0" "$@"\'')
    expect(onAMac).toContain('[\'-c\', UMASK_WRAPPER, file, ...args]')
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

  it('inside a server whose own ask gave nothing, the runtime asks its login shell itself, in a later turn than its creation, and runs with that PATH', async () => {
    const seen = await startSeen('server-no-path')
    expect(seen.error).toBeUndefined()
    expect(seen.started).toBe('started')
    // Asked the old way: one synchronous child, this loop held while it ran.
    expect(seen.syncChildren).toEqual(['sh -lc'])
    expect(seen.loginShell).toBe('blocked')
    expect(seen.runtimePath!.split(':')).toContain('/from-login-shell/bin')
    // What the module built before the ask and the ask itself are two turns of the server's loop,
    // though the answer (none) was there before the runtime was created.
    expect(seen.turns!.syncAsk!, 'the turn of the synchronous ask against the turn the runtime\'s creation was called in').toBeGreaterThan(seen.turns!.created!)
    expect(seen.stop).toBe(0)
  }, 120_000)

  it('a process manager of its own asks it at once, as always; both run with the same PATH and ask under the same umask', async () => {
    const [own, inServer] = await Promise.all([startSeen('program'), startSeen('server')])
    expect(own.error).toBeUndefined()
    expect(own.started).toBe('started')
    // Nothing of that process runs meanwhile: it serves nothing yet.
    expect(own.loginShell).toBe('blocked')
    expect(own.syncChildren).toEqual(['sh -lc'])
    expect(own.turns!.syncAsk, 'asked in the turn its creation was called in').toBe(own.turns!.created)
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
    // The runtime's own expression for what its supervisor is built with, run with a server's
    // writer and with none (a program).
    const text = `return ${extractNamed(STANDALONE, 'pluginJobs')};`
    const built = (offLoopFiles: unknown): { writeBeat?: (file: string, text: string) => void } => {
      const stand = offPath(missingNames(text, []))
      const deps = compileExtracted<{ writeBeat?: (file: string, text: string) => void }>(text, {
        ...stand.env,
        // What the expression reads while it is built; the rest it reads only inside the functions it hands over.
        fs, path, offLoopFiles, walnutScope: { keyOf: () => '' }, daemonEnv: {}, KEEPS_SESSIONS: false,
        createPluginJobDoor: () => ({}), createPluginJobSupervisor: (given: unknown) => given,
      })
      expect(stand.reached, 'names reached that this run stands in for').toEqual([])
      return deps
    }
    const handed: Array<[string, { text?: string; mkdir?: boolean }]> = []
    const inServer = built({ write: (file: string, what: { text?: string; mkdir?: boolean }) => { handed.push([file, what]); return Promise.resolve(true) } })
    expect(typeof inServer.writeBeat, 'the supervisor of a runtime inside a server is given a writeBeat').toBe('function')
    inServer.writeBeat!('/runs/r1/supervised', 'beat 1')
    expect(handed.map(([file, what]) => [file, what.text, what.mkdir])).toEqual([['/runs/r1/supervised', 'beat 1', true]])
    // A program's supervisor is given none: it writes the file at once (the case above).
    expect(built(null).writeBeat).toBeUndefined()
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

  it.each([
    ['inside a server, stale files in four batches', true, true, 1 + Math.ceil(30 / DIR_PASS_CONCURRENCY)],
    ['inside a server, no stale file', true, false, 1],
    ['a process manager of its own, stale files', false, true, 1],
  ])('what triggers hold is read once for a batch of ages, never once for each stale file (%s)', async (_name, offThread, stale, reads) => {
    const stateDir = path.join(dir, 'trigger-state')
    fs.mkdirSync(stateDir, { recursive: true })
    const now = Date.now()
    const old = new Date(now - TTL - 86_400_000)
    for (let i = 0; i < 30; i++) {
      fs.writeFileSync(path.join(stateDir, `file-${i}.json`), '{}')
      if (stale) fs.utimesSync(path.join(stateDir, `file-${i}.json`), old, old)
    }
    const { s } = store(offThread)
    hold(s, 'held')
    // Each look at what triggers hold lists the armed ones once.
    const looks = vi.spyOn(s.armedTriggers, 'values')
    await s.pruneTriggerStateFiles(now)
    expect(looks).toHaveBeenCalledTimes(reads)
    await removed(s)
    expect(fs.readdirSync(stateDir)).toHaveLength(stale ? 0 : 30)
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

  it('a pass whose start ended in an error is ended by the stop that follows: it reads no age and removes nothing', async () => {
    const { stateDir, now } = seed()
    // The start threw after it asked for the pass: what the pass waits for settles all the same.
    const failed = Promise.reject(new Error('the start threw'))
    failed.catch(() => {})
    const { s, logged } = store(true, failed)
    const stat = vi.spyOn(fs.promises, 'stat')
    const pass = s.pruneTriggerStateFiles(now)
    // The process the runtime runs inside stops it as soon as it sees the start's error.
    await failed.catch(() => {})
    void s.stopTriggerStatePrune()
    await pass
    await removed(s)
    expect(stat.mock.calls.filter(([p]) => path.dirname(String(p)) === stateDir), 'ages asked for').toEqual([])
    expect(left(stateDir)).toEqual(['crashed-write.json.123.tmp', 'held.json', 'notes.txt', 'stale-0.json', 'stale-1.json', 'stale-2.json'])
    expect(logged).toEqual([])
  })

  it.each([
    ['a start that threw part way', false],
    ['a runtime that started', true],
  ])('the runtime\'s stop ends the pass first, before it waits for anything or gives the dir\'s lock back (%s)', async (_name, started) => {
    const order: string[] = []
    const text = `${extractNamed(STANDALONE, 'stopRuntime')}\nreturn stopRuntime;`
    const stand = offPath(missingNames(text, []))
    const stopRuntime = compileExtracted<() => Promise<number>>(text, {
      ...stand.env,
      // A start still on its way when the stop is called: the stop waits for it to end.
      starting: (async () => { await Promise.resolve(); order.push('start-ended'); if (!started) throw new Error('the start threw') })(),
      stopStarted: started ? async () => { order.push('stopped-as-started'); return 0 } : undefined,
      // A runtime that ran says why it stops, before its stop (daemon-stop-why.test.ts); one that never started has nothing to say.
      stopWhy: null, STOP_WHY, sayWhyItStops: (why: string) => { order.push(`said:${why}`) },
      listeningServer: { stop: () => { order.push('listener-closed') } },
      netSupervisor: { stop: async () => {} },
      daemonInstanceLock: { release: async () => { order.push('lock-released') } },
      oneShot: { disposeAll: () => {} }, hostMcp: { closeAll: () => {} }, usageBudget: { close: () => {} }, budgetControl: { close: () => {} },
      stopTriggerStatePrune: () => { order.push('prune-stopped'); return Promise.resolve() },
      releaseWhatAnExitWould: () => { order.push('rest-released') },
    })
    expect(await stopRuntime()).toBe(0)
    expect(stand.reached).toEqual([])
    expect(order).toEqual(started
      ? ['prune-stopped', 'start-ended', `said:${STOP_WHY.unnamed}`, 'stopped-as-started', 'rest-released']
      : ['prune-stopped', 'start-ended', 'listener-closed', 'lock-released', 'rest-released'])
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
    const { pidFile, hooks, triggers, ownerOnly } = seen.turns!
    expect([typeof pidFile, typeof hooks, typeof triggers, typeof ownerOnly]).toEqual(['number', 'number', 'number', 'number'])
    expect(hooks!, 'the hooks are read in a later turn than the start\'s last step before them (its read of the dir\'s pid file)').toBeGreaterThan(pidFile!)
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
    const { pidFile, hooks, triggers, ownerOnly } = seen.turns!
    expect([pidFile, triggers, ownerOnly]).toEqual([hooks, hooks, hooks])
    expect(seen.stop).toBe(0)
    expect(seen.stateFiles).toEqual({ young: 300, stale: 0 })
  }, 120_000)
})
