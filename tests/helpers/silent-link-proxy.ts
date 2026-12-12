/**
 * A TCP proxy in front of a companion (or any daemon socket) that can change how
 * the link behaves, on command, without closing it:
 *   pass       forward both ways
 *   blackhole  keep every socket open and forward nothing; new connections are
 *              held silent too (a companion, or a proxy before it, that stopped
 *              forwarding while the tunnel stays up)
 *   drop-hold  close every connection, then hold new ones silent (accepts TCP,
 *              never answers)
 *   slow       forward, but every chunk waits `delayMs` and the link carries at
 *              most `bytesPerSec` each way, delivered in 4KB slices (a slow
 *              link that is still alive).
 *              `shared`: ONE queue per direction for every connection, the way
 *              one physical link (or one ssh stream) carries both of a host's
 *              sockets: a pong then waits behind the bulk socket's bytes.
 *              `queueBytes`: the link pushes back, as TCP does: a sender with
 *              more than this waiting is paused, so its big write stays in
 *              flight for as long as the link needs to carry it.
 *              `latencyOnly`: every chunk arrives `delayMs` after it was read, in
 *              order, with no rate and no queue behind it (a far link that keeps
 *              up): the delay stays the same however long the mode lasts, where
 *              the default one chunk at a time adds `delayMs` per chunk waiting.
 *              Leaving slow, what the slow link already took stays on its way at
 *              the slow pace (a reply in flight when the path died still lands, as
 *              the daemon-connection tests need); `drain()` hands it to the mode
 *              now instead: carried at once, or dropped by a silent mode. A spec
 *              that ends a slow phase with pass and means a link that is fast again
 *              drains (2026-11-29: a slow 600 KB read's tail, still paced at 8 KB/s
 *              after the switch to pass, held the next test's 10-byte file read for
 *              over a minute; cloud-host-silent-link.spec.ts failed on it about one
 *              run in four). Guard: tests/helpers/silent-link-proxy-mode-switch.test.ts.
 *   severed    blackhole, and the far side never hears the near side go away: a
 *              client that gives up and closes leaves its upstream socket open.
 *              That is an SSH port forward whose client vanished (a Mac asleep, or
 *              a network that changed under it): the remote sshd keeps the
 *              forwarded socket to the daemon for many minutes, so the daemon
 *              still counts a trusted client that will never answer.
 * Apart from the mode, `dropOneWay('up' | 'down')` stalls one direction of every connection (up: toward the target,
 * down: back to the client) and forwards the other, closing nothing: the one-way loss of a NAT or a VPN, where one side
 * keeps hearing the other and is never heard. `dropOneWay(null)` lifts it. `capUpBytes(n)` closes any connection once it has carried
 * more than n bytes toward the target (a proxy that kills large transfers, as some
 * corporate SSH proxies do); `capUpBytes(null)` lifts it.
 * `exempt` (an option): a connection whose first bytes it accepts is never touched by the mode,
 * the way one machine's network failing leaves another machine's links to the same server up
 * (a companion both a Mac and a dev box dial: the Mac's DNS fails, the dev box's bridge stays).
 * Such a proxy reads each connection's first chunk before it decides.
 * Leaving blackhole or drop-hold for pass closes what was held, the way a
 * recovered network ends the connections that died meanwhile. Leaving severed
 * for pass closes the NEAR ends only and keeps every far end open as an orphan
 * (the daemon's stale client), until `closeOrphans()` or `close()`.
 */
import net from 'node:net'

export type LinkMode = 'pass' | 'blackhole' | 'drop-hold' | 'slow' | 'severed'

export interface SlowLink { delayMs: number; bytesPerSec: number; shared?: boolean; queueBytes?: number; latencyOnly?: boolean }

export interface SilentLinkProxy {
  port: number
  mode: () => LinkMode
  setMode: (mode: LinkMode, slow?: SlowLink) => void
  /** Stall one direction of every connection (its bytes are dropped, nothing closes) while the other flows; null: both flow. */
  dropOneWay: (dir: 'up' | 'down' | null) => void
  /** What the slow link already took is handed to the mode now: carried at once, or dropped by a silent mode. */
  drain: () => void
  /** Connections accepted so far (a reconnect is a new one). */
  accepted: () => number
  /** Bytes the link took in all, toward the target (`up`) and back (`down`), counted as they arrive, whatever the mode. */
  carried: () => { up: number; down: number }
  /** Resolves once every chunk already queued toward the clients has been handed to their sockets (or dropped by the mode). */
  downFlushed: () => Promise<void>
  /** Bytes handed to the sockets of the clients connected now: a client that read all it was sent has read this many. */
  deliveredDown: () => number
  /** Far-end sockets a severed link left open after their near end went away. */
  orphans: () => number
  /** Close every connection that has carried more than `bytes` toward the target (null: no cap). */
  capUpBytes: (bytes: number | null) => void
  /** Connections the cap closed so far. */
  capped: () => number
  /** End every orphaned far end (the remote sshd finally timing them out). */
  closeOrphans: () => void
  close: () => Promise<void>
}

