/**
 * What a CLI's own files say about how its process ended, when the exit code says
 * nothing: a process this daemon adopted (it was started by an earlier daemon, so
 * no one here saw its exit code and the reap reads -1), or one a signal ended.
 *
 * Two questions, both read from files the CLI wrote:
 *
 * 1. Had its turn ended? Claude Code writes the turn's `result` line and then, with
 *    every turn, lines that carry no turn: the command's `command_lifecycle`
 *    `completed`, `session_state_changed` `idle` (CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS,
 *    which Walnut sets), and replies to Walnut's own control requests (`control_response`
 *    and `control_request_progress`: status reads, side questions). Until 2026-12-12 the
 *    clean-exit check read only the LAST line, so no real turn end of the current CLI
 *    ever counted as one: every adopted CLI that ended between turns, whoever ended it,
 *    read as a crash with exit code -1, and the user saw a red Error on an idle session
 *    that had lost nothing (two tasks on a dev host that day).
 *
 * 2. Is the stderr file about this death? The CLI's stderr file holds everything it
 *    and its children ever wrote there, from its spawn on: the user's shell start-up
 *    (Claude Code starts the login shell once to snapshot it, and a `tput` in a prompt
 *    theme prints "tput: terminal attributes: No such device or address" when there is
 *    no terminal) is written minutes or days before the process ends. A file whose last
 *    write came before the stream's last line, and not in the seconds before the death
 *    was seen, says nothing about why the process ended, so it is not quoted as the cause.
 *
 * Pure functions, no I/O: daemon-core.ts reads the files and asks here.
 */

/** A result that reports a failed turn (`is_error`, or any `error_*` subtype): a death after one is not a clean turn end. */
function failedResult(line: Record<string, unknown>): boolean {
  return line.is_error === true || String(line.subtype ?? '').startsWith('error')
}

/**
 * A line that carries no turn: it may follow a turn's result without the turn being open.
 * Anything not named here (an assistant or user line, a stream event, a background task's
 * start or progress, a state of `running` or `requires_action`, Walnut's own injected user
 * line) means work was going on, and the death is not a clean turn end.
 */
function carriesNoTurn(line: Record<string, unknown>): boolean {
  switch (line.type) {
    // Replies to Walnut's requests. Not `control_request`: that is the CLI asking (a
    // permission prompt), so its turn waits on an answer.
    case 'control_response':
    case 'keep_alive':
      return true
    case 'command_lifecycle':
      return line.state === 'completed'
    case 'system':
      return line.subtype === 'control_request_progress'
        || (line.subtype === 'session_state_changed' && line.state === 'idle')
    default:
      return false
  }
}

/**
 * Whether the tail of a stream ends at a settled turn: walking back from the end over
 * lines that carry no turn, the first other line is a `result` that is not a failure.
 * `tail` is the end of the stream as text; `partialHead` says its first line may be cut
 * (the read started mid-file), so that line is never trusted.
 */
export function streamEndsAtSettledTurn(tail: string, partialHead = false): boolean {
  const lines = tail.split('\n')
  const first = partialHead ? 1 : 0
  for (let i = lines.length - 1; i >= first; i--) {
    const text = lines[i]!.trim()
    if (!text) continue
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { return false }
    if (!parsed || typeof parsed !== 'object') return false
    const line = parsed as Record<string, unknown>
    if (line.type === 'result') return !failedResult(line)
    if (!carriesNoTurn(line)) return false
  }
  return false
}

/** A stderr write this close to when the death was seen may be the death's own words. */
export const STDERR_AT_DEATH_MS = 10_000
/** A stderr write this close to (or after) the stream's last write belongs to the end of the run. */
export const STDERR_STREAM_SLACK_MS = 2_000

/**
 * Whether the stderr file's last write can be about this death: it was written in the
 * seconds before the death was seen, or at (or after) the stream's last write. A crash
 * message is written as the process ends, after its last stdout line; start-up noise
 * from long before is not.
 */
export function stderrWrittenAtTheEnd(o: { errMtimeMs: number; streamMtimeMs: number | null; nowMs: number }): boolean {
  if (o.nowMs - o.errMtimeMs <= STDERR_AT_DEATH_MS) return true
  return o.streamMtimeMs !== null && o.errMtimeMs >= o.streamMtimeMs - STDERR_STREAM_SLACK_MS
}
