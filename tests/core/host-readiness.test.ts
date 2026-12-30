/**
 * Host readiness (src/core/hosts/host-readiness.ts): shaping the daemon's
 * host.preflight answer into user-facing problems, and the per-host probe
 * store (capability gate, one probe at a time, healthy-host throttle).
 * Only the daemon connection is faked.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-readiness'))

import { updateConfig } from '../../src/core/config-manager.js'
import { _setHostsUsedForSessions } from '../../src/core/hosts/host-session-use.js'
import {
  clearHostReadiness,
  getHostReadiness,
  hostReadinessForLaunch,
  hostReadinessForModel,
  recomputeHostReadinessFloors,
  onHostReadinessChange,
  parsePreflight,
  readinessProblems,
  refreshHostReadiness,
  sshTargetText,
  wireHostReadiness,
  type PreflightConnection,
} from '../../src/core/hosts/host-readiness.js'
import { applyClaudeFloor, claudeMissingMessage, claudeNeedsNodeMessage } from '../../src/core/hosts/host-readiness-problems.js'
import { withFixState } from '../../src/core/hosts/host-autofix.js'
import { claudeCliFloorFor, claudeVersionAtLeast } from '../../src/core/hosts/claude-version-floor.js'
import { compilerInstallCommands } from '../../src/core/hosts/compiler-install.js'

// The model these hosts are read against, named: with none in the config it is the newest of the
// catalog, so a new model there (with another floor, or none yet) would change every answer below.
beforeAll(() => updateConfig({ agent: { main_model: 'global.anthropic.claude-opus-5-5' } }))

const INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash'

const NPM_NO_NODE = {
  ok: true,
  claude: { found: true, path: '/home/dev/.local/bin/claude', kind: 'npm', needsNode: true, nodeFound: false, error: 'needs node' },
  compiler: { found: false },
  dtach: { found: false },
}
const READY = {
  ok: true,
  claude: { found: true, path: '/home/dev/.local/bin/claude', kind: 'native', needsNode: false, version: '2.1.280' },
  compiler: { found: true, name: 'gcc' },
  dtach: { found: false },
}

function fakeConn(reply: Record<string, unknown>, caps = ['preflight-v1']) {
  const send = vi.fn(async (_cmd: string) => reply as { ok: boolean })
  const conn: PreflightConnection = { hasCapability: (c) => caps.includes(c), send }
  return { conn, send }
}

beforeEach(() => clearHostReadiness())

describe('parsePreflight + readinessProblems', () => {
  it('npm claude without node, no compiler, no dtach: two lines, each with its command', () => {
    const p = parsePreflight(NPM_NO_NODE)!
    expect(readinessProblems(p)).toEqual([
      { kind: 'claude_needs_node', message: expect.stringContaining('npm build'), commands: [INSTALL] },
      { kind: 'compiler_missing', message: expect.stringContaining('will not survive a disconnect'), commands: compilerInstallCommands({}) },
    ])
  })

  it('a PC whose sessions run in WSL: the line names that Linux, and each command runs from PowerShell into it', () => {
    // A line that names only box-one (not the Linux inside box-one) with a bash command would be read as PowerShell on Windows.
    const p = parsePreflight({ claude: { found: false }, compiler: { found: false }, dtach: { found: false }, packageManager: 'apt-get', platform: 'linux', wsl: 'Ubuntu' })!
    expect(p.wsl).toBe('Ubuntu')
    expect(readinessProblems(p, { hostLabel: 'box-one' })).toEqual([
      { kind: 'claude_missing', message: "Claude Code is not installed on box-one's Ubuntu (WSL).", commands: ['wsl -d Ubuntu -- bash -lc "curl -fsSL https://claude.ai/install.sh | bash"'] },
      { kind: 'compiler_missing', message: "No C compiler on box-one's Ubuntu (WSL), so its terminals will not survive a disconnect.", commands: ['wsl -d Ubuntu -- bash -lc "sudo apt-get update && sudo apt-get install -y gcc libc6-dev"'] },
    ])
    // A distribution it cannot name: the default one, said as Linux.
    const unnamed = parsePreflight({ claude: { found: false }, compiler: { found: true, name: 'cc' }, dtach: { found: true }, wsl: 'WSL' })!
    expect(readinessProblems(unnamed, { hostLabel: 'box-one' })[0]).toEqual({
      kind: 'claude_missing', message: "Claude Code is not installed on box-one's Linux (WSL).", commands: ['wsl -- bash -lc "curl -fsSL https://claude.ai/install.sh | bash"'],
    })
    // This computer's own banner is never re-worded.
    expect(readinessProblems(unnamed, { local: true })[0]!.commands).toEqual([INSTALL])
    // Signing in runs from this Mac over ssh: never wrapped in wsl.
    const signedOut = parsePreflight({ claude: { found: true, kind: 'native', version: '2.1.312', auth: 'not-logged-in' }, compiler: { found: true, name: 'cc' }, dtach: { found: true }, platform: 'linux', wsl: 'Ubuntu' })!
    expect(readinessProblems(signedOut, { hostLabel: 'box-one', sshTarget: 'box-one' }).map((x) => x.commands)).toEqual([['ssh -t box-one claude']])
    // A failed fix's own command runs in WSL too.
    expect(withFixState(readinessProblems(unnamed, { hostLabel: 'box-one' }), unnamed, undefined, [
      { action: 'install-claude-native', ok: false, finishedAt: 1, text: 'x', command: 'curl -fsSL https://claude.ai/install.sh | bash' },
    ])[0]!.commands).toEqual(['wsl -- bash -lc "curl -fsSL https://claude.ai/install.sh | bash"'])
  })

  it('claude missing', () => {
    const p = parsePreflight({ claude: { found: false }, compiler: { found: true, name: 'cc' }, dtach: { found: false } })!
    expect(readinessProblems(p, { hostLabel: 'Build box' })).toEqual([{ kind: 'claude_missing', message: 'Claude Code is not installed on Build box.', commands: [INSTALL] }])
  })

  it('a ready host has no problems at all (the UI then shows nothing)', () => {
    expect(readinessProblems(parsePreflight(READY)!)).toEqual([])
  })

  it('a missing compiler is no problem once dtach is already there', () => {
    const p = parsePreflight({ ...READY, compiler: { found: false }, dtach: { found: true, path: '/usr/bin/dtach' } })!
    expect(readinessProblems(p)).toEqual([])
  })

  it('a claude that is installed but crashes on --version says so', () => {
    const p = parsePreflight({ ...READY, claude: { ...READY.claude, error: 'claude --version exited with code 1: SyntaxError' } })!
    expect(readinessProblems(p, { hostLabel: 'Build box' })).toEqual([expect.objectContaining({ kind: 'claude_error', message: 'Claude Code did not start on Build box: claude --version exited with code 1: SyntaxError' })])
  })

  it('drops junk fields and rejects an answer with no claude block', () => {
    expect(parsePreflight({ ok: true })).toBeNull()
    expect(parsePreflight({ claude: { found: 'yes', kind: 'weird', path: 7 }, compiler: 'x' })).toEqual({
      claude: { found: false }, compiler: { found: false }, dtach: { found: false },
    })
  })
})

describe('refreshHostReadiness', () => {
  it('stores the shaped answer and notifies', async () => {
    const { conn, send } = fakeConn(NPM_NO_NODE)
    const seen: string[] = []
    const off = onHostReadinessChange((h) => seen.push(h))
    const r = await refreshHostReadiness('devbox', { getConnection: () => conn, now: () => 1000 })
    off()
    // The default context reads config: its model (Opus 5.5, set above) sets the floor.
    expect(send).toHaveBeenCalledWith('host.preflight', { minClaudeVersion: '2.1.280' }, expect.any(Number))
    expect(r?.checkedAt).toBe(1000)
    expect(r?.problems.map((p) => p.kind)).toEqual(['claude_needs_node', 'compiler_missing'])
    expect(getHostReadiness('devbox')).toEqual(r)
    expect(seen).toEqual(['devbox'])
  })

  it('an old daemon without preflight-v1 is never asked and leaves no readiness', async () => {
    const { conn, send } = fakeConn(READY, [])
    expect(await refreshHostReadiness('devbox', { getConnection: () => conn })).toBeNull()
    expect(send).not.toHaveBeenCalled()
    expect(getHostReadiness('devbox')).toBeUndefined()
  })

  it('a newly connected old daemon clears even a recently healthy cached answer', async () => {
    const ready = fakeConn(READY)
    await refreshHostReadiness('devbox', { getConnection: () => ready.conn, now: () => 1000, autofix: false })
    const old = fakeConn(READY, [])
    expect(await refreshHostReadiness('devbox', { getConnection: () => old.conn, now: () => 1001, autofix: false })).toBeNull()
    expect(old.send).not.toHaveBeenCalled()
    expect(getHostReadiness('devbox')).toBeUndefined()
  })

  it('a failed re-check keeps the previous answer, stamps the attempt with checkError, pushes, and never throws', async () => {
    let t = 1000
    const now = () => t
    await refreshHostReadiness('devbox', { getConnection: () => fakeConn(NPM_NO_NODE).conn, now })
    const before = getHostReadiness('devbox')!
    const seen: string[] = []
    const off = onHostReadinessChange((h) => seen.push(h))
    const broken: PreflightConnection = { hasCapability: () => true, send: async () => { throw new Error('daemon command timeout') } }
    t = 2000
    expect(await refreshHostReadiness('devbox', { getConnection: () => broken, now })).toBeNull()
    expect(getHostReadiness('devbox')).toEqual({ ...before, checkedAt: 2000, checkError: 'daemon command timeout' })
    t = 3000
    expect(await refreshHostReadiness('devbox', { getConnection: () => { throw new Error('pool gone') }, now })).toBeNull()
    t = 4000
    expect(await refreshHostReadiness('devbox', { getConnection: () => fakeConn({ ok: false, error: 'unknown command' }).conn, now })).toBeNull()
    off()
    expect(getHostReadiness('devbox')).toMatchObject({ problems: before.problems, claude: before.claude, checkedAt: 4000, checkError: 'unknown command' })
    expect(seen).toEqual(['devbox', 'devbox', 'devbox'])
    // The next good answer clears the error.
    t = 5000
    await refreshHostReadiness('devbox', { getConnection: () => fakeConn(READY).conn, now })
    expect(getHostReadiness('devbox')).toMatchObject({ checkedAt: 5000, problems: [] })
    expect(getHostReadiness('devbox')!.checkError).toBeUndefined()
  })

  it.each(['exception', 'no-result'])('a first failed check publishes unknown and reconnect can recover: %s', async (failure) => {
    const broken: PreflightConnection = { hasCapability: () => true, send: async () => {
      if (failure === 'exception') throw new Error('boom')
      return { ok: false, error: 'boom' }
    } }
    const seen: string[] = []
    const off = onHostReadinessChange(h => seen.push(h))
    try {
      expect(await refreshHostReadiness('devbox', { getConnection: () => broken, now: () => 1000 })).toBeNull()
      expect(getHostReadiness('devbox')).toMatchObject({ checkedAt: 1000, checkError: 'boom', claude: { found: false, auth: 'unknown' }, problems: [] })
      expect(seen).toEqual(['devbox'])
      expect(hostReadinessForLaunch('devbox', null)!.problems).toEqual([])
      expect(hostReadinessForModel('devbox', 'claude-opus-5-5')!.problems).toEqual([])
      expect(await recomputeHostReadinessFloors({ minVersion: '2.1.280', model: 'Opus 5.5' })).toEqual([])
      await refreshHostReadiness('devbox', { getConnection: () => fakeConn(READY).conn, now: () => 1001, autofix: false })
      expect(getHostReadiness('devbox')).toMatchObject({ checkedAt: 1001, claude: { found: true }, problems: [] })
      expect(getHostReadiness('devbox')!.checkError).toBeUndefined()
      expect(seen).toEqual(['devbox', 'devbox'])
    } finally { off() }
  })

  it('never probes __local__ or a disconnected host', async () => {
    expect(await refreshHostReadiness('__local__', { getConnection: () => fakeConn(READY).conn })).toBeNull()
    expect(await refreshHostReadiness('devbox', { getConnection: () => null })).toBeNull()
  })

  it('two callers share one probe', async () => {
    const { conn, send } = fakeConn(READY)
    const [a, b] = await Promise.all([
      refreshHostReadiness('devbox', { getConnection: () => conn }),
      refreshHostReadiness('devbox', { getConnection: () => conn }),
    ])
    expect(a).toBe(b)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each(['ready', 'refused', 'lost'])('rechecks the new connection when an old in-flight probe finishes %s', async (ending) => {
    let t = 1000
    let connectedAt = 1000
    let epoch = 1
    let finish!: (reply: { ok: boolean; error?: string }) => void
    let fail!: (error: Error) => void
    const first = new Promise<{ ok: boolean; error?: string }>((resolve, reject) => { finish = resolve; fail = reject })
    const send = vi.fn().mockReturnValueOnce(first).mockResolvedValue(READY)
    const conn: PreflightConnection = {
      get connectPhaseSince() { return connectedAt }, get connectionEpoch() { return epoch },
      hasCapability: () => true, send,
    }
    const options = { getConnection: () => conn, now: () => t, autofix: false as const }
    const seen: string[] = []
    const off = onHostReadinessChange(host => seen.push(host))
    try {
      const old = refreshHostReadiness('devbox', options)
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
      t = connectedAt = 2000
      epoch++
      expect(refreshHostReadiness('devbox', options)).toBe(old)
      if (ending === 'lost') fail(new Error('old socket closed'))
      else finish(ending === 'ready' ? READY : { ok: false, error: 'old daemon refused' })
      expect(await old).toMatchObject({ checkedAt: 2000, problems: [] })
      expect(getHostReadiness('devbox')).toMatchObject({ checkedAt: 2000, problems: [] })
      expect(send).toHaveBeenCalledTimes(2)
      expect(getHostReadiness('devbox')!.checkError).toBeUndefined()
      expect(seen).toEqual(['devbox'])
      await refreshHostReadiness('devbox', options)
      expect(send).toHaveBeenCalledTimes(2)
    } finally { off() }
  })

  it('does not cache across two connection epochs in the same millisecond', async () => {
    let epoch = 1
    const probe = fakeConn(READY)
    const conn: PreflightConnection = { ...probe.conn, connectPhaseSince: 1000, get connectionEpoch() { return epoch } }
    const options = { getConnection: () => conn, now: () => 1000, autofix: false as const }
    await refreshHostReadiness('devbox', options)
    epoch++
    await refreshHostReadiness('devbox', options)
    expect(probe.send).toHaveBeenCalledTimes(2)
    expect(getHostReadiness('devbox')).not.toHaveProperty('probeEpoch')
  })

  it('a lost probe with no new connection leaves the previous answer unchanged and returns null', async () => {
    let live = true
    let epoch = 1
    let fail!: (error: Error) => void
    const probe = fakeConn(READY)
    const conn: PreflightConnection = { ...probe.conn, connectPhaseSince: 1000, get connectionEpoch() { return epoch } }
    const options = { getConnection: () => live ? conn : null, now: () => 1000, autofix: false as const }
    await refreshHostReadiness('devbox', options)
    const before = getHostReadiness('devbox')
    const held = new Promise<{ ok: boolean }>((_resolve, reject) => { fail = reject })
    probe.send.mockReturnValueOnce(held)
    const pending = refreshHostReadiness('devbox', { ...options, force: true })
    await vi.waitFor(() => expect(probe.send).toHaveBeenCalledTimes(2))
    live = false
    epoch++
    fail(new Error('socket closed before reconnect'))
    expect(await pending).toBeNull()
    expect(getHostReadiness('devbox')).toEqual(before)
  })

  it('retries an inconclusive executable probe without applying the healthy throttle', async () => {
    const probe = fakeConn({ ...READY, claude: { found: false, unknown: 'The login shell timed out.' } });
    await refreshHostReadiness('devbox', { getConnection: () => probe.conn, now: () => 1000, autofix: false });
    await refreshHostReadiness('devbox', { getConnection: () => probe.conn, now: () => 1001, autofix: false });
    expect(probe.send).toHaveBeenCalledTimes(2);
    expect(getHostReadiness('devbox')).toMatchObject({ claude: { unknown: 'The login shell timed out.' }, problems: [] });
  });

  it('a healthy host is throttled within one connection, but checked again after every handshake', async () => {
    let t = 1000
    let connectedAt = 1000
    const probe = fakeConn(READY)
    const conn: PreflightConnection = { ...probe.conn, get connectPhaseSince() { return connectedAt } }
    const refresh = () => refreshHostReadiness('devbox', { getConnection: () => conn, now: () => t, autofix: false })
    let connected: ((host: string) => void) | undefined
    const pending: Promise<unknown>[] = []
    const off = wireHostReadiness({
      onConnected: callback => { connected = callback; return () => { connected = undefined } },
      isKnownHost: host => host === 'devbox', emit: vi.fn(),
      refresh: host => { expect(host).toBe('devbox'); const job = refresh(); pending.push(job); return job },
    })
    try {
      for (const time of [1000, 2000, 3000]) {
        t = connectedAt = time
        connected!('devbox')
        await pending.at(-1)
        expect(getHostReadiness('devbox')!.checkedAt).toBeGreaterThanOrEqual(connectedAt)
        const count = probe.send.mock.calls.length
        t++
        await refresh()
        expect(probe.send).toHaveBeenCalledTimes(count)
      }
      expect(probe.send).toHaveBeenCalledTimes(3)
    } finally { off() }
  })

  it('a healthy host is re-probed at most every 10 minutes unless forced; a host with problems every time', async () => {
    let t = 0
    const now = () => t
    const healthy = fakeConn(READY)
    await refreshHostReadiness('devbox', { getConnection: () => healthy.conn, now })
    t = 60_000
    await refreshHostReadiness('devbox', { getConnection: () => healthy.conn, now })
    expect(healthy.send).toHaveBeenCalledTimes(1)
    await refreshHostReadiness('devbox', { getConnection: () => healthy.conn, now, force: true })
    expect(healthy.send).toHaveBeenCalledTimes(2)

    const sick = fakeConn(NPM_NO_NODE)
    await refreshHostReadiness('boxtwo', { getConnection: () => sick.conn, now })
    await refreshHostReadiness('boxtwo', { getConnection: () => sick.conn, now })
    expect(sick.send).toHaveBeenCalledTimes(2)
  })
})

describe('wireHostReadiness', () => {
  it('probes a known host after its handshake, ignores __local__ and unknown keys, and re-pushes on change', async () => {
    let fire: ((host: string) => void) | null = null
    const onConnected = vi.fn((cb: (host: string) => void) => { fire = cb; return () => { fire = null } })
    const emit = vi.fn()
    const conn = fakeConn(READY).conn
    const refresh = vi.fn((host: string) => refreshHostReadiness(host, { getConnection: () => conn }))
    let used = new Set<string>()
    const read = vi.fn(async () => used)
    const off = wireHostReadiness({ onConnected, isKnownHost: (h) => h === 'devbox', emit, refresh, sessionUse: { read, everyMs: 20 } })
    fire!('__local__')
    fire!('direct:ws://127.0.0.1:1')
    fire!('devbox')
    expect(refresh.mock.calls).toEqual([['devbox']])
    await refresh.mock.results[0].value
    expect(emit).toHaveBeenCalledWith('devbox')
    // Whether anything uses the host for sessions rides its readiness, and a flip re-pushes it.
    // The poller ticks every 20 ms; a busy runner can take longer than waitFor's default 1 s.
    await vi.waitFor(() => expect(getHostReadiness('devbox')?.usedForSessions).toBe(false), { timeout: 10_000 })
    emit.mockClear()
    used = new Set(['devbox'])
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('devbox'), { timeout: 10_000 })
    expect(getHostReadiness('devbox')?.usedForSessions).toBe(true)
    off()
    expect(fire).toBeNull()
    _setHostsUsedForSessions(null)
  })
})

// ── Claude Code sign-in and the model's version floor ───────────────────────

const OPUS_55 = { minVersion: '2.1.280', model: 'Opus 5.5' }
const REMOTE = { hostLabel: 'devbox', sshTarget: 'dev@devbox.example.test', floorModel: 'Opus 5.5' }
const claude = (over: Record<string, unknown>) => parsePreflight({ ...READY, claude: { ...READY.claude, ...over } })!

describe('claude_outdated and claude_not_logged_in', () => {
  it('an outdated native build names both versions and offers `claude update`', () => {
    const p = claude({ version: '2.1.258', versionOk: false, minVersion: '2.1.280', installMethod: 'native', auth: 'ok' })
    expect(readinessProblems(p, REMOTE)).toEqual([{
      kind: 'claude_outdated', message: 'Claude Code on devbox is 2.1.258, but Opus 5.5 needs 2.1.280 or newer.', commands: ['claude update'],
    }])
  })

  it('each install method gets its own way to update, and an unknown one is never guessed at', () => {
    const line = (installMethod: string, extra: Record<string, unknown> = {}) =>
      readinessProblems(claude({ version: '2.1.258', versionOk: false, minVersion: '2.1.280', installMethod, ...extra }), REMOTE)[0]!
    expect(line('npm')).toMatchObject({ message: expect.stringContaining('It is the npm build'), commands: [INSTALL] })
    expect(line('homebrew').commands).toEqual(['brew upgrade claude-code'])
    const other = line('other', { path: '/home/dev/.wrappers/bin/claude' })
    expect(other.message).toBe('Claude Code on devbox is 2.1.258, but Opus 5.5 needs 2.1.280 or newer. It was not installed by the native installer,'
      + ' so update it the way it was installed (/home/dev/.wrappers/bin/claude).')
    expect(other.commands).toEqual([])
  })

  it('not signed in names the host and the exact ssh line (with -t: sign-in needs a terminal)', () => {
    expect(readinessProblems(claude({ auth: 'not-logged-in', versionOk: true }), { ...REMOTE, sshTarget: '-p 2222 dev@devbox.example.test' })).toEqual([{
      kind: 'claude_not_logged_in',
      message: 'Claude Code on devbox is not signed in. Run `ssh -t -p 2222 dev@devbox.example.test claude` once and sign in, then Check again.',
      commands: ['ssh -t -p 2222 dev@devbox.example.test claude'],
    }])
  })

  it('outdated and signed out at once: both lines, outdated first; an unknown sign-in says nothing', () => {
    const both = claude({ version: '2.1.258', versionOk: false, minVersion: '2.1.280', installMethod: 'native', auth: 'not-logged-in' })
    expect(readinessProblems(both, REMOTE).map((x) => x.kind)).toEqual(['claude_outdated', 'claude_not_logged_in'])
    expect(readinessProblems(claude({ auth: 'unknown', versionOk: true }), REMOTE)).toEqual([])
    // A claude that does not start is its own line: no sign-in or version guess on top.
    expect(readinessProblems(claude({ error: 'claude --version exited with code 1', auth: 'not-logged-in', versionOk: false }), REMOTE).map((x) => x.kind)).toEqual(['claude_error'])
  })

  it('this computer (the setup banner): its own wording, and no terminal lines', () => {
    const local = { local: true, floorModel: 'Opus 5.5' }
    const noCompiler = { compiler: { found: false }, dtach: { found: false } }
    expect(readinessProblems({ ...parsePreflight(READY)!, ...noCompiler, claude: { found: false } }, local))
      .toEqual([{ kind: 'claude_missing', message: 'Claude Code is not installed on this computer.', commands: [INSTALL] }])
    expect(readinessProblems({ ...claude({ auth: 'not-logged-in' }), ...noCompiler }, local)).toEqual([{
      kind: 'claude_not_logged_in', message: 'Claude Code is not signed in. Run `claude` once in a terminal and sign in.', commands: ['claude'],
    }])
    expect(readinessProblems(claude({ version: '2.1.258', versionOk: false, minVersion: '2.1.280', installMethod: 'native' }), local)[0]!.message)
      .toBe('Claude Code on this computer is 2.1.258, but Opus 5.5 needs 2.1.280 or newer.')
  })

  it('parsePreflight keeps the new fields and drops junk in them', () => {
    expect(claude({ auth: 'not-logged-in', authDetail: 'claude auth status: not logged in', versionOk: false, minVersion: '2.1.280', installMethod: 'native' }).claude)
      .toMatchObject({ auth: 'not-logged-in', authDetail: 'claude auth status: not logged in', versionOk: false, minVersion: '2.1.280', installMethod: 'native' })
    const junk = claude({ auth: 'maybe', versionOk: 'no', minVersion: '2.1.280; rm', installMethod: 'curl' }).claude
    for (const k of ['auth', 'versionOk', 'minVersion', 'installMethod']) expect(junk, k).not.toHaveProperty(k)
  })

  it('a daemon from before the floor check still gets compared, by the server', () => {
    const old = parsePreflight({ ...READY, claude: { ...READY.claude, version: '2.1.258' } })!
    expect(applyClaudeFloor(old, OPUS_55).preflight.claude).toMatchObject({ versionOk: false, minVersion: '2.1.280' })
    // The daemon's own answer wins, and no floor or no version changes nothing.
    expect(applyClaudeFloor(claude({ versionOk: true }), OPUS_55).preflight.claude.versionOk).toBe(true)
    expect(applyClaudeFloor(old, null).preflight).toBe(old)
    expect(applyClaudeFloor(claude({ version: undefined }), OPUS_55).preflight.claude.versionOk).toBeUndefined()
  })

  it('the floor table: Opus 5.5 by any provider id needs 2.1.280; other models need nothing', () => {
    for (const id of ['global.anthropic.claude-opus-5-5', 'claude-opus-5-5', 'us.anthropic.claude-opus-5-5[1m]', 'anthropic/claude-opus-5.5']) {
      expect(claudeCliFloorFor(id), id).toEqual(OPUS_55)
    }
    for (const id of ['global.anthropic.claude-opus-5-6[1m]', 'claude-opus-5-6', 'anthropic/claude-opus-5.6']) expect(claudeCliFloorFor(id), id).toEqual({ minVersion: '2.1.323', model: 'Opus 5.6' })
    for (const id of ['global.anthropic.claude-opus-5', 'claude-opus-4-8', 'claude-opus-5-50', 'fable', '', undefined]) expect(claudeCliFloorFor(id), String(id)).toBeNull()
    expect(claudeVersionAtLeast('2.1.280', '2.1.280')).toBe(true)
    expect(claudeVersionAtLeast('2.1.258', '2.1.280')).toBe(false)
    expect(claudeVersionAtLeast(undefined, '2.1.280')).toBeNull()
  })

  it('refreshHostReadiness sends the floor, words the lines with the host context, and logs nothing secret', async () => {
    const { conn, send } = fakeConn({ ...READY, claude: { ...READY.claude, version: '2.1.258', auth: 'not-logged-in', installMethod: 'native' } })
    const r = await refreshHostReadiness('devbox', {
      getConnection: () => conn,
      hostContext: async () => ({ label: 'Dev box', sshTarget: 'dev@devbox.example.test', floor: OPUS_55 }),
    })
    expect(send).toHaveBeenCalledWith('host.preflight', { minClaudeVersion: '2.1.280' }, expect.any(Number))
    // An old daemon answered without versionOk: the server compared 2.1.258 itself.
    expect(r?.claude).toMatchObject({ versionOk: false, minVersion: '2.1.280' })
    expect(r?.problems.map((x) => x.message)).toEqual([
      'Claude Code on Dev box is 2.1.258, but Opus 5.5 needs 2.1.280 or newer.',
      'Claude Code on Dev box is not signed in. Run `ssh -t dev@devbox.example.test claude` once and sign in, then Check again.',
    ])
    // No floor: nothing is sent, nothing is compared.
    const plain = fakeConn(READY)
    await refreshHostReadiness('boxtwo', { getConnection: () => plain.conn, hostContext: async () => ({ label: 'boxtwo', sshTarget: 'boxtwo', floor: null }) })
    expect(plain.send).toHaveBeenCalledWith('host.preflight', {}, expect.any(Number))
  })

  it('a PC on a daemon older than its own wsl field: the probed WSL kernel still puts the line and command in WSL', async () => {
    const missing = { ok: true, claude: { found: false }, compiler: { found: true, name: 'cc' }, dtach: { found: true }, platform: 'linux' }
    const ctx = async () => ({ label: 'box-one', sshTarget: 'box-one', floor: null, wsl: 'WSL' })
    const old = await refreshHostReadiness('pc', { getConnection: () => fakeConn(missing).conn, hostContext: ctx, autofix: false })
    expect(old?.problems).toEqual([{ kind: 'claude_missing', message: "Claude Code is not installed on box-one's Linux (WSL).", commands: ['wsl -- bash -lc "curl -fsSL https://claude.ai/install.sh | bash"'] }])
    // The daemon's own word wins over the probe.
    clearHostReadiness()
    const named = await refreshHostReadiness('pc', { getConnection: () => fakeConn({ ...missing, wsl: 'Ubuntu' }).conn, hostContext: ctx, autofix: false })
    expect(named?.problems[0]!.commands).toEqual(['wsl -d Ubuntu -- bash -lc "curl -fsSL https://claude.ai/install.sh | bash"'])
    // A Mac's answer is never wrapped, whatever the context says.
    clearHostReadiness()
    const mac = await refreshHostReadiness('pc', { getConnection: () => fakeConn({ ...missing, platform: 'darwin' }).conn, hostContext: ctx, autofix: false })
    expect(mac?.problems[0]!.commands).toEqual(['curl -fsSL https://claude.ai/install.sh | bash'])
  })

  it('sshTargetText is what the user types after ssh', () => {
    expect(sshTargetText({ hostname: 'devbox.example.test', user: 'dev', port: 2222 }, 'devbox')).toBe('-p 2222 dev@devbox.example.test')
    expect(sshTargetText({ hostname: 'devbox.example.test', port: 22 }, 'devbox')).toBe('devbox.example.test')
    expect(sshTargetText(undefined, 'devbox')).toBe('devbox')
  })
})

describe('C74: every remote sentence names its host (no surface ever prefixes it)', () => {
  const ctx = { hostLabel: 'Build box', sshTarget: 'alice@devbox.example.com', floorModel: 'Opus 5.5' }
  const cases: Array<[string, Record<string, unknown>]> = [
    ['claude_missing', { claude: { found: false }, compiler: { found: true }, dtach: { found: true } }],
    ['claude_needs_node', { claude: { found: true, needsNode: true, nodeFound: false }, compiler: { found: true }, dtach: { found: true } }],
    ['claude_error', { claude: { found: true, error: 'boom' }, compiler: { found: true }, dtach: { found: true } }],
    ['claude_outdated', { claude: { found: true, version: '2.1.220', versionOk: false, minVersion: '2.1.280', installMethod: 'other' }, compiler: { found: true }, dtach: { found: true } }],
    ['claude_not_logged_in', { claude: { found: true, auth: 'not-logged-in' }, compiler: { found: true }, dtach: { found: true } }],
    ['compiler_missing', { claude: { found: true }, compiler: { found: false }, dtach: { found: false } }],
  ]
  it.each(cases)('%s', (kind, raw) => {
    const lines = readinessProblems(parsePreflight(raw)!, ctx)
    const line = lines.find((l) => l.kind === kind)!
    expect(line, kind).toBeDefined()
    expect(line.message).toContain('Build box')
    expect(line.message).not.toContain('this host')
    expect(line.message).not.toContain(' here')
    // The label is said once; the ssh target only inside a command.
    expect(line.message.split('Build box').length - 1).toBe(1)
  })
  it('dtach (prebuilt shipped) and the sign-in line without an ssh target also name the host', () => {
    const dtach = readinessProblems(parsePreflight({ claude: { found: true }, compiler: { found: false }, dtach: { found: false } })!, { ...ctx, prebuiltDtach: true })
    expect(dtach[0]).toMatchObject({ kind: 'dtach_missing', message: expect.stringContaining('Build box') })
    const noTarget = readinessProblems(parsePreflight({ claude: { found: true, auth: 'not-logged-in' }, compiler: { found: true }, dtach: { found: true } })!, { hostLabel: 'Build box' })
    expect(noTarget[0].message).toBe('Claude Code on Build box is not signed in. Run `claude` on Build box once and sign in, then Check again.')
  })
  it('the spawn gate builders are the exact readiness sentences', () => {
    const missing = readinessProblems(parsePreflight({ claude: { found: false }, compiler: { found: true }, dtach: { found: true } })!, ctx)
    expect(missing[0].message).toBe(claudeMissingMessage(ctx))
    expect(claudeMissingMessage(ctx)).toBe('Claude Code is not installed on Build box.')
    const node = readinessProblems(parsePreflight({ claude: { found: true, needsNode: true, nodeFound: false }, compiler: { found: true }, dtach: { found: true } })!, ctx)
    expect(node[0].message).toBe(claudeNeedsNodeMessage(ctx))
    expect(claudeMissingMessage({ local: true })).toBe('Claude Code is not installed on this computer.')
  })
})
