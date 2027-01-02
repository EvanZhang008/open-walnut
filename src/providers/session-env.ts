/**
 * What a session's own environment is, and what a process started from it may keep.
 *
 * An agent session's shell carries the session: its engine's markers (Claude Code puts
 * CLAUDECODE, CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_SESSION_ID and CLAUDE_PID on every Bash
 * child) and Walnut's (WALNUT_SESSION_ID, WALNUT_CALL_TOKEN, the task dir, the secrets the user
 * let sessions have, the page silencer in NODE_OPTIONS). A process that outlives the session and
 * becomes the user's own must not keep any of it. With `open -a`, macOS hands the caller's env to
 * the app, so a terminal app opened by an agent would pass those variables to every new window: a
 * `claude` started there reports "Transcript saving is off: inherited CLAUDE_CODE_CHILD_SESSION
 * marker", and a `walnut` started there speaks as that agent.
 *
 * Two rules, one per kind of process:
 *
 *  - An app the user then uses: the env a plain login gives, so every variable of the session is
 *    dropped (appLaunchEnv; the daemon's launch shims do the same in the session's shell,
 *    launchShimScript). `open`, `osascript`, `xdg-open` and the editors' CLIs (`code` and the
 *    rest) started from a session go through those shims, first on its PATH.
 *  - A Walnut server or daemon, or a new session's CLI: the session's identity only
 *    (withoutSessionIdentity): its operator config (WALNUT_CAPABILITIES, a proxy) stays.
 *
 * Not reachable from here: a program the agent runs by its full path in the background
 * (`/Applications/X.app/Contents/MacOS/X &`) is a plain child of its shell; a login shell on
 * macOS (`zsh -lc`, an engine that runs every command so) puts /usr/bin ahead of the shims
 * (path_helper); and the agent's own long-lived work (a tmux server, `nohup`) keeps its env on
 * purpose (LAUNCH_SHIM_COMMANDS).
 */
import { withoutPwSilence } from './pw-silence-core.js'
import { KILL_GUARD_KEYS, KILL_OWN_CHECK_ENV, KILL_REASON_ENV, KILL_SHIM_COMMANDS, STARTED_BY_TASK_ENV, WITHOUT_KILL_GUARD_SH, withoutGuardVars } from './kill-guard-core.js'

/**
 * Each engine's own per-session markers, read from the engines themselves: Claude Code 2.1.322's
 * env for its Bash children (CLAUDECODE, CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION,
 * CLAUDE_CODE_SESSION_ATTENDED, CLAUDE_PID, CLAUDE_EFFORT, AI_AGENT, TRACEPARENT) and what it sets
 * on itself (CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_EXECPATH); Codex 0.171's for its shell tool.
 */
export const ENGINE_SESSION_KEYS = [
  'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_PID',
  'CLAUDE_EFFORT', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'AI_AGENT', 'TRACEPARENT',
  'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_CI',
] as const

/**
 * The variables Walnut gives one session (daemon-session-start.ts, daemon-acp-sessions.ts) or one
 * terminal of its console (web/terminal/spawn.ts) that name that session.
 */
export const WALNUT_SESSION_KEYS = [
  'WALNUT_SESSION_ID', 'WALNUT_TASK_DIR', 'WALNUT_AGENT_SOCKET', 'WALNUT_CALL_SOCKET', 'WALNUT_CALL_TOKEN', 'WALNUT_SECRETS_DIR',
  'WALNUT_TERMINAL_SESSION_ID',
  // A host_exec run's (host-exec-core.ts): a server started in one is not that run.
  'WALNUT_HOST_EXEC_JOB',
  // A setup script's or a tool's own word for its task (workspaces/scripts.ts): the same.
  'WALNUT_TASK_ID',
  // A test run's label on one shell's calls (core/test-run.ts): a server started there would hand it to every session.
  'WALNUT_TEST_RUN',
] as const

/**
 * What one tool or one command says for its own kills (kill-guard-core.ts). A deploy script exports the
 * first, and the server it starts would hand it to every session, whose kills nothing would then check.
 */