interface Pair { client: net.Socket; upstream: net.Socket | null; severed: boolean; upBytes: number; exempt: boolean; downIdle?: () => Promise<void> }

export interface SilentLinkOptions {
  /** A connection whose first chunk this accepts passes in every mode (see the top of the file). */
  exempt?: (head: Buffer) => boolean
  /** The port to listen on (rehearsal (b): a link another machine dials through a tunnel binding the same number there); else the OS's pick. */
  listenPort?: number
}

const silent = (mode: LinkMode) => mode === 'blackhole' || mode === 'drop-hold' || mode === 'severed'

/** `targetPort`: a port, or where the target listens now, asked at each connection (a target that moves, as a launcher's host does). */
export async function startSilentLinkProxy(targetPort: number | (() => number), targetHost = '127.0.0.1', opts: SilentLinkOptions = {}): Promise<SilentLinkProxy> {
  const portNow = typeof targetPort === 'function' ? targetPort : () => targetPort
  let mode: LinkMode = 'pass'
  let oneWay: 'up' | 'down' | null = null
  let slow: SlowLink = { delayMs: 300, bytesPerSec: 64 * 1024 }
  let accepted = 0
  let cap: number | null = null
  let capped = 0
  const pairs = new Set<Pair>()
  const orphaned = new Set<net.Socket>()

  /** The shared slow link's queue per direction (`slow.shared`). */
  const SLOW_SLICE_BYTES = 4_096
  const sharedTail: Record<'up' | 'down', Promise<void>> = { up: Promise.resolve(), down: Promise.resolve() }
  /** Chunks the slow link is carrying now, each a way to hand its rest to the mode now (drain calls them). */
  const held = new Set<() => void>()
  /** Bumped by drain: a chunk the slow link took before it is drained when its turn comes. */
  let drains = 0
  /** Whether the link carries this connection's bytes in the mode now. */
  const carries = (p: Pair) => p.exempt || (!silent(mode) && !p.severed)

  /** One direction's writer: in order, with the slow link's delay and rate when it applies. */
  const writer = (to: net.Socket, dir: 'up' | 'down', from: net.Socket, pair: Pair) => {
    let tail = Promise.resolve()
    let waiting = 0
    const write = (chunk: Buffer) => {
      if (!pair.exempt && (silent(mode) || pair.severed || oneWay === dir)) return
      if (mode !== 'slow' || pair.exempt) { tail = tail.then(() => { if (!to.destroyed) to.write(chunk) }); return }
      const { delayMs, bytesPerSec, shared, queueBytes, latencyOnly } = slow
      const takenAt = drains
      if (latencyOnly) {
        const dueAt = Date.now() + delayMs
        tail = tail.then(() => new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined
          const land = (drained: boolean) => { held.delete(drainNow); clearTimeout(timer); if ((!drained || carries(pair)) && !to.destroyed) to.write(chunk); resolve() }
          const drainNow = () => land(true)
          if (takenAt !== drains) { drainNow(); return }
          held.add(drainNow)
          timer = setTimeout(() => land(false), Math.max(0, dueAt - Date.now()))
        }))
        return
      }
      if (queueBytes !== undefined) {
        waiting += chunk.length
        if (waiting > queueBytes && !from.isPaused()) from.pause()
      }
      const done = () => {
        if (queueBytes === undefined) return
        waiting -= chunk.length
        if (waiting <= queueBytes && from.isPaused() && !from.destroyed) from.resume()
      }
      // The chunk's delay once, then its bytes at the link's rate in small
      // slices, as a real link delivers them: written whole after len/rate, a
      // 64KB read showed a 64KB/s link as one second of silence per chunk.
      // Each slice is due at a time on the clock (the chunk's start plus its
      // bytes so far at the rate), not one slice's time after the last fired:
      // on a loaded runner every timer fires late, and chained waits added
      // that lateness up, so a 64KB/s link carried a 5MB history at half that.
      const step = () => new Promise<void>((resolve) => {
        let off = 0
        const startAt = Date.now() + delayMs
        const dueAt = (bytes: number) => startAt + Math.ceil((bytes / bytesPerSec) * 1000)
        let timer: ReturnType<typeof setTimeout> | undefined
        // Drained: the rest goes as the mode now says, at once.
        const rest = () => {
          held.delete(rest)
          clearTimeout(timer)
          if (carries(pair) && !to.destroyed && off < chunk.length) to.write(chunk.subarray(off))
          off = chunk.length
          done()
          resolve()
        }
        const next = () => {
          if (takenAt !== drains) { rest(); return }
          held.add(rest)
          timer = setTimeout(() => {
            held.delete(rest)
            if (to.destroyed) { done(); resolve(); return }
            const piece = chunk.subarray(off, off + SLOW_SLICE_BYTES)
            off += piece.length
            to.write(piece)
            if (off >= chunk.length) { done(); resolve(); return }
            next()
          }, Math.max(0, dueAt(Math.min(off + SLOW_SLICE_BYTES, chunk.length)) - Date.now()))
        }
        next()
      })
      // Shared: this connection's order AND the link's order (one queue for all).
      if (shared) { tail = sharedTail[dir] = Promise.all([tail, sharedTail[dir]]).then(step) }
      else tail = tail.then(step)
    }
    return Object.assign(write, { idle: () => tail })
  }

  /** The near end went away: a severed pair's far end stays open, every other one closes with it. */
  const orphan = (pair: Pair) => {
    const up = pair.upstream
    if (!up || up.destroyed) return
    if (!pair.severed) { up.destroy(); return }
    orphaned.add(up)
    up.once('close', () => orphaned.delete(up))
  }

  /** Forward a connection (or hold it silent, by the mode); `head`: its first chunk, already read. */
  let carriedUp = 0
  let carriedDown = 0
  const start = (pair: Pair, head: Buffer | null) => {
    const client = pair.client
    if (!pair.exempt && silent(mode)) { client.on('data', () => {}); return }
    // A target asked at each connection may be gone for this one (the rehearsal's forward of B's daemon port not open): this
    // connection is closed, the next one asks again.
    let to: number
    try { to = portNow() } catch { client.destroy(); return }
    const up = net.connect(to, targetHost)
    pair.upstream = up
    up.on('error', () => client.destroy())
    up.on('close', () => client.destroy())
    const toUp = writer(up, 'up', client, pair)
    const toClient = writer(client, 'down', up, pair)
    pair.downIdle = toClient.idle
    const fromClient = (b: Buffer) => {
      pair.upBytes += b.length
      carriedUp += b.length
      if (cap !== null && pair.upBytes > cap) { capped++; client.destroy(); up.destroy(); return }
      toUp(b)
    }
    if (head) fromClient(head)
    client.on('data', fromClient)
    up.on('data', (b: Buffer) => { carriedDown += b.length; toClient(b) })
  }

  const server = net.createServer((client) => {
    accepted++
    client.on('error', () => {})
    const pair: Pair = { client, upstream: null, severed: false, upBytes: 0, exempt: false }
    pairs.add(pair)
    client.on('close', () => { pairs.delete(pair); orphan(pair) })
    const exempt = opts.exempt
    if (!exempt) { start(pair, null); return }
    // The first chunk decides; the rest is read by start's own listener, added in the same turn.
    client.once('data', (head: Buffer) => { pair.exempt = exempt(head); start(pair, head) })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.listenPort ?? 0, '127.0.0.1', () => resolve()) })

  const dropAll = () => { for (const p of pairs) { if (p.exempt) continue; p.client.destroy(); p.upstream?.destroy() } }
  const closeOrphans = () => { for (const s of orphaned) s.destroy(); orphaned.clear() }
  return {
    port: (server.address() as net.AddressInfo).port,
    mode: () => mode,
    dropOneWay: (dir) => { oneWay = dir },
    setMode: (next, nextSlow) => {
      if (nextSlow) slow = nextSlow
      if (next === 'severed') {
        // Nothing crosses any more, in either direction, on what is open now.
        for (const p of pairs) if (!p.exempt) p.severed = true
      } else if (mode === 'severed' && next === 'pass') {
        // The network is back: the near ends of the dead connections close (the
        // client notices and dials again); their far ends stay as orphans.
        for (const p of [...pairs]) { if (p.exempt) continue; p.severed = true; p.client.destroy() }
      } else if (next === 'drop-hold' || (next === 'pass' && (mode === 'blackhole' || mode === 'drop-hold'))) {
        dropAll()
      }
      mode = next
    },
    drain: () => { drains++; for (const release of [...held]) release() },
    accepted: () => accepted,
    carried: () => ({ up: carriedUp, down: carriedDown }),
    downFlushed: async () => { await Promise.all([...pairs].map((p) => p.downIdle?.())) },
    deliveredDown: () => [...pairs].reduce((n, p) => n + p.client.bytesWritten, 0),
    orphans: () => orphaned.size,
    closeOrphans,
    capUpBytes: (bytes) => { cap = bytes },
    capped: () => capped,
    close: async () => {
      for (const p of pairs) { p.client.destroy(); p.upstream?.destroy() }
      closeOrphans()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
