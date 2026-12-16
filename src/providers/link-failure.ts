/**
 * A failure of the LINK to a host, told apart from a failure of the work sent
 * over it by kind, never by the message's words.
 *
 *  - `no-link`: no connection could be had. A dial that failed (the tunnel
 *    refused or reset, `ssh ... sh -s` refused), a failure the pool already
 *    knows, a reconnect still running, or a command sent with nothing connected.
 *    The command never reached the host.
 *  - `lost`: the connection went away while a command waited for its reply.
 *    The command may or may not have run there.
 *  - `no-answer`: a command got no reply within its deadline on a link that
 *    may still be up. It may or may not have run there.
 *
 * The pool tags its errors where it raises them (daemon-connection.ts); the
 * request path reads the tag (remote-read-bound.ts, the file routes). A gate
 * review (2026-10-05) found a read that began disconnected answer the dial's raw
 * "Cloud companion tunnel failed: WebSocket connection failed: ECONNRESET" as a
 * 500, because the pool had moved on (waiting to retry, or already back) by the
 * time the request looked at it; the Files tree then stopped retrying.
 *
 * Zero imports: the routes and the read bound load it without the pool.
 */

export type LinkFailureKind = 'no-link' | 'lost' | 'no-answer'

/** Every way a host link fails a command, for tests that walk them all (typed: a new kind must be listed). */
const KINDS = { 'no-link': true, lost: true, 'no-answer': true } satisfies Record<LinkFailureKind, true>
export const LINK_FAILURE_KINDS = Object.keys(KINDS) as LinkFailureKind[]

const KIND = Symbol.for('open-walnut.link-failure')

/** Tag `err` (in place, invisibly: message and class stay) as a link failure of `kind`. */
export function markLinkFailure<E>(err: E, kind: LinkFailureKind): E {
  if (!err || typeof err !== 'object') return err
  // The first tag wins: a command refused for want of a link stays `no-link`
  // when a caller further up sees it again.
  if ((err as Record<symbol, unknown>)[KIND]) return err
  try {
    Object.defineProperty(err, KIND, { value: kind, enumerable: false })
  } catch { /* a frozen error stays untagged: read as the work's own */ }
  return err
}

/** The link failure `err` is, or null for the work's own error (and anything untagged). */
export function linkFailureKind(err: unknown): LinkFailureKind | null {
  if (!err || typeof err !== 'object') return null
  const kind = (err as Record<symbol, unknown>)[KIND]
  return isLinkFailureKind(kind) ? kind : null
}

/** Whether a log field's value names one of the link failure kinds (outage-repeat.ts reads `linkDown`). */
export function isLinkFailureKind(value: unknown): value is LinkFailureKind {
  return value === 'no-link' || value === 'lost' || value === 'no-answer'
}

/**
 * A failure's log fields: its message as `error`, and the link failure it is as `linkDown`.
 * A warn that carries `linkDown` and `host` repeats that host's outage, so the logger tells it
 * once per outage instead of on every retry (src/logging/outage-repeat.ts).
 */
export function linkFailureFields(err: unknown): { error: string; linkDown?: LinkFailureKind } {
  const error = err instanceof Error ? err.message : String(err)
  const kind = linkFailureKind(err)
  return kind ? { error, linkDown: kind } : { error }
}

const SILENT = Symbol.for('open-walnut.link-silent')

/**
 * Tag a `no-answer` failure (in place, invisibly) whose whole wait heard nothing at all from the
 * host: no reply, no other frame, no pong, not a byte on any of the link's sockets. That is the
 * link going quiet, not the host being slow to this one command, and the link's own liveness
 * check and its "Host link keeps dropping" alarm (link-lost-metric.ts) judge it. 2026-12-16: on a
 * phone hotspot every host's link stalled for minutes; each stalled `server.configure` raised its
 * own Walnut Health error on top of the link's, and the Health alarm rang for a network outage.
 */
export function markLinkSilent<E>(err: E): E {
  if (!err || typeof err !== 'object') return err
  try {
    Object.defineProperty(err, SILENT, { value: true, enumerable: false })
  } catch { /* a frozen error stays unmarked: read as a host that did not answer */ }
  return err
}

/** Whether `err` is a `no-answer` failure whose link heard nothing from the host during the whole wait. */
export function linkWasSilent(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  return linkFailureKind(err) === 'no-answer' && (err as Record<symbol, unknown>)[SILENT] === true
}
