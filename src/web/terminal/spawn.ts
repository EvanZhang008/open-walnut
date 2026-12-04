/**
 * Terminal spawn — the ONLY place that knows where terminal bytes come from.
 *
 * Returns a `Pty` handle for a session's shell. The shell runs under `dtach`
 * (a ~50KB detach/attach tool) on the target host so it survives ssh/server
 * death WITHOUT taking over the terminal the way tmux does:
 *   - local:  the pty (src/lib/pty.ts) runs `dtach -A <socket> -z -E ... <$SHELL> -l`
 *   - remote, a host with an SSH route: the pty runs
 *       `ssh -tt <host> 'cd <cwd> || cd; exec dtach -A ... "$SHELL" -l'`
 *   - remote, every other host (the host network, the cloud box): the SAME remote
 *     command as a terminal stream on the host's daemon link ('pty-stream-v1',
 *     link-pty.ts), where the daemon runs it under the login shell as sshd would.
 *     A connection is an abstraction: every kind of host gets a terminal
 *     (resolveTerminalRoute, terminal-route.ts, is the one decision; the class guard is
 *     tests/web/terminal/terminal-every-host-kind.test.ts).
 *
 * The shell is the user's DEFAULT $SHELL launched as a LOGIN shell (`-l`), so
 * the embedded terminal feels exactly like opening tmux on that host: the full
 * startup chain loads (zsh: ~/.zprofile + ~/.zlogin for PATH, ~/.zshrc for
 * aliases; bash: ~/.bash_profile→~/.bashrc), so every alias and PATH entry from
 * the user's normal interactive terminal is present. (Earlier we exec'd a bare
 * non-login `bash`, which sourced none of that — the "weird shell with no
 * aliases" report. tmux's default-command is a LOGIN shell; we now match it.)
 *
 * Why dtach instead of tmux:
 *   - dtach does ONE thing — detach/reattach a pty — and does NOT create an
 *     alternate screen, status bar, or mouse-grabbing copy-mode. So the browser
 *     xterm.js keeps its OWN scrollback: the scroll wheel scrolls natively and
 *     drag-select + copy work natively. tmux grabbed the mouse (the `^[[A`
 *     "won't scroll / can't copy" bug) and needed version-specific mouse-mode
 *     hacks; dtach has none of that.
 *   - dtach `-A <socket>` is idempotent (attach if the socket exists, else
 *     create + run the command), exactly like `tmux new-session -A`, so a
 *     reconnect re-attaches the same shell with state (cwd/env/running process)
 *     intact. Verified on a real remote host: a counter kept ticking with NO
 *     ssh connected, and cwd/env survived across independent reconnects.
 *
 * When dtach can't be had on the target (no compiler, failed build), the RPC
 * layer asks for a PLAIN shell instead (`persistent: false`): the same ssh/pty
 * and login shell with no dtach socket, so it dies with its connection. The UI
 * labels it "Not persistent"; see dtach-check.ts for why that beats refusing.
 *
 * The upper layers (TerminalManager / ring buffer / RPC) only see `Pty`, so to
 * change transport you only touch this file.
 */

import os from 'node:os'
import fs from 'node:fs'
import { loadPty, type Pty } from '../../lib/pty.js'
import type { SessionRecord } from '../../core/types.js'
import type { SshTarget } from '../../providers/session-io.js'
import { shellQuote, sshAliasOptions, sshDestination } from '../../providers/session-io.js'
import { DEMO_TERMINAL_DIR, DTACH_SOCKET_DIR, IS_EPHEMERAL, IS_DEMO, WALNUT_HOME } from '../../constants.js'
import { testServerRemoteTermRoot, ownRootGuardSh } from '../../providers/remote-isolation.js'
import { assertDemoAdmission } from '../../core/sessions/demo-admission.js'
import { ensureDemoTerminalDir } from '../../lib/demo-terminal-dir.js'
import { SHARED_DAEMON_DIR, localLogDirChoice } from '../../lib/daemon-dir.js'
import { setRuntimeTreesDirOf } from '../../providers/service-set.js'
import { log } from '../../logging/index.js'
import { remoteDtachPath, localDtachPath } from './dtach-provision.js'
import { dtachPidFileFor, dtachRecordScript } from './dtach-master.js'
import { openLinkPty } from './link-pty.js'
import { resolveTerminalRoute, sshControlMasterArgs } from './terminal-route.js'
import { localIfOwnRow } from '../../core/hosts/this-machine-row.js'
import { assertNoTrialDial } from '../../providers/daemon-dial-gate.js'

