/**
 * A unix socket (or loopback port) refused before a byte left because nothing listens there (yet):
 * no socket file (ENOENT), or nobody behind it (ECONNREFUSED). The request never reached the other
 * side, so it may go again. A socket closed under a request is not this: the other side may have
 * acted on it.
 *
 * One reading for the CLI's daemon socket (wn-cli.ts), walnut-net's control socket
 * (net-core-commands.ts) and a plugin job's route socket (plugin-job-door.ts).
 * No Walnut imports: the CLI bundle and the daemon carry this file.
 */
export function nothingListens(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ECONNREFUSED'
}
