/**
 * Where Walnut keeps the logs it must still have after a reboot: the KEPT log dir.
 *
 * The LOG dir (lib/daemon-dir.ts) is /tmp/open-walnut, the server's scratch. Where /tmp is a
 * tmpfs (Amazon Linux 2023, many systemd hosts) a reboot empties it, and everywhere the system's
 * temp cleanup removes what nobody touched for days. That is wanted for sockets, live streams and
 * caches, and wrong for a log someone reads weeks later: 2026-12-10 10:50 UTC the cloud companion
 * rebooted for a kernel update and every phone log it held was gone, so an older phone problem
 * could no longer be traced.
 *
 * The kept dir is `${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/logs`, the XDG place for
 * logs, next to the task folders. Each kind of log is a folder in it (KEPT_LOG_KINDS), with a few
 * single files beside them (KEPT_LOG_FILES); the server bounds every one by age and size
 * (core/observability/kept-logs.ts). On a Mac the dir is excluded from Time Machine: the server's
 * day logs alone are hundreds of MB, and a backup of logs restores nothing anyone needs.
 *
 * An isolated server (tests, ephemeral and demo servers: WALNUT_DAEMON_DIR names a dir of its own)
 * keeps them in its LOG dir as before, so nothing it writes reaches the account's own logs. A
 * process with no absolute $HOME does the same.
 *
 * The pictures a person sends are kept the same way, in `.../open-walnut/images` beside this dir
 * (lib/kept-image-dir.ts): emptying /tmp is no longer wanted for them.
 */
import path from 'node:path'
import type { LogDirLocalChoice } from './daemon-dir.js'

type Env = Record<string, string | undefined>

/** The folders of the kept dir, each one kind of log that must outlive a reboot. */
export const KEPT_LOG_KINDS = {
  /** What the phone app uploads (POST /api/v1/client-logs): `<device>-<day>.log`, JSON lines. */
  phone: 'ios-client',
  /** Incident evidence bundles (core/observability/bundle.ts): `<sessionId>-<ms>/`, a folder each. */
  incidents: 'incidents',
  /** The browser's divergence evidence (POST /api/client-evidence): `<sessionId>-<ms>.json`. */
  clientEvidence: 'client-evidence',
} as const

/**
 * A name made from an outside id (a session id) that stays one entry inside its kept folder: no
 * separator, no leading dot, so `../x` can never write outside it, where nothing prunes it.
 */
export function keptEntryName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, (dots) => '_'.repeat(dots.length)) || '_'
}

/** The single files of the kept dir, beside its folders. */
export const KEPT_LOG_FILES = {
  /** The incident list the bell and /api/incidents read (core/observability/incidents.ts). */
  incidentIndex: 'incidents.json',
  /** The server's exit trace: one line per exit, read by the health monitor and after a crash. */
  exitTrace: 'exit.log',
} as const

/**
 * Where a server appends its exit trace. A server that keeps its logs in the kept dir writes the
 * kept dir's exit.log; an isolated one (its kept dir is its LOG dir) keeps `scratchTrace`, the file
 * it always wrote. The old place is left a link to the kept file (core/observability/kept-logs.ts),
 * so a writer that names it (an ephemeral server's exit record, an older release) still adds to it.
 */
export function keptExitTrace(scratchTrace: string, logDir: string, keptDir: string): string {
  return path.resolve(keptDir) === path.resolve(logDir) ? scratchTrace : path.join(keptDir, KEPT_LOG_FILES.exitTrace)
}

/** `$XDG_STATE_HOME/open-walnut/logs`, `$HOME/.local/state/open-walnut/logs`, or null. */
export function accountKeptLogDir(env: Env): string | null {
  const xdg = env.XDG_STATE_HOME
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'open-walnut', 'logs')
  const home = env.HOME
  return home && path.isAbsolute(home) ? path.join(home, '.local', 'state', 'open-walnut', 'logs') : null
}

/** This process's kept log dir, given its LOG dir choice. */
export function chooseKeptLogDir(env: Env, logDir: LogDirLocalChoice): string {
  if (logDir.explicit) return logDir.dir
  return accountKeptLogDir(env) ?? logDir.dir
}