export { sshControlMasterArgs, terminalControlSocket } from './terminal-route.js'

export interface SpawnResult {
  pty: Pty
  /** Resolved working directory (for diagnostics). */
  cwd?: string
  /** Host alias when remote, undefined for local. */
  host?: string
}

/**
 * Directory holding the per-session dtach unix sockets, one per terminal:
 * `<dir>/walnut-<sessionId>.dsock`. A dedicated dir makes the orphan reaper a
 * simple readdir + compare against the session registry.
 *
 * Re-exported from constants (LOG_DIR/term) so it is isolated per instance in
 * lockstep with the session registry — see the DTACH_SOCKET_DIR doc comment in
 * constants.ts for why a machine-global literal here let one instance's reaper
 * kill another instance's live terminals.
 *
 * NOTE (remote hosts): this LOCAL path is also used verbatim as the socket path
 * ON the remote host (the ssh command interpolates it, and `mkdir -p`s it there).
 * So a walnut whose LOG_DIR is overridden creates that same dir on the remote
 * box. That's coherent — an isolated instance stays isolated on both ends — but
 * it means the remote path is chosen by the LOCAL env, not the remote one. Fine
 * today (only local test/demo instances override LOG_DIR, and a test instance is
 * now gated out of reaping anyway); revisit if remote-specific dirs are ever
 * needed.
 *
 * One exception: a second user on this machine keeps their LOG_DIR under their
 * own home (src/lib/daemon-dir.ts), a path that means nothing on a remote host.
 * Their remote terminals use /tmp/open-walnut/term-<local uid> there
 * (REMOTE_DTACH_SOCKET_DIR): beside the first user's /tmp/open-walnut/term, not
 * in it, because both may reach the same remote account, and the orphan sweep of
 * whichever Walnut owns a dir ends every socket its own registry does not know.
 */
export { DTACH_SOCKET_DIR }

/**
 * The socket dir on a remote host: the local one, except for a home-dir fallback,
 * and a test server's own root there (remote-isolation.ts), never a path of this
 * machine nor one beside the real Walnut's.
 */
const TEST_SERVER_TERM = testServerRemoteTermRoot(IS_EPHEMERAL, WALNUT_HOME)
export const REMOTE_DTACH_SOCKET_DIR = TEST_SERVER_TERM ? TEST_SERVER_TERM.termDir
  : localLogDirChoice().fallback
    ? `${SHARED_DAEMON_DIR}/term-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`
    : DTACH_SOCKET_DIR

/** Where a test server keeps its own dtach build on a remote host (undefined: the usual ~/.local/bin). */
export const REMOTE_DTACH_OWN_BIN: string | undefined = TEST_SERVER_TERM ? `${TEST_SERVER_TERM.installHome}/.local/bin/walnut-dtach` : undefined
/** That test server's root on every remote host (undefined for a real server): checked before the terminal writes under it. */
export const REMOTE_TEST_ROOT: string | undefined = TEST_SERVER_TERM?.root

function socketDir(remote: boolean): string {
  return remote ? REMOTE_DTACH_SOCKET_DIR : DTACH_SOCKET_DIR
}

/**
 * Stable dtach socket path derived from the terminal key: the Claude session ID
 * for a session's first terminal, `<sessionId>__term<n>` for its others
 * (core/terminal-key.ts).
 *
 * The path is interpolated UNQUOTED into remote `ssh ... 'dtach -A <path>'`
 * command strings, so the session id must contain no shell metacharacters.
 * Claude session IDs are UUIDs (hex + dashes); we fail fast on anything outside
 * `[A-Za-z0-9_-]` rather than silently building an injectable command.
 */
