/**
 * The kill guard: an agent signals only processes its own task started, never many at once by
 * mistake, however the command was written.
 *
 * Why: a computed list of "the pid and its children" can be wrong. An awk membership test, for
 * example, creates the keys it looks up, so the list can grow to every process of the machine, and
 * `kill -TERM $pids` then ends the host's Walnut server and other tasks' sessions and runs. Nothing
 * on the command line shows it: no pkill, no pattern, one `kill` of a variable. Only the values the
 * shell passes to kill tell, so the check runs there, right before the signal:
 *
 *  - `kill` in every bash and zsh under a session or a host_exec run is a shell function
 *    (killGuardShellFile), and `kill`, `pkill`, `killall` run as programs (xargs, find -exec, env,
 *    a program's subprocess) are shims first on PATH (killShimScript, in launch-bin);
 *  - `process.kill` in Node and Bun (killGuardNodePreload) and `os.kill` / `os.killpg` in Python
 *    (killGuardPython) ask the same script;
 *  - the ways around those that a command line shows (/bin/kill, builtin kill, sudo kill, a computed
 *    kill inside ssh) are refused before the command runs (pattern-kill-guard-hook.ts, for the Bash tool and host_exec).
 *
 * The rule (killGuardScript), all or nothing: every target is one this task started (below the
 * session's CLI or the run's shell, or its environment names this task), there are at most
 * KILL_MAX of them, and none is the session's own CLI, a process above it, an engine CLI or a Walnut
 * server. A process of another task or of the person: only by a named reason on the line
 * (WALNUT_KILL_REASON, which names the task a process belongs to), at most KILL_FOREIGN_MAX, and
 * never an engine or a Walnut server. Whose a process is shows neither in how many there are nor in
 * the line: an hour after the incident another task found eight processes by name, wrote their pids
 * out, and killed seven that were other tasks' (over host_exec, whose runs carry the task's directory
 * on that host, so the same task is recognised on every machine).
 * `walnut-stop-tree <pid>` is the safe way to stop a process and everything below it.
 *
 * What it is not: a wall. It stops accidents, not a program that sets out to get around it. Not
 * reached: a signal sent by compiled code or another language (perl, ruby, go), a script whose own
 * first line names sh or zsh run by its path from zsh, a script file that says `command kill`,
 * `env -i`, python -I / -E, and a host whose sh is not bash (dash).
 *
 * Bundled into the binary daemon, which writes the files at its start (session-env.ts beside).
 */

/** The most processes one kill may name or reach through a group. The most seen in 184,000 real host_exec runs: 5. */
export const KILL_MAX = 64
/** The most a stop-tree ends. */
export const TREE_MAX = 500
/** The most processes this task did not start that one kill with a reason may name. */
export const KILL_FOREIGN_MAX = 5
/** The exit code of a refusal, apart from kill's own 1. */
export const KILL_REFUSED_EXIT = 97
export const KILL_REFUSED = 'Walnut refused this kill: '
export const KILL_REASON_ENV = 'WALNUT_KILL_REASON'
/**
 * Set, with why, at the top of a tool that stops processes it did not start after its own check of
 * each (the deploy scripts replace the running server by its pid and start time). The rule on whose
 * a process is then rests on that check; -1 and a list over TREE_MAX are refused all the same. In a
 * script's own text only: a command line or a host_exec that sets it is refused (pattern-kill-guard-hook.ts).
 */
export const KILL_OWN_CHECK_ENV = 'WALNUT_KILL_OWN_CHECK'

/**
 * The id of the task a trial Walnut server was started from, on all that server starts (noteStartedByTask,
 * session-env.ts). Its sessions carry a task of its own or none, so once it is gone nothing else says whose
 * an engine or a worker it left behind is. Counts only on throwaway data (wk_data_of).
 */
export const STARTED_BY_TASK_ENV = 'WALNUT_STARTED_BY_TASK'

/** The guard itself, in KILL_GUARD_DIRNAME. */
export const KILL_GUARD_SCRIPT = 'guard.sh'
export const STOP_TREE = 'walnut-stop-tree'
/** The names in the launch shims' dir (session-env.ts writeLaunchShims keeps them). */
export const KILL_SHIM_COMMANDS = ['kill', 'pkill', 'killall', STOP_TREE] as const
/** Everything else, beside the page silencer in the host's state dir (pw-silence-core.ts): a NODE_OPTIONS file that a /tmp sweep took would stop every Node program. */
export const KILL_GUARD_DIRNAME = 'kill-guard'
const OWN = `/${KILL_GUARD_DIRNAME}/`

export interface KillGuardOptions {
  /** Prints `pid ppid pgid comm` per process (tests give a made-up table). */
  table?: string
  /** A shell command that prints which of the pids in "$@" have $wk_key in their environment. */
  envOf?: string
  /** A shell command that prints `pid <task id>` for those of the pids in "$@" whose environment names a task. */
  ownerOf?: string
  /** A shell command that prints `pid args` for the pids in "$@". */
  argsOf?: string
  /** A shell command that prints `pid NAME=value` for the names that say where its data is and whose it is (PLACE_NAMES), where they can be read. */
  placesOf?: string
  /** A shell command that prints which of the pids after it still run. */
  liveOf?: string
  /** What sends the signal; tests give an `echo`, so nothing is ever signalled. */
  send?: string
  /** A shell command that prints the first process above "$1" that is not this task's by its environment, where that can be read. */
  ceilOf?: string
  /** The quick look at /proc before the table; off in tests with a made-up table. */
  quick?: boolean
  /** Seconds a stop-tree waits before SIGKILL. */
  graceSeconds?: number
}

