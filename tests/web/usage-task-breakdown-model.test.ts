import { describe, expect, it } from 'vitest';
import { taskBuckets } from '../../web/src/components/usage/task-breakdown-model';
import { periodDays } from '../../web/src/components/usage/breakdown-model';

const daily = [
  { date: '2026-10-30', costUsd: 10, requests: 5 },   // Friday, October
  { date: '2026-11-02', costUsd: 30, requests: 10 },  // Monday, November
  { date: '2026-11-03', costUsd: 20, requests: 4 },
  { date: '2026-11-20', costUsd: 40, requests: 1 },
];
const days = periodDays('2026-10-28', '2026-11-28');

describe('a task cost by day, week or month', () => {
  it('sums the days into months, newest first, each with its share of the task', () => {
    expect(taskBuckets(daily, days, 'month').map(b => [b.label, b.costUsd, b.requests, b.share])).toEqual([
      ['Nov 2026', 90, 15, 90], ['Oct 2026', 10, 5, 10]]);
  });

  it('sums them into weeks starting on Monday, leaving out the weeks with nothing', () => {
    expect(taskBuckets(daily, days, 'week').map(b => [b.start, b.costUsd])).toEqual([
      ['2026-11-16', 40], ['2026-11-02', 50], ['2026-10-28', 10]]);
  });

  it('lists each day that cost something', () => {
    expect(taskBuckets(daily, days, 'day').map(b => [b.label, b.costUsd])).toEqual([
      ['Nov 20', 40], ['Nov 3', 20], ['Nov 2', 30], ['Oct 30', 10]]);
  });

  it('leaves out days after the period', () => {
    const inside = taskBuckets([...daily, { date: '2026-12-01', costUsd: 99, requests: 1 }], days, 'month');
    expect(inside.reduce((n, b) => n + b.costUsd, 0)).toBe(100);
  });

  it('puts days older than the first shown day into one Before row at the end, so the rows add up to the task', () => {
    const rows = taskBuckets([{ date: '2025-01-05', costUsd: 60, requests: 3 }, { date: '2026-10-01', costUsd: 40, requests: 2 }, ...daily], days, 'month');
    expect(rows.map(b => [b.label, b.costUsd, b.share])).toEqual([['Nov 2026', 90, 45], ['Oct 2026', 10, 5], ['Before Oct 28', 100, 50]]);
    expect(rows[rows.length - 1].earlier).toBe(true);
  });

  it('is empty for a task with no days', () => {
    expect(taskBuckets([], days, 'week')).toEqual([]);
  });
});
