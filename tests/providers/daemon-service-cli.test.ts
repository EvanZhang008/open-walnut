import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { run } = vi.hoisted(() => ({ run: vi.fn() }))
// Only the service commands are stubbed: the account lookup (src/lib/account.ts) runs its real
// spawnSync (`id -P` on macOS under bun), so the isolated-home guard compares against the real entry.
vi.mock('node:child_process', async (importOriginal) => ({ ...await importOriginal<typeof import('node:child_process')>(), execFile: run }))

import { spawn } from 'node:child_process'
import { nextServiceMode, type ServiceMode } from '../../src/binary/service-mode.js'
import { daemonReady, daemonStays, forgetRestartMark, parseDaemonServiceArgs, updateHandsOver, runDaemonServiceArgs, runDaemonServiceCli, runDaemonServiceCommand } from '../../src/providers/daemon-service-cli.js'
import { RESTART_MARK_NAME } from '../../src/providers/daemon-restart-mark.js'
import { MAX_SELF_RESTARTS_IN_STAY, SELF_RESTART_NOTE, selfRestartNoteText } from '../../src/providers/daemon-self-restart.js'
import { EventEmitter } from 'node:events'

describe('daemon service CLI mutation boundary', () => {
  it.each(['install', 'update', 'uninstall', 'restart'])('requires explicit confirmation for %s', async (action) => {
    await expect(runDaemonServiceCli(action, {})).rejects.toThrow('--yes')
    expect(run).not.toHaveBeenCalled()
  })

  it('rejects unknown operations and malformed options before any command', async () => {
    await expect(runDaemonServiceArgs(['unknown', '--yes'])).rejects.toThrow('Expected `walnut daemon`')
    await expect(runDaemonServiceArgs(['install', '--scope'])).rejects.toThrow('--scope requires')
    await expect(runDaemonServiceArgs(['install', '--executable'])).rejects.toThrow('--executable requires')
    await expect(runDaemonServiceArgs(['install', '--administrator'])).rejects.toThrow('Unknown `walnut daemon` option')
    await expect(runDaemonServiceArgs(['install', '--sudo', '--yes'])).rejects.toThrow('--sudo requires')
    await expect(runDaemonServiceCli('install', { yes: true, scope: 'global' as never })).rejects.toThrow('Scope must')
    // Review round 1, low 2: a set with the system scope is refused before the sudo preflight runs anything.
    if (process.platform === 'linux') await expect(runDaemonServiceCli('install', { yes: true, scope: 'system', sudo: true, walnut: '0123456789abcdef0123456789abcdef' })).rejects.toThrow('never system')
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses host mutation from a test process even with confirmation', async () => {
    await expect(runDaemonServiceCli('install', { yes: true })).rejects.toThrow('not a test or isolated home')
    expect(run).not.toHaveBeenCalled()
  })
})

// From the update line's words to whether that update hands over, through the mode file it writes. A leader that
// restarted seconds before does not know the host's mode yet and sends no `--serve`, only `--handover` (2026-12-28: two of five
// updates of one host cut its commands off, each begun before the leader had heard from the host).
describe('an update hands over by the mode the host keeps', () => {
  const HOME = '/leader/walnut-home'
  const kept: ServiceMode = { v: 1, home: HOME, exe: '/old', handover: true }
  const goes = (words: string[], before: ServiceMode | null) => {
    const { options } = parseDaemonServiceArgs(['update', '--yes', '--launcher', ...words])
    return updateHandsOver(options, nextServiceMode(before, options.serve, '/new').mode)
  }

  it('a line that names no mode hands over when it asks and the mode carried over can', () => {
    expect(goes(['--handover'], kept)).toBe(true)
    expect(goes(['--handover'], { v: 1, home: HOME, exe: '/old' })).toBe(false)
    expect(goes(['--handover'], null)).toBe(false)
    // The experiment switched off since: no word, though the mode still carries it.
    expect(goes([], kept)).toBe(false)
  })

  it('a line that names the mode decides it, on and off', () => {
    expect(goes(['--serve', HOME, '--handover'], kept)).toBe(true)
    expect(goes(['--serve', HOME, '--handover'], null)).toBe(true)
    expect(goes(['--serve', HOME], kept)).toBe(false)
    expect(goes(['--no-serve', HOME, '--handover'], kept)).toBe(false)
  })

  it('a service that leads never does', () => {
    expect(goes(['--handover'], { ...kept, role: 'leader' } as ServiceMode)).toBe(false)
  })
})