export const KILL_GUARD_WORDS = [KILL_OWN_CHECK_ENV, KILL_REASON_ENV] as const

/** A session's identity, and those words: what no server, daemon or other session started from it may inherit. */
export const SESSION_IDENTITY_KEYS: readonly string[] = [...ENGINE_SESSION_KEYS, ...WALNUT_SESSION_KEYS, ...KILL_GUARD_WORDS]

/**
 * Set on every session by its daemon: the names of the variables the daemon added to the
 * session's env (its secrets, its engine knobs, the settings env Walnut passes), space-separated,
 * so a launch shim drops exactly those too. Named here, never in the shim. No identity: a server
 * started in a session keeps it (and SESSION_PATH_DIRS), so what it opens drops them too.
 */
export const SESSION_ADDED_ENV = 'WALNUT_SESSION_ADDED_ENV'
/** Set on every session by its daemon: Walnut's own dirs on the session's PATH (its shims), colon-separated. */
export const SESSION_PATH_DIRS = 'WALNUT_SESSION_PATH_DIRS'

/** Never named in SESSION_ADDED_ENV, though a daemon sets them: the session's PATH and shell, the silencer's two (dropped by withoutPwSilence), and the kill guard's (withoutGuardVars gives the person's own back). */
const NOT_ADDED = new Set(['PATH', 'SHELL', 'HOME', 'NODE_OPTIONS', 'BUN_OPTIONS', SESSION_ADDED_ENV, SESSION_PATH_DIRS, ...KILL_GUARD_KEYS])

/** What an app started from a session never keeps, by prefix: every engine's and Walnut's own, and the Anthropic settings Claude Code reads. */
export const APP_DROP_PREFIXES = ['CLAUDE', 'CODEX_', 'WALNUT_', 'OPEN_WALNUT_', 'ANTHROPIC_'] as const
/** And by name: the engines' markers that have no prefix above, and Claude Code's Bedrock key. */
export const APP_DROP_KEYS: readonly string[] = [...SESSION_IDENTITY_KEYS.filter((k) => !APP_DROP_PREFIXES.some((p) => k.startsWith(p))), 'AWS_BEARER_TOKEN_BEDROCK']

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

type Env = Record<string, string | undefined>

/** A home below the temp folder or a task's: a test's or a trial's (wk_data_of, kill-guard-core.ts). */
const THROWAWAY_HOME = /^(\/private)?((\/var)?\/tmp|\/var\/folders)\/|\/open-walnut\/tasks\//

/**
 * Keeps in `env` (STARTED_BY_TASK_ENV) the task this server was started from, before its session's identity
 * is dropped: all a trial server starts says it, so the task can stop what it left behind (kill-guard-core.ts).
 * The first one stays: a trial server's own sessions carry made-up tasks. The host's own server belongs to
 * nobody (`own`), whichever task's deploy started it; one in the usual folder of a throwaway home is no host's own.
 */
export function noteStartedByTask(env: Env, own = false): void {
  const id = env[STARTED_BY_TASK_ENV] || (env.WALNUT_TASK_DIR ?? '').match(/\/open-walnut\/tasks\/([A-Za-z0-9_-]+)\/?$/)?.[1] || env.WALNUT_TASK_ID
  if ((own && !THROWAWAY_HOME.test(env.HOME ?? '')) || !id) delete env[STARTED_BY_TASK_ENV]
  else env[STARTED_BY_TASK_ENV] = id
}

/** `env` without the session's identity (SESSION_IDENTITY_KEYS); for a server, a daemon or a session's CLI. */
export function withoutSessionIdentity(env: Env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && !SESSION_IDENTITY_KEYS.includes(k)) out[k] = v
  return out
}

/** The string values of an env-like object (a settings `env`, which may hold anything). */
export function stringEnv(env: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env ?? {})) if (typeof v === 'string') out[k] = v
  return out
}

