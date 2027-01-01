/**
 * Every Claude Code process gets the Walnut MCP tools, whenever it was started
 * (src/core/sessions/walnut-mcp-mount.ts, ClaudeCodeSession.applySpawnWalnutMount
 * and ensureLiveWalnutMount).
 *
 * 2026-11-10: the mount was decided once, at a session's first spawn, and stored on
 * the record, so Main, the VPs and every lead older than the mount resumed with a
 * record that had none and never got the tools. The class is "a session that was
 * created without the mount": each test starts from one and checks it gets the
 * tools at its next spawn (fresh, resume, fork) or, while it runs, before its next
 * turn, with no restart.
 *
 * ZERO real side effects: mock-claude.mjs under a MockDaemon, stores in a temp dir.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { never } from '../helpers/wall-clock-cures.js'

vi.mock('../../src/constants.js', () => createMockConstants())

// Which hosts' daemons serve `walnut mcp-server` (capability walnut-mcp-v1).
const serving = { on: true }
/** What starting the server beside the session gives (walnut-mount-probe.ts); null: a host that cannot be asked. */
const beside: { starts: boolean | null; asked: number; gate: Promise<void> | null } = { starts: null, asked: 0, gate: null }
vi.mock('../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<typeof import('../../src/providers/daemon-connection.js')>()),
  getConnectedDaemonConnection: () => ({
    hasCapability: (cap: string) => serving.on && (cap === 'walnut-mcp-v1' || (cap === 'host-script-v1' && beside.starts !== null)),
    daemonDir: '/daemon-dir',
    send: async () => {
      beside.asked++
      await beside.gate
      return beside.starts ? { ok: true, code: 0, stdout: 'walnut-start-check\n{"jsonrpc":"2.0","id":1,"result":{}}\n' } : { ok: true, code: null, stdout: 'walnut-start-check\n', timedOut: true }
    },
  }),
}))

// The hub's mount as this install builds it (profiles.ts walnutMcpProfile); null: the real one, which
// under a test runner names no entry of its own.
const hubNow: { server: import('../../src/core/types.js').SessionMcpServer | null } = { server: null }
vi.mock('../../src/core/sessions/profiles.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/sessions/profiles.js')>()
  return { ...real, walnutMcpProfile: (o?: Parameters<typeof real.walnutMcpProfile>[0]) => hubNow.server ? { mcpServers: { walnut: { ...hubNow.server } } } : real.walnutMcpProfile(o) }
})

import { ClaudeCodeSession, LIVE_MOUNT_LINE_WAIT_MS } from '../../src/providers/claude-code-session.js'
import { WalnutMountRecovery } from '../../src/providers/walnut-mount-recovery.js'
import { readFileSync } from 'node:fs'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { hostWalnutMcpServer } from '../../src/core/sessions/walnut-mcp-mount.js'
import type { SessionProfile } from '../../src/core/types.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
let daemon: MockDaemon

async function waitUntil(pred: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function newSession(taskId: string): ClaudeCodeSession {
  const s = new ClaudeCodeSession(taskId, 'proj', MOCK_CLI)
  s._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
  return s
}

/** Spawn and return the `--mcp-config` the daemon was asked to start with (parsed), or null. */
async function spawnMcpConfig(
  taskId: string,
  opts: { profile?: SessionProfile; resume?: string; fork?: boolean; message?: string } = {},
): Promise<{ config: { mcpServers: Record<string, unknown> } | null; session: ClaudeCodeSession }> {
  const session = newSession(taskId)
  session.send(
    opts.message ?? 'hello', WALNUT_HOME, opts.resume, 'bypass', undefined, undefined,
    undefined, undefined, opts.fork, undefined, undefined, undefined, undefined, undefined,
    opts.profile ? { profile: opts.profile } : undefined,
  )
  await session.awaitSpawn().catch(() => {})
  let entry: { payload: Record<string, unknown> } | undefined
  await waitUntil(() => {
    entry = daemon.getCommandHistoryFor('start')[0]
    return !!entry
  }, 8000, 'start command')
  const args = entry!.payload.args as string[]
  const at = args.indexOf('--mcp-config')
  return { config: at >= 0 ? JSON.parse(args[at + 1]!) : null, session }
}

/**
 * The host mount as spawned: hostWalnutMcpServer, and the names of the session's tool lists in its env
 * (core/sessions/tool-listing-key.ts), so a new session starts with the host's list of one of them.
 */
function expectHostMount(walnut: unknown): void {
  const { env, ...server } = walnut as { env?: Record<string, string> }
  expect(server).toEqual(hostWalnutMcpServer())
  expect(env).toEqual({ WALNUT_MCP_LISTING: expect.stringMatching(/^[0-9a-f]{16}(,[0-9a-f]{16})*$/) })
}

beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })

