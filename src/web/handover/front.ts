/**
 * The port front of a server that can hand over (experiment restart_handover): a `node:net`
 * listener that feeds every accepted socket into the existing `node:http` server
 * (`emit('connection')`). Bun's own `node:http` ignores reusePort on macOS; `node:net` honours it,
 * so an old and a new server can both be bound to the same port for a moment.
 *
 * SO_REUSEPORT only for a handover's window: the listener is exclusive (no other socket, of any
 * user, may bind its port) except from the old server's `ok` to the new one's takeover. `share()`
 * puts a listener with SO_REUSEPORT in its place, `unshare()` an exclusive one: a socket's
 * SO_REUSEPORT cannot change once bound, so each is a close and a bind, about a millisecond in
 * which a connection queued at the closed listener may be reset (the web client asks again once).
 *
 * Until `open()`, the front is a gate: an accepted socket is held, paused (nothing read), so
 * an HTTP request or a websocket upgrade waits instead of being refused. A socket held longer
 * than GATE_HOLD_MAX_MS gets a 503 and is closed. `open()` lets the held ones through, in order.
 *
 * `attach()` makes the http server read as listening on the front (address(), listening, close()
 * and closeAllConnections()), so code that asks the http server keeps working unchanged.
 */
import net from 'node:net'
import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http'
import { HANDOVER_RAW_503 } from './protocol.js'

/** The longest a socket waits at a closed gate before it is answered 503 (ms). */
export const GATE_HOLD_MAX_MS = 30_000
/** How long a listener swap keeps binding when another socket took the port in its gap (ms). */
export const SWAP_RETRY_MS = 10_000
/** After a swap left the front with no listener: the first wait before it binds again, and the longest (ms). */
export const REBIND_FIRST_DELAY_MS = 100
export const REBIND_MAX_DELAY_MS = 5_000

export interface PortFront {
  /** Feed sockets into this http server (once). */
  attach(server: HttpServer): void
  /** Let the held sockets and every later one through. */
  open(): void
  readonly isOpen: boolean
  /** Sockets waiting at the gate now. */
  heldCount(): number
  /** The longest any socket waited at the gate so far (ms). */
  longestHoldMs(): number
  /** Stop accepting (idempotent). Accepted sockets stay as they are. */
  closeListener(): Promise<void>
  /** A handover that failed: the held sockets get the 503 the web client asks again on, at once. */
  turnAwayHeld(): void
  /** The listener lets a second socket bind its port (SO_REUSEPORT): a handover's window only. */
  readonly shared: boolean
  /** The front holds a listener (false only while a swap could not bind the port again; it keeps trying). */
  readonly listening: boolean
  /**
   * How many times a swap closed the listener to bind another in its place. Each is the gap the
   * header names: a connection queued at the closed listener, or one that came in the gap, is reset
   * or refused once, by the kernel, and nothing here can hand it over (SO_REUSEPORT cannot change on a
   * bound socket, and an exclusive listener blocks a second bind). A client asks again once.
   */
  readonly swaps: number
  /** Open the port to the next server (idempotent). True once the listener is shared. */
  share(): Promise<boolean>
  /** Close the port to every other socket again (idempotent). False when it could not get an exclusive listener back. */
  unshare(): Promise<boolean>
  address(): net.AddressInfo | null
  /**
   * A handover's stop: every keep-alive connection with no request in flight closes now (a client
   * asks again on a new one, which reaches the new server), and each busy one closes once its last
   * answer went. Upgraded sockets are left to the websocket close, and one that has not carried a
   * request yet to the turn-away. Answers how many closed now.
   */
  quiesce(): number
  /** The 'request' listener the front counts requests with (a quiesce keeps it). */
  readonly requestTracker: (req: IncomingMessage, res: ServerResponse) => void
}

