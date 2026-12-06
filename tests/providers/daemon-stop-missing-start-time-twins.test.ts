/**
 * A session whose spawn never recorded its process's start time can still be
 * stopped, once its live process proves it runs that session.
 *
 * 2026-10-28: the Mac was so loaded that the `ps` reading a new CLI's start time
 * at spawn timed out, so the daemon recorded `startTime: null`. Every daemon
 * restart adopted the entry again as it was, and every `stop` of the process was
 * refused with "process identity is unknown; refusing to signal", which the
 * server's idle reaper asked again every 30 s: about 115 refusals an hour, for
 * over a day, and the 20-hour-idle CLI kept running.
 *
 * Fix: before refusing, the stop reads the process's command line; when it is a
 * print-mode CLI resuming or starting this sid with the args the daemon spawned
 * it with (argvNamesSession), the start time
 * read with it becomes the session's identity (persisted), and the usual check
 * compares a second reading against it.
 *
 * The daemon runs from its own text: stopSessionProcess and
 * recordMissingStartTime are sliced out of daemon-standalone.ts and evaluated
 * with every free identifier injected.
 * process.kill is spied (signal 0 answers "alive", any other signal fails the
 * test), and the process-group kill is a stub that records.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import nodeFs from 'node:fs'
import nodeCrypto from 'node:crypto'
import nodePath from 'node:path'
import os from 'node:os'
import ts from 'typescript'
import { argvNamesSession } from '../../src/providers/daemon-core.js'
import { createCliArgvFiles } from '../../src/providers/cli-argv-files-core.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const REPO_ROOT = nodePath.resolve(__dirname, '../..')
const SID = '43b00853-0000-4000-8000-00000000abcd'
/** Above any real pid limit: nothing can ever answer to it. */
const PID = 2 ** 22 + 17
const START = 'Tue Oct 27 20:50:35 2026'
const SPAWN_ARGS = ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--resume', SID, '--settings', '{"env":{"A":"1"}}']
/** What ps prints for that spawn: the program resolved to a path, the rest as spawned. */
const CLI_ARGV = ['/usr/local/bin/claude', ...SPAWN_ARGS.slice(1)].join(' ')
/** The daemon's argv files (names only are read here; nothing is written). */
const ARGV_FILES = createCliArgvFiles({ fs: nodeFs, path: nodePath, crypto: nodeCrypto, dir: '/nonexistent/walnut-argv' } as never)
/** What ps prints for a CLI spawned since argv files: --settings is a file path. */
const CLI_ARGV_FILES = ['/usr/local/bin/claude', ...SPAWN_ARGS.slice(1, -2), '--settings',
  `/home/u/.cache/open-walnut/streams/argv/${ARGV_FILES.namesIn(SPAWN_ARGS)[0]}`].join(' ')

interface Reply { id: number; ok: boolean; error?: string; data?: Record<string, unknown> }

function sliceTopLevelFn(src: string, name: string): string | null {
  const at = src.search(new RegExp('(?:async )?function ' + name + '\\('))
  if (at < 0) return null
  const end = src.indexOf('\n}', at)
  expect(end).toBeGreaterThan(at)
  return src.slice(at, end + 2)
}

interface World {
  session: Record<string, unknown>
  /** What a start-time read of PID answers now. */
  liveStartTime: string | null
  /** What PID's command line reads now. */
  argv: string | null
  /** The daemon's argv files (default ARGV_FILES). */
  argvFiles?: ReturnType<typeof createCliArgvFiles>
}

