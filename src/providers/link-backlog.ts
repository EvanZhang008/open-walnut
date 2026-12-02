/**
 * Bytes this Mac handed to one socket that no answer since has shown the far side got.
 *
 * A socket is one ordered stream: when the daemon answers a command, or pongs a ping, it has read
 * every byte handed before that command or ping. So everything handed up to the latest answered
 * frame is confirmed, and the rest is still on its way (in walnut-net's local forward, which takes
 * megabytes at once, or in the relay path behind it).
 *
 * The busy rule (DaemonConnection.busySending) asks it: a ping handed behind such a backlog waits
 * for the backlog to drain, so its silence is a queue, not a dead far side. 2026-12-02: ten of
 * clouddev's 27 counted drops were a read probe closing a live link a few seconds after the
 * "sent in the last 10 s" window passed, while what was sent before it still drained; each link
 * dialled again in about 5 s with no failed try. Counting what is unconfirmed instead of what was
 * sent lately needs no rate or window to tune: a fast path confirms at once, a slow one later.
 */
export class LinkBacklog {
  private handed = 0
  private confirmed = 0

  /** `bytes` handed to the socket; returns the mark an answer to that frame confirms. */
  hand(bytes: number): number {
    this.handed += bytes
    return this.handed
  }

  /** Everything handed so far (the mark of a ping handed now). */
  mark(): number {
    return this.handed
  }

  /** An answer to a frame handed at `mark` arrived: the far side has read up to it. */
  confirm(mark: number): void {
    if (mark > this.confirmed) this.confirmed = Math.min(mark, this.handed)
  }

  /** Bytes handed that no answer has confirmed yet. */
  get unconfirmed(): number {
    return this.handed - this.confirmed
  }
}

/** One backlog per socket: a socket dialled again starts with none. */
export class SocketBacklogs<S extends object> {
  private readonly bySocket = new WeakMap<S, LinkBacklog>()

  of(socket: S): LinkBacklog {
    let b = this.bySocket.get(socket)
    if (!b) { b = new LinkBacklog(); this.bySocket.set(socket, b) }
    return b
  }

  /** Unconfirmed bytes on the given sockets (absent ones count none). */
  unconfirmed(...sockets: ReadonlyArray<S | null | undefined>): number {
    let n = 0
    for (const s of sockets) if (s) n += this.bySocket.get(s)?.unconfirmed ?? 0
    return n
  }
}
