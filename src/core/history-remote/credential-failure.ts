/**
 * The remote history storage's credentials, when their source fails, fail once for every read
 * that follows, not again per read.
 *
 * 2026-12-20: the AWS profile the storage signs in with gets its keys from a credential_process
 * whose own sign-in had expired. A sweep over saved session tails read 130 sessions whose history
 * only the storage holds; every read ran the credential command again (1 to 2 s each, all failing
 * the same way) and wrote two warns, and the log-spike alarm on "session: JSONL read via daemon
 * failed" rang. The SDK keeps credentials it got, never a failure to get them.
 *
 * So a failed credential source answers the calls of the next CREDENTIAL_RETRY_MS with that same
 * failure, and its message starts with REMOTE_CREDENTIALS_FAILED: every warn that carries it,
 * whichever reader wrote it and in whichever process (the words cross a process manager's
 * fs.read as text), repeats one outage, and the logger tells it once per window
 * (src/logging/outage-repeat.ts). A source that works again is asked within the window (and
 * `onRecover` lets the logger tell its next failure at once); the setting's Test asks it at
 * once (forgetCredentialFailures). Restores do not: the archive sweep's restores run per
 * session, and each asking again would run the failing command once per session again.
 *
 * Zero imports: the logger reads the marker.
 */

/** The words every credential failure of the remote history storage starts with. */
export const REMOTE_CREDENTIALS_FAILED = 'Remote history storage could not get its credentials'

/** How long a failed credential source is answered with its failure before it is asked again. */
export const CREDENTIAL_RETRY_MS = 30_000

let forgotten = 0

/** A person acted (the setting's Test): the next call of every credential source asks it again. */
export function forgetCredentialFailures(): void { forgotten++ }

/** `err` with the marker at the head of its message, its class and fields kept (the SDK's CredentialsProviderError stays one). */
function marked(err: unknown): Error {
  const e = err instanceof Error ? err : new Error(String(err))
  if (!e.message.startsWith(REMOTE_CREDENTIALS_FAILED)) {
    try { e.message = `${REMOTE_CREDENTIALS_FAILED}: ${e.message}` } catch { /* a frozen error keeps its words */ }
  }
  return e
}

/** `inner` (an AWS credential provider), answering with its last failure for CREDENTIAL_RETRY_MS after it fails. */
export function failFastCredentials<A extends unknown[], T>(
  inner: (...args: A) => Promise<T>,
  opts: { now?: () => number; onRecover?: () => void } = {},
): (...args: A) => Promise<T> {
  const now = opts.now ?? Date.now
  let failed: { at: number; forgotten: number; err: Error } | undefined
  return async (...args: A) => {
    if (failed && failed.forgotten === forgotten && now() - failed.at < CREDENTIAL_RETRY_MS) throw failed.err
    try {
      const v = await inner(...args)
      if (failed) { failed = undefined; opts.onRecover?.() }
      return v
    } catch (e) {
      const err = marked(e)
      failed = { at: now(), forgotten, err }
      throw err
    }
  }
}
