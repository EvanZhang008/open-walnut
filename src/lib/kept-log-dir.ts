/**
 * Where Walnut keeps the logs it must still have after a reboot: the KEPT log dir.
 *
 * The LOG dir (lib/daemon-dir.ts) is /tmp/open-walnut, the server's scratch. Where /tmp is a
 * tmpfs (Amazon Linux 2023, many systemd hosts) a reboot empties it, and everywhere the system's
 * temp cleanup removes what nobody touched for days. That is wanted for pasted images and
 * sockets, and wrong for a log someone reads weeks later: 2026-12-10 10:50 UTC the cloud companion
 * rebooted for a kernel update and every phone log it held was gone, so an older phone problem
 * could no longer be traced.
 *
 * The kept dir is `${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/logs`, the XDG place for
 * logs, next to the task folders. Each kind of log is a folder in it (KEPT_LOG_KINDS); the server
 * bounds every one by age and size (core/observability/kept-logs.ts).
 *
 * An isolated server (tests, ephemeral and demo servers: WALNUT_DAEMON_DIR names a dir of its own)
 * keeps them in its LOG dir as before, so nothing it writes reaches the account's own logs. A
 * process with no absolute $HOME does the same.
 */
import path from 'node:path'
import type { LogDirLocalChoice } from './daemon-dir.js'

type Env = Record<string, string | undefined>

/** The folders of the kept dir, each one kind of log that must outlive a reboot. */
export const KEPT_LOG_KINDS = {
  /** What the phone app uploads (POST /api/v1/client-logs): `<device>-<day>.log`, JSON lines. */
  phone: 'ios-client',
} as const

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