/**
 * `blank` for each identity key `base` has: an overlay that unsets them where '' means unset
 * (acp-worker/protocol.ts mergeAcpSpawnEnv), for a start whose base env is the daemon's own.
 */
export function blankSessionIdentity(base: Env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of SESSION_IDENTITY_KEYS) if (base[k] !== undefined) out[k] = ''
  return out
}

/** Whether an app started from a session drops `key` by name or prefix (the names SESSION_ADDED_ENV lists aside). */
export function isAppDropKey(key: string): boolean {
  return APP_DROP_KEYS.includes(key) || APP_DROP_PREFIXES.some((p) => key.startsWith(p))
}

/**
 * The value of SESSION_ADDED_ENV for a session whose env is `env`, started by a daemon whose own
 * is `base`: every variable the session has that the daemon did not, or has with another value.
 */
export function sessionAddedEnv(base: Env, env: Env): string {
  const names = Object.keys(env).filter((k) => typeof env[k] === 'string' && env[k] !== '' && env[k] !== base[k] && !NOT_ADDED.has(k) && ENV_NAME.test(k))
  // And what the session that started this daemon named, which this one still has.
  const inherited = (base[SESSION_ADDED_ENV] ?? '').split(/\s+/).filter((k) => ENV_NAME.test(k) && typeof env[k] === 'string')
  return [...new Set([...names, ...inherited])].sort().join(' ')
}

/** The value of SESSION_PATH_DIRS for a session: `own` (this daemon's shim dirs), then those the session that started this daemon named. */
export function sessionPathDirsOf(base: Env, own: string[]): string {
  return [...new Set([...own, ...(base[SESSION_PATH_DIRS] ?? '').split(':')].filter(Boolean))].join(':')
}

/**
 * The env an app (or a terminal server) started from a session gets: the session's every
 * variable dropped (isAppDropKey and the names SESSION_ADDED_ENV lists), the page silencer out of
 * NODE_OPTIONS and BUN_OPTIONS, and Walnut's shim dirs off PATH. A process that is no session
 * keeps all it has.
 */
export function appLaunchEnv(env: Env): Record<string, string> {
  const added = new Set((env[SESSION_ADDED_ENV] ?? '').split(/\s+/).filter(Boolean))
  const pathDirs = new Set((env[SESSION_PATH_DIRS] ?? '').split(':').filter(Boolean))
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(withoutGuardVars(env))) if (!added.has(k) && !isAppDropKey(k)) out[k] = v
  for (const k of ['NODE_OPTIONS', 'BUN_OPTIONS'] as const) {
    const left = withoutPwSilence(out[k], k)
    if (left === undefined) delete out[k]
    else out[k] = left
  }
  if (out.PATH !== undefined && pathDirs.size) out.PATH = out.PATH.split(':').filter((d) => !pathDirs.has(d)).join(':')
  return out
}

/**
 * The commands a session reaches through a launch shim: each hands what it starts to the user
 * (macOS LaunchServices for `open` and `osascript`, the desktop for `xdg-open`).
 *
 * Not tmux or screen: a server an agent starts is its own work (its jobs, Claude Code's tmux
 * teammates) and needs the session's env, and Claude Code 2.1.322 itself reads a marker it
 * finds in tmux's global env (`tmux show-environment -g`) as ambient and keeps saving transcripts.
 */
export const LAUNCH_SHIM_COMMANDS = ['open', 'osascript', 'xdg-open'] as const
/**
 * Editors' CLIs, which start their app themselves when it is not running (Electron's main
 * process then keeps the session's env, and so does every terminal it opens). A shim only for
 * one this host has, so `command -v code` stays true only where it was.
 */
export const OPTIONAL_LAUNCH_SHIM_COMMANDS = ['code', 'cursor', 'subl', 'zed'] as const