export function dtachSocketPath(sessionId: string, remote = false): string {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) {
    throw new Error(`Unsafe session id for dtach socket: ${JSON.stringify(sessionId)}`)
  }
  return `${socketDir(remote)}/walnut-${sessionId}.dsock`
}

/**
 * The master's pid record beside its socket (`walnut-<sessionId>.dpid`): its pid
 * and start time, written by the master's own child at create time (see
 * dtach-master.ts). Ending a terminal signals that pid only after proving it.
 */
export function dtachPidPath(sessionId: string, remote = false): string {
  return dtachPidFileFor(dtachSocketPath(sessionId, remote))
}

/**
 * Ownership marker for the dtach socket dir: `<dir>/.owner` holds the
 * WALNUT_HOME (data-dir) path of the instance whose session registry the
 * sockets belong to.
 *
 * WHY (incident 2026-08-18, recurrence of 2026-08-10): the orphan sweep's kill
 * rule is "socket whose sessionId is absent from MY registry → kill". Deriving
 * DTACH_SOCKET_DIR from LOG_DIR only isolates instances that override
 * WALNUT_DAEMON_DIR. An instance that overrides ONLY the data dir (isolated,
 * empty registry) but inherits the production LOG_DIR sees production's sockets
 * with an empty registry and kills every live terminal — including over ssh on
 * remote hosts. Registry identity is WALNUT_HOME, so the marker records exactly
 * that: a sweeper whose WALNUT_HOME differs from the marker is looking at
 * someone else's terminals and must not reap. Per-sid kills (End terminal, task
 * completion) don't need the marker — session ids are UUIDs, so a sid-scoped
 * kill can only ever hit that session's own terminal.
 */
export const DTACH_OWNER_MARKER = '.owner'

export function dtachOwnerMarkerPath(remote = false): string {
  return `${socketDir(remote)}/${DTACH_OWNER_MARKER}`
}

/**
 * Shell snippet that creates the socket dir and claims it for this instance
 * IF unclaimed (`[ -e marker ] || write`) — it never overwrites an existing
 * marker, so a mismatched instance spawning into someone else's dir cannot
 * steal ownership. Runs locally and verbatim inside the remote ssh command
 * (the remote socket dir is chosen by the LOCAL env — see DTACH_SOCKET_DIR
 * comment — so the remote dir's owner is this instance's WALNUT_HOME too).
 */
export function dtachOwnerClaimScript(remote = false): string {
  const marker = dtachOwnerMarkerPath(remote)
  const guard = remote && REMOTE_TEST_ROOT ? `${ownRootGuardSh(REMOTE_TEST_ROOT, { create: true })}; ` : ''
  return `${guard}mkdir -p ${shellQuote(socketDir(remote))}; [ -e ${shellQuote(marker)} ] || printf '%s\\n' ${shellQuote(WALNUT_HOME)} > ${shellQuote(marker)}`
}

export { resolveTerminalRoute, testServerTerminalHosts, type TerminalRoute } from './terminal-route.js'

/** SSH options shared by terminal connections: batch mode + keepalive. */
function sshKeepaliveArgs(t: SshTarget): string[] {
  const args = [
    '-tt', // force remote PTY allocation
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    ...sshAliasOptions(t, { tty: true }),
  ]
  if (t.port) args.push('-p', String(t.port))
  return args
}

