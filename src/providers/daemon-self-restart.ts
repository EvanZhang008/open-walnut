/**
 * The note a host's service leaves in its runtime dir when it restarts itself on purpose for a
 * successor of the same build (the leader changed the service's own follower spec:
 * daemon-standalone.ts), so an update's stay check (daemon-service-ready.ts daemonStays) watches the
 * successor instead of reading it as another instance that took the runtime dir. 2026-11-30: such a
 * restart 23 s into an update's probation rolled the host back to a daemon with no session side.
 *
 * `<instance id> <epoch second>`: the instance that left, and when. A crash writes none, so a build
 * that listens and then dies (a restart loop) still fails its stay.
 */
export const SELF_RESTART_NOTE = 'daemon.self-restart'
/** A note older than this names no restart still on its way. */
export const SELF_RESTART_FRESH_SECS = 60
/** Restarts on purpose one stay check follows; one more is a loop, and the stay fails. */
export const MAX_SELF_RESTARTS_IN_STAY = 2

export function selfRestartNoteText(instanceId: string, nowMs: number): string {
  return `${instanceId} ${Math.floor(nowMs / 1000)}`
}

/**
 * Does the note's text say `instanceId` left on purpose, within SELF_RESTART_FRESH_SECS of `nowMs`?
 * The wall clock on purpose: the note's stamp is one (no deadline is timed by it).
 */
export function selfRestartOf(text: string | null | undefined, instanceId: string, nowMs: number = Date.now()): boolean {
  const m = /^(\S+) (\d{1,12})$/.exec((text ?? '').trim())
  if (!m || !instanceId || m[1] !== instanceId) return false
  const age = Math.floor(nowMs / 1000) - Number(m[2])
  return age >= -5 && age < SELF_RESTART_FRESH_SECS
}

/**
 * The same reading in sh, for the update's tail and its probation (daemon-update-tail.ts t_stay,
 * daemon-update-probation.ts), where "$tr" is the runtime dir:
 *   t_selfr <instance>  the note says <instance> left on purpose within SELF_RESTART_FRESH_SECS
 *   t_succ <instance>   a daemon that is not <instance> serves within SELF_RESTART_FRESH_SECS (t_up
 *                       found it: its pid in $p, its instance in $tsu_i)
 */
export const SELF_RESTART_SH = [
  // A service that left the dir its config pins wrote the note where it served ($wr_pin: daemon-update-shell.ts upLine).
  `t_selfr() { t_selfr_in "$tr" "$1" || { [ -n "\${wr_pin:-}" ] && t_selfr_in "$HOME/.cache/open-walnut" "$1"; }; }`,
  `t_selfr_in() { tsr_n=$(cat "$1/${SELF_RESTART_NOTE}" 2>/dev/null); [ -n "$2" ] && [ "\${tsr_n%% *}" = "$2" ] || return 1; tsr_t=\${tsr_n#* }`,
  `  case "$tsr_t" in ""|*[!0-9]*) return 1;; esac; tsr_a=$(( $(date +%s) - tsr_t )); [ "$tsr_a" -ge -5 ] && [ "$tsr_a" -lt ${SELF_RESTART_FRESH_SECS} ]; }`,
  `t_succ() { tsu_w=0; while [ "$tsu_w" -lt ${SELF_RESTART_FRESH_SECS} ]; do if t_up; then tsu_i=$(cat "$tr/daemon.instance" 2>/dev/null); [ -n "$tsu_i" ] && [ "$tsu_i" != "$1" ] && return 0; fi`,
  '  sleep 1; tsu_w=$((tsu_w + 1)); done; return 1; }',
].join('\n')