function buildDaemon(world: World) {
  const replies: Reply[] = []
  /** The code each error reply carried (null: none). */
  const codes: Array<string | null> = []
  const signals: string[] = []
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
  let persisted = 0
  let groupAlive = true
  const reaped: string[] = []
  const sessions = new Map<string, Record<string, unknown>>([[SID, world.session]])
  const injected: Record<string, unknown> = {
    sessions,
    SERVICE_MODE: false,
    daemonBootId: 'boot-1',
    cronRuntime: null,
    logMsg: (level: string, msg: string, data?: Record<string, unknown>) => { logs.push({ level, msg, data }) },
    sendOk: (_ws: unknown, id: number, data: Record<string, unknown>) => { replies.push({ id, ok: true, data }) },
    sendError: (_ws: unknown, id: number, error: string, data?: Record<string, unknown>) => {
      replies.push({ id, ok: false, error })
      codes.push(typeof data?.code === 'string' ? data.code : null)
    },
    readStartTimeAsync: async (pid: number) => (pid === PID ? world.liveStartTime : null),
    commandLineOf: async (pid: number) => (pid === PID ? world.argv : ''),
    persistRegistry: () => { persisted++ },
    persistRegistryDurable: async () => { persisted++ },
    reapSession: (sid: string) => { reaped.push(sid); const s = sessions.get(sid); if (s) s.state = 'dead' },
    isProcessGroupAlive: () => groupAlive,
    killProcessGroup: (_pid: number, sig: string) => { signals.push(sig); groupAlive = false },
    cancelTurnRetry: () => {},
    clearTurnRetryStreak: () => {},
    wsId: () => 7,
    cliArgvFiles: world.argvFiles ?? ARGV_FILES,
  }
  const src = daemonRuntimeText()
  const parts = [sliceTopLevelFn(src, 'stopSessionProcess')!]
  const reused = sliceTopLevelFn(src, 'pidNowRunsAnotherProgram')
  expect(reused, 'the daemon carries pidNowRunsAnotherProgram').toBeTruthy()
  parts.push(reused!)
  const backfill = sliceTopLevelFn(src, 'recordMissingStartTime')
  if (backfill) parts.push(backfill)
  else parts.push('function recordMissingStartTime() { return false }')
  injected.argvNamesSession = argvNamesSession
  const js = ts.transpileModule(parts.join('\n') + '\nreturn { stopSessionProcess };', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const names = Object.keys(injected)
  const built = new Function(...names, js)(...names.map((n) => injected[n]))
  const stop = () => Promise.resolve(built.stopSessionProcess({}, 1, SID))
  return { stop, replies, codes, signals, logs, reaped, persisted: () => persisted }
}

describe('stop of a process with no recorded start time', () => {
  let world: World
  let killSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    world = {
      session: { pid: PID, state: 'running', exitCode: null, startTime: null, args: SPAWN_ARGS },
      liveStartTime: START,
      argv: CLI_ARGV,
    }
    killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
      if (sig === 0) return true
      throw new Error(`the harness must never send a real signal (${String(sig)} to ${pid})`)
    }) as typeof process.kill)
  })

  afterEach(() => {
    for (const call of killSpy.mock.calls) expect(call[1]).toBe(0)
    vi.restoreAllMocks()
  })

  it('stops it when its command line resumes this session, and records the start time', async () => {
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: true, data: { stopped: true } }])
    expect(daemon.signals).toEqual(['SIGINT'])
    expect(world.session.startTime).toBe(START)
    expect(daemon.persisted()).toBeGreaterThanOrEqual(1)
  })

  it.each([
    ['another program', 'node /usr/lib/server.js --port 8080'],
    ['a CLI of another session', CLI_ARGV.replace(SID, '99999999-0000-4000-8000-000000000000')],
    ['a fork of this session', `${CLI_ARGV} --fork-session`],
    ['a person\'s interactive CLI of this session (no -p)', `claude -r ${SID}`],
    ['a print-mode CLI of this session spawned with other args', `claude -p --resume ${SID} --settings {"env":{"B":"2"}}`],
    ['a command line that could not be read', null],
  ])('still refuses when the pid now runs %s, and logs the sid', async (_label, argv) => {
    world.argv = argv
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: false, error: 'stop: process identity is unknown; refusing to signal' }])
    expect(daemon.signals).toEqual([])
    expect(world.session.startTime).toBeNull()
    expect(daemon.logs.some((l) => l.msg.startsWith('cmdStop: process identity is unknown') && l.data?.sid === SID && l.data?.pid === PID)).toBe(true)
  })

  it('a record without spawn args still needs print mode and a resume of this sid', async () => {
    delete world.session.args
    world.argv = `claude -p --resume ${SID}`
    const ok = buildDaemon(world)
    await ok.stop()
    expect(ok.signals).toEqual(['SIGINT'])

    world.session = { pid: PID, state: 'running', exitCode: null, startTime: null }
    world.argv = `claude --resume ${SID}`
    const interactive = buildDaemon(world)
    await interactive.stop()
    expect(interactive.replies[0]!.ok).toBe(false)
    expect(interactive.signals).toEqual([])
  })

  it('refuses when the start time changes between the two readings', async () => {
    const daemon = buildDaemon(world)
    let reads = 0
    world.liveStartTime = START
    Object.defineProperty(world, 'liveStartTime', { get: () => (reads++ === 0 ? START : 'Wed Oct 28 01:00:00 2026') })
    await daemon.stop()
    expect(daemon.replies[0]!.ok).toBe(false)
    expect(daemon.signals).toEqual([])
  })

  it('a recorded start time is compared as before: a match stops, a mismatch refuses', async () => {
    world.session.startTime = START
    const ok = buildDaemon(world)
    await ok.stop()
    expect(ok.signals).toEqual(['SIGINT'])

    world.session = { pid: PID, state: 'running', exitCode: null, startTime: 'Mon Oct 26 09:00:00 2026' }
    const recycled = buildDaemon(world)
    await recycled.stop()
    expect(recycled.replies[0]!.error).toBe('stop: process identity is unknown; refusing to signal')
    expect(recycled.signals).toEqual([])
    expect(world.session.startTime, 'a recorded start time is never overwritten').toBe('Mon Oct 26 09:00:00 2026')
  })
})

