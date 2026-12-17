/**
 * A server's start arms the Threads store's boot read (threads-sync.ts): the first read of every
 * node then has its rows read on a worker thread, not on the loop. A process that is no server (a
 * CLI command, a hook) never arms it and loads each node in place: it has no loop anyone waits on.
 *
 * Armed once the start holds the instance lock (server.ts startServer), never before: a handover's
 * new server boots up to the lock while the server before it still writes, and rows of every node
 * read then would be older than its last writes. A read of a node before the arm loads that node in
 * place, as it always did.
 *
 * Its own module with nothing imported, so server.ts arms without loading the Threads store ahead of
 * the first request that needs it.
 */
let armed = false

/** A server's start, once it holds the instance lock (server.ts startServer). */
export function armThreadsBootRead(): void {
  armed = true
}

/** Whether a start armed the boot read and the store has not started it yet. */
export function threadsBootReadArmed(): boolean {
  return armed
}

/** The store starts the boot read (or a test forgets the arm): armed no more. */
export function disarmThreadsBootRead(): void {
  armed = false
}
