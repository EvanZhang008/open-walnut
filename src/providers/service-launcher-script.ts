/**
 * The service launcher: one small POSIX sh script (dash and bash 3.2 run it; it loads no Walnut
 * code) that systemd (a user unit, Restart=always), launchd (a LaunchAgent, KeepAlive) or cron
 * (@reboot plus a check every minute) starts, and that keeps the service running. Behind the
 * experiment `service_launcher` (src/core/experimental.ts); with it off nothing here is written.
 *
 * What it does, once a second:
 *  - runs the current version (`<exe> --service`), and starts it again when it exits: 1 s after a
 *    clean exit, after a failure 1, 2, 4 ... 30 s (never gives up);
 *  - ends and restarts a service whose heartbeat (`launcher/heartbeat`, `<epoch> <busy until> <pid>`,
 *    written by the service every few seconds) is older than STALL_SECONDS, unless the service said
 *    it is doing one long thing (busy until a time, at most BUSY_MAX_SECONDS ahead of its beat). The beat
 *    is also written to memory (`launcher/beat-dir` names a folder on /dev/shm), and the newer of the two
 *    counts: a disk that takes no write for a minute says nothing about the service. One whose main thread
 *    waits for the disk or uses the CPU is slow, not stuck, and gets STALL_WORKING_TIMES as long;
 *  - is the only writer of `launcher/state` (current, good, phase), atomically (temp file, rename);
 *  - takes a switch asked in `launcher/request` (written by `walnut daemon update`): writes the new
 *    version as a trial first, stops the old one, starts the new one, and commits it only when the
 *    service wrote `launcher/ready` (its sessions adopted, its port listening). For PROBATION_SECONDS
 *    after that, a second failure puts the previous good version back; past them, it is the good one.
 *    A trial that exits or is not ready in TRIAL_SECONDS (TRIAL_BUSY_MAX_SECONDS while it beats and says
 *    it is busy) is put back at once; any exit in the probation the service did not announce
 *    (`launcher/leaving`, a planned update exit) counts as a failure. A put-back ends the listed
 *    work the version going back does not take over (`detached/stop-detached.sh`, written by that work's
 *    registry, src/providers/detached-registry.ts; `launcher/adopts` keeps the kinds each version said
 *    it takes over once it was ready, and one that said none follows none of it), refuses that version for a day, and
 *    leaves `launcher/rollback`, which the service reports to Walnut Health when it is up.
 *  - A trial cut off by a stop (SIGTERM) goes back to the old version and leaves its request for the
 *    next launcher, which tries it again. A trial found at start (the machine stopped mid-switch) is
 *    the old version again unless the trial process still runs and had become ready; neither is the
 *    version's fault, so neither refuses it.
 *  - A machine asleep, a paused VM or a clock jump (a tick JUMP_SECONDS or more off) moves the trial
 *    and probation clocks by the gap and gives the heartbeat STALL_SECONDS more, so a wake kills nothing:
 *    the clock is looked at again right before each verdict on elapsed time, so a sleep that falls
 *    inside a tick counts as well as one in its sleep.
 *
 * One launcher per state dir: an flock on `launcher/lock` (flock(1), else perl's flock, else a pid
 * dir), never handed to the service. A launcher that comes back while its service still runs (the
 * pid and its start time match `launcher/service.pid`) watches it on and starts no second one.
 * SIGTERM or SIGINT (a stop of its unit or job) stops the service, then the launcher. A changed script
 * (an update wrote a newer launcher) is run again in place, outside a switch; the service it ran
 * is watched on by pid (its exit code is then unknown, and its zombie stays until the launcher ends).
 *
 * For the cron backend the script lives where the boot script was (daemon-boot.sh) and keeps that
 * file's header and its EXEC line, so an older Walnut can still read and rewrite it: an EXEC that is
 * not the one the launcher last followed (`pin`) is a version someone else chose, which it runs.
 */
import { DAEMON_BOOT_SCRIPT_HEADER, DAEMON_BOOT_PID_NAME, DAEMON_BOOT_STOP_NAME, shq } from './daemon-service-boot-script.js'
import { checkDaemonServiceConfig, type DaemonServiceConfig } from './daemon-service-config.js'
import { ACCOUNT_ENV_SH } from '../lib/account-env.js'

export const LAUNCHER_MARK = '# walnut-launcher/1'
export const LAUNCHER_HEADER = '# Open Walnut service launcher: keeps the session daemon running (started by systemd, launchd or cron).'
/** The launcher's file for systemd and launchd, in the install root (cron's is daemon-boot.sh). */
export const LAUNCHER_SCRIPT_NAME = 'walnut-launcher.sh'
/** Its own files, in the install root. */
export const LAUNCHER_DIR_NAME = 'launcher'
export const STALL_SECONDS = 60
/** How many STALL_SECONDS a quiet service gets while its main thread runs or waits for the disk. */
export const STALL_WORKING_TIMES = 3
/** How many STALL_SECONDS the beat in memory counts past the last one on the disk: one whose writes never come back is started again. */
export const STALL_DISK_TIMES = 5
/** Where the beat is kept in memory (Linux; a machine without it has the disk's beat alone). */
export const BEAT_MEMORY_ROOT = '/dev/shm'
export const BEAT_DIR_FILE = 'beat-dir'
export const BUSY_MAX_SECONDS = 3600
export const TRIAL_SECONDS = 90
/** A trial that beats and says it is busy (a long adoption) gets up to this long before it must be ready. */
export const TRIAL_BUSY_MAX_SECONDS = 900
/** A tick this much later than the one before is a sleep, a pause or a clock jump, not a stall. */
export const JUMP_SECONDS = 10
/** A switch cut off by a stop this many times is the version's failure, not the stop's. */
export const SWITCH_TRIES = 3
/** A prepared switch older than this is dropped unanswered by the launcher (its update gave up long ago). */
export const REQUEST_MAX_AGE_SECONDS = 3600
export const PROBATION_SECONDS = 15 * 60
export const PROBATION_CRASHES = 2
export const BAD_SECONDS = 24 * 60 * 60
export const STOP_WAIT_SECONDS = 60
export const BACKOFF_MAX_SECONDS = 30
/** A request written before the old service prepared (prepared=0) that never got further is dropped after this. */
export const REQUEST_WAIT_SECONDS = 120
/** How long the launcher waits for the registry's stop script on a put-back. */
export const STOP_DETACHED_SECONDS = 60
/**
 * A handover's new version that could not take over (src/web/handover/takeover.ts HandoverError)
 * exits with this, before it touched the home: the handover failed, not the version, so it is not
 * refused for a day. So does a version that found its dir held by another process (AnotherServiceError):
 * none would have started. Any other death in its trial is the version's.
 */