const shq = (s: string) => `'${s.split("'").join(`'\\''`)}'`

/** What tells a trial process from a real one (wk_data_of). */
const PLACE_NAMES = `HOME|OPEN_WALNUT_HOME|WALNUT_DAEMON_DIR|WALNUT_TASK_DIR|${STARTED_BY_TASK_ENV}`

/** An engine's CLI by command line: a session's is never an agent's to signal, even one of the same task, unless a trial Walnut of the task runs it. */
const ENGINE_NAMES = 'claude|codex|codex-app-server|gemini|kiro-cli[^ /]*|opencode|goose|antigravity|agy'
const ENGINE_ARGS = `(^|/)(${ENGINE_NAMES})( |$)|acp-worker`
/**
 * One headless run of an engine, as a tool starts it and stops it at its own time limit. This task's own
 * may be stopped; a session Walnut runs keeps its input open (--input-format, a server) and never is.
 * Only options stand before the word, so one inside a prompt or a config value does not count.
 */
const ENGINE_ONE_RUN = '(^|/)(claude|gemini) (-[^ ]+ ([^- ][^ ]* )?)*(-p|--print|--prompt)( |$)|(^|/)codex (-[^ ]+ ([^ ]*=[^ ]* )?)*exec( |$)'
const ENGINE_KEPT_OPEN = '--input-format|acp-worker|(^| )(app-server|mcp-server|acp|--acp|--experimental-acp)( |$)'
/** What a host's own server program is called in a process table. */
const PROGRAM = 'daemon'
/** A Walnut server by command line; with engines and the system's own, PROTECTED_ARGS: never signalled when this task did not start them, with or without a reason. */
const SERVER_ARGS = `(^|/)walnut[^ /]*( [^ ]*)? (web|${PROGRAM}|serve|--session-host)|(^|/)${PROGRAM} --|open-walnut[^ ]*/${PROGRAM}|open-walnut[^ ]*/dist-bin/|/Walnut[.]app/Contents/MacOS/`
const PROTECTED_ARGS = `${ENGINE_ARGS}|${SERVER_ARGS}|(^|/)(systemd|launchd|sshd|dockerd|containerd)( |$)`
/** The same by bare name, for a walk up from the caller. */
const STOP_NAMES = `^(${ENGINE_NAMES}|daemon|walnut.*|Walnut|systemd|launchd|sshd|init)$`

/**
 * Classifies the targets. Input: the process table. Output lines: `N <count>`, `ALL`,
 * `K <pid>` (never), `M <pid>` (this task's), `U <pid>` (not known by its place in the tree),
 * `A <pid> <pid above it>` (the U's ancestors up to an engine or a server: one this task started
 * makes what is below it this task's), `S <pid> <that engine or server>`, `G <pid> <near pid>` (the U's group and children, whose environment may name the task when its
 * own cannot be read), `T <pid>` for a tree's members. Every lookup of a pid asks `in` first: a
 * bare p[x] creates the key, which is how the incident's own awk came to list the whole machine.
 */
const CLASSIFY_AWK = String.raw`
function base(c) { sub(/^-/, "", c); sub(/.*\//, "", c); return c }
function mine(p,   q, i) {
  q = p
  for (i = 0; i < 300 && (q in pp); i++) {
    if (q in keep) return 0
    if (q == top) return 1
    if (cli != "" && pp[q] == cli) return 1
    q = pp[q]
  }
  return 0
}
$1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ {
  c = $0; sub(/^[ \t]*[0-9]+[ \t]+[0-9]+[ \t]+[0-9]+[ \t]+/, "", c)
  pp[$1] = $2; pg[$1] = $3; cm[$1] = base(c); rows++
}
END {
  if (rows < 2) { print "BLIND"; exit }
  # From the caller's parent: a caller named walnut or codex still owns what it started.
  top = me; p = (me != cli && (me in pp)) ? pp[me] : me
  for (i = 0; i < 300 && p > 1 && (p in pp) && p != cli && p != ceil && cm[p] !~ stop; i++) { top = p; p = pp[p] }
  for (i = 0; i < 300 && p > 1 && (p in pp); i++) { keep[p] = 1; p = pp[p] }
  p = cli
  for (i = 0; i < 300 && p > 1 && (p in pp); i++) { keep[p] = 1; p = pp[p] }
  keep[0] = 1; keep[1] = 1
  n = split(targets, t, " ")
  for (i = 1; i <= n; i++) {
    v = t[i]
    if (v == "-1") { print "ALL"; exit }
    if (v ~ /^-/ || v == "0") {
      g = v; sub(/^-/, "", g)
      if (v == "0") { if (!(me in pg)) continue; g = pg[me] }
      for (q in pg) if (pg[q] == g) want[q] = 1
    } else if (v in pp) want[v] = 1
  }
  if (tree) {
    for (more = 1; more;) { more = 0; for (q in pp) if (!(q in want) && (pp[q] in want)) { want[q] = 1; more = 1 } }
    delete want[self]
  }
  count = 0
  for (q in want) count++
  print "N", count
  if (count > max) exit
  for (q in want) {
    if (tree) print "T", q
    if (q in keep) print "K", q
    # Or in a group whose leader is: nothing joins a group from outside, so what was left behind in one
    # (its parent gone, its environment hidden) was started from there.
    else if (mine(q) || (pg[q] != q && (pg[q] in pp) && !(pg[q] in keep) && mine(pg[q]))) print "M", q
    else {
      print "U", q
      p = pp[q]; last = q
      for (i = 0; i < 300 && p > 1 && (p in pp) && !(p in keep) && cm[p] !~ stop; i++) { print "A", q, p; last = p; p = pp[p] }
      if (p <= 1) print "O", q, last
      else if ((p in pp) && !(p in keep)) print "S", q, p
      # And the leader of its group, which started it or was started with it.
      if (pg[q] != q && (pg[q] in pp) && !(pg[q] in keep)) print "A", q, pg[q]
      near = 0
      for (r in pp) if (near < 20 && r != q && (pp[r] == q || pg[r] == pg[q])) { print "G", q, r; near++ }
    }
  }
}`

const DEFAULTS: Required<KillGuardOptions> = {
  table: 'ps -A -o pid= -o ppid= -o pgid= -o comm=',
  envOf: 'wk_env_of',
  ownerOf: 'wk_owner_of',
  ceilOf: 'wk_ceil_of',
  argsOf: 'wk_args_of',
  placesOf: 'wk_places_of',
  liveOf: 'wk_live_of',
  send: 'wk_real_kill',
  quick: true,
  graceSeconds: 5,
}

/**
 * The guard itself, POSIX sh with the system's ps and awk. `$1` says who asks:
 *   check <caller pid> <kill's arguments...>   decide only (a shell function, node, python)
 *   kill | pkill | killall <arguments...>      decide, then run it (the PATH shims)
 *   walnut-stop-tree [-n] [-s SIG] <pid>...    list a tree, stop it, SIGKILL what stays
 * Exit KILL_REFUSED_EXIT: refused, nothing signalled.
 */
export function killGuardScript(options: KillGuardOptions = {}): string {
  const o = { ...DEFAULTS, ...options }
  return `#!/bin/sh
# Written by Walnut's host server (src/providers/kill-guard-core.ts): checks what a kill would reach
# right before it is sent, so a wrong list never stops another task's processes.
wk_mode=\${1-}; [ $# -gt 0 ] && shift
# Bytes, so [A-Z] never takes in a lowercase letter.
LC_ALL=C; export LC_ALL
PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"; export PATH
if [ -n "\${WALNUT_TASK_DIR-}" ]; then wk_key="WALNUT_TASK_DIR=$WALNUT_TASK_DIR"
elif [ -n "\${WALNUT_SESSION_ID-}" ]; then wk_key="WALNUT_SESSION_ID=$WALNUT_SESSION_ID"
elif [ -n "\${WALNUT_HOST_EXEC_JOB-}" ]; then wk_key="WALNUT_HOST_EXEC_JOB=$WALNUT_HOST_EXEC_JOB"
else wk_key=; fi
# A task has one id and more than one spelling of its folder: a symlinked path and its target, a container's
# mount, a tool that names it by id. All of them are this task.
wk_id=
case "\${WALNUT_TASK_DIR-}" in */open-walnut/tasks/*) wk_id=\${WALNUT_TASK_DIR%/}; wk_id=\${wk_id##*/} ;; esac
case "$wk_id" in *[!A-Za-z0-9_-]*) wk_id= ;; esac
export wk_key wk_id
# macOS hides the environment of its own programs (bash, sleep): there what runs in the same group,
# or right below one, speaks for it.
if [ -r /proc/self/environ ]; then wk_near=; else wk_near=1; fi
export wk_near
wk_cli=\${CLAUDE_PID-}; case "$wk_cli" in *[!0-9]*) wk_cli= ;; esac
wk_real_kill() { if [ -x /bin/kill ]; then /bin/kill "$@"; else /usr/bin/kill "$@"; fi; }
# The folder names the task; the id alone counts only where no folder does, for a server passes an
# id it inherited on to what it starts for others.
wk_env_of() {
  [ -n "$wk_key" ] && [ $# -gt 0 ] || return 0
  if [ -r /proc/self/environ ]; then
    # In portions: one grep reads them all (its -z: the variables end in a NUL).
    wk_re=$(printf %s "$wk_key" | sed 's/[][\\.*^$+?(){}|]/\\\\&/g')
    [ -z "$wk_id" ] || wk_re="$wk_re|WALNUT_TASK_DIR=.*/open-walnut/tasks/$wk_id/?"
    wk_hit=$(cd /proc && for wk_p; do printf '%s\\n' "$wk_p/environ"; done | xargs grep -lzxE -e "$wk_re" 2>/dev/null | sed 's|/.*||')
    [ -z "$wk_hit" ] || printf '%s\\n' "$wk_hit"
    [ -n "$wk_id" ] || return 0
    [ -n "$wk_hit" ] && [ "$(printf '%s\\n' "$wk_hit" | wc -l)" -ge $# ] && return 0
    (cd /proc && for wk_p; do printf '%s\\n' "$wk_p/environ"; done | xargs grep -lzxF -e "WALNUT_TASK_ID=$wk_id" 2>/dev/null | xargs grep -LzxE -e 'WALNUT_TASK_DIR=.*/open-walnut/tasks/.*' /dev/null 2>/dev/null | sed -n 's|/environ$||p')
  else
    ps -Eww -o pid= -o command= -p "$(IFS=,; echo "$*")" 2>/dev/null | awk '{ s = $0 " "; id = ENVIRON["wk_id"]; own = 0 }
      index(s, " " ENVIRON["wk_key"] " ") { own = 1 }
      !own && id != "" {
        if (match(s, / WALNUT_TASK_DIR=[^ ]*\\/open-walnut\\/tasks\\/[^ ]*/)) { v = substr(s, RSTART, RLENGTH); sub(/\\/$/, "", v); sub(/.*\\/open-walnut\\/tasks\\//, "", v); own = v == id }
        else own = index(s, " WALNUT_TASK_ID=" id " ")
      }
      own { print $1 }'
  fi
}
# One variable a line: a line break inside a value never starts one.
wk_env_lines() { tr '\\0\\n' '\\n ' 2>/dev/null < "/proc/$1/environ"; }
# Whose each is, by the same order: the folder of a task, then the id, then any other folder.
wk_owner_of() {
  [ $# -gt 0 ] || return 0
  if [ -r /proc/self/environ ]; then
    for wk_p; do wk_env_lines "$wk_p" | awk -v p="$wk_p" '/^WALNUT_TASK_DIR=./ { d = $0 } /^WALNUT_TASK_ID=./ { i = $0 }
      END { v = i == "" || d ~ /\\/open-walnut\\/tasks\\// ? d : i; sub(/\\/$/, "", v); sub(/.*[\\/=]/, "", v); if (v != "") print p, v }'; done 2>/dev/null
  else
    ps -Eww -o pid= -o command= -p "$(IFS=,; echo "$*")" 2>/dev/null | awk '{ d = ""; i = "" }
      match($0, / WALNUT_TASK_DIR=[^ ]+/) { d = substr($0, RSTART, RLENGTH) } match($0, / WALNUT_TASK_ID=[^ ]+/) { i = substr($0, RSTART, RLENGTH) }
      { v = i == "" || d ~ /\\/open-walnut\\/tasks\\// ? d : i; sub(/\\/$/, "", v); sub(/.*[\\/=]/, "", v); if (v != "") print $1, v }'
  fi
}
# Of these, what runs a script or a program in this task's folder or its isolated workspace (its name ends
# with the task's id); inline code that names one does not.
wk_script_of() {
  [ -n "$wk_id" ] && [ $# -gt 0 ] || return 0
  ${o.argsOf} "$@" | awk 'function own(f) { return f ~ /^\\// && (index(f, d) || f ~ w) }
    BEGIN { d = "/open-walnut/tasks/" ENVIRON["wk_id"] "/"; w = "/[.]open-walnut-worktrees/[^/]+/([^/]*-)?" ENVIRON["wk_id"] "/" }
    { b = $2; sub(/^-/, "", b); sub(/.*\\//, "", b) }
    own($2) || b ~ /^((ba|z|da|k)?sh|node|bun|python[0-9.]*|perl|ruby)$/ && own($3) { print $1 }'
}
# Of these, the Walnut servers by command line.
wk_server_of() {
  [ $# -gt 0 ] || return 0
  ${o.argsOf} "$@" | awk -v re=${shq(SERVER_ARGS)} '{ p = $1; sub(/^ *[0-9]+ +/, "") } $0 ~ re { print p }'
}
wk_places_of() {
  [ $# -gt 0 ] || return 0
  if [ -r /proc/self/environ ]; then
    for wk_p; do wk_env_lines "$wk_p" | awk -v p="$wk_p" '/^(${PLACE_NAMES})=/ { print p, $0 }'; done 2>/dev/null
  else
    ps -Eww -o pid= -o command= -p "$(IFS=,; echo "$*")" 2>/dev/null | awk '{ for (i = 2; i <= NF; i++) if ($i ~ /^(${PLACE_NAMES})=/) print $1, $i }'
  fi
}
# On what data each of these runs, where its environment can be read: \`trial\` made to be thrown away (its
# HOME is a throwaway folder, below the temp folder or this task's, or both of its data folders are, and
# none it names is anywhere else), \`ours\` the same, started by a trial server of this task; \`managed\` only
# its process manager's folder is one, which settles it for a session (the host's own server keeps its
# sessions in its own) and never for a server, whose data is then the person's, \`kept\` the same, started by
# a trial server of this task; \`other\` it names another task, keeps its data in one's folder, or was started
# by a trial server of one; \`real\` anything else, the host's own server first: its HOME is the person's, and
# what names one of them twice. /tmp/open-walnut is that server's folder too, so it is no throwaway.
# A trial server makes up tasks for its sessions, whose folders are on its own throwaway data: those name nobody.
wk_data_of() {
  { ${o.ownerOf} "$@" | awk '{ print $1, "OWNER=" $2 }'; ${o.placesOf} "$@"; } | awk '
    function away(v) {
      gsub(/\\/+/, "/", v)
      if (v ~ /\\/[.][.]?(\\/|$)/) return 0
      if (match(v, /\\/open-walnut\\/tasks\\/[^\\/]+\\/./)) { v = substr(v, RSTART + 19, RLENGTH - 21); return v == ENVIRON["wk_id"] ? 1 : -1 }
      if (!sub(/^(\\/private)?(\\/var)?\\/tmp\\//, "", v) && !sub(/^(\\/private)?\\/var\\/folders\\/[^\\/]+\\/[^\\/]+\\/[^\\/]+\\//, "", v)) return 0
      return v != "" && v !~ /^open-walnut(\\/|$)/
    }
    { n = $2; sub(/=.*/, "", n); v = $0; sub(/^[^=]*=/, "", v); if (v != "") { seen[$1] = 1; if ((($1, n) in val) && val[$1, n] != v) twice[$1] = 1; val[$1, n] = v } }
    END {
      for (p in seen) {
        named = ((p, "OWNER") in val) && val[p, "OWNER"] != ENVIRON["wk_id"]
        if (named && away(val[p, "WALNUT_TASK_DIR"]) == 1) { made = val[p, "WALNUT_TASK_DIR"]; sub(/\\/+$/, "", made); sub(/.*\\//, "", made); if (made == val[p, "OWNER"]) named = 0 }
        home = (p, "HOME") in val; data = (p, "OPEN_WALNUT_HOME") in val; run = (p, "WALNUT_DAEMON_DIR") in val
        if (!home && !data && !run) { if (named) print p, "other"; continue }
        h = home ? away(val[p, "HOME"]) : 0; o = data ? away(val[p, "OPEN_WALNUT_HOME"]) : 0; r = run ? away(val[p, "WALNUT_DAEMON_DIR"]) : 0
        if (h < 0 || o < 0 || r < 0) is = "other"
        else if (p in twice || data && !o || run && !r) is = "real"
        else is = h || data && run ? "trial" : run ? "managed" : "real"
        if (named) is = "other"
        else if (is != "real" && ((p, "${STARTED_BY_TASK_ENV}") in val)) is = val[p, "${STARTED_BY_TASK_ENV}"] != ENVIRON["wk_id"] ? "other" : is == "trial" ? "ours" : is == "managed" ? "kept" : is
        print p, is
      }
    }'
}
wk_ceil_of() {
  [ -r /proc/self/environ ] || return 0
  wk_p=$1
  while wk_p=$(sed -n 's/^PPid:[^0-9]*//p' "/proc/$wk_p/status" 2>/dev/null); [ "\${wk_p:-0}" -gt 1 ]; do
    [ -n "$(wk_env_of "$wk_p")" ] || { echo "$wk_p"; return; }
  done
}
wk_args_of() { [ $# -gt 0 ] || return 0; ps -ww -o pid= -o args= -p "$(IFS=,; echo "$*")" 2>/dev/null; }
wk_live_of() { ps -o pid= -p "$(IFS=,; echo "$*")" 2>/dev/null; }
wk_log() {
  # Verdict, counts and, of a refusal, the programs' names and their tasks, to tell a wrong refusal
  # from a right one: never a command's text.
  wk_f=\${0%/*}/log
  case "$0" in */${KILL_GUARD_DIRNAME}/*) ;; *) return 0 ;; esac
  [ "$(wc -c < "$wk_f" 2>/dev/null || echo 0)" -gt 1000000 ] && mv -f "$wk_f" "$wk_f.1"
  printf '%s %s %s %s %s%s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$wk_mode" "$1" "\${2:-0}" "\${wk_key##*/}" "\${3:+ $3}" >> "$wk_f"
} 2>/dev/null
wk_how="To stop something this task started, with everything below it: ${STOP_TREE} <its pid> (-n only lists it)."
wk_refuse() {
  wk_log "refused:$1" "$2" "\${4-}"
  # An agent that hides kill's errors (2>/dev/null) still has to read why nothing happened.
  if [ /dev/stderr -ef /dev/null ]; then printf '%s\\n' "${KILL_REFUSED}$3 Nothing was signalled. $wk_how"
  else printf '%s\\n' "${KILL_REFUSED}$3 Nothing was signalled. $wk_how" >&2; fi
  exit ${KILL_REFUSED_EXIT}
}
# Of the "pid args" lines on stdin, the pids no agent signals. A function of its own: macOS's bash 3.2
# cannot read a case inside $( ).
wk_never_of() {
  while read -r wk_p wk_a; do
    case "$wk_foreign " in *" $wk_p "*) wk_re=${shq(PROTECTED_ARGS)} ;; *)
      wk_re=${shq(ENGINE_ARGS)}
      if printf '%s\\n' "$wk_a" | grep -Eq -e ${shq(ENGINE_ONE_RUN)} && ! printf '%s\\n' "$wk_a" | grep -Eq -e ${shq(ENGINE_KEPT_OPEN)}; then continue; fi ;;
    esac
    printf '%s\\n' "$wk_a" | grep -Eq -e "$wk_re" && printf '%s ' "$wk_p"
  done
}
# Decides for the targets in $1 (space-separated pids, -groups, 0), asked for by pid $2.
wk_decide() {
  wk_targets=$1 wk_me=$2 wk_tree=\${3-} wk_max=\${4:-${KILL_MAX}}
  [ -n "$wk_key" ] || return 0
  set -f; set -- $wk_targets; set +f
  [ $# -gt 0 ] || return 0
  wk_targets="$*"
  for wk_t; do [ "$wk_t" = -1 ] && wk_refuse all 0 "-1 means every process of this user on the machine."; done
  if [ "\${#${KILL_OWN_CHECK_ENV}}" -ge 10 ]; then wk_own=1 wk_max=${TREE_MAX}; else wk_own=; fi
  [ $# -le "$wk_max" ] || wk_refuse many $# "it names $# processes at once (the most is $wk_max), and a computed list that long is almost always a wrong one: on 2026-12-22 one such list was the whole machine."
${o.quick ? `  if [ -z "$wk_tree" ] && [ -r /proc/self/environ ] && [ $# -le 4 ]; then
    wk_ok=1
    for wk_t; do
      case "$wk_t" in 0|-*) wk_ok=; break ;; esac
      [ "$wk_t" != "$wk_cli" ] && [ -d "/proc/$wk_t" ] && [ -n "$(wk_env_of "$wk_t")" ] || { wk_ok=; break; }
      wk_args_of "$wk_t" | sed 's/^ *[0-9]* *//' | grep -Eq -e ${shq(PROTECTED_ARGS)} && { wk_ok=; break; }
    done
    if [ -n "$wk_ok" ]; then wk_log ok $#; return 0; fi
  fi
` : ''}  wk_out=$(${o.table} 2>/dev/null | awk -v me="$wk_me" -v self="$$" -v cli="$wk_cli" -v ceil="$(${o.ceilOf} "$wk_me")" -v targets="$wk_targets" -v tree="$wk_tree" -v max="$wk_max" -v stop=${shq(STOP_NAMES)} ${shq(CLASSIFY_AWK)})
  case "$wk_out" in
    ''|BLIND*)
      # No process table: one plain pid is still what its caller named; a group or a list is not checked, so not sent.
      case "$wk_tree$#:$1" in 1:-*|1:0) ;; 1:*) return 0 ;; esac
      wk_refuse blind $# "the process list of this machine could not be read, so a list or a group cannot be checked." ;;
    ALL*) wk_refuse all 0 "-1 means every process of this user on the machine." ;;
  esac
  wk_n=$(printf '%s\\n' "$wk_out" | awk '$1 == "N" { print $2 }')
  [ "$wk_n" -le "$wk_max" ] || wk_refuse many "$wk_n" "it would reach $wk_n processes at once (the most is $wk_max)."
  if [ -n "$wk_own" ] && [ -z "$wk_tree" ]; then wk_log own-check "$wk_n"; return 0; fi
  wk_list=$(printf '%s\\n' "$wk_out" | awk '$1 == "T" { printf "%s ", $2 }')
  wk_never=$(printf '%s\\n' "$wk_out" | awk '$1 == "K" { printf "%s ", $2 }')
  [ -z "$wk_never" ] || wk_refuse own-cli "$wk_n" "it would stop this session's own engine or a process above it (pid \${wk_never% })."
  wk_u=$(printf '%s\\n' "$wk_out" | awk '$1 == "U" { print $2 }')
  if [ -n "$wk_u" ]; then
    # Theirs, and those above them, asked at once; on macOS those beside them too.
    wk_env=$(${o.envOf} $(printf '%s\\n' "$wk_out" | awk '$1 == "U" && !s[$2]++ { print $2 } ($1 == "A" || $1 == "G" && ENVIRON["wk_near"]) && !s[$3]++ { print $3 }'))
    export wk_env
    wk_mine=" $(printf '%s\\n' "$wk_out" | awk 'BEGIN { n = split(ENVIRON["wk_env"], l, /[ \\n]+/); for (i = 1; i <= n; i++) h[l[i]] = 1 } $1 == "U" && ($2 in h) { print $2 } ($1 == "A" || $1 == "G" && ENVIRON["wk_near"]) && ($3 in h) { print $2 }' | tr '\\n' ' ')"
    wk_split() { wk_foreign=; for wk_p in $wk_u; do case "$wk_mine" in *" $wk_p "*) ;; *) wk_foreign="$wk_foreign $wk_p" ;; esac; done; }
    wk_split
    if [ -n "$wk_foreign" ] && [ -n "$wk_id" ]; then
      # A trial server of this task, started with an environment that names nobody: it runs code of this
      # task's folder on trial data; or what such a server started, which says so (\`ours\`, \`kept\`). It is this
      # task's, with what is below it. Whatever names another task wins: on itself, above it, or the leader of its group. Nor is it for a process below that
      # runs on real data, or has such a one between, or is a server on data nobody can read.
      wk_around=$(printf '%s\\n' "$wk_out" | awk '$1 == "U" { print $2 } $1 == "A" || $1 == "S" { print $3 }' | sort -u)
      wk_code=$(wk_script_of $wk_around) wk_data=$(wk_data_of $wk_around)
      if [ -n "$wk_code" ] || printf '%s\\n' "$wk_data" | grep -Eq ' (ours|kept)$'; then
        wk_srv=$(wk_server_of $wk_foreign)
        export wk_code wk_data wk_srv
        wk_mine="$wk_mine$(printf '%s\\n' "$wk_out" | awk 'BEGIN { n = split(ENVIRON["wk_data"], l, /[ \\n]+/); for (i = 1; i < n; i += 2) d[l[i]] = l[i + 1]
            n = split(ENVIRON["wk_srv"], l, /[ \\n]+/); for (i = 1; i <= n; i++) if (!(l[i] in d) || d[l[i]] == "managed" || d[l[i]] == "kept") d[l[i]] = "real"
            for (p in d) if (d[p] == "ours" || d[p] == "kept") t[p] = 1
            n = split(ENVIRON["wk_code"], l, /[ \\n]+/); for (i = 1; i <= n; i++) if (d[l[i]] == "trial") t[l[i]] = 1 }
          $1 == "U" { if ($2 in t) y[$2] = 1; if (d[$2] == "other" || d[$2] == "real") no[$2] = 1 }
          # Nearest first, the leader of the group last.
          $1 == "A" || $1 == "S" { if (d[$3] == "other") no[$2] = 1; if (!($2 in y)) { if ($3 in t) y[$2] = 1; else if (d[$3] == "real") no[$2] = 1 } }
          # Below an engine the look up ends: with that engine in the same tree, what holds for it holds.
          $1 == "S" { up[$2] = $3 }
          END { for (more = 1; more;) { more = 0; for (q in up) if (!(q in y) && (up[q] in y) && !(up[q] in no)) { y[q] = 1; more = 1 } }
            for (q in y) if (!(q in no)) printf "%s ", q }') "
        wk_split
      fi
    fi
    if [ -n "$wk_foreign" ] && [ -n "$wk_near" ] && [ -n "$wk_id" ]; then
      # An orphaned bash of macOS hides whose it is: a script in this task's folder says so for itself
      # and what is below it, when it is the orphan (init's own child, never below a terminal or another
      # script), unless anything beside, above or below names another task.
      wk_script=$(wk_script_of $(printf '%s\\n' "$wk_out" | awk '$1 == "O" { print $3 }' | sort -u))
      if [ -n "$wk_script" ]; then
        wk_other=$(${o.ownerOf} $(printf '%s\\n' "$wk_out" | awk '$1 == "O" { print $2 } $1 == "A" || $1 == "G" { print $3 }' | sort -u) | awk '$2 != ENVIRON["wk_id"] { print $1 }')
        # Nor a server there, unless its code is of this folder or its data is trial; never on another task's data.
        wk_srv=$(wk_server_of $wk_foreign)
        if [ -n "$wk_srv" ]; then
          wk_code=$(wk_script_of $wk_srv) wk_data=$(wk_data_of $wk_srv); export wk_code wk_data wk_srv
          wk_other="$wk_other $(awk 'BEGIN { n = split(ENVIRON["wk_code"], l, /[ \\n]+/); for (i = 1; i <= n; i++) ok[l[i]] = 1
            n = split(ENVIRON["wk_data"], l, /[ \\n]+/); for (i = 1; i < n; i += 2) { if (l[i + 1] == "trial" || l[i + 1] == "ours") ok[l[i]] = 1; if (l[i + 1] == "other") delete ok[l[i]] }
            n = split(ENVIRON["wk_srv"], l, /[ \\n]+/); for (i = 1; i <= n; i++) if (l[i] != "" && !(l[i] in ok)) print l[i] }')"
        fi
        export wk_script wk_other
        wk_mine="$wk_mine$(printf '%s\\n' "$wk_out" | awk 'BEGIN { n = split(ENVIRON["wk_script"], l, /[ \\n]+/); for (i = 1; i <= n; i++) s[l[i]] = 1; n = split(ENVIRON["wk_other"], l, /[ \\n]+/); for (i = 1; i <= n; i++) x[l[i]] = 1 }
          $1 == "O" { if ($3 in s) y[$2] = 1; if ($2 in x) no[$2] = 1 }
          ($1 == "A" || $1 == "G") && ($3 in x) { no[$2] = 1 }
          END { for (q in y) if (!(q in no)) printf "%s ", q }') "
        wk_split
      fi
    fi
    # A group is signalled whole, with what joined it since the table was read: there, one that ended
    # counts as gone only beside a member known as this task's, and only for one group on its own.
    wk_sure=1
    case " $wk_targets " in *" -"*|*" 0 "*)
      wk_sure=
      case "\${wk_targets# }" in *" "*) ;; *) if printf '%s\\n' "$wk_out" | grep -q '^M ' || [ -n "$(printf %s "$wk_mine" | tr -dc 0-9)" ]; then wk_sure=1; fi ;; esac ;;
    esac
    if [ -n "$wk_foreign" ] && [ -n "$wk_sure" ]; then
      # One that ended since the table was read (a loop's short sleep) is not there to refuse. This
      # script's own pid in the answer shows that it could be read at all.
      wk_live=" $(${o.liveOf} $wk_foreign $$ | tr -s ' \\n' '  ') "
      case "$wk_live" in *" $$ "*)
        wk_gone=" "
        for wk_p in $wk_foreign; do case "$wk_live" in *" $wk_p "*) ;; *) wk_gone="$wk_gone$wk_p " ;; esac; done
        wk_mine="$wk_mine$wk_gone"; wk_split
        wk_left=
        for wk_p in $wk_list; do case "$wk_gone" in *" $wk_p "*) ;; *) wk_left="$wk_left$wk_p " ;; esac; done
        wk_list=$wk_left ;;
      esac
    fi
    wk_args=$(${o.argsOf} $wk_u)
    wk_bad=$(printf '%s\\n' "$wk_args" | wk_never_of)
    if [ -n "$wk_bad" ]; then
      # An engine of this task's own that a trial Walnut runs, or that runs on trial data, is no session of
      # the person's Walnut: those are kept by the host's own server, in its own folder.
      wk_trial=" $(wk_data_of $wk_bad | awk '$2 ~ /^(trial|ours|managed|kept)$/ { print $1 }' | tr '\\n' ' ')"
      wk_left=$wk_bad wk_bad=
      for wk_p in $wk_left; do
        case "$wk_foreign " in *" $wk_p "*) ;; *) case "$wk_trial" in *" $wk_p "*) continue ;; esac ;; esac
        wk_bad="$wk_bad$wk_p "
      done
    fi
    [ -z "$wk_bad" ] || wk_refuse protected "$wk_n" "pid \${wk_bad% } is a Walnut server or an engine's session, which only Walnut stops."
    if [ -n "$wk_foreign" ]; then
      wk_c=0; for wk_p in $wk_foreign; do wk_c=$((wk_c + 1)); done
      wk_first=$(printf '%s\\n' "$wk_args" | awk -v l="$wk_foreign " 'index(l, " " $1 " ") && n++ < 3 { print substr($0, 1, 100) }' | sed 's/^ *//' | tr '\\n' ';')
      # Whose they are: a reason counts for another task's process only when it names that task.
      wk_tasks=$(${o.ownerOf} $wk_foreign | awk '!s[$2]++ { printf "%s ", $2 }')
      wk_named=1
      for wk_t in $wk_tasks; do case "\${${KILL_REASON_ENV}-}" in *"$wk_t"*) ;; *) wk_named= ;; esac; done
      if [ -n "$wk_named" ] && [ "\${#${KILL_REASON_ENV}}" -ge 10 ] && [ $wk_c -le ${KILL_FOREIGN_MAX} ]; then wk_log "reason" $wk_c
      else
        [ -z "$wk_tasks" ] || wk_first="\${wk_first%;}; started by task \${wk_tasks% }"
        wk_what=$(printf '%s\\n' "$wk_args" | awk -v l="$wk_foreign " 'index(l, " " $1 " ") && n++ < 3 { sub(/.*\\//, "", $2); printf "%s,", $2 }')
        if [ -n "$wk_tasks" ]; then wk_say="were not started by this task (\${wk_first%;}): finding a process by its name does not make it yours. Only when the user asked for exactly this, name why on the line, with the id of the task that started it: ${KILL_REASON_ENV}='<why, 10+ characters>'"
        else wk_say="show nothing that says this task started them (\${wk_first%;}). Only when you know it did (you have the pid from the command that started it), or the user asked for exactly this, say how you know on the line: ${KILL_REASON_ENV}='<how you know, 10+ characters>'"; fi
        wk_refuse foreign $wk_c "$wk_c of its $wk_n processes $wk_say kill <pid> (at most ${KILL_FOREIGN_MAX})." "of=$(printf %s "\${wk_tasks:-none}" | sed 's/ $//' | tr ' ' ,) ran=\${wk_what%,}"
      fi
    fi
  fi
  wk_log ok "$wk_n"
  return 0
}
# kill's own arguments: wk_pids gets the targets, wk_sig the signal; a listing or signal 0 passes.
wk_parse() {
  wk_pids= wk_sig=TERM wk_pass= wk_name=
  case "\${1-}" in
    -l*|-L|-V|--list*|--table|--version|--help|-h) wk_pass=1; return ;;
    --signal=*) wk_sig=\${1#*=}; shift ;;
    -s|-n|--signal) wk_sig=\${2-}; [ $# -ge 2 ] && shift 2 ;;
    --) ;;
    -s*) case "$1" in -stop|-STOP) wk_sig=STOP ;; *) wk_sig=\${1#-s} ;; esac; shift ;;
    # A lone "-1" is a target when nothing follows it.
    -*) if [ $# -gt 1 ]; then wk_sig=\${1#-}; shift; fi ;;
  esac
  # A second signal option (-0 -s KILL): bash takes the later one, so it is not a look.
  case "\${1-}" in -[sn]*|--signal*) wk_refuse option 0 "it names two signals." ;; esac
  [ "\${1-}" = -- ] && shift
  [ "$wk_sig" = 0 ] || [ "$wk_sig" = EXIT ] && { wk_pass=1; return; }
  set -f; wk_ifs=$IFS; IFS=' 	
