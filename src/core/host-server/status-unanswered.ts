/**
 * A status read of a host's server (`server.status` through its daemon) that got no answer is no
 * verdict on a server that answered moments ago over the same link: the view keeps saying running.
 *
 * The view's phase is what every reader of the host goes by (session-channel/leader-boot.ts look():
 * session judges, history reads, resumes, checks). 2026-12-09, after a wake onto a slow public
 * network: the link to clouddev was up and its server ran, but its status reads queued behind other
 * bytes and ran past their window. The reconcile's first-report wait read that as "the server on the
 * host did not answer within a minute" and set the view to `error`, so every history read of its
 * sessions answered from the cache ("Showing cached history. Reconnecting to ...") for minutes, and
 * flapped back each time a later read got through.
 *
 * Only an unanswered read is kept: an answer always counts (a server the daemon says stopped, a
 * report too old by the host's own clock, another pid). Bounded: after STATUS_UNANSWERED_GRACE_MS
 * without any answer the view takes the verdict as before, and a link that drops resets the view
 * by its own path (waiting-for-host).
 */

/** How long after its last answered status read a running server's view outlasts reads that get no answer: four polls. */
export const STATUS_UNANSWERED_GRACE_MS = 120_000

export interface UnansweredView {
  phase: string
  server?: unknown
  daemon?: { pid?: unknown; state?: unknown } | undefined
  daemonEpoch?: number
}

/** The server's report names the process the daemon says it runs, and the daemon says it runs it. */
function sameProcess(server: unknown, daemon: { pid?: unknown; state?: unknown } | null | undefined): boolean {
  const reportPid = (server as { pid?: unknown } | null | undefined)?.pid
  return typeof reportPid === 'number' && daemon?.pid === reportPid && daemon.state === 'running'
}

/**
 * A configure's reply counts as an answer only when it names the very process whose report the view
 * holds, running: a configure that started another process (or none: a spawn that failed at once
 * answers with no pid) has not been heard from, and nothing from before it speaks for it (review of
 * 2026-12-09: else a status read with no answer could record a build as working unheard).
 */
export function configureKeepsProcess(v: UnansweredView, replyStatus: unknown): boolean {
  return v.phase === 'running' && sameProcess(v.server, replyStatus as { pid?: unknown; state?: unknown } | undefined)
}

/**
 * Whether a status read of this view's host that got no answer leaves the view as it is: it says
 * running from a fresh report, the link it was read on is still the one up, the server that reported
 * is the process the daemon last said it runs, and the last answer (a status reply, or a configure
 * reply naming that same process: manager.ts configure, which forgets it otherwise) is within the grace.
 * The caller asks only for a deadline that passed with no answer (link-failure kind `no-answer`).
 */
export function keepsRunningUnanswered(v: UnansweredView, o: { connected: boolean; connectionEpoch?: number; answeredAt: number | undefined; now: number; graceMs?: number }): boolean {
  if (!o.connected || v.phase !== 'running' || !v.server) return false
  if (o.answeredAt === undefined || o.now - o.answeredAt >= (o.graceMs ?? STATUS_UNANSWERED_GRACE_MS)) return false
  // A reconnect since the last answer: the first read on the new link decides.
  if (v.daemonEpoch !== undefined && o.connectionEpoch !== undefined && v.daemonEpoch !== o.connectionEpoch) return false
  // The process that reported is the one the daemon last said it runs (a configure that handed it
  // another, or a report that names no pid, has nothing to keep).
  return sameProcess(v.server, v.daemon)
}
