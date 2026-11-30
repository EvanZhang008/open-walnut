/**
 * The ways out of a placed plugin's code that are not fetch or node:http(s) (copy-network-guard.ts
 * judges those), on a host replica that runs a plugin for its leader (the experiment
 * plugin_backend_on_host, replica/leader-sends.ts installs it with the leader-counted sender). Code
 * of a placed plugin runs in its plugin scope (outward-send.ts runAsPlugin, set by the loader through
 * markPluginFn); there, outside a send the leader counted (withOutwardSend), each of these is refused
 * before anything leaves, with a sentence that names the plugin and the way:
 *
 *   - a socket to a host that is not this machine or its private network: `net.Socket.prototype
 *     .connect`, which net.connect / net.createConnection / tls.connect / http2.connect and node:http's
 *     own agent all reach on Bun and on Node (a named import of any of them included). Inside a
 *     counted send it goes, and counts as one of its writes. A socket opened by a fetch or an http(s)
 *     request the other guard already judged is not judged again (withJudgedRequest).
 *   - a datagram: `dgram.Socket.prototype.send` (and `connect`) to such a host; `Bun.udpSocket`, by
 *     the host it connects to, else by each datagram's address (send, sendMany).
 *   - a WebSocket: the global constructor, to such a host.
 *   - `Bun.connect` to such a host.
 *   - a child process, counted send or not (what a child sends cannot be counted): node:child_process
 *     through `ChildProcess.prototype.spawn` (spawn, exec, execFile, fork, every import form) and the
 *     module's spawnSync / execSync / execFileSync; on Bun also `Bun.spawn` and `Bun.spawnSync`, which
 *     Bun's child_process calls underneath whatever the import form (so on Bun each form is refused by
 *     two wraps); and every Bun shell where it starts: a shell runs only once its ShellPromise is
 *     awaited or run (`then`, `run`; quiet, text, json, lines, arrayBuffer, bytes and blob go through
 *     `then`), and every shell makes one, so `Bun.$`, what it derives (`Bun.$.nothrow()`, `.throws()`,
 *     `.cwd()`, `.env()`, `new Bun.$.Shell()` and that shell's own `.cwd()`, `.env()`, ...) and a
 *     `Bun.$` taken before the install are all refused, with nothing run.
 *   - a worker thread, counted send or not (it has its own modules, outside every wrap here):
 *     node:worker_threads `Worker` and the global `Worker`.
 *   - a write into the handed-over home (placed-home-guard.ts).
 *
 * Walnut's own call that a plugin's code awaits (asWalnut: the replica's link to its leader) is never
 * refused. Anywhere else (no leader-counted sender in this process: the leader, a copy, the experiment
 * off) every wrap passes the call straight on.
 *
 * NOT covered, exactly (none of these can be seen from JavaScript in this process):
 *   - on Bun, a named or namespace import of a node:child_process sync function is covered only
 *     through Bun.spawnSync, and of `Worker` from node:worker_threads not at all: Bun binds named
 *     imports of a built-in module to the functions it had first, so a wrap of the module object does
 *     not reach them (Node's syncBuiltinESMExports does; it runs here and is a no-op on Bun);
 *   - a function or class taken before the guard was installed (`const spawn = Bun.spawn`,
 *     `const { spawnSync } = childProcess`, `const WS = WebSocket`, `const W = Worker`,
 *     `const udp = Bun.udpSocket` at a module's top); the prototype wraps (node:net and node:dgram
 *     sockets, ChildProcess, Bun's ShellPromise) are reached however early the function was taken;
 *   - a connection opened before (a keep-alive socket an earlier judged request left open, reused);
 *   - a native addon, `bun:ffi` (`Bun.FFI`), `process.binding` / `process.dlopen`, a WASI module (`node:wasi`)
 *     given folders: they reach the system without this process's JavaScript;
 *   - code that runs outside the plugin scope: a callback the plugin hands over inside a class
 *     instance, a listener on an emitter of its own (see copy-network-guard.ts), or a scope lost to a
 *     native callback.
 */
