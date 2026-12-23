/**
 * The session daemon's code runs inside the server's process (the in-process daemon: the Mac's
 * local-daemon boot capability), so a synchronous child process anywhere in it holds every route.
 *
 * Incident 2026-12-01: after a deploy the server's event loop stalled 1.6 to 4.3 s again and
 * again. The profiles put 70 percent of the samples in `spawnSync < execSync < defaultReadStartTime`
 * under a session stop's identity check (`sameProcess`, run again every 200 ms while the CLI
 * left) and under the reap's group-signal check. Behind them sat the same read in the plugin jobs'
 * and host servers' 5 s polls, the session start, and the boot adoption: a macOS start time is a
 * `ps`, which takes seconds when the machine is loaded.
 *
 * Three holds:
 *   1. the modules the runtime loads call a synchronous child process only where listed here,
 *      each with why it cannot run on the server's loop;
 *   2. the synchronous start-time reader (defaultReadStartTime) is named by none of them, so a
 *      new pid-identity check has only the async reader to reach for;
 *   3. a stop and its exit polling, run in this process, start no synchronous child.
 */
import { describe, expect, it, vi } from 'vitest'
import { _setLibprocRawForTesting } from '../../src/providers/proc-start-time.js'
import { STANDALONE, read, stripComments, walkDaemonImports } from '../helpers/daemon-import-graph.js'
import { countSyncChildProcessCalls } from '../helpers/sync-child-process-calls.js'

/** Per file of the runtime's import graph: the synchronous child-process call sites it may keep. */
const ALLOWED: Record<string, { count: number; why: string }> = {
  'src/providers/kill-guard-core.ts': { count: 1, why: 'a line of the preload text written for an agent\'s own Node and Bun programs (their process.kill is synchronous); the runtime never runs it' },
  'src/lib/account.ts': { count: 1, why: 'the account entry (`id -P`): ONE cached child per process, first asked at boot' },
  'src/providers/daemon-child-spawn.ts': { count: 2, why: 'the wrapper that gives the runtime\'s children its env and umask; it forwards calls and makes none' },
  'src/providers/daemon-core.ts': { count: 1, why: 'defaultReadStartTime, the service programs\' reader; no runtime module names it (hold 2)' },
  'src/providers/daemon-process-groups.ts': { count: 1, why: 'readProcessTableNow: the exit ladder\'s ps, called only by reapAllSessionGroupsSync, which runs at process exit with no loop to keep' },
  'src/providers/host-runtime-core.ts': { count: 2, why: 'the login shell\'s PATH, read ONCE while the runtime is built, before it serves anything' },
  'src/providers/vscode-server-core.ts': { count: 1, why: 'procIdentitySync: only stopCodeServer\'s isolated-dir exit (the process is leaving); the idle scan uses the async procIdentity' },
  'src/providers/pw-noactivate-core.ts': { count: 1, why: 'text of a script a build step runs in its own process, never called here' },
}

// Hold 4 runs the stop with every synchronous child-process function refusing: a call that
// sneaks back in fails the test where it is made, not only where a text scan can see it.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const refuse = (name: string) => () => { throw new Error(`synchronous ${name} on the server's event loop`) }
  const refused = { execSync: refuse('execSync'), execFileSync: refuse('execFileSync'), spawnSync: refuse('spawnSync') }
  return { ...real, ...refused, default: { ...real, ...refused } }
})

