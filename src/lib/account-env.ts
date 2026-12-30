/**
 * USER, LOGNAME and SHELL of the account a Walnut service runs as, for the service and all it starts.
 *
 * A login, sshd, launchd, systemd and cronie set both; Debian's cron sets LOGNAME alone, and a
 * service started again from a clean environment had neither (2026-12-23: the cron launcher an update restarted ran 18 hours without
 * them, so every session and plugin program it started did too, and a plugin that names its queue
 * by what bun's os.userInfo() answers ($USER, or "unknown" without it) read a queue that
 * does not exist). So the service completes its own environment at start, however it was started,
 * and the scripts that start it do the same for the process itself.
 *
 * SHELL: cron sets it to /bin/sh for everyone, whatever shell the account has, and the service asks
 * $SHELL for the user's PATH (host-runtime-core.ts). 2026-12-26: a host rebooted, cron started the
 * service, sh read none of the zsh start files, and every trigger, host_exec command and plugin
 * program there ran with the system's python3, aws and curl in place of the user's.
 */
import fs from 'node:fs'
import os from 'node:os'
import { accountInfo } from './account.js'

/** The two names a login sets; a variable that is set but empty counts as missing. */
export const ACCOUNT_ENV_KEYS = ['USER', 'LOGNAME'] as const

/** The login shells whose start files Walnut reads: the only ones taken from passwd. */
export const RC_SHELLS: ReadonlySet<string> = new Set(['bash', 'zsh'])

/** The system's own sh, as cron names it: a file called sh anywhere else is someone's wrapper, and stays. */
const SYSTEM_SH: ReadonlySet<string> = new Set(['/bin/sh', '/usr/bin/sh', '/bin/dash', '/usr/bin/dash'])

/**
 * Puts the account's bash or zsh from passwd in `env.SHELL` when that is the system's sh. Any other
 * SHELL stays, and so does this one when passwd names another kind of shell, one that is gone, or none.
 * An unset SHELL stays unset: the PATH ask then reads the user's start files by itself (rcSourcedPath).
 */
function fillShell(env: Record<string, string | undefined>, shell: () => string): void {
  if (!env.SHELL || !SYSTEM_SH.has(env.SHELL)) return
  try {
    const login = shell()
    if (!login.startsWith('/') || !RC_SHELLS.has(login.split('/').pop() || '') || !fs.statSync(login).isFile()) return
    fs.accessSync(login, fs.constants.X_OK)
    env.SHELL = login
  } catch { /* no passwd entry, or no such shell: as it was */ }
}

/**
 * Sets a missing USER or LOGNAME in `env`: from the other one, else the passwd entry's name (read
 * only when both are missing). An account with no entry (a container's bare uid) gets neither.
 * And a SHELL that is cron's /bin/sh becomes the account's own (fillShell). Returns `env`.
 */
export function fillAccountEnv<T extends Record<string, string | undefined>>(env: T = process.env as unknown as T, name: () => string = () => accountInfo().username, shell: () => string = () => accountInfo().shell): T {
  // Windows names the account in USERNAME, and has no passwd entry.
  if (process.platform === 'win32') return env
  fillShell(env, shell)
  if (env.USER && env.LOGNAME) return env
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
 * Sets a missing HOME (or one that is no absolute path) in `env` to the account's own, from its passwd
 * entry (lib/entry-home.ts says why). An account with no entry keeps none. Returns `env`.
 */
export function fillHome<T extends Record<string, string | undefined>>(env: T = process.env as unknown as T, home: () => string = () => accountInfo().homedir): T {
  if (process.platform === 'win32' || env.HOME?.startsWith('/')) return env
  try {
    const own = home()
    if (own.startsWith('/')) (env as Record<string, string | undefined>).HOME = own
  } catch { /* no passwd entry, or the lookup could not run: as it was */ }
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