import net from 'node:net'
import dgram from 'node:dgram'
import childProcess from 'node:child_process'
import workerThreads from 'node:worker_threads'
import { AsyncLocalStorage } from 'node:async_hooks'
import { syncBuiltinESMExports } from 'node:module'
import { replicaSendPathInstalled } from '../leader/switch/doors.js'
import { currentPluginId, inWalnutCall, placedPluginWriteRefusal } from './outward-send.js'
import { guardHandedOverHomeWrites } from './placed-home-guard.js'

/** This machine, its loopback or a private network: never one of the person's accounts. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h)
    || h === 'host.docker.internal' || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)
}

/** A fetch or an http(s) request copy-network-guard.ts judged: the sockets it opens are not judged again. */
const judged = new AsyncLocalStorage<true>()

export function withJudgedRequest<T>(fn: () => T): T {
  return judged.run(true, fn)
}

/** The placed plugin whose own code runs now, or null (Walnut's code, a judged request, no such replica). */
function placedCaller(): string | null {
  if (!replicaSendPathInstalled() || inWalnutCall() || judged.getStore()) return null
  return currentPluginId()
}

function refusal(message: string): Error {
  return Object.assign(new Error(message), { code: 'placed_plugin_refused' })
}

const COUNTED = "this machine runs it for Walnut's leader, which counts each send once under an id the plugin names (withOutwardSend), so nothing was sent."

/**
 * The refusal of a placed plugin's connection by `way` to `host` (null: no host named, this machine),
 * or null when it may go: not a placed plugin's code, a local host outside a send, or inside a send
 * the leader counted (then it counts as one of the send's writes).
 */
export function placedConnectionRefusal(way: string, host: string | null): Error | null {
  const pluginId = placedCaller()
  if (!pluginId) return null
  const local = host === null || host === '' || isLocalHost(host)
  if (typeof placedPluginWriteRefusal(!local, host ? { method: 'CONNECT', host } : undefined) !== 'string') return null
  return refusal(`${pluginId} opened ${way} to ${host} with no send id: ${COUNTED}`)
}

/** The refusal of a placed plugin's child process or worker (`what`), or null when the caller is not one. */
export function placedProcessRefusal(what: string): Error | null {
  const pluginId = placedCaller()
  if (!pluginId) return null
  return refusal(`${pluginId} started ${what}: this machine runs it for Walnut's leader, which cannot count what a child process or a worker sends, so a placed plugin starts none; nothing ran.`)
}