// 2026-11-05: a CLI stopped at 06:03 kept its record (state dead, pid 41900); the pid was then
// reused by another program, and every send to the session failed with "process identity is
// unknown; refusing to signal" (the server stops a dead record before it resumes) until that
// program ended. A pid proven to run another program means the recorded process is gone.
describe('stop of a record whose pid another program took', () => {
  let world: World
  let killSpy: ReturnType<typeof vi.spyOn>
  const OTHER = 'Wed Nov  4 22:10:00 2026'

  beforeEach(() => {
    world = {
      session: { pid: PID, state: 'dead', exitCode: 0, startTime: START, args: SPAWN_ARGS },
      liveStartTime: OTHER,
      argv: '/Applications/Some.app/Contents/MacOS/helper --type=renderer',
    }
    killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
      if (sig === 0) return true
      throw new Error(`the harness must never send a real signal (${String(sig)} to ${pid})`)
    }) as typeof process.kill)
  })

  afterEach(() => {
    for (const call of killSpy.mock.calls) expect(call[1]).toBe(0)
    vi.restoreAllMocks()
  })

  it('answers already gone (pid_reused) and signals nothing: the send can resume the session', async () => {
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: true, data: { stopped: true, noop: true, reason: 'pid_reused' } }])
    expect(daemon.signals).toEqual([])
    expect(daemon.reaped, 'a dead record is not reaped twice').toEqual([])
    expect(daemon.persisted()).toBeGreaterThanOrEqual(1)
  })


  it.each([
    ['its start time cannot be read', { liveStartTime: null }],
    ['its command line cannot be read', { argv: null }],
    ['its command line reads empty', { argv: '' }],
    ['its command line still names this session (a CLI of it)', { argv: CLI_ARGV }],
    ['its command line runs this session\'s argv files (a CLI spawned with argv files)', { argv: CLI_ARGV_FILES.replace(SID, 'x') }],
    ['the record is not dead: the daemon never saw it die', { session: { pid: PID, state: 'running', startTime: START, args: SPAWN_ARGS } }],
    ['the record is idle, not dead', { session: { pid: PID, state: 'idle', startTime: START, args: SPAWN_ARGS } }],
  ])('still refuses when %s: no proof the recorded process is gone', async (_label, change) => {
    Object.assign(world, change)
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: false, error: 'stop: process identity is unknown; refusing to signal' }])
    expect(daemon.signals).toEqual([])
    expect(daemon.reaped).toEqual([])
  })
})

