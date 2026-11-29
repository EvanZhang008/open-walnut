/**
 * How late a trigger delivery was, in the words both the envelope (what the
 * model reads) and the History row (what the human reads) use. Pure and
 * import-free, because the web bundle imports it too: the two surfaces must
 * never round the same wait to two different numbers.
 */

/**
 * Past this gap between a fire (the oldest, for a backlog) and the moment its
 * delivery started, the delivery is called late. An ordinary delivery is
 * seconds; one that needed replays can cross it, and then it IS late.
 */
export const LATE_DELIVERY_MS = 5 * 60_000;

/**
 * A slot's time in a zone, named: "Nov 28, 2026, 8:00 PM PST" (`year: 'other'` leaves out this
 * year's). Built from the parts, so the words between the date and the time do not change with the
 * runtime's ICU: newer data joins them with " at " ("Nov 8 at 8:00 AM"), older with ", ". The ISO
 * time when the zone is unknown. Left out, the zone is this runtime's.
 */
export function slotWords(slotMs: number, tz?: string, opts: { year?: 'always' | 'other' } = {}): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(new Date(slotMs));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    const year = opts.year === 'other' && part('year') === String(new Date().getFullYear()) ? '' : `, ${part('year')}`;
    return `${part('month')} ${part('day')}${year}, ${part('hour')}:${part('minute')} ${part('dayPeriod')} ${part('timeZoneName')}`;
  } catch {
    return new Date(slotMs).toISOString();
  }
}

/** "12m" / "43h" / "3d". */
export function describeSpan(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}
