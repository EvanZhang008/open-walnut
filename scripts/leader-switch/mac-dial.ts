/**
 * Rehearsal (b) with the candidate on a Mac behind a NAT: clouddev cannot dial the Mac, so the Mac dials out. One ssh
 * connection, opened BY the Mac with its own key and known_hosts (the master, started by the operator through host_exec),
 * carries every byte:
 *
 *   control  the agent on the Mac connects to its own 127.0.0.1:<control> (the master's `-L`), which the master carries to a
 *            unix socket the driver listens on here; the agent says `HELLO <token>`, and from then on the socket is the
 *            agent's stdin and stdout (machine-agent.ts `--dial`). The driver never calls Walnut: it waits for the dial.
 *   B dials  reverse(P): the Mac's 127.0.0.1:P (the master's `-L`) to a unix socket in the shared folder, then a relay here
 *            from that socket to 127.0.0.1:P (the code SshTransport has: transport.ts startEndpointRelay). P is always one of the
 *            plan's fixed ports (below both computers' ephemeral ranges): the Mac binds this computer's number, and a number
 *            no OS hands out there is the only kind no process of the Mac takes on its own (reverse refuses any other)
 *   A dials  forward(P): the master's `-R` makes a unix socket in the shared folder, a relay here makes 127.0.0.1:L reach it,
 *            L this computer's own pick, never P (run c509f8: B's daemon took 53092 on the Mac by its listen(0), and a
 *            relay here at 53092 found that number held by another process of clouddev: EADDRINUSE)
 *
 * The ports a run may tunnel are in a plan made before anything starts (make-mac-stage.ts), staged on the Mac, and the agent's
 * `tunnel` operation refuses any other (validateTunnelSpec). Pure functions here are tested on Linux; the ssh calls are
 * checked there against a stand-in ssh program and over a real unix socket, and on the real Mac only by the run.
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable, Writable } from 'node:stream'
import { timingSafeEqual } from 'node:crypto'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { freePort } from '../lib/free-port.mjs'
import { daemonLockPort } from '../../src/providers/daemon-instance-lock.js'
import { MAX_SOCKET_PATH, startEndpointRelay, startForwardRelay, type ShResult, type Transport } from './transport.js'
import type { MachineIO } from './machine-io.js'
import { bMachineDir, daemonSockets, machineDaemonDir } from './socket-room.js'

export interface DialPlan {
  run: string
  /** The run root on the Mac. */
  root: string
  /** The shared folder on clouddev (0700), the same path in the dev container. */
  sd: string
  /** The clouddev alias in the Mac's own ssh config. */
  cd: string
  /** The Mac's loopback port of the control tunnel. */
  control: number
  /**
   * The range a tunnel's port may be in. The world's proxies and TLS fronts take ephemeral ports when it is built, so the
   * five ports B dials are not known before; each is added with the agent's `tunnel` operation (the master starts with the
   * control tunnel only), and the world's own plan (isolation.ts judgeTunnels) says which five are right.
   */
  range: [number, number]
  never: number[]
  /**
   * Where the run's fixed ports come from (A's server, B's server, the decoy): the part of the range below both computers'
   * ephemeral ranges, where no OS hands a port to an outbound connection or a listen(0) (fixedRange). Absent in a plan from
   * before it: such a plan cannot pick a fixed port (pickServerPorts refuses).
   */
  fixed?: [number, number]
  /** The self test's decoy port (S5: a listener the sandbox must refuse), in `fixed`; never one of the run's own ports. */
  decoy?: number
  /**
   * The id of the Walnut task that runs this rehearsal (the stage's --task). The gate takes a quiet window that task opened as the
   * run's own (mac-judge.ts ownQuietWindow). Absent in a plan from before it: any hold file refuses, as it always did.
   */
  task?: string
}

export const agentSocket = (p: DialPlan) => path.join(p.sd, `ag-${p.run}.sock`)
export const reverseSocket = (p: DialPlan, port: number) => path.join(p.sd, `r-${port}.sock`)
export const forwardSocket = (p: DialPlan, port: number) => path.join(p.sd, `f-${port}.sock`)
export const masterSocket = (p: DialPlan) => path.join(p.root, 'run', 'c')

