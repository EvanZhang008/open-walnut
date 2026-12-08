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
 * Leaf module, no imports: the reader throws it and the control relay checks it.
 */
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
