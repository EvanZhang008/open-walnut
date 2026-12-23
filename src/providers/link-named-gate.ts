/**
 * Whether this connection's session socket has said which Walnut it speaks for, and a wait for it.
 *
 * A host's process manager opens a stream to the server that follows a Walnut only for a socket
 * that named that Walnut (leader.configure, or a host copy taken on that socket). A new link names
 * it seconds after it is up: the host's journal is taken back first. A stream opened in between was
 * refused ("this link opens no such stream"): each time this Mac woke, every kind of the copies
 * round logged a fault, and session calls and history reads failed (2026-12-23, 32 warns in an hour).
 */
export class LinkNamedGate {
  private named = false
  private waiters = new Set<(named: boolean) => void>()

  /** The link came up or went down: what the last socket said does not count, and who waits on it is told. */
  reset(): void {
    this.named = false
    this.settle(false)
  }

  /** A command's reply came back on the session socket: note it when that command named the Walnut there. */
  noteReply(cmd: string | undefined, reply: Record<string, unknown>): void {
    if (this.named || reply.ok !== true) return
    // A host copy the host did not take (a probe it lacks, a delta it cannot apply) binds nothing.
    const names = cmd === 'leader.configure' || (cmd === 'host.slice' && reply.have !== false && reply.applied !== false)
    if (!names) return
    this.named = true
    this.settle(true)
  }

  /** True once the socket named its Walnut; false when the link changed or `ms` passed first. */
  wait(ms: number): Promise<boolean> {
    if (this.named) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (named: boolean) => { clearTimeout(timer); this.waiters.delete(done); resolve(named) }
      const timer = setTimeout(() => done(false), ms)
      timer.unref?.()
      this.waiters.add(done)
    })
  }

  private settle(named: boolean): void {
    for (const done of [...this.waiters]) done(named)
  }
}