/**
 * The dtach argv (shared shape for local + remote). `-A <socket> <cmd...>`:
 * attach to the socket if it exists, else create it and run the login shell.
 *
 *   -z  disable dtach's suspend-key handling — Ctrl-Z should reach the shell,
 *       not dtach.
 *   -E  disable dtach's detach character (default Ctrl-\). We detach by closing
 *       the ssh/pty connection (WS disconnect), never by a keystroke, so the
 *       user's Ctrl-\ must pass through to the program.
 *   -r winch  on reattach, send SIGWINCH so the program redraws at the new
 *       size. dtach does NOT repaint a saved screen (it has no alternate
 *       screen) — this nudges full-screen programs to redraw; line-based shells
 *       just continue. The browser-side scrollback lives in xterm.js.
 *
 * `dtachBin` is the resolved dtach path (provisioned per host). `shell` is the
 * user's default shell, started (after the pid record, see dtachShellCommand)
 * with `-l` as a LOGIN shell (loads
 * the full ~/.zprofile→~/.zshrc / ~/.bash_profile→~/.bashrc chain → PATH +
 * aliases present, matching tmux). On REATTACH dtach ignores the command, so
 * `-l` (like cwd) only takes effect on first create — exactly what we want.
 */
export function buildDtachArgs(dtachBin: string, sessionId: string, shell: string): string[] {
  const sock = dtachSocketPath(sessionId)
  return [dtachBin, '-A', sock, '-z', '-E', '-r', 'winch', ...dtachShellCommand(dtachPidPath(sessionId), shell, sessionId)]
}

/**
 * What dtach runs in its pty: `/bin/sh -c <record> <shell>`. The record script
 * is the master's child, so it writes the master's pid and start time
 * (`$PPID`) to the pid file and then execs `<shell> -l`, the login shell the
 * terminal always ran. On a reattach dtach ignores the command.
 */
function dtachShellCommand(pidFile: string, shell: string, sessionId: string): string[] {
  return ['/bin/sh', '-c', dtachRecordScript(pidFile, sessionId), shell]
}

/**
 * Default remote shell expression. NOT shell-quoted: it is meant to be expanded
 * BY the remote shell, so the login user's actual shell (from the passwd entry,
 * which sshd exports as $SHELL — verified `/bin/zsh` on our dev hosts) is used,
 * exactly like tmux picks the user's shell. Falls back to bash if unset. It is
 * a fixed literal we author (no user input), so emitting it unquoted is safe.
 */
const REMOTE_DEFAULT_SHELL = '"${SHELL:-/bin/bash}"'

/**
 * The `cd` argument for a remote cwd. A leading `~` must stay OUTSIDE the
 * quotes or the shell looks for a directory literally named `~`:
 * `~/proj a` becomes `~/'proj a'`, never `'~/proj a'`.
 */
export function remoteCdTarget(cwd: string): string {
  if (cwd === '~') return '~'
  if (cwd.startsWith('~/')) {
    const rest = cwd.slice(2)
    return rest ? `~/${shellQuote(rest)}` : '~/'
  }
  return shellQuote(cwd)
}

/**
 * The remote command run over ssh: ensure the socket dir exists, cd to the
 * session cwd, then exec dtach. The cwd is set by `cd` (a NEW dtach session
 * inherits the launching shell's cwd; on REATTACH dtach keeps the existing
 * pane's cwd, so the `cd` is harmless). `exec` replaces the shell so the ssh
 * process becomes dtach directly (clean signal handling).
 *
 * `shell` defaults to the remote `$SHELL` (expanded remotely) and is launched
 * with `-l` so it's a LOGIN shell — the embedded terminal then loads the user's
 * full startup chain (PATH + aliases), matching tmux. A caller MAY pass an
 * explicit shell token (already shell-safe) to override.
 */
export function buildRemoteDtachCommand(dtachBin: string, sessionId: string, shell: string = REMOTE_DEFAULT_SHELL, cwd?: string): string {
  const sock = dtachSocketPath(sessionId, true)
  // mkdir + claim the socket dir for this instance's registry (never overwrites
  // an existing claim) — the orphan sweep refuses to reap an unowned dir.
  const mkdir = dtachOwnerClaimScript(true)
  // `-l` → login shell. `shell` is either our unquoted REMOTE_DEFAULT_SHELL
  // (must expand remotely) or an explicit safe token, so it is NOT re-quoted.
  // The record script goes as one quoted word; `shell` stays unquoted (above) and
  // becomes the script's $0, which it execs with `-l`.
  const [sh, c, record] = dtachShellCommand(dtachPidPath(sessionId, true), '', sessionId)
  const dtach = `exec ${shellQuote(dtachBin)} -A ${shellQuote(sock)} -z -E -r winch ${sh} ${c} ${shellQuote(record!)} ${shell}`
  const body = cwd ? `${remoteCd(cwd)}; ${dtach}` : dtach
  return `${mkdir}; ${body}`
}