/**
 * Whether a run may use `port` on the Mac at all: inside the plan's range, not the production's, not the control port. The one rule
 * of the agent's `tunnel` operation (validateTunnelSpec) and of every port the driver makes the Mac listen on (DialTransport.macListens).
 */
export const portAllowed = (p: DialPlan, port: number): boolean => Number.isInteger(port) && port >= p.range[0] && port <= p.range[1] && !p.never.includes(port) && port !== p.control

/**
 * The one port a daemon of the run listens on that is not the plan's: its instance lock, a port the product derives from the user id
 * and the daemon's folder (src/providers/daemon-instance-lock.ts: 17000 to 28999, nothing a run can choose). B's daemon, and the
 * runtime a server of B's takes over from it, keep `<root>/machine/daemon` (remote-world.ts), so it is known before anything starts.
 */
export function runLockPort(uid: number, root: string, local = false): number {
  let dir = machineDaemonDir(bMachineDir(root))
  if (local) {
    // The fake Mac is a folder of this computer: the daemon takes its folder's real path (lockDirFor), through links in the folders above it.
    let at = dir
    const rest: string[] = []
    while (!fs.existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at) }
    dir = path.join(fs.realpathSync(at), ...rest)
  }
  return daemonLockPort(uid, dir)
}

/**
 * Of the ports the run's processes listen on at a probe, those that are not the plan's: outside the range, or the production's. The
 * control port (the ssh master's own `-L` of the control tunnel) and `allowed` (the daemon's instance lock, runLockPort) are the
 * listeners of the run that are outside the range by design.
 */
export const portsOutsidePlan = (p: DialPlan, listening: readonly number[], allowed: readonly number[] = []): number[] => listening.filter((n) => n !== p.control && !allowed.includes(n) && !portAllowed(p, n))

/** Why `port` is not one a run may use on the Mac (the words of the agent's refusal), or null. */
export const portProblem = (p: DialPlan, port: number): string | null => (portAllowed(p, port) ? null : `port ${port} is outside the plan's range ${p.range.join(' to ')} or is the production's`)

/**
 * The lowest port of a plan: below every OS's ephemeral range a run meets (Linux 32768, macOS 49152), above the control port
 * (20000 to 29999) and the daemon's instance-lock port (17000 to 28999), so neither is ever inside the range.
 */
export const PLAN_FLOOR = 30000

/**
 * The range a plan holds: from PLAN_FLOOR (or lower, when an OS picks from lower) to the top of either computer's ephemeral
 * range. The world makes up ports on this computer (proxies, TLS fronts: listen(0)) and the Mac's daemon opens one of its own,
 * so the range holds both ephemeral ranges (2026-12-05: a fixed port 4822 below the range; and a Mac's daemon port above a
 * range that stopped at this computer's 60999 would have been the next). The part below both is fixedRange's.
 */
export const planRange = (here: readonly [number, number], mac: readonly [number, number]): [number, number] => [Math.min(PLAN_FLOOR, here[0], mac[0]), Math.max(here[1], mac[1])]

/**
 * The part of `range` below both computers' ephemeral ranges, or null when there is none: the fixed ports of a run come
 * from here (free-port.mjs's rule: a port picked inside an ephemeral range and bound later can be taken in between by any
 * outbound connection or listen(0) of that machine, and the server that binds it then dies with EADDRINUSE).
 */
export function fixedRange(range: readonly [number, number], here: readonly [number, number], mac: readonly [number, number]): [number, number] | null {
  const top = Math.min(here[0], mac[0], range[1] + 1) - 1
  return top >= range[0] ? [range[0], top] : null
}

/** The computers whose ephemeral range the plan's range does not hold, or whose range reaches into the plan's fixed part (each named), or none. */
export function rangeUncovered(range: readonly [number, number], eph: Record<string, readonly [number, number] | null>, fixed?: readonly [number, number]): string[] {
  return Object.entries(eph).flatMap(([who, r]) => (r === null ? [`${who}: its ephemeral port range is unknown`]
    : r[0] < range[0] || r[1] > range[1] ? [`${who}: its OS picks ports from ${r[0]} to ${r[1]}, outside the plan's range ${range.join(' to ')}`]
      : fixed && r[0] <= fixed[1] ? [`${who}: its OS picks ports from ${r[0]}, inside the plan's fixed ports ${fixed.join(' to ')}`] : []))
}

