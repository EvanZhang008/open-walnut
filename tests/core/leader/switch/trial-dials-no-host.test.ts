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
 * scp handed to a process (a literal or a const holding one), a session runtime started or reached
 * in this process) is listed below with what keeps a trial from dialling through it, counted per
 * file. A new one fails here until it is listed. In a `gate` file each dial sits in a function that
 * checks the gate (site by site, not per file). A child_process call whose program the file does not
 * spell is listed too, with where its program comes from, so an ssh by a variable cannot slip by. Inbound: a trial starts no session channels, so no host dials into its door. Not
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
import { closeDaemonDials, daemonDialsClosed, reopenDaemonDials, resetDaemonDialsForBoot, trialDialsClosed, TRIAL_DIAL_REFUSED } from '../../../../src/providers/daemon-dial-gate.js'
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
  resetDaemonDialsForBoot()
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
    // Undoing a stop (the Demo's last confirm reopens past the stop's closure) leaves a trial a trial.
    closeDaemonDials()
    reopenDaemonDials()
    expect(daemonDialsClosed()).toBe(true)
    expect(trialDialsClosed()).toBe(true)
    // The next startServer of this process opens them.
    resetDaemonDialsForBoot()
    expect(daemonDialsClosed()).toBe(false)
    expect(trialDialsClosed()).toBe(false)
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
      resetDaemonDialsForBoot()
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
    resetDaemonDialsForBoot()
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
    // One already running in this process: not reached (the pool's in-process socket asks this), and
    // the dial reads the trial's refusal, not "the in-process daemon is not running".
    let reached: unknown
    try { reached = ipd.inProcessDaemonConnect() } catch (err) { reached = err }
    refusedInTrial(reached)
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
  it('nothing reaches machine-a, the row stays pending, and the session record is not touched', async () => {
    const { WALNUT_HOME } = await import('../../../../src/constants.js')
    const { SessionRunner } = await import('../../../../src/providers/claude-code-session.js')
    const { createSessionRecord, getSessionByClaudeId } = await import('../../../../src/core/session-tracker.js')
    const { enqueueMessage, getQueue, resetCache } = await import('../../../../src/core/session-message-queue.js')
    const { bus, EventNames } = await import('../../../../src/core/event-bus.js')
    fs.mkdirSync(WALNUT_HOME, { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'hosts:\n  machine-a:\n    hostname: machine-a.invalid\n')
    resetCache()
    const events: string[] = []
    // Subscribed as main-ai: the batch and session events are sent to it.
    bus.subscribe('main-ai', (e) => { events.push(e.name) })
    try {
      const sid = 'lead-on-machine-a'
      await createSessionRecord(sid, '', '', '/tmp/lead', { host: 'machine-a', initialProcessStatus: 'idle' } as never)
      const row = await enqueueMessage(sid, 'Sent before the switch.')
      const before = JSON.stringify(await getSessionByClaudeId(sid))
      setBootMode('trial', 'leader-switch')
      const runner = new SessionRunner()
      const next = (runner as unknown as { processNext(s: string): Promise<void> }).processNext.bind(runner)
      await next(sid)
      // The trial's own stop (the mode back to normal, the gate still closed): the same.
      setBootMode('normal')
      await next(sid)
      expect(procs.spawn).toBe(0)
      expect(procs.execFile).toBe(0)
      expect(peekDaemonConnection('machine-a')).toBeNull()
      resetCache()
      expect((await getQueue(sid)).filter((m) => m.id === row.id).map((m) => m.status)).toEqual(['pending'])
      expect(JSON.stringify(await getSessionByClaudeId(sid))).toBe(before)
      expect(events.filter((e) => e === EventNames.SESSION_ERROR || e === EventNames.SESSION_STARTED || e === EventNames.SESSION_BATCH_FAILED)).toEqual([])

      // Control: a normal boot of this process tries machine-a (its ssh cannot start here) and records that it failed.
      resetDaemonDialsForBoot()
      await next(sid).catch(() => {})
      await vi.waitFor(() => expect(events).toContain(EventNames.SESSION_ERROR), { timeout: 10_000 })
      expect(procs.spawn + procs.execFile).toBeGreaterThan(0)
      expect(JSON.stringify(await getSessionByClaudeId(sid))).not.toBe(before)
    } finally {
      bus.unsubscribe('main-ai')
    }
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

/** The in-process entries that check the gate themselves (src/providers/in-process-daemon.ts; checked below): a call to one is gated. */
const GATED_IN_PROCESS_ENTRIES = ['startInProcessDaemon', 'ensureInProcessDaemon', 'inProcessDaemonConnect']

/** Every file of src/ with a dial primitive, counted (ws: WebSocket clients, ssh: ssh handed to a process, conn: new DaemonConnection). */
const TRIAL_DIAL_SITES: Record<string, Site> = {
  'src/providers/daemon-connection.ts': { ws: 2, ssh: 5, conn: 2, inproc: 1, how: 'gate', why: 'the pool: connect, connectDirect, the reconnect loop and the connected edge check the gate (each method that brings a link up: tests/providers/daemon-dial-gate.test.ts), and so does each primitive under them (the socket, the tunnel, a port forward, the bulk socket, the piped copies); its in-process socket asks inProcessDaemonConnect, which throws the trial refusal' },
  'src/providers/in-process-daemon.ts': { inproc: 2, how: 'gate', why: 'startInProcessDaemon (every in-process start), ensureInProcessDaemon and inProcessDaemonConnect check the trial gate first: a trial starts no runtime, takes no dir lock, and reaches none already running in its process' },
  'src/web/standby-service.ts': { inproc: 1, how: 'rides', why: 'the handed-over standby\'s hold starts the runtime through startInProcessDaemon, which refuses in a trial (and a home that boots standby never sets the trial mode: server.ts serves the standby before setBootMode)' },
  'src/providers/daemon-standalone.ts': { inproc: 1, how: 'not-server', why: 'the daemon program\'s own entry creates its runtime' },
  'src/providers/stream-lane.ts': { ws: 1, ssh: 2, how: 'gate', why: 'its dial(), its socket and its ssh forward (the bulk channel\'s too) check the trial gate' },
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

/**
 * Every child_process call whose program its file does not spell (a variable, a parameter, a config value),
 * counted per file, with where the program comes from. `ssh: true`: it may be ssh, so the file must be a
 * `gate` file of TRIAL_DIAL_SITES. A new one fails until it is listed here.
 */
const PROGRAM_FROM_ELSEWHERE: Record<string, { n: number; why: string; ssh?: true }> = {
  'src/web/terminal/host-shell.ts': { n: 1, ssh: true, why: 'bash here, or ssh for a host with an SSH route (after the trial gate)' },
  'src/lib/account.ts': { n: 1, why: '`id` or `getent`, this machine\'s account' },
  'src/lib/server-engine-env.ts': { n: 1, why: 'a walnut program on this machine: this file itself, or the one about to start as the server' },
  'src/core/blocking-calls.ts': { n: 1, why: '`lsof` (utils/lsof-program.ts), this process\'s own files' },
  'src/core/observability/disk-burst.ts': { n: 1, why: '`lsof` (utils/lsof-program.ts), this machine\'s open files' },
  'src/lib/home-processes.ts': { n: 1, why: '`lsof` or `ps`, this machine\'s processes' },
  'src/lib/practice-run.ts': { n: 1, why: '`ps` (psProgram()), a `walnut` command\'s own parents on a Mac' },
  'src/core/file-pool-watch.ts': { n: 1, why: '`sample`, `lsof` or `/bin/sh` reading /proc: this process\'s own threads and files' },
  'src/lib/hybrid-search/embedder.ts': { n: 1, why: 'forks its embed worker' },
  'src/commands/demo-process.ts': { n: 1, why: '`ps` (psProgram(): /bin/ps, or the leader-switch rehearsal\'s plain copy), a demo process\'s start' },
  'src/commands/demo-residual-processes.ts': { n: 1, why: '`ps`, `lsof`, `launchctl` (the `walnut demo` command)' },
  'src/commands/demo.ts': { n: 1, why: 'the system opener (the `walnut demo` command)' },
  'src/providers/oneshot-client.ts': { n: 1, why: 'an engine\'s CLI on this machine' },
  'src/providers/daemon-boot-proof.ts': { n: 1, why: 'the daemon program, or a staged build of it' },
  'src/providers/session-host.ts': { n: 1, why: 'the Walnut app\'s own executable' },
  'src/providers/fold-prewarm.ts': { n: 1, why: 'this runtime or the daemon program' },
  'src/providers/daemon-service-cron-host.ts': { n: 1, why: '`/bin/sh` (a service command)' },
  'src/providers/daemon-service-cli.ts': { n: 1, why: 'systemctl, launchctl, crontab, loginctl or walnut (the `walnut daemon` commands)' },
  'src/providers/ssh-credential-evidence.ts': { n: 1, why: '`ssh-add`, `ssh-keygen`, `ssh -G`: no connection' },
  'src/providers/engine-model-probe.ts': { n: 1, why: 'an engine\'s ACP adapter on this machine' },
  'src/providers/acp-worker/worker.ts': { n: 1, why: 'the ACP adapter the daemon hands its worker' },
  'src/providers/local-daemon.ts': { n: 2, why: 'the daemon program or the Walnut app, under taskpolicy (a trial starts none: ensureRunning)' },
  'src/providers/codex-app-server/launch.ts': { n: 1, why: 'the codex binary (the daemon\'s ACP worker)' },
  'src/providers/codex-app-server/rpc.ts': { n: 1, why: 'the codex binary (the daemon\'s ACP worker)' },
  'src/web/routes/git-http.ts': { n: 1, why: '`git http-backend`, or `timeout` around it' },
  'src/web/server.ts': { n: 1, why: 'forks the git compaction worker' },
  'src/core/host-server/host-file-build.ts': { n: 1, why: '`git` or `bun`' },
  'src/core/host-server/host-file.ts': { n: 1, why: 'a built walnut file, with --version' },
  'src/core/session-git-status.ts': { n: 1, why: '`git`' },
  'src/core/diagnostics/local-probes.ts': { n: 2, why: 'the login shell (spawn), claude, node (execFile): this machine\'s readiness' },
  'src/core/companion-build/box-smoke.ts': { n: 1, why: 'this runtime (bun)' },
  'src/core/aws-credential-process.ts': { n: 1, why: 'the credential command the user set for a model provider, on this machine (a trial makes no model call)' },
  'src/core/stall-recorder-system.ts': { n: 1, why: '`vm_stat`, `top` or `ps`: the stall recorder\'s one runner (execText), this machine\'s memory and processes' },
  'src/core/tailscale-install.ts': { n: 1, why: '`brew`' },
  'src/core/time-tracking/outside-collector.ts': { n: 1, why: 'the compiled activity helper' },
  'src/pods/substrate-driver.ts': { n: 1, why: '`kubectl-ate` (the pod controller, a program of its own in the user\'s cluster)' },
  'src/core/expose/supervisor.ts': { n: 1, why: 'the tunnel command of config or a plugin (the expose runtime is off in a trial: boot policy expose-runtime)' },
  'src/core/plugin-npm-install.ts': { n: 1, why: 'this runtime (bun)' },
  'src/core/tailnet.ts': { n: 1, why: 'the `tailscale` CLI' },
  'src/core/self-update/background-install.ts': { n: 1, why: 'the installer (npm, bun or /bin/sh)' },
  'src/core/self-update/binary-install.ts': { n: 1, why: 'a staged walnut file, with --version' },
  'src/core/self-update/startup-update.ts': { n: 1, why: 'the installer, at `walnut web` start' },
  'src/core/self-update/startup-relaunch.ts': { n: 2, why: 'the install\'s relaunch command, or this runtime' },
  'src/core/cloud-setup/providers/cli-exec.ts': { n: 1, why: '`az`, `gcloud`, `ssh-keygen`' },
  'src/core/cloud-setup/providers/aws.ts': { n: 1, why: 'bun or npx (cdk)' },
  'src/core/helper-generations.ts': { n: 1, why: '`ps` (psProgram()), whether an older helper still runs' },
  'src/core/helper-build.ts': { n: 1, why: 'nice, codesign, spctl, security, or a built helper' },
  'src/core/protected-reader.ts': { n: 1, why: 'the Walnut app or its reader helper' },
  'src/core/pull-requests/providers.ts': { n: 1, why: '`gh`' },
  'src/core/approvals/caller-proof.ts': { n: 1, why: '`lsof`, `ss`, `ps`' },
  'src/core/calendar/sources/eventkit.ts': { n: 1, why: 'the Walnut app or its calendar helper' },
  'src/core/leader/switch/switch-command.ts': { n: 1, why: 'walnut itself (serverCommand)' },
  'src/core/leader/switch/standby-switch.ts': { n: 1, why: 'walnut itself (serverCommand): the switch command a standby page key starts on this machine' },
  'src/core/leader/switch/side.ts': { n: 1, why: 'a machine\'s start_command or walnut itself, in a switch job (not the server)' },
  'src/core/leader/switch/peer.ts': { n: 1, why: 'walnut itself (serverCommand)' },
  'src/core/store-format-probe.ts': { n: 1, why: 'a built walnut file (the `walnut session-prompts` command)' },
  'src/core/stt/engine-whisper-server.ts': { n: 1, why: 'the whisper-server binary' },
  'src/core/stt/cleanup-mlx.ts': { n: 1, why: 'the configured python' },
  'src/core/stt/python-daemon.ts': { n: 1, why: 'the configured python' },
  'src/core/stt/setup-stream.ts': { n: 1, why: 'brew, uv, pip or python (speech setup)' },
  'src/core/stt/engine-llama.ts': { n: 1, why: 'the llama-server binary' },
  'src/core/backup/restore-drill-boot.ts': { n: 1, why: 'walnut itself: the drill\'s trial server' },
  'src/core/vault/pass-cli.ts': { n: 1, why: 'the command after `--` of `walnut pass` (a CLI command, not the server)' },
  'src/core/vault/child-run.ts': { n: 1, why: '`security`, `sysctl`, or the bitwarden CLI' },
  'src/core/browser-control/browser-wake.ts': { n: 1, why: '`open`' },
  'src/core/browser-control/extension-install.ts': { n: 1, why: '`pbcopy` or `open`' },
  'src/integrations/git-sync.ts': { n: 2, why: '`git`, or /bin/sh around it (git itself may reach an ssh remote: git push is an outward door, closed in a trial)' },
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

interface Found {
  ws: number; ssh: number; conn: number; inproc: number; proc: number; gate: number
  /** In a gate file: the sites no enclosing function of which calls the gate, as "<kind> in <function>". */
  ungated: string[]
}

/** child_process calls that start a program. */
const PROCESS_CALLS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'])
/**
 * node:child_process, and src/lib/spawn-off-thread.ts, which has its execFile, exec and spawn by
 * name (started off the event loop): a call through either starts a program.
 */
const CHILD_PROCESS = { has: (mod: string) => mod === 'child_process' || mod === 'node:child_process' || /(^|\/)spawn-off-thread\.js$/.test(mod) }
const WS_MODULES = new Set(['ws', '#ws'])

/**
 * Over the AST (comments and strings never count): WebSocket clients (by any name the ws module or its
 * client is bound to, a dynamic import's destructured alias included), `new DaemonConnection`, ssh or
 * scp as a call's first argument (a literal, or a const of this file holding one), a child_process
 * call whose program this file does not spell (`proc`), the in-process runtime calls, and gate calls.
 */
function scan(text: string, file: string): Found {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  // A client by any name it is imported as, and the usual names (a constructor handed in as a parameter).
  const clients = new Set(['WebSocket', 'WS'])
  const wsModules = new Set<string>()
  const procFns = new Set<string>()
  const procModules = new Set<string>()
  const consts = new Map<string, string>()
  const f: Found = { ws: 0, ssh: 0, conn: 0, inproc: 0, proc: 0, gate: 0, ungated: [] }
  const strip = (n: ts.Expression): ts.Expression =>
    ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) ? strip(n.expression) : n
  const importOf = (n: ts.Expression): string | null => {
    const e = strip(n)
    return ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword && e.arguments[0] && ts.isStringLiteral(e.arguments[0]) ? e.arguments[0].text : null
  }
  const isServer = (name: string) => /Server/.test(name)
  /** `name` is bound to (a part of) `init`: record what it holds. */
  const bind = (name: ts.BindingName, init: ts.Expression): void => {
    const e = strip(init)
    // Promise.all([import('ws'), ...]) into [a, b]: pair them up.
    if (ts.isArrayBindingPattern(name) && ts.isCallExpression(e) && e.expression.getText(sf) === 'Promise.all' && e.arguments[0] && ts.isArrayLiteralExpression(e.arguments[0])) {
      const items = e.arguments[0].elements
      name.elements.forEach((el, i) => { if (ts.isBindingElement(el) && items[i]) bind(el.name, items[i]) })
      return
    }
    const mod = importOf(e)
    if (mod && (WS_MODULES.has(mod) || CHILD_PROCESS.has(mod))) {
      const ws = WS_MODULES.has(mod)
      if (ts.isIdentifier(name)) (ws ? wsModules : procModules).add(name.text)
      else if (ts.isObjectBindingPattern(name)) {
        for (const el of name.elements) {
          if (!ts.isIdentifier(el.name)) continue
          const orig = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text
          if (ws && !isServer(orig)) clients.add(el.name.text)
          if (!ws && PROCESS_CALLS.has(orig)) procFns.add(el.name.text)
        }
      }
      return
    }
    // (await import('ws')).default, (await import('ws')).WebSocket
    if (ts.isIdentifier(name) && ts.isPropertyAccessExpression(e) && WS_MODULES.has(importOf(e.expression) ?? '') && !isServer(e.name.text)) clients.add(name.text)
    if (ts.isIdentifier(name) && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))) consts.set(name.text, e.text)
  }
  /** The program a first argument names, when this file spells it; null when it does not. */
  const program = (n: ts.Expression): string | null => {
    const e = strip(n)
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text
    if (ts.isTemplateExpression(e)) return e.head.text.trim().split(/\s+/)[0] || null
    if (ts.isIdentifier(e)) return consts.get(e.text) ?? null
    if (e.getText(sf) === 'process.execPath') return 'process.execPath'
    return null
  }
  const isSshName = (t: string | null) => t === 'ssh' || t === 'scp'
  const isSsh = (n: ts.Node): boolean => {
    const e = strip(n as ts.Expression)
    if (ts.isBinaryExpression(e)) return isSsh(e.left) || isSsh(e.right)
    if (ts.isConditionalExpression(e)) return isSsh(e.whenTrue) || isSsh(e.whenFalse)
    return isSshName(program(e))
  }
  const pre = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const mod = n.moduleSpecifier.text
      const c = n.importClause
      if (WS_MODULES.has(mod) && c) {
        if (c.name) clients.add(c.name.text)
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) wsModules.add(c.namedBindings.name.text)
        if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) if (!isServer((el.propertyName ?? el.name).text)) clients.add(el.name.text)
      }
      if (CHILD_PROCESS.has(mod) && c) {
        if (c.name) procModules.add(c.name.text)
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) procModules.add(c.namedBindings.name.text)
        if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) if (PROCESS_CALLS.has((el.propertyName ?? el.name).text)) procFns.add(el.name.text)
      }
    }
    if (ts.isVariableDeclaration(n) && n.initializer) bind(n.name, n.initializer)
    ts.forEachChild(n, pre)
  }
  pre(sf)

  // Does a function-like node call the gate anywhere in its body?
  const gated = new Map<ts.Node, boolean>()
  const callsGate = (fn: ts.Node): boolean => {
    let hit = gated.get(fn)
    if (hit !== undefined) return hit
    hit = false
    const walk = (n: ts.Node): void => {
      if (hit) return
      if (ts.isCallExpression(n)) {
        const c = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ''
        if (GATE_CALLS.has(c)) { hit = true; return }
      }
      ts.forEachChild(n, walk)
    }
    walk(fn)
    gated.set(fn, hit)
    return hit
  }
  const nameOf = (fn: ts.Node): string | null => {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isGetAccessor(fn)) && fn.name) return fn.name.getText(sf)
    if (ts.isConstructorDeclaration(fn)) return 'constructor'
    const p = fn.parent
    if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name) return p.name.getText(sf)
    return null
  }
  const site = (kind: string, n: ts.Node): void => {
    if (kind === 'inproc' && ts.isCallExpression(n) && GATED_IN_PROCESS_ENTRIES.includes(n.expression.getText(sf))) return
    let name: string | null = null
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (!ts.isFunctionLike(p)) continue
      if (callsGate(p)) return
      name ??= nameOf(p)
    }
    f.ungated.push(`${kind} in ${name ?? '(top level)'}`)
  }

  const visit = (n: ts.Node): void => {
    if (ts.isNewExpression(n) && (ts.isIdentifier(n.expression) || ts.isPropertyAccessExpression(n.expression))) {
      // `new WebSocket(...)`, `new Alias(...)`, `new mod.WebSocket(...)` and `new wsModule.default(...)` alike.
      const x = n.expression
      const name = ts.isIdentifier(x) ? x.text : x.name.text
      const isClient = ts.isIdentifier(x)
        ? clients.has(name) && !isServer(name)
        : !isServer(name) && (clients.has(name) || (ts.isIdentifier(x.expression) && wsModules.has(x.expression.text)))
      if (isClient) { f.ws++; site('ws', n) }
      if (name === 'DaemonConnection') { f.conn++; site('conn', n) }
    }
    if (ts.isCallExpression(n)) {
      const x = n.expression
      const callee = ts.isIdentifier(x) ? x.text : ts.isPropertyAccessExpression(x) ? x.name.text : ''
      const first = n.arguments[0]
      if (first && isSsh(first)) { f.ssh++; site('ssh', n) }
      else if (first && ((ts.isIdentifier(x) && procFns.has(x.text)) || (ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) && procModules.has(x.expression.text) && PROCESS_CALLS.has(x.name.text)))) {
        if (program(first) === null) f.proc++
      }
      if (GATE_CALLS.has(callee)) f.gate++
      if (IN_PROCESS_CALLS.has(callee)) { f.inproc++; site('inproc', n) }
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
    if (!/WebSocket|\bWS\b|DaemonConnection|ssh|scp|InProcessDaemon|createDaemonRuntime|child_process|spawn-off-thread|['"]#?ws['"]/.test(text)) continue
    const f = scan(text, abs)
    if (f.ws || f.ssh || f.conn || f.inproc || f.proc) found.set(path.relative(ROOT, abs), f)
  }
  it('finds the primitives it relies on', () => {
    expect(found.get('src/providers/daemon-connection.ts')?.conn).toBeGreaterThan(0)
    expect(found.get('src/providers/remote-sh.ts')?.ssh).toBeGreaterThan(0)
    expect(found.get('src/providers/cloud-session-link.ts')?.ws).toBeGreaterThan(0)
  })

  it('every file with a primitive is listed, with its count', () => {
    const got = Object.fromEntries([...found].filter(([, c]) => c.ws || c.ssh || c.conn || c.inproc)
      .map(([f, c]) => [f, { ws: c.ws, ssh: c.ssh, conn: c.conn, inproc: c.inproc }]))
    const want = Object.fromEntries(Object.entries(TRIAL_DIAL_SITES).map(([f, s]) => [f, { ws: s.ws ?? 0, ssh: s.ssh ?? 0, conn: s.conn ?? 0, inproc: s.inproc ?? 0 }]))
    expect(got, 'A new way to reach a daemon or a host: gate it for a trial start (src/providers/daemon-dial-gate.ts, '
      + 'assertNoTrialDial or trialDialRefusal before the dial) and list it in TRIAL_DIAL_SITES, or say why no trial reaches it. '
      + 'One removed: lower its count.').toEqual(want)
  })

  it('a gate file calls the gate', () => {
    const missing = Object.entries(TRIAL_DIAL_SITES).filter(([f, s]) => s.how === 'gate' && !(found.get(f)?.gate ?? 0)).map(([f]) => f)
    expect(missing).toEqual([])
  })

  it('in a gate file every dial goes through the gate: a function around it checks it', () => {
    const ungated = Object.entries(TRIAL_DIAL_SITES).filter(([, s]) => s.how === 'gate')
      .flatMap(([f]) => [...new Set(found.get(f)?.ungated ?? [])].map((site) => `${f}: ${site}`))
    expect(ungated, 'Check the trial gate (assertNoTrialDial or trialDialRefusal) in the function that dials, or in one around it').toEqual([])
  })

  it('the in-process entries a call counts as gated check the gate themselves', () => {
    const file = path.join(ROOT, 'src/providers/in-process-daemon.ts')
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const checks = new Map<string, boolean>()
    for (const st of sf.statements) {
      if (!ts.isFunctionDeclaration(st) || !st.name || !GATED_IN_PROCESS_ENTRIES.includes(st.name.text)) continue
      let hit = false
      const walk = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && GATE_CALLS.has(n.expression.text)) hit = true
        if (!hit) ts.forEachChild(n, walk)
      }
      walk(st)
      checks.set(st.name.text, hit)
    }
    expect(Object.fromEntries(checks)).toEqual(Object.fromEntries(GATED_IN_PROCESS_ENTRIES.map((n) => [n, true])))
  })

  it('sees a client by any binding, ssh through a const, and a program it cannot read', () => {
    const probe = [
      "import { spawn as run, execFile } from 'node:child_process'",
      "const SSH_BIN = 'ssh'",
      'async function a(u: string, bin: string) {',
      "  const { WebSocket: Ws } = await import('ws')",
      "  const [{ WebSocket }, other] = await Promise.all([import('#ws'), import('./x.js')])",
      "  const mod = await import('ws')",
      "  const { WebSocketServer: Wss } = await import('ws')",
      '  new Ws(u); new WebSocket(u); new mod.default(u); new Wss({ port: 0 }); new other.Thing()',
      "  execFile(SSH_BIN, ['h']); run(bin, []); run('git', []); run(`ps -p ${u}`)",
      '}',
    ].join('\n')
    const got = scan(probe, 'probe.ts')
    expect({ ws: got.ws, ssh: got.ssh, proc: got.proc }).toEqual({ ws: 3, ssh: 1, proc: 1 })
    expect(got.ungated).toEqual(['ws in a', 'ws in a', 'ws in a', 'ssh in a'])
  })

  it('every child_process call whose program its file does not spell is listed, with its count', () => {
    const got = Object.fromEntries([...found].filter(([, c]) => c.proc).map(([f, c]) => [f, c.proc]))
    expect(got, 'A program this file does not spell: say where it comes from in PROGRAM_FROM_ELSEWHERE; '
      + 'when it may be ssh, gate the call for a trial start and list the file in TRIAL_DIAL_SITES').toEqual(
      Object.fromEntries(Object.entries(PROGRAM_FROM_ELSEWHERE).map(([f, e]) => [f, e.n])))
    const ungatedSsh = Object.entries(PROGRAM_FROM_ELSEWHERE).filter(([f, e]) => e.ssh && TRIAL_DIAL_SITES[f]?.how !== 'gate').map(([f]) => f)
    expect(ungatedSsh).toEqual([])
    for (const [f, e] of Object.entries(PROGRAM_FROM_ELSEWHERE)) expect(e.why.length, f).toBeGreaterThan(3)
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