describe('the sync-call counter follows aliases', () => {
  const clean = "import { execFile } from 'node:child_process'\nexecFile('ps', [], () => {})\nfunction execSyncLike() {}\nexecSyncLike()\n"
  it('counts a plain call and ignores async ones and look-alike names', () => {
    expect(countSyncChildProcessCalls(clean)).toBe(0)
    expect(countSyncChildProcessCalls("execSync('ps')")).toBe(1)
  })
  it.each([
    ['import alias', "import { execSync as rawExecSync } from 'node:child_process'\nrawExecSync('ps')"],
    ['import alias, bare module name', "import { spawnSync as run } from 'child_process'\nrun('ps')"],
    ['namespace import', "import * as cp from 'node:child_process'\ncp.execFileSync('ps')"],
    ['default import', "import cp from 'node:child_process'\ncp.spawnSync('ps')"],
    ['member of anything', "const raw = load()\nraw.execFileSync('ps', [])"],
    ['bracket member', "cp['execSync']('ps')"],
    ['destructured require', "const { execFileSync: run } = require('node:child_process')\nrun('ps')"],
    ['destructured dynamic import', "const { execSync: run } = await import('node:child_process')\nrun('ps')"],
    ['bound to a member', "const run = childProcess.execFileSync\nrun('ps')"],
    ['bound through a fallback', "import { execSync as nodeExecSync } from 'node:child_process'\nconst run = use.execSync ?? nodeExecSync\nrun('ps')"],
    ['bound twice', "import { execSync as a } from 'node:child_process'\nconst b = a\nb('ps')"],
  ])('counts a call through an alias: %s', (_name, code) => {
    expect(countSyncChildProcessCalls(code)).toBeGreaterThan(0)
  })
})