describe('argvNamesSession', () => {
  it.each([
    [CLI_ARGV, true],
    [`claude -p --session-id ${SID}`, true],
    [`/opt/bin/claude-2.1 -p -r ${SID}`, true],
    [`claude -r ${SID}`, false],
    [`claude --resume ${SID}`, false],
    [`node /x/cli.js -p --resume=${SID}`, true],
    [`claude -p --resume ${SID} --fork-session`, false],
    [`grep ${SID} /tmp/streams`, false],
    [`claude -p --resume ${SID}0`, false],
    ['', false],
  ])('%s -> %s', (argv, expected) => {
    expect(argvNamesSession(argv, SID)).toBe(expected)
  })

  it('with the spawn args, the live argv must end in exactly one form of them (any program in front)', () => {
    const spawned = ARGV_FILES.spawnedForms(SPAWN_ARGS)
    expect(argvNamesSession(CLI_ARGV, SID, spawned)).toBe(true)
    expect(argvNamesSession(CLI_ARGV_FILES.replace('/home/u/.cache/open-walnut/streams/argv', '/nonexistent/walnut-argv'), SID, spawned)).toBe(true)
    expect(argvNamesSession(`node /opt/claude/cli.js ${SPAWN_ARGS.slice(1).join(' ')}`, SID, spawned)).toBe(true)
    expect(argvNamesSession(CLI_ARGV.replace('"A":"1"', '"A":"2"'), SID, spawned)).toBe(false)
    expect(argvNamesSession(`${CLI_ARGV} --extra`, SID, spawned)).toBe(false)
    expect(argvNamesSession(`claude -p --resume ${SID}`, SID, spawned)).toBe(false)
  })

  it('the raw recorded args prove nothing: only spawnedForms makes what it compares against', () => {
    expect(argvNamesSession(CLI_ARGV, SID, SPAWN_ARGS as never)).toBe(false)
    expect(argvNamesSession(CLI_ARGV, SID, null as never)).toBe(false)
    expect(argvNamesSession(CLI_ARGV, SID, { forms: 'x' } as never)).toBe(false)
  })
})

// 2026-12-06: a CLI idle for 8 days was never stopped. Its spawn had recorded no start time, and
// the daemon's proof compared its live argv token by token against the registry's args, which
// keep the content values inline; the CLI runs them as argv files (cli-argv-files-core.ts), so
// no CLI started with argv files could ever prove itself, and every idle stop was refused. The
// argv here is made by the spawn's own transform (toFiles, writing into a temp dir), the shape
// of that CLI: a prompt, an MCP config and settings whose long hook command rides a file of its own.
describe('stop of a CLI spawned with argv files and no recorded start time', () => {
  let world: World
  let killSpy: ReturnType<typeof vi.spyOn>
  let dir: string
  let files: ReturnType<typeof createCliArgvFiles>
  const hook = `echo ${'checked '.repeat(80)}`
  const settings = JSON.stringify({ permissions: { allow: ['Bash(walnut guide)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: hook }] }] } })
  const args = (sid: string, s = settings) => ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'bypassPermissions', '--model', 'some-model', '--resume', sid,
    '--append-system-prompt', 'You are a coding session.\nWork in small steps and say what you did.',
    '--mcp-config', '{"mcpServers":{"walnut":{"command":"/bin/sh","args":["-c","exec walnut mcp"]}}}',
    '--settings', s, '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio']
  /** What ps prints for a CLI that `spawnArgs` started: the spawn's own transform, the program resolved. */
  const live = (spawnArgs: string[]) => ['/usr/local/bin/claude', ...files.toFiles(spawnArgs).slice(1)].join(' ')

  beforeEach(() => {
    dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), 'walnut-argv-identity-'))
    files = createCliArgvFiles({ fs: nodeFs, path: nodePath, crypto: nodeCrypto, dir: nodePath.join(dir, 'argv') } as never)
    world = {
      session: { pid: PID, state: 'running', exitCode: null, startTime: null, args: args(SID) },
      liveStartTime: START,
      argv: null,
      argvFiles: files,
    }
    world.argv = live(args(SID))
    killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
      if (sig === 0) return true
      throw new Error(`the harness must never send a real signal (${String(sig)} to ${pid})`)
    }) as typeof process.kill)
  })

  afterEach(() => {
    for (const call of killSpy.mock.calls) expect(call[1]).toBe(0)
    vi.restoreAllMocks()
    nodeFs.rmSync(dir, { recursive: true, force: true })
  })

  it('its argv runs files, not the recorded inline args (the shape of the bug)', () => {
    const argv = world.argv!
    expect(argv).toContain('--append-system-prompt-file')
    expect(argv).not.toContain('You are a coding session.')
    expect(argv).not.toContain('"mcpServers"')
    expect(argv).not.toContain('Bash(walnut guide)')
    expect(files.spawnedForms(args(SID)).files).toHaveLength(3)
  })

  it('proves its identity, records the start time and is stopped', async () => {
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: true, data: { stopped: true } }])
    expect(daemon.signals).toEqual(['SIGINT'])
    expect(world.session.startTime).toBe(START)
    expect(daemon.logs.some((l) => l.msg.startsWith('process identity: recorded the missing start time'))).toBe(true)
  })

  it('a CLI whose argv files could not be written (it runs inline) proves itself too', async () => {
    world.argv = ['/usr/local/bin/claude', ...args(SID).slice(1)].join(' ')
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.signals).toEqual(['SIGINT'])
  })

  const OTHER = '99999999-0000-4000-8000-000000000000'
  it.each<[string, () => string]>([
    ['a CLI of another session (its own argv files)', () => live(args(OTHER))],
    ['a CLI of this session started with other settings (another settings file)', () => live(args(SID, settings.replace('walnut guide', 'walnut tools list')))],
    ['a fork of this session', () => `${live(args(SID))} --fork-session`],
    ['this session\'s argv with one more flag', () => `${live(args(SID))} --extra`],
    ['this session\'s argv files without print mode', () => live(args(SID)).replace(' -p ', ' ')],
  ])('still refuses %s', async (_label, argv) => {
    world.argv = argv()
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: false, error: 'stop: process identity is unknown; refusing to signal' }])
    expect(daemon.signals).toEqual([])
    expect(world.session.startTime).toBeNull()
  })
})