'
  for wk_a in $*; do
    case "$wk_a" in
      %*) ;; # a job of the caller's own shell
      0|[1-9]*|-[1-9]*) case "\${wk_a#-}" in *[!0-9]*) wk_name=$wk_a ;; *) wk_pids="$wk_pids $wk_a" ;; esac ;;
      *) wk_name=$wk_a ;;
    esac
  done
  IFS=$wk_ifs; set +f
  # A word the check cannot read is never sent on for kill to read its own way (a name, 0123, -).
  [ -z "$wk_name" ] || [ -z "$wk_key" ] || wk_refuse name 0 "\"$wk_name\" is not a pid it can check: name each process by its plain number."
}
case "$wk_mode" in
  check)
    wk_from=$1; shift
    wk_parse "$@"; [ -z "$wk_pass" ] || exit 0
    wk_decide "$wk_pids" "$wk_from"; exit 0 ;;
  kill)
    wk_parse "$@"
    if [ -n "$wk_pass" ]; then ${o.send} "$@"; exit $?; fi
    wk_decide "$wk_pids" "$PPID"
    # What was checked is what is sent.
    [ -n "$wk_pids" ] || { echo 'kill: no pid given' >&2; exit 2; }
    ${o.send} "-$wk_sig" -- $wk_pids ;;
  pkill|killall)
    wk_sig=TERM
    if [ "$wk_mode" = pkill ]; then
      case "\${1-}" in --signal) wk_sig=\${2-}; [ $# -ge 2 ] || exit 2; shift 2 ;; --signal=*) wk_sig=\${1#*=}; shift ;; -[0-9]*|-[A-Z][A-Z]*) wk_sig=\${1#-}; shift ;; esac
      wk_found=$(pgrep "$@")
    else
      while :; do case "\${1-}" in -s|--signal) wk_sig=\${2-}; [ $# -ge 2 ] || exit 2; shift 2 ;; -q|-v|-w|--quiet|--wait) shift ;; -[0-9]*|-[A-Z][A-Z]*) wk_sig=\${1#-}; shift ;; -*) wk_refuse option 0 "killall $1 is not one Walnut can check." ;; *) break ;; esac; done
      wk_found=$(for wk_a; do pgrep -x -- "$wk_a"; done)
    fi
    wk_pids=
    [ -z "$(printf %s "$wk_found" | tr -d '0-9 \\n')" ] || wk_refuse option 0 "$wk_mode $* prints more than pids, so what it would stop cannot be checked."
    for wk_p in $wk_found; do [ "$wk_p" = "$$" ] || { [ -d /proc/self ] && [ ! -d "/proc/$wk_p" ]; } || wk_pids="$wk_pids $wk_p"; done
    [ -n "$wk_pids" ] || exit 1
    [ "$wk_sig" = 0 ] || wk_decide "$wk_pids" "$PPID"
    ${o.send} "-$wk_sig" -- $wk_pids ;;
  ${STOP_TREE})
    wk_dry= wk_sig=TERM
    while :; do case "\${1-}" in -n) wk_dry=1; shift ;; -s) wk_sig=\${2-}; wk_sig=\${wk_sig#SIG}; case "$wk_sig" in ''|0) echo '${STOP_TREE}: -s needs a signal' >&2; exit 2 ;; esac; shift 2 ;; --) shift; break ;; *) break ;; esac; done
    [ $# -gt 0 ] || { echo 'usage: ${STOP_TREE} [-n] [-s SIGNAL] <pid>...  stops each process this task started and everything below it; -n only lists' >&2; exit 2; }
    [ -n "$wk_key" ] || { echo '${STOP_TREE}: not in a Walnut session' >&2; exit 2; }
    for wk_a; do case "$wk_a" in ''|0|1|*[!0-9]*) echo "${STOP_TREE}: not a pid: $wk_a" >&2; exit 2 ;; esac; done
    wk_decide "$*" "$PPID" 1 ${TREE_MAX}
    wk_list=\${wk_list% }
    [ -n "$wk_list" ] || { echo '${STOP_TREE}: already gone'; exit 0; }
    case " $wk_list " in *" $PPID "*) wk_refuse self "$wk_n" "the tree holds the shell that asked." ;; esac
    ${o.argsOf} $wk_list | cut -c1-160
    [ -z "$wk_dry" ] || exit 0
    wk_names() { ${o.table} 2>/dev/null | awk -v l=" $wk_list " '$1 ~ /^[0-9]+$/ && index(l, " " $1 " ") { p = $1; sub(/^[ \\t]*[0-9]+[ \\t]+[0-9]+[ \\t]+[0-9]+[ \\t]+/, ""); print p, $0 }'; }
    wk_before=$(wk_names)
    ${o.send} "-$wk_sig" -- $wk_list 2>/dev/null
    wk_i=0
    while [ $wk_i -lt ${o.graceSeconds * 5} ]; do
      [ -n "$(wk_names)" ] || { echo "stopped"; exit 0; }
      sleep 0.2; wk_i=$((wk_i + 1))
    done
    # Still there under the same name: the same process, not a new one with its pid.
    wk_left=$(wk_names | while read -r wk_p wk_c; do printf '%s\\n' "$wk_before" | grep -qxF -e "$wk_p $wk_c" && printf '%s ' "$wk_p"; done)
    [ -z "$wk_left" ] || { ${o.send} -KILL -- $wk_left 2>/dev/null; echo "stopped (SIGKILL for \${wk_left% })"; } ;;
  *) echo 'walnut-kill-guard: check | kill | pkill | killall | ${STOP_TREE}' >&2; exit 2 ;;
