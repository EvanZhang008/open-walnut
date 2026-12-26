/**
 * Under a task of Most expensive tasks: what it cost each day, week or month of
 * the period, newest first, so a big total shows when it was spent.
 */
import { useMemo, useState } from 'react';
import type { CostTaskDay } from '@/api/usage';
import { SegmentedControl } from '@/components/settings/inputs/SegmentedControl';
import { SettingsButton } from '@/components/settings/inputs/SettingsButton';
import { usePersistentState } from '@/hooks/usePersistentState';
import { META_LINE } from '@/utils/meta-line';
import { autoGranularity, type Granularity } from './breakdown-model';
import { taskBuckets } from './task-breakdown-model';
import { money, pct, VISIBLE_ROWS } from './usage-format';

const GRAINS: { value: Granularity; label: string }[] = [
  { value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' },
];
const isGrain = (v: unknown): v is Granularity | 'auto' => v === 'auto' || GRAINS.some((g) => g.value === v);


export function TaskCostBreakdown({ daily, days, taskKey }: { daily: CostTaskDay[]; days: string[]; taskKey: string }) {
  // One pick for every task, kept across visits; until then it follows the period like the chart.
  const [pick, setPick] = usePersistentState<Granularity | 'auto'>('walnut-usage-task-grain', 'auto', isGrain);
  const grain: Granularity = pick === 'auto' ? autoGranularity(days.length) : pick;
  const [all, setAll] = useState(false);
  const rows = useMemo(() => taskBuckets(daily, days, grain), [daily, days, grain]);
  const shown = all ? rows : rows.slice(0, VISIBLE_ROWS);
  const hidden = rows.length - shown.length;
  const noun = grain === 'day' ? 'Day' : grain === 'week' ? 'Week' : 'Month';
  return (
    <div className="usage-task-bd" data-testid="usage-task-breakdown" data-task={taskKey} data-grain={grain}>
      <SegmentedControl aria-label="Each row is a" value={grain} onChange={(v) => { setPick(v); setAll(false); }}
        options={GRAINS.map((g) => ({ value: g.value, label: g.label, testId: `usage-task-grain-${g.value}` }))} />
      <table className="usage-bd-table">
        <thead>
          <tr>
            <th>{noun}</th>
            <th className="num usage-bd-col-cost">Cost</th>
            <th className="num usage-task-bd-col-share">Share</th>
            <th className="num usage-bd-col-req usage-bd-req">Requests</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.earlier ? 'earlier' : r.start} data-start={r.start} data-earlier={r.earlier || undefined}
              title={r.earlier ? 'Older than the first day this period shows by day, week or month.' : undefined}>
              <td><span className="usage-task-bd-period" {...META_LINE}>{r.label}</span></td>
              <td className="num usage-line-cost">{money(r.costUsd)}</td>
              <td className="num muted">
                <span className="settings-usage-share-track wn-meter wn-meter-sm" aria-hidden="true">
                  <span className="settings-usage-share-fill wn-meter-fill" style={{ width: `${Math.min(100, r.share)}%` }} />
                </span>
                {pct(r.share)}
              </td>
              <td className="num muted usage-bd-req">{r.requests.toLocaleString('en-US')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <SettingsButton className="usage-task-bd-more" onClick={() => setAll(true)} data-testid="usage-task-breakdown-more">
          {`${hidden} more · ${money(rows.slice(VISIBLE_ROWS).reduce((n, r) => n + r.costUsd, 0))}`}
        </SettingsButton>
      )}
    </div>
  );
}
