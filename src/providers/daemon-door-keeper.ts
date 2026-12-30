/**
 * The daemon's dir can be emptied under it: a person clearing ~/.cache or /tmp, a cleaner. Its socket
 * and bin/walnut are what every running session's `walnut` goes through (both are named in the
 * session's environment, so no new place would help them), and they were made at the daemon's start
 * alone: once gone, the command failed in every session until the daemon started again, and only the
 * hourly clock (daemon-core.ts keepRuntimeFiles) wrote its other files back (2026-12-30).
 *
 * So the daemon looks at them on a short clock, off its thread, and makes the dir's files again
 * when one is missing. Only while the dir is its own: a stopping daemon, or one whose successor runs,
 * writes nothing.
 */

/** How long a session's `walnut` may be gone after the dir was emptied. */
export const DOOR_LOOK_MS = 15_000
/** The most looks left out between two tries that fail: about 5 minutes. */
export const MAX_SKIPPED_LOOKS = 19

export interface DoorKeeperIo {
  /** The files a session needs: the socket, the walnut command, and the program that command runs. */
  door: () => readonly string[]
  access: (file: string) => Promise<unknown>
  /** This daemon runs on and the dir is its own (or nobody's). */
  ours: () => boolean
  /** Makes the dir and every file of it this daemon writes at its start. `first` is false after a try that failed: say it once. */
  restore: (missing: string[], first: boolean) => void
}

/**
 * One look: what was missing and tried again, none when all is there or the dir is not ours. A try
 * that leaves something missing (a full disk) is made again less and less often.
 */
export function createDoorKeeper(io: DoorKeeperIo): () => Promise<string[]> {
  let looking = false
  let failed = 0
  let skip = 0
  const missingNow = async (): Promise<string[]> => {
    const door = io.door()
    const gone = await Promise.all(door.map((file) => io.access(file).then(() => false, (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT')))
    return door.filter((_, i) => gone[i])
  }
  return async () => {
    if (looking || !io.ours()) return []
    if (skip > 0) { skip--; return [] }
    looking = true
    try {
      const missing = await missingNow()
      if (missing.length === 0) { failed = 0; return [] }
      // Asked again: the daemon may have begun to stop, or a successor taken the dir, during the look.
      if (!io.ours()) return []
      io.restore(missing, failed === 0)
      failed = (await missingNow()).length > 0 ? failed + 1 : 0
      skip = Math.min(2 ** failed - 1, MAX_SKIPPED_LOOKS)
      return missing
    } finally { looking = false }
  }
}