/**
 * The remote command for a PLAIN (non-persistent) shell: cd, then exec the
 * login shell directly. No socket dir claim, because there is no socket: the
 * orphan sweep and reapers have nothing on the host to find for this terminal.
 */
export function buildRemotePlainShellCommand(shell: string = REMOTE_DEFAULT_SHELL, cwd?: string): string {
  const exec = `exec ${shell} -l`
  return cwd ? `${remoteCd(cwd)}; ${exec}` : exec
}

/**
 * `cd` to the session's folder, or home when it is gone (a task's workspace removed at its
 * completion): the shell still opens, and cd's own error line says why it is not there.
 */
function remoteCd(cwd: string): string {
  // No braces: the login shell ssh runs this in may be fish or csh, which read `||` and `;` too.
  return `cd ${remoteCdTarget(cwd)} || cd`
}

/** The session's folder, or home when it is gone: a pty spawned in a missing folder fails with ENOENT. */
export async function localStartDir(cwd: string | undefined, sessionId: string): Promise<string> {
  if (!cwd) return os.homedir()
  try {
    await fs.promises.access(cwd)
    return cwd
  } catch {
    log.web.warn('terminal folder is gone, starting in home', { sessionId, cwd })
    return os.homedir()
  }
}

/** Full ssh argv for a remote PLAIN shell (same connection options as dtach). */
export function buildRemotePlainSshArgs(target: SshTarget, cwd?: string, host?: string): string[] {
  return [
    ...sshKeepaliveArgs(target),
    ...(host ? sshControlMasterArgs(host) : []),
    sshDestination(target),
    buildRemotePlainShellCommand(REMOTE_DEFAULT_SHELL, cwd),
  ]
}

/** Full ssh argv for a remote terminal. `host` (alias) keys the shared
 * ControlMaster socket so the probe's warm connection is reused here. */
export function buildRemoteSshArgs(
  dtachBin: string,
  sessionId: string,
  target: SshTarget,
  shell: string = REMOTE_DEFAULT_SHELL,
  cwd?: string,
  host?: string,
): string[] {
  return [
    ...sshKeepaliveArgs(target),
    ...(host ? sshControlMasterArgs(host) : []),
    sshDestination(target),
    buildRemoteDtachCommand(dtachBin, sessionId, shell, cwd),
  ]
}

/** The local shell to launch inside dtach: the user's default $SHELL (the
 * server inherits it from the launching terminal), falling back to bash.
 * `buildDtachArgs` appends `-l` so it runs as a login shell. */
function localShell(): string {
  return process.env.SHELL || '/bin/bash'
}

/**
 * Prewarm a remote host so a later `terminal:open` is fast. The entire cost of
 * opening a remote terminal is the FIRST ssh connection (measured ~2.5s to
 * establish the ControlMaster through the proxy); subsequent ssh calls reuse
 * that master in ~0.2s. So we warm two things ahead of the click:
 *   1. the shared ControlMaster connection (the expensive part), and
 *   2. dtach provisioning (probe/build), which is memoized per host.
 *
 * `remoteDtachPath()` already does an ssh round-trip over the SAME shared
 * ControlMaster socket the real spawn uses, so calling it here BOTH provisions
 * dtach AND leaves a warm master connection behind (ControlPersist keeps it
 * alive ~120s). Local sessions need no prewarm (no ssh; ~0.02s to open), so
 * this is a no-op for them. Best-effort — failures just mean the open pays the
 * cold cost as before. Idempotent: dtach provisioning is memoized.
 */
