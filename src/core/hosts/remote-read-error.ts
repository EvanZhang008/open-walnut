/**
 * A read of a remote host's session file that did not come back.
 *
 * The message is the sentence a person reads, in the host's own name
 * (`Remote read failed (<label>): …`). `host` keeps the alias and `detail` the
 * lower layer's words about it, the form a log line needs: the notification
 * bridge groups a host's failures by the alias, and a label with spaces in the
 * message alone named no host (2026-10-22: "Session control relay failed" with
 * no key, so nothing could retire it).
 *
 * `unreachable` is true only when `detail` is a host-link failure for a remote
 * host (the same test that gives a card its `host:<alias>` cause): a slow file
 * read, a missing file or a parse error is not proof the host is down.
 *
 * Leaf module (its one import has none): the reader throws it and the control relay checks it.
 */
import { linkFailureKind } from '../../providers/link-failure.js'

export class RemoteReadError extends Error {
  constructor(
    message: string,
    public readonly host: string,
    public readonly detail: string,
    public readonly unreachable: boolean,
  ) {
    super(message)
    this.name = 'RemoteReadError'
  }
}

/**
 * Whether a reader's error says its host is not answering now: any error with `unreachable: true`
 * (RemoteReadError; a host-judged read's HistoryReadFailedError, session-history.ts). Every caller
 * that tells a host's outage from a real failure asks this one test, so a new reader error that
 * carries the flag is an outage everywhere at once (2026-12-08: the session control relay checked
 * RemoteReadError alone, and a host-judged read of clouddev while it was away logged "session
 * control relay failed" at error and raised a Health alarm).
 */
export function saysHostAway(err: unknown): boolean {
  return (err as { unreachable?: unknown } | null)?.unreachable === true
}

/**
 * The one test for "this failure is its host being away now", by the error's kind: a link failure
 * (providers/link-failure.ts; a request that never left, HostRequestNotSent, is tagged `no-link`)
 * or an error that says so (saysHostAway). Every catch that tells a host's outage from the work's
 * own failure before it answers asks this, so a new kind joins them all at once (2026-12-09: a read
 * whose request never reached clouddev answered the history route's 502, 26 in two minutes).
 * A HostReconnectingError (remote-read-bound.ts, which imports this module) is checked by its callers.
 */
export function isHostAwayError(err: unknown): boolean {
  return linkFailureKind(err) !== null || saysHostAway(err)
}

/**
 * The level a background reader logs a failed read at: `info` when its host is away (the outage
 * is already a warn, once per episode, from the reader itself: host-history-reads.ts noteDegraded
 * and DaemonConnection), `warn` for a read that failed for itself. A reader that runs again on a
 * timer or a page read would otherwise warn on every try for as long as the host is away
 * (2026-12-09: "org threads: answers not read", 56 an hour while clouddev's link was down, raised
 * a Health alarm). Every background caller of a chat reader picks its level here
 * (tests/core/hosts/read-failure-level-guard.test.ts).
 */
export function readFailureLevel(err: unknown): 'info' | 'warn' {
  return saysHostAway(err) ? 'info' : 'warn'
}
