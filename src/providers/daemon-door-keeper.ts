/**
 * The daemon's dir can be emptied under it: a person clearing ~/.cache or /tmp, a cleaner. Its socket
 * and bin/walnut are what every running session's `walnut` goes through (both are named in the
 * session's environment, so no new place would help them), and they were made at the daemon's start
 * alone: once gone, the command failed in every session until the daemon started again, and only the
 * hourly clock (daemon-core.ts keepRuntimeFiles) wrote its other files back (2026-12-30).
 *
 * So the daemon looks at the two on a short clock, off its thread, and makes the dir's files again
 * when one is missing. Only while the dir is its own: a stopping daemon, or one whose successor runs,
 * writes nothing.
 */

/** How long a session's `walnut` may be gone after the dir was emptied. */
export const DOOR_LOOK_MS = 15_000

export interface DoorKeeperIo {
  /** The files a session needs: the socket and the walnut command. */
  door: readonly string[]
  access: (file: string) => Promise<unknown>
  /** This daemon runs on and the dir is its own (or nobody's). */
  ours: () => boolean
  /** Makes the dir and every file of it this daemon writes at its start. */
  restore: (missing: string[]) => void
}

/** One look: what was missing and made again, none when all is there or the dir is not ours. Never throws. */
export function createDoorKeeper(io: DoorKeeperIo): () => Promise<string[]> {
  let looking = false
  return async () => {
    if (looking || !io.ours()) return []
    looking = true
    try {
      const gone = await Promise.all(io.door.map((file) => io.access(file).then(() => false, (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT')))
      const missing = io.door.filter((_, i) => gone[i])
      // Asked again: the daemon may have begun to stop, or a successor taken the dir, during the look.
      if (missing.length === 0 || !io.ours()) return []
      io.restore(missing)
      return missing
    } finally { looking = false }
  }
}
