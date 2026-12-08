/**
 * How rehearsal (b)'s driver (real-world.ts, in the dev container) reaches the other machine: a shell command
 * there, a long-lived process there with its stdin and stdout (the agent), and the TCP links between the two
 * loopbacks. Each link keeps ONE port number on both machines (a door URL in the config is read on both), so:
 *
 *   forward(P)   the driver's 127.0.0.1:P reaches the other machine's 127.0.0.1:P
 *   reverse(P)   the other machine's 127.0.0.1:P reaches the driver's 127.0.0.1:P
 *
 * SshTransport: every command is an ssh client of ONE master connection a person opened on the clouddev host
 * (real/ssh-master.sh), through its control socket. The clients never authenticate and never connect on their own
 * (ProxyCommand=/bin/false: a client that finds no master fails at once). The dev container has its own network, so
 * a link is two hops, and nothing of it listens on a TCP address other than 127.0.0.1 (the docker bridge included):
 * the hop between the master (on the host) and the container is a unix socket in the folder of the master's control
 * socket, which both see at the same path and which only its owner can enter (mode 0700, checked):
 *
 *   forward(P)   the master's `-L <dir>/f-P.sock:127.0.0.1:P` (the socket the master listens on, and the other
 *                machine's 127.0.0.1:P behind it) and a relay on the container's 127.0.0.1:P to that socket
 *   reverse(P)   a relay the container listens on at <dir>/r-P.sock to its 127.0.0.1:P, and the master's
 *                `-R 127.0.0.1:P:<dir>/r-P.sock` (the other machine's 127.0.0.1:P, passed to that socket)
 *
 * A socket path is at most 103 bytes (sun_path is 104 on some systems): a longer one is refused, by name, before
 * anything is asked of the master. A closed link cancels the exact spec it asked for and removes its socket file.
 * startRelay refuses to listen on any TCP address but 127.0.0.1.
 *
 * FakeTransport: the driver's own test of itself, with no other machine: a command runs here in a shell (env
 * cleared, cwd /), and the "other machine" is a folder of this computer. Its loopback IS this loopback, so a link
 * is nothing to do: the other side's processes listen and dial on the same 127.0.0.1:P.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import fs from 'node:fs'
import type { Readable } from 'node:stream'

export interface ShResult { code: number | null; out: string; err: string }

export interface Transport {
  /** For messages: `ssh <host>` or `fake (this computer)`. */
  readonly label: string
  /** The other machine's loopback is this one (FakeTransport): links need nothing. */
  readonly sharedLoopback: boolean
  /**
   * A forward or reverse binds a real port (a relay, an ssh -L or -R): false only for FakeTransport, where a link is nothing and no
   * number is bound, so a check of which numbers the links bind (isolation.ts sameNumberVerdict) has nothing to judge.
   */
  readonly tunnelsBind: boolean
  /** A /bin/sh script there; `input` is its stdin (a stream, or bytes). */
  sh(script: string, o?: { input?: Readable | Buffer | string; timeoutMs?: number; args?: string[] }): Promise<ShResult>
  /** A /bin/sh script there that keeps running, its stdin and stdout piped to here (the agent). */
  spawn(script: string): ChildProcessWithoutNullStreams
  /**
   * This computer reaches the other machine's 127.0.0.1:`port`: resolves to the port of this computer that does (a relay of its
   * own pick, listen(0), never `port` itself, so a number the other machine's OS chose is never bound here under that number:
   * run c509f8, B's daemon took 53092 on the Mac and the relay for it found 53092 held on clouddev). One loopback: `port`.
   * `here`: listen at that port instead, only for a port the run chose below both computers' ephemeral ranges.
   */
  forward(port: number, o?: { here?: number }): Promise<number>
  /** A forward(port) closed again: the master's forward cancelled and its relay closed. */
  unforward(port: number): Promise<void>
  reverse(port: number): Promise<void>
  /** A reverse(port) closed again (the master's -R cancelled, its relay closed): the real tunnel red control cuts B's way to a port, then reverse(port) puts it back. Nothing when it is not open. */
  unreverse(port: number): Promise<void>
  /** Every link closed; the master connection too when `master` (SshTransport). */
  close(o?: { master?: boolean }): Promise<void>
}