// Review 2026-12-06: the refusal's IDENTITY_UNKNOWN code makes the server hold the process for
// hours (core/sessions/idle-stop-declined.ts), so it is sent only when the daemon read the process
// and what it read disproves it. A read that failed (a `ps` timed out under load) may prove it on
// the next ask: that refusal carries no code.
describe('the identity refusal says whether it lasts', () => {
  let killSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
      if (sig === 0) return true
      throw new Error(`the harness must never send a real signal (${String(sig)} to ${pid})`)
    }) as typeof process.kill)
  })
  afterEach(() => {
    for (const call of killSpy.mock.calls) expect(call[1]).toBe(0)
    vi.restoreAllMocks()
  })

  it.each<[string, World, string | null]>([
    ['no start time recorded; both read, the argv is another session\'s', {
      session: { pid: PID, state: 'running', exitCode: null, startTime: null, args: SPAWN_ARGS },
      liveStartTime: START, argv: CLI_ARGV.replace(SID, '99999999-0000-4000-8000-000000000000'),
    }, 'IDENTITY_UNKNOWN'],
    ['no start time recorded; its start time could not be read', {
      session: { pid: PID, state: 'running', exitCode: null, startTime: null, args: SPAWN_ARGS },
      liveStartTime: null, argv: CLI_ARGV,
    }, null],
    ['no start time recorded; its command line could not be read', {
      session: { pid: PID, state: 'running', exitCode: null, startTime: null, args: SPAWN_ARGS },
      liveStartTime: START, argv: null,
    }, null],
    ['a recorded start time; the pid now has another one', {
      session: { pid: PID, state: 'running', exitCode: null, startTime: 'Mon Oct 26 09:00:00 2026', args: SPAWN_ARGS },
      liveStartTime: START, argv: CLI_ARGV,
    }, 'IDENTITY_UNKNOWN'],
    ['a recorded start time; the read timed out', {
      session: { pid: PID, state: 'running', exitCode: null, startTime: START, args: SPAWN_ARGS },
      liveStartTime: null, argv: CLI_ARGV,
    }, null],
  ])('%s: code %s', async (_label, world, code) => {
    const daemon = buildDaemon(world)
    await daemon.stop()
    expect(daemon.replies).toEqual([{ id: 1, ok: false, error: 'stop: process identity is unknown; refusing to signal' }])
    expect(daemon.signals).toEqual([])
    expect(daemon.codes).toEqual([code])
  })
})