/**
 * The two fixed ports of a run: A's server (A's door for hosts, tunnelled to the Mac) and B's server (a listener on the Mac),
 * both picked free on this computer in the plan's fixed part (below both ephemeral ranges), and not a port the Mac's gate saw
 * listening (`avoid`) nor the self test's decoy. The driver never picks a port from anywhere else in a Mac run (the 4800 base
 * the other modes use is below every plan range).
 */
export async function pickServerPorts(p: DialPlan, avoid: ReadonlySet<number> = new Set(), pick: (range: [number, number]) => Promise<number> = (range) => freePort({ range })): Promise<{ portA: number; portB: number }> {
  const fixed = p.fixed
  if (!fixed) throw new Error(`the plan has no fixed-port range (below both computers' ephemeral ranges): make the stage again`)
  const got: number[] = []
  for (let tries = 0; got.length < 2; tries++) {
    if (tries > 200) throw new Error(`no free port for A and B in the plan's fixed ports ${fixed.join(' to ')} that the Mac does not hold`)
    const port = await pick(fixed)
    if (port >= fixed[0] && port <= fixed[1] && portAllowed(p, port) && port !== p.decoy && !avoid.has(port) && !got.includes(port)) got.push(port)
  }
  return { portA: got[0]!, portB: got[1]! }
}

/**
 * Why `port` may not be reversed (the master's `-L` binds it on the Mac), or null: it must be one of the plan's fixed ports, the part
 * of the range below both computers' ephemeral ranges, as A's and B's servers and the decoy are. A port this computer's OS picked
 * (listen(0): its ephemeral range, which reaches into the Mac's from 49152) could be held on the Mac by then, or handed by the
 * Mac's OS to one of its own processes. A plan from before `fixed`: refused.
 */
export function reverseProblem(p: DialPlan, port: number): string | null {
  if (!p.fixed) return 'the plan has no fixed ports (below both computers\' ephemeral ranges): make the stage again'
  if (port < p.fixed[0] || port > p.fixed[1]) return `port ${port} is not one of the plan's fixed ports ${p.fixed.join(' to ')} (below both computers' ephemeral ranges): the Mac would bind a number its own OS may hand out`
  return null
}

/** A free port of this computer in the plan's fixed ports (below both ephemeral ranges), allowed by the plan, and none of `avoid`. */
export async function pickFixedPort(p: DialPlan, avoid: ReadonlySet<number>, pick: (range: [number, number]) => Promise<number> = (range) => freePort({ range })): Promise<number> {
  const fixed = p.fixed
  if (!fixed) throw new Error(`the plan has no fixed-port range (below both computers' ephemeral ranges): make the stage again`)
  for (let tries = 0; tries < 200; tries++) {
    const port = await pick(fixed)
    if (port >= fixed[0] && port <= fixed[1] && portAllowed(p, port) && port !== p.decoy && !avoid.has(port)) return port
  }
  throw new Error(`no free port in the plan's fixed ports ${fixed.join(' to ')} that the Mac does not hold`)
}

/** Why a plan is not usable (a socket path too long, a port outside the range, a never port), or null. */
export function judgePlan(p: DialPlan): string | null {
  return judgePlanSockets(p, true) ?? judgePlanPorts(p) ?? judgePlanPlace(p)
}

/**
 * The longest unix socket paths of a plan's folders: the shared folder's (the agent's, a tunnel's at the range's longest port),
 * the master's (`master`: a real Mac's; the fake has none), and those B's daemon makes under the root (socket-room.ts).
 */
export const planSockets = (p: DialPlan, master: boolean): string[] => [agentSocket(p), reverseSocket(p, p.range[1]), forwardSocket(p, p.range[1]), ...(master ? [masterSocket(p)] : []), ...daemonSockets(machineDaemonDir(bMachineDir(p.root)))]

