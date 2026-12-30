/**
 * What a session daemon in the home dir leaves in /tmp/open-walnut for a release from before its
 * files moved there (lib/daemon-dir.ts, 2026-11-26).
 *
 * Such a release knows the home dir only as the place of a daemon that RUNS (a pid file with a
 * live pid). When it sees none it starts its own daemon in /tmp/open-walnut: after a downgrade,
 * or when one of its servers starts beside a newer one. That daemon knew nothing of the sessions
 * the home daemon had started, yet shares their streams dir: it removed their stdin FIFOs (its
 * startup sweep) and then adopted their CLIs by pid, and those sessions never took a line again
 * (rehearsed against the published 0.6.37). Two things keep it the one daemon it always was:
 *
 *   - the home daemon also holds the instance lock of /tmp/open-walnut, with its own banner: an
 *     older daemon started there while this one runs gives way to it as to any daemon of that dir
 *     (and its server is handed this daemon's port), instead of running beside it on the same
 *     sessions;
 *   - `sessions.json` there is a symlink to the home daemon's registry: an older daemon started
 *     after this one stopped reads through it, adopts the sessions that still run as any
 *     restarted daemon does, and writes its own file over the link at its first change. The dir
 *     rule never counts a link as a daemon's file, so the link never moves a newer daemon back.
 *
 * Only for the account's own production daemon (by the passwd home: a daemon under a faked HOME,
 * a test's or a demo's, never touches the real shared dir), and only in a shared dir that is a
 * real directory of this user, which is also the only case an older release uses it: when it is
 * another user's, the older release goes to the home dir by itself. A login service's daemon is
 * found by its unit instead.
 *
 * Remove once no supported release starts its daemon in /tmp/open-walnut by default.
 *
 * And what it leaves there for the SESSIONS of a daemon that ran in /tmp/open-walnut since this
 * machine booted (linkDoorForOldSessions), a login service's daemon too. The next start usually
 * stays there, but not when /tmp was emptied, takes no write any more, or the planned stop of a
 * service started by hand took every mark of it (2026-12-30): those sessions name the old socket
 * and the old bin/walnut in their environment, and every `walnut` call of theirs failed. Only then
 * (leftTheSharedDir): any other host gets no link, and no /tmp/open-walnut made for one. A process
 * that names no socket never follows one of these links (wn-cli.ts resolveWalnutCliEndpoint).
 */
import { programRegistryFile } from './session-registry-path.js'

/** Is this the daemon older releases must still find: the account's own, in its home dir, not a login service's. */
export function servesOlderReleases(io: {
  daemonDir: string
  /** The passwd entry's home, or null when there is none. */
  accountHome: string | null
  serviceMode: boolean
  platform: string
  resolve: (...parts: string[]) => string
}): boolean {
  if (io.serviceMode || io.platform === 'win32' || !io.accountHome) return false
  return io.resolve(io.daemonDir) === io.resolve(io.accountHome, '.cache', 'open-walnut')
}

interface DirStat { uid: number; mtimeMs: number; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }

/**
 * True when the shared dir is a real directory of this user. One that is not there is made
 * (owner only) when `mayCreate`: a host no server runs on has none, and an older daemon would
 * make it itself. Never when another account's system unit runs its daemon there (the caller's
 * `mayCreate`): that service must find it free.
 */
export function ownSharedDir(io: {
  fs: { lstatSync(p: string): DirStat; mkdirSync(p: string, o: { mode: number }): unknown }
  sharedDir: string
  uid: number
  mayCreate: boolean
}): boolean {
  const ours = (): boolean => {
    const st = io.fs.lstatSync(io.sharedDir)
    return st.isDirectory() && st.uid === io.uid
  }
  try { return ours() } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT' || !io.mayCreate) return false
  }
  try { io.fs.mkdirSync(io.sharedDir, { mode: 0o700 }) } catch { /* made by someone else meanwhile: judged below */ }
  try { return ours() } catch { return false }
}

/**
 * Leaves `<sharedDir>/sessions.json` as a symlink to this daemon's registry. What is at the name
 * decides: nothing, or a link to somewhere else, gets the link; a real file is left alone unless
 * it is from before this machine booted (a registry of sessions that ended with the boot).
 * The caller has checked the dir (ownSharedDir). Returns what it did.
 */
