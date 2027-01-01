/**
 * Every way a host refuses a stop, and what each one means for the session.
 *
 * A host answers a stop in one of three ways: done, "I could not finish it" (its process lives on,
 * its state cannot be read now), or "I will not do it" (the session is not this Walnut's, the
 * request is not a stop it takes). Only the second is worth asking again. A refusal answers the
 * stop: asking again gets the same answer, so the stop ends as failed at once with these words, and
 * the session takes messages as before. Read as "not confirmed yet", it held every message and
 * restart of a running session for six minutes behind "Stop pending host confirmation" (2026-12-22).
 *
 * STOP_REFUSALS and STOP_ERRORS name every answer of the process manager's stop command
 * (daemon-session-stop.ts, daemon-session-owner.ts, and engine-direct.ts for another engine's); tests/core/sessions/stop-refusals.test.ts reads
 * those files and fails on an answer that is not here.
 */

/** `{ ok: true, stopped: false, reason, detail }`: by `reason/detail`, or by `reason` when its detail is free text. */
export const STOP_REFUSALS: Readonly<Record<string, string>> = {
  'not_owned/other_walnut': "the host's Walnut server records this session as started by another Walnut",
  'not_owned/not_this_server': "the host's Walnut server records that another server of this Walnut started this session last",
  'not_owned/not_journaled': "the host's Walnut server has no record that this Walnut started this session (not_journaled)",
  'not_owned/no_journaled_walnut': "the host's Walnut server has no record of which Walnut started this session (no_journaled_walnut)",
  'not_owned/no_owner_record': "the host's Walnut server holds this session with no record of who started it",
  'not_owned/not_in_registry': "the host's Walnut server does not run this session",
  'not_owned/pid_mismatch': "the host's Walnut server runs this session as another process",
  'not_owned/pgid_mismatch': "the host's Walnut server cannot prove this process is the session's own",
  'not_owned/previous_boot': 'the process on record is from before the host restarted',
  not_running: 'nothing of this session runs on the host',
  recent_output: 'the session wrote output a moment ago',
  protected: 'the session is still at work on the host',
  cron_supervised: 'automatic recovery keeps this session running for its scheduled jobs',
  bad_request: "the host's Walnut server did not accept the stop request",
}

/**
 * `{ ok: false, error }`, by the words before any detail. 'refused': the same request gets the same
 * answer. 'again': the host may finish it on the next ask, so the stop stays pending and is sent again.
 */
export const STOP_ERRORS: Readonly<Record<string, 'refused' | 'again'>> = {
  'stop: missing sid': 'refused',
  'stop: invalid stopRequestId': 'refused',
  'stop: invalid reason': 'refused',
  'stop: leader_switch needs a stopRequestId': 'refused',
  'stop: leader_switch needs the asking Walnut (home)': 'refused',
  'stop: invalid process identity': 'refused',
  'stop: saved process is still alive but not adopted; stop confirmation is pending': 'again',
  'stop: saved process liveness is unknown': 'again',
  'stop: process liveness is unknown; refusing to signal': 'again',
  // With `code: 'IDENTITY_UNKNOWN'` it stands while that process lives (stopRefusalOf).
  'stop: process identity is unknown; refusing to signal': 'again',
  'stop: process identity changed; no further signals sent': 'again',
  'stop: process did not exit after SIGTERM; automatic recovery remains disabled': 'again',
  'stop: registry persistence failed: ': 'again',
  'stop: the engine is still being taken over': 'again',
  'stop: the engine has not ended yet': 'again',
  // An error of the system's own, in its words.
  'stop: ': 'again',
}

const sentence = (words: string): string => `Not stopped: ${words}`

/** The refusal in one sentence, or null when the host did not refuse (it stopped, or may on another ask). */
export function stopRefusalOf(reply: Readonly<Record<string, unknown>>): string | null {
  if (reply.ok === true) {
    const reason = typeof reply.reason === 'string' ? reply.reason : ''
    // No reason named: not a "no" anyone can read, so it is asked again.
    if (reply.stopped !== false || !reason) return null
    const detail = typeof reply.detail === 'string' ? reply.detail : ''
    const words = STOP_REFUSALS[`${reason}/${detail}`] ?? STOP_REFUSALS[reason]
    if (words) return sentence(detail && STOP_REFUSALS[reason] ? `${words} (${detail})` : words)
    // A reason of a newer host: still its "no".
    return sentence(`the host refused it (${detail ? `${reason}: ${detail}` : reason})`)
  }
  if (typeof reply.error !== 'string') return null
  // The process stop turned the session's recovery off before it met these (daemon-session-stop.ts).
  if (reply.code === 'IDENTITY_UNKNOWN' || reply.error === 'stop: invalid process identity') {
    return sentence("the host cannot prove that the process on record is this session's own, so it left it alone. Automatic recovery of its scheduled jobs is now off")
  }
  return STOP_ERRORS[reply.error] === 'refused' ? sentence(`the host refused it (${reply.error})`) : null
}

/** What a refused stop leaves: said after the refusal wherever a person reads it. */
export const STOP_REFUSED_LEAVES = 'The session was not stopped, and it takes messages as before.'

/** Why the host refused the stop a terminate answered with (TerminateResult), or null when it did not. */
export function refusedStop(result: { stopRequest?: unknown } | null | undefined): string | null {
  const stop = result?.stopRequest as { refused?: unknown; error?: unknown } | null | undefined
  if (stop?.refused !== true) return null
  return typeof stop.error === 'string' && stop.error ? stop.error : `${sentence('the host refused it')}. ${STOP_REFUSED_LEAVES}`
}