/** The unix socket paths a run makes are at most 103 bytes (planSockets). */
export function judgePlanSockets(p: DialPlan, master: boolean): string | null {
  for (const f of planSockets(p, master)) {
    if (Buffer.byteLength(f) > MAX_SOCKET_PATH) return `the socket path ${f} is ${Buffer.byteLength(f)} bytes (at most ${MAX_SOCKET_PATH}): use a shorter folder`
  }
  return null
}

/** The port rules of a plan (the fake Mac enforces them too: its plan is the real Mac's in everything but the folders). */
export function judgePlanPorts(p: DialPlan): string | null {
  if (!Number.isInteger(p.control) || p.control < 1024 || p.control > 65535 || p.never.includes(p.control)) return `the control port ${p.control} is not a plain port outside the production's`
  if (!(p.range[0] >= 1024 && p.range[1] <= 65535 && p.range[0] < p.range[1]) || p.never.some((n) => n >= p.range[0] && n <= p.range[1])) return `the range ${p.range.join(' to ')} must be inside 1024 to 65535 and hold none of the production's ports`
  if (p.control >= p.range[0] && p.control <= p.range[1]) return `the control port ${p.control} is inside the tunnel range`
  if (p.fixed && !(p.fixed[0] >= p.range[0] && p.fixed[1] <= p.range[1] && p.fixed[0] <= p.fixed[1])) return `the fixed ports ${p.fixed.join(' to ')} must be inside the range ${p.range.join(' to ')}`
  if (p.decoy !== undefined && !(portAllowed(p, p.decoy) && (!p.fixed || (p.decoy >= p.fixed[0] && p.decoy <= p.fixed[1])))) return `the decoy port ${p.decoy} must be one of the plan's fixed ports and not the control port`
  return null
}

/** The folder and alias rules of a plan: a real Mac's root is under /private/tmp. */
function judgePlanPlace(p: DialPlan): string | null {
  if (!p.root.startsWith('/private/tmp/') || p.root.split('/').filter(Boolean).length < 3) return `the root ${p.root} must be a folder under /private/tmp`
  if (!/^[A-Za-z0-9._-]+$/.test(p.cd)) return `the ssh alias ${p.cd} must be plain`
  if (p.task !== undefined && !/^[0-9a-f-]{8,}$/.test(p.task)) return `the task id ${JSON.stringify(p.task)} must be at least 8 hex or dash characters`
  return null
}

const SSH_HARD = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'CheckHostIP=no', '-o', 'UpdateHostKeys=no', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'LogLevel=ERROR']

/** The Mac's ssh master (the operator's job S3): the control tunnel T0 only; every other tunnel is added by the agent's `tunnel` operation. */
export function masterArgs(p: DialPlan): string[] {
  return ['-M', '-N', '-S', masterSocket(p), ...SSH_HARD, '-L', `127.0.0.1:${p.control}:${agentSocket(p)}`, p.cd]
}

export type TunnelOp = 'forward' | 'cancel'

/** The only two forms a run ever asks the master for; null when `spec` is one of them for a port of the plan, else why not. */
export function validateTunnelSpec(p: DialPlan, op: string, spec: string[]): string | null {
  if (op !== 'forward' && op !== 'cancel') return `the operation ${op} is not forward or cancel`
  if (spec.length !== 2) return 'a tunnel spec is exactly one -L or -R and its value'
  const [flag, val] = spec as [string, string]
  const inRange = (n: number) => portAllowed(p, n)
  if (flag === '-L') {
    const m = /^127\.0\.0\.1:(\d+):(.+)$/.exec(val)
    if (!m) return `-L ${val}: not 127.0.0.1:<port>:<socket>`
    const port = Number(m[1])
    if (!inRange(port)) return `-L ${val}: port ${port} is outside the plan's range ${p.range.join(' to ')} or is the production's`
    return m[2] === reverseSocket(p, port) ? null : `-L ${val}: the socket must be ${reverseSocket(p, port)}`
  }
  if (flag === '-R') {
    const m = /^(.+):127\.0\.0\.1:(\d+)$/.exec(val)
    if (!m) return `-R ${val}: not <socket>:127.0.0.1:<port>`
    const port = Number(m[2])
    if (!inRange(port)) return `-R ${val}: port ${port} is outside the plan's range ${p.range.join(' to ')} or is the production's`
    return m[1] === forwardSocket(p, port) ? null : `-R ${val}: the socket must be ${forwardSocket(p, port)}`
  }
  return `${flag}: only -L and -R`
}