describe('the daemon runtime starts no synchronous child process on the server\'s loop', () => {
  const graph = walkDaemonImports()

  it('hold 1: synchronous child-process call sites are exactly the listed ones', () => {
    const found: Record<string, number> = {}
    for (const file of graph.files) {
      const n = countSyncChildProcessCalls(stripComments(read(file)))
      if (n > 0) found[file] = n
    }
    const wrong = Object.entries(found).filter(([file, n]) => n !== (ALLOWED[file]?.count ?? 0))
      .map(([file, n]) => `${file}: ${n} call site(s), allowed ${ALLOWED[file]?.count ?? 0}`)
    const gone = Object.keys(ALLOWED).filter((file) => !(file in found)).map((file) => `${file}: listed but has no call left; remove it from ALLOWED`)
    expect([...wrong, ...gone],
      'A synchronous execSync/execFileSync/spawnSync in code the daemon runtime loads blocks the server\'s event loop '
      + '(a `ps` takes seconds on a loaded Mac). Use an async read: createAsyncStartTimeReader / boundedExecFile in daemon-core.ts.').toEqual([])
  })

  it('hold 2: only the runtime file itself names the synchronous start-time reader, for the supervisors\' own reads', () => {
    const users = [...graph.files]
      .filter((file) => file !== 'src/providers/daemon-core.ts')
      .filter((file) => /\bdefaultReadStartTime\b/.test(stripComments(read(file))))
    expect(users, 'pid identity in the stop, exit, reap, start and idle-scan paths is read with createAsyncStartTimeReader (daemon-core.ts)').toEqual([STANDALONE])
    const code = stripComments(read(STANDALONE))
    expect(code.match(/\bdefaultReadStartTime\(/g)?.length, 'one synchronous reader in the runtime: the supervisors\' `readStartTime`').toBe(1)
    expect(code).not.toMatch(/\breadStartTimeFn\b|\breadStartTimesFn\b/)
  })

  it('hold 2c: the modules of the stop, start, idle-scan and owner paths get no synchronous start-time reader', () => {
    for (const file of ['daemon-session-stop', 'daemon-session-start', 'daemon-idle-scan', 'daemon-session-owner', 'vscode-server-core']) {
      const code = stripComments(read(`src/providers/${file}.ts`))
      expect(code, `${file}: a synchronous readStartTime dep`).not.toMatch(/\breadStartTime\b(?!Async)/)
      expect(code, `${file}: a synchronous commandLineOf dep`).not.toMatch(/commandLineOf: \(pid: number\) => string \| null/)
    }
  })

  it('hold 2d: the command-line reader is async and bounded', () => {
    const code = stripComments(read(STANDALONE))
    const from = code.indexOf('async function commandLineOf(')
    expect(from).toBeGreaterThan(0)
    const body = code.slice(from, code.indexOf('\n}\n', from))
    expect(body).toContain('boundedExecFile(')
    expect(body).not.toMatch(/execFileSync|execSync|spawnSync/)
  })

  it('hold 2b: the exit ladder\'s synchronous group scan has one caller', () => {
    const code = stripComments(read(STANDALONE))
    const callers = new Set<string>()
    for (const m of code.matchAll(/\brunningGroupsSync\(/g)) {
      const owner = [...code.slice(0, m.index).matchAll(/^(?:async )?function (\w+)\(/gm)].pop()
      callers.add(owner?.[1] ?? '(top level)')
    }
    expect([...callers]).toEqual(['reapAllSessionGroupsSync'])
  })
})

describe('a stop in the in-process daemon', () => {
  it('hold 3: the identity check and the exit poll read the start time async, never through a sync reader', async () => {
    const { createDaemonSessionStop } = await import('../../src/providers/daemon-session-stop.js')
    const START = 'Mon Dec  1 01:04:04 2026'
    const sessions = new Map<string, Record<string, unknown>>()
    // This test process is the "CLI": a live pid, so the liveness probe is the real one.
    const session: Record<string, unknown> = { pid: process.pid, startTime: START, state: 'running', exitCode: null, args: [] }
    sessions.set('sid-1', session)
    let groupAlive = true
    const replies: Array<{ ok: boolean; error?: string }> = []
    const asyncReads: number[] = []
    const noop = () => {}
    const stop = createDaemonSessionStop<object>({
      SERVICE_MODE: false, sessions, cliArgvFiles: { spawnedForms: () => ({ forms: [[]], files: [] }) }, cronRuntime: () => null, daemonBootId: () => 'boot',
      isProcessGroupAlive: () => groupAlive,
      killProcessGroup: () => { groupAlive = false; return true },
      readStartTimeAsync: async (pid: number) => { asyncReads.push(pid); return START },
      // A sync reader is not part of the module's deps any more: reaching for one would be undefined.
      commandLineOf: async () => 'claude -p',
      reapSession: (sid: string) => { sessions.delete(sid) },
      persistRegistry: noop, persistRegistryDurable: async () => {},
      cancelTurnRetry: noop, wsId: () => 1, setTimeout, logMsg: noop,
      sendOk: () => { replies.push({ ok: true }) },
      sendError: (_ws: object, _id: number, error: string) => { replies.push({ ok: false, error }) },
    } as never)
    await stop.stopSessionProcess({}, 1, 'sid-1')
    expect(replies).toEqual([{ ok: true }])
    // The check before the first signal, and the exit poll's own (it ran after the group left).
    expect(asyncReads.length).toBeGreaterThanOrEqual(2)
  })

  it('hold 3c: a CLI that exits while its start time is being read is answered as already exited, not as an unproven identity', async () => {
    const { createDaemonSessionStop } = await import('../../src/providers/daemon-session-stop.js')
    const sessions = new Map<string, Record<string, unknown>>()
    sessions.set('sid-1', { pid: process.pid, startTime: 'Mon Dec  1 01:04:04 2026', state: 'running', exitCode: null, args: [] })
    const signals: string[] = []
    const reaped: string[] = []
    const replies: Array<{ ok: boolean; error?: string; data?: unknown }> = []
    const noop = () => {}
    const realKill = process.kill
    let exited = false
    // The liveness probe sees the CLI until the start-time read begins; the read then answers nothing, and the CLI is gone.
    const kill = ((pid: number, signal?: string | number) => {
      if (pid === process.pid && signal === 0 && exited) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
      return realKill.call(process, pid, signal as never)
    }) as typeof process.kill
    process.kill = kill
    try {
      const stop = createDaemonSessionStop<object>({
        SERVICE_MODE: false, sessions, cliArgvFiles: { spawnedForms: () => ({ forms: [[]], files: [] }) }, cronRuntime: () => null, daemonBootId: () => 'boot',
        isProcessGroupAlive: () => false,
        killProcessGroup: (_pid: number, signal: string) => { signals.push(signal); return true },
        readStartTimeAsync: async () => { exited = true; return null },
        commandLineOf: async () => '',
        reapSession: (sid: string) => { reaped.push(sid) }, persistRegistry: noop, persistRegistryDurable: async () => {},
        cancelTurnRetry: noop, wsId: () => 1, setTimeout, logMsg: noop,
        sendOk: (_ws: object, _id: number, data: unknown) => { replies.push({ ok: true, data }) },
        sendError: (_ws: object, _id: number, error: string) => { replies.push({ ok: false, error }) },
      } as never)
      await stop.stopSessionProcess({}, 1, 'sid-1')
    } finally { process.kill = realKill }
    expect(signals).toEqual([])
    expect(reaped).toEqual(['sid-1'])
    expect(replies).toEqual([{ ok: true, data: { stopped: true, noop: true, reason: 'already_exited' } }])
  })

  it('hold 4: where libproc cannot answer, the stop reads through one async ps and no synchronous child process starts', async () => {
    const { createDaemonSessionStop } = await import('../../src/providers/daemon-session-stop.js')
    const { createAsyncStartTimeReader } = await import('../../src/providers/daemon-core.js')
    const START = 'Mon Dec  1 01:04:04 2026'
    _setLibprocRawForTesting(null)
    try {
      const noProcFs = { readFileSync: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }, existsSync: () => false } as never
      const psCalls: string[][] = []
      const readStartTimeAsync = createAsyncStartTimeReader({
        fs: noProcFs,
        execFileFn: (file, args, _options, callback) => { psCalls.push([file, ...args]); setImmediate(() => callback(null, `${process.pid} ${START}\n`)) },
        batchWindowMs: 1,
      })
      const sessions = new Map<string, Record<string, unknown>>()
      sessions.set('sid-1', { pid: process.pid, startTime: START, state: 'running', exitCode: null, args: [] })
      let groupAlive = true
      const replies: Array<{ ok: boolean; error?: string }> = []
      const noop = () => {}
      const stop = createDaemonSessionStop<object>({
        SERVICE_MODE: false, sessions, cliArgvFiles: { spawnedForms: () => ({ forms: [[]], files: [] }) }, cronRuntime: () => null, daemonBootId: () => 'boot',
        isProcessGroupAlive: () => groupAlive,
        killProcessGroup: () => { groupAlive = false; return true },
        readStartTimeAsync,
        commandLineOf: async () => 'claude -p',
        reapSession: (sid: string) => { sessions.delete(sid) },
        persistRegistry: noop, persistRegistryDurable: async () => {},
        cancelTurnRetry: noop, wsId: () => 1, setTimeout, logMsg: noop,
        sendOk: () => { replies.push({ ok: true }) },
        sendError: (_ws: object, _id: number, error: string) => { replies.push({ ok: false, error }) },
      } as never)
      await stop.stopSessionProcess({}, 1, 'sid-1')
      expect(replies).toEqual([{ ok: true }])
      // The fallback is the async ps: it ran, and the refusing execSync/execFileSync/spawnSync were never reached.
      expect(psCalls.length).toBeGreaterThan(0)
      expect(psCalls.every(([file]) => file === 'ps')).toBe(true)
    } finally { _setLibprocRawForTesting(undefined) }
  })

  it('hold 3b: a pid whose identity cannot be confirmed is never signalled', async () => {
    const { createDaemonSessionStop } = await import('../../src/providers/daemon-session-stop.js')
    const sessions = new Map<string, Record<string, unknown>>()
    sessions.set('sid-1', { pid: process.pid, startTime: 'Mon Dec  1 01:04:04 2026', state: 'running', exitCode: null, args: [] })
    const signals: string[] = []
    const replies: Array<{ ok: boolean; error?: string }> = []
    const noop = () => {}
    const stop = createDaemonSessionStop<object>({
      SERVICE_MODE: false, sessions, cliArgvFiles: { spawnedForms: () => ({ forms: [[]], files: [] }) }, cronRuntime: () => null, daemonBootId: () => 'boot',
      isProcessGroupAlive: () => true,
      killProcessGroup: (_pid: number, signal: string) => { signals.push(signal); return true },
      readStartTimeAsync: async () => null, // ps did not answer
      commandLineOf: async () => '',
      reapSession: noop, persistRegistry: noop, persistRegistryDurable: async () => {},
      cancelTurnRetry: noop, wsId: () => 1, setTimeout, logMsg: noop,
      sendOk: () => { replies.push({ ok: true }) },
      sendError: (_ws: object, _id: number, error: string) => { replies.push({ ok: false, error }) },
    } as never)
    await stop.stopSessionProcess({}, 1, 'sid-1')
    expect(signals).toEqual([])
    expect(replies).toEqual([{ ok: false, error: 'stop: process identity is unknown; refusing to signal' }])
  })
})