export async function prewarmRemoteHost(host: string | undefined): Promise<void> {
  if (!host || host === '__local__' || IS_DEMO) return // No shared SSH work from Demo.
  try {
    // Warms the ControlMaster (or the daemon link) + provisions dtach (memoized).
    await remoteDtachPath(host)
    log.web.info('terminal prewarm complete', { host })
  } catch (err) {
    // Non-fatal: the real open reports ssh errors or falls back to a plain shell.
    log.web.debug('terminal prewarm failed (open will retry)', { host, error: String(err) })
  }
}

/**
 * The env of a terminal's shell: the server's, minus WALNUT_RUNTIME_DIR. A
 * compiled-file server runs with its deploy stage's runtime dir, which a later
 * deploy deletes; a `walnut` run in the terminal would unpack into that stage, or
 * mkdir it back inside a dead one. Without it a compiled walnut uses its own tree.
 * With `sessionId` it names the session the terminal belongs to (TERMINAL_SESSION_ENV);
 * the dtach record script sets the same for a persistent terminal, local or remote.
 */
export function terminalEnv(base: NodeJS.ProcessEnv = process.env, sessionId?: string): Record<string, string> {
  const env = { ...base, TERM: 'xterm-256color' } as Record<string, string>
  // A service set's own trees dir stays: without it the terminal's walnut would unpack into,
  // and prune, the default Walnut's tree (setRuntimeTreesDirOf).
  if (!setRuntimeTreesDirOf(base, fs.realpathSync)) delete env.WALNUT_RUNTIME_DIR
  // Which task's terminal this is, for `walnut approve` (its card names the task; the
  // server checks the asking process descends from this terminal's shell) and the host's
  // port scan (a server started here is this session's). Never
  // WALNUT_SESSION_ID: what a person types here is theirs, not the session's agent.
  if (sessionId) env[TERMINAL_SESSION_ENV] = sessionId
  return env
}

export const TERMINAL_SESSION_ENV = 'WALNUT_TERMINAL_SESSION_ID'

/**
 * Spawn a terminal pty for a session record. Local → dtach; remote → ssh→dtach.
 * The pty is loaded lazily so a runtime without one can be caught by the
 * caller and degrade gracefully (terminal disabled, server stays up).
 *
 * `persistent: true` assumes dtach is already provisioned on the target (the
 * RPC layer runs the probe first). `persistent: false` spawns a plain login
 * shell with no dtach at all (the RPC layer's fallback when dtach is missing).
 */
