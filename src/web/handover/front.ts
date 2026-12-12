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
  /** Open the port to the next server (idempotent). The front keeps a listener whatever happens. */
  share(): Promise<void>
  /** Close the port to every other socket again (idempotent). False when another socket still holds it beside this one. */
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
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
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
  let shared = o.shared === true
  let listener = await listenOne(shared)
  let closed: Promise<void> | null = null
  // The port is let go at once (close() unbinds before it returns); its callback would wait for
  // every accepted socket to end, which the http server's own close and cut see to.
  const closeListener = () => {
    closed ??= new Promise<void>((resolve) => { listener.close(); setImmediate(resolve) })
    return closed
  }
  // One swap at a time; none once the listener was let go.
  let swapping: Promise<boolean> = Promise.resolve(true)
  /**
   * Close the listener and bind one with `reusePort` in its place. When that bind fails, the other
   * kind, so the front keeps a listener; when neither takes (another socket took the port in the
   * gap), again for up to SWAP_RETRY_MS, then it says so and has none.
   */
  const swap = (reusePort: boolean): Promise<boolean> => {
    swapping = swapping.then(async () => {
      if (closed || shared === reusePort) return true
      listener.close()
      const until = Date.now() + SWAP_RETRY_MS
      for (let i = 0; Date.now() < until; i++) {
        for (const kind of [reusePort, !reusePort]) {
          if (closed) return false
          try {
            const l = await listenOne(kind)
            // Let go while it bound (the stop): it must not keep the port.
            if (closed) { l.close(); return false }
            listener = l
            shared = kind
            if (kind !== reusePort) o.log?.('warn', 'handover: the port front could not swap its listener; it kept the other kind', { wanted: reusePort ? 'shared' : 'exclusive', port: o.port })
            return kind === reusePort
          } catch { /* the other kind, then again */ }
        }
        if (i === 0) o.log?.('warn', 'handover: the port front lost its listener in a swap; binding again', { port: o.port })
        await new Promise((r) => setTimeout(r, Math.min(200, 5 * (i + 1))))
      }
      o.log?.('warn', 'handover: the port front could not bind its port again; it has no listener', { port: o.port, triedMs: SWAP_RETRY_MS })
      return false
    })
    return swapping
  }

  return {
    attach(server) {
      if (target) throw new Error('front already attached')
      target = server
      server.prependListener('request', requestTracker)
      server.prependListener('upgrade', (req: IncomingMessage) => { upgraded.add(req.socket as net.Socket) })
      const addr = () => listener.address() as net.AddressInfo | null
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
    get shared() { return shared },
    share: async () => { await swap(true) },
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
    address: () => listener.address() as net.AddressInfo | null,
  }
}