/** The program and arguments of one validated tunnel change: ssh talking to the master's control socket, no config read. */
export function tunnelCommand(p: DialPlan, op: TunnelOp, spec: string[]): { file: string; args: string[] } {
  const bad = validateTunnelSpec(p, op, spec)
  if (bad) throw new Error(`tunnel refused: ${bad}`)
  return { file: process.env.WALNUT_REHEARSAL_TEST === '1' && process.env.WALNUT_REHEARSAL_SSH ? process.env.WALNUT_REHEARSAL_SSH : '/usr/bin/ssh', args: ['-F', '/dev/null', '-S', masterSocket(p), '-O', op, ...spec, p.cd] }
}

// ---------------------------------------------------------------- the driver's end of the control tunnel

/** A dialed-in socket as an agent process: what AgentIO needs of a child (stdin, stdout, stderr, exit, kill). */
export class SocketProc extends EventEmitter {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  private sock: net.Socket | null = null
  private readonly pending: Buffer[] = []
  private ended = false
  exitCode: number | null = null
  constructor() {
    super()
    const self = this
    this.stdin = new Writable({
      write(chunk: Buffer, _enc, cb) { if (self.sock && !self.sock.destroyed) self.sock.write(chunk, () => cb()); else if (self.ended) cb(); else { self.pending.push(Buffer.from(chunk)); cb() } },
      final(cb) { self.sock?.end(); cb() },
    })
  }
  attach(sock: net.Socket, rest: Buffer): void {
    this.sock = sock
    if (rest.length) this.stdout.write(rest)
    sock.on('data', (d) => this.stdout.write(d))
    sock.on('error', () => { /* its close ends it */ })
    sock.on('close', () => this.finish(0))
    for (const b of this.pending.splice(0)) sock.write(b)
  }
  private finish(code: number): void {
    if (this.ended) return
    this.ended = true
    this.exitCode = code
    this.stdout.end(); this.stderr.end()
    this.emit('exit', code, null)
  }
  kill(): boolean { this.sock?.destroy(); this.finish(143); return true }
  get connected(): boolean { return !!this.sock && !this.sock.destroyed }
}

export interface DialOptions {
  plan: DialPlan
  /** The 32 byte run token (a staged file on the Mac, 0600). */
  token: string
  log?: (s: string) => void
  /** Fake world: the machine's other work (preflight, staging, cleanup) is done by this transport, and the agent is started through it. */
  inner?: Transport
  /** Fake world: the loopback port the stand-in `-L` listens on (the same plain relay as the real master's, here in one process). */
  fakeControlRelay?: boolean
}

export class DialTransport implements Transport {
  readonly sharedLoopback: boolean
  readonly label: string
  readonly inner: Transport | null
  readonly rejected: string[] = []
  private readonly proc = new SocketProc()
  private server: net.Server | null = null
  private io: MachineIO | null = null
  private readonly relays = new Map<string, { close: () => Promise<void>; port: number }>()
  /** Reverse ports whose `-L` the master holds now (it starts with none). */
  private readonly activeL = new Set<number>()
  private readonly activeR = new Set<number>()
  private controlRelay: { close: () => Promise<void> } | null = null
  constructor(readonly o: DialOptions) {
    this.inner = o.inner ?? null
    this.sharedLoopback = !!o.inner
    this.label = o.inner ? 'the Mac (fake: dialed in, one loopback)' : 'the Mac (dialed in)'
    // The fake's plan is checked for its ports too (a real Mac's folders are not the fake's).
    const bad = o.inner ? judgePlanSockets(o.plan, false) ?? judgePlanPorts(o.plan) : judgePlan(o.plan)
    if (bad) throw new Error(bad)
  }