esac
`
}

/** A PATH shim: the guard, told which command it is. */
export function killShimScript(command: string, guardDir: string): string {
  return `#!/bin/sh\n# Written by Walnut's host server (src/providers/kill-guard-core.ts).\nexec /bin/sh ${shq(`${guardDir}/${KILL_GUARD_SCRIPT}`)} ${command} "$@"\n`
}

/**
 * What every bash and zsh under a session reads at its start: `kill` as a function, since the
 * shell's own kill is a builtin no PATH reaches. `kill -0` and `kill -l` never leave the shell (nine
 * of ten real kills are `kill -0`). A missing guard (its dir swept) refuses only a list or a group.
 * `sh` run by name goes through a bash that exports the function, which bash running as sh takes in
 * (macOS, Amazon Linux); /bin/sh by its path, since a person's PATH may hold a `sh` that is zsh.
 * `zsh` run by name gets its own start file. A profile that put /usr/bin back in front of `shimDir`
 * (then `xargs kill` runs the system's) gets it moved just ahead of that, behind whatever stands before;
 * a PATH that no longer names it at all is left as it is.
 */
export function killGuardShellFile(guardDir: string, options: { send?: string; shimDir?: string } = {}): string {
  const guard = shq(`${guardDir}/${KILL_GUARD_SCRIPT}`)
  const own = shq(`${guardDir}/shell.sh`)
  const send = options.send ?? 'builtin kill'
  const path = !options.shimDir ? '' : `__walnut_s=${shq(options.shimDir)}; __walnut_p=":\${PATH-}:"
case "$__walnut_p" in *":$__walnut_s:"*)
  __walnut_a="\${__walnut_p%%":$__walnut_s:"*}:"
  __walnut_u="\${__walnut_a%%:/usr/bin:*}"; __walnut_b="\${__walnut_a%%:/bin:*}"
  if [ "\${#__walnut_b}" -lt "\${#__walnut_u}" ]; then __walnut_u=$__walnut_b; fi
  if [ "$__walnut_u" != "$__walnut_a" ]; then
    __walnut_p="$__walnut_u:$__walnut_s\${__walnut_p#"$__walnut_u"}"; __walnut_p=\${__walnut_p#:}; export PATH="\${__walnut_p%:}"
  fi ;;
esac
unset __walnut_s __walnut_p __walnut_a __walnut_u __walnut_b
`
  return `# Written by Walnut's host server (src/providers/kill-guard-core.ts): kill checks its targets first.
unalias kill sh zsh 2>/dev/null || : # above the block: an alias is read into a function's name as it is parsed
if [ -n "\${BASH_VERSION-}\${ZSH_VERSION-}" ]; then
kill() {
  case "\${1-}" in -0|-l|-L) case "\${2-}" in -[sn]*) ;; *) ${send} "$@"; return ;; esac ;; esac
  __walnut_rc=0; /bin/sh ${guard} check "$$" "$@" </dev/null || __walnut_rc=$?
  case $__walnut_rc in
    0) ;;
    ${KILL_REFUSED_EXIT}) return ${KILL_REFUSED_EXIT} ;;
    # No check to be had (its files are gone, it broke): one plain pid still goes, a list or a group does not.
    *) if [ $# -gt 2 ] || { [ $# = 2 ] && case "$1" in -*) false ;; esac; } || case "\${2-$1}" in 0*|*[!0-9]*|'') ;; *) false ;; esac; then
        echo '${KILL_REFUSED}its check could not run on this machine (it is written again when the Walnut server here restarts), so only one pid at a time goes.' >&2; return ${KILL_REFUSED_EXIT}
      fi ;;
  esac
  ${send} "$@"
}
sh() {
  if [ -r ${own} ] && command -v bash >/dev/null 2>&1; then command bash -c '. "$1"; shift; exec /bin/sh "$@"' sh ${own} "$@"; else command sh "$@"; fi
}
zsh() { case "\${ZDOTDIR-}" in *${OWN}*) ZDOTDIR=${shq(`${guardDir}/zsh`)} command zsh "$@" ;; *) WALNUT_USER_ZDOTDIR=\${ZDOTDIR-} ZDOTDIR=${shq(`${guardDir}/zsh`)} command zsh "$@" ;; esac; }
if [ -n "\${BASH_VERSION-}" ]; then
  export -f kill
  if [ -z "\${__walnut_user_env-}" ] && [ -n "\${WALNUT_USER_BASH_ENV-}" ] && [ "$WALNUT_USER_BASH_ENV" != ${own} ] && [ -r "$WALNUT_USER_BASH_ENV" ]; then __walnut_user_env=1; . "$WALNUT_USER_BASH_ENV"; fi
fi
export BASH_ENV=${own}
${path}fi
:
`
}

