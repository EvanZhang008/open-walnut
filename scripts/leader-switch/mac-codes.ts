/**
 * The codes a failure on the Mac is answered with: the whole of what leaves the Mac about an error (free text is
 * never carried, since it can hold private details; an error is its code). One list, MAC_ERROR_CODES, for the dialed-in agent (machine-agent.ts) and for the Mac's own
 * programs of the sheet (real/mac/gate-facts.ts, judge-evidence.ts, step-report.ts). The full text stays in a file on the Mac.
 */

/** This code's own words, then Node's errno names. A code outside it is never sent (errorCodeOf answers `op-failed`). */
export const MAC_ERROR_CODES = [
  'refused-outside-root', 'refused-pid', 'refused-unclassified', 'refused-arguments', 'refused-unchecked', 'bad-request', 'bad-arguments',
  'gate-missing', 'gate-mismatch', 'gate-unreadable', 'watch-not-started', 'not-whitelisted', 'tunnel-refused', 'ssh-failed', 'relay-failed', 'timed-out', 'op-failed',
  'EACCES', 'EADDRINUSE', 'EADDRNOTAVAIL', 'EAGAIN', 'EBADF', 'EBUSY', 'ECONNREFUSED', 'ECONNRESET', 'EEXIST', 'EHOSTDOWN', 'EHOSTUNREACH', 'EINVAL', 'EIO', 'EISDIR', 'ELOOP', 'EMFILE',
  'ENAMETOOLONG', 'ENETDOWN', 'ENETUNREACH', 'ENOENT', 'ENOSPC', 'ENOTDIR', 'ENOTEMPTY', 'EPERM', 'EPIPE', 'EROFS', 'ESRCH', 'ETIMEDOUT', 'EXDEV',
] as const
export type MacErrorCode = (typeof MAC_ERROR_CODES)[number]

/** Where in the run's root the dialed-in agent keeps the full text of each error it answered with a code; C0 copies it to the Mac's evidence folder. */
export const AGENT_ERRORS = 'run/agent-errors.txt'

/** An error that names its code (its message is for the Mac's own file, and for a caller on this computer). */
export class CodedError extends Error {
  constructor(readonly macCode: MacErrorCode, message: string) { super(message) }
}

/** The code of any thrown value: its own (CodedError), Node's errno name, a timeout, else `op-failed`. Never a word of its message. */
export function errorCodeOf(err: unknown): MacErrorCode {
  const e = (err ?? {}) as { macCode?: unknown; code?: unknown; name?: unknown }
  for (const c of [e.macCode, e.code]) if (typeof c === 'string' && (MAC_ERROR_CODES as readonly string[]).includes(c)) return c as MacErrorCode
  if (e.code === 'ConnectionRefused') return 'ECONNREFUSED'
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'timed-out'
  return 'op-failed'
}
export const errorText = (err: unknown): string => (err instanceof Error ? err.stack ?? err.message : String(err))
