/**
 * The shared shapes and the node-discovery shell snippet of host-runtime-core.ts,
 * kept apart from the factory so that file stays one self-contained function
 * and under the size limit. Everything
 * here is re-exported from host-runtime-core.ts; import from there.
 */

import type fsType from 'node:fs'
import type { ClaudeCheck, ClaudeCheckResult } from './claude-check-core.js'

/**
 * Shell twin of `findNode` for the spawn preamble (session-shell.ts
 * buildSessionPreamble). `node -v` EXECUTES node, because
 * an existence check passes a node that crashes on an old glibc. Stdout is
 * suppressed (it can be a JSONL stream) and it always exits 0 so `&&` chains
 * downstream keep running.
 */
export const NODE_DISCOVERY_SHELL = 'node -v >/dev/null 2>&1 || {'
  + ' if [ -s "$HOME/.nvm/nvm.sh" ]; then'
  + '   . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1;'
  + '   node -v >/dev/null 2>&1 || {'
  // nvm's default may need a newer glibc than the host has: try each installed
  // version, newest first, until one runs.
  + '     for v in $(ls -1r "$NVM_DIR/versions/node/" 2>/dev/null); do'
  + '       nvm use --delete-prefix "$v" >/dev/null 2>&1 && node -v >/dev/null 2>&1 && break;'
  + '     done; };'
  + ' elif [ -x "$HOME/.fnm/fnm" ]; then eval "$("$HOME/.fnm/fnm" env)" >/dev/null 2>&1;'
  + ' elif [ -d "$HOME/.volta" ]; then export PATH="$HOME/.volta/bin:$PATH";'
  + ' elif [ -s "$HOME/.asdf/asdf.sh" ]; then . "$HOME/.asdf/asdf.sh" >/dev/null 2>&1;'
  + ' fi;'
  + ' true; }'

type ExecCallback = (err: (Error & { code?: unknown; killed?: boolean; signal?: string | null }) | null, stdout: string | Buffer, stderr: string | Buffer) => void

/** The PATH a process manager runs with, and where the user's part of it came from. */
export interface DaemonPath { path: string; source: 'login-shell' | 'rc' | 'none' }

/** A stream of a child's output: what it prints as it comes, and a way to let go of it. */
interface ShellOutputStream { on(event: 'data', listener: (chunk: unknown) => void): unknown; destroy?(): unknown }

/** What computeDaemonPathAsync needs of a child deps.spawn started: its output as it comes, its start and end, and a way to end it. */
export interface SpawnedShell {
  stdout?: ShellOutputStream | null
  stderr?: ShellOutputStream | null
  on(event: 'spawn' | 'error' | 'close', listener: (...args: unknown[]) => void): unknown
  kill?(signal?: string): unknown
}

export interface HostRuntimeDeps {
  fs?: Pick<typeof fsType, 'statSync' | 'accessSync' | 'openSync' | 'readSync' | 'closeSync' | 'readdirSync' | 'existsSync' | 'constants'>
  execFile?: (file: string, args: string[], opts: Record<string, unknown>, cb: ExecCallback) => unknown
  execFileSync?: (file: string, args: string[], opts: Record<string, unknown>) => string | Buffer
  /**
   * node's spawn, or a spawn pool's (the thread free while the child starts): the shells asked
   * with the thread free (computeDaemonPathAsync, captureLoginShellPath). A SpawnedShell comes back.
   */
  spawn?: (file: string, args: string[], opts: Record<string, unknown>) => unknown
  /** Live reference (process.env), so later PATH edits are seen. */
  env: Record<string, string | undefined>
  now?: () => number
  /** process.platform / process.arch of the host, reported by preflight: the
   *  server plans host.fix and picks a prebuilt dtach by them. */
  platform?: string
  arch?: string
  /** Sign-in, version floor and install method (claude-check-core.ts). Absent = preflight omits them. */
  claudeCheck?: Pick<ClaudeCheck, 'check'>
  /**
   * The preamble the daemon's CLI spawns run under `<shell> -c`, with the host's shell_setup
   * in it, named by its file (session-shell.ts buildSessionPreamble, the one builder of both).
   * Given, preflight runs shell_setup through it and asks that shell before it calls claude
   * missing or node-less, as the spawn gate does. Absent (an in-process check) = the daemon
   * PATH answers alone and no shell_setup runs.
   */
  spawnPreamble?: (shellSetupFile?: string) => string
  /**
   * Writes preflight's shell_setup to a private file for spawnPreamble (the store's scratch);
   * the shell's argv names the file, never the text, which may hold tokens. Null: not written,
   * and preflight runs no shell_setup.
   */
  shellSetupFile?: (setup: string) => { file: string; remove: () => void } | null
  /** The shell sessions start in (the daemon's sessionShell); absent: $SHELL, else /bin/sh. */
  sessionShell?: () => string
}

export type ClaudeKind = 'native' | 'npm' | 'unknown'

export interface ClaudeProbe {
  found: boolean
  path?: string
  version?: string
  kind?: ClaudeKind
  needsNode?: boolean
  nodeFound?: boolean
  nodeVersion?: string
  error?: string
  /** From claudeCheck (daemons with it only): see claude-check-core.ts for the exact rule. */
  auth?: ClaudeCheckResult['auth']
  authDetail?: string
  /** Server side only: when a definite `auth` was last read (host-readiness-problems.ts withConclusiveAuth). */
  authAt?: number
  versionOk?: boolean
  minVersion?: string
  installMethod?: ClaudeCheckResult['installMethod']
  /** The model the CLI's own settings name on that host; absent from older daemons. */
  settingsModel?: string
  /** Set (with the reason) when the probe could not tell: never read as missing. */
  unknown?: string
}

export interface HostPreflightResult {
  claude: ClaudeProbe
  compiler: { found: boolean; name?: string }
  dtach: { found: boolean; path?: string }
  /** With no compiler: the first of dnf, yum, apt-get, apk, zypper on PATH. Absent from older daemons. */
  packageManager?: string
  /** process.platform ('linux', 'darwin', ...) and process.arch ('x64', 'arm64');
   *  absent from older daemons. */
  platform?: string
  arch?: string
  /** Linux inside Windows (WSL): its distribution's name ('Ubuntu'), else 'WSL'. A command the
   *  user runs for this host runs in that Linux, not in PowerShell. Absent elsewhere and from
   *  older daemons. */
  wsl?: string
}

export type EnsureClaudeResult =
  | { ok: true; path: string; kind: ClaudeKind; nodeDir?: string }
  | { ok: false; code: 'claude_missing' | 'claude_needs_node'; message: string; fixedInterpreter?: boolean }