describe('daemon service command lifetime', () => {
  afterEach(() => run.mockReset())

  it.each([
    ['/fixture/daemon', ['walnut', 'daemon', 'update', '--yes'], 600000],
    ['systemctl', ['--user', 'restart', 'open-walnut-daemon.service'], 75000],
    ['launchctl', ['bootout', 'gui/501/dev.openwalnut.session-daemon'], 75000],
    ['sudo', ['-n', '--', '/usr/bin/systemctl', 'restart', 'open-walnut-daemon.service'], 75000],
    ['sudo', ['-n', '--', '/usr/bin/python3', '-I', '-c', 'fixture'], 15000],
  ] as const)('gives %s enough time for the configured service exit grace', async (program, args, timeout) => {
    const child = new EventEmitter()
    let finish!: (error: null, stdout: string, stderr: string) => void
    run.mockImplementation((_program, _args, options, callback) => {
      expect(options.timeout).toBe(timeout)
      finish = callback
      return child
    })
    const result = runDaemonServiceCommand(program, [...args])
    finish(null, '', '')
    child.emit('close', 0)
    expect((await result).code).toBe(0)
  })

  it('warns when a child has not closed without releasing the installation lock', async () => {
    vi.useFakeTimers()
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const child = new EventEmitter()
    let finish!: (error: Error, stdout: string, errorOutput: string) => void
    run.mockImplementation((_program, _args, _options, callback) => { finish = callback; return child })
    try {
      let closed = false
      const result = runDaemonServiceCommand('fixture', []).then(() => { closed = true })
      finish(Object.assign(new Error('kill EPERM'), { code: 'EPERM' }), '', '')
      await vi.advanceTimersByTimeAsync(16_000)
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('installation lock'))
      expect(closed).toBe(false)
      child.emit('close', 1)
      await result
      expect(closed).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers(); stderr.mockRestore() }
  })

  it.each([false, true])('keeps the transaction open until close, including an early termination error (%s)', async (fails) => {
    const child = Object.assign(new EventEmitter(), { stdin: { on: vi.fn(), end: vi.fn() } })
    let finish!: (error: Error | null, stdout: string, stderr: string) => void
    run.mockImplementation((_program, _args, _options, callback) => { finish = callback; return child })
    let returned = false
    const result = runDaemonServiceCommand('fixture', [], 'payload').then((value) => { returned = true; return value })
    const error = fails ? Object.assign(new Error('kill EPERM'), { code: 'EPERM' }) : null
    finish(error, fails ? '' : 'done', '')
    await Promise.resolve()
    expect(returned).toBe(false)
    expect(child.stdin.end).toHaveBeenCalledWith('payload')
    child.emit('close', fails ? 1 : 0)
    expect(await result).toEqual({ code: fails ? 1 : 0, stdout: fails ? '' : 'done', stderr: fails ? 'kill EPERM' : '' })
  })
})