  /** Where the agent dials. Listens on the unix socket (0600 in the 0700 shared folder); the fake also opens the stand-in `-L`. */
  async listen(): Promise<void> {
    const p = this.o.plan
    const sock = agentSocket(p)
    if (Buffer.byteLength(sock) > MAX_SOCKET_PATH) throw new Error(`the socket path ${sock} is longer than ${MAX_SOCKET_PATH} bytes`)
    fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 })
    const st = fs.statSync(path.dirname(sock))
    if ((st.mode & 0o077) !== 0) throw new Error(`${path.dirname(sock)} is open to other users (mode ${(st.mode & 0o777).toString(8)}): it must be 0700`)
    fs.rmSync(sock, { force: true })
    this.server = net.createServer((c) => this.onConnection(c))
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen({ path: sock }, () => resolve()) })
    fs.chmodSync(sock, 0o600)
    this.o.log?.(`dial: listening on ${sock}, waiting for the agent`)
    if (this.o.fakeControlRelay) this.controlRelay = await startEndpointRelay({ host: '127.0.0.1', port: p.control }, { path: sock })
  }

  private onConnection(c: net.Socket): void {
    let buf = Buffer.alloc(0)
    const timer = setTimeout(() => c.destroy(), 10_000)
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      const nl = buf.indexOf(0x0a)
      if (nl < 0) { if (buf.length > 256) c.destroy(); return }
      c.off('data', onData)
      clearTimeout(timer)
      const line = buf.subarray(0, nl).toString('utf8')
      const want = Buffer.from(`HELLO ${this.o.token}`)
      const got = Buffer.from(line)
      const ok = got.length === want.length && timingSafeEqual(got, want)
      if (!ok) { this.rejected.push(`a dial with a wrong hello (${line.slice(0, 5)}...)`); this.o.log?.('dial: a connection with a wrong token was dropped'); c.destroy(); return }
      if (this.proc.connected || this.proc.exitCode !== null) { this.rejected.push(this.proc.connected ? 'a second dial while the agent is connected' : 'a dial after the agent\'s channel ended (one agent per run)'); c.destroy(); return }
      this.o.log?.('dial: the agent on the Mac connected')
      this.proc.attach(c, buf.subarray(nl + 1))
    }
    c.on('data', onData)
    c.on('error', () => { /* closed */ })
  }

  /** Attach the agent's channel once it exists (the tunnel operations go through it). */
  attach(io: MachineIO): void { this.io = io }

  /** The agent as a process: it exists now, its bytes start when the Mac dials. In the fake world the agent is started through the inner transport. */
  spawn(script: string): ChildProcessWithoutNullStreams {
    if (this.inner) {
      // The fake's agent process is a local one that dials (its own stdin and stdout are not the channel).
      const child = this.inner.spawn(script)
      child.stdout.on('data', (d: Buffer) => this.o.log?.(`[agent stdout] ${String(d).trimEnd()}`))
      child.stderr.on('data', (d: Buffer) => this.o.log?.(`[agent stderr] ${String(d).trimEnd()}`))
      child.on('exit', (code) => this.o.log?.(`dial: the fake agent process exited (${code})`))
    }
    return this.proc as unknown as ChildProcessWithoutNullStreams
  }

  /** Commands of the run: the fake runs them through its inner transport (it is the operator); on the Mac only these two reach the agent. */
  async sh(script: string, o: { input?: Readable | Buffer | string; timeoutMs?: number; args?: string[] } = {}): Promise<ShResult> {
    if (this.inner && !script.startsWith('@op:')) return this.inner.sh(script, o)
    if (script === 'true') { if (!this.io) throw new Error('no agent yet'); await this.io.op('ping'); return { code: 0, out: '', err: '' } }
    if (script.startsWith('@op:snapshot.sh')) {
      if (!this.io) throw new Error('no agent yet')
      const [root, ...also] = o.args ?? []
      return { code: 0, out: await this.io.op('snapshot', root ?? '', also), err: '' }
    }
    return { code: 2, out: '', err: `the dialed-in Mac runs no shell script of its own from here (${script.slice(0, 40)}): the operator runs it through host_exec` }
  }

  /**
   * A port the run makes a process on the Mac listen on without any tunnel (B's server): the sandbox allows every loopback port
   * but the production's, so the plan's rule is the driver's to keep. Real and fake alike.
   */
  macListens(port: number, what: string): void {
    const bad = portProblem(this.o.plan, port)
    if (bad) throw new Error(`${what}: ${bad}`)
  }

  private async tunnel(op: TunnelOp, spec: string[]): Promise<void> {
    if (!this.io) throw new Error('tunnel: no agent yet')
    const r = await this.io.op('tunnel', op, spec)
    if (!r.ok) throw new Error(`ssh -O ${op} ${spec.join(' ')}: ${r.why}`)
  }

  /**
   * A runs a relay to B: this computer's 127.0.0.1:L reaches B's 127.0.0.1:P (the master's `-R` and a relay here); resolves to L,
   * this computer's own pick and never P (transport.ts startForwardRelay). The fake Mac is one loopback and opens no tunnel, but
   * its relay is as real: it listens here at its own pick and dials B's P directly, so a forward that bound B's number here
   * would find it held by B itself (EADDRINUSE at every S0, where the real Mac met it only when clouddev happened to hold it).
   */
  async forward(port: number, o: { here?: number } = {}): Promise<number> {
    const p = this.o.plan
    const sock = forwardSocket(p, port)
    const have = this.relays.get(`f${port}`)
    if (have) return have.port
    if (this.inner) {
      // It refuses what the real agent refuses (the same function).
      tunnelCommand(p, 'forward', ['-R', `${sock}:127.0.0.1:${port}`])
      const relay = o.here !== undefined ? await startEndpointRelay({ host: '127.0.0.1', port: o.here }, { host: '127.0.0.1', port }) : await startForwardRelay({ host: '127.0.0.1', port }, port)
      this.relays.set(`f${port}`, relay)
      return relay.port
    }
    fs.rmSync(sock, { force: true })
    await this.tunnel('forward', ['-R', `${sock}:127.0.0.1:${port}`])
    this.activeR.add(port)
    const relay = o.here !== undefined ? await startEndpointRelay({ host: '127.0.0.1', port: o.here }, { path: sock }) : await startForwardRelay({ path: sock }, port)
    this.relays.set(`f${port}`, relay)
    return relay.port
  }

  async unforward(port: number): Promise<void> {
    const sock = forwardSocket(this.o.plan, port)
    if (this.inner) { tunnelCommand(this.o.plan, 'cancel', ['-R', `${sock}:127.0.0.1:${port}`]); await this.relays.get(`f${port}`)?.close(); this.relays.delete(`f${port}`); return }
    if (this.activeR.delete(port)) await this.tunnel('cancel', ['-R', `${sock}:127.0.0.1:${port}`])
    await this.relays.get(`f${port}`)?.close(); this.relays.delete(`f${port}`)
    fs.rmSync(sock, { force: true })
  }

  /**
   * B reaches this computer's 127.0.0.1:P: a relay here from the shared socket, and the master's `-L` added with the tunnel
   * operation. The `-L` binds P on the Mac, a number this computer chose: P must be one of the plan's fixed ports (below both
   * ephemeral ranges, reverseProblem), so no process of the Mac is handed it by the OS. Real and fake alike.
   */
  async reverse(port: number): Promise<void> {
    const p = this.o.plan
    const sock = reverseSocket(p, port)
    const bad = () => { const why = reverseProblem(p, port); if (why) throw new Error(`reverse ${port}: ${why}`) }
    // The fake refuses what the real agent refuses first (the same function), then what this computer refuses for both.
    if (this.inner) { tunnelCommand(p, 'forward', ['-L', `127.0.0.1:${port}:${sock}`]); bad(); return }
    bad()
    if (!this.relays.has(`r${port}`)) this.relays.set(`r${port}`, await startEndpointRelay({ path: sock }, { host: '127.0.0.1', port }))
    if (!this.activeL.has(port)) { await this.tunnel('forward', ['-L', `127.0.0.1:${port}:${sock}`]); this.activeL.add(port) }
  }

  /** The real tunnel red control: B's way to the port is cut (the master's `-L` cancelled, the relay closed). */
  async unreverse(port: number): Promise<void> {
    const p = this.o.plan
    const sock = reverseSocket(p, port)
    if (this.inner) { tunnelCommand(p, 'cancel', ['-L', `127.0.0.1:${port}:${sock}`]); return }
    if (this.activeL.has(port)) { await this.tunnel('cancel', ['-L', `127.0.0.1:${port}:${sock}`]); this.activeL.delete(port) }
    await this.relays.get(`r${port}`)?.close(); this.relays.delete(`r${port}`)
    fs.rmSync(sock, { force: true })
  }

  async close(): Promise<void> {
    for (const [k, r] of [...this.relays]) { await r.close().catch(() => {}); this.relays.delete(k) }
    await this.controlRelay?.close().catch(() => {})
    this.controlRelay = null
    this.proc.kill()
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
    this.server = null
    fs.rmSync(agentSocket(this.o.plan), { force: true })
    for (const port of [...this.activeL]) fs.rmSync(reverseSocket(this.o.plan, port), { force: true })
    await this.inner?.close().catch(() => {})
  }
}

