/**
 * One task's cost laid over the period by day, week or month: the buckets of the
 * Usage & Costs chart, newest first, with the empty ones left out. Days older than
 * the chart's first day (it keeps the newest 400) are one "Earlier" row at the end,
 * so the rows always add up to the task's amount.
 */
import type { CostTaskDay } from '@/api/usage';
import { bucketsFor, dayLabel, type Granularity } from './breakdown-model';

export interface TaskBucket { start: string; end: string; label: string; costUsd: number; requests: number; share: number; earlier?: true }

export function taskBuckets(daily: CostTaskDay[], days: string[], grain: Granularity): TaskBucket[] {
  const buckets: TaskBucket[] = bucketsFor(days, grain).map(b => ({ start: b.start, end: b.end, label: b.label, costUsd: 0, requests: 0, share: 0 }));
  const first = buckets[0]?.start;
  const earlier: TaskBucket = { start: daily[0]?.date ?? '', end: first ?? '', label: first ? `Before ${dayLabel(first)}` : 'Earlier', costUsd: 0, requests: 0, share: 0, earlier: true };
  let i = 0;
  for (const d of daily) {
    if (!first || d.date < first) { earlier.costUsd += d.costUsd; earlier.requests += d.requests; continue; }
    // Both lists run oldest first, so one pass finds each day's bucket; a day after the period counts nowhere.
    while (i < buckets.length && buckets[i].end < d.date) i++;
    const b = buckets[i];
    if (!b) continue;
    b.costUsd += d.costUsd; b.requests += d.requests;
  }
  const rows = buckets.filter(b => b.costUsd > 0 || b.requests > 0).reverse();
  if (earlier.costUsd > 0 || earlier.requests > 0) rows.push(earlier);
  const total = rows.reduce((n, b) => n + b.costUsd, 0);
  return rows.map(b => ({ ...b, share: total > 0 ? b.costUsd / total * 100 : 0 }));
}
