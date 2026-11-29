/**
 * A trial start speaks to no host (src/providers/daemon-dial-gate.ts; the trial column of
 * src/core/boot-policy.ts). 2026-11-29: a leader switch's trial ran the session runner's startup
 * recovery, which sent a queued line to a lead session still running on the old machine's daemon.
 * A trial declares no home move (moved-home.ts judgeSwitchedHere), so that daemon kept the new home
 * as a Walnut of its own, refused the leading server's move (`own_record_same`) and then its stops
 * of the sessions there (`not_owned`, `other_walnut`).
 *
 * Behaviour: in a trial (either purpose) every way to a daemon or a host refuses with
 * `trial_dials_no_host`, tagged `no-link`, before any socket or ssh: the pool's getters, an
 * instance's connect and connectDirect, this machine's own daemon (its dial, its start, its
 * probes), the ssh one-shots, the terminal's host scripts, the companion's session stream and
 * token probe, the session server client. A real MockDaemon is never reached (no client, no
 * command), so nothing of the trial can write its moved-home or own-record state. The gate stays
 * closed through the trial's own stop, and only the next startServer opens it. A normal boot dials
 * as before (the control in each case).
 *
 * Class guard: every dial primitive in src/ (a WebSocket client, a `new DaemonConnection`, ssh or
 * scp handed to a process as a literal, a session runtime started or reached in this process) is listed below with what keeps a trial from dialling
 * through it, counted per file. A new one fails here until it is listed; a `gate` file must call
 * the gate. Inbound: a trial starts no session channels, so no host dials into its door. Not
 * covered by the count: raw net/tls sockets (loopback forwards of a gated link, or the daemon's
 * own), and HTTP to hosts (the outward doors, closed in a trial).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { WebSocketServer } from 'ws'
import { createMockConstants } from '../../../helpers/mock-constants.js'
import { SSH_PROCESS_ALLOWED } from '../../../helpers/ssh-route-files.js'

const procs = vi.hoisted(() => ({ spawn: 0, execFile: 0 }))
vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-trial-dials'))
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (...args: unknown[]) => { procs.spawn++; throw new Error(`spawn called in a trial: ${String(args[0])}`) },
    execFile: (...args: unknown[]) => { procs.execFile++; throw new Error(`execFile called in a trial: ${String(args[0])}`) },
  }
})

import { MockDaemon } from '../../../helpers/mock-daemon.js'
import { setBootMode } from '../../../../src/core/boot-policy.js'
import {
  DaemonConnection, getDaemonConnection, getDirectDaemonConnection, peekDaemonConnection,
} from '../../../../src/providers/daemon-connection.js'
import { daemonDialsClosed, reopenDaemonDials, TRIAL_DIAL_REFUSED } from '../../../../src/providers/daemon-dial-gate.js'
import { linkFailureKind } from '../../../../src/providers/link-failure.js'

const ROOT = path.resolve(__dirname, '../../../..')
const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
const refusedInTrial = (err: unknown) => {
  expect((err as { code?: string })?.code, String(err)).toBe(TRIAL_DIAL_REFUSED)
  expect(linkFailureKind(err)).toBe('no-link')
}

let daemon: MockDaemon
const conns: DaemonConnection[] = []

beforeEach(async () => {
  daemon = new MockDaemon()
  await daemon.start()
})

afterEach(async () => {
  setBootMode('normal')
  reopenDaemonDials()
  for (const c of conns.splice(0)) { try { c.disconnect() } catch { /* best effort */ } }
  await daemon.stop()
  procs.spawn = 0
  procs.execFile = 0
})

