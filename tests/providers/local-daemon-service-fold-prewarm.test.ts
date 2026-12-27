/**
 * The in-process fold prewarm of a host's one Walnut service reads the registry its runtime keeps.
 *
 * The bug (2026-12-15): in a `serve` or `lead` server the runtime runs in mode 'service', so its
 * registry is `<state dir>/sessions.json` (session-registry-path.ts). The prewarm looked in the
 * runtime dir instead, found nothing, prepared nothing, and the log said "fold prewarm done". A
 * stale registry a daemon program left in the runtime dir was read in its place.
 *
 * The real LocalDaemon and the real registry check run against temp dirs and a made-up registry.
 * Stubbed: the in-process start (its deps are captured, nothing starts) and the child run
 * (runFoldPrewarm: its real run is pinned by fold-prewarm-service-registry-twins-e2e.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { captured, runPrewarm } = vi.hoisted(() => ({
  captured: { deps: null as null | { prewarm?: () => Promise<unknown> } },
  runPrewarm: vi.fn(),
}))
vi.mock('../../src/providers/in-process-daemon.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/providers/in-process-daemon.js')>()
  return {
    ...actual,
    ensureInProcessDaemon: async (deps: { prewarm?: () => Promise<unknown> }) => {
      captured.deps = deps
      return { kind: 'declined', why: 'test: nothing starts' }
    },
    inProcessRuntimeTarget: () => ({ binaryPath: '/nonexistent/daemon.js', version: 'test-version' }),
  }
})
vi.mock('../../src/providers/fold-prewarm.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/providers/fold-prewarm.js')>()
  return { ...actual, runFoldPrewarm: runPrewarm }
})

import { LocalDaemon } from '../../src/providers/local-daemon.js'
import { FOLD_PREWARM_LEFT_BYTES, foldPrewarmLogLine, type FoldPrewarmReport } from '../../src/providers/fold-prewarm.js'
import { programRegistryFile, serviceRegistryFile } from '../../src/providers/session-registry-path.js'
const { holdServiceRuntime, _resetServiceRuntimeForTesting } = await import('../../src/core/server-role.js')

let root = ''
let runtime = ''
let state = ''

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-svc-prewarm-')))
  runtime = path.join(root, 'rt')
  state = path.join(root, 'daemon')
  fs.mkdirSync(runtime, { recursive: true })
  fs.mkdirSync(state, { recursive: true })
  captured.deps = null
  runPrewarm.mockReset().mockImplementation(async (opts: { registryFile: string }) => (
    { outcome: 'ran', sessions: 1, written: 1, cut: 0, ms: 1, registryFileRead: opts.registryFile }
  ))
})

afterEach(() => {
  _resetServiceRuntimeForTesting()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

/** A made-up registry at `file` naming one stream with more to fold than a start of the same build does itself. */
function writeRegistry(file: string, sid: string): void {
  const jsonl = path.join(root, `${sid}.jsonl`)
  fs.writeFileSync(jsonl, '')
  fs.truncateSync(jsonl, FOLD_PREWARM_LEFT_BYTES + 1)
  fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: { [sid]: { jsonlPath: jsonl } } }))
}

/** The in-process start of this dir's LocalDaemon; returns what its prewarm reported. */
async function prewarmOf(): Promise<FoldPrewarmReport> {
  const daemon = new LocalDaemon({ daemonDir: runtime, inProcess: async () => true })
  await (daemon as unknown as { startInProcess(): Promise<unknown> }).startInProcess()
  expect(captured.deps?.prewarm).toBeTypeOf('function')
  return await captured.deps!.prewarm!() as FoldPrewarmReport
}

const ROLES = [
  { role: 'serve', fact: (): { leads?: string } => ({}) },
  { role: 'lead', fact: (): { leads?: string } => ({ leads: path.join(root, 'led-walnut') }) },
] as const