export interface BindFrontOptions {
  port: number
  host?: string
  /** Opened at once (a cold start): no gate. */
  open?: boolean
  holdMaxMs?: number
  /** Bound with SO_REUSEPORT (the new server beside the old one); else exclusive. */
  shared?: boolean
  /** How long a swap keeps trying for the kind it wants (SWAP_RETRY_MS; a test's shorter). */
  swapRetryMs?: number
  log?(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

/** Bind the front once the port is free, retrying the moment it is (port-hold.ts listenAfterHold): a cold start, or an old server that could not co-bind. */
export async function bindFrontWhenFree(o: BindFrontOptions): Promise<PortFront> {
  const { listenAfterHold } = await import('../port-hold.js')
  const holder: { front?: PortFront } = {}
  await listenAfterHold(async () => { holder.front = await bindFront(o) })
  return holder.front!
}

/** Bind the front. Rejects as listen does (EADDRINUSE when the port is held, or held without SO_REUSEPORT when `shared`). */
export async function bindFront(o: BindFrontOptions): Promise<PortFront> {
  const holdMaxMs = o.holdMaxMs ?? GATE_HOLD_MAX_MS
  let target: HttpServer | null = null
  let isOpen = o.open === true
  let longest = 0
  const held: Array<{ socket: net.Socket; at: number; timer: ReturnType<typeof setTimeout> }> = []
  const tracked = new Set<net.Socket>()
  // Requests in flight per connection, and the connections an upgrade took (the websocket close ends those).
  const busy = new Map<net.Socket, number>()
  const upgraded = new WeakSet<net.Socket>()
  // Connections that answered a request: only such a one is an idle keep-alive (a new one may carry its first request now).
  const served = new WeakSet<net.Socket>()
  let quiescing = false
  const requestTracker = (req: IncomingMessage, res: ServerResponse) => {
    const s = req.socket as net.Socket
    busy.set(s, (busy.get(s) ?? 0) + 1)
    res.once('close', () => {
      served.add(s)
      const n = (busy.get(s) ?? 1) - 1
      if (n > 0) { busy.set(s, n); return }
      busy.delete(s)
      if (quiescing) s.end()
    })
  }

  const pass = (socket: net.Socket) => {
    if (socket.destroyed) return
    tracked.add(socket)
    socket.once('close', () => tracked.delete(socket))
    target!.emit('connection', socket)
    socket.resume()
  }
  const accept = (socket: net.Socket) => {
    // First of all: a client gone while its socket is held, or as its 503 is written, must not end the process.
    socket.on('error', () => {})
    if (isOpen && target) { pass(socket); return }
    const entry = {
      socket,
      at: Date.now(),
      timer: setTimeout(() => {
        const i = held.indexOf(entry)
        if (i >= 0) held.splice(i, 1)
        longest = Math.max(longest, Date.now() - entry.at)
        try { socket.end(HANDOVER_RAW_503) } catch { socket.destroy() }
      }, holdMaxMs),
    }
    entry.timer.unref?.()
    socket.once('close', () => {
      const i = held.indexOf(entry)
      if (i >= 0) { held.splice(i, 1); clearTimeout(entry.timer) }
    })
    held.push(entry)
  }
  const listenOne = (reusePort: boolean) => new Promise<net.Server>((resolve, reject) => {
    const l = net.createServer({ pauseOnConnect: true }, accept)
    const onError = (err: Error) => { l.off('listening', onListening); reject(err) }
    const onListening = () => {
      l.off('error', onError)
      // An accept error after the bind (EMFILE under load) must not end the process.
      l.on('error', () => {})
      resolve(l)
    }
    l.once('error', onError)
    l.once('listening', onListening)
    l.listen({ port: o.port, ...(o.host ? { host: o.host } : {}), reusePort })
  })
  // The listener and its kind; null only while a swap could not bind the port again.
  let shared = o.shared === true
  let listener: net.Server | null = await listenOne(shared)
  // The kind the last share() or unshare() asked for: every swap heads back to it.
  let wanted = shared
  let closed: Promise<void> | null = null
  // The port is let go at once (close() unbinds before it returns); its callback would wait for
  // every accepted socket to end, which the http server's own close and cut see to.
  const closeListener = () => {
    closed ??= new Promise<void>((resolve) => { listener?.close(); listener = null; setImmediate(resolve) })
    return closed
  }
  const port = { port: o.port }
  // One bind of `kind` in place of the listener (closed first: SO_REUSEPORT cannot change on a bound socket).
  const bindAs = async (kind: boolean): Promise<boolean> => {
    if (closed) return false
    try {
      const l = await listenOne(kind)
      // Let go while it bound (the stop): it must not keep the port.
      if (closed) { l.close(); return false }
      listener = l
      shared = kind
      return true
    } catch { return false }
  }
  // One swap at a time; none once the listener was let go.
  let swapping: Promise<boolean> = Promise.resolve(true)
  let swaps = 0
  /**
   * Head to the wanted kind: close the listener and bind one of that kind in its place. A bind that
   * fails (another socket took the port in the gap, or still holds it beside this one) takes the other
   * kind, so the front keeps a listener, and tries the wanted kind again, for up to SWAP_RETRY_MS. Then
   * it says so as an error and keeps what it has; the next share() or unshare() heads to its own kind
   * again from there. With no listener at all it never stays off the port: it keeps binding, with a
   * backoff, until it holds one again (rebindUntilHeld). True when the front holds the wanted kind.
   */
  const swap = (want: boolean): Promise<boolean> => {
    wanted = want
    swapping = swapping.then(async () => {
      const at = () => listener !== null && shared === wanted
      if (closed) return false
      if (at()) return true
      const triedMs = o.swapRetryMs ?? SWAP_RETRY_MS
      const until = Date.now() + triedMs
      for (let i = 0; ; i++) {
        const goal = wanted
        if (listener) { listener.close(); swaps++ }
        listener = null
        if (await bindAs(goal) && shared === wanted) return true
        if (closed) return false
        // Keep a listener while it waits to try again.
        if (!listener) await bindAs(!goal)
        if (closed) return false
        if (at()) return true
        if (Date.now() >= until) break
        if (i === 0) o.log?.('warn', 'handover: the port front could not take the kind of listener it wants; trying again', { ...port, wanted: wanted ? 'shared' : 'exclusive', has: listener ? (shared ? 'shared' : 'exclusive') : 'none' })
        await new Promise((r) => setTimeout(r, Math.min(200, 5 * (i + 1))))
        if (closed) return false
        if (at()) return true
      }
      o.log?.('error', listener
        ? 'handover: the port front could not take the kind of listener it wants; it keeps the other kind'
        : 'handover: the port front could not bind its port again; it keeps trying until it holds it', { ...port, wanted: wanted ? 'shared' : 'exclusive', has: listener ? (shared ? 'shared' : 'exclusive') : 'none', triedMs })
      if (!listener) rebindUntilHeld()
      return false
    })
    return swapping
  }
  /**
   * A swap that ended with no listener: a server alive but off its own port answers no one, so the
   * front keeps binding (the wanted kind, else the other), each try in turn with the swaps, waiting
   * longer between tries up to REBIND_MAX_DELAY_MS, until it holds the port or is let go.
   */
  let rebinding = false
  const rebindUntilHeld = () => {
    if (rebinding) return
    rebinding = true
    void (async () => {
      const from = Date.now()
      let tries = 0
      for (let delay = REBIND_FIRST_DELAY_MS; !closed && !listener; delay = Math.min(delay * 2, REBIND_MAX_DELAY_MS)) {
        await new Promise((r) => { const t = setTimeout(r, delay); t.unref?.() })
        swapping = swapping.then(async () => {
          if (closed || listener) return listener !== null && shared === wanted
          tries++
          if (!(await bindAs(wanted))) await bindAs(!wanted)
          return listener !== null && shared === wanted
        })
        await swapping
      }
      rebinding = false
      if (listener) o.log?.('info', 'handover: the port front holds its port again', { ...port, has: shared ? 'shared' : 'exclusive', tries, offMs: Date.now() - from })
      // Held as the other kind (the wanted one was refused that try): head back to the wanted kind,
      // as a swap does, or the window stays shut (or open) until the next share() or unshare().
      if (listener && !closed && shared !== wanted) void swap(wanted)
    })()
  }

  return {
    attach(server) {
      if (target) throw new Error('front already attached')
      target = server
      server.prependListener('request', requestTracker)
      server.prependListener('upgrade', (req: IncomingMessage) => { upgraded.add(req.socket as net.Socket) })
      const addr = () => (listener?.address() ?? null) as net.AddressInfo | null
      const s = server as unknown as Record<string, unknown>
      Object.defineProperty(server, 'listening', { configurable: true, get: () => isOpen && closed === null })
      s.address = addr
      const closeAll = server.closeAllConnections?.bind(server)
      // Node's close(): stop accepting, call back once every connection ended.
      s.close = (cb?: (err?: Error) => void) => {
        void closeListener().then(async () => {
          // Bounded like every wait here: closeHttpServer's cut destroys what is left well before.
          const until = Date.now() + 10_000
          // A destroyed socket counts as ended: Bun does not always emit 'close' for one an upgrade took.
          const open = () => { for (const t of tracked) if (t.destroyed) tracked.delete(t); return tracked.size }
          while ((open() > 0 || held.length > 0) && Date.now() < until) {
            for (const h of held.splice(0)) { clearTimeout(h.timer); h.socket.destroy() }
            await new Promise((r) => setTimeout(r, 20))
          }
          server.emit('close')
          cb?.()
        })
        return server
      }
      // The cut: what Node's closeAllConnections leaves (an upgraded socket) goes too.
      s.closeAllConnections = () => {
        try { closeAll?.() } catch { /* Bun may not track emitted sockets */ }
        for (const socket of tracked) socket.destroy()
      }
    },
    open() {
      if (!target) throw new Error('front not attached')
      if (isOpen) return
      isOpen = true
      const now = Date.now()
      for (const h of held.splice(0)) {
        clearTimeout(h.timer)
        longest = Math.max(longest, now - h.at)
        pass(h.socket)
      }
    },
    get isOpen() { return isOpen },
    get shared() { return listener !== null && shared },
    get listening() { return listener !== null },
    get swaps() { return swaps },
    share: () => swap(true),
    unshare: () => swap(false),
    turnAwayHeld() {
      for (const h of held.splice(0)) {
        clearTimeout(h.timer)
        try { h.socket.end(HANDOVER_RAW_503) } catch { h.socket.destroy() }
      }
    },
    quiesce() {
      quiescing = true
      let n = 0
      for (const s of tracked) {
        if (s.destroyed || upgraded.has(s) || !served.has(s) || (busy.get(s) ?? 0) > 0) continue
        s.destroy()
        n++
      }
      return n
    },
    requestTracker,
    heldCount: () => held.length,
    longestHoldMs: () => longest,
    closeListener,
    address: () => (listener?.address() ?? null) as net.AddressInfo | null,
  }
}
