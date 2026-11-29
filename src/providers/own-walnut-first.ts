/**
 * Which `walnut` a process this daemon starts for its Walnut finds first on PATH: the one rule,
 * for every kind of process (a session, a trigger check, a host_exec run, a plugin job).
 *
 * One account can carry two Walnuts (service-set.ts): the one there first keeps the default
 * places (the `walnut` its install put on PATH, the user shim in ~/.local/bin that defers to it,
 * :3456, /tmp/open-walnut, ~/.open-walnut), and a later one runs as a service SET under
 * ~/.open-walnut-host/walnuts/<id16>. For a set's daemon every default place is the OTHER
 * Walnut's. 2026-11-28, a shared Mac: a trigger check of the set's Walnut ran
 * `walnut tools call walnut_status` and the PATH it inherited found the other Walnut's CLI, which
 * sent the call to that Walnut's server on :3456 (it answered LIVE, leader, while its own Walnut
 * was a replica with the leader away); a host_exec run's `walnut` did the same. Sessions were
 * already safe (daemon-session-shell.ts walnutThroughGateway).
 *
 * So a set's daemon puts its own gateway shim FIRST on every PATH it hands out, and the shim pins
 * that daemon (gateway-core.ts gatewayShimScript `daemonDir`). The default set's daemon keeps each
 * PATH as it was: the default places are its own (the Mac hub's sessions keep the installed hub
 * CLI first, which talks to that same server).
 */
import path from 'node:path'

/** Whether this daemon's processes must find its own `walnut` before any other: a service set's (`setId` its id16, '' for the default set). */
export function ownWalnutFirst(setId: string): boolean {
  return setId !== ''
}

/** `base` with the shim dir first, or last (only to fill the gap when no `walnut` is on PATH at all). */
export function pathWithShim(base: string | undefined, shimDir: string, first: boolean): string {
  if (!base) return shimDir
  return first ? shimDir + path.delimiter + base : base + path.delimiter + shimDir
}

/**
 * A host_exec run's PATH is set by the login shell it starts under (rc files, macOS path_helper),
 * so a PATH in its env is overridden: the run's own POSIX shell puts the shim dir first from this
 * variable, after the login shell is done (host-exec-line.ts shellPlan), and unsets it.
 */
export const HOST_EXEC_PATH_FIRST_ENV = 'WALNUT_HOST_EXEC_PATH_FIRST'

/** The POSIX statements a host_exec run starts with when HOST_EXEC_PATH_FIRST_ENV is set; nothing otherwise. One line, so a strict run's line numbers stay the user's. */
export const HOST_EXEC_PATH_FIRST_PREFIX =
  `if [ -n "\${${HOST_EXEC_PATH_FIRST_ENV}:-}" ]; then PATH="\${${HOST_EXEC_PATH_FIRST_ENV}}:$PATH"; export PATH; fi; unset ${HOST_EXEC_PATH_FIRST_ENV}; `

/**
 * Whether a check's command or folder names the account's default Walnut data dir
 * (`~/.open-walnut`, never `~/.open-walnut-host`), which on a service set's host is the other
 * Walnut's data: its sync takes in what is put there (2026-11-28: 28 check scripts of one Walnut
 * sat in the other's data, because Walnut's own docs said to write them there).
 */
export function namesDefaultWalnutData(text: string, home: string | undefined): boolean {
  const escaped = (home ?? '').replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // `~`, `~user`, `$HOME` and `${HOME}` (each quoted or not), or the home written out.
  const root = `(?:~[\\w.-]*|"?\\$HOME"?|"?\\$\\{HOME\\}"?${escaped ? `|${escaped}` : ''})`
  return new RegExp(`${root}/\\.open-walnut(?![\\w.-])`).test(text)
}

/** The refusal of a trigger test whose check names the other Walnut's data, on a service set's host. */
export function otherWalnutDataRefusal(check: { run: string; cwd?: string }, home: string | undefined): string | null {
  if (!namesDefaultWalnutData(`${check.run}\n${check.cwd ?? ''}`, home)) return null
  return 'triggers.test: this check names ~/.open-walnut, which on this host is another Walnut\'s data, not this Walnut\'s; '
    + 'write the script in your task directory ($WALNUT_TASK_DIR/triggers/<slug>/check.sh) and name its absolute path in run. Nothing ran'
}

/**
 * The line a login shell runs to start `argvQuoted` (already shell-quoted words) with `pathFirst`
 * first on PATH, after the login shell's own setup: a POSIX `sh` puts it there and execs the
 * program (host-mcp-core.ts, a host's MCP servers). With no dir, the plain `exec` it always was.
 */
export function execLineWithPathFirst(argvQuoted: string, pathFirst: string | undefined, quote: (s: string) => string): string {
  if (!pathFirst) return 'exec ' + argvQuoted
  return 'exec /bin/sh -c ' + quote(HOST_EXEC_PATH_FIRST_PREFIX + 'exec "$@"') + ' sh ' + argvQuoted
}

/** A POSIX line a login shell runs (a project script, workspace-core.ts) with `pathFirst` first on PATH after its setup, and the env that carries it. */
export function pathFirstScript(command: string, pathFirst: string | undefined): { command: string; env: Record<string, string> } {
  if (!pathFirst) return { command, env: {} }
  return { command: HOST_EXEC_PATH_FIRST_PREFIX + command, env: { [HOST_EXEC_PATH_FIRST_ENV]: pathFirst } }
}