/** Claude Code runs this before each Bash command (its CLAUDE_ENV_FILE): the shell file, then the person's own. */
export function killGuardClaudeEnvFile(guardDir: string): string {
  return `if [ -r ${shq(`${guardDir}/shell.sh`)} ]; then . ${shq(`${guardDir}/shell.sh`)}; fi
if [ -n "\${WALNUT_USER_CLAUDE_ENV_FILE-}" ] && [ -r "$WALNUT_USER_CLAUDE_ENV_FILE" ]; then . "$WALNUT_USER_CLAUDE_ENV_FILE"; fi
`
}

/** The files zsh reads from ZDOTDIR, in the order it reads them. */
const ZSH_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.zlogout'] as const

/**
 * One start file of a zsh whose ZDOTDIR is the guard's: the person's own file of that name, with their
 * ZDOTDIR while it runs, then the shell file (a profile may have put another PATH in front). ZDOTDIR
 * stays the guard's, so a zsh that this one starts by its path loads it too: Codex runs a command as
 * `zsh -c '<its snapshot>; exec /bin/zsh -c <command>'` (2026-12-23: only the outer one had the check).
 * Read only: an installer that adds a line to `$ZDOTDIR/.zshrc` fails, rather than lose the line at the
 * next write here. A ZDOTDIR the person's .zshenv sets without export is exported from then on.
 */