/** The launch shims' dir beside the gateway socket's `bin` (daemon-standalone.ts). */
export const LAUNCH_SHIM_DIRNAME = 'launch-bin'

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * One launch shim, POSIX sh: drops the session's variables (appLaunchEnv's rule, in the shell),
 * takes Walnut's own dirs (`dropDirs`, the shim's own dir and those SESSION_PATH_DIRS names) off
 * PATH, and runs the first `command` after them. A PATH with no other `command` answers 127, as
 * the shell would.
 */
export function launchShimScript(command: string, dropDirs: string[]): string {
  if (!/^[a-z][a-z0-9-]*$/.test(command)) throw new Error(`launch shim: bad command name ${command}`)
  const byName = APP_DROP_KEYS.join('|')
  const byPrefix = APP_DROP_PREFIXES.join('|')
  const dirTests = dropDirs.map((d) => ` || [ "$__walnut_d" -ef ${shq(d)} ]`).join('')
  return [
    '#!/bin/sh',
    `# Written by Walnut's session daemon (src/providers/session-env.ts launchShimScript): ${command} started`,
    '# from an agent session gets the env a plain login has, without the session\'s own variables.',
    ...WITHOUT_KILL_GUARD_SH,
    `__walnut_drop=\${${SESSION_PATH_DIRS}:-}`,
    // env and awk from the system dirs too: a session's PATH may have neither.
    `for __walnut_k in \${${SESSION_ADDED_ENV}:-} $(PATH="$PATH:/usr/bin:/bin"; env | awk '/^(${byPrefix})[A-Za-z0-9_]*=/ || /^(${byName})=/ { sub(/=.*/, ""); print }'); do`,
    '  case "$__walnut_k" in [A-Za-z_]*) unset "$__walnut_k" 2>/dev/null ;; esac',
    'done',
    // The page silencer (pw-silence-core.ts), wherever it sits: each `--require "<dir>/pw-silence-preload.cjs"`.
    '__walnut_words() { printf %s "$*"; }',
    'case "${NODE_OPTIONS:-}" in *pw-silence-preload.cjs*)',
    '  __walnut_rest=$NODE_OPTIONS __walnut_out=',
    '  while :; do',
    '    case "$__walnut_rest" in',
    `      *'--require "'*)`,
    '        __walnut_pre=${__walnut_rest%%--require \\"*}',
    '        __walnut_tail=${__walnut_rest#"$__walnut_pre"--require \\"}',
    '        __walnut_file=${__walnut_tail%%\\"*}',
    '        case "$__walnut_tail" in *\\"*) __walnut_rest=${__walnut_tail#*\\"} ;; *) __walnut_rest= ;; esac',
    '        case "$__walnut_file" in',
    '          */pw-silence-preload.cjs) __walnut_out="$__walnut_out$__walnut_pre " ;;',
    '          *) __walnut_out="$__walnut_out$__walnut_pre--require \\"$__walnut_file\\"" ;;',
    '        esac ;;',
    '      *) __walnut_out=$__walnut_out$__walnut_rest; break ;;',
    '    esac',
    '  done',
    '  NODE_OPTIONS=$(set -f; __walnut_words $__walnut_out)',
    '  if [ -n "$NODE_OPTIONS" ]; then export NODE_OPTIONS; else unset NODE_OPTIONS; fi ;;',
    'esac',
    'case "${BUN_OPTIONS:-}" in *pw-silence-preload.cjs*)',
    '  __walnut_out=; set -f',
    '  for __walnut_w in $BUN_OPTIONS; do case "$__walnut_w" in --preload=*/pw-silence-preload.cjs) ;; *) __walnut_out=${__walnut_out:+$__walnut_out }$__walnut_w ;; esac; done',
    '  set +f; BUN_OPTIONS=$__walnut_out',
    '  if [ -n "$BUN_OPTIONS" ]; then export BUN_OPTIONS; else unset BUN_OPTIONS; fi ;;',
    'esac',
    '__walnut_self_dir=${0%/*}',
    '__walnut_path= __walnut_real=',
    '__walnut_ifs=$IFS; IFS=:; set -f',
    'for __walnut_d in $PATH; do',
    `  if [ -z "$__walnut_d" ] || [ "$__walnut_d" -ef "$__walnut_self_dir" ]${dirTests}; then continue; fi`,
    '  __walnut_skip=',
    '  for __walnut_x in $__walnut_drop; do if [ "$__walnut_d" = "$__walnut_x" ] || [ "$__walnut_d" -ef "$__walnut_x" ]; then __walnut_skip=1; fi; done',
    '  [ -z "$__walnut_skip" ] || continue',
    '  __walnut_path=${__walnut_path:+$__walnut_path:}$__walnut_d',
    `  if [ -z "$__walnut_real" ] && [ -f "$__walnut_d/${command}" ] && [ -x "$__walnut_d/${command}" ] && ! [ "$__walnut_d/${command}" -ef "$0" ]; then __walnut_real=$__walnut_d/${command}; fi`,
    'done',
    'IFS=$__walnut_ifs; set +f',
    'PATH=$__walnut_path; export PATH',
    `if [ -z "$__walnut_real" ]; then echo "${command}: command not found" >&2; exit 127; fi`,
    'unset __walnut_k __walnut_d __walnut_x __walnut_skip __walnut_drop __walnut_path __walnut_ifs __walnut_self_dir __walnut_rest __walnut_out __walnut_pre __walnut_tail __walnut_file __walnut_w',
    'exec "$__walnut_real" "$@"',
    '',
  ].join('\n')
}