describe('daemon service readiness over loopback', () => {
  let root: string | undefined
  let server: WebSocketServer | undefined
  let responseErrors: unknown[] = []

  afterEach(async () => {
    if (server) {
      for (const socket of server.clients) socket.terminate()
      await new Promise<void>((resolve) => server!.close(() => resolve()))
      server = undefined
    }
    if (root) { await fs.rm(root, { recursive: true, force: true }); root = undefined }
    expect(responseErrors).toEqual([])
    responseErrors = []
  })

  async function setup(reply: (attempt: number) => unknown | Promise<unknown>) {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-service-ready-test-'))
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const port = (server.address() as { port: number }).port
    await Promise.all([
      fs.writeFile(path.join(root, 'daemon.port'), String(port)),
      fs.writeFile(path.join(root, 'daemon.instance'), 'new-instance'),
      fs.writeFile(path.join(root, 'daemon.service'), 'new-instance'),
    ])
    let attempts = 0
    server.on('connection', (socket) => socket.on('message', (raw) => {
      void (async () => {
        expect(JSON.parse(String(raw))).toEqual({ id: 1, cmd: 'hello' })
        const value = await reply(++attempts)
        socket.send(typeof value === 'string' ? value : JSON.stringify(value))
      })().catch((error) => { responseErrors.push(error); socket.terminate() })
    }))
    return root
  }

  const good = () => ({ id: 1, ok: true, instanceId: 'new-instance', cronSupervision: { managed: true }, capabilities: ['cron-supervision-v1'], serviceExecutable: process.execPath })

  it('requires a managed hello from the expected executable and instance', async () => {
    const runtime = await setup(good)
    expect(await daemonReady(runtime, process.execPath, 500)).toBe(true)
  })

  it.each([
    () => ({ ...good(), ok: false }),
    () => ({ ...good(), instanceId: 'old-instance' }),
    () => ({ ...good(), cronSupervision: { managed: false } }),
    () => ({ ...good(), capabilities: [] }),
    () => ({ ...good(), serviceExecutable: '/missing/executable' }),
    () => 'not json',
  ])('rejects stale, incomplete, or malformed hello responses', async (reply) => {
    const runtime = await setup(reply)
    expect(await daemonReady(runtime, process.execPath, 80)).toBe(false)
  })

  it('does not report restart success while the previous instance still answers', async () => {
    const runtime = await setup(good)
    expect(await daemonReady(runtime, process.execPath, 80, 'new-instance')).toBe(false)
    expect(await daemonReady(runtime, process.execPath, 500, 'older-instance')).toBe(true)
  })

  it('does not accept a marker replaced during hello', async () => {
    const runtime = await setup(async () => {
      await fs.writeFile(path.join(root!, 'daemon.instance'), 'replacement')
      return good()
    })
    expect(await daemonReady(runtime, process.execPath, 80)).toBe(false)
  })

  it('retries a stale response until the new process is ready', async () => {
    const runtime = await setup((attempt) => attempt === 1 ? { ...good(), instanceId: 'old-instance' } : good())
    expect(await daemonReady(runtime, process.execPath, 1500)).toBe(true)
  })

  // 2026-11-04 review: one hello counted, so a daemon that answered and exited read as updated.
  it('a daemon that answered stays only when its process lives and the same instance still answers', async () => {
    const runtime = await setup(good)
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(process.pid))
    expect(await daemonStays(runtime, 1200)).toBeNull()
    // It listened, answered, and exited.
    const short = spawn('sleep', ['0.3'], { stdio: 'ignore' })
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(short.pid))
    await new Promise((resolve) => short.once('exit', resolve))
    expect(await daemonStays(runtime, 1200)).toMatch(/did not stay serving for 1 s \(its process exited\)/)
    // A service manager started another instance in its place.
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(process.pid))
    const swapped = daemonStays(runtime, 1500)
    await fs.writeFile(path.join(runtime, 'daemon.instance'), 'restarted-instance')
    expect(await swapped).toMatch(/another instance took the runtime dir/)
  })

  // 2026-11-30: the service restarted itself 23 s into an update's probation (the leader changed its
  // follower spec); read as another instance, the update rolled the host back to a daemon with no
  // session side. A restart on purpose leaves its note (daemon-self-restart.ts): its successor is watched.
  it('an instance that restarted itself on purpose is followed to its successor; one without the note still fails', async () => {
    let answering = 'new-instance'
    const runtime = await setup(() => ({ ...good(), instanceId: answering }))
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(process.pid))
    // Each swap comes once the check holds the instance before it (its `watching` word).
    const watched: string[] = []
    const holds = (instance: string) => vi.waitFor(() => expect(watched).toContain(instance), { timeout: 5_000 })
    const followed = daemonStays(runtime, 1500, (i) => watched.push(i))
    await holds('new-instance')
    await fs.writeFile(path.join(runtime, SELF_RESTART_NOTE), selfRestartNoteText('new-instance', Date.now()))
    await fs.writeFile(path.join(runtime, 'daemon.instance'), 'successor')
    answering = 'successor'
    expect(await followed).toBeNull()
    // The successor's note names the instance that left, never itself: a swap after it is another instance.
    watched.length = 0
    const swapped = daemonStays(runtime, 1500, (i) => watched.push(i))
    await holds('successor')
    await fs.writeFile(path.join(runtime, 'daemon.instance'), 'third')
    expect(await swapped).toMatch(/another instance took the runtime dir/)
  })

  it('an instance that keeps restarting itself fails its stay', async () => {
    const runtime = await setup(good)
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(process.pid))
    const watched: string[] = []
    const looping = daemonStays(runtime, 1200, (i) => watched.push(i))
    // Each once the check holds the one before (its window starts over then).
    for (const [left, next] of [['new-instance', 's1'], ['s1', 's2'], ['s2', 's3']]) {
      await vi.waitFor(() => expect(watched).toContain(left), { timeout: 5_000 })
      await fs.writeFile(path.join(runtime, SELF_RESTART_NOTE), selfRestartNoteText(left, Date.now()))
      await fs.writeFile(path.join(runtime, 'daemon.instance'), next)
    }
    expect(await looping).toMatch(new RegExp(`restarted itself ${MAX_SELF_RESTARTS_IN_STAY + 1} times`))
  })

  it('a daemon that no longer answers at the end of the window did not stay', async () => {
    const runtime = await setup(() => ({ ...good(), instanceId: 'other' }))
    await fs.writeFile(path.join(runtime, 'daemon.pid'), String(process.pid))
    expect(await daemonStays(runtime, 300)).toMatch(/it no longer answered/)
  })
})

