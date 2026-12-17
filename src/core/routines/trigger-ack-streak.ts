/**
 * The count behind the noisy-trigger brake (trigger-answers.ts): how many of a trigger's newest
 * fires each ended on the agent-ack line alone, and the line its next fire carries. Pure, so
 * trigger_list's rows (src/ops/trigger-list-rows.ts) read the same count without the bus.
 */
type AnsweredEntry = { outcome?: string; answer?: string };

/** Fires in a row answered with the ack line alone before the next one says so. */
export const ACK_STREAK_LINE = 3;

/** How many of the newest answered fires ended on the ack line alone, in a row. Pure. */
export function ackStreak(fireLog: readonly AnsweredEntry[] | undefined): number {
  let n = 0;
  let newest = true;
  for (const e of fireLog ?? []) {
    if (e.outcome !== 'fired') continue;
    // The newest fire may still be in its turn: unanswered, it neither counts nor ends the run.
    if (newest && !e.answer) { newest = false; continue; }
    newest = false;
    // A fire answered in words ends the run, and so does an older one no turn was seen for (a turn
    // that took other lines too, a restart): unknown never counts as noise, and a run it cut starts over.
    if (e.answer !== 'ack') break;
    n++;
  }
  return n;
}

/**
 * The streak says so at ACK_STREAK_LINE and at twice it; past that the fire log (10 rows,
 * trigger-audit.ts TRIGGER_FIRE_LOG_MAX) holds no longer run, so a streak that fills it says so
 * once every 12 fires (`fireCount`, the trigger's fires ever). Pure.
 */
export function ackStreakDue(streak: number, fireCount = 0): boolean {
  if (streak === ACK_STREAK_LINE || streak === ACK_STREAK_LINE * 2) return true;
  return streak > ACK_STREAK_LINE * 2 + 2 && fireCount % 12 === 0;
}

/** The line the next fire carries, or '' when none is due. Pure. */
export function ackStreakNote(fireLog: readonly AnsweredEntry[] | undefined, triggerId: string, fireCount = 0): string {
  const streak = ackStreak(fireLog);
  if (!ackStreakDue(streak, fireCount)) return '';
  return `Walnut: the last ${streak} fires of this trigger (${triggerId}) each ended on the agent-ack line alone, `
    + 'so its check fires on things that need nothing. If this one needs nothing either, first move what you ran to judge it '
    + 'into the check, so it fires only on a finding (walnut-trigger skill, "Fire only on a finding"; trigger_update, then trigger_test), '
    + 'or trigger_delete it when nothing is left to watch; then end on the ack line.';
}