describe.each(ROLES)('the one service ($role): fold prewarm', ({ fact }) => {
  beforeEach(() => {
    holdServiceRuntime({
      dir: runtime, home: path.join(root, 'home'),
      env: { WALNUT_DAEMON_DIR: runtime, WALNUT_DAEMON_STATE_DIR: state }, ...fact(),
    })
  })

  it('reads the registry in the state dir and hands the child that file', async () => {
    writeRegistry(serviceRegistryFile(state), 'svc-1')
    const report = await prewarmOf()
    expect(runPrewarm).toHaveBeenCalledTimes(1)
    expect(runPrewarm.mock.calls[0]![0]).toMatchObject({ daemonDir: runtime, registryFile: serviceRegistryFile(state) })
    expect(report).toMatchObject({ registryFile: serviceRegistryFile(state), registered: 1, outcome: 'ran', sessions: 1 })
    expect(foldPrewarmLogLine(report)).toMatchObject({ level: 'info', msg: 'fold prewarm done' })
  })

  it('never reads a stale registry a daemon program left in the runtime dir', async () => {
    writeRegistry(programRegistryFile(runtime), 'stale-1')
    const report = await prewarmOf()
    expect(runPrewarm).not.toHaveBeenCalled()
    expect(report).toEqual({ registryFile: serviceRegistryFile(state), skipped: 'no-registry' })
    // Says what happened, never "done".
    const line = foldPrewarmLogLine(report)
    expect(line.msg).toBe('fold prewarm skipped: no session registry')
    expect(line.data).toMatchObject({ registryFile: serviceRegistryFile(state) })
  })

  it('the first start after a daemon program handed over prepares the registry the handover names', async () => {
    // The start writes its own registry from the handover only after the prewarm (daemon-service-handover.ts).
    const handed = programRegistryFile(runtime)
    writeRegistry(handed, 'handed-1')
    fs.writeFileSync(path.join(state, 'handover.json'), JSON.stringify({ version: 1, registryFile: handed, registry: { version: 1, sessions: {} } }))
    const report = await prewarmOf()
    expect(runPrewarm.mock.calls[0]![0]).toMatchObject({ registryFile: handed })
    expect(report).toMatchObject({ registryFile: handed, registered: 1, outcome: 'ran' })
  })

  it('a pending handover wins over an older registry a service left in the state dir', async () => {
    // The host ran as a service, went back to two processes, and switches again: the state dir still
    // holds the old service's registry, and the start overwrites it from the handover.
    writeRegistry(serviceRegistryFile(state), 'old-service-1')
    const handed = programRegistryFile(runtime)
    writeRegistry(handed, 'handed-2')
    fs.writeFileSync(path.join(state, 'handover.json'), JSON.stringify({ version: 1, registryFile: handed, registry: { version: 1, sessions: {} } }))
    const report = await prewarmOf()
    expect(runPrewarm).toHaveBeenCalledTimes(1)
    expect(runPrewarm.mock.calls[0]![0]).toMatchObject({ registryFile: handed })
    expect(report).toMatchObject({ registryFile: handed, registered: 1, outcome: 'ran' })
  })

  it('a child that read no sessions where the server counted some is a warning, not "done"', async () => {
    writeRegistry(serviceRegistryFile(state), 'svc-2')
    runPrewarm.mockResolvedValueOnce({ outcome: 'ran', sessions: 0, written: 0, cut: 0, ms: 1, registryFileRead: programRegistryFile(runtime) })
    const line = foldPrewarmLogLine(await prewarmOf())
    expect(line.level).toBe('warn')
    expect(line.msg).toBe('fold prewarm read another registry')
  })
})

describe('the two-process setup and a non-service in-process server: fold prewarm', () => {
  it('reads the registry in the runtime dir (mode start), whatever state dir the env names', async () => {
    writeRegistry(programRegistryFile(runtime), 'prog-1')
    writeRegistry(serviceRegistryFile(state), 'not-mine')
    // A handover is a service's to take: a daemon program's start never reads one.
    fs.writeFileSync(path.join(state, 'handover.json'), JSON.stringify({ version: 1, registryFile: serviceRegistryFile(state), registry: { version: 1, sessions: {} } }))
    const prev = process.env.WALNUT_DAEMON_STATE_DIR
    process.env.WALNUT_DAEMON_STATE_DIR = state
    try {
      const report = await prewarmOf()
      expect(runPrewarm.mock.calls[0]![0]).toMatchObject({ registryFile: programRegistryFile(runtime) })
      expect(report).toMatchObject({ registryFile: programRegistryFile(runtime), registered: 1 })
    } finally {
      if (prev === undefined) delete process.env.WALNUT_DAEMON_STATE_DIR
      else process.env.WALNUT_DAEMON_STATE_DIR = prev
    }
  })
})

describe('foldPrewarmLogLine', () => {
  it('names every outcome plainly', () => {
    const registryFile = '/x/sessions.json'
    expect(foldPrewarmLogLine({ registryFile, skipped: 'no-large-stream' })).toMatchObject({ level: 'info', msg: 'fold prewarm skipped: no stream needs it' })
    expect(foldPrewarmLogLine({ registryFile, skipped: 'unreadable-registry' })).toMatchObject({ level: 'warn', msg: 'fold prewarm skipped: the session registry does not read' })
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'waited', ms: 5 })).toMatchObject({ level: 'info', msg: 'fold prewarm done by another server' })
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'ran', sessions: 2, written: 1, ms: 5, registryFileRead: registryFile }).level).toBe('info')
    // The same file with no session left (they ended in between) is no warning.
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'ran', sessions: 0, written: 0, ms: 5, registryFileRead: registryFile })).toMatchObject({ level: 'info', msg: 'fold prewarm done' })
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'ran', sessions: 0, written: 0, ms: 5, registryFileRead: registryFile, childRegistry: 'missing' }))
      .toMatchObject({ level: 'warn', msg: 'fold prewarm: the child found no session registry' })
    // An older child that does not name its file and found nothing.
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'ran', sessions: 0, written: 0, ms: 5 }))
      .toMatchObject({ level: 'warn', msg: 'fold prewarm: the child did not say which registry it read, and found no session' })
    expect(foldPrewarmLogLine({ registryFile, registered: 2, outcome: 'ran', sessions: 2, written: 1, ms: 5 }).level).toBe('info')
  })
})