/** The host a `net.Socket#connect` call names: its options (normalized by net.connect as `[options, cb]`), or `(port, host)`; null for a local path. */
export function socketTarget(args: unknown[]): string | null {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (first && typeof first === 'object') {
    const o = first as { host?: unknown; hostname?: unknown; path?: unknown }
    if (typeof o.path === 'string') return null
    if (typeof o.host === 'string') return o.host
    if (typeof o.hostname === 'string') return o.hostname
    return 'localhost'
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null // a unix socket path
  return typeof args[1] === 'string' ? args[1] : 'localhost'
}

function hostOfUrl(input: unknown): string | null {
  try { return new URL(String(input instanceof URL ? input.href : input)).hostname } catch { return null }
}

type AnyFn = (this: unknown, ...a: unknown[]) => unknown

/**
 * `obj[key]`, wrapped so `check(args)` runs first; a throw of it is the call's. `judgedInside`: what
 * the call does underneath runs as judged (node:dgram on Bun sends through Bun.udpSocket).
 */
function wrapMethod(obj: object, key: string, check: (self: unknown, args: unknown[]) => Error | null, judgedInside = false): void {
  const real = (obj as Record<string, unknown>)[key]
  if (typeof real !== 'function') return
  const fn = real as AnyFn
  const wrapper = function (this: unknown, ...args: unknown[]) {
    const refused = check(this, args)
    if (refused) throw refused
    return judgedInside ? withJudgedRequest(() => fn.apply(this, args)) : fn.apply(this, args)
  }
  Object.defineProperty(wrapper, 'name', { value: fn.name })
  Object.defineProperty(wrapper, 'length', { value: fn.length })
  ;(obj as Record<string, unknown>)[key] = wrapper
}

/** A class or callable replaced by a Proxy whose construct (and call) runs `check` first: statics and instanceof stay. */
function wrapConstructor(obj: object, key: string, check: (args: unknown[]) => Error | null): void {
  const real = (obj as Record<string, unknown>)[key]
  if (typeof real !== 'function') return
  const t = real as new (...a: unknown[]) => unknown
  ;(obj as Record<string, unknown>)[key] = new Proxy(t, {
    construct(target, args, newTarget) {
      const refused = check(args)
      if (refused) throw refused
      return Reflect.construct(target, args, newTarget)
    },
    apply(target, self, args) {
      const refused = check(args)
      if (refused) throw refused
      return Reflect.apply(target as unknown as AnyFn, self, args)
    },
  })
}

/** Like wrapMethod for a call that answers a promise: a refusal rejects it. */
function wrapAsync(obj: object, key: string, check: (args: unknown[]) => Error | null): void {
  const real = (obj as Record<string, unknown>)[key]
  if (typeof real !== 'function') return
  const fn = real as AnyFn
  const wrapper = function (this: unknown, ...args: unknown[]) {
    const refused = check(args)
    if (refused) return Promise.reject(refused)
    return fn.apply(this, args)
  }
  Object.defineProperty(wrapper, 'name', { value: fn.name })
  ;(obj as Record<string, unknown>)[key] = wrapper
}

const BUN_UDP = 'a datagram socket (Bun.udpSocket)'

/** The remote a connected Bun UDP socket sends to, or null. */
function udpRemote(self: unknown): string | null {
  const r = (self as { remoteAddress?: { address?: unknown } | null } | null)?.remoteAddress
  return r && typeof r.address === 'string' ? r.address : null
}

/**
 * Bun.udpSocket: one that connects is judged by its `connect.hostname`; each datagram of one that
 * does not is judged by its address, through the sockets' own prototype (wrapped on the first socket
 * made, as no socket exists before).
 */
function guardBunUdp(bun: Record<string, unknown>): void {
  const real = bun.udpSocket
  if (typeof real !== 'function') return
  let protoWrapped = false
  const wrapProto = (sock: unknown) => {
    if (protoWrapped || !sock || typeof sock !== 'object') return
    protoWrapped = true
    const proto = Object.getPrototypeOf(sock) as object
    wrapMethod(proto, 'send', (self, args) => placedConnectionRefusal(BUN_UDP, typeof args[2] === 'string' ? args[2] : udpRemote(self)))
    wrapMethod(proto, 'sendMany', (self, args) => {
      const list = Array.isArray(args[0]) ? args[0] : []
      if (udpRemote(self) !== null) return placedConnectionRefusal(BUN_UDP, udpRemote(self))
      for (let i = 2; i < list.length; i += 3) {
        const refused = placedConnectionRefusal(BUN_UDP, typeof list[i] === 'string' ? list[i] as string : null)
        if (refused) return refused
      }
      return null
    })
  }
  bun.udpSocket = function udpSocket(this: unknown, ...args: unknown[]) {
    const o = args[0] as { connect?: { hostname?: unknown } } | undefined
    const host = typeof o?.connect?.hostname === 'string' ? o.connect.hostname : null
    const refused = placedConnectionRefusal(BUN_UDP, host)
    if (refused) return Promise.reject(refused)
    return Promise.resolve((real as AnyFn).apply(this, args)).then((sock) => { wrapProto(sock); return sock })
  }
}

/**
 * Every Bun shell, where it starts: its ShellPromise's `then` (an await, and quiet, text, json, lines,
 * arrayBuffer, bytes and blob) answers the refusal as a rejection, and `run` throws it. A shell does
 * nothing before that, so a refused one ran nothing.
 */
function guardBunShells(bun: Record<string, unknown>): void {
  const shellPromise = (bun.$ as { ShellPromise?: { prototype?: object } } | undefined)?.ShellPromise
  const proto = shellPromise?.prototype as Record<string, unknown> | undefined
  if (!proto) return
  const check = () => placedProcessRefusal('a shell (Bun.$)')
  const realThen = proto.then
  if (typeof realThen === 'function') {
    proto.then = function then(this: unknown, ...a: unknown[]) {
      const refused = check()
      if (refused) return Promise.reject(refused).then(a[0] as never, a[1] as never)
      return (realThen as AnyFn).apply(this, a)
    }
  }
  wrapMethod(proto, 'run', check)
}

let installed = false

/**
 * Install every wrap above, once for the life of the process. Called by guardPluginNetworkOnCopy on a
 * replica whose leader-counted sender is installed; each wrap still asks at call time.
 */
export function guardPlacedPluginCode(): void {
  if (installed) return
  installed = true

  wrapMethod(net.Socket.prototype, 'connect', (_self, args) => placedConnectionRefusal('a socket (node:net)', socketTarget(args)))

  wrapMethod(dgram.Socket.prototype, 'send', (self, args) => {
    // send(msg, [offset, length,] port, [address,] [cb]): the address is the string after the port.
    const address = args.slice(1).find((a) => typeof a === 'string') as string | undefined
    let host: string | null = address ?? null
    if (!address) { try { host = (self as dgram.Socket).remoteAddress().address } catch { host = null } }
    return placedConnectionRefusal('a datagram socket (node:dgram)', host)
  }, true)
  wrapMethod(dgram.Socket.prototype, 'connect', (_self, args) => placedConnectionRefusal('a datagram socket (node:dgram)', typeof args[1] === 'string' ? args[1] : null), true)

  if (typeof globalThis.WebSocket === 'function') {
    wrapConstructor(globalThis, 'WebSocket', (args) => placedConnectionRefusal('a WebSocket', hostOfUrl(args[0])))
  }

  const spawnCheck = (what: string) => () => placedProcessRefusal(what)
  wrapMethod(childProcess.ChildProcess.prototype, 'spawn', spawnCheck('a child process (node:child_process)'))
  for (const name of ['spawnSync', 'execSync', 'execFileSync'] as const) {
    wrapMethod(childProcess, name, spawnCheck(`a child process (node:child_process ${name})`))
  }
  wrapConstructor(workerThreads, 'Worker', spawnCheck('a worker thread (node:worker_threads)'))
  if (typeof (globalThis as { Worker?: unknown }).Worker === 'function') wrapConstructor(globalThis, 'Worker', spawnCheck('a worker thread'))

  const bun = (globalThis as { Bun?: Record<string, unknown> }).Bun
  if (bun) {
    wrapMethod(bun, 'spawn', spawnCheck('a child process (Bun.spawn)'))
    wrapMethod(bun, 'spawnSync', spawnCheck('a child process (Bun.spawnSync)'))
    guardBunShells(bun)
    wrapAsync(bun, 'connect', (args) => {
      const o = args[0] as { hostname?: unknown; unix?: unknown } | undefined
      return placedConnectionRefusal('a socket (Bun.connect)', typeof o?.unix === 'string' ? null : typeof o?.hostname === 'string' ? o.hostname : 'localhost')
    })
    guardBunUdp(bun)
  }

  guardHandedOverHomeWrites()

  // Node: a named import of a built-in module sees the wraps of its module object too (a no-op on Bun).
  try { syncBuiltinESMExports() } catch { /* a runtime without it */ }
}