export function killGuardZshFile(guardDir: string, name: string): string {
  const zsh = shq(`${guardDir}/zsh`)
  const shell = shq(`${guardDir}/shell.sh`)
  return `# Written by Walnut's host server (src/providers/kill-guard-core.ts): your own ${name}, then the kill check.
case "\${WALNUT_USER_ZDOTDIR-}" in ''|*${OWN}*) unset ZDOTDIR ;; *) export ZDOTDIR="$WALNUT_USER_ZDOTDIR" ;; esac
${name === '.zshrc' ? `case "\${HISTFILE-}" in ${zsh}/*) HISTFILE="\${ZDOTDIR:-$HOME}/.zsh_history" ;; esac # macOS's /etc/zshrc named it by ZDOTDIR\n` : ''}[ -r "\${ZDOTDIR:-$HOME}/${name}" ] && . "\${ZDOTDIR:-$HOME}/${name}"
if [ -n "\${ZDOTDIR-}" ]; then export WALNUT_USER_ZDOTDIR="$ZDOTDIR"; else unset WALNUT_USER_ZDOTDIR; fi
[ -r ${shell} ] && . ${shell}
export ZDOTDIR=${zsh}
`
}

/**
 * process.kill in Node and Bun, CommonJS. A child's own `child.kill()` never comes here (it signals
 * through its handle). Answers a refusal as the EPERM the system gives for a process one may not signal.
 */
export function killGuardNodePreload(guardDir: string): string {
  return `'use strict'
// Written by Walnut's host server (src/providers/kill-guard-core.ts): process.kill checks its target first.
;(() => {
  try {
    if (!process.env.WALNUT_TASK_DIR && !process.env.WALNUT_SESSION_ID) return
    if (typeof process.kill !== 'function' || process.kill.walnutGuard) return
    const guard = ${JSON.stringify(`${guardDir}/${KILL_GUARD_SCRIPT}`)}
    const real = process.kill
    const { spawnSync } = require('child_process')
    const refuse = (text) => {
      const e = new Error('kill EPERM: ' + text)
      e.code = 'EPERM'; e.errno = -1; e.syscall = 'kill'
      return e
    }
    const kill = function kill(pid, signal) {
      const n = Number(pid)
      if (signal === 0 || signal === '0' || n === process.pid || !Number.isInteger(n)) return real.call(process, pid, signal)
      if (n === -1) throw refuse(${JSON.stringify(`${KILL_REFUSED}-1 means every process of this user on the machine. Nothing was signalled.`)})
      const r = spawnSync('/bin/sh', [guard, 'check', String(process.pid), '-TERM', '--', String(n)], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
      if (r.status === ${KILL_REFUSED_EXIT}) throw refuse(((r.stderr || '') + (r.stdout || '')).trim())
      if (r.status !== 0 && n <= 0) throw refuse(${JSON.stringify(`${KILL_REFUSED}its check could not run, so a whole group is not signalled.`)})
      return real.call(process, pid, signal)
    }
    kill.walnutGuard = real
    process.kill = kill
  } catch { /* never in a program's way */ }
})()
`
}

/**
 * process.kill as it was before the preload: for a Walnut server that runs in a session or a host_exec
 * run and is none of theirs (web.ts forgetInheritedSessionIdentity). It stops only what it owns.
 */
export function dropKillGuard(proc: { kill: unknown } = process): void {
  const real = (proc.kill as { walnutGuard?: unknown } | undefined)?.walnutGuard
  if (typeof real === 'function') proc.kill = real
}

/** os.kill and os.killpg in Python (2.7 and 3), as sitecustomize; the interpreter's own sitecustomize still runs. */
export function killGuardPython(guardDir: string): string {
  return `# Written by Walnut's host server (src/providers/kill-guard-core.ts): os.kill checks its target first.
def _walnut_kill_guard():
    import os
    if not (os.environ.get('WALNUT_TASK_DIR') or os.environ.get('WALNUT_SESSION_ID')) or not hasattr(os, 'kill'):
        return
    guard = ${JSON.stringify(`${guardDir}/${KILL_GUARD_SCRIPT}`)}
    real_kill, real_killpg = os.kill, getattr(os, 'killpg', None)

    def check(target, sig):
        if int(sig) == 0 or target == os.getpid():
            return
        import errno
        text, code = '', 0
        if target == -1:
            text, code = ${JSON.stringify(`${KILL_REFUSED}-1 means every process of this user on the machine. Nothing was signalled.`)}, ${KILL_REFUSED_EXIT}
        else:
            import subprocess
            try:
                p = subprocess.Popen(['/bin/sh', guard, 'check', str(os.getpid()), '-TERM', '--', str(target)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                text, code = p.communicate()[0].decode('utf-8', 'replace').strip(), p.returncode
            except Exception:
                code = -1
            if code not in (0, ${KILL_REFUSED_EXIT}) and target <= 0:
                text, code = ${JSON.stringify(`${KILL_REFUSED}its check could not run, so a whole group is not signalled.`)}, ${KILL_REFUSED_EXIT}
        if code == ${KILL_REFUSED_EXIT}:
            raise OSError(errno.EPERM, text)

    def kill(pid, sig):
        check(int(pid), sig)
        return real_kill(pid, sig)

    def killpg(pgid, sig):
        check(-int(pgid) if int(pgid) else 0, sig)
        return real_killpg(pgid, sig)

    os.kill = kill
    if real_killpg:
        os.killpg = killpg


def _walnut_next_sitecustomize():
    import os
    import sys
    here = os.path.dirname(os.path.abspath(__file__))
    me = sys.modules.pop('sitecustomize', None)
    # Off the path for good (a child gets it from PYTHONPATH). Nothing is put back after the next one
    # ran: a packaged Python adds its own packages there, and putting the old path back lost them.
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or '.') != here]
    try:
        import sitecustomize  # noqa: F401
    except ImportError:
        if me is not None:
            sys.modules['sitecustomize'] = me


try:
    _walnut_kill_guard()
except Exception:
    pass
_walnut_next_sitecustomize()
`
}

/** Every file of the guard, by path: `exec` ones are run, the rest only read. */
export function killGuardFiles(shimDir: string, guardDir: string): Array<{ path: string; text: string; exec: boolean; readOnly?: boolean }> {
  return [
    { path: `${guardDir}/${KILL_GUARD_SCRIPT}`, text: killGuardScript(), exec: true },
    ...KILL_SHIM_COMMANDS.map((c) => ({ path: `${shimDir}/${c}`, text: killShimScript(c, guardDir), exec: true })),
    { path: `${guardDir}/shell.sh`, text: killGuardShellFile(guardDir, { shimDir }), exec: false },
    { path: `${guardDir}/claude-env.sh`, text: killGuardClaudeEnvFile(guardDir), exec: false },
    ...ZSH_FILES.map((f) => ({ path: `${guardDir}/zsh/${f}`, text: killGuardZshFile(guardDir, f), exec: false, readOnly: true })),
    { path: `${guardDir}/node.cjs`, text: killGuardNodePreload(guardDir), exec: false },
    { path: `${guardDir}/python/sitecustomize.py`, text: killGuardPython(guardDir), exec: false },
  ]
}

type GuardFs = Pick<typeof import('node:fs'), 'mkdirSync' | 'readFileSync' | 'writeFileSync' | 'renameSync' | 'chmodSync'>

/**
 * Write the guard's files, each only when its text changed and by rename, so no shell reads half of one.
 * `noteWrite`: the disk-write ledger of the server this runs in. False: something could not be written.
 */
export function writeKillGuard(fs: GuardFs, shimDir: string, guardDir: string, noteWrite?: (file: string, bytes: number) => void): boolean {
  try {
    for (const d of [shimDir, guardDir, `${guardDir}/zsh`, `${guardDir}/python`]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    for (const f of killGuardFiles(shimDir, guardDir)) {
      const mode = f.exec ? 0o755 : f.readOnly ? 0o444 : 0o644
      let have: string | null = null
      try { have = fs.readFileSync(f.path, 'utf8') } catch { /* none yet */ }
      if (have === f.text) continue
      const tmp = `${f.path}.tmp-${process.pid}`
      fs.writeFileSync(tmp, f.text, { mode })
      noteWrite?.(f.path, Buffer.byteLength(f.text))
      fs.chmodSync(tmp, mode)
      fs.renameSync(tmp, f.path)
    }
    return true
  } catch { return false }
}

/**
 * Keeps the files as this server wrote them. Each call looks at them (a stat each) and writes what is
 * missing or changed again, telling `onRepair` which; false when one is not there and cannot be written
 * (Node and Bun do not start without a file they were given), so a full disk leaves an older guard on.
 * A changed one is another server's: 2026-12-24, a test of an update started an older
 * build under the account's own HOME, which wrote its older check over the host's, with the path of its
 * own shims, a temp folder gone a minute later. A build of today keeps its own (daemon-standalone.ts
 * KILL_GUARD_DIR); one already released writes there at every start.
 */
export function killGuardKeeper(fs: GuardFs & Pick<typeof import('node:fs'), 'statSync'>, shimDir: string, guardDir: string, noteWrite?: (file: string, bytes: number) => void, onRepair?: (files: string[]) => void): () => boolean {
  let paths: string[] | null = null
  let asWritten = '', before = false
  const look = () => {
    paths ??= killGuardFiles(shimDir, guardDir).map((f) => f.path)
    try { return paths.map((p) => { const s = fs.statSync(p); return `${s.ino}:${s.size}:${s.mtimeMs}` }).join(' ') } catch { return '' }
  }
  return () => {
    const seen = look()
    if (asWritten && seen === asWritten) return true
    const wrote: string[] = []
    if (!writeKillGuard(fs, shimDir, guardDir, (f, bytes) => { wrote.push(f); noteWrite?.(f, bytes) })) return look() !== ''
    // Only what was looked at before its text was read and found right counts as this server's: a file
    // another one put there in between is met by the next call.
    asWritten = wrote.length ? '' : seen
    if (wrote.length && before) onRepair?.(wrote)
    before = true
    return true
  }
}

/**
 * Off: the shims, the guard and the shell file go, so nothing is checked any more. The files a program
 * that still runs was told to load stay (a host_exec run outlives a restart of this server, and Node
 * and Bun do not start without theirs): with the guard gone, each does nothing.
 */
export function removeKillGuard(fs: Pick<typeof import('node:fs'), 'unlinkSync'>, shimDir: string, guardDir: string): void {
  for (const f of killGuardFiles(shimDir, guardDir)) {
    if (!f.exec && !f.path.endsWith('/shell.sh')) continue
    try { fs.unlinkSync(f.path) } catch { /* not there */ }
  }
}

type Env = Record<string, string | null | undefined>

/**
 * The variables that load it, from what the process would have had: bash's BASH_ENV, zsh's ZDOTDIR,
 * Claude Code's CLAUDE_ENV_FILE (its Bash tool, either shell) and Python's path. The person's own
 * values are kept beside and still read. Empty while the guard is off or its files are not there.
 */
export function killGuardEnv(base: Env, guardDir: string, on: boolean, use: { claude?: boolean; zdotdir?: boolean } = {}): Record<string, string> {
  if (!on) return {}
  const shell = `${guardDir}/shell.sh`
  const py = `${guardDir}/python`
  const out: Record<string, string> = { BASH_ENV: shell, PYTHONPATH: [py, ...(base.PYTHONPATH ?? '').split(':').filter((d) => d && d !== py)].join(':') }
  // A daemon started from inside a session has these already: its own never counts as the person's.
  const kept = (key: string, own: string) => { const v = base[key]; return v && !v.includes(`/${KILL_GUARD_DIRNAME}/`) && v !== own ? v : undefined }
  const bash = kept('BASH_ENV', shell)
  if (bash) out.WALNUT_USER_BASH_ENV = bash
  if (use.claude) {
    out.CLAUDE_ENV_FILE = `${guardDir}/claude-env.sh`
    const own = kept('CLAUDE_ENV_FILE', out.CLAUDE_ENV_FILE)
    if (own) out.WALNUT_USER_CLAUDE_ENV_FILE = own
  }
  if (use.zdotdir) {
    out.ZDOTDIR = `${guardDir}/zsh`
    const own = kept('ZDOTDIR', out.ZDOTDIR)
    if (own) out.WALNUT_USER_ZDOTDIR = own
    // An engine starts its shells with a socket for stdin; bash takes one at the first level for a remote
    // login and reads .bashrc instead of BASH_ENV, unless its parent was a shell already.
    if (!(Number(base.SHLVL) >= 1)) out.SHLVL = '1'
  }
  return out
}

/** NODE_OPTIONS and BUN_OPTIONS that load the guard in a run with no page silencer (host_exec). */
export function killGuardNodeEnv(base: Env, guardDir: string, on: boolean): Record<string, string> {
  if (!on || /[\\"\s]/.test(guardDir)) return {}
  const file = `${guardDir}/node.cjs`
  const add = (own: string | null | undefined, flag: string) => (own?.includes(flag) ? own : [flag, own].filter(Boolean).join(' '))
  return { NODE_OPTIONS: add(base.NODE_OPTIONS, `--require ${file}`), BUN_OPTIONS: add(base.BUN_OPTIONS, `--preload=${file}`) }
}

/** The keys killGuardEnv and killGuardNodeEnv may set. */
export const KILL_GUARD_KEYS = ['BASH_ENV', 'CLAUDE_ENV_FILE', 'ZDOTDIR', 'PYTHONPATH', 'NODE_OPTIONS', 'BUN_OPTIONS'] as const
/** An env without the guard, the person's own values back: for an app an agent opens, which is then the person's. */
export function withoutGuardVars(env: Env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  for (const k of ['BASH_ENV', 'CLAUDE_ENV_FILE', 'ZDOTDIR'] as const) {
    const own = out[`WALNUT_USER_${k}`]
    delete out[`WALNUT_USER_${k}`]
    if (!out[k]?.includes(OWN)) continue
    if (own) out[k] = own
    else delete out[k]
  }
  const rest = (k: string, left: string) => { if (left) out[k] = left; else delete out[k] }
  if (out.PYTHONPATH?.includes(OWN)) rest('PYTHONPATH', out.PYTHONPATH.split(':').filter((d) => !`${d}/`.includes(OWN)).join(':'))
  if (out.NODE_OPTIONS?.includes(OWN)) rest('NODE_OPTIONS', out.NODE_OPTIONS.replace(/--require \S*\/kill-guard\/node\.cjs ?/g, '').trim())
  if (out.BUN_OPTIONS?.includes(OWN)) rest('BUN_OPTIONS', out.BUN_OPTIONS.replace(/--preload=\S*\/kill-guard\/node\.cjs ?/g, '').trim())
  return out
}

/** The same on `env` itself, for a Walnut server that starts inside a session: what it starts next is not that session's. */
export function dropGuardVars(env: Env): void {
  const own = withoutGuardVars(env)
  for (const k of [...KILL_GUARD_KEYS, 'WALNUT_USER_BASH_ENV', 'WALNUT_USER_CLAUDE_ENV_FILE', 'WALNUT_USER_ZDOTDIR']) {
    if (own[k] === undefined) delete env[k]
    else env[k] = own[k]
  }
}

/** withoutGuardVars in POSIX sh, for the launch shims (session-env.ts launchShimScript). */
export const WITHOUT_KILL_GUARD_SH = [
  ...(['BASH_ENV', 'CLAUDE_ENV_FILE', 'ZDOTDIR'] as const).map((k) =>
    `case "\${${k}-}" in *${OWN}*) if [ -n "\${WALNUT_USER_${k}-}" ]; then ${k}=$WALNUT_USER_${k}; export ${k}; else unset ${k}; fi ;; esac`),
  // Its own part is first where it is set.
  `case "\${PYTHONPATH-}" in *${OWN}python:*) PYTHONPATH=\${PYTHONPATH#*${OWN}python:}; export PYTHONPATH ;; *${OWN}python) unset PYTHONPATH ;; esac`,
  `case "\${NODE_OPTIONS-}" in "--require "*${OWN}node.cjs\\ *) NODE_OPTIONS=\${NODE_OPTIONS#*${OWN}node.cjs }; export NODE_OPTIONS ;; "--require "*${OWN}node.cjs) unset NODE_OPTIONS ;; esac`,
  `case "\${BUN_OPTIONS-}" in "--preload="*${OWN}node.cjs\\ *) BUN_OPTIONS=\${BUN_OPTIONS#*${OWN}node.cjs }; export BUN_OPTIONS ;; "--preload="*${OWN}node.cjs) unset BUN_OPTIONS ;; esac`,
  // The function a bash above exported: the person's own app keeps its plain kill.
  'unset -f kill 2>/dev/null || :',
] as const
