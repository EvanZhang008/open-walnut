/** One spelling of a session's host: every way the leader names its own machine is `__local__`. */
export function normalizeHostKey(host: string | undefined | null): string {
  return !host || host === 'local' || host === '__local__' ? '__local__' : host;
}