type ShimFs = Pick<typeof import('node:fs'), 'mkdirSync' | 'readFileSync' | 'writeFileSync' | 'renameSync' | 'chmodSync' | 'readdirSync' | 'unlinkSync'>

/**
 * Write the launch shims into `dir` (0700): every LAUNCH_SHIM_COMMANDS one, and each
 * OPTIONAL_LAUNCH_SHIM_COMMANDS one `has` finds on this host; each only when its text changed, by
 * rename so a session never runs half a file; any other file there goes, but for the kill guard's
 * (kill-guard-core.ts writeKillGuard writes those). `dropDirs`: Walnut's
 * other dirs on a session's PATH (the gateway shim's). `own`: more shims for this dir, their text by
 * name (checkout-share.ts's `git`). Answers whether every shim is in place;
 * never throws.
 */
export function writeLaunchShims(fs: ShimFs, dir: string, dropDirs: string[], join: (...p: string[]) => string, has: (command: string) => boolean = () => false, own: Record<string, string> = {}): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const want = [...LAUNCH_SHIM_COMMANDS, ...OPTIONAL_LAUNCH_SHIM_COMMANDS.filter((c) => has(c)), ...Object.keys(own)]
    for (const command of want) {
      const file = join(dir, command)
      const text = own[command] ?? launchShimScript(command, dropDirs)
      let have: string | null = null
      try { have = fs.readFileSync(file, 'utf8') } catch { /* none yet */ }
      if (have === text) continue
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, text, { mode: 0o755 })
      fs.chmodSync(tmp, 0o755)
      fs.renameSync(tmp, file)
    }
    for (const name of fs.readdirSync(dir)) {
      if (!(want as string[]).includes(name) && !(KILL_SHIM_COMMANDS as readonly string[]).includes(name)) { try { fs.unlinkSync(join(dir, name)) } catch { /* gone */ } }
    }
    return true
  } catch { return false }
}

/** Whether `command` is a program on `pathValue` (for OPTIONAL_LAUNCH_SHIM_COMMANDS), never one in `skip`. */
export function commandOnPath(fs: Pick<typeof import('node:fs'), 'accessSync' | 'statSync' | 'constants'>, pathValue: string | undefined, command: string, join: (...p: string[]) => string, skip: string[] = []): boolean {
  for (const d of (pathValue ?? '').split(':')) {
    if (!d || !d.startsWith('/') || skip.includes(d)) continue
    try { fs.accessSync(join(d, command), fs.constants.X_OK); if (fs.statSync(join(d, command)).isFile()) return true } catch { /* not here */ }
  }
  return false
}