/**
 * Calls by key that join while one is in flight and keep its value once it is done; a failed call is dropped, so the next one tries
 * again. A forward is opened once however often it is asked for at the same time (the 1 s follower of B's daemon port asks while the
 * first forward of that port still waits for the master: a second -R, the live socket removed, a relay leaked).
 */
export class OncePerKey<K, V> {
  private readonly m = new Map<K, Promise<V>>()
  run(k: K, start: () => Promise<V>): Promise<V> {
    const have = this.m.get(k)
    if (have) return have
    const p = start()
    this.m.set(k, p)
    p.catch(() => { if (this.m.get(k) === p) this.m.delete(k) })
    return p
  }
  /** Drops `k` now (a call in flight goes on; the next run of `k` starts anew). */
  drop(k: K): void { this.m.delete(k) }
  /** Drops `k` once its call settled; false when there was none. */
  async forget(k: K): Promise<boolean> {
    const p = this.m.get(k)
    if (!p) return false
    await p.catch(() => {})
    if (this.m.get(k) === p) this.m.delete(k)
    return true
  }
}

/**
 * One call at a time per key, in the order asked: a forward of P and its unforward never overlap, so an unforward's teardown cannot
 * close the relay of a forward asked during it (that one runs after).
 */
export class KeyLock<K> {
  private readonly tail = new Map<K, Promise<unknown>>()
  run<T>(k: K, fn: () => Promise<T>): Promise<T> {
    const p = (this.tail.get(k) ?? Promise.resolve()).catch(() => {}).then(fn)
    this.tail.set(k, p)
    void p.catch(() => {}).finally(() => { if (this.tail.get(k) === p) this.tail.delete(k) })
    return p
  }
}

/**
 * Forwards by port: calls at once join one (OncePerKey), and a forward and an unforward of one port run one after the other (KeyLock).
 * An unforward drops the kept port at once, so a forward asked during its teardown opens anew after it, never the port being closed.
 */
export class PortForwards {
  private readonly opened = new OncePerKey<number, number>()
  private readonly lock = new KeyLock<number>()
  forward(port: number, open: () => Promise<number>): Promise<number> { return this.opened.run(port, () => this.lock.run(port, open)) }
  unforward(port: number, teardown: () => Promise<void>): Promise<void> { this.opened.drop(port); return this.lock.run(port, teardown) }
}

/** Single quotes for /bin/sh (and zsh, bash): the argument as one word. */
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

function collect(child: ChildProcessWithoutNullStreams, o: { input?: Readable | Buffer | string; timeoutMs?: number }): Promise<ShResult> {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d })
    const t = o.timeoutMs ? setTimeout(() => { err += `\n(timed out after ${o.timeoutMs} ms)`; child.kill('SIGTERM') }, o.timeoutMs) : null
    child.on('close', (code) => { if (t) clearTimeout(t); resolve({ code, out, err }) })
    child.on('error', (e) => { err += e.message })
    child.stdin.on('error', () => { /* the script ended before it read all its input */ })
    if (o.input === undefined) child.stdin.end()
    else if (typeof o.input === 'string' || Buffer.isBuffer(o.input)) child.stdin.end(o.input)
    else o.input.pipe(child.stdin)
  })
}

/** One end of a relay: a TCP address, or a unix socket path. */
export type Endpoint = { host: string; port: number } | { path: string }

/** A socket path is at most this many bytes (sun_path is 104 on some systems, with its end byte). */
export const MAX_SOCKET_PATH = 103

/**
 * A relay: listen on `listen`, each connection piped to `to`. Half open both ways, as ssh's own forward is: one
 * side's end is passed on, and the other side may still answer. A TCP listener is on 127.0.0.1 only (refused
 * otherwise: nothing of rehearsal (b) may listen on an address the docker bridge or the network can reach); a unix
 * listener's file is removed when it closes.
 */
