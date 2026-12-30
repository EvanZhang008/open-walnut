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

/** Why a daemon whose dir no env names keeps it in its HOME, not the shared dir (the guard tests read it). */
export const DAEMON_DIR_IN_HOME = 'the session files stay in this HOME: it is not the account\'s, so the shared dir is not this process\'s'

/**
 * The daemon's dir when WALNUT_DAEMON_DIR names none (a daemon started by hand: Walnut's own starts
 * always name it). The account's own daemon goes where its server looks for it (`accountDir`:
 * lib/daemon-dir.ts chooseLocalDaemonDir, the home dir unless one of ours runs or ran in the shared
 * dir), so a temp dir that takes no write never ends its start (2026-12-30: it always took the shared
 * dir). One under a faked HOME (a test's, a demo's) keeps its files in that HOME's ~/.cache/open-walnut,
 * a production dir every Walnut looks in, and never becomes the daemon of the shared dir (2026-12-16:
 * one wrote 13 entries there and took its lock). A process with no HOME, and one whose lookup could not
 * run (a slow NSS moment), count as the account's: their shared places stay gated anyway
 * (sharedPlacesAreOurs).
 * `otherHome`: the home override the daemon expands `~` with; it must be the account's too, and the
 * dir is made in whichever of the two is not (never in the account's own home for a faked one).
 */
export function defaultDaemonDir(io: {
  home: string | undefined
  otherHome?: string
  uid: number | null
  accountDir: () => string
  /** The passwd entry's home; null: the system says there is none; undefined: the lookup could not run. Asked only when it decides. */
  accountHome: () => string | null | undefined
  real: (p: string) => string
}): { dir: string; why: string | null } {
  const own = () => ({ dir: io.accountDir(), why: null })
  const home = io.home
  if (!home || !home.startsWith('/') || io.uid === null || io.uid === 0) return own()
  const accountHome = io.accountHome()
  if (accountHome === undefined) return own()
  const ours = (h: string) => sharedPlacesAreOurs({ home: h, accountHome, real: io.real })
  const homeOurs = ours(home)
  if (homeOurs && (!io.otherHome || ours(io.otherHome))) return own()
  const faked = homeOurs ? io.otherHome! : home
  return { dir: `${faked.replace(/\/+$/, '')}/.cache/open-walnut`, why: DAEMON_DIR_IN_HOME }
}
