/**
 * USER and LOGNAME of the account a Walnut service runs as, for the service and all it starts.
 *
 * A login, sshd, launchd, systemd and cronie set both; Debian's cron sets LOGNAME alone, and a
 * service started again from a clean environment had neither (2026-12-23: the cron launcher an update restarted ran 18 hours without
 * them, so every session and plugin program it started did too, and a plugin that names its queue
 * by what bun's os.userInfo() answers ($USER, or "unknown" without it) read a queue that
 * does not exist). So the service completes its own environment at start, however it was started,
 * and the scripts that start it do the same for the process itself.
 */
import os from 'node:os'
import { accountInfo } from './account.js'

/** The two names a login sets; a variable that is set but empty counts as missing. */
export const ACCOUNT_ENV_KEYS = ['USER', 'LOGNAME'] as const

/**
 * Sets a missing USER or LOGNAME in `env`: from the other one, else the passwd entry's name (read
 * only when both are missing). An account with no entry (a container's bare uid) gets neither.
 * Returns `env`.
 */
export function fillAccountEnv<T extends Record<string, string | undefined>>(env: T = process.env as unknown as T, name: () => string = () => accountInfo().username): T {
  if (env.USER && env.LOGNAME) return env
  // Windows names the account in USERNAME, and has no passwd entry.
  if (process.platform === 'win32') return env
  let user = env.USER || env.LOGNAME
  if (!user) {
    try { user = name() } catch { return env }
  }
  if (!user) return env
  const out = env as Record<string, string | undefined>
  const hadUser = Boolean(env.USER)
  for (const key of ACCOUNT_ENV_KEYS) out[key] ||= user
  if (!hadUser && out === process.env) tellUserInfo(user)
  return env
}

/**
 * bun's os.userInfo() reads the environment the process was started with, not process.env: code
 * loaded into this process (a plugin's backend) would still read "unknown" after the fill.
 */
function tellUserInfo(username: string): void {
  if (typeof (process.versions as { bun?: string }).bun !== 'string') return
  const real = os.userInfo as (options?: unknown) => os.UserInfo<string | Buffer>
  os.userInfo = ((options?: unknown) => {
    const info = real(options)
    return typeof info.username === 'string' ? { ...info, username } : info
  }) as typeof os.userInfo
}

/**
 * The same as one line of sh, for the scripts that start the service. Goes after PATH is set
 * (`id`); an account with no name gets neither, and it is safe under `set -eu`.
 */
export const ACCOUNT_ENV_SH = '[ -n "${USER:-}${LOGNAME:-}" ] || USER=$(id -un 2>/dev/null) || USER=; USER=${USER:-${LOGNAME:-}}; '
  + 'if [ -n "$USER" ]; then LOGNAME=${LOGNAME:-$USER}; export USER LOGNAME; else unset USER LOGNAME; fi'
