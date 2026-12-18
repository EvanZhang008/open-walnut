/**
 * The count behind the noisy-trigger brake (trigger-answers.ts): how many of a trigger's newest
 * fires each ended on the agent-ack line alone with nothing changed, and the line its next fire
 * carries. Pure, so trigger_list's rows (src/ops/trigger-list-rows.ts) read the same count.
 */
export type AnsweredEntry = { outcome?: string; answer?: string; atMs?: number; seq?: number; epoch?: string; ackNote?: boolean };

/** Fires in a row answered with the ack line alone before the next one says so. */
export const ACK_STREAK_LINE = 3;

export interface AckRun {
  /** Answered fires in a row, newest first, that each ended on the ack line alone. */
  streak: number;
  /** One of them, or a fire still in its turn above them, already carried the line. */
  noted: boolean;
}

/**
 * Walk the fire log (newest first). Fires still in their turn at the top (no answer yet) are passed
 * over, though a line one carried counts; then each fire answered `ack` adds one, until a fire
 * answered in words, or an older one no turn was seen for (a turn that took other lines too, a
 * restart): unknown never counts as noise. Only fires since the trigger's definition last changed
 * (`sinceMs`, its updatedAtMs) count: a check fixed as asked starts over. Pure.
 */
export function ackRun(
  fireLog: readonly AnsweredEntry[] | undefined,
  opts: { sinceMs?: number; noted?: (e: AnsweredEntry) => boolean } = {},
): AckRun {
  let streak = 0;
  let noted = false;
  let top = true;
  for (const e of fireLog ?? []) {
    if (e.outcome !== 'fired') continue;
    if (opts.sinceMs !== undefined && (e.atMs ?? 0) < opts.sinceMs) break;
    const said = e.ackNote === true || (opts.noted?.(e) ?? false);
    if (!e.answer) {
      if (!top) break;
      noted ||= said;
      continue;
    }
    top = false;
    if (e.answer !== 'ack') break;
    streak++;
    noted ||= said;
  }
  return { streak, noted };
}

export function ackStreak(fireLog: readonly AnsweredEntry[] | undefined, sinceMs?: number): number {
  return ackRun(fireLog, { sinceMs }).streak;
}

/**
 * Due at ACK_STREAK_LINE, once per run: the fire that carried it stays in the run until the fire
 * log (10 rows, trigger-audit.ts TRIGGER_FIRE_LOG_MAX) lets it go, so a run that goes on says so
 * again about every 11th fire. A fire with words starts a new run. Pure.
 */
export function ackStreakDue(run: AckRun): boolean {
  return run.streak >= ACK_STREAK_LINE && !run.noted;
}

/** The line a fire carries for a run that is due. Pure. */
export function ackStreakNoteText(streak: number, triggerId: string): string {
  return `Walnut: the last ${streak} fires of this trigger (${triggerId}) each ended on the agent-ack line alone with nothing changed, `
    + 'so its check fires on things that need nothing. If this one needs nothing either, first move what you ran to judge it '
    + 'into the check, so it fires only on a finding (walnut-trigger skill, "Fire only on a finding"; trigger_update, then trigger_test), '
    + 'or trigger_delete it when nothing is left to watch; then end on the ack line.';
}