/** The agent's end: dial 127.0.0.1:<port> (retrying while the master comes up), say hello. Returns the connected socket. */
export async function dialDriver(addr: string, token: string, o: { waitMs?: number; log?: (s: string) => void } = {}): Promise<net.Socket> {
  const m = /^127\.0\.0\.1:(\d+)$/.exec(addr)
  if (!m) throw new Error(`--dial must be 127.0.0.1:<port> (loopback only), not ${addr}`)
  const deadline = Date.now() + (o.waitMs ?? 120_000)
  for (;;) {
    try {
      const sock = await new Promise<net.Socket>((resolve, reject) => { const s = net.connect({ host: '127.0.0.1', port: Number(m[1]) }, () => resolve(s)); s.once('error', reject) })
      sock.write(`HELLO ${token}\n`)
      return sock
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`no dial to ${addr} within ${(o.waitMs ?? 120_000) / 1000} s: ${(err as Error).message}`)
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

/** The environment of the agent on the other machine (the operator's start command and the driver's world both use it). */
/**
 * `macShape` (the Mac, and the fake Mac that stands in for it): the run's processes run under a sandbox that refuses setuid programs,
 * so `ps` is the root's own in a folder of its own (`<root>/psbin/ps`, linked as `<root>/bin/ps`: the ps broker's client script,
 * written by real/mac/prepare.sh and real/fake-mac/prepare.sh; mac-ps-broker.ts; src/utils/ps-program.ts), and the server's stall
 * recorder, whose memory sample runs the setuid `top` on a Mac, is off.
 */
export function agentEnvFor(R: string, mac: boolean, macShape = mac): Record<string, string> {
  const bDir = bMachineDir(R)
  return {
    ...(macShape ? { WALNUT_PS_PROGRAM: `${R}/psbin/ps`, WALNUT_STALL_RECORDER: '0' } : {}),
    HOME: bDir, USERPROFILE: bDir, TMPDIR: `${R}/tmp`, LANG: mac ? 'en_US.UTF-8' : 'C.UTF-8',
    XDG_STATE_HOME: `${bDir}/.local/state`, XDG_DATA_HOME: `${bDir}/.local/share`, XDG_CONFIG_HOME: `${bDir}/.config`, XDG_CACHE_HOME: `${bDir}/.cache`,
    // A Mac: system tools and the run's own bun only (no Homebrew, no /usr/local: the account's own claude, walnut and ssh are not on it).
    PATH: mac ? `${R}/bin:/usr/bin:/bin` : `${R}/bin:/usr/local/bin:/usr/bin:/bin`, NODE_EXTRA_CA_CERTS: `${R}/tls/cert.pem`,
    WALNUT_REHEARSAL_ROOT: R, WALNUT_REHEARSAL_PIDS: `${R}/run/pids.jsonl`,
    // The daemon and log dirs are chosen at module load (src/lib/daemon-dir.ts): with none named, that choice stats the
    // production's /tmp/open-walnut and reads its daemon.pid (run 312589: the Mac's sandbox denied it). B's own processes get
    // their own dirs from the world; this one is the agent's and S5's load check's, and nothing runs from it.
    WALNUT_DAEMON_DIR: `${R}/run/agent-daemon-dir`,
  }
}