export async function resolveSpawnForSession(
  recorded: SessionRecord,
  cols: number,
  rows: number,
  opts: { persistent?: boolean; terminalKey?: string } = {},
): Promise<SpawnResult> {
  assertDemoAdmission()
  const persistent = opts.persistent !== false
  if (IS_DEMO && (!persistent || recorded.host && recorded.host !== '__local__')) {
    throw new Error('Demo needs a persistent local terminal so reset can confirm every process stopped. Retry after dtach is available.')
  }
  // A session recorded on the leading machine's own row is this machine's (this-machine-row.ts): no ssh to itself.
  const record = await localIfOwnRow(recorded)
  const pty = await loadPty()
  // Which of the session's terminals (core/terminal-key.ts): its dtach socket and
  // pid record are named by it. Slot 1's key is the session id.
  const key = opts.terminalKey ?? record.claudeSessionId
  const env = terminalEnv(process.env, record.host ? undefined : key)
  const remoteHost = record.host && record.host !== '__local__' ? record.host : undefined
  // A trial start speaks to no host (daemon-dial-gate.ts): no ssh and no link pty.
  if (remoteHost) assertNoTrialDial(remoteHost)

  if (!persistent) {
    if (remoteHost) {
      const route = await resolveTerminalRoute(remoteHost)
      if (route.via === 'link') {
        log.web.warn('terminal spawn (remote/plain over the link, not persistent)', { sessionId: record.claudeSessionId, host: remoteHost, link: route.link, cwd: record.cwd })
        assertDemoAdmission()
        return { pty: await openLinkPty(remoteHost, buildRemotePlainShellCommand(REMOTE_DEFAULT_SHELL, record.cwd), cols, rows), cwd: record.cwd, host: remoteHost }
      }
      const args = buildRemotePlainSshArgs(route.target, record.cwd, remoteHost)
      log.web.warn('terminal spawn (remote/plain, not persistent)', { sessionId: record.claudeSessionId, host: remoteHost, cwd: record.cwd })
      assertDemoAdmission()
      const p = pty.spawn('ssh', args, { name: 'xterm-256color', cols, rows, cwd: os.homedir(), env })
      return { pty: p, cwd: record.cwd, host: remoteHost }
    }
    const cwd = await localStartDir(record.cwd, record.claudeSessionId)
    log.web.warn('terminal spawn (local/plain, not persistent)', { sessionId: record.claudeSessionId, cwd })
    assertDemoAdmission()
    const p = pty.spawn(localShell(), ['-l'], { name: 'xterm-256color', cols, rows, cwd, env })
    return { pty: p, cwd }
  }

  if (remoteHost) {
    const route = await resolveTerminalRoute(remoteHost)
    const dtachBin = await remoteDtachPath(remoteHost)
    if (route.via === 'link') {
      // The same remote command an SSH host's ssh carries, run by the daemon under the login shell.
      log.web.info('terminal spawn (remote/dtach over the link)', { sessionId: record.claudeSessionId, terminalKey: key, host: remoteHost, link: route.link, cwd: record.cwd })
      assertDemoAdmission()
      return { pty: await openLinkPty(remoteHost, buildRemoteDtachCommand(dtachBin, key, REMOTE_DEFAULT_SHELL, record.cwd), cols, rows), cwd: record.cwd, host: remoteHost }
    }
    // Remote shell: let buildRemoteSshArgs default to the remote `$SHELL` (the
    // login user's actual shell from passwd, e.g. zsh) launched as a LOGIN
    // shell. This loads the full startup chain (PATH + aliases) so the embedded
    // terminal matches what the user sees in tmux — not a bare aliasless bash.
    const args = buildRemoteSshArgs(dtachBin, key, route.target, undefined, record.cwd, remoteHost)
    log.web.info('terminal spawn (remote/dtach)', { sessionId: record.claudeSessionId, terminalKey: key, host: remoteHost, cwd: record.cwd })
    assertDemoAdmission()
    const p = pty.spawn('ssh', args, { name: 'xterm-256color', cols, rows, cwd: os.homedir(), env })
    return { pty: p, cwd: record.cwd, host: remoteHost }
  }

  const cwd = await localStartDir(record.cwd, record.claudeSessionId)
  const dtachBin = await localDtachPath()
  // Ensure the dtach socket dir exists locally (the remote path mkdir -p's it in
  // the ssh command; locally we create it here before spawning), and claim it
  // for this instance's registry (never overwrites an existing claim) — the
  // orphan sweep refuses to reap an unowned dir.
  if (DEMO_TERMINAL_DIR) {
    // In the shared /tmp: this account's private dir claimed for this Demo, or no terminal opens.
    ensureDemoTerminalDir(DEMO_TERMINAL_DIR, WALNUT_HOME)
  } else {
    try {
      fs.mkdirSync(DTACH_SOCKET_DIR, { recursive: true })
      fs.writeFileSync(dtachOwnerMarkerPath(), `${WALNUT_HOME}\n`, { flag: 'wx' })
    } catch { /* best-effort; EEXIST = already claimed */ }
  }
  const args = buildDtachArgs(dtachBin, key, localShell())
  log.web.info('terminal spawn (local/dtach)', { sessionId: record.claudeSessionId, terminalKey: key, cwd })
  // Start dir comes from the pty's cwd option (a new dtach session inherits
  // the launching process's cwd).
  assertDemoAdmission()
  const p = pty.spawn(dtachBin, args.slice(1), { name: 'xterm-256color', cols, rows, cwd, env })
  return { pty: p, cwd }
}
