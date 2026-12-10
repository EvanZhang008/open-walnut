/**
 * The room of one link's streams (link-stream.ts, and the daemon's port and terminal streams,
 * stream-relay-core.ts and pty-stream-core.ts): how many bytes each stream has sent that the far
 * side has not acked, how many of them count against the link, and the writes waiting for room.
 *
 * A stream sends its next piece only while it has less than `window` unacked and the link has less
 * than `linkWindow` counted; a stream with less than one piece unacked always may, so a far
 * side that stops reading one stream never stops the others. The bytes on the link are then at
 * most `linkWindow` plus one write per stream (a piece for a server's stream; a socket read or a
 * pty's output for the daemon's, which pauses its source only after it sent what it read), so a
 * small answer waits behind about that much on a slow hop, never behind every large answer at once.
 *
 * A stalled reader counts as one piece: a link is one ordered connection, so an ack of a piece
 * proves every byte the link sent before it reached the far side. A stream with no ack for
 * STALL_MS whose bytes such a later ack proved delivered (its far reader stopped) counts at most
 * one piece of them against the link; its own window still holds it. Every other unacked byte
 * counts, as before: freeing the bytes of ordinary streams whose acks are merely behind kept a
 * 256 kbit/s uplink fuller and made a session start there wait longer (the network drill,
 * 2026-12-10). The same day: five streams whose readers stalled held 5 x 256 KB unacked, past
 * the 1 MiB link window, and every other stream of the link sent one piece per round trip.
 */

/** Bytes one stream may have unacked. */
export const STREAM_WINDOW = 256 * 1024
/** Bytes all streams of one link may have on the wire. 1 MiB is 32 s at 256 kbit/s, and a link of 10 MB/s at 50 ms carries 512 KB per round trip. */
export const LINK_WINDOW = 1024 * 1024
/** One piece of a stream's data: its base64 frame stays under the daemon's 128 K-character cap. */
export const LINK_PIECE = 48 * 1024
/** A stream with no ack for this long, whose bytes a later ack proved delivered, has a reader that stopped. */
export const STALL_MS = 3_000

/** What the room needs of a stream. */
export interface WindowedStream {
  unacked: number
  readonly destroyed: boolean
  /** Its write waiting for room goes on (and checks again). */
  wake(): void
}

/** One piece in flight: where it ended on the link, and how many of its bytes are still unacked. */
interface Piece { end: number; left: number }

/**
 * A stream's pieces in flight, oldest first. The first `delivered` of them reached the far side (a
 * later piece of the link was acked), `offWire` of their bytes; `ackedAt` is its last ack, or when
 * it began to have pieces in flight.
 */
interface Flight { pieces: Piece[]; delivered: number; offWire: number; ackedAt: number }

/**
 * A link's room as the daemon's port and terminal streams use it (stream-relay-core.ts,
 * pty-stream-core.ts take it as an interface, so their factories read nothing at module scope).
 */
export interface LinkRoom {
  mayAdd(stream: WindowedStream): boolean
  /** Whether a source paused by the room may go on: as mayAdd, with hysteresis on the link part (optional). */
  mayResume?(stream: WindowedStream): boolean
  added(stream: WindowedStream, n: number): void
  acked(stream: WindowedStream, n: number): void
  gone(stream: WindowedStream): void
}

/** The rooms of every link, one each; `drop` when the link closed. */
export interface LinkRooms<L> {
  of(link: L): LinkRoom
  drop(link: L): void
}

export class LinkWindow implements LinkRoom {
  /** Bytes this link has sent, all streams: a piece's `end` is this count after it. */
  private sent = 0
  /** Every byte the link sent up to here reached the far side (a piece ending here or later was acked). */
  private through = 0
  /** Unacked bytes of all streams that may still be on the wire (sent after `through`). */
  private wire = 0
  /** Unacked bytes of all streams that reached the far side (sent up to `through`). */
  private offWire = 0
  private readonly flights = new Map<WindowedStream, Flight>()
  /** Streams whose write waits for room, in the order they began to wait. */
  private readonly blocked = new Set<WindowedStream>()

  constructor(readonly window: number, readonly linkWindow: number, private readonly piece: number, private readonly stallMs = STALL_MS) {}

  /** Whether `stream` may send its next piece now; one that may not waits until room is freed. */
  mayAdd(stream: WindowedStream): boolean {
    return this.decide(stream, this.linkWindow, false)
  }

