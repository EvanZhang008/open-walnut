/**
 * The stop an engine switch or a move asks of the session it replaces is no word on the task's
 * messages: one sent before it, or while it waits for its host, goes on with the task. A person's
 * Stop is one: a message from before it never runs. Every "did a stop overtake this message" on the
 * leader and on the companion asks here (tests/core/sessions/switch-stop-guard.test.ts), so the two
 * never answer it differently. Pure: no imports.
 *
 * 2026-12-30: a message sent in the two seconds a move waited for the old session's stop was refused
 * ("Session stop is awaiting host confirmation") and nobody sent it again.
 */
export interface AskedStop {
  id: string;
  state?: string;
  why?: string;
  /** The stop before it, on one a switch asked: a message sent under that one is current too. */
  over?: string | null;
}

/** Asked to make room for the session that takes over, never to stop the work. */
export function isSwitchStop(stop: AskedStop | null | undefined): stop is AskedStop {
  return !!stop && (stop.over !== undefined || stop.why === 'session_replaced');
}

/**
 * Whether `stop`, the session's latest, came after a message its sender sent under `sent` (the stop
 * they knew of, null: none), so the message never runs. A switch's stop from a host of an older
 * version names no stop before it: nothing says a person's came between, so the message goes on.
 */
export function overtakenByStop(stop: AskedStop | null | undefined, sent: string | null): boolean {
  if (isSwitchStop(stop)) return stop.id !== sent && stop.over !== undefined && stop.over !== sent;
  return stop?.state === 'pending' || (stop?.id ?? null) !== sent;
}
