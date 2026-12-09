/**
 * How an overdue daemon update (daemon-update-behind.ts) gets past a busy daemon, in a bounded
 * time: the server passes OVER_BUSY_FLAG to `walnut daemon update` (the new build's CLI), which
 *  1. asks plainly for OVER_BUSY_PLAIN_MS (a run about to end, a relay of a second, ends on its own);
 *  2. then sends `force` with service.update until OVER_BUSY_WAIT_MS: a daemon with
 *     service-update-force-v1 goes over its requests, relays, ACP workers and host_exec runs;
 *  3. if it still refuses (an older daemon that ignores `force`, or a session command or file
 *     write that keeps its drain past 15 s), or does not answer, the service is restarted without
 *     the daemon's preparation: its SIGTERM shutdown closes its intake, drains for at most 45 s
 *     (a build that has the limit), answers the relays and saves its sessions; the cron supervisor
 *     SIGKILLs that pid alone after 60 s, as systemd and launchd do after their stop timeouts. The
 *     CLI sessions are their own process groups and keep running for the next daemon to adopt.
 *     An older daemon's shutdown does not wait for file writes: the server holds its own back
 *     while such a swap runs (DaemonConnection SWAP_FILE_HOLD_MAX_MS).
 * No imports: the service CLI loads it.
 */
export const OVER_BUSY_FLAG = '--over-busy'
export const OVER_BUSY_WAIT_MS = 60_000
export const OVER_BUSY_PLAIN_MS = 30_000
/** What going over the daemon's work does, in the words every answer about it uses (host_daemon_update over_busy). */
export const OVER_BUSY_GOES_OVER = 'it goes over the requests, relays, ACP workers and host_exec runs open there; CLI sessions keep running and the Walnut server that starts next adopts them'
/** Asked with over_busy while an update of the build already runs: that try keeps its own decision. */
export const OVER_BUSY_NEXT_TRY = 'over_busy counts from the next try'
