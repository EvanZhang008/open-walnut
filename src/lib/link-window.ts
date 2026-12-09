/**
 * The room of one link's streams (link-stream.ts): how many bytes each stream and all of them
 * together have sent that the far side has not acked, and the writes waiting for room.
 *
 * A stream sends its next piece only while it has less than `window` in flight and the link has
 * less than `linkWindow` in flight; a stream with less than one piece in flight always may, so a
 * far side that stops reading one stream never stops the others. The bytes on the link are then
 * at most `linkWindow` plus one piece per stream, so a small answer waits behind about that much
 * on a slow hop, never behind every large answer at once.
 *
 * Known limit: streams whose far reader stopped keep their bytes counted until it reads or they
 * close. Enough of them (linkWindow / window, four by default) leave the others one piece per
 * round trip each; an HTTP answer nobody reads closes with its request.
 */

/** What the room needs of a stream. */
export interface WindowedStream {
  unacked: number
  readonly destroyed: boolean
  /** Its write waiting for room goes on (and checks again). */
  wake(): void
}

export class LinkWindow {
  /** Bytes all streams of this link sent that the far side has not acked. */
  private total = 0
  /** Streams whose write waits for room, in the order they began to wait. */
  private readonly blocked = new Set<WindowedStream>()

  constructor(readonly window: number, readonly linkWindow: number, private readonly piece: number) {}

  /** Whether `stream` may send its next piece now; one that may not waits until room is freed. */
  mayAdd(stream: WindowedStream): boolean {
    const ok = stream.unacked < this.window && (stream.unacked < this.piece || this.total < this.linkWindow)
    if (ok) this.blocked.delete(stream)
    else this.blocked.add(stream)
    return ok
  }

  /** `stream` sent `n` more bytes. */
  added(stream: WindowedStream, n: number): void {
    stream.unacked += n
    this.total += n
  }

  /** `n` of `stream`'s bytes were acked: the blocked writes go on, each checking again before it sends. */
  acked(stream: WindowedStream, n: number): void {
    const took = Math.min(stream.unacked, Math.max(0, n))
    if (took <= 0) return
    stream.unacked -= took
    this.total = Math.max(0, this.total - took)
    this.wakeAll()
  }

  /**
   * `stream` is gone from the link (closed, or forgotten once both sides ended): its bytes in
   * flight will never be acked to it, so their room goes back to the others.
   */
  gone(stream: WindowedStream): void {
    this.total = Math.max(0, this.total - stream.unacked)
    stream.unacked = 0
    this.blocked.delete(stream)
    this.wakeAll()
    stream.wake()
  }

  /** The link dropped: every stream on it is gone. */
  reset(): void {
    this.total = 0
    this.wakeAll()
  }

  /** Bytes in flight on this link, all streams (tests and diagnostics). */
  inFlight(): number {
    return this.total
  }

  private wakeAll(): void {
    if (this.blocked.size === 0) return
    const woken = [...this.blocked]
    this.blocked.clear()
    for (const s of woken) s.wake()
  }
}