beforeEach(async () => {
  await endKeptWork()
  serving.on = true
  hubNow.server = null
  bus.clear()
  daemon.clearCommandHistory()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  const [db, tracker] = await Promise.all([import('../../src/core/session-db.js'), import('../../src/core/session-tracker.js')])
  db.closeDb()
  tracker._resetSessionTrackerForTesting()
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('a session created without the Walnut mount gets it at its next spawn', () => {
  it('a fresh spawn with no profile gets the host mount, and the record keeps no profile', async () => {
    const { config, session } = await spawnMcpConfig('t-fresh')
    expectHostMount(config?.mcpServers.walnut)
    expect(session.requestedMcpServers).toContain('walnut')
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    const record = await getSessionByClaudeId(session.sessionId!)
    expect(record?.profile?.mcpServers?.walnut).toBeUndefined()
    await session.gracefulStop(true).catch(() => {})
  })

  it('a cold resume of a session with no profile (Main, a VP, an old lead) gets it', async () => {
    const { config, session } = await spawnMcpConfig('t-resume', { resume: '11111111-2222-4333-8444-555555555555' })
    expectHostMount(config?.mcpServers.walnut)
    await session.gracefulStop(true).catch(() => {})
  })

  it('a fork gets it too', async () => {
    const { config, session } = await spawnMcpConfig('t-fork', { resume: '11111111-2222-4333-8444-666666666666', fork: true })
    expectHostMount(config?.mcpServers.walnut)
    await session.gracefulStop(true).catch(() => {})
  })

  it('a caller\'s own profile keeps its own choice: never doubled, never added to', async () => {
    const own: SessionProfile = { mcpServers: { other: { command: 'o' } } }
    const a = await spawnMcpConfig('t-own', { profile: own })
    expect(Object.keys(a.config?.mcpServers ?? {})).toEqual(['other'])
    await a.session.gracefulStop(true).catch(() => {})
    daemon.clearCommandHistory()
    const hub: SessionProfile = { mcpServers: { walnut: { command: 'hub', args: ['mcp'] } } }
    const b = await spawnMcpConfig('t-hub', { profile: hub })
    expect(b.config?.mcpServers.walnut).toEqual({ command: 'hub', args: ['mcp'] })
    await b.session.gracefulStop(true).catch(() => {})
  })

  it('a daemon without the server: no mount', async () => {
    serving.on = false
    const { config, session } = await spawnMcpConfig('t-old-daemon')
    expect(config).toBeNull()
    await session.gracefulStop(true).catch(() => {})
  })
})

/**
 * The class: whoever starts the process, its MCP server knows the names of its tool lists. 2026-12-17
 * to 12-24 the starts a host's own server makes named none (host-port.ts answered null), and every
 * test here started as the leader does: no new session on any host began with the host's kept list.
 */
describe('a start through the host\'s own server names the session\'s tool lists as the leader\'s start does', () => {
  it('the names of the leader\'s bundle are in the mount the host spawns with', async () => {
    const { sessionPort, installSessionPort } = await import('../../src/core/sessions/session-port.js')
    const { createHostSessionPort, StartBundles } = await import('../../src/core/session-channel/host-port.js')
    const { startBundle } = await import('../../src/providers/host-start-bundle.js')
    const leader = sessionPort()
    // What the leader sends for this start, and what its own spawn of the task would name.
    const bundle = JSON.parse(JSON.stringify(await startBundle({ taskId: 't-host-start', message: 'hello' } as Parameters<typeof startBundle>[0]))) as Awaited<ReturnType<typeof startBundle>>
    const own = await spawnMcpConfig('t-host-start')
    const named = (c: typeof own.config) => (c!.mcpServers.walnut as { env: Record<string, string> }).env.WALNUT_MCP_LISTING
    await own.session.gracefulStop(true).catch(() => {})
    daemon.clearCommandHistory()
    const bundles = new StartBundles()
    installSessionPort(createHostSessionPort({ hostKey: 'marina-box', bundles, api: async () => null, base: leader }))
    try {
      bundles.put('start-1', 't-host-start', bundle)
      const { config, session } = await bundles.run('start-1', () => spawnMcpConfig('t-host-start'))
      expectHostMount(config?.mcpServers.walnut)
      expect(named(config)).toBe(named(own.config))
      await session.gracefulStop(true).catch(() => {})
    } finally { installSessionPort(leader) }
    // Two starts, the first of a run alone loading every module: 15 s was not enough on a busy host.
  }, 60_000)
})

describe('a RUNNING process without the mount gets it before its next turn, with no restart', () => {
  it('mcp_set_servers goes out before the line of the next turn, once, and the process is the same', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    serving.on = false // started before the mount existed
    const { config, session } = await spawnMcpConfig('t-live', { message: 'snapshot-clean-turn:one' })
    expect(config).toBeNull()
    await waitUntil(() => results >= 1, 15000, 'first result')
    expect(session.requestedMcpServers).not.toContain('walnut')
    const pid = session.pid
    const setServers = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))
    serving.on = true // the host's daemon now serves it
    expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
    // The ack came back before the turn's line was written.
    expect(setServers()).toHaveLength(1)
    const order = daemon.getCommandHistory().map((e) => e.cmd)
    expect(order.lastIndexOf('sendRaw')).toBeLessThan(order.lastIndexOf('send'))
    expect(session.requestedMcpServers).toContain('walnut')
    await waitUntil(() => results >= 2, 15000, 'second result')
    expect(session.pid).toBe(pid)
    expect(await session.writeMessage('snapshot-clean-turn:three')).toBe(true)
    await waitUntil(() => results >= 3, 15000, 'third result')
    expect(setServers()).toHaveLength(1)
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)

  // 2026-11-11 on prod: four sessions whose record's profile named the mount ran a
  // process without it (init: blocked), and the live mount skipped them as "requested".
  it('a process whose init did not list walnut gets it, though its profile names it; once', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    process.env.MOCK_CLAUDE_MCP_ABSENT = 'walnut'
    try {
      const profile: SessionProfile = { mcpServers: { walnut: hostWalnutMcpServer() } }
      const { config, session } = await spawnMcpConfig('t-live-blocked', { profile, message: 'snapshot-clean-turn:one' })
      // The profile's own mount, with the names of its tool lists as an ordinary session's has (it starts with the
      // host's last list while the leader cannot answer).
      expect(config?.mcpServers.walnut).toMatchObject(hostWalnutMcpServer())
      expect(Object.keys(config?.mcpServers ?? {})).toEqual(['walnut'])
      await waitUntil(() => results >= 1, 15000, 'first result')
      const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
      let verdict: string | undefined
      for (let i = 0; i < 100 && verdict !== 'blocked'; i++) {
        verdict = (await getSessionByClaudeId(session.sessionId!))?.mcpMountStatus?.walnut
        if (verdict !== 'blocked') await new Promise((r) => setTimeout(r, 30))
      }
      expect(verdict).toBe('blocked')
      const setServers = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))
      expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
      expect(setServers()).toHaveLength(1)
      expect(JSON.stringify(setServers()[0]!.payload)).toContain('mcp-server')
      await waitUntil(() => results >= 2, 15000, 'second result')
      expect(await session.writeMessage('snapshot-clean-turn:three')).toBe(true)
      await waitUntil(() => results >= 3, 15000, 'third result')
      expect(setServers()).toHaveLength(1)
      await session.gracefulStop(true).catch(() => {})
    } finally {
      delete process.env.MOCK_CLAUDE_MCP_ABSENT
    }
  }, 60_000)

  // 2026-11-11: three of them were fed only by their daemon's same-host delivery,
  // which never passes writeMessage, so the mount must also go out at a turn end.
  it('a turn end gives the mount, with no message from the server, so a turn the host delivers has it', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    process.env.MOCK_CLAUDE_MCP_ABSENT = 'walnut'
    try {
      const profile: SessionProfile = { mcpServers: { walnut: hostWalnutMcpServer() } }
      const { session } = await spawnMcpConfig('t-turn-end', { profile, message: 'snapshot-clean-turn:one' })
      await waitUntil(() => results >= 1, 15000, 'first result')
      const setServers = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))
      // The turn's own init said blocked, so its end sends the mount: no writeMessage here.
      await waitUntil(() => setServers().length >= 1, 8000, 'mcp_set_servers at turn end')
      expect(setServers()).toHaveLength(1)
      expect(session.requestedMcpServers).toContain('walnut')
      await session.gracefulStop(true).catch(() => {})
    } finally {
      delete process.env.MOCK_CLAUDE_MCP_ABSENT
    }
  }, 60_000)

  it('a process that lists walnut in its init is never asked again', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const { session } = await spawnMcpConfig('t-live-has', { message: 'snapshot-clean-turn:one' })
    await waitUntil(() => results >= 1, 15000, 'first result')
    expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
    await waitUntil(() => results >= 2, 15000, 'second result')
    expect(daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))).toHaveLength(0)
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)

  it('two writers while the mount request is out: one request, both wait for it, lines go out in order', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    serving.on = false
    const { session } = await spawnMcpConfig('t-live-order', { message: 'snapshot-clean-turn:one' })
    await waitUntil(() => results >= 1, 15000, 'first result')
    serving.on = true
    daemon.clearCommandHistory()
    const [a, b] = await Promise.all([
      session.writeMessage('snapshot-clean-turn:first'),
      session.writeMessage('snapshot-clean-turn:second'),
    ])
    expect(a && b).toBe(true)
    const history = daemon.getCommandHistory()
    const raws = history.filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))
    expect(raws).toHaveLength(1)
    const sends = history.filter((e) => e.cmd === 'send').map((e) => JSON.stringify(e.payload))
    expect(sends).toHaveLength(2)
    expect(sends[0]).toContain('first')
    expect(sends[1]).toContain('second')
    expect(history.indexOf(raws[0])).toBeLessThan(history.findIndex((e) => e.cmd === 'send'))
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)

  // 2026-11-11 on prod: right after a dev host's daemon restarted, the mount request's answer
  // never came, and a person's message waited the request's whole 15 s timeout before it was
  // written (2026-11-11: sends to a quiet session took up to 59 s).
  it('a mount request that is never answered holds the line at most LIVE_MOUNT_LINE_WAIT_MS', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    serving.on = false
    const { session } = await spawnMcpConfig('t-live-silent', { message: 'snapshot-clean-turn:one' })
    await waitUntil(() => results >= 1, 15000, 'first result')
    serving.on = true
    // The CLI never answers the mount (its answer is lost), and here the request never even times
    // out: only the line's own wait lets the messages go.
    const internals = session as unknown as { readControlPayloadWithRequest: (...a: unknown[]) => Promise<unknown> }
    const real = internals.readControlPayloadWithRequest.bind(session)
    let asked = 0
    internals.readControlPayloadWithRequest = (id: unknown, req: unknown, ...rest: unknown[]) => {
      if ((req as { subtype?: string })?.subtype !== 'mcp_set_servers') return real(id, req, ...rest)
      asked++
      return never()
    }
    daemon.clearCommandHistory()
    const t0 = Date.now()
    const [a, b] = await Promise.all([
      session.writeMessage('snapshot-clean-turn:first'),
      session.writeMessage('snapshot-clean-turn:second'),
    ])
    const waited = Date.now() - t0
    expect(a && b).toBe(true)
    expect(asked).toBe(1)
    expect(waited).toBeGreaterThanOrEqual(LIVE_MOUNT_LINE_WAIT_MS - 50)
    // Both lines went out, in the order they came.
    const sends = daemon.getCommandHistory().filter((e) => e.cmd === 'send').map((e) => JSON.stringify(e.payload))
    expect(sends).toHaveLength(2)
    expect(sends[0]).toContain('first')
    expect(sends[1]).toContain('second')
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)
})