export const HANDOVER_FAILED_EXIT = 76
/** A start that failed on something outside its version (by the error's name: the start's modules are not loaded here). */
export function failedOutsideTheVersion(err: unknown): err is Error {
  return err instanceof Error && (err.name === 'HandoverError' || err.name === 'AnotherServiceError')
}
const LOG_MAX_BYTES = 1024 * 1024

export interface LauncherScriptOptions {
  /** cron: written as daemon-boot.sh, with that file's header (an older Walnut reads it). */
  backend: 'systemd' | 'launchd' | 'cron'
  /** Where the script itself is. */
  self: string
  /** Shorter clocks (tests), or a longer trial (the Mac's own server boots slower on a loaded machine: serve-launcher-script-cli.ts). */
  clocks?: Partial<{ stall: number; trial: number; probation: number; tick: number; stopWait: number }>
  /** Where the beat's folder in memory is made (tests); BEAT_MEMORY_ROOT by default. */
  memoryRoot?: string
}

/** The text of the launcher for `config` (config.executable is the seed: the version it runs when it has no state yet). */
export function renderLauncherScript(config: DaemonServiceConfig, o: LauncherScriptOptions): string {
  const c = checkDaemonServiceConfig({ ...config, platform: 'linux' })
  if (!o.self.startsWith('/') || /[\u0000-\u001f\u007f]/.test(o.self)) throw new Error('launcher path must be absolute')
  const k = { stall: STALL_SECONDS, trial: TRIAL_SECONDS, probation: PROBATION_SECONDS, tick: 1, stopWait: STOP_WAIT_SECONDS, ...o.clocks }
  return [
    '#!/bin/sh',
    o.backend === 'cron' ? DAEMON_BOOT_SCRIPT_HEADER : LAUNCHER_HEADER,
    LAUNCHER_MARK,
    '# Written by `walnut daemon install`; an update rewrites it. Do not edit. src/providers/service-launcher-script.ts',
    `EXEC=${shq(c.executable)}`,
    `ARGS=${shq(c.args.join(' '))}`,
    `SELF=${shq(o.self)}`,
    `STATE=${shq(c.stateDir)}`,
    `export HOME=${shq(c.home)}`,
    `export PATH=${shq(c.path)}`,
    ACCOUNT_ENV_SH,
    `export WALNUT_DAEMON_DIR=${shq(c.runtimeDir)}`,
    `export WALNUT_DAEMON_STATE_DIR=${shq(c.stateDir)}`,
    `export WALNUT_DAEMON_SUPERVISOR=${o.backend === 'cron' ? 'cron' : 'launcher'}`,
    `L="$STATE"/${LAUNCHER_DIR_NAME}`,
    'export WALNUT_LAUNCHER_DIR="$L"',
    `MEM=${shq(o.memoryRoot ?? BEAT_MEMORY_ROOT)}`,
    `K_STALL=${k.stall}; K_TRIAL=${k.trial}; K_PROB=${k.probation}; K_TICK=${k.tick}; K_STOP=${k.stopWait}`,
    'umask 077',
    'cd "$HOME" || exit 1',
    `[ -e "$STATE"/${DAEMON_BOOT_STOP_NAME} ] && exit 0`,
    'mkdir -p "$L" || exit 1',
    ...BODY,
    '',
  ].join('\n')
}

/** Is this text a launcher this build or a later one wrote? */
export function isLauncherScript(text: string): boolean {
  return text.split('\n')[2] === LAUNCHER_MARK
}

