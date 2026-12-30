/**
 * A range read takes its bytes straight from the process manager in this process only over the
 * link link('__local__') gives (DaemonFileReader rangeOnce, DaemonConnection readRangeInProcess),
 * never because a runtime happens to run in this process. On a host replica `__local__` is the
 * leader's machine, and link() refuses it (other_hosts_need_mac); on a host's plain server with
 * its own-sessions link closed, the local dial is refused (no_local_daemon_in_replica). A read
 * there must fail as link() does, and must never reach the runtime's disk past the follower
 * owner scope and those refusals.
 *
 * MACHINE SAFETY: no socket, no process: the runtime is a fake, and the local daemon's start is a spy.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A runtime in this process that would answer any read it got: none may reach it here.
const runtimeRead = vi.fn(async () => ({ ok: true as const, bytes: Buffer.from('runtime bytes'), fileSize: 13, eof: true }))
const clientRead = vi.fn(async () => ({ ok: true as const, bytes: Buffer.from('client bytes'), fileSize: 12, eof: true }))

vi.mock('../../src/providers/in-process-daemon.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/in-process-daemon.js')>()),
  inProcessDaemonRuntime: () => ({ readRangeBytes: runtimeRead, connect: () => ({ send() {}, call: () => null, readRange: clientRead, close() {} }) }),
  inProcessDaemonConnect: () => (() => ({ send() {}, call: () => null, readRange: clientRead, close() {} })),
}))

const { _resetServerRoleForTesting, _resetServiceRuntimeForTesting, holdServiceRuntime } = await import('../../src/core/server-role.js')
const { isNeedsLeaderError } = await import('../../src/core/replication/needs-leader.js')
const { disconnectAllDaemons, setOwnSessionsLink } = await import('../../src/providers/daemon-connection.js')
const { IN_PROCESS_DAEMON_URL } = await import('../../src/providers/in-process-daemon-socket.js')
const { localDaemon } = await import('../../src/providers/local-daemon.js')
const { DaemonFileReader } = await import('../../src/core/daemon-file-reader.js')

const KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
let saved: Record<string, string | undefined> = {}
const TRANSCRIPT = '~/.claude/projects/-work/sess-own-link.jsonl'

function setRole(env: Partial<Record<(typeof KEYS)[number], string>>): void {
  for (const k of KEYS) delete process.env[k]
  Object.assign(process.env, env)
  _resetServerRoleForTesting()
}

async function refusal(read: Promise<unknown>): Promise<unknown> {
  try { await read } catch (err) { return err }
  throw new Error('the read answered where link() refuses')
}

describe('a range read reaches the runtime in this process only over its own link', () => {
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
    runtimeRead.mockClear()
    clientRead.mockClear()
    // The host's one Walnut service: the runtime is in this process.
    holdServiceRuntime({ dir: '/nonexistent/service-runtime', home: '/nonexistent/home', env: {} })
  })
  afterEach(() => {
    disconnectAllDaemons()
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    _resetServerRoleForTesting()
    _resetServiceRuntimeForTesting()
    setOwnSessionsLink(false)
    vi.restoreAllMocks()
  })

  it('a host replica: `__local__` is the leader\'s machine, so the read is refused as link() refuses it', async () => {
    setRole({ WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
    // Even with its own sessions running here (the own-sessions link open).
    setOwnSessionsLink(true)
    const ensure = vi.spyOn(localDaemon, 'ensureRunning').mockResolvedValue(undefined as never)
    const reader = new DaemonFileReader('__local__')
    for (const read of [() => reader.readRangeBytes(TRANSCRIPT, 0, 1024), () => reader.readFileRangeBuffer(TRANSCRIPT, 0)]) {
      const err = await refusal(read())
      expect(isNeedsLeaderError(err) && err.why === 'other_hosts_need_mac').toBe(true)
    }
    expect(ensure).not.toHaveBeenCalled()
    expect(runtimeRead).not.toHaveBeenCalled()
    expect(clientRead).not.toHaveBeenCalled()
  })

  it('a host\'s plain server with its own-sessions link closed: the local dial is refused, and so is the read', async () => {
    setRole({ WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
    setOwnSessionsLink(false)
    // The start answers at once with the in-process address; the dial's own guard refuses it.
    vi.spyOn(localDaemon, 'ensureRunning').mockResolvedValue(undefined as never)
    const priorUrl = (localDaemon as unknown as { _wsUrl: string | null })._wsUrl
    ;(localDaemon as unknown as { _wsUrl: string | null })._wsUrl = IN_PROCESS_DAEMON_URL
    try {
      const reader = new DaemonFileReader('__local__')
      for (const read of [() => reader.readRangeBytes(TRANSCRIPT, 0, 1024), () => reader.readFileRangeBuffer(TRANSCRIPT, 0)]) {
        const err = await refusal(read())
        // The first dial's refusal itself; a read after it gets the pool's cached failure of that dial.
        const why = isNeedsLeaderError(err) ? err.why : /^Connection to __local__ failed/.test((err as Error)?.message ?? '') ? 'cached' : null
        expect(why === 'no_local_daemon_in_replica' || why === 'cached').toBe(true)
      }
    } finally { (localDaemon as unknown as { _wsUrl: string | null })._wsUrl = priorUrl }
    expect(runtimeRead).not.toHaveBeenCalled()
    expect(clientRead).not.toHaveBeenCalled()
  })
})

describe('ratchet: the direct read keeps every hold a command has; only the encoding goes', () => {
  const src = (rel: string) => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf-8')
  const body = (text: string, head: string) => {
    const at = text.indexOf(head)
    expect(at).toBeGreaterThan(-1)
    return text.slice(at, text.indexOf('\n  }\n', at))
  }

  it('the link side: send()\'s own gates (leader-only, session, set hold, remote-wait meter), the home move and the command deadline', () => {
    const conn = src('src/providers/daemon-connection.ts')
    expect(body(conn, '  async send(\n')).toMatch(/this\.gatedSend\(/)
    const direct = body(conn, '  async readRangeInProcess(')
    expect(direct).toMatch(/isInProcessDaemonSocket\(this\.ws\)/)
    expect(direct).toMatch(/this\.gatedSend\('fs\.readRange'/)
    expect(direct).toMatch(/homeMoveGate/)
    expect(direct).toMatch(/DaemonConnection\.COMMAND_TIMEOUT_MS/)
    expect(body(conn, '  private async gatedSend<T>(')).toMatch(/meterRemoteWait\(/)
  })

  it('the runtime side: the command gates and admission any frame passes, never for a follower client', () => {
    const rt = src('src/providers/daemon-standalone.ts')
    const at = rt.indexOf('function callRangeBytes(')
    expect(at).toBeGreaterThan(-1)
    const fn = rt.slice(at, rt.indexOf('\n}\n', at))
    expect(fn).toMatch(/origin === 'follower'\) return null/)
    expect(fn).toMatch(/passCommandGates\(/)
    expect(fn).toMatch(/admitCommand\(/)
  })

  it('the reader takes its link (readLink: link(), or a gone pod\'s copy) once per read and hands the link to each range', () => {
    const reader = src('src/core/daemon-file-reader.ts')
    expect(reader).not.toMatch(/inProcessDaemonRuntime/)
    const chunked = body(reader, '  private async readFileRangeBufferOnce(')
    expect(chunked.match(/\breadLink\(/g)?.length).toBe(1)
    expect(chunked.indexOf('this.readLink()')).toBeLessThan(chunked.indexOf('for (;;)'))
    expect(chunked).toMatch(/this\.rangeOnce\(conn,/)
  })
})
