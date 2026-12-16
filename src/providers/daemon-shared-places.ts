/**
 * The machine-wide shared places of the session daemon: the places outside its own dir and its
 * HOME that every Walnut of this account on the machine uses. /tmp/open-walnut (the shared dir:
 * the older-release door's instance lock and registry link, the server's pictures) and
 * /tmp/open-walnut-streams (the legacy streams dir a start moves dead sessions' files out of).
 *
 * Only the account's own daemon writes, moves or deletes there: one whose HOME is the passwd
 * entry's home (lib/account.ts). A test's or a demo's daemon runs under a faked HOME and keeps
 * every write inside it, whatever its dir: a daemon in <fake HOME>/.cache/open-walnut is a
 * production daemon of that fake home (its streams, its shim), never of the machine. 2026-12-14: a
 * test's daemon judged by bun's os.userInfo().homedir, which answers $HOME, left the real
 * /tmp/open-walnut/sessions.json linked into its temp dir, and its start moved the real legacy
 * streams into its temp home.
 *
 * An entry that cannot be read counts as not ours: the shared places are then left alone.
 */

/** The daemon's log line, once, when it leaves the shared places alone (the guard tests read it). */
export const SHARED_PLACES_LEFT_ALONE = 'machine-wide shared places left alone: this process runs under a HOME that is not the account\'s'

/** Whether a daemon whose HOME is `home` may write in the machine-wide shared places. */
export function sharedPlacesAreOurs(io: {
  home: string
  /** The passwd entry's home, or null when it is not known. */
  accountHome: string | null
  /** The dir with its links resolved, or the path itself when it cannot be. */
  real: (p: string) => string
}): boolean {
  if (!io.accountHome || !io.home) return false
  return io.real(io.home) === io.real(io.accountHome)
}