const BODY: string[] = String.raw`
LOG="$L/launcher.log"
l_now() { date +%s; }
l_log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$$" "$*" >> "$LOG" 2>/dev/null; }
l_rotate() { lo_s=$(wc -c 2>/dev/null < "$LOG"); lo_s=$((lo_s + 0)); [ "$lo_s" -gt ${LOG_MAX_BYTES} ] && mv -f "$LOG" "$LOG.1"; :; }
l_num() { case $1 in ''|*[!0-9]*) return 1;; esac; return 0; }
# A live process, not a zombie: kill -0 alone answers yes for a child nobody waited for.
l_alive() {
  l_num "$1" || return 1; [ "$1" -gt 1 ] || return 1
  kill -0 "$1" 2>/dev/null || return 1
  if [ -r "/proc/$1/stat" ]; then
    la_s=; read -r la_s < "/proc/$1/stat" 2>/dev/null || return 1
    la_s=${"$"}{la_s##*") "}; case $la_s in Z*|X*) return 1;; esac
  else
    case $(ps -o stat= -p "$1" 2>/dev/null) in *Z*) return 1;; esac
  fi
  return 0
}
# A process's start time, its blanks folded (macOS pads ps columns), to tell a pid used again.
l_start_of() { lso=$(LC_ALL=C ps -ww -o lstart= -p "$1" 2>/dev/null); set -f; set -- $lso; set +f; printf '%s' "$*"; }
# The folder in memory the service beats in: the one written down while it is still ours, else a new one.
l_mem() {
  M=; [ -f "$L/${BEAT_DIR_FILE}" ] && read -r M < "$L/${BEAT_DIR_FILE}"
  case $M in "$MEM"/walnut-beat.*) [ -d "$M" ] && [ ! -L "$M" ] && [ -O "$M" ] && return 0;; esac
  M=; [ -d "$MEM" ] && [ -w "$MEM" ] || return 0
  M=$(mktemp -d "$MEM/walnut-beat.XXXXXX" 2>/dev/null) || { M=; return 0; }
  printf '%s\n' "$M" > "$L/${BEAT_DIR_FILE}.tmp" && mv -f "$L/${BEAT_DIR_FILE}.tmp" "$L/${BEAT_DIR_FILE}" || { rmdir "$M"; M=; }
}
# The newest beat of $c_pid, from the disk or memory: hb_t (when), hb_b (busy until); hb_t is empty with none.
l_beat() {
  hb_t=; hb_b=0
  for lb_f in "$L/heartbeat" ${"$"}{M:+"$M/heartbeat"}; do
    [ -f "$lb_f" ] || continue
    lb_t=; lb_b=; lb_p=; read -r lb_t lb_b lb_p < "$lb_f" 2>/dev/null
    [ "$lb_p" = "$c_pid" ] && l_num "$lb_t" || continue
    if [ -z "$hb_t" ] || { [ "$lb_t" -ge "$hb_t" ] && [ $((lb_t - hb_t)) -le $((K_STALL * ${STALL_DISK_TIMES})) ]; }; then hb_t=$lb_t; hb_b=$lb_b; fi
  done
  l_num "$hb_b" || hb_b=0
}
# Its main thread runs, or waits for the disk, right now. One stuck on anything else sleeps.
l_working() {
  if [ -r "/proc/$1/task/$1/stat" ]; then
    lw_s=; read -r lw_s < "/proc/$1/task/$1/stat" 2>/dev/null || return 1
    lw_s=${"$"}{lw_s##*") "}
  else lw_s=$(ps -o state= -p "$1" 2>/dev/null); fi
  case $lw_s in R*|D*|U*) return 0;; esac; return 1
}
# One launcher per state dir. fd 9 stays open across a re-exec (L_LOCKED), and never reaches the service.
l_lock() {
  if command -v flock >/dev/null 2>&1; then flock -n 9; return; fi
  if command -v perl >/dev/null 2>&1; then
    perl -e 'use Fcntl qw(:flock); open(my $f, ">&=", 9) or exit 2; flock($f, LOCK_EX | LOCK_NB) or exit 1; exit 0'; return
  fi
  if mkdir "$L/lock.d" 2>/dev/null; then echo $$ > "$L/lock.d/pid"; return 0; fi
  ll_p=$(cat "$L/lock.d/pid" 2>/dev/null); [ "$ll_p" = "$$" ] && return 0
  l_alive "$ll_p" && return 1
  rm -rf "$L/lock.d"; mkdir "$L/lock.d" 2>/dev/null && echo $$ > "$L/lock.d/pid"
}
# L_LOCKED is trusted only when it names this process (a re-exec keeps the pid); a descendant that runs
# the script has another pid, so it takes the lock like anyone else.
if [ "${"$"}{L_LOCKED:-}" != "$$" ]; then
  exec 9>>"$L/lock" || exit 1
  l_lock || exit 0
fi
export L_LOCKED=$$
echo $$ > "$STATE/${DAEMON_BOOT_PID_NAME}"
l_rotate

s_cur=; s_good=; s_phase=; s_since=0; s_crash=0; s_pin=; s_build=; s_gbuild=; s_req=; s_tries=0
l_read() {
  s_cur=; s_good=; s_phase=; s_since=0; s_crash=0; s_pin=; s_build=; s_gbuild=; s_req=
  [ -s "$L/state" ] || return 1
  while IFS='=' read -r lr_k lr_v; do
    case $lr_k in
      current) s_cur=$lr_v;; good) s_good=$lr_v;; phase) s_phase=$lr_v;; since) s_since=$lr_v;;
      crashes) s_crash=$lr_v;; pin) s_pin=$lr_v;; build) s_build=$lr_v;; good_build) s_gbuild=$lr_v;; request) s_req=$lr_v;;
    esac
  done < "$L/state"
  l_num "$s_since" || s_since=0; l_num "$s_crash" || s_crash=0
  [ -n "$s_cur" ]
}
l_write() {
  printf 'current=%s\ngood=%s\nphase=%s\nsince=%s\ncrashes=%s\npin=%s\nbuild=%s\ngood_build=%s\nrequest=%s\nlauncher=%s\n' \
    "$s_cur" "$s_good" "$s_phase" "$s_since" "$s_crash" "$s_pin" "$s_build" "$s_gbuild" "$s_req" "$$" > "$L/state.tmp.$$" \
    && mv -f "$L/state.tmp.$$" "$L/state"
}
# key=value line of a small file (request, ready): l_get FILE KEY
l_get() { sed -n "s/^$2=//p" "$1" 2>/dev/null | head -n 1; }
l_result() { # id outcome exe reason
  printf 'id=%s\noutcome=%s\nexe=%s\nat=%s\nreason=%s\n' "$1" "$2" "$3" "$(l_now)" "$4" > "$L/result.tmp.$$" && mv -f "$L/result.tmp.$$" "$L/result"
}
l_bad() { # exe: refused when it failed here in the last day
  [ -f "$L/bad" ] || return 1
  lb_n=$(l_now)
  while read -r lb_t lb_e; do
    [ "$lb_e" = "$1" ] && l_num "$lb_t" && [ $((lb_n - lb_t)) -lt ${BAD_SECONDS} ] && return 0
  done < "$L/bad"
  return 1
}

# c_adopt: a version was started and is not ready yet; 2: one found running when the launcher came up.
c_pid=; c_last=; c_own=0; c_at=0; c_adopt=2; c_exe=; c_code=; fails=0; next_start=0
# A handover (request mode=handover): the old version runs on beside the new one until it let go and ended
# (c_prev; its pid in handover.prev for the deploy's listener checks). h_*: the state to go back to when the
# new version ends before the old one let go. c_prev_q: when the old one was seen letting go (its leaving mark,
# or the new one committed): it is KILLed K_STOP s later if it still runs.
c_prev=; c_prev_own=0; c_prev_at=0; c_prev_q=0
h_cur=; h_good=; h_build=; h_gbuild=; h_phase=; h_since=0; h_crash=0
# w_p: when the launcher last looked at the clock. l_follow runs at the top of a tick, right before
# each verdict on elapsed time (the trial deadline, the heartbeat, a request's age) and right before
# the tick's sleep, so every stretch of a tick is measured on its own and a machine that slept in
# any of them moves the clocks before anything is judged (2026-11-25: a Mac asleep between the top
# check and the heartbeat check woke to "no heartbeat for 187 s" and its server was ended).
# l_waited <s>: the s seconds the launcher's own wait counted (a stop, a bounded run) are no sleep of
# the machine; a sleep during the wait is more than it counted, and still reads as a jump.
# w_n: the time l_follow read, the one every verdict after it uses. w_jumps: the jumps followed in
# the last two hours ("<from> <gap>" pairs), for l_awake_since.
w_p=0; w_n=0; hb_grace=0; w_jumps=
l_waited() { w_p=$((w_p + $1)); }
l_follow() {
  lf_n=$(l_now); w_gap=$((lf_n - w_p)); lf_from=$w_p; w_p=$lf_n; w_n=$lf_n
  if [ "$w_gap" -ge ${JUMP_SECONDS} ] || [ "$w_gap" -lt 0 ]; then
    # Asleep, paused or the clock moved: the gap is no time the service ran, and its next beat is due.
    l_log "the clock moved $w_gap s in one tick (a sleep, a pause or a clock change): the clocks follow"
    s_since=$((s_since + w_gap)); c_at=$((c_at + w_gap)); next_start=$((next_start + w_gap)); l_write
    hb_grace=$((lf_n + K_STALL))
    lf_keep=; set -- $w_jumps
    while [ $# -ge 2 ]; do [ "$1" -ge $((lf_n - 7200)) ] && lf_keep="$lf_keep $1 $2"; shift 2; done
    [ "$w_gap" -gt 0 ] && lf_keep="$lf_keep $lf_from $w_gap"
    w_jumps=$lf_keep
  fi
}
# Seconds since <epoch> the machine was awake: the jumps l_follow followed after it are taken out.
l_awake_since() {
  la_t=$1; la_s=$((w_n - la_t)); set -- $w_jumps
  while [ $# -ge 2 ]; do [ "$1" -ge "$la_t" ] && la_s=$((la_s - $2)); shift 2; done
  echo "$la_s"
}
l_spawn() {
  # adopts: what the version about to start says it takes over (detached-registry.ts); it writes it anew.
  rm -f "$L/ready" "$L/leaving" "$STATE/detached/adopts"
  # putback: the version a put-back started (until it is ready or the next switch), told to its start so a run script can
  # check first that the older version can read the data the newer one wrote (devprod-launcher.sh).
  lp_back=; [ "$(cat "$L/putback" 2>/dev/null)" = "$1" ] && lp_back=1
  # $2: a handover's old service pid: the new version starts beside it and takes over from it (src/web/handover/).
  lp_from=${"$"}{2:-}
  ( unset L_LOCKED WALNUT_HANDOVER_FROM; [ -n "$lp_back" ] && { WALNUT_LAUNCHER_PUTBACK=1; export WALNUT_LAUNCHER_PUTBACK; }
    [ -n "$lp_from" ] && { WALNUT_HANDOVER_FROM=$lp_from; export WALNUT_HANDOVER_FROM; }; exec "$1" $ARGS ) 9>&- </dev/null >>"$STATE/daemon-service.out.log" 2>>"$STATE/daemon-service.err.log" &
  c_pid=$!; c_own=1; c_at=$(l_now); c_exe=$1; c_code=; c_adopt=1
  printf '%s\n%s\n%s\n' "$c_pid" "$1" "$(l_start_of "$c_pid")" > "$L/service.pid.tmp" && mv -f "$L/service.pid.tmp" "$L/service.pid"
  l_log "started $1 (pid $c_pid, phase $s_phase${"$"}{lp_from:+, taking over from pid $lp_from})"
}
# The handover's new version ended (or was not ready) while the old one had not let go: it serves on.
l_can_handback() {
  # h_cur: this launcher started the handover (one that came up since knows no state to go back to).
  [ -n "$c_prev" ] && [ -n "$h_cur" ] && [ "$s_phase" = trial ] && l_alive "$c_prev" && [ "$(l_get "$L/leaving" pid)" != "$c_prev" ]
}
# $2 = keep: the handover itself failed (the new one exited HANDOVER_FAILED_EXIT), not the version: not refused.
l_handback() {
  l_log "the new version $1 before the old one let go: the old version (pid $c_prev) serves on"
  hk_req=$s_req; hk_exe=$s_cur; hk_why="the new version $1 before the old one let go; the old version kept serving"
  # It died in its trial: refused for a day like any version that fails here, so the next deploy does not hand over to it again.
  if [ -z "${"$"}{2:-}" ]; then l_mark_bad "$s_cur" "$s_build" "the new version $1 before the old one let go"; hk_why="$hk_why; the new version is refused for a day"; fi
  s_cur=$h_cur; s_good=$h_good; s_build=$h_build; s_gbuild=$h_gbuild; s_phase=$h_phase; s_since=$h_since; s_crash=$h_crash; s_req=; l_write
  c_pid=$c_prev; c_own=$c_prev_own; c_exe=$s_cur; c_at=$c_prev_at; c_code=; c_adopt=0; c_prev=; c_prev_q=0
  printf '%s\n%s\n%s\n' "$c_pid" "$c_exe" "$(l_start_of "$c_pid")" > "$L/service.pid.tmp" && mv -f "$L/service.pid.tmp" "$L/service.pid"
  [ -f "$L/handover.ready" ] && mv -f "$L/handover.ready" "$L/ready"
  rm -f "$L/handover.prev"; fails=0
  # The answer goes last: whoever reads it finds the state, pid and ready marks already back.
  [ -n "$hk_req" ] && l_result "$hk_req" failed "$hk_exe" "$hk_why"
  return 0
}
# The old version of a handover: reaped once it ended, KILLed (its process group) K_STOP s after it let go.
l_watch_prev() {
  [ -n "$c_prev" ] || return 0
  if ! l_alive "$c_prev"; then
    [ "$c_prev_own" = 1 ] && wait "$c_prev" 2>/dev/null
    l_log "the previous version (pid $c_prev) ended after the handover"
    c_prev=; c_prev_q=0; rm -f "$L/handover.prev" "$L/handover.ready"; return 0
  fi
  if [ "$c_prev_q" = 0 ] && { [ "$(l_get "$L/leaving" pid)" = "$c_prev" ] || [ "$s_phase" != trial ]; }; then c_prev_q=$w_n; fi
  if [ "$c_prev_q" -gt 0 ] && [ $((w_n - c_prev_q)) -gt "$K_STOP" ]; then
    lw_g=$(ps -o pgid= -p "$c_prev" 2>/dev/null | tr -d ' ')
    l_log "the previous version (pid $c_prev) still runs $K_STOP s after it let go: KILL"
    if [ "$lw_g" = "$c_prev" ] && [ "$c_prev" -gt 1 ]; then kill -KILL -"$c_prev" 2>/dev/null; else kill -KILL "$c_prev" 2>/dev/null; fi
    c_prev_q=$w_n
  fi
}
l_reap() {
  if [ "$c_own" = 1 ]; then wait "$c_pid" 2>/dev/null; c_code=$?; else c_code=unknown; fi
  c_last=$c_pid; c_pid=; rm -f "$L/service.pid"
}
# Stop the service: TERM, then KILL after $1 s. A service that leads its own process group (the Mac's
# run script makes one: Walnut.app's session host and the server run below it) is KILLed as that whole
# group, or the server would run on with no parent; its sessions run in sessions of their own.
l_stop() {
  [ -n "$c_pid" ] || return 0
  ls_n=0
  if l_alive "$c_pid"; then
    kill -TERM "$c_pid" 2>/dev/null
    ls_n=0; while l_alive "$c_pid" && [ "$ls_n" -lt $(($1 * 10)) ]; do sleep 0.1 9>&-; ls_n=$((ls_n + 1)); done
    if l_alive "$c_pid"; then
      ls_g=$(ps -o pgid= -p "$c_pid" 2>/dev/null | tr -d ' ')
      if [ "$ls_g" = "$c_pid" ] && [ "$c_pid" -gt 1 ]; then l_log "pid $c_pid did not stop in $1 s: KILL (its process group)"; kill -KILL -"$c_pid" 2>/dev/null
      else l_log "pid $c_pid did not stop in $1 s: KILL"; kill -KILL "$c_pid" 2>/dev/null; fi
      sleep 0.2
    fi
  fi
  l_reap; l_waited $((ls_n / 10))
}
# Run "$@" for at most $1 s.
l_bounded() {
  lt_s=$1; shift
  "$@" 9>&- </dev/null >>"$LOG" 2>&1 &
  lt_p=$!; lt_n=0
  while l_alive "$lt_p" && [ "$lt_n" -lt $((lt_s * 10)) ]; do sleep 0.1 9>&-; lt_n=$((lt_n + 1)); done
  l_alive "$lt_p" && { l_log "gave up waiting for $1 after $lt_s s"; kill -KILL "$lt_p" 2>/dev/null; }
  wait "$lt_p" 2>/dev/null; l_waited $((lt_n / 10))
}
# The service went back to the good version: why, from which, to which. $2 = keep: not the version's
# fault (a switch cut off by a power loss), so it is not refused for a day.
# What a ready version takes over of the work in the registry (detached/adopts), kept for a put-back to it:
# "<kinds>|<version>" lines in launcher/adopts, for the running version and the good one. $1: the running one's
# kinds ("" when it said none: a version older than the registry, which follows none of it).
l_note_adopts() {
  { [ -n "$1" ] && printf '%s|%s\n' "$1" "$c_exe"
    while IFS='|' read -r ln_k ln_e; do [ "$ln_e" = "$s_good" ] && [ "$ln_e" != "$c_exe" ] && printf '%s|%s\n' "$ln_k" "$ln_e"; done < "$L/adopts"
  } > "$L/adopts.tmp" 2>/dev/null; mv -f "$L/adopts.tmp" "$L/adopts"
}
# The kinds in $STATE/detached/adopts, a space around each; only names a registry file can have.
l_kinds_said() {
  lk=' '; while read -r lk_1 || [ -n "$lk_1" ]; do case $lk_1 in ''|*[!a-z0-9-]*) ;; *) lk="$lk$lk_1 " ;; esac; done < "$STATE/detached/adopts"
  printf '%s' "$lk"
}
# A put-back to $1: the listed work of the kinds it takes over goes on (whoever started it, it follows it once it
# is up); the rest ends now. Nothing known of $1: all of it, as no version older than the registry follows any.
l_end_unfollowed() {
  [ -f "$STATE/detached/stop-detached.sh" ] || return 0
  lu_keep=; [ -f "$L/adopts" ] && while IFS='|' read -r lu_k lu_e; do [ "$lu_e" = "$1" ] && lu_keep=$lu_k; done < "$L/adopts"
  lu_end=
  if [ -n "$lu_keep" ]; then
    for lu_f in "$STATE"/detached/*.run; do
      [ -f "$lu_f" ] || continue
      lu_k=$(sed -n 's/^kind=//p' "$lu_f" | head -n 1)
      case $lu_k in ''|*[!a-z0-9-]*) continue ;; esac
      case "$lu_keep $lu_end " in *" $lu_k "*) ;; *) lu_end="$lu_end $lu_k" ;; esac
    done
    [ -n "$lu_end" ] || { l_log "the detached work goes on: $1 takes over every kind of it ($lu_keep)"; return 0; }
  fi
  l_log "ending the detached work $1 cannot follow:${"$"}{lu_end:- all of it, it never said what it takes over}"
  # shellcheck disable=SC2086
  l_bounded ${STOP_DETACHED_SECONDS} /bin/sh "$STATE/detached/stop-detached.sh" "$STATE/detached" $lu_end
}
l_rollback() {
  lr_bad=$s_cur; lr_why=$1; lr_keep=${"$"}{2:-}
  if l_can_handback; then l_stop "$K_STOP"; l_handback "$lr_why" "$lr_keep"; return 0; fi
  if [ -z "$s_good" ] || [ "$s_good" = "$lr_bad" ]; then
    l_log "$lr_why; there is no earlier good version to go back to, so $lr_bad is started again"
    [ -n "$s_req" ] && l_result "$s_req" failed "$lr_bad" "$lr_why"
    s_req=; s_phase=committed; s_since=$(l_now); s_crash=0; l_write
    return 0
  fi
  l_log "rolling back from $lr_bad to $s_good: $lr_why"
  l_stop "$K_STOP"
  l_end_unfollowed "$s_good"
  lr_n=$(l_now)
  [ -z "$lr_keep" ] && l_mark_bad "$lr_bad" "$s_build" "$lr_why"
  printf 'at=%s\nfrom=%s\nto=%s\nbuild=%s\nreason=%s\n' "$lr_n" "$lr_bad" "$s_good" "$s_build" "$lr_why" > "$L/rollback.tmp" && mv -f "$L/rollback.tmp" "$L/rollback"
  [ -n "$s_req" ] && l_result "$s_req" "$([ -n "$lr_keep" ] && echo interrupted || echo rolledback)" "$lr_bad" "$lr_why"
  s_cur=$s_good; s_build=$s_gbuild; s_phase=committed; s_since=$lr_n; s_crash=0; s_req=; l_write
  printf '%s\n' "$s_cur" > "$L/putback.tmp" && mv -f "$L/putback.tmp" "$L/putback"
  fails=0; next_start=0
}
# A version that failed here (exe build why): refused for a day, and the hold an older update runner reads.
l_mark_bad() {
  mb_n=$(l_now)
  { [ -f "$L/bad" ] && tail -n 19 "$L/bad"; printf '%s %s\n' "$mb_n" "$1"; } > "$L/bad.tmp.$$" && mv -f "$L/bad.tmp.$$" "$L/bad"
  # The hold an older update runner already reads (daemon-update-probation.ts PROBATION_FAILED_NAME).
  [ -n "$2" ] && printf '%s\n%s\n%s\n' "$2" "$mb_n" "$3" > "$STATE/update-probation.failed.tmp" \
    && mv -f "$STATE/update-probation.failed.tmp" "$STATE/update-probation.failed"
  return 0
}
# The service exited (or was ended for a stalled heartbeat) without being asked to.
l_exited() {
  le_up=$(( $(l_now) - c_at )); le_why="exited with $1 after $le_up s"
  le_left=$(l_get "$L/leaving" pid); le_for=$(l_get "$L/leaving" reason)
  # A handover's old version wrote it and is still ending: kept, so the rollback never hands a stopping one back.
  if [ -z "$c_prev" ] || [ "$le_left" != "$c_prev" ]; then rm -f "$L/leaving"; fi
  if [ -n "$le_left" ] && [ "$le_left" = "$c_last" ]; then
    # It said it was leaving on purpose (it prepared for an update an older Walnut runs): no crash, no wait.
    l_log "$c_exe left on purpose (${"$"}{le_for:-planned}) after $le_up s"
    fails=0; next_start=$(l_now); return
  fi
  l_log "$c_exe $le_why"
  case $s_phase in
    # A handover that could not happen (HANDOVER_FAILED_EXIT) is not the version's failure.
    trial) l_rollback "the new version $le_why, before it was ready" "$([ "$1" = ${HANDOVER_FAILED_EXIT} ] && echo keep)"; return;;
    probation)
      # Any exit it did not announce: a build that quits with 0 again and again is no better.
      # One stopped by something outside it (${HANDOVER_FAILED_EXIT}: its dir is held) counts for nothing: the next start tries again.
      [ "$1" = ${HANDOVER_FAILED_EXIT} ] || { s_crash=$((s_crash + 1)); l_write; }
      if [ "$s_crash" -ge ${PROBATION_CRASHES} ]; then l_rollback "the new version failed $s_crash times in its first $((K_PROB / 60)) minutes (last: $le_why)"; return; fi;;
  esac
  if [ "$1" = 0 ] || [ "$le_up" -ge 60 ]; then fails=0; else fails=$((fails + 1)); fi
  le_d=1; le_i=1; while [ "$le_i" -lt "$fails" ] && [ "$le_d" -lt ${BACKOFF_MAX_SECONDS} ]; do le_d=$((le_d * 2)); le_i=$((le_i + 1)); done
  [ "$le_d" -gt ${BACKOFF_MAX_SECONDS} ] && le_d=${BACKOFF_MAX_SECONDS}
  next_start=$(( $(l_now) + le_d ))
}
# A request from walnut daemon update: switch to exe (op=switch), or put the good version back (op=rollback).
l_request() {
  l_follow
  lq_id=$(l_get "$L/request" id); lq_exe=$(l_get "$L/request" exe); lq_op=$(l_get "$L/request" op)
  lq_b=$(l_get "$L/request" build); lq_p=$(l_get "$L/request" prepared); lq_at=$(l_get "$L/request" at)
  lq_t=$(l_get "$L/request" tries); l_num "$lq_t" || lq_t=0; lq_mode=$(l_get "$L/request" mode)
  [ "$lq_id" = "$s_req" ] && [ "$s_phase" = trial ] && { rm -f "$L/request"; return 0; }
  if [ "$lq_op" = rollback ]; then
    lq_why=$(l_get "$L/request" reason)
    rm -f "$L/request"; s_req=$lq_id
    if [ "$lq_exe" = "$s_cur" ] && [ "$s_good" != "$s_cur" ]; then l_rollback "${"$"}{lq_why:-asked to put the previous version back}"
    else l_result "$lq_id" current "$s_cur" "nothing to put back"; s_req=; fi
    return 0
  fi
  case $lq_exe in /*) ;; *) rm -f "$L/request"; l_result "$lq_id" refused "$lq_exe" "not an absolute path"; return 0;; esac
  if [ ! -x "$lq_exe" ]; then rm -f "$L/request"; l_result "$lq_id" refused "$lq_exe" "not an executable file"; return 0; fi
  if l_bad "$lq_exe"; then rm -f "$L/request"; l_result "$lq_id" refused "$lq_exe" "this version failed here in the last day"; return 0; fi
  if [ "$lq_exe" = "$s_cur" ] && [ "$s_phase" != trial ]; then rm -f "$L/request"; l_result "$lq_id" committed "$lq_exe" "already the current version"; return 0; fi
  if l_num "$lq_at" && [ "$(l_awake_since "$lq_at")" -gt ${REQUEST_MAX_AGE_SECONDS} ]; then
    rm -f "$L/request"; l_result "$lq_id" failed "$lq_exe" "the switch was asked over an hour ago"; return 0
  fi
  # A handover still on trial (its old version ends beside the new one): this switch waits for it to settle.
  # The request stays and is read again next tick, and nothing is held meanwhile.
  [ -n "$c_prev" ] && return 0
  if [ "$lq_p" != 1 ]; then
    # Written before the running service prepared for its update: wait for prepared=1 (or its removal).
    l_num "$lq_at" && [ "$(l_awake_since "$lq_at")" -le ${REQUEST_WAIT_SECONDS} ] && return 1
    l_log "dropped a switch to $lq_exe that never got ready to start"; rm -f "$L/request"; return 0
  fi
  # A handover: the running version said it can (its ready mark: handover=1) and the deploy asked for it.
  lq_ho=
  if [ "$lq_mode" = handover ] && [ -z "$c_prev" ] && [ -n "$c_pid" ] && l_alive "$c_pid" \
    && [ "$(l_get "$L/ready" pid)" = "$c_pid" ] && [ "$(l_get "$L/ready" handover)" = 1 ]; then lq_ho=1; fi
  l_log "switching from $s_cur to $lq_exe${"$"}{lq_ho:+ by a handover}"
  h_cur=$s_cur; h_good=$s_good; h_build=$s_build; h_gbuild=$s_gbuild; h_phase=$s_phase; h_since=$s_since; h_crash=$s_crash
  # A failed switch puts back the last version that came through its whole probation: one still in its
  # probation is not proven yet, so a second update within it falls back to the proven one before it.
  [ "$s_phase" = committed ] && { s_good=$s_cur; s_gbuild=$s_build; }
  rm -f "$L/putback"
  s_cur=$lq_exe; s_build=$lq_b; s_phase=trial; s_since=$(l_now); s_crash=0; s_req=$lq_id; s_tries=$lq_t; l_write
  rm -f "$L/request"
  if [ -n "$lq_ho" ]; then
    # The old one serves on until the new one is bound beside it and asks it to let go.
    c_prev=$c_pid; c_prev_own=$c_own; c_prev_at=$c_at; c_prev_q=0
    cp -f "$L/ready" "$L/handover.ready" 2>/dev/null
    # With the state to go back to, for a launcher that comes up in the middle of it.
    printf '%s\nstart=%s\nat=%s\ncur=%s\ngood=%s\nbuild=%s\ngbuild=%s\nphase=%s\nsince=%s\ncrash=%s\n' "$c_prev" "$(l_start_of "$c_prev")" "$c_prev_at" \
      "$h_cur" "$h_good" "$h_build" "$h_gbuild" "$h_phase" "$h_since" "$h_crash" > "$L/handover.prev.tmp" && mv -f "$L/handover.prev.tmp" "$L/handover.prev"
    fails=0; l_spawn "$s_cur" "$c_prev"; s_since=$(l_now); l_write
    return 0
  fi
  l_stop "$K_STOP"
  # The trial's clock starts with the new version, not with the old one's stop.
  fails=0; l_spawn "$s_cur"; s_since=$(l_now); l_write
}
# The version to start is gone (pruned by an older Walnut, cleaned by hand): the good one, else the seed.
l_runnable() {
  [ -x "$s_cur" ] && return 0
  for lu_e in "$s_good" "$EXEC"; do
    if [ -n "$lu_e" ] && [ "$lu_e" != "$s_cur" ] && [ -x "$lu_e" ]; then
      l_log "$s_cur is not there any more: running $lu_e"
      [ "$lu_e" = "$s_good" ] && s_build=$s_gbuild || { s_build=; s_good=$lu_e; s_gbuild=; }
      s_cur=$lu_e; s_phase=committed; s_since=$(l_now); s_crash=0; l_write
      printf '%s\n' "$s_cur" > "$L/putback.tmp" && mv -f "$L/putback.tmp" "$L/putback"; return 0
    fi
  done
  return 0
}
# The script was rewritten: a newer launcher runs on in place (its service watched on by pid); a script
# that is no launcher any more (the experiment turned off: the classic boot script) gets a stopped service.
l_selfcheck() {
  # Its script and its state are both gone (a test's temp dir removed under it): nothing keeps this
  # launcher's work any more, so it ends its service and itself instead of ticking on forever.
  if [ ! -e "$SELF" ] && [ ! -d "$L" ]; then l_stop "$K_STOP"; exit 0; fi
  [ "$s_phase" = trial ] && return 0; [ -f "$L/request" ] && return 0; [ -n "$c_prev" ] && return 0
  lc_sum=$(cksum < "$SELF" 2>/dev/null); [ -n "$lc_sum" ] && [ "$lc_sum" != "$l_sum" ] || return 0
  if [ "$(sed -n 3p "$SELF")" = '${LAUNCHER_MARK}' ]; then l_log "the launcher script changed: running the new one"
  else l_log "the script is no launcher any more: stopping the service and running it"; l_stop "$K_STOP"; unset L_LOCKED; exec 9>&-; fi
  exec /bin/sh "$SELF"
}
l_term() {
  l_log "stopping (signal): the service first"
  # A handover's old version too (TERMed beside the new one, both waited for).
  [ -n "$c_prev" ] && l_alive "$c_prev" && kill -TERM "$c_prev" 2>/dev/null
  l_stop "$K_STOP"
  if [ -n "$c_prev" ]; then lt_c=$c_pid; c_pid=$c_prev; lt_o=$c_own; c_own=$c_prev_own; c_prev=; l_stop "$K_STOP"; c_pid=$lt_c; c_own=$lt_o; fi
  if [ "$s_phase" = trial ] && [ -n "$s_req" ] && [ $((s_tries + 1)) -ge ${SWITCH_TRIES} ]; then
    # Cut off again and again: whatever stops the launcher comes with this version.
    l_rollback "the switch to $s_cur was cut off by a stop ${SWITCH_TRIES} times"
  elif [ "$s_phase" = trial ] && [ -n "$s_req" ]; then
    # A switch cut off by the stop (a restart of the unit right after the update asked for it): the old
    # version again, and the request back for the next launcher. Not the new version's fault.
    l_log "the switch to $s_cur was cut off by the stop: $s_good again, the switch left for the next launcher"
    printf 'id=%s\nop=switch\nexe=%s\nbuild=%s\nprepared=1\ntries=%s\nat=%s\n' "$s_req" "$s_cur" "$s_build" $((s_tries + 1)) "$(l_now)" > "$L/request.tmp.$$" \
      && mv -f "$L/request.tmp.$$" "$L/request"
    s_cur=$s_good; s_build=$s_gbuild; s_phase=committed; s_since=$(l_now); s_crash=0; s_req=; l_write
  fi
  rm -f "$STATE/${DAEMON_BOOT_PID_NAME}"; exit 0
}
trap 'l_term' TERM INT

# Start-up: state, a version someone else chose, the service still running, a switch left unconfirmed.
if ! l_read || [ "$s_pin" != "$EXEC" ]; then
  [ -n "$s_cur" ] && l_log "the script names $EXEC, not $s_pin as before: running it"
  s_cur=$EXEC; s_good=$EXEC; s_phase=committed; s_since=$(l_now); s_crash=0; s_pin=$EXEC; s_build=; s_gbuild=; s_req=; l_write
fi
if [ -f "$L/service.pid" ]; then
  { read -r sp_p; read -r sp_e; read -r sp_s; } < "$L/service.pid"
  if l_alive "$sp_p" && [ -n "$sp_s" ] && [ "$(l_start_of "$sp_p")" = "$sp_s" ]; then
    c_pid=$sp_p; c_exe=$sp_e; c_at=$(l_now); c_own=0
    l_log "watching the service already running (pid $c_pid, $c_exe)"
  else rm -f "$L/service.pid"; fi
fi
# A handover's old version still there when this launcher came up: watched until it ends (not its child). It is
# KILLed only once it let go (l_watch_prev): the last launcher may have died while the new version still loaded.
if [ -f "$L/handover.prev" ]; then
  read -r hp_p < "$L/handover.prev"; hp_s=$(l_get "$L/handover.prev" start)
  if l_alive "$hp_p" && [ "$hp_p" != "$c_pid" ] && { [ -z "$hp_s" ] || [ "$(l_start_of "$hp_p")" = "$hp_s" ]; }; then
    c_prev=$hp_p; c_prev_own=0; c_prev_at=$(l_get "$L/handover.prev" at); l_num "$c_prev_at" || c_prev_at=$(l_now); c_prev_q=0
    if [ "$s_phase" = trial ]; then
      h_cur=$(l_get "$L/handover.prev" cur); h_good=$(l_get "$L/handover.prev" good); h_build=$(l_get "$L/handover.prev" build); h_gbuild=$(l_get "$L/handover.prev" gbuild)
      h_phase=$(l_get "$L/handover.prev" phase); h_since=$(l_get "$L/handover.prev" since); h_crash=$(l_get "$L/handover.prev" crash)
      # Written by a launcher from before that state was kept: the version its ready mark names (one still in
      # probation is not the good one yet), else the good version.
      if [ -z "$h_cur" ]; then
        h_cur=$(l_get "$L/handover.ready" exe); h_good=$s_good; h_gbuild=$s_gbuild
        if [ -z "$h_cur" ] || [ "$h_cur" = "$s_good" ]; then h_cur=$s_good; h_build=$s_gbuild; h_phase=committed; else h_build=; h_phase=probation; fi
      fi
      l_num "$h_since" || h_since=$(l_now); l_num "$h_crash" || h_crash=0
    fi
    l_log "watching the previous version of a handover (pid $c_prev) until it ends"
  else rm -f "$L/handover.prev" "$L/handover.ready"; fi
fi
if [ "$s_phase" = trial ]; then
  r_p=$(l_get "$L/ready" pid)
  if [ -n "$c_pid" ] && [ "$c_exe" = "$s_cur" ] && [ "$r_p" = "$c_pid" ]; then
    s_phase=probation; s_since=$(l_now); l_write; [ -n "$s_req" ] && l_result "$s_req" committed "$s_cur" ""
    l_log "the trial of $s_cur was ready before the launcher stopped: committed"
  elif l_can_handback; then l_stop "$K_STOP"; l_handback "was not confirmed when the launcher stopped," keep
  else
    l_rollback "the switch to $s_cur was not confirmed before the launcher or the machine stopped" keep
  fi
fi
if [ -n "$c_prev" ] && [ "$s_phase" != trial ] && [ "$(l_get "$L/leaving" pid)" != "$c_prev" ] && { [ -z "$c_pid" ] || [ "$(l_get "$L/ready" pid)" != "$c_pid" ]; }; then
  # No trial any more (the script names another version), and the old one never let go: it is the service still
  # running, kept or replaced below like any other, and the new one that was loading beside it ends.
  l_stop "$K_STOP"
  c_pid=$c_prev; c_own=0; c_exe=$(l_get "$L/handover.prev" cur); [ -n "$c_exe" ] || c_exe=$(l_get "$L/handover.ready" exe); c_at=$c_prev_at; c_prev=; c_prev_q=0
  # Its ready mark back too: kept as current, it can hand over at its next update.
  [ -f "$L/handover.ready" ] && mv -f "$L/handover.ready" "$L/ready"
  rm -f "$L/handover.prev"
  printf '%s\n%s\n%s\n' "$c_pid" "$c_exe" "$(l_start_of "$c_pid")" > "$L/service.pid.tmp" && mv -f "$L/service.pid.tmp" "$L/service.pid"
fi
if [ -n "$c_pid" ] && [ "$c_exe" != "$s_cur" ]; then l_log "pid $c_pid runs $c_exe, not $s_cur: replacing it"; l_stop "$K_STOP"; fi
# A launcher just up cannot tell how long nobody looked (a re-run in place, a machine that slept
# while it started): the service it finds gets one stall period before its beat is judged.
l_sum=$(cksum < "$SELF" 2>/dev/null); l_tick=0; w_p=$(l_now); hb_grace=$((w_p + K_STALL)); hb_work=0; hb_said=
l_mem
l_log "launcher up (current $s_cur, phase $s_phase)"

while :; do
  l_follow
  if [ -e "$STATE/${DAEMON_BOOT_STOP_NAME}" ]; then l_log "stop file: the launcher ends and leaves the service to its stop"; rm -f "$STATE/${DAEMON_BOOT_PID_NAME}"; exit 0; fi
  l_hold=0
  if [ -f "$L/request" ]; then l_request || l_hold=1; fi
  if [ -n "$c_pid" ] && ! l_alive "$c_pid"; then
    l_reap
    if l_can_handback; then l_handback "exited with $c_code" "$([ "$c_code" = ${HANDOVER_FAILED_EXIT} ] && echo keep)"
    else
      [ "$l_hold" = 1 ] || l_selfcheck
      # An exit while a switch is being prepared is that switch's (the old service's update exit).
      [ "$l_hold" = 1 ] || l_exited "$c_code"
    fi
  fi
  l_follow
  l_watch_prev
  if [ -z "$c_pid" ]; then
    # Never beside a handover's old version still ending: it may hold the lock and the port a moment more.
    [ "$l_hold" = 0 ] && [ -z "$c_prev" ] && [ "$w_n" -ge "$next_start" ] && l_runnable && l_spawn "$s_cur"
  else
    if [ "$s_phase" = trial ]; then
      if [ "$(l_get "$L/ready" pid)" = "$c_pid" ]; then
        s_phase=probation; s_since=$w_n; s_crash=0; l_write; l_result "$s_req" committed "$s_cur" ""; s_req=; l_write
        l_log "$s_cur is ready: committed, watched for $K_PROB s"
      elif [ $((w_n - s_since)) -gt "$K_TRIAL" ] && [ "$w_n" -ge "$hb_grace" ]; then
        # (Inside the grace after a wake its beat and its busy time are not judged: they were asleep.)
        # Still beating and saying it is busy (a long adoption): it gets up to TRIAL_BUSY_MAX_SECONDS.
        l_beat
        if [ -n "$hb_t" ] && [ $((w_n - hb_t)) -le "$K_STALL" ] && [ "$hb_b" -gt "$w_n" ] \
          && [ $((w_n - s_since)) -le ${TRIAL_BUSY_MAX_SECONDS} ]; then :
        else
          l_rollback "the new version was not ready within $K_TRIAL s (it ran $((w_n - s_since)) s)"; continue
        fi
      fi
    elif [ "$s_phase" = probation ] && [ $((w_n - s_since)) -ge "$K_PROB" ]; then
      s_good=$s_cur; s_gbuild=$s_build; s_phase=committed; s_since=$w_n; s_crash=0; l_write
      l_log "$s_cur stayed up for $K_PROB s: it is the good version now"
    fi
    # Ready, and it did not say what it takes over: a version older than the registry, so the work the
    # registry holds has no one to follow it (it is ended, as at a put-back).
    if [ "$c_adopt" != 0 ] && [ "$(l_get "$L/ready" pid)" = "$c_pid" ]; then
      if [ -e "$STATE/detached/adopts" ]; then l_note_adopts "$(l_kinds_said)"
      elif [ "$c_adopt" = 1 ]; then
        l_note_adopts ""
        if [ -f "$STATE/detached/stop-detached.sh" ]; then
          l_log "$c_exe takes over no detached work (no detached/adopts): ending the work in the registry"
          l_bounded ${STOP_DETACHED_SECONDS} /bin/sh "$STATE/detached/stop-detached.sh" "$STATE/detached"
        fi
      fi
      c_adopt=0
    fi
    # A put-back that came up ready checked the data once: its later starts (a crash, a kill) are plain ones.
    if [ -f "$L/putback" ] && [ "$(l_get "$L/ready" pid)" = "$c_pid" ]; then
      rm -f "$L/putback"; l_log "the put-back version $s_cur is ready: a later start of it is a plain start"
    fi
    l_follow
    l_beat
    if [ -n "$hb_t" ]; then
      [ "$hb_b" -gt $((hb_t + ${BUSY_MAX_SECONDS})) ] && hb_b=$((hb_t + ${BUSY_MAX_SECONDS}))
      # Looked at each tick from half the period on: a main thread seen working in the last sixth of it counts.
      if [ $((w_n - hb_t)) -gt $((K_STALL / 2)) ] && l_working "$c_pid"; then hb_work=$w_n; fi
      if [ $((w_n - hb_t)) -gt "$K_STALL" ] && [ "$w_n" -ge "$hb_b" ] && [ "$w_n" -ge "$hb_grace" ]; then
        if [ $((w_n - hb_work)) -le $((K_STALL / 6)) ] && [ $((w_n - hb_t)) -le $((K_STALL * ${STALL_WORKING_TIMES})) ]; then
          if [ "$hb_said" != "$hb_t" ]; then hb_said=$hb_t; l_log "no heartbeat from pid $c_pid for $((w_n - hb_t)) s, but it works (the CPU or the disk is slow): it gets $((K_STALL * ${STALL_WORKING_TIMES})) s"; fi
        else
          l_log "no heartbeat from pid $c_pid for $((w_n - hb_t)) s: ending it"
          l_stop 10; l_exited stalled
        fi
      fi
    fi
  fi
  l_tick=$((l_tick + 1))
  if [ $((l_tick % 60)) = 0 ]; then
    l_selfcheck; l_mem
    [ $((l_tick % 3600)) = 0 ] && l_rotate
  fi
  # fd 9 closed: a sleep that outlives a killed launcher must not hold its lock. l_follow first: the
  # rest of this tick is measured here, and the next tick's first l_follow measures only the sleep.
  # A switch is asked for: the running version goes in a moment, and the next one starts as soon as it may.
  l_nap=$K_TICK; if [ -f "$L/request" ]; then l_nap=0.5; l_alive "$c_pid" || l_nap=0.1; fi
  l_follow; sleep "$l_nap" 9>&-
done
`.split('\n').slice(1, -1)