  /**
   * Whether a source the room paused may go on: within its own window as mayAdd, but held for the
   * link until it is down to half the link window. A terminal (stopped and continued with
   * signals) otherwise flips at every ack of any stream while the link stays full.
   */
  mayResume(stream: WindowedStream): boolean {
    return this.decide(stream, this.linkWindow / 2, true)
  }

  private decide(stream: WindowedStream, limit: number, inclusive: boolean): boolean {
    let ok = stream.unacked < this.window
    if (ok && stream.unacked >= this.piece) {
      const load = this.load(limit)
      ok = inclusive ? load <= limit : load < limit
    }
    if (ok) this.blocked.delete(stream)
    else this.blocked.add(stream)
    return ok
  }

  /**
   * The bytes that count against the link: every unacked byte, except that a stream with no ack
   * for stallMs counts at most one piece of what reached the far side. Exact once it reaches
   * `limit`; under it, the plain sum (the common case, which never looks at the streams).
   */
  private load(limit: number): number {
    let load = this.wire + this.offWire
    if (load < limit || this.offWire === 0) return load
    const now = Date.now()
    for (const f of this.flights.values()) {
      if (f.offWire > this.piece && now - f.ackedAt >= this.stallMs) load -= f.offWire - this.piece
    }
    return load
  }

  /** `stream` sent `n` more bytes, as one piece. */
  added(stream: WindowedStream, n: number): void {
    if (!(n > 0)) return
    stream.unacked += n
    this.sent += n
    this.wire += n
    let flight = this.flights.get(stream)
    if (!flight) { flight = { pieces: [], delivered: 0, offWire: 0, ackedAt: Date.now() }; this.flights.set(stream, flight) }
    flight.pieces.push({ end: this.sent, left: n })
  }

  /** `n` of `stream`'s bytes were acked: the blocked writes go on, each checking again before it sends. */
  acked(stream: WindowedStream, n: number): void {
    const took = Math.min(stream.unacked, Math.max(0, n))
    if (took <= 0) return
    stream.unacked -= took
    const flight = this.flights.get(stream)
    let rest = took
    let reached = 0
    if (flight) flight.ackedAt = Date.now()
    while (flight && rest > 0 && flight.pieces.length > 0) {
      const p = flight.pieces[0]!
      const x = Math.min(rest, p.left)
      // A piece the far side acked any of arrived whole (a frame is never split).
      reached = Math.max(reached, p.end)
      if (flight.delivered === 0) this.wire -= x
      else { flight.offWire -= x; this.offWire -= x }
      p.left -= x
      rest -= x
      if (p.left === 0) {
        flight.pieces.shift()
        if (flight.delivered > 0) flight.delivered--
      }
    }
    if (flight && flight.pieces.length === 0) {
      this.offWire -= flight.offWire
      this.flights.delete(stream)
    }
    if (reached > this.through) this.reach(reached)
    this.wire = Math.max(0, this.wire)
    this.offWire = Math.max(0, this.offWire)
    this.wakeAll()
  }

  /**
   * Every byte the link sent up to `end` reached the far side: the pieces of other streams sent
   * before it are off the wire, though their readers have not acked them yet.
   */
  private reach(end: number): void {
    this.through = end
    for (const flight of this.flights.values()) {
      while (flight.delivered < flight.pieces.length && flight.pieces[flight.delivered]!.end <= end) {
        const left = flight.pieces[flight.delivered]!.left
        this.wire -= left
        this.offWire += left
        flight.offWire += left
        flight.delivered++
      }
    }
  }

  /**
   * `stream` is gone from the link (closed, or forgotten once both sides ended): its bytes in
   * flight will never be acked to it, so their room goes back to the others.
   */
  gone(stream: WindowedStream): void {
    const flight = this.flights.get(stream)
    if (flight) {
      for (let i = flight.delivered; i < flight.pieces.length; i++) this.wire -= flight.pieces[i]!.left
      this.offWire -= flight.offWire
      this.flights.delete(stream)
    }
    this.wire = Math.max(0, this.wire)
    this.offWire = Math.max(0, this.offWire)
    stream.unacked = 0
    this.blocked.delete(stream)
    this.wakeAll()
    stream.wake()
  }

  /** The link dropped: every stream on it is gone. */
  reset(): void {
    this.wire = 0
    this.offWire = 0
    this.through = this.sent
    this.flights.clear()
    this.wakeAll()
  }

  /** Bytes that count against this link now, all streams (tests and diagnostics). */
  inFlight(): number {
    return this.load(0)
  }

  private wakeAll(): void {
    if (this.blocked.size === 0) return
    const woken = [...this.blocked]
    this.blocked.clear()
    for (const s of woken) s.wake()
  }
}