export async function startEndpointRelay(listen: Endpoint, to: Endpoint): Promise<{ close: () => Promise<void>; port: number }> {
  if ('host' in listen && listen.host !== '127.0.0.1') throw new Error(`relay: refusing to listen on ${listen.host}:${listen.port}: only 127.0.0.1 (or a unix socket) is allowed`)
  for (const e of [listen, to]) if ('path' in e && Buffer.byteLength(e.path) > MAX_SOCKET_PATH) throw new Error(`relay: the socket path ${e.path} is ${Buffer.byteLength(e.path)} bytes: use a folder with a shorter path (at most ${MAX_SOCKET_PATH})`)
  if ('path' in listen) fs.rmSync(listen.path, { force: true })
  const socks = new Set<net.Socket>()
  const server = net.createServer({ allowHalfOpen: true }, (a) => {
    const b = net.connect({ ...('path' in to ? { path: to.path } : { port: to.port, host: to.host }), allowHalfOpen: true })
    socks.add(a); socks.add(b)
    const kill = () => { a.destroy(); b.destroy() }
    a.on('error', kill); b.on('error', kill)
    // Closed once both of its directions ended: the other socket has nothing left to carry.
    a.on('close', () => { b.destroy(); socks.delete(a) })
    b.on('close', () => { a.destroy(); socks.delete(b) })
    a.pipe(b); b.pipe(a)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    if ('path' in listen) server.listen({ path: listen.path }, () => resolve())
    else server.listen(listen.port, listen.host, () => resolve())
  })
  const addr = server.address()
  return {
    // The TCP port it listens on (its own pick when `listen.port` is 0); 0 for a unix socket.
    port: addr && typeof addr === 'object' ? addr.port : 0,
    close: () => new Promise<void>((r) => {
      for (const s of socks) s.destroy()
      server.close(() => { if ('path' in listen) fs.rmSync(listen.path, { force: true }); r() })
    }),
  }
}

/**
 * The relay of a forward: on 127.0.0.1 at a port this computer's OS picks (listen(0)), to `to`. Never at `notPort`, the number
 * the other machine chose for its end: a pick equal to it by chance is closed and another taken, so a forward never binds the
 * other machine's number here (run c509f8).
 */
export async function startForwardRelay(to: Endpoint, notPort: number, o: { here?: number } = {}): Promise<{ close: () => Promise<void>; port: number }> {
  // `here`: a port the run chose below both ephemeral ranges (Transport.forward), the one case that listens at a given number.
  if (o.here !== undefined) return startEndpointRelay({ host: '127.0.0.1', port: o.here }, to)
  for (let i = 0; ; i++) {
    const r = await startEndpointRelay({ host: '127.0.0.1', port: 0 }, to)
    if (r.port !== notPort) return r
    await r.close()
    if (i >= 20) throw new Error(`relay: this computer kept handing out port ${notPort}, the other machine's own number`)
  }
}

/**
 * The port of this computer that reaches B's `port` (`localOf`: each open forward's own port here). With no forward of it open,
 * B's number is no answer (run c509f8: that number here is whatever this computer's OS gave it to): it throws, so the connection
 * that asked is closed (the links take a throw as a target that is gone). Only the pure fake (FakeTransport, its links bind
 * nothing) answers B's number: there it is the same port, on the one loopback.
 */
export function forwardedHere(localOf: ReadonlyMap<number, number>, port: number, t: { tunnelsBind: boolean }): number {
  const here = localOf.get(port)
  if (here !== undefined) return here
  if (!t.tunnelsBind) return port
  throw new Error(`no forward of B's port ${port} is open: not dialed here under B's number`)
}

/** A TCP relay on 127.0.0.1:port to `toHost:toPort`. */
export function startRelay(host: string, port: number, toHost: string, toPort: number): Promise<{ close: () => Promise<void> }> {
  return startEndpointRelay({ host, port }, { host: toHost, port: toPort })
}