describe('uninstall forgets the restart mark', () => {
  // 2026-11-04: an uninstall left <daemon dir>/restarting, so every walnut call on that host
  // waited 45 s for a daemon that was not coming.
  it('removes the mark, and is quiet with none', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wn-forget-mark-'))
    try {
      await fs.writeFile(path.join(dir, RESTART_MARK_NAME), String(Math.floor(Date.now() / 1000)))
      await forgetRestartMark(dir)
      await expect(fs.stat(path.join(dir, RESTART_MARK_NAME))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(forgetRestartMark(dir)).resolves.toBeUndefined()
      await expect(forgetRestartMark(path.join(dir, 'no-such-dir'))).resolves.toBeUndefined()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('a symlink in its place goes, never what it points at', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wn-forget-mark-'))
    try {
      const target = path.join(dir, 'keep.txt')
      await fs.writeFile(target, 'keep')
      await fs.symlink(target, path.join(dir, RESTART_MARK_NAME))
      await forgetRestartMark(dir)
      await expect(fs.lstat(path.join(dir, RESTART_MARK_NAME))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readFile(target, 'utf8')).toBe('keep')
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })

  it('the uninstall path calls it once no daemon is left running', async () => {
    const src = await fs.readFile(path.join(__dirname, '../../src/providers/daemon-service-cli.ts'), 'utf8')
    const branch = src.slice(src.indexOf("action === 'uninstall' && !(await runtimeDaemonAlive(runtimeDir))"))
    expect(branch.slice(0, 300)).toContain('await forgetRestartMark(runtimeDir)')
  })
})