// 2026-11-25 audit: Main resumed with all 119 Walnut tools gone ("MCP server disconnected") and
// usage_watch had no row. The runner asks Claude Code at each turn end (usage-watch/mount-watch.ts).
describe('a process whose Walnut MCP server is gone is counted once per drop', () => {
  it('failed at a turn end: one tools_gone row; still failed: no second; connected, then failed again: a second', async () => {
    const { setUsageWatchFile, closeUsageWatchStore, readToolErrors } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting, flushUsage } = await import('../../src/core/usage-watch/record.js')
    setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true, Date.now() - 60_000)
    const statusFile = path.join(WALNUT_HOME, 'mcp-status.txt')
    await fsp.writeFile(statusFile, 'walnut=failed')
    process.env.MOCK_CLAUDE_MCP_STATUS = statusFile
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const gone = () => { flushUsage(); return readToolErrors({ since: 0, limit: 20 }).filter((r) => r.code === 'tools_gone') }
    const asked = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_status')).length
    // Asked at every turn end here; the gap between asks has its own case below.
    const gap = ClaudeCodeSession.TURN_END_MOUNT_GAP_MS
    ClaudeCodeSession.TURN_END_MOUNT_GAP_MS = 0
    try {
      const { session } = await spawnMcpConfig('t-mount-gone', { message: 'snapshot-clean-turn:one' })
      await waitUntil(() => results >= 1, 15000, 'first result')
      await waitUntil(() => gone().length >= 1, 8000, 'tools_gone row')
      expect(gone()).toEqual([expect.objectContaining({ sid: session.sessionId, op: 'tools/list', client: 'mcp', taskId: 't-mount-gone' })])
      expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
      await waitUntil(() => results >= 2 && asked() >= 2, 15000, 'second turn end asked')
      await fsp.writeFile(statusFile, 'walnut=connected')
      expect(await session.writeMessage('snapshot-clean-turn:three')).toBe(true)
      await waitUntil(() => results >= 3 && asked() >= 3, 15000, 'third turn end asked')
      // Seen connected: the recovery (walnut-mount-recovery.ts) asks too, so the count alone is not this turn end's answer.
      await waitUntil(() => (session as unknown as { _walnutMountSeen?: { told?: boolean } })._walnutMountSeen?.told !== true, 15000, 'the mount seen connected')
      expect(gone()).toHaveLength(1)
      await fsp.writeFile(statusFile, 'walnut=failed')
      expect(await session.writeMessage('snapshot-clean-turn:four')).toBe(true)
      await waitUntil(() => gone().length >= 2, 15000, 'second drop counted')
      await session.gracefulStop(true).catch(() => {})
    } finally {
      ClaudeCodeSession.TURN_END_MOUNT_GAP_MS = gap
      delete process.env.MOCK_CLAUDE_MCP_STATUS
      closeUsageWatchStore()
      setUsageWatchFile(null)
      _resetUsageRecorderForTesting(false)
    }
  }, 60_000)

  // The answer names every tool (10 KB and more) and lands in the stream file: one ask per process
  // at its first turn end, then at most every TURN_END_MOUNT_GAP_MS (2026-11-25 review).
  it('one process is asked at its first turn end, not again within the gap; connected with no tool is a drop', async () => {
    const { setUsageWatchFile, closeUsageWatchStore, readToolErrors } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting, flushUsage } = await import('../../src/core/usage-watch/record.js')
    setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true, Date.now() - 60_000)
    process.env.MOCK_CLAUDE_MCP_STATUS = 'walnut=connected:0'
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const asked = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_status')).length
    const gone = () => { flushUsage(); return readToolErrors({ since: 0, limit: 20 }).filter((r) => r.code === 'tools_gone') }
    try {
      const { session } = await spawnMcpConfig('t-mount-gap', { message: 'snapshot-clean-turn:one' })
      await waitUntil(() => results >= 1 && gone().length >= 1, 15000, 'first turn end asked and judged')
      expect(asked()).toBe(1)
      for (const [i, m] of ['two', 'three'].entries()) {
        expect(await session.writeMessage(`snapshot-clean-turn:${m}`)).toBe(true)
        await waitUntil(() => results >= i + 2, 15000, `turn ${m}`)
      }
      // One link carries both, in order: an ask at turn two's end would be in before turn three's line.
      expect(asked()).toBe(1)
      expect(gone()).toHaveLength(1)
      await session.gracefulStop(true).catch(() => {})
    } finally {
      delete process.env.MOCK_CLAUDE_MCP_STATUS
      closeUsageWatchStore()
      setUsageWatchFile(null)
      _resetUsageRecorderForTesting(false)
    }
  }, 60_000)

  // 2026-11-25 review: the ask's time was taken when it went out, so a first answer that failed
  // (a busy CLI, a timeout) used up the check for the whole gap.
  it('a first ask that got no usable answer is asked again at the next turn end', async () => {
    const { setUsageWatchFile, closeUsageWatchStore, readToolErrors } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting, flushUsage } = await import('../../src/core/usage-watch/record.js')
    setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true, Date.now() - 60_000)
    process.env.MOCK_CLAUDE_MCP_STATUS = 'walnut=failed'
    process.env.MOCK_CLAUDE_MCP_STATUS_FAIL_FIRST = '1'
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const asked = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_status')).length
    const gone = () => { flushUsage(); return readToolErrors({ since: 0, limit: 20 }).filter((r) => r.code === 'tools_gone') }
    try {
      const { session } = await spawnMcpConfig('t-mount-retry', { message: 'snapshot-clean-turn:one' })
      await waitUntil(() => results >= 1 && asked() >= 1, 15000, 'first ask')
      expect(gone()).toEqual([])
      expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
      await waitUntil(() => gone().length >= 1, 15000, 'second ask judged')
      expect(asked()).toBe(2)
      await session.gracefulStop(true).catch(() => {})
    } finally {
      delete process.env.MOCK_CLAUDE_MCP_STATUS
      delete process.env.MOCK_CLAUDE_MCP_STATUS_FAIL_FIRST
      closeUsageWatchStore()
      setUsageWatchFile(null)
      _resetUsageRecorderForTesting(false)
    }
  }, 60_000)

  it('a healthy mount is asked and counts nothing', async () => {
    const { setUsageWatchFile, closeUsageWatchStore, readToolErrors } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting, flushUsage } = await import('../../src/core/usage-watch/record.js')
    setUsageWatchFile(path.join(WALNUT_HOME, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true, Date.now() - 60_000)
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    try {
      const { session } = await spawnMcpConfig('t-mount-up', { message: 'snapshot-clean-turn:one' })
      await waitUntil(() => results >= 1, 15000, 'first result')
      await waitUntil(() => daemon.getCommandHistory().some((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_status')), 8000, 'mcp_status asked')
      flushUsage()
      expect(readToolErrors({ since: 0, limit: 20 })).toEqual([])
      await session.gracefulStop(true).catch(() => {})
    } finally {
      closeUsageWatchStore()
      setUsageWatchFile(null)
      _resetUsageRecorderForTesting(false)
    }
  }, 60_000)
})

/**
 * Class guard: nothing a person's line waits on before it is written is unbounded or long.
 * Every `await` in writeMessage ahead of the transport's write is listed here with the
 * bound it carries; a new one fails until it is listed, with a bound of a couple of seconds.
 */
describe('class guard: a line waits on no side request before its write for more than a moment', () => {
  const BOUNDED_WAITS: Record<string, string> = {
    // The person's own Stop in flight: its ack (INTERRUPT_ACK_TIMEOUT_MS), else the process stop.
    'await this._interruptPromise': 'an interrupt the person asked for, not a side request',
    'await sessionPort().recovery.loadSessionStop()': 'a module load (the session port), no I/O after the first',
    'await sessionStops.fence(this.claudeSessionId!)': 'one read of the local session record, no host',
    'await this.liveMountBeforeLine()': 'LIVE_MOUNT_LINE_WAIT_MS',
  }
  it('every await in writeMessage before transport.writeMessage is listed and bounded', () => {
    const src = readFileSync(path.resolve(import.meta.dirname, '../../src/providers/claude-code-session.ts'), 'utf8')
    const start = src.indexOf('  async writeMessage(message: string')
    expect(start).toBeGreaterThan(0)
    const end = src.indexOf('await transport.writeMessage(message', start)
    expect(end).toBeGreaterThan(start)
    const awaits = [...src.slice(start, end).matchAll(/await [^\n;]+/g)].map((m) => m[0].trim())
    expect(awaits).toEqual(Object.keys(BOUNDED_WAITS))
    expect(LIVE_MOUNT_LINE_WAIT_MS).toBeLessThanOrEqual(3_000)
  })
})

// 2026-11-24 and 25: Main's record named the hub mount of a deploy stage that a later deploy removed (a
// Main AI chat's, one of about 2026-10-11). Every resume replayed it, it did not start (ENOENT), and the
// session ran with none of its Walnut tools; nothing counted it.
describe('a hub mount its record kept names this install at every spawn, and real use counts each start', () => {
  const STAGE = {
    command: path.join(os.tmpdir(), 'open-walnut-stage.1795620328.48485', 'dist-bin', 'walnut-darwin-arm64'),
    args: ['/$bunfs/root/walnut', 'mcp'], env: { WALNUT_MCP_ROLE: 'org' },
  }
  const NOW = { command: process.execPath, args: [path.resolve(import.meta.dirname, '../../src/cli.ts'), 'mcp'] }
  const mainProfile = (): SessionProfile => ({ systemPrompt: 'persona', systemPromptMode: 'append', mcpServers: { walnut: { ...STAGE } } })
  let usageDir = ''

  beforeEach(async () => {
    const { setUsageWatchFile } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting } = await import('../../src/core/usage-watch/record.js')
    usageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mount-use-'))
    setUsageWatchFile(path.join(usageDir, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true)
  })
  afterEach(async () => {
    await endKeptWork()
    const { closeUsageWatchStore, setUsageWatchFile } = await import('../../src/core/usage-watch/store.js')
    const { _resetUsageRecorderForTesting } = await import('../../src/core/usage-watch/record.js')
    closeUsageWatchStore()
    setUsageWatchFile(null)
    _resetUsageRecorderForTesting(false)
    await fsp.rm(usageDir, { recursive: true, force: true })
  })

  const waits = { LOOK_MS: WalnutMountRecovery.LOOK_MS, WAITS_MS: WalnutMountRecovery.WAITS_MS, AGAIN_MS: WalnutMountRecovery.AGAIN_MS }
  afterEach(() => { Object.assign(WalnutMountRecovery, waits) })
  /** The tries that bring a server back (walnut-mount-recovery.ts) come one after another, so one that stays down is told within the test. */
  const quickTries = () => { WalnutMountRecovery.LOOK_MS = 50; WalnutMountRecovery.WAITS_MS = [50]; WalnutMountRecovery.AGAIN_MS = 50 }

  async function verdictOf(session: ClaudeCodeSession): Promise<string | undefined> {
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    return (await getSessionByClaudeId(session.sessionId!))?.mcpMountStatus?.walnut
  }

  /** Two turns; the CLI announces itself (init) at each one's start, as the real one does. */
  async function twoTurns(taskId: string, resume: string): Promise<ClaudeCodeSession> {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const { session } = await spawnMcpConfig(taskId, { profile: mainProfile(), resume, message: 'big-context-turn:20000' })
    await waitUntil(() => results >= 1, 15000, 'first result')
    expect(await session.writeMessage('big-context-turn:20000')).toBe(true)
    await waitUntil(() => results >= 2, 15000, 'second result')
    return session
  }

  it('Main\'s resume names this install with its role, its Walnut tools come up, and the start counts once', async () => {
    hubNow.server = NOW
    const { config, session } = await spawnMcpConfig('t-main', { profile: mainProfile(), resume: '11111111-2222-4333-8444-777777777777' })
    expect(config?.mcpServers.walnut).toEqual({ ...NOW, env: { WALNUT_MCP_ROLE: 'org' } })
    let verdict: string | undefined
    await waitUntil(() => { void verdictOf(session).then((v) => { verdict = v }); return verdict === 'connected' }, 8000, 'connected mount')
    await session.gracefulStop(true).catch(() => {})
    daemon.clearCommandHistory()
    // Every turn's init says the same of the same process: one start, one call.
    const again = await twoTurns('t-main-turns', '11111111-2222-4333-8444-999999999999')
    const { flushUsage, MOUNT_OP } = await import('../../src/core/usage-watch/record.js')
    const { readHours } = await import('../../src/core/usage-watch/store.js')
    flushUsage()
    const rows = readHours(0, { kind: 'op', name: MOUNT_OP })
    expect(rows.reduce((n, r) => n + r.agg.calls, 0)).toBe(2)
    expect(rows.reduce((n, r) => n + r.agg.errors, 0)).toBe(0)
    await again.gracefulStop(true).catch(() => {})
  }, 60_000)

  it('a mount that does not start is Walnut\'s own fault: it rings once a process and is kept by session', async () => {
    quickTries()
    // This install names no entry of its own (only the bare command on PATH): the record's is kept.
    const { addObserveTap } = await import('../../src/core/observability/metrics.js')
    const rang: string[] = []
    const off = addObserveTap((name, _v, labels) => { if (name === 'usage.op.mount_failed') rang.push(labels?.op ?? '') })
    try {
      const session = await twoTurns('t-main-gone', '11111111-2222-4333-8444-888888888888')
      expect(daemon.getCommandHistoryFor('start')[0]).toBeTruthy()
      let verdict: string | undefined
      await waitUntil(() => { void verdictOf(session).then((v) => { verdict = v }); return verdict !== undefined }, 8000, 'a mount verdict')
      const { flushUsage, MOUNT_OP } = await import('../../src/core/usage-watch/record.js')
      const { readToolErrors } = await import('../../src/core/usage-watch/store.js')
      await waitUntil(() => rang.length > 0, 15_000, 'the failed start told after its tries')
      flushUsage()
      expect(rang).toEqual([MOUNT_OP])
      // One row: the turn end's check (mount-watch.ts) counts no drop of a mount that never started.
      expect(readToolErrors({ since: 0 })).toEqual([expect.objectContaining({ sid: session.sessionId, taskId: 't-main-gone', op: MOUNT_OP, code: 'mount_failed', client: 'mcp', host: 'local' })])
      await session.gracefulStop(true).catch(() => {})
    } finally { off() }
  }, 60_000)

  it('a mount still starting at every init and gone at the turn end never started: counted as its start, not as a drop', async () => {
    quickTries()
    const { addObserveTap } = await import('../../src/core/observability/metrics.js')
    const rang: string[] = []
    const off = addObserveTap((name, _v, labels) => { if (name === 'usage.op.mount_failed') rang.push(labels?.op ?? '') })
    process.env.MOCK_CLAUDE_MCP_INIT_PENDING = '1'
    try {
      const session = await twoTurns('t-main-slow', '11111111-2222-4333-8444-bbbbbbbbbbbb')
      const { flushUsage, MOUNT_OP } = await import('../../src/core/usage-watch/record.js')
      const { readToolErrors } = await import('../../src/core/usage-watch/store.js')
      await waitUntil(() => rang.length > 0, 8000, 'the mount alarm counter')
      flushUsage()
      expect(rang).toEqual([MOUNT_OP])
      expect(readToolErrors({ since: 0 }).map((r) => `${r.op}:${r.code}`)).toEqual([`${MOUNT_OP}:mount_failed`])
      await session.gracefulStop(true).catch(() => {})
    } finally {
      off()
      delete process.env.MOCK_CLAUDE_MCP_INIT_PENDING
    }
  }, 60_000)

  it('a first turn whose server did not start gets its tools while it runs: no failed start is counted', async () => {
    const { addObserveTap } = await import('../../src/core/observability/metrics.js')
    const { flushUsage, MOUNT_OP } = await import('../../src/core/usage-watch/record.js')
    const { readHours, readToolErrors } = await import('../../src/core/usage-watch/store.js')
    hubNow.server = NOW
    const end = path.join(usageDir, 'turn-may-end')
    for (const pending of ['', '1']) {
      await fsp.rm(end, { force: true })
      daemon.clearCommandHistory()
      const rang: string[] = []
      const off = addObserveTap((name, _v, labels) => { if (name === 'usage.op.mount_failed') rang.push(labels?.op ?? '') })
      process.env.MOCK_CLAUDE_MCP_FAIL_STARTS = '1'
      if (pending) process.env.MOCK_CLAUDE_MCP_INIT_PENDING = pending
      const look = WalnutMountRecovery.LOOK_MS
      WalnutMountRecovery.LOOK_MS = 50
      let results = 0
      const sub = `turn-${pending}`
      bus.subscribe(sub, (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
      try {
        const { session } = await spawnMcpConfig(`t-first-turn${pending}`, { profile: mainProfile(), resume: `11111111-2222-4333-8444-cccccccccc0${pending || '0'}`, message: `snapshot-long-turn:30000 until:${end}` })
        const restarted = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_reconnect')).length
        let verdict: string | undefined
        await waitUntil(() => { void verdictOf(session).then((v) => { verdict = v }); return restarted() > 0 && verdict === 'connected' }, 15_000, 'the tools back')
        // The turn that began without them is the one still running.
        expect(results).toBe(0)
        expect(restarted()).toBe(1)
        await fsp.writeFile(end, '')
        await waitUntil(() => results >= 1, 15_000, 'the turn\'s end')
        flushUsage()
        expect(rang).toEqual([])
        expect(readToolErrors({ since: 0 })).toEqual([])
        await session.gracefulStop(true).catch(() => {})
      } finally {
        off()
        bus.unsubscribe(sub)
        WalnutMountRecovery.LOOK_MS = look
        delete process.env.MOCK_CLAUDE_MCP_FAIL_STARTS
        delete process.env.MOCK_CLAUDE_MCP_INIT_PENDING
      }
    }
    // Each of the two starts counts once, as one that worked.
    expect(readHours(0, { kind: 'op', name: MOUNT_OP }).reduce((n, r) => n + r.agg.calls, 0)).toBe(2)
  }, 60_000)

  it('a server that does not start beside the session is not asked of it, which would read no line meanwhile; once it does, the running turn gets its tools', async () => {
    hubNow.server = NOW
    quickTries()
    const end = path.join(usageDir, 'probed-turn-may-end')
    process.env.MOCK_CLAUDE_MCP_FAIL_STARTS = '1'
    Object.assign(beside, { starts: false, asked: 0 })
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    try {
      const { session } = await spawnMcpConfig('t-probed', { profile: mainProfile(), resume: '11111111-2222-4333-8444-dddddddddddd', message: `snapshot-long-turn:30000 until:${end}` })
      const restarts = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && /mcp_reconnect|mcp_set_servers/.test(JSON.stringify(e.payload))).length
      // Both ways of a restart (a reconnect, then the mount this install has now) came and were held back.
      await waitUntil(() => beside.asked >= 2, 15_000, 'two tries')
      expect(restarts()).toBe(0)
      beside.starts = true
      let verdict: string | undefined
      await waitUntil(() => { void verdictOf(session).then((v) => { verdict = v }); return verdict === 'connected' }, 15_000, 'the tools back')
      expect(restarts()).toBe(1)
      expect(results).toBe(0)
      await fsp.writeFile(end, '')
      await waitUntil(() => results >= 1, 15_000, 'the turn\'s end')
      await session.gracefulStop(true).catch(() => {})
    } finally {
      Object.assign(beside, { starts: null, asked: 0 })
      delete process.env.MOCK_CLAUDE_MCP_FAIL_STARTS
    }
  }, 60_000)

  it('a message sent while a failed server is tried beside the session asks for one restart of it, not two', async () => {
    hubNow.server = NOW
    quickTries()
    process.env.MOCK_CLAUDE_MCP_FAIL_STARTS = '1'
    Object.assign(beside, { starts: false, asked: 0 })
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    try {
      const { session } = await spawnMcpConfig('t-one-restart', { profile: mainProfile(), resume: '11111111-2222-4333-8444-dddddddddd01', message: 'big-context-turn:20000' })
      await waitUntil(() => results >= 1 && beside.asked >= 1, 15_000, 'the first turn, with no tools')
      // Every try from here waits at the same gate, then all go on at once.
      let open = () => {}
      beside.gate = new Promise<void>((resolve) => { open = resolve })
      beside.asked = 0
      await waitUntil(() => beside.asked >= 1, 15_000, 'a try out')
      const wrote = session.writeMessage('big-context-turn:20000')
      const priv = session as unknown as { reconnectWalnutServer(pid: number, why: string): Promise<boolean> }
      const again = priv.reconnectWalnutServer(session.pid!, 'asked beside it')
      beside.starts = true
      open()
      await Promise.all([wrote, again])
      let verdict: string | undefined
      await waitUntil(() => { void verdictOf(session).then((v) => { verdict = v }); return verdict === 'connected' }, 15_000, 'the tools back')
      expect(daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && /mcp_reconnect|mcp_set_servers/.test(JSON.stringify(e.payload)))).toHaveLength(1)
      await session.gracefulStop(true).catch(() => {})
    } finally {
      Object.assign(beside, { starts: null, asked: 0, gate: null })
      delete process.env.MOCK_CLAUDE_MCP_FAIL_STARTS
    }
  }, 60_000)

  it('a process attached after a server restart whose turn runs without its tools is followed again', async () => {
    WalnutMountRecovery.LOOK_MS = 60_000
    for (const [verdict, status, followed] of [['failed', 'running', true], ['pending', 'running', true], ['connected', 'running', false], ['failed', 'idle', false]] as const) {
      const session = await ClaudeCodeSession.attachToExisting({
        claudeSessionId: `11111111-2222-4333-8444-eeeeeeeeeee${verdict.length % 10}`, taskId: 't-attached', project: 'proj', pid: process.pid, process_status: status,
        mcpMountStatus: { walnut: verdict },
      } as unknown as import('../../src/core/types.js').SessionRecord, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
      const recovery = (session as unknown as { _walnutMountRecovery: WalnutMountRecovery })._walnutMountRecovery
      expect(recovery.active, `${verdict} ${status}`).toBe(followed)
      session.detach()
      expect(recovery.active).toBe(false)
    }
  }, 60_000)

  it('a running process whose mount did not start is given this install\'s before its next turn, with no restart', async () => {
    let results = 0
    bus.subscribe('test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results++ }, { global: true })
    const { config, session } = await spawnMcpConfig('t-main-live', { profile: mainProfile(), resume: '11111111-2222-4333-8444-aaaaaaaaaaaa', message: 'big-context-turn:20000' })
    expect(config?.mcpServers.walnut).toEqual(STAGE)
    // A deploy came while it ran: the install that answers now has an entry of its own.
    hubNow.server = NOW
    const pid = session.pid
    await waitUntil(() => results >= 1, 15000, 'first result')
    const setServers = () => daemon.getCommandHistory().filter((e) => e.cmd === 'sendRaw' && JSON.stringify(e.payload).includes('mcp_set_servers'))
    await waitUntil(() => setServers().length > 0, 8000, 'the live mount')
    expect(setServers()).toHaveLength(1)
    expect(JSON.stringify(setServers()[0]!.payload)).toContain(NOW.args[0]!)
    expect(JSON.stringify(setServers()[0]!.payload)).not.toContain('open-walnut-stage')
    await waitUntil(() => session.requestedMcpServers.includes('walnut'), 8000, 'walnut requested')
    expect(await session.writeMessage('snapshot-clean-turn:two')).toBe(true)
    await waitUntil(() => results >= 2, 15000, 'second result')
    expect(setServers()).toHaveLength(1)
    expect(session.pid).toBe(pid)
    await session.gracefulStop(true).catch(() => {})
  }, 60_000)
})