describe('a trial start dials no daemon and no host', () => {
  it('the trial boot mode closes every dial, for both purposes, until the next startServer', () => {
    expect(daemonDialsClosed()).toBe(false)
    setBootMode('trial', 'leader-switch')
    expect(daemonDialsClosed()).toBe(true)
    // What the trial's own stop does (stopServer): the mode goes back, the dials stay closed.
    setBootMode('normal')
    expect(daemonDialsClosed()).toBe(true)
    // The next startServer of this process opens them.
    reopenDaemonDials()
    expect(daemonDialsClosed()).toBe(false)
    setBootMode('trial', 'restore-drill')
    expect(daemonDialsClosed()).toBe(true)
  })

  it("a trial's stop dials nothing either: the dials outside the pool stay refused after the mode goes back", async () => {
    const { runSshBounded } = await import('../../../../src/providers/remote-sh.js')
    const { getLocalDaemonConnection } = await import('../../../../src/providers/local-daemon-dial.js')
    setBootMode('trial', 'leader-switch')
    setBootMode('normal')
    refusedInTrial((await runSshBounded(['machine-a', 'true'], { timeoutMs: 1_000 })).spawnError)
    refusedInTrial(await getLocalDaemonConnection().catch((e: unknown) => e))
    refusedInTrial(await getDaemonConnection('machine-a', { hostname: 'machine-a.invalid' }).catch((e: unknown) => e))
    expect(procs.spawn).toBe(0)
  })

  it('the pool and an instance refuse before any socket: the daemon hears nothing, so it records nothing', async () => {
    const url = `ws://127.0.0.1:${daemon.port}`
    setBootMode('trial', 'leader-switch')

    refusedInTrial(await getDaemonConnection('machine-a', { hostname: 'machine-a.invalid' }).catch((e: unknown) => e))
    expect(peekDaemonConnection('machine-a')).toBeNull()
    refusedInTrial(await getDirectDaemonConnection('machine-a', url).catch((e: unknown) => e))
    refusedInTrial(await getDirectDaemonConnection('__local__', url).catch((e: unknown) => e))
    const own = new DaemonConnection('machine-a', TARGET)
    conns.push(own)
    refusedInTrial(await own.connect().catch((e: unknown) => e))
    refusedInTrial(await own.connectDirect(url).catch((e: unknown) => e))

    // Give a stray socket time to show up.
    await new Promise((r) => setTimeout(r, 100))
    expect(daemon.clientCount).toBe(0)
    expect(daemon.getCommandHistory()).toEqual([])
    expect(procs.spawn).toBe(0)
  })

  it('control: the same instance in a normal boot reaches the daemon', async () => {
    setBootMode('normal')
    const own = new DaemonConnection('machine-a', TARGET)
    conns.push(own)
    await own.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    expect(own.connected).toBe(true)
    expect(daemon.clientCount).toBeGreaterThan(0)
  })

  it('a refusal reads as a link that is down: a delivery waits, and no host is called lost on it', async () => {
    const { isHostLinkFailure } = await import('../../../../src/providers/delivery-failure.js')
    const { probeHost } = await import('../../../../src/core/sessions/host-lost.js')
    setBootMode('trial', 'leader-switch')
    const err = await getDaemonConnection('machine-a', { hostname: 'machine-a.invalid' }).catch((e: unknown) => e)
    expect(isHostLinkFailure(err)).toBe(true)
    expect(await probeHost('machine-a')).toEqual({ reachable: true })
    expect(procs.spawn).toBe(0)
  })

  it("this machine's own daemon: no dial, no start, no command, no probe", async () => {
    const { getLocalDaemonConnection } = await import('../../../../src/providers/local-daemon-dial.js')
    const { localDaemon } = await import('../../../../src/providers/local-daemon.js')
    const start = vi.spyOn(localDaemon, 'ensureRunning')
    setBootMode('trial', 'leader-switch')
    refusedInTrial(await getLocalDaemonConnection().catch((e: unknown) => e))
    // Refused before the dial could start a daemon for it.
    expect(start).not.toHaveBeenCalled()
    start.mockRestore()
    refusedInTrial(await localDaemon.ensureRunning().catch((e: unknown) => e))
    const priv = localDaemon as unknown as {
      ping(port: number, ms?: number): Promise<{ alive: boolean }>
      rpc(port: number, cmd: string, payload: Record<string, unknown>, ms: number): Promise<unknown>
    }
    expect((await priv.ping(daemon.port, 500)).alive).toBe(false)
    expect(await priv.rpc(daemon.port, 'hello', {}, 500)).toBeNull()
    expect(daemon.clientCount).toBe(0)
    expect(procs.spawn).toBe(0)
  })

  it('control: the own daemon probe answers in a normal boot', async () => {
    const { localDaemon } = await import('../../../../src/providers/local-daemon.js')
    const priv = localDaemon as unknown as { ping(port: number, ms?: number): Promise<{ alive: boolean }> }
    expect((await priv.ping(daemon.port, 2_000)).alive).toBe(true)
  })

  it('no ssh: the one-shots and the terminal host scripts answer as an ssh that could not start', async () => {
    const { runSshBounded, runRemoteSh } = await import('../../../../src/providers/remote-sh.js')
    const { runOnTerminalHost } = await import('../../../../src/web/terminal/host-shell.js')
    setBootMode('trial', 'leader-switch')
    const run = await runSshBounded(['-o', 'BatchMode=yes', 'machine-a', 'true'], { timeoutMs: 1_000 })
    refusedInTrial(run.spawnError)
    refusedInTrial(await runRemoteSh(['machine-a'], 'true', 1_000).catch((e: unknown) => e))
    const term = await runOnTerminalHost('machine-a', 'true', { timeoutMs: 1_000 })
    expect(term.code).toBe(255)
    expect(term.stderr).toMatch(/speaks to no host/)
    expect(procs.spawn).toBe(0)
    expect(procs.execFile).toBe(0)
  })

  it('control: an ssh one-shot in a normal boot spawns ssh', async () => {
    const { runSshBounded } = await import('../../../../src/providers/remote-sh.js')
    setBootMode('normal')
    const run = await runSshBounded(['machine-a', 'true'], { timeoutMs: 1_000 }).catch((e: unknown) => ({ thrown: e }))
    expect(procs.spawn).toBe(1)
    expect(run).toBeTruthy()
  })

  it('the companion: no session stream and no token probe', async () => {
    const wss = new WebSocketServer({ port: 0 })
    let opened = 0
    wss.on('connection', (s) => { opened++; s.close() })
    try {
      const port = (wss.address() as { port: number }).port
      const { CloudSessionLink } = await import('../../../../src/providers/cloud-session-link.js')
      const { probeMachineToken } = await import('../../../../src/integrations/cloud-bridge-config.js')
      setBootMode('trial', 'leader-switch')
      const link = new CloudSessionLink('companion', 'sid-1', () => 0, () => {})
      refusedInTrial(await link.connect().catch((e: unknown) => e))
      link.close()
      expect(await probeMachineToken({ domain: `127.0.0.1:${port}`, secure: false }, 'token')).toBe('unknown')
      await new Promise((r) => setTimeout(r, 100))
      expect(opened).toBe(0)
    } finally {
      await new Promise<void>((r) => wss.close(() => r()))
    }
  })

  it('the session server client connects in a normal boot and not in a trial', async () => {
    const wss = new WebSocketServer({ port: 0 })
    let opened = 0
    wss.on('connection', () => { opened++ })
    try {
      const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`
      const { SessionServerClient } = await import('../../../../src/providers/session-server-client.js')
      setBootMode('trial', 'leader-switch')
      const trialClient = new SessionServerClient({ url, autoReconnect: false })
      refusedInTrial(await trialClient.connect().catch((e: unknown) => e))
      await new Promise((r) => setTimeout(r, 100))
      expect(opened).toBe(0)
      // A normal boot of this process (startServer opens the dials, then sets the mode).
      reopenDaemonDials()
      setBootMode('normal')
      const client = new SessionServerClient({ url, autoReconnect: false })
      await client.connect()
      expect(opened).toBe(1)
      client.destroy()
    } finally {
      for (const c of wss.clients) c.terminate()
      await new Promise<void>((r) => wss.close(() => r()))
    }
  })
})

describe('the in-process daemon in a trial: no start, no lock, no connect', () => {
  // The runtime this process can run itself (in-process-daemon.ts), a fake here: what is counted is whether it is made.
  const made = { n: 0 }
  const fakeRuntime = () => ({
    version: 'fake', start: async () => ({ kind: 'started' as const, port: 0 }), stop: async () => 0, saveNow: () => {},
    connect: () => ({ send: () => {}, close: () => {} }),
  })
  afterEach(async () => {
    const ipd = await import('../../../../src/providers/in-process-daemon.js')
    setBootMode('normal')
    reopenDaemonDials()
    await ipd.stopInProcessDaemon('test')
    ipd.provideDaemonRuntime(null as never)
    made.n = 0
  })

  it('a trial starts none, is handed none, and reaches none already running in its process; a normal boot does all three', async () => {
    const ipd = await import('../../../../src/providers/in-process-daemon.js')
    ipd.provideDaemonRuntime(async () => ({ createDaemonRuntime: () => { made.n++; return fakeRuntime() as never } }))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-ipd-'))
    // Control: a normal boot starts it and reaches it.
    expect(await ipd.startInProcessDaemon({ dir, env: {} })).toEqual({ kind: 'started', dir })
    expect(made.n).toBe(1)
    expect(ipd.inProcessDaemonConnect()).not.toBeNull()

    setBootMode('trial', 'leader-switch')
    // One already running in this process: not reached (the pool's in-process socket asks this).
    expect(ipd.inProcessDaemonConnect()).toBeNull()
    // No start, whatever the dir: refused before the runtime is made or a lock taken.
    refusedInTrial(await ipd.startInProcessDaemon({ dir: path.join(dir, 'other'), env: {} }).catch((e: unknown) => e))
    refusedInTrial(await ipd.startInProcessDaemon({ dir, env: {} }).catch((e: unknown) => e))
    const asked: string[] = []
    const deps = {
      dir, readPort: () => { asked.push('port'); return null }, alive: async () => { asked.push('alive'); return false },
      stopProgram: async () => { asked.push('stop') }, env: async () => { asked.push('env'); return {} },
      otherService: async () => { asked.push('other'); return null },
    }
    refusedInTrial(await ipd.ensureInProcessDaemon(deps).catch((e: unknown) => e))
    expect(asked).toEqual([])
    expect(made.n).toBe(1)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('the session runner in a trial: a queued line for a session on another machine stays queued', () => {
  // The 2026-11-29 path at the runner: a delivery to a lead session on machine-a.
  it('nothing reaches machine-a, the row stays pending, and the batch is not failed', async () => {
    const { WALNUT_HOME } = await import('../../../../src/constants.js')
    const { SessionRunner } = await import('../../../../src/providers/claude-code-session.js')
    const { createSessionRecord } = await import('../../../../src/core/session-tracker.js')
    const { enqueueMessage, getQueue, resetCache } = await import('../../../../src/core/session-message-queue.js')
    const { bus, EventNames } = await import('../../../../src/core/event-bus.js')
    fs.mkdirSync(WALNUT_HOME, { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'hosts:\n  machine-a:\n    hostname: machine-a.invalid\n')
    resetCache()
    const events: string[] = []
    // Subscribed as main-ai: the batch and session events are sent to it.
    bus.subscribe('main-ai', (e) => { events.push(e.name) })
    const sid = 'lead-on-machine-a'
    await createSessionRecord(sid, '', '', '/tmp/lead', { host: 'machine-a', initialProcessStatus: 'idle' } as never)
    const row = await enqueueMessage(sid, 'Sent before the switch.')
    setBootMode('trial', 'leader-switch')
    const runner = new SessionRunner()
    await (runner as unknown as { processNext(s: string): Promise<void> }).processNext(sid).catch(() => {})
    // The failed attempt settles with the session's error (its batch back to pending).
    await vi.waitFor(() => expect(events).toContain(EventNames.SESSION_ERROR), { timeout: 10_000 })
    expect(procs.spawn).toBe(0)
    expect(procs.execFile).toBe(0)
    expect(peekDaemonConnection('machine-a')).toBeNull()
    resetCache()
    expect((await getQueue(sid)).filter((m) => m.id === row.id).map((m) => m.status)).toEqual(['pending'])
    expect(events).not.toContain(EventNames.SESSION_BATCH_FAILED)
    bus.unsubscribe('main-ai')
  })
})

// ── Class guard ──────────────────────────────────────────────────────────────

type How =
  /** The file checks the gate itself (one of GATE_CALLS). */
  | 'gate'
  /** Dials only for, or over, a link the gate already let up. */
  | 'rides'
  /** Never runs in a Walnut server process: the daemon runtime, a host's service, a CLI command, a companion route. */
  | 'not-server'
  /** Reaches no host: `ssh -G` reads this machine's ssh config. */
  | 'no-host'

/** ws: WebSocket clients; ssh: ssh or scp handed to a process; conn: new DaemonConnection; inproc: a runtime started or reached in this process. */
interface Site { ws?: number; ssh?: number; conn?: number; inproc?: number; how: How; why: string }

/** The calls that start a session runtime in this process, or reach the one running there. */
const IN_PROCESS_CALLS = new Set(['createDaemonRuntime', 'startInProcessDaemon', 'ensureInProcessDaemon', 'inProcessDaemonConnect'])

const GATE_CALLS = new Set(['assertDaemonDialsOpen', 'daemonDialsClosed', 'assertNoTrialDial', 'trialDialRefusal'])

/** Every file of src/ with a dial primitive, counted (ws: WebSocket clients, ssh: ssh handed to a process, conn: new DaemonConnection). */
const TRIAL_DIAL_SITES: Record<string, Site> = {
  'src/providers/daemon-connection.ts': { ws: 2, ssh: 5, conn: 2, inproc: 1, how: 'gate', why: 'the pool: connect, connectDirect, the reconnect loop and the connected edge check the gate (each method that brings a link up: tests/providers/daemon-dial-gate.test.ts); its in-process socket asks inProcessDaemonConnect, which answers none in a trial' },
  'src/providers/in-process-daemon.ts': { inproc: 2, how: 'gate', why: 'startInProcessDaemon (every in-process start), ensureInProcessDaemon and inProcessDaemonConnect check the trial gate first: a trial starts no runtime, takes no dir lock, and reaches none already running in its process' },
  'src/web/standby-service.ts': { inproc: 1, how: 'rides', why: 'the handed-over standby\'s hold starts the runtime through startInProcessDaemon, which refuses in a trial (and a home that boots standby never sets the trial mode: server.ts serves the standby before setBootMode)' },
  'src/providers/daemon-standalone.ts': { inproc: 1, how: 'not-server', why: 'the daemon program\'s own entry creates its runtime' },
  'src/providers/stream-lane.ts': { ws: 1, ssh: 2, how: 'gate', why: 'its dial() checks the trial gate before the ssh forward and the socket' },
  'src/providers/cloud-session-link.ts': { ws: 1, how: 'gate', why: 'openStream checks the trial gate before it looks up the companion' },
  'src/providers/remote-sh.ts': { ssh: 1, how: 'gate', why: 'runSshBounded, every ssh one-shot, checks the trial gate before it spawns' },
  'src/providers/session-server-client.ts': { ws: 1, how: 'gate', why: 'connect (and so its reconnect) checks the trial gate' },
  'src/providers/local-daemon.ts': { ws: 2, inproc: 1, how: 'gate', why: 'ensureRunning, ping and rpc check the trial gate (its in-process start, holdInProcess included, goes through ensureInProcessDaemon): a trial starts no daemon and sends none a word' },
  'src/web/terminal/spawn.ts': { ssh: 2, how: 'gate', why: 'resolveSpawnForSession refuses a remote host in a trial before its route' },
  'src/web/terminal/host-shell.ts': { ssh: 2, how: 'gate', why: 'runOnTerminalHost answers 255 in a trial before its route' },
  'src/core/hosts/ssh-cert-expiry-alert.ts': { ssh: 1, how: 'gate', why: 'freshSignIn cannot tell in a trial' },
  'src/integrations/cloud-bridge-config.ts': { ws: 1, how: 'gate', why: 'probeMachineToken cannot tell in a trial (its one caller is a connected link\'s event)' },
  'src/providers/remote-session-manager.ts': { conn: 1, how: 'rides', why: 'its private DaemonConnection (WALNUT_LOCAL_CONN_POOL=0) dials with connectDirect, which the pool gates' },
  'src/core/session-channel/leader-links.ts': { ws: 1, how: 'rides', why: 'the session channel\'s socket runs on a stream of a connected daemon link (openStream)' },
  'src/host-server/daemon-link.ts': { ws: 1, how: 'not-server', why: 'a host server\'s follower link to its own host\'s daemon' },
  'src/core/session-channel/host-dialer.ts': { ws: 1, how: 'not-server', why: 'a host\'s Walnut service dials its leader\'s door' },
  'src/core/session-channel/companion-dialer.ts': { ws: 1, how: 'not-server', why: 'a host\'s Walnut service dials its companion\'s listener door' },
  'src/commands/net.ts': { ws: 1, how: 'not-server', why: 'the `walnut net join` command' },
  'src/providers/daemon-service-ready.ts': { ws: 1, how: 'not-server', why: '`walnut daemon install|update|restart` checks its service\'s daemon' },
  'src/providers/daemon-service-cli.ts': { ws: 1, how: 'not-server', why: 'the `walnut daemon` commands' },
  'src/providers/service-set-net.ts': { ws: 1, how: 'not-server', why: '`walnut daemon net-id`, on a service set\'s own loopback door' },
  'src/providers/service-launcher-beat.ts': { ws: 1, how: 'not-server', why: 'the daemon runtime asks its own port (a trial starts none: local-daemon.ts ensureRunning)' },
  'src/providers/daemon-cloud-bridge-dial.ts': { ws: 1, how: 'not-server', why: 'the daemon runtime dials its companion bridge' },
  'src/providers/transfer-core.ts': { ssh: 2, how: 'not-server', why: 'runs on a host\'s daemon (a direct copy from a peer: ssh and scp)' },
  'src/web/ws/daemon-tunnel.ts': { ws: 1, how: 'not-server', why: 'a companion route (cloud mode only), loopback to its own tunnel daemon' },
  'src/providers/ssh-credential-evidence.ts': { ssh: 2, how: 'no-host', why: '`ssh -G`: this machine\'s ssh config, no connection' },
  'src/core/hosts/ssh-key-of.ts': { ssh: 1, how: 'no-host', why: '`ssh -G`: this machine\'s ssh config, no connection' },
  'src/core/hosts/ssh-resolve.ts': { ssh: 1, how: 'no-host', why: '`ssh -G`: this machine\'s ssh config, no connection' },
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

interface Found { ws: number; ssh: number; conn: number; inproc: number; gate: number }

/** Over the AST (comments and strings never count): WebSocket clients, `new DaemonConnection`, ssh or scp as a call's first argument, gate calls. */
function scan(text: string, file: string): Found {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  // A client by any name it is imported as, and the usual names (a constructor handed in as a parameter).
  const clients = new Set(['WebSocket', 'WS'])
  const f: Found = { ws: 0, ssh: 0, conn: 0, inproc: 0, gate: 0 }
  const isSsh = (n: ts.Node): boolean => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text === 'ssh' || n.text === 'scp'
    if (ts.isBinaryExpression(n)) return isSsh(n.left) || isSsh(n.right)
    if (ts.isConditionalExpression(n)) return isSsh(n.whenTrue) || isSsh(n.whenFalse)
    if (ts.isParenthesizedExpression(n)) return isSsh(n.expression)
    return false
  }
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && ['ws', '#ws'].includes(n.moduleSpecifier.text)) {
      const c = n.importClause
      if (c?.name) clients.add(c.name.text)
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) clients.add(el.name.text)
    }
    if (ts.isNewExpression(n) && (ts.isIdentifier(n.expression) || ts.isPropertyAccessExpression(n.expression))) {
      // `new WebSocket(...)` and `new mod.WebSocket(...)` alike.
      const name = ts.isIdentifier(n.expression) ? n.expression.text : n.expression.name.text
      if (clients.has(name) && !/Server/.test(name)) f.ws++
      if (name === 'DaemonConnection') f.conn++
    }
    if (ts.isCallExpression(n)) {
      if (n.arguments[0] && isSsh(n.arguments[0])) f.ssh++
      const callee = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ''
      if (GATE_CALLS.has(callee)) f.gate++
      if (IN_PROCESS_CALLS.has(callee)) f.inproc++
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return f
}

describe('every dial primitive says what keeps a trial from dialling (ratchet)', () => {
  const found = new Map<string, Found>()
  for (const abs of sourceFiles(path.join(ROOT, 'src'))) {
    const text = fs.readFileSync(abs, 'utf8')
    if (!/WebSocket|\bWS\b|DaemonConnection|ssh|InProcessDaemon|createDaemonRuntime/.test(text)) continue
    const f = scan(text, abs)
    if (f.ws || f.ssh || f.conn || f.inproc) found.set(path.relative(ROOT, abs), f)
  }

  it('finds the primitives it relies on', () => {
    expect(found.get('src/providers/daemon-connection.ts')?.conn).toBeGreaterThan(0)
    expect(found.get('src/providers/remote-sh.ts')?.ssh).toBeGreaterThan(0)
    expect(found.get('src/providers/cloud-session-link.ts')?.ws).toBeGreaterThan(0)
  })

  it('every file with a primitive is listed, with its count', () => {
    const got = Object.fromEntries([...found].map(([f, c]) => [f, { ws: c.ws, ssh: c.ssh, conn: c.conn, inproc: c.inproc }]))
    const want = Object.fromEntries(Object.entries(TRIAL_DIAL_SITES).map(([f, s]) => [f, { ws: s.ws ?? 0, ssh: s.ssh ?? 0, conn: s.conn ?? 0, inproc: s.inproc ?? 0 }]))
    expect(got, 'A new way to reach a daemon or a host: gate it for a trial start (src/providers/daemon-dial-gate.ts, '
      + 'assertNoTrialDial or trialDialRefusal before the dial) and list it in TRIAL_DIAL_SITES, or say why no trial reaches it. '
      + 'One removed: lower its count.').toEqual(want)
  })

  it('a gate file calls the gate', () => {
    const missing = Object.entries(TRIAL_DIAL_SITES).filter(([f, s]) => s.how === 'gate' && !(found.get(f)?.gate ?? 0)).map(([f]) => f)
    expect(missing).toEqual([])
  })

  it('every file the link ratchet lets run ssh is listed here', () => {
    expect(Object.keys(SSH_PROCESS_ALLOWED).filter((f) => !TRIAL_DIAL_SITES[f])).toEqual([])
  })

  it('a trial opens no door a host dials into: the session channels do not start', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const start = server.indexOf("import('../core/session-channel/leader-boot.js').then((m) => m.startLeaderSessionChannels())")
    expect(start).toBeGreaterThan(0)
    const gate = server.lastIndexOf('if (', start)
    expect(server.slice(gate, server.indexOf('{', gate))).toContain("bootMode() !== 'trial'")
  })

  it('every entry says why', () => {
    for (const [f, s] of Object.entries(TRIAL_DIAL_SITES)) expect(s.why.length, f).toBeGreaterThan(20)
  })
})
