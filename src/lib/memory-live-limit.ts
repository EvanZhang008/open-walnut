/**
 * How many live Claude Code processes a machine's memory allows (core/sessions/live-sessions.ts says
 * why these numbers). A leaf with no Walnut imports: the server, a host's own server and its process
 * manager size the same limit from it (a session started on a host while the leader is away).
 */
import os from 'node:os'

export const LIVE_GB_PER_SESSION = 2.4
export const MIN_LIVE_LIMIT = 4
export const MAX_LIVE_LIMIT = 64
const GB = 1024 ** 3

/** The live process limit this machine's memory allows: never 0, never more than MAX_LIVE_LIMIT. */
export function memoryLiveLimit(memTotalBytes = os.totalmem()): number {
  const byMem = memTotalBytes > 0 ? Math.floor(memTotalBytes / GB / LIVE_GB_PER_SESSION) : MIN_LIVE_LIMIT
  return Math.min(MAX_LIVE_LIMIT, Math.max(MIN_LIVE_LIMIT, byMem))
}