export class FakeTransport implements Transport {
  readonly sharedLoopback = true
  readonly tunnelsBind = false
  readonly label = 'fake (this computer)'
  constructor(private readonly env: Record<string, string> = { PATH: '/usr/local/bin:/usr/bin:/bin' }) {}
  private run(script: string, args: string[] = []): ChildProcessWithoutNullStreams {
    // Detached, as an ssh session is its own: the other machine's processes are no group of the driver's.
    return spawn('/bin/sh', ['-c', script, 'sh', ...args], { env: this.env, cwd: '/', detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  }
  sh(script: string, o: { input?: Readable | Buffer | string; timeoutMs?: number; args?: string[] } = {}): Promise<ShResult> { return collect(this.run(script, o.args), o) }
  spawn(script: string): ChildProcessWithoutNullStreams { return this.run(script) }
  async forward(port: number): Promise<number> { return port }
  async unforward(): Promise<void> {}
  async reverse(): Promise<void> {}
  async unreverse(): Promise<void> {}
  async close(): Promise<void> {}
}

export interface SshOptions {
  host: string
  /** The master's control socket (real/ssh-master.sh open). */
  socket: string
  /** Tests: the ssh program and how it is run (default `ssh`, spawned). */
  spawnSsh?: (args: string[]) => ChildProcessWithoutNullStreams
}

export class SshTransport implements Transport {
  readonly sharedLoopback = false
  readonly tunnelsBind = true
  readonly label: string
  /** `port`: the other machine's port of the link; a forward's relay listens here on `local`, its own pick. */
  private readonly relays: Array<{ kind: 'L' | 'R'; port: number; local?: number; close: () => Promise<void> }> = []
  private readonly forwards: string[][] = []
  /** Where the link sockets live: the folder of the master's control socket. */
  private readonly dir: string
  private dirChecked = false
  private readonly sockFiles: string[] = []
  constructor(private readonly o: SshOptions) {
    this.label = `ssh ${o.host}`
    this.dir = path.dirname(path.resolve(o.socket))
  }

  /** Every client: the master's socket only, never a connection of its own, never a prompt. */
  clientArgs(): string[] {
    return ['-S', this.o.socket, '-o', 'ControlMaster=no', '-o', 'ProxyCommand=/bin/false', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'LogLevel=ERROR']
  }

  private ssh(args: string[]): ChildProcessWithoutNullStreams {
    return this.o.spawnSsh ? this.o.spawnSsh(args) : spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] })
  }

  /** The remote command line: the script given to /bin/sh as one word (the account's login shell parses it). */
  remoteCommand(script: string, args: string[] = []): string {
    return ['exec', '/bin/sh', '-c', shq(script), 'sh', ...args.map(shq)].join(' ')
  }

  /** The master answers (-O check), or why not. */
  async check(): Promise<{ ok: boolean; why: string }> {
    const r = await collect(this.ssh([...this.clientArgs(), '-O', 'check', this.o.host]), { timeoutMs: 15_000 })
    return { ok: r.code === 0, why: (r.err || r.out).trim() }
  }

  sh(script: string, o: { input?: Readable | Buffer | string; timeoutMs?: number; args?: string[] } = {}): Promise<ShResult> {
    return collect(this.ssh([...this.clientArgs(), '-T', this.o.host, this.remoteCommand(script, o.args)]), o)
  }

  spawn(script: string): ChildProcessWithoutNullStreams {
    return this.ssh([...this.clientArgs(), '-T', this.o.host, this.remoteCommand(script)])
  }

  private async control(op: 'forward' | 'cancel', spec: string[]): Promise<void> {
    const r = await collect(this.ssh([...this.clientArgs(), '-O', op, ...spec, this.o.host]), { timeoutMs: 15_000 })
    if (r.code !== 0) throw new Error(`ssh -O ${op} ${spec.join(' ')} ${this.o.host}: ${(r.err || r.out).trim() || `exit ${r.code}`}`)
  }

  /** The socket files' folder is the control socket's: only its owner may enter it (a socket's file mode is not the guard). */
  private checkDir(): void {
    if (this.dirChecked) return
    const st = fs.statSync(this.dir)
    if (!st.isDirectory() || (st.mode & 0o077) !== 0) throw new Error(`${this.dir} (the folder of the master's control socket) is open to other users (mode ${(st.mode & 0o777).toString(8)}): the link sockets go in it, so it must be 0700 (chmod 700 ${this.dir})`)
    this.dirChecked = true
  }

  private sockPath(kind: 'f' | 'r', port: number): string {
    const p = path.join(this.dir, `${kind}-${port}.sock`)
    if (Buffer.byteLength(p) > MAX_SOCKET_PATH) throw new Error(`the link socket path ${p} is ${Buffer.byteLength(p)} bytes (at most ${MAX_SOCKET_PATH}): open the master's control socket in a shorter folder`)
    return p
  }

  private forwardSpec(port: number): string[] { return ['-L', `${this.sockPath('f', port)}:127.0.0.1:${port}`] }

  private readonly forwardsByPort = new PortForwards()
  forward(port: number, o: { here?: number } = {}): Promise<number> { return this.forwardsByPort.forward(port, () => this.openForward(port, o)) }
  private async openForward(port: number, o: { here?: number }): Promise<number> {
    this.checkDir()
    const spec = this.forwardSpec(port)
    const sock = this.sockPath('f', port)
    // A file of an earlier run that ended without cancelling: the master would not replace it (StreamLocalBindUnlink is off).
    fs.rmSync(sock, { force: true })
    this.sockFiles.push(sock)
    await this.control('forward', spec)
    this.forwards.push(spec)
    const relay = await startForwardRelay({ path: sock }, port, o)
    this.relays.push({ kind: 'L', port, local: relay.port, close: relay.close })
    return relay.port
  }

  unforward(port: number): Promise<void> { return this.forwardsByPort.unforward(port, () => this.closeForward(port)) }
  private async closeForward(port: number): Promise<void> {
    const spec = this.forwardSpec(port)
    const i = this.forwards.findIndex((f) => f.join(' ') === spec.join(' '))
    if (i >= 0) { this.forwards.splice(i, 1); await this.control('cancel', spec) }
    fs.rmSync(this.sockPath('f', port), { force: true })
    const j = this.relays.findIndex((r) => r.kind === 'L' && r.port === port)
    if (j >= 0) await this.relays.splice(j, 1)[0]!.close()
  }

  async reverse(port: number): Promise<void> {
    this.checkDir()
    const sock = this.sockPath('r', port)
    this.sockFiles.push(sock)
    const relay = await startEndpointRelay({ path: sock }, { host: '127.0.0.1', port })
    this.relays.push({ kind: 'R', port, close: relay.close })
    const spec = ['-R', `127.0.0.1:${port}:${sock}`]
    await this.control('forward', spec)
    this.forwards.push(spec)
  }

  async unreverse(port: number): Promise<void> {
    const sock = this.sockPath('r', port)
    const spec = ['-R', `127.0.0.1:${port}:${sock}`]
    const i = this.forwards.findIndex((f) => f.join(' ') === spec.join(' '))
    // A cancel the master refused leaves the tunnel up and everything of it recorded (the error goes on, and close() tries again).
    if (i >= 0) { await this.control('cancel', spec); this.forwards.splice(i, 1) }
    const j = this.relays.findIndex((r) => r.kind === 'R' && r.port === port)
    if (j >= 0) await this.relays.splice(j, 1)[0]!.close()
    fs.rmSync(sock, { force: true })
  }

  async close(o: { master?: boolean } = {}): Promise<void> {
    for (const spec of this.forwards.splice(0)) await this.control('cancel', spec).catch(() => {})
    for (const r of this.relays.splice(0)) await r.close().catch(() => {})
    // Only the files this transport made.
    for (const p of this.sockFiles.splice(0)) fs.rmSync(p, { force: true })
    if (o.master) await collect(this.ssh([...this.clientArgs(), '-O', 'exit', this.o.host]), { timeoutMs: 15_000 }).catch(() => null)
  }
}