export function linkRegistryForOlderReleases(io: {
  fs: {
    lstatSync(p: string): DirStat
    readlinkSync(p: string): string
    symlinkSync(target: string, p: string): void
    renameSync(from: string, to: string): void
    unlinkSync(p: string): void
  }
  sharedDir: string
  registryFile: string
  pid: number
  /** When this machine booted (ms), or null when it cannot be read: then a real file is never replaced. */
  bootMs: number | null
}): 'linked' | 'kept' | 'skipped' {
  const link = programRegistryFile(io.sharedDir)
  try {
    const st = io.fs.lstatSync(link)
    if (st.isSymbolicLink()) {
      if (io.fs.readlinkSync(link) === io.registryFile) return 'kept'
    } else if (!st.isFile() || io.bootMs === null || st.mtimeMs >= io.bootMs - 5_000) {
      return 'skipped'
    }
  } catch (err) { if ((err as { code?: string } | null)?.code !== 'ENOENT') return 'skipped' }
  return linkOver(io.fs, io.registryFile, link, io.pid) ? 'linked' : 'skipped'
}

interface LinkFs {
  lstatSync(p: string): DirStat
  readlinkSync(p: string): string
  symlinkSync(target: string, p: string): void
  renameSync(from: string, to: string): void
  unlinkSync(p: string): void
}

/** Made beside it and renamed over: the name is never missing, and never half a link. */
function linkOver(fs: LinkFs, target: string, link: string, pid: number): boolean {
  const next = `${link}.${pid}.link`
  try {
    try { fs.unlinkSync(next) } catch { /* none left from an earlier try */ }
    fs.symlinkSync(target, next)
    fs.renameSync(next, link)
    return true
  } catch {
    try { fs.unlinkSync(next) } catch { /* never made */ }
    return false
  }
}

/**
 * This start took sessions over and is the first in the home dir since the boot (no other daemon's log
 * there is younger): they were started from the shared dir. Or an earlier start said so: its link is there.
 */
export function leftTheSharedDir(io: {
  fs: { lstatSync(p: string): DirStat; readdirSync(p: string): string[] }
  sharedDir: string
  daemonDir: string
  /** This daemon's own log, by name. */
  ownLog: string
  sessions: number
  /** When this machine booted (ms), or null when it cannot be read. */
  bootMs: number | null
}): boolean {
  if (io.sessions === 0) return false
  try { if (io.fs.lstatSync(`${io.sharedDir}/agent-gateway.sock`).isSymbolicLink()) return true } catch { /* no link */ }
  const { bootMs } = io
  if (bootMs === null) return false
  try {
    return !io.fs.readdirSync(io.daemonDir).some((n) => {
      if (n === io.ownLog || !/^daemon-(?!standin).*\.log$/.test(n)) return false
      try { return io.fs.lstatSync(`${io.daemonDir}/${n}`).mtimeMs >= bootMs - 5_000 } catch { return false }
    })
  } catch { return false }
}

/** The socket at `file` is a leftover: its daemon was killed, so a connect is refused. Any other answer, or none, is no. */
export function socketIsDead(connect: (file: string) => NodeJS.EventEmitter & { destroy(): unknown }, file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(file)
    const end = (dead: boolean) => { clearTimeout(timer); resolve(dead); socket.destroy() }
    const timer = setTimeout(() => end(false), 2_000)
    socket.on('connect', () => end(false))
    socket.on('error', (err: { code?: string }) => end(err.code === 'ECONNREFUSED'))
  })
}

/**
 * Leaves this daemon's socket and walnut command at their names in the shared dir, as links, where
 * nothing is or a link points elsewhere. A real one there is another daemon's, or the command that
 * daemon left (it still runs, and finds the socket link): never touched, but for a socket that
 * daemon left when it was killed (`deadSocket`). The caller has checked the dir (ownSharedDir). A daemon that starts there later takes the names over (it unlinks, then makes
 * its own), and the dir rule counts no link as a daemon's file. Returns the names it linked.
 */
export function linkDoorForOldSessions(io: {
  fs: LinkFs & { mkdirSync(p: string, o: { mode: number }): unknown }
  sharedDir: string
  /** This daemon's own files, by their names in a daemon dir. */
  door: Readonly<Record<'agent-gateway.sock' | 'bin/walnut', string>>
  /** The socket there is a leftover (socketIsDead). */
  deadSocket?: boolean
  pid: number
}): string[] {
  const linked: string[] = []
  for (const [name, target] of Object.entries(io.door)) {
    const at = `${io.sharedDir}/${name}`
    try {
      if (io.fs.lstatSync(at).isSymbolicLink() ? io.fs.readlinkSync(at) === target : !(io.deadSocket && name === 'agent-gateway.sock')) continue
    } catch (err) { if ((err as { code?: string } | null)?.code !== 'ENOENT') continue }
    if (name.startsWith('bin/')) { try { io.fs.mkdirSync(`${io.sharedDir}/bin`, { mode: 0o700 }) } catch { /* there, or the link says so */ } }
    if (linkOver(io.fs, target, at, io.pid)) linked.push(name)
  }
  return linked
}
